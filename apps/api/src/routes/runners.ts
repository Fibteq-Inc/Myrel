import { createDb, schema } from "@myrel/db";
import {
  createId,
  ClaudeAccountInput,
  ClaudeLoginInput,
  ClaudeSettingsInput,
  CliAccountId,
  CliId,
  isNewerRunner,
  PairRunnerInput,
  type PairRunnerResult,
  RunnerDirCreateInput,
  RunnerFolderInput,
  type RunnerList,
  type RunnerPairingCode,
  UpdateRunnerInput,
  UpdateRunnerRequest,
} from "@myrel/protocol";
import { getAgentByName } from "agents";
import { and, desc, eq, lt } from "drizzle-orm";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { stepUpAnswer } from "../step-up";
import {
  latestRunnerVersion,
  newPairingCode,
  newRunnerToken,
  normalizeCode,
  notifyProject,
  PAIRING_TTL_MS,
  parseFolders,
  RUNNER_ID_HEADER,
  sha256Hex,
  toRunner,
} from "../runners";

const { runners, runnerPairings } = schema;

/**
 * Endpoints the myrel-runner daemon calls. They authenticate with a pairing
 * code or the runner's own token, never with a user session.
 */
export const runnerDeviceRoutes = new Hono<AppEnv>()
  // `myrel-runner pair` trades a code from the web app for a runner token.
  .post("/pair", async (c) => {
    const input = PairRunnerInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);

    const db = createDb(c.env.DB);
    const codeHash = await sha256Hex(normalizeCode(input.data.code));
    // Single use: deleting and reading in one statement means two racing pairs cannot both win.
    const [pairing] = await db.delete(runnerPairings).where(eq(runnerPairings.codeHash, codeHash)).returning();
    if (!pairing || pairing.expiresAt.getTime() < Date.now()) {
      return c.json({ error: "invalid_code", message: "This code is wrong or has expired. Create a new one in Myrel." }, 400);
    }

    const id = createId("runner");
    const token = newRunnerToken();
    await db.insert(runners).values({
      id,
      userId: pairing.userId,
      name: input.data.name,
      tokenHash: await sha256Hex(token),
      info: null,
    });
    return c.json({ runner: { id, name: input.data.name }, token } satisfies PairRunnerResult, 201);
  })
  // Whether the runner's token is still valid, so it can tell "unpaired" from "server unreachable".
  .get("/me", async (c) => {
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    const [runner] = token
      ? await createDb(c.env.DB)
          .select({ id: runners.id, name: runners.name })
          .from(runners)
          .where(eq(runners.tokenHash, await sha256Hex(token)))
      : [];
    if (!runner) return c.json({ error: "unauthorized" }, 401);
    return c.json({ runner });
  })
  // The runner's live connection. Token in `Authorization: Bearer`.
  .get("/connect", async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return c.json({ error: "expected_websocket" }, 426);
    }
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const [runner] = await createDb(c.env.DB)
      .select({ id: runners.id })
      .from(runners)
      .where(eq(runners.tokenHash, await sha256Hex(token)));
    if (!runner) return c.json({ error: "unauthorized" }, 401);

    // The DO trusts this header; it is always overwritten here, never taken from the client.
    const headers = new Headers(c.req.raw.headers);
    headers.set(RUNNER_ID_HEADER, runner.id);
    headers.delete("authorization");
    const agent = await getAgentByName(c.env.RUNNER_AGENT, runner.id);
    return agent.fetch(new Request(c.req.raw, { headers }));
  });

/** The signed-in user's computers. */
export const runnerRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const rows = await createDb(c.env.DB)
      .select()
      .from(runners)
      .where(eq(runners.userId, c.get("user").id))
      .orderBy(desc(runners.createdAt));
    const [list, latestVersion] = await Promise.all([Promise.all(rows.map((r) => toRunner(c.env, r))), latestRunnerVersion()]);
    return c.json({ runners: list, latestVersion } satisfies RunnerList);
  })
  // Renames a computer and changes its runner's settings (the computer must be online for those).
  .patch("/:id", async (c) => {
    const id = c.req.param("id");
    const input = UpdateRunnerInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const { name, settings } = input.data;
    // Full access lets agents run anything on the computer: a session alone does not grant it.
    if (settings?.access === "full") {
      const ask = await stepUpAnswer(c);
      if (ask) return ask;
    }
    if (settings && Object.keys(settings).length) {
      const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
      const result = await agent.setSettings(settings);
      if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    }
    const db = createDb(c.env.DB);
    if (name) await db.update(runners).set({ name }).where(eq(runners.id, id));
    const [row] = await db.select().from(runners).where(eq(runners.id, id));
    return c.json({ runner: await toRunner(c.env, row!) });
  })
  // Updates myrel-runner on the computer to the newest version, after its running tasks (or now).
  .post("/:id/update", async (c) => {
    const id = c.req.param("id");
    const input = UpdateRunnerRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const version = await latestRunnerVersion();
    if (!version) return c.json({ error: "runner_failed", message: "Could not reach npm to find the newest myrel-runner. Try again in a few minutes." }, 503);
    const db = createDb(c.env.DB);
    const [current] = await db.select().from(runners).where(eq(runners.id, id));
    const runner = await toRunner(c.env, current!);
    if (runner.version && !isNewerRunner(version, runner.version)) return c.json({ runner });
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.requestUpdate(version, input.data.now);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    const [row] = await db.select().from(runners).where(eq(runners.id, id));
    return c.json({ runner: await toRunner(c.env, row!) });
  })
  // Updates one of the computer's CLIs with that CLI's own update command, after its running tasks.
  // Only the computer's owner; the command itself is the runner's, Myrel sends only the CLI's id.
  .post("/:id/clis/:cli/update", async (c) => {
    const id = c.req.param("id");
    const cli = CliId.safeParse(c.req.param("cli"));
    if (!cli.success) return c.json({ error: "invalid_input", issues: cli.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const db = createDb(c.env.DB);
    const [current] = await db.select().from(runners).where(eq(runners.id, id));
    const runner = await toRunner(c.env, current!);
    const installed = runner.clis.find((x) => x.id === cli.data);
    if (!installed) return c.json({ error: "not_found", message: "This CLI is not installed on the computer." }, 404);
    if (runner.features.includes("cli-update") && !installed.updatable) {
      return c.json({ error: "runner_failed", message: "This CLI has no update command of its own; update it the way it was installed." }, 409);
    }
    const result = await (await getAgentByName(c.env.RUNNER_AGENT, id)).requestCliUpdate(cli.data);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    const [row] = await db.select().from(runners).where(eq(runners.id, id));
    return c.json({ runner: await toRunner(c.env, row!) });
  })
  // A code for `myrel-runner pair`. Codes are stored hashed and expire after a few minutes.
  .post("/pairing", async (c) => {
    const db = createDb(c.env.DB);
    await db.delete(runnerPairings).where(lt(runnerPairings.expiresAt, new Date()));
    const code = newPairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    await db.insert(runnerPairings).values({
      codeHash: await sha256Hex(normalizeCode(code)),
      userId: c.get("user").id,
      expiresAt,
    });
    return c.json({ code, expiresAt: expiresAt.toISOString() } satisfies RunnerPairingCode, 201);
  })
  // Browses the computer's folders, for the folder picker. Only the computer's owner can.
  .get("/:id/dirs", async (c) => {
    const id = c.req.param("id");
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.listDirs(c.req.query("path") || undefined);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json(result.listing);
  })
  // Makes a new folder inside the one being browsed, from the folder picker. Only the computer's owner can.
  .post("/:id/dirs", async (c) => {
    const id = c.req.param("id");
    const input = RunnerDirCreateInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.createDir(input.data.path, input.data.name);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json(result.listing, 201);
  })
  // Shares a folder on the computer, as `myrel-runner share` would.
  .post("/:id/folders", async (c) => {
    const id = c.req.param("id");
    const input = RunnerFolderInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.setShared(input.data.path, true);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json({ folders: result.folders });
  })
  // Stops sharing a folder. Projects working in it lose their local folder on this computer, and
  // projects that also allowed it lose it from their other folders.
  .delete("/:id/folders", async (c) => {
    const id = c.req.param("id");
    const input = RunnerFolderInput.safeParse({ path: c.req.query("path") });
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const path = input.data.path;
    const result = await agent.setShared(path, false);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    const { projectWorkspaces } = schema;
    const db = createDb(c.env.DB);
    const stale = and(eq(projectWorkspaces.runnerId, id), eq(projectWorkspaces.path, path));
    const affected = await db.delete(projectWorkspaces).where(stale).returning();
    const others = (await db.select().from(projectWorkspaces).where(eq(projectWorkspaces.runnerId, id))).filter((w) =>
      parseFolders(w.folders).includes(path),
    );
    await Promise.all(
      others.map((w) =>
        db
          .update(projectWorkspaces)
          .set({ folders: JSON.stringify(parseFolders(w.folders).filter((f) => f !== path)), updatedAt: new Date() })
          .where(and(eq(projectWorkspaces.projectId, w.projectId), eq(projectWorkspaces.runnerId, id))),
      ),
    );
    const projects = new Set([...affected, ...others].map((r) => r.projectId));
    await Promise.all([...projects].map((projectId) => notifyProject(c.env, projectId)));
    return c.json({ folders: result.folders });
  })
  // Starts Claude Code's own browser sign-in for another account. Only the OAuth URL is returned.
  .post("/:id/claude/accounts", async (c) => {
    const id = c.req.param("id");
    const input = ClaudeAccountInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.startClaudeLogin(input.data.name);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json(result.login, 201);
  })
  // Gives the sign-in code to Claude Code on the computer; no login or token reaches this API.
  .post("/:id/claude/login", async (c) => {
    const id = c.req.param("id");
    const input = ClaudeLoginInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.completeClaudeLogin(input.data.loginId, input.data.code);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json({ account: result.account });
  })
  // Cancels the waiting sign-in process without adding its account.
  .delete("/:id/claude/login", async (c) => {
    const id = c.req.param("id");
    const input = ClaudeLoginInput.pick({ loginId: true }).safeParse({ loginId: c.req.query("loginId") });
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.cancelClaudeLogin(input.data.loginId);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json({ ok: true });
  })
  // Reads one login's settings.json with every secret value replaced by a random placeholder.
  .get("/:id/claude/settings", async (c) => {
    const id = c.req.param("id");
    const account = CliAccountId.optional().safeParse(c.req.query("account") || undefined);
    if (!account.success) return c.json({ error: "invalid_input", issues: account.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.readClaudeSettings(account.data);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json(result.file);
  })
  // Writes the edited JSON; the runner restores placeholders from its in-memory read session.
  .put("/:id/claude/settings", async (c) => {
    const id = c.req.param("id");
    const input = ClaudeSettingsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await ownsRunner(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    // settings.json can hold hooks and helpers Claude Code runs on the computer.
    const ask = await stepUpAnswer(c);
    if (ask) return ask;
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    const result = await agent.writeClaudeSettings(input.data);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    return c.json(result.file);
  })
  // Unpairs a computer: its token stops working and projects lose that folder.
  .delete("/:id", async (c) => {
    const id = c.req.param("id");
    const db = createDb(c.env.DB);
    const owned = and(eq(runners.id, id), eq(runners.userId, c.get("user").id));
    const [row] = await db.select({ id: runners.id }).from(runners).where(owned);
    if (!row) return c.json({ error: "not_found" }, 404);
    const affected = await db
      .select({ projectId: schema.projectWorkspaces.projectId })
      .from(schema.projectWorkspaces)
      .where(eq(schema.projectWorkspaces.runnerId, id));
    await db.delete(runners).where(owned); // cascades to those projects' workspace rows
    const agent = await getAgentByName(c.env.RUNNER_AGENT, id);
    await agent.revoke();
    await Promise.all(affected.map((r) => notifyProject(c.env, r.projectId)));
    return c.json({ ok: true });
  });

export async function ownsRunner(env: Env, runnerId: string, userId: string): Promise<boolean> {
  const [row] = await createDb(env.DB)
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.id, runnerId), eq(runners.userId, userId)));
  return Boolean(row);
}

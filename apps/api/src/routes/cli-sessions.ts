import { type CliSessionList, ImportSessionInput, type ImportSessionResult } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { listWorkspaces } from "../runners";
import { findMembership } from "./projects";

/**
 * Mounted at /api/projects/:id/cli-sessions: a person's own Claude Code sessions in the project's folder on
 * their computer, and making a thread of one (protocol cli-sessions.ts). Only ever the caller's own computers.
 */
export const cliSessionRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const id = c.req.param("id")!;
    const userId = c.get("user").id;
    if (!(await findMembership(c.env, id, userId))) return c.json({ error: "not_found" }, 404);
    const workspace = await ownWorkspace(c.env, id, userId, c.req.query("runner"));
    if (!workspace) return c.json({ error: "not_found", message: "This project has no folder on that computer of yours." }, 404);
    const result = await (await getAgentByName(c.env.RUNNER_AGENT, workspace.runnerId)).listSessions(workspace.path);
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    c.header("cache-control", "no-store");
    return c.json({ sessions: result.sessions } satisfies CliSessionList);
  })
  .post("/", async (c) => {
    const id = c.req.param("id")!;
    const userId = c.get("user").id;
    if (!(await findMembership(c.env, id, userId))) return c.json({ error: "not_found" }, 404);
    const input = ImportSessionInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { runnerId, sessionId, title, note, language } = input.data;
    const workspace = await ownWorkspace(c.env, id, userId, runnerId);
    if (!workspace) return c.json({ error: "not_found", message: "This project has no folder on that computer of yours." }, 404);
    // Asked again rather than believed: the session is still there, and the computer can continue it now.
    const listed = await (await getAgentByName(c.env.RUNNER_AGENT, workspace.runnerId)).listSessions(workspace.path);
    if (!listed.ok) return c.json({ error: "runner_failed", message: listed.reason }, 409);
    if (!listed.sessions.some((s) => s.id === sessionId)) {
      return c.json({ error: "not_found", message: "That session is no longer among the latest ones on the computer." }, 404);
    }
    const project = await getAgentByName(c.env.PROJECT_AGENT, id);
    const threadId = await project.importSession(userId, { runnerId, sessionId, folder: workspace.path, title, note, language });
    return c.json({ threadId } satisfies ImportSessionResult);
  });

/** The project's folder on one of the caller's own computers. */
async function ownWorkspace(env: Env, projectId: string, userId: string, runnerId: string | undefined) {
  return (await listWorkspaces(env, projectId, userId)).find((w) => w.runnerId === runnerId) ?? null;
}

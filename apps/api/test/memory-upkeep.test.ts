import type { MemoryUpkeepState, Project, ProjectSettings, Thread } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { UPKEEP_THREADS, upkeepActive, upkeepDue } from "../src/agents/memory-upkeep";
import { MEMORY_UPKEEP_ID } from "../src/agents/names";
import { placementFor } from "../src/upkeep-settings";
import { agentProject, type Turn } from "./fake-agent";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function signUp(name = "İsmail") {
  const res = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name }),
  });
  return res.headers.get("set-auth-token")!;
}

async function until<T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A thread opened and finished, as if some ask was done. */
async function finishThread(agent: Awaited<ReturnType<typeof projectAgent>>) {
  const root = await agent.sendMessage({ threadId: null, authorKind: "agent", authorId: "coordinator", body: "done" });
  const thread = await agent.createThread(root.id, "Some work");
  await agent.updateThread(thread.id, { resolved: true });
}

const projectAgent = (id: string) => getAgentByName(env.PROJECT_AGENT, id);

describe("memory upkeep timing", () => {
  it("is due after enough threads and not more than once a week", () => {
    const now = new Date("2026-10-23T12:00:00Z");
    expect(upkeepDue({ threadsSince: UPKEEP_THREADS - 1, lastRunAt: null, now })).toBe(false);
    expect(upkeepDue({ threadsSince: UPKEEP_THREADS, lastRunAt: null, now })).toBe(true);
    expect(upkeepDue({ threadsSince: 50, lastRunAt: "2026-10-20T12:00:00Z", now })).toBe(false);
    expect(upkeepDue({ threadsSince: UPKEEP_THREADS, lastRunAt: "2026-10-16T12:00:00Z", now })).toBe(true);
  });

  it("runs on its own in automatic mode only where tasks run locally", () => {
    expect(upkeepActive("auto", true)).toBe(true);
    expect(upkeepActive("auto", false)).toBe(false);
    expect(upkeepActive("on", false)).toBe(true);
    expect(upkeepActive("off", true)).toBe(false);
  });
});

describe("memory upkeep", () => {
  it("opens an upkeep thread on the owner's computer once enough threads finished", async () => {
    const token = await signUp();
    const { project, turns } = await agentProject(token, async (turn: Turn) => {
      await turn.call("reply", { text: "Checked." });
      return "";
    });
    const base = `/api/projects/${project.id}`;
    const agent = await projectAgent(project.id);
    await api(`${base}/memory/deploy`, { token, method: "PUT", body: JSON.stringify({ description: "How deploys work", content: "Workers Builds" }) });

    let upkeep = ((await (await api(`${base}/memory-upkeep`, { token })).json()) as { upkeep: MemoryUpkeepState }).upkeep;
    expect(upkeep).toMatchObject({ mode: "auto", active: true, lastRunAt: null, threadsSince: 0, threadId: null });

    for (let i = 0; i < UPKEEP_THREADS - 1; i++) await finishThread(agent);
    upkeep = await until(async () => {
      const u = await agent.memoryUpkeep();
      return u.threadsSince === UPKEEP_THREADS - 1 ? u : null;
    }, "the count");
    expect(upkeep.threadId).toBeNull();

    await finishThread(agent);
    upkeep = await until(async () => {
      const u = await agent.memoryUpkeep();
      return u.threadId ? u : null;
    }, "the upkeep thread");
    expect(upkeep.threadsSince).toBe(0);
    expect(upkeep.lastRunAt).toBeTruthy();
    const thread = (await agent.getThread(upkeep.threadId!))!;
    expect(thread.title).toBe("Memory upkeep");
    expect((await agent.getMessage(thread.rootMessageId))?.authorId).toBe(MEMORY_UPKEEP_ID);

    // It works for the computer's owner, on their CLI, with the upkeep brief.
    const turn = await until(() => turns.find((t) => t.threadId === thread.id), "the upkeep turn");
    expect(turn.prompt).toContain("Memory upkeep for this project");

    // While it is open, more finished threads do not start a second one, and "check now" says it is running.
    expect((await api(`${base}/memory-upkeep/run`, { token, method: "POST" })).status).toBe(409);
    // Let the turn finish before the runner goes away.
    await until(async () => (await agent.getThread(thread.id))?.status !== "working", "the upkeep turn to end");
  });

  it("stays off in automatic mode for a cloud project, and can be switched or run by hand", async () => {
    const token = await signUp();
    const created = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Cloud" }) });
    const { project } = (await created.json()) as { project: Project };
    const base = `/api/projects/${project.id}`;
    const agent = await projectAgent(project.id);

    // Nothing to check yet.
    expect((await api(`${base}/memory-upkeep/run`, { token, method: "POST" })).status).toBe(409);
    await api(`${base}/memory/pricing`, { token, method: "PUT", body: JSON.stringify({ description: "Prices", content: "10 USD" }) });

    for (let i = 0; i < UPKEEP_THREADS; i++) await finishThread(agent);
    await until(async () => (await agent.memoryUpkeep()).threadsSince === UPKEEP_THREADS, "the count");
    expect(await agent.memoryUpkeep()).toMatchObject({ mode: "auto", active: false, threadId: null });

    expect((await api(`${base}/memory-upkeep`, { token, method: "PUT", body: JSON.stringify({ mode: "sometimes" }) })).status).toBe(400);
    const res = await api(`${base}/memory-upkeep`, { token, method: "PUT", body: JSON.stringify({ mode: "on" }) });
    expect(((await res.json()) as { upkeep: MemoryUpkeepState }).upkeep).toMatchObject({ mode: "on", active: true });

    const run = await api(`${base}/memory-upkeep/run`, { token, method: "POST" });
    expect(run.status).toBe(201);
    const { thread } = (await run.json()) as { thread: Thread };
    expect((await agent.memoryUpkeep()).threadId).toBe(thread.id);

    // People outside the project see nothing of it.
    const other = await signUp();
    expect((await api(`${base}/memory-upkeep`, { token: other })).status).toBe(404);
  });
});

/** Claude Code and Codex as a runner lists them, with the models they take. */
const CLIS = [
  { id: "claude", version: "2.1.0", models: [{ id: "opus", name: "Opus", efforts: ["low", "high"] }] },
  { id: "codex", version: "0.164.0", models: [{ id: "gpt-5.5", name: "GPT-5.5", efforts: ["low", "medium", "high"] }] },
];
const FEATURES = ["folders", "cancel", "agent", "models", "agent-clis"];

async function idOf(token: string): Promise<string> {
  return ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
}

const patch = (projectId: string, token: string, body: unknown) =>
  api(`/api/projects/${projectId}/settings`, { method: "PATCH", token, body: JSON.stringify(body) });

async function settingsOf(res: Response | Promise<Response>): Promise<ProjectSettings> {
  const r = await res;
  const text = await r.text();
  expect(r.status, text).toBe(200);
  return (JSON.parse(text) as { settings: ProjectSettings }).settings;
}

describe("where memory upkeep runs (Models tab)", () => {
  it("turns the setting into the upkeep thread's CLI, computer and model", () => {
    expect(placementFor(null)).toBeNull();
    expect(placementFor({ mode: "cloud", cli: "codex" })).toEqual({
      cli: { id: "codex", options: ["codex"], by: "person", reason: null },
      runner: { id: "cloud", by: "person", reason: null },
      model: null,
      actor: null,
    });
    const cli = { mode: "cli", runnerId: "runner_1", cli: "codex", model: "gpt-5.5", effort: "low", account: null, by: "user_1" } as const;
    expect(placementFor(cli)).toEqual({
      cli: { id: "codex", options: ["codex"], by: "person", reason: null, account: null },
      runner: { id: "runner_1", by: "person", reason: null },
      model: { cli: "codex", model: "gpt-5.5", effort: "low" },
      actor: "user_1",
    });
    // Neither a model nor an effort picked: the project's defaults for the CLI, as for any thread.
    expect(placementFor({ ...cli, model: null, effort: null })?.model).toBeNull();
  });

  it("is set on a CLI only by the computer's owner; any owner or admin picks the cloud or the default", async () => {
    const owner = await signUp();
    const { project, runnerId } = await agentProject(owner, () => {}, { features: FEATURES, hello: { clis: CLIS } });
    const settings = async (token: string) => settingsOf(api(`/api/projects/${project.id}/settings`, { token }));
    expect((await settings(owner)).upkeep).toEqual({ mode: "default" });

    const onCli = { mode: "cli", runnerId, cli: "codex", model: "gpt-5.5", effort: "low" };
    expect((await settingsOf(patch(project.id, owner, { upkeep: onCli }))).upkeep).toEqual({
      ...onCli,
      account: null,
      computer: "Laptop",
      by: await idOf(owner),
    });

    const admin = await signUp("Ayşe");
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)")
      .bind(project.id, await idOf(admin), Date.now())
      .run();
    expect((await settings(admin)).upkeep).toMatchObject({ mode: "cli", computer: "Laptop", cli: "codex" });
    expect((await patch(project.id, admin, { upkeep: onCli })).status).toBe(403);
    expect((await settingsOf(patch(project.id, admin, { upkeep: { mode: "cloud", cli: "claude" } }))).upkeep).toEqual({ mode: "cloud", cli: "claude" });
    expect((await patch(project.id, admin, { upkeep: { mode: "cloud", cli: "cursor" } })).status).toBe(400);
    expect((await settingsOf(patch(project.id, admin, { upkeep: { mode: "default" } }))).upkeep).toEqual({ mode: "default" });

    // Not with a CLI the computer lacks, nor a login it does not have.
    expect((await patch(project.id, owner, { upkeep: { ...onCli, cli: "cursor" } })).status).toBe(400);
    expect((await patch(project.id, owner, { upkeep: { ...onCli, account: "work" } })).status).toBe(400);

    // A computer that no longer has the project's folder reads as the default.
    await settingsOf(patch(project.id, owner, { upkeep: onCli }));
    await env.DB.prepare("DELETE FROM project_workspaces WHERE project_id = ?").bind(project.id).run();
    expect((await settings(owner)).upkeep).toEqual({ mode: "default" });
  });

  it("opens the upkeep thread with the CLI, model and effort picked for it", async () => {
    const token = await signUp();
    const { project, runnerId, turns } = await agentProject(
      token,
      async (turn: Turn) => {
        await turn.call("reply", { text: "Checked." });
        return "";
      },
      { features: FEATURES, hello: { clis: CLIS } },
    );
    const base = `/api/projects/${project.id}`;
    const agent = await projectAgent(project.id);
    await api(`${base}/memory/deploy`, { token, method: "PUT", body: JSON.stringify({ description: "How deploys work", content: "Workers Builds" }) });
    // The folder runs Claude Code; upkeep is set to Codex with a model and effort of its own.
    await settingsOf(patch(project.id, token, { upkeep: { mode: "cli", runnerId, cli: "codex", model: "gpt-5.5", effort: "low" } }));

    const run = await api(`${base}/memory-upkeep/run`, { token, method: "POST" });
    expect(run.status).toBe(201);
    const { thread } = (await run.json()) as { thread: Thread };
    expect(thread.cli).toMatchObject({ id: "codex", by: "person" });
    expect(thread.runner).toEqual({ id: runnerId, by: "person", reason: null });
    expect(thread.model).toEqual({ cli: "codex", model: "gpt-5.5", effort: "low" });

    const turn = await until(() => turns.find((t) => t.threadId === thread.id), "the upkeep turn");
    expect(turn.prompt).toContain("Memory upkeep for this project");
    expect(turn.start.cli).toBe("codex");
    expect(turn.start.model).toEqual({ model: "gpt-5.5", effort: "low" });
    await until(async () => (await agent.getThread(thread.id))?.status !== "working", "the upkeep turn to end");
  });

  it("without a pick, runs as before: the folder's CLI and no model of its own", async () => {
    const token = await signUp();
    const { project, turns } = await agentProject(
      token,
      async (turn: Turn) => {
        await turn.call("reply", { text: "Checked." });
        return "";
      },
      { features: FEATURES, hello: { clis: CLIS } },
    );
    const base = `/api/projects/${project.id}`;
    const agent = await projectAgent(project.id);
    await api(`${base}/memory/deploy`, { token, method: "PUT", body: JSON.stringify({ description: "How deploys work", content: "Workers Builds" }) });
    const { thread } = (await (await api(`${base}/memory-upkeep/run`, { token, method: "POST" })).json()) as { thread: Thread };
    expect(thread).toMatchObject({ cli: null, runner: null, model: null });
    const turn = await until(() => turns.find((t) => t.threadId === thread.id), "the upkeep turn");
    expect(turn.start.cli).toBe("claude");
    expect(turn.start.model).toBeUndefined();
    await until(async () => (await agent.getThread(thread.id))?.status !== "working", "the upkeep turn to end");
  });

  it("set to the cloud, starts on its own in automatic mode even in a project without a computer", async () => {
    const token = await signUp();
    const created = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Cloud" }) });
    const { project } = (await created.json()) as { project: Project };
    const agent = await projectAgent(project.id);
    expect(await agent.memoryUpkeep()).toMatchObject({ mode: "auto", active: false });

    await settingsOf(patch(project.id, token, { upkeep: { mode: "cloud", cli: "codex" } }));
    expect(await agent.memoryUpkeep()).toMatchObject({ mode: "auto", active: true });
    await api(`/api/projects/${project.id}/memory/pricing`, { token, method: "PUT", body: JSON.stringify({ description: "Prices", content: "10 USD" }) });
    for (let i = 0; i < UPKEEP_THREADS; i++) await finishThread(agent);
    const upkeep = await until(async () => {
      const u = await agent.memoryUpkeep();
      return u.threadId ? u : null;
    }, "the upkeep thread");
    const thread = (await agent.getThread(upkeep.threadId!))!;
    expect(thread.runner).toEqual({ id: "cloud", by: "person", reason: null });
    expect(thread.cli).toMatchObject({ id: "codex", by: "person" });
  });
});

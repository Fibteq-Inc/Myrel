import type { Project, Thread } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ProjectAgent } from "../src/agents/project-agent";
import { answered, idleResolvedMessage, quietLongEnough } from "../src/agents/idle-threads";

const BASE = "http://myrel.test";
const DAY = 24 * 60 * 60 * 1000;

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function setup() {
  const signUp = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
  });
  const token = signUp.headers.get("set-auth-token")!;
  const { project } = (await (await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Idle" }) })).json()) as { project: Project };
  const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const sql = <T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]) =>
    runInDurableObject(agent as unknown as DurableObjectStub, (_, state) => state.storage.sql.exec<T>(query, ...args).toArray());
  /** A thread that answered, last touched `days` ago. */
  const open = async (title: string, days: number, patch: Parameters<typeof agent.updateThread>[1] = {}) => {
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: title });
    const thread = await agent.createThread(root.id, title);
    await agent.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: "thread", body: "Done." });
    await agent.updateThread(thread.id, { status: "review_ready", ...patch });
    const at = new Date(Date.now() - days * DAY).toISOString();
    await sql("UPDATE threads SET updated_at = ? WHERE id = ?", at, thread.id);
    await sql("UPDATE messages SET created_at = ? WHERE thread_id = ?", at, thread.id);
    return { id: thread.id as string, at };
  };
  const sweeps = () =>
    runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => instance.getSchedules().filter((s) => s.callback === "resolveIdleThreads").map((s) => s.id));
  return { token, project, agent, sql, open, sweeps };
}

describe("idle threads", () => {
  it("tells a thread that answered from one that works, waits or failed", () => {
    const base = { status: "review_ready", needs: null, resolved: false, summary: null } as const;
    expect(answered(base)).toBe(true);
    expect(answered({ ...base, resolved: true })).toBe(false);
    expect(answered({ ...base, needs: "review" })).toBe(false);
    for (const status of ["working", "blocked", "failed"] as const) expect(answered({ ...base, status })).toBe(false);
    expect(answered({ ...base, summary: { replies: 1, usage: null, planMessageId: null, waiting: 1 } })).toBe(false);
  });

  it("counts the quiet days from the last change or message, whichever is later", () => {
    const now = Date.parse("2026-12-25T00:00:00.000Z");
    expect(quietLongEnough("2026-12-18T00:00:00.000Z", null, now)).toBe(true);
    expect(quietLongEnough("2026-12-18T00:00:01.000Z", null, now)).toBe(false);
    expect(quietLongEnough("2026-12-01T00:00:00.000Z", "2026-12-24T00:00:00.000Z", now)).toBe(false);
  });

  it("resolves only the threads quiet for a week with nothing open, without calling it news", async () => {
    const { agent, open, sql, sweeps } = await setup();
    const stale = await open("stale", 8);
    const fresh = await open("fresh", 3);
    const asks = await open("asks", 30, { needs: "decision" });
    const works = await open("works", 30, { status: "working" });
    const written = await open("written in lately", 30);
    await agent.sendMessage({ threadId: written.id, authorKind: "agent", authorId: "thread", body: "One more thing." });

    await agent.resolveIdleThreads();

    const threads = Object.fromEntries((await agent.listThreads()).map((t: Thread) => [t.id, t]));
    expect(threads[stale.id]).toMatchObject({ status: "done", resolved: true, closeReason: null, updatedAt: stale.at });
    for (const t of [fresh, asks, works, written]) expect(threads[t.id]!.resolved).toBe(false);
    const said = await sql<{ thread_id: string; body: string }>("SELECT thread_id, body FROM messages WHERE author_kind = 'system' AND thread_id IS NOT NULL");
    expect(said).toEqual([{ thread_id: stale.id, body: idleResolvedMessage("en") }]);
    // The coordinator is not woken for it.
    expect(await sql("SELECT payload FROM coordinator_inbox WHERE kind = 'finished'")).toEqual([]);
    // Threads that answered are left, so there is a next look.
    expect((await sweeps()).length).toBeGreaterThan(0);
  });

  it("keeps a thread with an open pull request or a routine still to run, and one whose agent has a turn due", async () => {
    const { project, agent, open } = await setup();
    const pull = await open("pull", 20);
    const routine = await open("routine", 20);
    const busy = await open("busy", 20);
    const stale = await open("stale", 20);
    const n = Math.floor(Math.random() * 1e9);
    await env.DB.prepare(
      `INSERT INTO pull_requests (repo_id, number, full_name, installation_id, project_id, thread_id, url, title, state, draft, head_sha, head_ref, created_at, updated_at)
       VALUES (?, ?, 'acme/app', 42, ?, ?, ?, 'Fix', 'open', 0, 'sha', 'fix', ?, ?)`,
    )
      .bind(n, n, project.id, pull.id, `https://github.com/acme/app/pull/${n}`, Date.now(), Date.now())
      .run();
    await agent.createRoutine({ name: "Weekly", prompt: "look", schedule: { kind: "cron", cron: "0 9 * * 1" }, target: { kind: "thread", threadId: routine.id } } as never, "x");
    const busyAgent = await getAgentByName(env.THREAD_AGENT, busy.id);
    await runInDurableObject(busyAgent as unknown as DurableObjectStub, (_, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('dirty', '1')");
    });

    await agent.resolveIdleThreads();

    const resolved = (await agent.listThreads()).filter((t: Thread) => t.resolved).map((t: Thread) => t.id);
    expect(resolved).toEqual([stale.id]);
  });

  it("leaves an archived project's threads alone until it is brought back", async () => {
    const { token, project, agent, open, sweeps } = await setup();
    const stale = await open("stale", 8);
    const archive = (archived: boolean) => api(`/api/projects/${project.id}/archive`, { method: "PUT", token, body: JSON.stringify({ archived }) });
    expect((await archive(true)).status).toBe(200);
    await agent.resolveIdleThreads();
    expect((await agent.listThreads()).find((t: Thread) => t.id === stale.id)?.resolved).toBe(false);
    expect((await sweeps()).length).toBeGreaterThan(0);
    expect((await archive(false)).status).toBe(200);
    await agent.resolveIdleThreads();
    expect((await agent.listThreads()).find((t: Thread) => t.id === stale.id)?.resolved).toBe(true);
  });

  it("plans one look when a thread answers, and none once nothing is left", async () => {
    const { agent, open, sweeps } = await setup();
    await open("a", 8);
    await open("b", 8);
    expect(await sweeps()).toHaveLength(1);
    const [planned] = await sweeps();
    await runInDurableObject(agent as unknown as DurableObjectStub, (instance: ProjectAgent) => instance.cancelSchedule(planned!));
    await agent.resolveIdleThreads();
    expect(await sweeps()).toEqual([]);
  });
});

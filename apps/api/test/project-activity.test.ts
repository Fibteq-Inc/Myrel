import type { Project } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function activity(token: string, id: string) {
  const res = await api("/api/projects", { token });
  const { projects } = (await res.json()) as { projects: Project[] };
  return projects.find((p) => p.id === id)?.activity;
}

describe("project activity", () => {
  it("shows working and waiting threads on the project list", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Myrel" }) });
    const { project } = (await res.json()) as { project: Project };
    expect(project.activity).toEqual({ working: 0, waiting: 0 });

    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "do it" });
    const a = await agent.createThread(root.id, "First");
    const other = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "and this" });
    const b = await agent.createThread(other.id, "Second");
    await agent.setActivity(null, true);
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 3, waiting: 0, cards: [] }));

    await agent.setActivity(null, false);
    await agent.updateThread(a.id, { status: "blocked" });
    await agent.updateThread(b.id, { status: "done", resolved: true });
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 0, waiting: 1, cards: [] }));
  });

  it("counts a thread as waiting only when a person has to act", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Waiting" }) });
    const { project } = (await res.json()) as { project: Project };
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "do it" });
    const thread = await agent.createThread(root.id, "First");

    await agent.updateThread(thread.id, { status: "review_ready" });
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 0, waiting: 0, cards: [] }));

    await agent.updateThread(thread.id, { status: "review_ready", needs: "decision" });
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 0, waiting: 1, cards: [] }));

    // Back at work, what it asked is settled.
    expect((await agent.updateThread(thread.id, { status: "working" }))?.needs).toBeNull();
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 1, waiting: 0, cards: [] }));

    await agent.updateThread(thread.id, { status: "failed" });
    await vi.waitFor(async () => expect(await activity(token, project.id)).toEqual({ working: 0, waiting: 1, cards: [] }));
  });

  it("lists threads at work and waiting on a person, without the coordinator, and those that replied apart", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Live" }) });
    const { project } = (await res.json()) as { project: Project };
    const listed = async () => {
      const { projects } = (await (await api("/api/projects", { token })).json()) as { projects: Project[] };
      return projects.find((p) => p.id === project.id);
    };
    const live = async () => (await listed())?.live;
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const rootA = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "a" });
    const a = await agent.createThread(rootA.id, "First");
    const rootB = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "b" });
    const b = await agent.createThread(rootB.id, "Second");
    const rootC = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "c" });
    const c = await agent.createThread(rootC.id, "Third");

    await agent.setActivity(null, true);
    await agent.setActivity(a.id, true);
    await agent.updateThread(a.id, { statusText: "Plan\n✓ Read\n✱ Write\n○ Ship" });
    await agent.updateThread(b.id, { status: "review_ready", needs: "decision" });
    await agent.updateThread(c.id, { status: "review_ready" });
    await vi.waitFor(async () => {
      expect((await live())?.map((l) => [l.title, l.state, l.needs])).toEqual([
        ["Second", "waiting", "decision"],
        ["First", "working", null],
      ]);
    });
    // One that replied and asks nothing is not done until it is closed; older apps never see it in `live`.
    expect((await listed())?.replied?.map((l) => [l.title, l.state])).toEqual([["Third", "replied"]]);

    await agent.setActivity(a.id, false);
    await agent.setActivity(null, false);
    await agent.updateThread(c.id, { status: "done", resolved: true });
    await agent.updateThread(b.id, { status: "done", resolved: true });
    await vi.waitFor(async () => expect((await live())?.map((l) => [l.title, l.state])).toEqual([["First", "queued"]]));
    expect((await listed())?.replied).toEqual([]);
  });

  it("puts a thread that really runs back to work when the project forgot it", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Restart" }) });
    const { project } = (await res.json()) as { project: Project };
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "a" });
    const thread = await agent.createThread(root.id, "First");
    const live = async () => {
      const { projects } = (await (await api("/api/projects", { token })).json()) as { projects: Project[] };
      return projects.find((p) => p.id === project.id)?.live;
    };

    // The thread's own agent holds a running turn, as a computer's held turn does.
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await runInDurableObject(threadAgent as unknown as DurableObjectStub, async (_, state) => {
      const spec = { taskId: "task_running", title: "x", prompt: "x", timeoutSec: 60 };
      state.storage.sql.exec(
        "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, 'local', 'running', '{}', 'en', ?)",
        spec.taskId,
        JSON.stringify(spec),
        new Date().toISOString(),
      );
    });
    expect(await threadAgent.turnState()).toBe("running");

    // The project marks it working but nobody told it a turn runs (its object started again): it reads as queued.
    await agent.updateThread(thread.id, { status: "working" });
    await vi.waitFor(async () => expect((await live())?.map((l) => l.state)).toEqual(["queued"]));

    // What starting does: the threads that say they run go back into the activity map.
    await agent.restoreActivity();
    await vi.waitFor(async () => expect((await live())?.map((l) => l.state)).toEqual(["working"]));
  });

  it("writes a plan step moving alone at most once in a while", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Steps" }) });
    const { project } = (await res.json()) as { project: Project };
    const first = async () => {
      const { projects } = (await (await api("/api/projects", { token })).json()) as { projects: Project[] };
      return projects.find((p) => p.id === project.id)?.live?.[0];
    };
    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const root = await agent.sendMessage({ threadId: null, authorKind: "user", authorId: "x", body: "a" });
    const thread = await agent.createThread(root.id, "First");
    await agent.updateThread(thread.id, { statusText: "Plan\n✱ One\n○ Two" });
    await agent.setActivity(thread.id, true);
    await vi.waitFor(async () => expect((await first())?.state).toBe("working"));
    expect(await first()).toMatchObject({ step: "One", progress: "0/2" });

    await agent.updateThread(thread.id, { statusText: "Plan\n✓ One\n✱ Two" });
    // Too soon to write again; a change in state goes through at once and carries the new step.
    expect((await first())?.step).toBe("One");
    await agent.setActivity(null, true);
    await agent.updateThread(thread.id, { title: "Renamed" });
    await vi.waitFor(async () => expect(await first()).toMatchObject({ title: "Renamed", step: "Two", progress: "1/2" }));
  });

  it("marks the latest activity when an agent starts or stops, not on anything else", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Latest" }) });
    const { project } = (await res.json()) as { project: Project };
    const latest = async () => {
      const { projects } = (await (await api("/api/projects", { token })).json()) as { projects: Project[] };
      return projects.find((p) => p.id === project.id);
    };

    const agent = await getAgentByName(env.PROJECT_AGENT, project.id);
    await agent.setActivity(null, false);
    expect((await latest())?.lastActivityAt).toBe(project.createdAt);

    await agent.setActivity(null, true);
    await vi.waitFor(async () => expect((await latest())?.activity?.working).toBe(1));
    const started = (await latest())?.lastActivityAt ?? "";
    expect(started > project.createdAt).toBe(true);

    // A new label on the same work is not a new activity.
    await agent.setActivity(null, true, "Reading");
    expect((await latest())?.lastActivityAt).toBe(started);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await agent.setActivity(null, false);
    await vi.waitFor(async () => expect((await latest())?.activity?.working).toBe(0));
    expect(((await latest())?.lastActivityAt ?? "") > started).toBe(true);
  });

  it("shows this month's and all-time model cost on the project list", async () => {
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "T" }),
    });
    const token = signUp.headers.get("set-auth-token")!;
    const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Costs" }) });
    const { project } = (await res.json()) as { project: Project };

    const now = new Date();
    const lastMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1;
    const insert = env.DB.prepare(
      `INSERT INTO usage_events (id, created_at, project_id, agent, turn_id, provider, model, input_tokens, output_tokens, cost_micros, latency_ms)
       VALUES (?1, ?2, ?3, 'coordinator', 't', 'openai', 'm', 1, 1, ?4, 1)`,
    );
    await env.DB.batch([
      insert.bind(crypto.randomUUID(), lastMonth, project.id, 2_000_000),
      insert.bind(crypto.randomUUID(), now.getTime(), project.id, 250_000),
      insert.bind(crypto.randomUUID(), now.getTime(), project.id, null),
    ]);

    const list = (await (await api("/api/projects", { token })).json()) as { projects: Project[] };
    expect(list.projects.find((p) => p.id === project.id)?.cost).toEqual({ monthMicros: 250_000, totalMicros: 2_250_000 });
  });
});

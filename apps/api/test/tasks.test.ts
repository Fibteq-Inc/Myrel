import { type Message, type Project, type ServerEvent, type Task } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { hashAgentToken } from "../src/agents/harness-agent";
import type { ThreadAgent } from "../src/agents/thread-agent";
import { setExtensions } from "../src/extensions";
import { readWorkspace, threadWorkspace } from "../src/sandbox/workspace";
import { toBase64 } from "../src/skills/store";
import { resetFakeModel } from "./fake-llm";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function until<T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 200; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A project with one thread whose agent is ready, and a socket listening to it. */
async function threadSetup() {
  const email = `u${crypto.randomUUID()}@example.com`;
  const signUp = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password: "correct-horse-battery", name: "İsmail" }),
  });
  const token = signUp.headers.get("set-auth-token")!;
  const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Myrel" }) });
  const { project } = (await res.json()) as { project: Project };
  const ws = (await api(`/api/projects/${project.id}/ws?token=${encodeURIComponent(token)}`, {
    headers: { upgrade: "websocket" },
  })).webSocket!;
  const events: ServerEvent[] = [];
  ws.addEventListener("message", (e) => events.push(JSON.parse(e.data as string) as ServerEvent));
  ws.accept();

  const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
  const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: "testleri çalıştır" });
  const thread = await projectAgent.createThread(root.id, "Testler");
  const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
  return { project, token, ws, events, projectAgent, threadAgent, thread };
}

afterEach(resetFakeModel);

describe("the cloud agent", () => {
  it("does not start a sandbox for someone who has not verified their address", async () => {
    const { project, projectAgent } = await threadSetup();
    const email = `x${crypto.randomUUID()}@example.com`;
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email, password: "correct-horse-battery", name: "X" }),
    });
    const { user } = (await signUp.json()) as { user: { id: string } };
    await env.DB.prepare("UPDATE user SET email_verified = 0 WHERE id = ?").bind(user.id).run();
    // A member of the project: a thread works only for its members.
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)")
      .bind(project.id, user.id, Date.now())
      .run();
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: user.id, body: "çalıştır" });
    const thread = await projectAgent.createThread(root.id, "Doğrulanmamış");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Run it." });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "failed", "failed");
    const bodies = ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m: Message) => m.body);
    expect(bodies.some((b) => b.includes("Verify your email address first"))).toBe(true);
    expect(await threadAgent.getTasks()).toEqual([]);
  });

  it("runs a cloud turn with the CLI picked for the thread when the model suits it, else OpenCode and says why", async () => {
    const { project, projectAgent } = await threadSetup();
    const run = async (cli: "codex" | "claude") => {
      const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: "u", body: `testleri ${cli} ile çalıştır` });
      const t = await projectAgent.createThread(root.id, cli, null, undefined, { id: cli, options: [cli], by: "person", reason: null });
      const agent = await getAgentByName(env.THREAD_AGENT, t.id);
      await agent.start({ projectId: project.id, threadId: t.id, brief: "Run the tests." });
      const [task] = await until(async () => {
        const tasks = (await agent.getTasks()) as (Task & { log: { text: string }[] })[];
        return tasks[0]?.status === "failed" ? tasks : null;
      }, `the ${cli} turn`);
      const spec = await runInDurableObject(agent as unknown as DurableObjectStub, (_, state) =>
        JSON.parse(state.storage.sql.exec<{ spec: string }>("SELECT spec FROM tasks").one().spec),
      );
      return { task: task!, spec };
    };
    // The project's model (Fireworks) speaks the OpenAI API: Codex takes it.
    const codex = await run("codex");
    expect(codex.task).toMatchObject({ title: "Codex", harness: "codex", backend: "sandbox" });
    expect(codex.spec.prompt).toContain("You run as Codex in this thread's own Linux sandbox");
    // Fireworks serves its models over Anthropic's Messages API too: Claude Code takes it as well.
    const claude = await run("claude");
    expect(claude.task).toMatchObject({ title: "Claude Code", harness: "claude-code" });
    expect(claude.spec.model).toMatchObject({ provider: "fireworks", messages: true });
  });

  it("runs the thread's agent as OpenCode in its sandbox, connected to the thread's MCP endpoint", async () => {
    const { project, token, ws, events, projectAgent, threadAgent, thread } = await threadSetup();
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Run the tests." });

    // The test runtime has no container, so the sandbox reports that and the turn fails.
    const [task] = await until(async () => {
      const tasks = (await threadAgent.getTasks()) as (Task & { log: { text: string }[] })[];
      return tasks[0]?.status === "failed" ? tasks : null;
    }, "the failed turn");
    expect(task).toMatchObject({ title: "OpenCode", harness: "opencode", backend: "sandbox" });
    expect(task!.summary).toContain("container is not configured");
    expect(task!.log.map((l) => l.text)).toContain("Starting OpenCode in the sandbox…");
    // The place it held among the running turns is given back with its run.
    await until(async () => (await env.DB.prepare("SELECT 1 FROM sandbox_active WHERE id = ?").bind(task!.id).first()) === null, "the place given back");

    // What the sandbox was handed: Myrel's instructions and the thread, the model, and where to call back.
    const spec = await runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) =>
      JSON.parse(state.storage.sql.exec<{ spec: string }>("SELECT spec FROM tasks").one().spec),
    );
    expect(spec).toMatchObject({ agent: true, mcp: { url: `http://myrel.test/api/agent-mcp/${thread.id}` }, model: { provider: "fireworks" } });
    expect(spec.prompt).toContain("You run as OpenCode in this thread's own Linux sandbox");

    // The person hears what happened, in the thread's language.
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m: Message) => m.body);
    const report = await until(async () => (await bodies()).find((b) => b.startsWith('"OpenCode" görevi başarısız oldu.')), "the report");
    expect(report).toContain("container is not configured");
    // The report carries the turn's line: OpenCode in the cloud, with the project's model.
    const reported = ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).find((m: Message) => m.body === report)!;
    expect(reported.stats).toMatchObject({ runtime: "cloud", harness: "opencode", model: spec.model.id });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "failed", "failed");

    // Clients heard about the run and its output live.
    expect(events.some((e) => e.type === "task.updated" && e.task.status === "running")).toBe(true);
    await until(() => events.some((e) => e.type === "task.updated" && e.task.status === "failed"), "task.updated failed");
    expect(events.some((e) => e.type === "task.output" && e.taskId === task!.id)).toBe(true);

    // And can read the history over REST.
    const list = await api(`/api/projects/${project.id}/threads/${thread.id}/tasks`, { token });
    expect(list.status).toBe(200);
    expect(((await list.json()) as { tasks: Task[] }).tasks.map((x) => x.id)).toEqual([task!.id]);
    const missing = await api(`/api/projects/${project.id}/threads/thr_01JZZZZZZZZZZZZZZZZZZZZZZZ/tasks`, { token });
    expect(missing.status).toBe(404);
    ws.close();
  });

  it("ends a turn its sandbox lost (a deploy restarted it), on Stop or on its own check", async () => {
    const { project, threadAgent, thread } = await threadSetup();
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Run the tests." });
    await until(async () => ((await threadAgent.getTasks())[0]?.status === "failed" ? true : null), "the first turn");

    // Runs the sandbox does not know, like ones a deploy cut off mid-way.
    const lost = (id: string, agent = false) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) => {
        const spec = { taskId: id, title: "OpenCode", prompt: "x", harness: "opencode", openPr: false, timeoutSec: 60, ...(agent && { agent }) };
        const progress = { phases: { prepare: "started", clone: "pending", agent: "pending", save: "skipped", publish: "pending" }, phaseDetail: {}, todos: [], lastText: null, lastTool: null, prUrl: null, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, finished: null };
        state.storage.sql.exec(
          "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, 'sandbox', 'running', ?, 'en', ?)",
          id, JSON.stringify(spec), JSON.stringify(progress), new Date().toISOString(),
        );
      });
    const status = async (id: string) => (await threadAgent.getTasks()).find((t) => t.id === id)?.status;

    // Another run still marked running (a turn a note started meanwhile): Stop and the check act on the
    // run they name, not on whichever running row comes first.
    await lost("task_aaa_other");
    await lost("task_stop");
    expect(await threadAgent.cancelTask("task_stop")).toEqual({ ok: true });
    expect(await status("task_stop")).toBe("cancelled");

    await lost("task_check");
    await threadAgent.sandboxCheck({ taskId: "task_check" });
    const task = (await threadAgent.getTasks()).find((t) => t.id === "task_check")!;
    expect(task.status).toBe("failed");
    expect(task.summary).toContain("new version of Myrel was deployed");

    // An agent turn the sandbox lost continues on its own, like one a runner restart cut off.
    await lost("task_turn", true);
    await threadAgent.sandboxCheck({ taskId: "task_turn" });
    expect(await status("task_turn")).toBe("failed");
    const resumes = await runInDurableObject(threadAgent as unknown as DurableObjectStub, (agent: ThreadAgent) =>
      agent.getSchedules().filter((x) => x.callback === "resumeInterrupted"),
    );
    expect(resumes.map((x) => x.payload)).toEqual([{ taskId: "task_turn" }]);

    // Stopping ends the turn at once, also when the sandbox still follows a run that is slow to stop.
    await lost("task_slow");
    const sandbox = env.SANDBOX.getByName(thread.id);
    await runInDurableObject(sandbox as unknown as DurableObjectStub, (instance) => {
      (instance as unknown as { current: unknown }).current = { taskId: "task_slow", abort: new AbortController() };
    });
    expect(await threadAgent.cancelTask("task_slow")).toEqual({ ok: true });
    expect(await status("task_slow")).toBe("cancelled");
    // The run was told to stop.
    expect(await runInDurableObject(sandbox as unknown as DurableObjectStub, (instance) => {
      const current = (instance as unknown as { current: { abort: AbortController } | null }).current;
      const aborted = current?.abort.signal.aborted;
      (instance as unknown as { current: unknown }).current = null;
      return aborted;
    })).toBe(true);
  }, 20_000);

  it("lets a long turn on a person's computer run on, and gives up one whose computer went quiet", async () => {
    const { threadAgent } = await threadSetup();
    const local = (id: string, lastLineAgoMs: number) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) => {
        const sql = state.storage.sql;
        const spec = { taskId: id, title: "Claude Code", prompt: "x", harness: "claude", openPr: false, timeoutSec: 3600, runnerId: "run_gone" };
        const progress = { phases: { prepare: "skipped", clone: "skipped", agent: "started", save: "skipped", publish: "skipped" }, phaseDetail: {}, todos: [], lastText: null, lastTool: null, prUrl: null, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, finished: null };
        // Started two hours ago: past the old one-hour limit.
        sql.exec(
          "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, 'local', 'running', ?, 'en', ?)",
          id, JSON.stringify(spec), JSON.stringify(progress), new Date(Date.now() - 2 * 3600_000).toISOString(),
        );
        sql.exec("INSERT INTO task_log (task_id, stream, text, at) VALUES (?, 'system', '→ Bash', ?)", id, Date.now() - lastLineAgoMs);
      });
    const status = async (id: string) => (await threadAgent.getTasks()).find((t) => t.id === id)?.status;
    const checks = (id: string) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, (agent: ThreadAgent) =>
        agent.getSchedules().filter((x) => x.callback === "taskWatchdog" && JSON.stringify(x.payload).includes(id)).length,
      );

    // Still showing work a minute ago: it runs on and the watchdog looks again later.
    await local("task_busy", 60_000);
    await threadAgent.taskWatchdog({ taskId: "task_busy" });
    expect(await status("task_busy")).toBe("running");
    expect(await checks("task_busy")).toBe(1);

    // Its computer is offline and nothing came for over an hour: given up.
    await local("task_quiet", 70 * 60_000);
    await threadAgent.taskWatchdog({ taskId: "task_quiet" });
    expect(await status("task_quiet")).toBe("failed");
    expect(await checks("task_quiet")).toBe(0);
  });

  it("opens the model proxy to a cloud turn's token only, never a local turn's", async () => {
    const { project, thread, threadAgent } = await threadSetup();
    const running = (backend: string) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, async (_, state) => {
        const sql = state.storage.sql;
        sql.exec("DELETE FROM tasks");
        const spec = { taskId: `task_${backend}`, title: "x", prompt: "x", harness: "opencode", openPr: false, timeoutSec: 60 };
        sql.exec(
          "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, ?, 'running', '{}', 'en', ?)",
          spec.taskId, JSON.stringify(spec), backend, new Date().toISOString(),
        );
        const meta = { agent_token: await hashAgentToken("tok"), project_id: project.id, thread_id: thread.id };
        for (const [key, value] of Object.entries(meta)) {
          sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
        }
      });
    await running("local");
    expect(await threadAgent.modelCaller("tok")).toBeNull();
    await running("sandbox");
    expect(await threadAgent.modelCaller("tok")).toMatchObject({ taskId: "task_sandbox" });
    expect(await threadAgent.modelCaller("other")).toBeNull();
  });

  it("holds a cloud turn's place before the plan check and gives it back when the turn does not start", async () => {
    const { project, projectAgent, threadAgent, thread } = await threadSetup();
    const seen: { taskId?: string; held: boolean }[] = [];
    setExtensions({
      canUseSandbox: async (e, _projectId, running, taskId) => {
        if (running || !taskId) return { ok: true };
        const row = await e.DB.prepare("SELECT 1 FROM sandbox_active WHERE id = ?").bind(taskId).first();
        seen.push({ taskId, held: Boolean(row) });
        return { ok: false, reason: "Your plan runs 1 cloud turn at a time and that many are running." };
      },
    });
    try {
      await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Run the tests." });
      await until(async () => (await projectAgent.getThread(thread.id))?.status === "failed", "failed");
    } finally {
      setExtensions({});
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.held).toBe(true);
    expect(await env.DB.prepare("SELECT 1 FROM sandbox_active WHERE id = ?").bind(seen[0]!.taskId!).first()).toBeNull();
    expect(await threadAgent.getTasks()).toEqual([]);
  });

  it("keeps a cloud turn's spend where the account's other turns are checked, and bills calls that report after it ended", async () => {
    const { project, threadAgent, thread } = await threadSetup();
    const progress = { phases: {}, phaseDetail: {}, todos: [], lastText: null, lastTool: null, prUrl: null, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, finished: null };
    const task = (id: string, status: string) =>
      runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) => {
        const sql = state.storage.sql;
        const spec = { taskId: id, title: "OpenCode", prompt: "x", harness: "opencode", openPr: false, timeoutSec: 60, model: { provider: "fireworks", id: "kimi-k3" } };
        sql.exec(
          "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, 'sandbox', ?, ?, 'en', ?)",
          id, JSON.stringify(spec), status, JSON.stringify(progress), new Date().toISOString(),
        );
        for (const [key, value] of Object.entries({ project_id: project.id, thread_id: thread.id })) {
          sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
        }
      });
    await task("task_live", "running");
    await env.DB.prepare("INSERT INTO sandbox_active (id, project_id, started_at) VALUES ('task_live', ?, ?)").bind(project.id, Date.now()).run();
    await threadAgent.modelCall("task_live", { ms: 10, costUsd: 0.25 });
    await threadAgent.modelCall("task_live", { ms: 10, costUsd: null });
    expect(await env.DB.prepare("SELECT model_micros, unpriced_calls FROM sandbox_active WHERE id = 'task_live'").first()).toEqual({
      model_micros: 250_000,
      unpriced_calls: 1,
    });

    // A stream that ended after its turn: billed on its own row, priced or not.
    await task("task_done", "done");
    await threadAgent.modelCall("task_done", { ms: 10, costUsd: 0.01 });
    await threadAgent.modelCall("task_done", { ms: 10, costUsd: null });
    const { results } = await env.DB.prepare("SELECT agent, model, cost_micros, service_key FROM usage_events WHERE turn_id = 'task_done' ORDER BY cost_micros").all();
    expect(results).toEqual([
      { agent: "thread", model: "kimi-k3", cost_micros: null, service_key: 1 },
      { agent: "thread", model: "kimi-k3", cost_micros: 10_000, service_key: 1 },
    ]);
  });

  it("hands a turn a 5 MB skill whole, and only to the running turn's token", async () => {
    const { project, token, thread, threadAgent } = await threadSetup();
    // Five files of almost 1 MB each plus SKILL.md: just under the 5 MB a skill may have.
    const MB = 1024 * 1024;
    const big = (n: number) => {
      const bytes = new Uint8Array(MB - 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + n) & 0xff;
      return bytes;
    };
    const md = "---\nname: big-data\ndescription: Large reference tables.\n---\nRead data/.";
    const files = [{ path: "SKILL.md", content: toBase64(new TextEncoder().encode(md)) }];
    for (let n = 0; n < 5; n++) files.push({ path: `data/part-${n}.bin`, content: toBase64(big(n)) });
    const res = await api(`/api/projects/${project.id}/skills`, { method: "POST", token, body: JSON.stringify({ kind: "upload", files }) });
    expect(res.status, await res.clone().text()).toBe(201);
    const { skill } = (await res.json()) as { skill: { id: string; size: number } };
    expect(skill.size).toBeGreaterThan(4.9 * MB);

    await runInDurableObject(threadAgent as unknown as DurableObjectStub, async (_, state) => {
      const sql = state.storage.sql;
      const spec = { taskId: "task_skills", title: "x", prompt: "x", harness: "opencode", openPr: false, timeoutSec: 60 };
      sql.exec(
        "INSERT INTO tasks (id, spec, backend, status, progress, language, created_at) VALUES (?, ?, 'sandbox', 'running', '{}', 'en', ?)",
        spec.taskId, JSON.stringify(spec), new Date().toISOString(),
      );
      const given = [{ id: skill.id, name: "big-data", tame: false }, { id: "skill_gone", name: "gone" }];
      const meta = { agent_token: await hashAgentToken("tok"), agent_skills: JSON.stringify(given), project_id: project.id, thread_id: thread.id };
      for (const [key, value] of Object.entries(meta)) {
        sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
      }
    });
    expect((await api(`/api/agent-mcp/${thread.id}/skills`, { token: "other" })).status).toBe(401);
    const got = await api(`/api/agent-mcp/${thread.id}/skills`, { token: "tok" });
    expect(got.status).toBe(200);
    const bundle = (await got.json()) as { skills: { name: string; files: { path: string; content: string }[] }[] };
    // A skill whose files are gone is left out.
    expect(bundle.skills.map((s) => s.name)).toEqual(["big-data"]);
    expect(bundle.skills[0]!.files.map((f) => f.path).sort()).toEqual(files.map((f) => f.path).sort());
    for (const f of files) expect(bundle.skills[0]!.files.find((g) => g.path === f.path)?.content).toBe(f.content);
  }, 30_000);

  it("learns the address the sandbox calls back on when someone opens the project", async () => {
    const { ws, projectAgent } = await threadSetup();
    ws.close();
    expect(await projectAgent.publicOrigin()).toBe("http://myrel.test");
    // A project nobody opened yet does not know it, so its cloud turns say so instead of starting.
    const other = await getAgentByName(env.PROJECT_AGENT, `proj_${crypto.randomUUID()}`);
    expect(await other.publicOrigin()).toBeNull();
  });

  it("tells clients a thread stopped even when the project forgot it was working", async () => {
    const { ws, events, projectAgent, thread } = await threadSetup();
    // As after an eviction mid-turn: the in-memory activity is gone, but clients still show it.
    await projectAgent.setActivity(thread.id, false);
    await until(() => events.some((e) => e.type === "agent.activity" && e.threadId === thread.id && !e.active), "the stop");
    ws.close();
  });
});

describe("thread workspace", () => {
  it("creates the thread's repository once and hands out a bare write token", async () => {
    const repos = new Map<string, { remote: string }>();
    const tokens: [string, number][] = [];
    const notFound = Object.assign(new Error("missing"), { code: "NOT_FOUND" });
    const WORKSPACES = {
      get: async (name: string) => {
        const repo = repos.get(name);
        if (!repo) throw notFound;
        return {
          info: async () => ({ remote: repo.remote }),
          createToken: async (scope: string, ttl: number) => {
            tokens.push([scope, ttl]);
            return { plaintext: `art_v1_${"a".repeat(40)}?expires=1760000000` };
          },
        };
      },
      create: async (name: string) => {
        repos.set(name, { remote: `https://artifacts.example/myrel/${name}.git` });
        return {};
      },
    };
    const ws = await threadWorkspace({ WORKSPACES } as unknown as Env, "thr_1", 2100);
    expect(ws).toEqual({ remote: "https://artifacts.example/myrel/thread-thr_1.git", token: `art_v1_${"a".repeat(40)}` });
    await threadWorkspace({ WORKSPACES } as unknown as Env, "thr_1", 2100);
    expect([...repos.keys()]).toEqual(["thread-thr_1"]);
    expect(tokens).toEqual([["write", 2100], ["write", 2100]]);

    // Without the binding, or when Artifacts fails, tasks run without saving.
    expect(await threadWorkspace({} as Env, "thr_1", 60)).toBeNull();
    const broken = { get: async () => { throw new Error("down"); } };
    expect(await threadWorkspace({ WORKSPACES: broken } as unknown as Env, "thr_1", 60)).toBeNull();
  });
});

describe("reading a thread's workspace", () => {
  it("lists folders, reads files and returns the history, without a sandbox", async () => {
    const trees: Record<string, ArtifactsTreeEntry[]> = {
      root: [
        { name: "src", mode: "40000", hash: "t-src", type: "tree" },
        { name: "README.md", mode: "100644", hash: "b-readme", type: "blob" },
        { name: "logo.png", mode: "100644", hash: "b-png", type: "blob" },
      ],
      "t-src": [{ name: "index.ts", mode: "100644", hash: "b-index", type: "blob" }],
    };
    const blobs: Record<string, Uint8Array> = {
      "b-readme": new TextEncoder().encode("# Demo\n"),
      "b-index": new TextEncoder().encode("export {};\n"),
      "b-png": new Uint8Array([137, 80, 0, 1]),
    };
    const refs: string[] = [];
    const repo = {
      log: async ({ ref }: { ref: string }) => {
        refs.push(ref);
        return ref === "main" ? [{ hash: "c2", treeHash: "root", message: "Second", committedAt: 1760000100 }] : [];
      },
      readTree: async (hash: string) => trees[hash] ?? null,
      readBlob: async (hash: string) => (blobs[hash] ? new Blob([blobs[hash]!]) : null),
    };
    const notFound = Object.assign(new Error("missing"), { code: "NOT_FOUND" });
    const env = {
      WORKSPACES: { get: async (name: string) => { if (name !== "thread-thr_1") throw notFound; return repo; } },
    } as unknown as Env;

    const root = await readWorkspace(env, "thr_1", "main");
    expect(root).toMatchObject({
      ref: "main",
      commits: [{ hash: "c2", message: "Second", at: "2025-10-09T08:55:00.000Z" }],
      entries: [
        { name: "src", path: "src", type: "folder" },
        { name: "logo.png", path: "logo.png", type: "file" },
        { name: "README.md", path: "README.md", type: "file" },
      ],
      file: null,
    });
    expect((await readWorkspace(env, "thr_1", "main", "src"))!.entries).toEqual([{ name: "index.ts", path: "src/index.ts", type: "file" }]);
    expect((await readWorkspace(env, "thr_1", "main", "src/index.ts"))!.file).toEqual({
      path: "src/index.ts", text: "export {};\n", size: 11, truncated: false,
    });
    expect((await readWorkspace(env, "thr_1", "main", "logo.png"))!.file).toMatchObject({ text: null, size: 4 });
    // Paths cannot climb out, and missing ones say so.
    expect((await readWorkspace(env, "thr_1", "main", "../README.md"))!.file?.path).toBe("README.md");
    expect(await readWorkspace(env, "thr_1", "main", "nope")).toMatchObject({ entries: null, file: null });
    // Nothing saved on the branch, no repository, or no binding: nothing to show.
    expect(await readWorkspace(env, "thr_1", "myrel/other")).toBeNull();
    expect(await readWorkspace(env, "thr_2", "main")).toBeNull();
    expect(await readWorkspace({} as Env, "thr_1", "main")).toBeNull();
  });
});

describe("tasks from before run_task", () => {
  it("lists a thread's tasks with output only for the open ones, and hands out the others' on request", async () => {
    const { project, token, threadAgent, thread } = await threadSetup();
    await runInDurableObject(threadAgent as unknown as DurableObjectStub, (_, state) => {
      const sql = state.storage.sql;
      const add = (id: string, status: string, at: string) => {
        sql.exec(
          "INSERT INTO tasks (id, spec, backend, status, progress, created_at) VALUES (?, ?, 'local', ?, '{}', ?)",
          id, JSON.stringify({ title: id, harness: "claude" }), status, at,
        );
        sql.exec("INSERT INTO task_log (task_id, stream, text) VALUES (?, 'stdout', ?)", id, `line of ${id}`);
      };
      add("task_old", "done", "2026-11-01T10:00:00.000Z");
      add("task_running", "running", "2026-11-02T10:00:00.000Z");
      add("task_middle", "done", "2026-11-03T10:00:00.000Z");
      add("task_new", "done", "2026-11-04T10:00:00.000Z");
    });

    const list = await api(`/api/projects/${project.id}/threads/${thread.id}/tasks`, { token });
    const { tasks } = (await list.json()) as { tasks: (Task & { log?: { text: string }[] })[] };
    expect(tasks.map((x) => [x.id, x.log?.map((l) => l.text)])).toEqual([
      ["task_old", undefined],
      ["task_running", ["line of task_running"]],
      ["task_middle", undefined],
      ["task_new", ["line of task_new"]],
    ]);

    const log = await api(`/api/projects/${project.id}/threads/${thread.id}/tasks/task_old/log`, { token });
    expect(((await log.json()) as { log: { text: string }[] }).log.map((l) => l.text)).toEqual(["line of task_old"]);
    const missing = await api(`/api/projects/${project.id}/threads/${thread.id}/tasks/task_nope/log`, { token });
    expect(missing.status).toBe(404);
  });

  it("moves a thread's older local tasks into the tasks table", async () => {
    const stub = env.THREAD_AGENT.get(env.THREAD_AGENT.idFromName(`thr_${crypto.randomUUID()}`));
    await runInDurableObject(stub, async (instance: ThreadAgent, state) => {
      const sql = state.storage.sql;
      sql.exec("DROP TABLE tasks");
      sql.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, runner_id TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL,
        result TEXT, created_at TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`);
      sql.exec("INSERT INTO tasks VALUES ('task_1', 'rnr_1', 'Run pnpm test\nand report', 'done', '12 passed', '2026-10-19T10:00:00.000Z', 1)");
      (instance as unknown as { migrateLocalTasks(): void }).migrateLocalTasks();
      expect(instance.getTasks()).toMatchObject([
        { id: "task_1", title: "Run pnpm test", backend: "local", status: "done", summary: "12 passed", log: [] },
      ]);
    });
  });
});

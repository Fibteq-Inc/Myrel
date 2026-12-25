import type { Project, ProjectSettings, ProjectWorkspace, Runner, ServerToRunner, Task } from "@myrel/protocol";
import { MAX_TASK_TEXT, OWN_ACCOUNT, RUNNER_PROTOCOL_VERSION } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { UNCHANGED_NOTE } from "../src/agents/harness-agent";
import { afterEach, describe, expect, it } from "vitest";
import { resetFakeModel } from "./fake-llm";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

/** Proves it is still the person (password, no 2FA) before a step that lets the computer run code. */
async function stepUp(token: string) {
  const res = await api("/api/account/step-up", { method: "POST", token, body: JSON.stringify({ password: "correct-horse-battery" }) });
  expect(res.status).toBe(200);
}

async function signUp() {
  const res = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "İsmail" }),
  });
  return res.headers.get("set-auth-token")!;
}

async function createProject(token: string): Promise<Project> {
  const res = await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Myrel" }) });
  return ((await res.json()) as { project: Project }).project;
}

async function pair(user: string) {
  const codeRes = await api("/api/runners/pairing", { method: "POST", token: user });
  expect(codeRes.status).toBe(201);
  const { code } = (await codeRes.json()) as { code: string };
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  // Typed in lower case and without the dash, it still works.
  const res = await api("/api/runner/pair", {
    method: "POST",
    body: JSON.stringify({ code: code.replace("-", "").toLowerCase(), name: "Laptop", hostname: "mbp", platform: "darwin" }),
  });
  expect(res.status).toBe(201);
  return { code, ...((await res.json()) as { runner: { id: string }; token: string }) };
}

/** Plays the myrel-runner side of the WebSocket. */
async function connectRunner(token: string, features: string[] = [], hello: Record<string, unknown> = {}) {
  const res = await api("/api/runner/connect", { token, headers: { upgrade: "websocket" } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const frames: ServerToRunner[] = [];
  ws.addEventListener("message", (e) => {
    frames.push(JSON.parse(e.data as string) as ServerToRunner);
  });
  ws.accept();
  const send = (frame: unknown) => ws.send(JSON.stringify(frame));
  send({
    type: "hello",
    protocol: RUNNER_PROTOCOL_VERSION,
    version: "0.1.0",
    hostname: "mbp",
    platform: "darwin",
    folders: [{ path: "/Users/ismail/code/myrel", name: "myrel" }],
    clis: [{ id: "claude", version: "2.1.0" }],
    features,
    running: [],
    ...hello,
  });
  return { ws, frames, send };
}

async function until<T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 160; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A project chat socket, which also tells the project its public address (the sandbox calls back there). */
async function openChat(projectId: string, user: string) {
  const ws = (await api(`/api/projects/${projectId}/ws?token=${encodeURIComponent(user)}`, { headers: { upgrade: "websocket" } })).webSocket!;
  ws.accept();
  return ws;
}

/** Opens a thread in the project and starts its agent. */
/** The account behind a session token. */
async function idOf(token: string): Promise<string> {
  return ((await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } }).user.id;
}

/** A thread asked for by `token`'s person: a local turn runs only for the computer's owner. */
async function startThread(projectId: string, token: string) {
  const projectAgent = await getAgentByName(env.PROJECT_AGENT, projectId);
  const author = await idOf(token);
  const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "x" });
  const thread = await projectAgent.createThread(root.id, "Testler");
  const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
  await threadAgent.start({ projectId, threadId: thread.id, brief: "x" });
  return { projectAgent, threadAgent, thread, author };
}

const listRunners = async (token: string) =>
  ((await (await api("/api/runners", { token })).json()) as { runners: Runner[] }).runners;

afterEach(resetFakeModel);

describe("pairing", () => {
  it("trades a single-use code for a runner token", async () => {
    const user = await signUp();
    const { code, runner } = await pair(user);
    expect(runner.id).toMatch(/^rnr_/);

    const again = await api("/api/runner/pair", { method: "POST", body: JSON.stringify({ code, name: "Other" }) });
    expect(again.status).toBe(400);

    const list = await listRunners(user);
    expect(list).toEqual([expect.objectContaining({ id: runner.id, name: "Laptop", online: false, folders: [] })]);
    expect(await listRunners(await signUp())).toEqual([]);
  });

  it("tells a runner whether its token is still valid", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const me = (t?: string) => api("/api/runner/me", { token: t });
    expect(await (await me(token)).json()).toEqual({ runner: { id: runner.id, name: "Laptop" } });
    expect((await me()).status).toBe(401);
    expect((await api(`/api/runners/${runner.id}`, { method: "DELETE", token: user })).status).toBe(200);
    expect((await me(token)).status).toBe(401);
  });

  it("refuses connections without a valid token", async () => {
    expect((await api("/api/runner/connect", { headers: { upgrade: "websocket" } })).status).toBe(401);
    expect((await api("/api/runner/connect", { token: "art_nope", headers: { upgrade: "websocket" } })).status).toBe(401);
    expect((await api("/api/runners/pairing", { method: "POST" })).status).toBe(401);
  });
});

describe("local workspace", () => {
  it("shows the runner online with its folders and binds a project to a shared folder", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const { ws, frames } = await connectRunner(token);
    await until(() => frames.find((f) => f.type === "welcome"), "welcome");
    const online = await until(async () => (await listRunners(user)).find((r) => r.online && r.folders.length), "hello");
    expect(online).toMatchObject({ hostname: "mbp", version: "0.1.0", clis: [{ id: "claude", version: "2.1.0" }] });

    const project = await createProject(user);
    const put = (body: unknown, token = user) =>
      api(`/api/projects/${project.id}/workspace`, { method: "PUT", token, body: JSON.stringify(body) });
    expect((await put({ runnerId: runner.id, path: "/etc", cli: "claude" })).status).toBe(400);
    // Someone else's computer is not an option.
    const stranger = await pair(await signUp());
    expect((await put({ runnerId: stranger.runner.id, path: "/Users/ismail/code/myrel", cli: "claude" })).status).toBe(400);

    const ok = await put({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" });
    expect(ok.status).toBe(200);
    const get = async () =>
      ((await (await api(`/api/projects/${project.id}/workspace`, { token: user })).json()) as {
        workspace: ProjectWorkspace | null;
      }).workspace;
    expect(await get()).toMatchObject({ runnerName: "Laptop", path: "/Users/ismail/code/myrel", cli: "claude", online: true });

    ws.close();
    await until(async () => (await get())?.online === false, "offline");

    // Unpairing removes the computer and the project's folder with it.
    expect((await api(`/api/runners/${runner.id}`, { method: "DELETE", token: user })).status).toBe(200);
    expect(await get()).toBeNull();
    expect((await api("/api/runner/connect", { token, headers: { upgrade: "websocket" } })).status).toBe(401);
  });

  it("works on several of the person's computers, with the default one taking the work", { timeout: 20_000 }, async () => {
    const user = await signUp();
    const a = await pair(user);
    const b = await pair(user);
    const sideA = await connectRunner(a.token, ["cancel", "agent"]);
    const sideB = await connectRunner(b.token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user)).filter((r) => r.folders.length).length === 2, "both hellos");
    const project = await createProject(user);
    type Workspaces = { workspace: ProjectWorkspace | null; workspaces: ProjectWorkspace[] };
    const path = "/Users/ismail/code/myrel";
    const put = async (body: unknown) =>
      (await (await api(`/api/projects/${project.id}/workspace`, { method: "PUT", token: user, body: JSON.stringify(body) })).json()) as Workspaces;
    const get = async () => (await (await api(`/api/projects/${project.id}/workspace`, { token: user })).json()) as Workspaces;
    const devices = async () => (await get()).workspaces.map((w) => [w.runnerId, w.isDefault]);

    await put({ runnerId: a.runner.id, path, cli: "claude" });
    await put({ runnerId: b.runner.id, path, cli: "claude", add: true });
    expect(await devices()).toEqual([
      [a.runner.id, true],
      [b.runner.id, false],
    ]);
    const made = await api(`/api/projects/${project.id}/workspace/default`, { method: "PUT", token: user, body: JSON.stringify({ runnerId: b.runner.id }) });
    expect(((await made.json()) as Workspaces).workspace?.runnerId).toBe(b.runner.id);

    // The work goes to the default computer, not the other one.
    const chat = await openChat(project.id, user);
    const { threadAgent } = await startThread(project.id, user);
    await until(() => sideB.frames.find((f) => f.type === "task.start"), "task.start on the default computer");
    expect(sideA.frames.some((f) => f.type === "task.start")).toBe(false);
    expect((await threadAgent.getTasks())[0]).toMatchObject({ backend: "local" });

    // Taking one computer off leaves the other, which becomes the default.
    await api(`/api/projects/${project.id}/workspace?runner=${b.runner.id}`, { method: "DELETE", token: user });
    expect(await devices()).toEqual([[a.runner.id, true]]);
    // Without `add`, a computer's folder replaces the project's others, as before.
    await put({ runnerId: b.runner.id, path, cli: "claude", add: true });
    await put({ runnerId: b.runner.id, path, cli: "claude" });
    expect(await devices()).toEqual([[b.runner.id, true]]);
    chat.close();
    sideA.ws.close();
    sideB.ws.close();
  });

  it("sends a thread to the computer picked for it, keeps it there, and moves on when the default is offline", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const a = await pair(user);
    const b = await pair(user);
    const sideA = await connectRunner(a.token, ["cancel", "agent"]);
    const sideB = await connectRunner(b.token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user)).filter((r) => r.online && r.folders.length).length === 2, "both hellos");
    const project = await createProject(user);
    const path = "/Users/ismail/code/myrel";
    for (const [r, add] of [[a, false], [b, true]] as const) {
      await api(`/api/projects/${project.id}/workspace`, { method: "PUT", token: user, body: JSON.stringify({ runnerId: r.runner.id, path, cli: "claude", add }) });
    }
    const chat = await openChat(project.id, user);
    const errors: string[] = [];
    chat.addEventListener("message", (e) => {
      const event = JSON.parse(e.data as string) as { type: string; code?: string };
      if (event.type === "error") errors.push(event.code!);
    });
    const starts = (side: { frames: ServerToRunner[] }) =>
      side.frames.filter((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start");

    // The first turn runs on the default computer, and the thread stays with it.
    const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
    const first = await until(() => starts(sideA)[0], "task.start on the default computer");
    // Stored as the task goes out, so under load it can land just after task.start.
    await until(async () => (await projectAgent.getThread(thread.id))?.runner, "stuck to the default computer");
    expect((await projectAgent.getThread(thread.id))?.runner).toEqual({ id: a.runner.id, by: "auto", reason: null });
    sideA.send({ type: "task.done", taskId: first.taskId, ok: true, result: "Done." });
    await until(async () => (await threadAgent.getTasks())[0]?.status === "done", "first turn done");

    // Someone else's computer is not one to pick; one of the project's that is theirs is.
    const stranger = await pair(await signUp());
    chat.send(JSON.stringify({ type: "thread.runner", threadId: thread.id, runnerId: stranger.runner.id }));
    await until(() => errors.includes("no_runner"), "refusal");
    chat.send(JSON.stringify({ type: "thread.runner", threadId: thread.id, runnerId: b.runner.id }));
    await until(async () => (await projectAgent.getThread(thread.id))?.runner?.id === b.runner.id, "the pick");
    const next = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "again" });
    await threadAgent.wake({ kind: "message", messageId: next.id });
    await until(() => starts(sideB)[0], "task.start on the picked computer");
    expect(starts(sideA)).toHaveLength(1);
    expect((await projectAgent.getThread(thread.id))?.runner).toEqual({ id: b.runner.id, by: "person", reason: null });

    // With the default offline, a new thread goes to the person's other computer in the project.
    sideA.ws.close();
    await until(async () => !(await listRunners(user)).find((r) => r.id === a.runner.id)?.online, "default offline");
    const other = await startThread(project.id, user);
    await until(() => starts(sideB)[1], "task.start on the other computer");
    await until(async () => (await other.projectAgent.getThread(other.thread.id))?.runner, "stuck to the other computer");
    expect((await other.projectAgent.getThread(other.thread.id))?.runner).toEqual({ id: b.runner.id, by: "auto", reason: null });
    chat.close();
    sideB.ws.close();
  });

  it("gives the project's permission rules to a runner that applies them, and says so on one that cannot", { timeout: 30_000 }, async () => {
    const rules = [{ action: "deny", tool: "bash", pattern: "rm *" }];
    for (const features of [["cancel", "agent", "permission-rules"], ["cancel", "agent"]]) {
      const user = await signUp();
      const { runner, token } = await pair(user);
      const side = await connectRunner(token, features);
      await until(async () => (await listRunners(user))[0]?.online, "hello");
      const project = await createProject(user);
      await api(`/api/projects/${project.id}/workspace`, {
        method: "PUT",
        token: user,
        body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
      });
      await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ permissionRules: rules }) });
      const { threadAgent } = await startThread(project.id, user);
      const start = await until(() => side.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"), "task.start");
      if (features.includes("permission-rules")) {
        expect(start.rules).toEqual(rules);
      } else {
        expect(start.rules).toBeUndefined();
        await until(async () => (await threadAgent.getTasks())[0]?.log.some((l) => l.text.includes("too old to apply them")), "the outdated note");
      }
      side.ws.close();
    }
  });

  it("sends a thread to the cloud when anyone in the project picks it, with the owner's computer online", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const side = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.online, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
    const first = await until(() => side.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"), "task.start");
    side.send({ type: "task.done", taskId: first.taskId, ok: true, result: "Done." });
    await until(async () => (await threadAgent.getTasks())[0]?.status === "done", "first turn done");

    // A member without a computer in the project sends it to the cloud: the next turn works there.
    const member = await signUp();
    const memberId = await idOf(member);
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)")
      .bind(project.id, memberId, Date.now())
      .run();
    const chat = await openChat(project.id, member);
    chat.send(JSON.stringify({ type: "thread.runner", threadId: thread.id, runnerId: "cloud" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.runner?.id === "cloud", "the cloud pick");
    expect((await projectAgent.getThread(thread.id))?.runner).toEqual({ id: "cloud", by: "person", reason: null });
    const next = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "again" });
    await threadAgent.wake({ kind: "message", messageId: next.id });
    await until(async () => (await threadAgent.getTasks())[1]?.status === "failed", "cloud turn");
    expect((await threadAgent.getTasks())[1]).toMatchObject({ backend: "sandbox" });
    expect(side.frames.filter((f) => f.type === "task.start")).toHaveLength(1);

    // The default again: back to the owner's computer.
    chat.send(JSON.stringify({ type: "thread.runner", threadId: thread.id, runnerId: null }));
    await until(async () => (await projectAgent.getThread(thread.id))?.runner === null, "back to the default");
    chat.close();
    side.ws.close();
  });

  it("browses and shares the computer's folders from the web app", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const dirs = (path = "") => api(`/api/runners/${runner.id}/dirs?path=${encodeURIComponent(path)}`, { token: user });
    const share = (path: string, as = user) =>
      api(`/api/runners/${runner.id}/folders`, { method: "POST", token: as, body: JSON.stringify({ path }) });
    const unshare = (path: string) =>
      api(`/api/runners/${runner.id}/folders?path=${encodeURIComponent(path)}`, { method: "DELETE", token: user });
    const failure = async (res: Response) => ({ status: res.status, ...((await res.json()) as { message?: string }) });

    expect(await failure(await dirs())).toMatchObject({ status: 409, message: expect.stringContaining("offline") });

    // A runner from before this feature is asked to update instead of being sent frames it does not know.
    const old = await connectRunner(token);
    await until(async () => (await listRunners(user)).find((r) => r.online && r.folders.length), "hello");
    expect(await failure(await dirs())).toMatchObject({ status: 409, message: expect.stringContaining("Update myrel-runner") });
    old.ws.close();

    const { ws, frames, send } = await connectRunner(token, ["folders", "from-the-future"]);
    let folders = [{ path: "/Users/ismail/code/myrel", name: "myrel" }];
    ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type === "dirs.list") {
        if (frame.path === "/nope") return send({ type: "request.failed", requestId: frame.requestId, message: "/nope does not exist" });
        send({
          type: "dirs",
          requestId: frame.requestId,
          path: frame.path ?? "/Users/ismail",
          parent: "/Users",
          home: "/Users/ismail",
          dirs: [{ name: "code", path: "/Users/ismail/code" }],
        });
      }
      if (frame.type === "folder.share") {
        folders = [...folders, { path: frame.path, name: frame.path.split("/").at(-1)! }];
        send({ type: "folders", requestId: frame.requestId, folders });
      }
      if (frame.type === "folder.unshare") {
        folders = folders.filter((f) => f.path !== frame.path);
        send({ type: "folders", requestId: frame.requestId, folders });
      }
    });
    await until(() => frames.find((f) => f.type === "welcome"), "welcome");
    expect(await until(async () => (await listRunners(user)).find((r) => r.features.includes("folders")), "features")).toMatchObject({
      features: ["folders"],
    });

    const listing = await dirs();
    expect(listing.status).toBe(200);
    expect(await listing.json()).toEqual({
      path: "/Users/ismail",
      parent: "/Users",
      home: "/Users/ismail",
      dirs: [{ name: "code", path: "/Users/ismail/code" }],
    });
    expect(await failure(await dirs("/nope"))).toMatchObject({ status: 409, message: "/nope does not exist" });

    // Making a folder needs a runner with "mkdir"; this one is asked to update.
    const mkdir = (path: string, name: string) =>
      api(`/api/runners/${runner.id}/dirs`, { method: "POST", token: user, body: JSON.stringify({ path, name }) });
    expect(await failure(await mkdir("/Users/ismail/code", "site"))).toMatchObject({ status: 409, message: expect.stringContaining("make new folders") });
    expect((await mkdir("/Users/ismail/code", "../etc")).status).toBe(400);

    // Only the computer's owner can browse or share.
    expect((await share("/Users/ismail/code/site", await signUp())).status).toBe(404);
    expect((await share("/Users/ismail/code/site")).status).toBe(200);
    const [after] = await listRunners(user);
    expect(after!.folders.map((f) => f.path)).toEqual(["/Users/ismail/code/myrel", "/Users/ismail/code/site"]);

    // Stopping sharing a folder takes it away from projects working in it, and from those that also allowed it.
    const project = await createProject(user);
    const other = await createProject(user);
    const body = JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/site", cli: "claude" });
    expect((await api(`/api/projects/${project.id}/workspace`, { method: "PUT", token: user, body })).status).toBe(200);
    const main = JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" });
    expect((await api(`/api/projects/${other.id}/workspace`, { method: "PUT", token: user, body: main })).status).toBe(200);
    const allow = JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/site" });
    expect((await api(`/api/projects/${other.id}/workspace/folders`, { method: "POST", token: user, body: allow })).status).toBe(200);
    expect((await unshare("/Users/ismail/code/site")).status).toBe(200);
    const workspace = await api(`/api/projects/${project.id}/workspace`, { token: user });
    expect(((await workspace.json()) as { workspace: unknown }).workspace).toBeNull();
    const kept = await api(`/api/projects/${other.id}/workspace`, { token: user });
    expect(((await kept.json()) as { workspace: { path: string; folders: string[] } }).workspace).toMatchObject({
      path: "/Users/ismail/code/myrel",
      folders: [],
    });
    expect((await listRunners(user))[0]!.folders.map((f) => f.path)).toEqual(["/Users/ismail/code/myrel"]);
    ws.close();

    // A runner with "mkdir" makes the folder and answers with its listing, which the picker opens.
    const newer = await connectRunner(token, ["folders", "mkdir"]);
    newer.ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type !== "dir.create") return;
      if (frame.name === "taken") return newer.send({ type: "request.failed", requestId: frame.requestId, message: "taken already exists here." });
      const made = `${frame.path}/${frame.name}`;
      newer.send({ type: "dirs", requestId: frame.requestId, path: made, parent: frame.path, home: "/Users/ismail", dirs: [] });
    });
    await until(async () => (await listRunners(user)).find((r) => r.features.includes("mkdir")), "mkdir feature");
    const made = await mkdir("/Users/ismail/code", " site ");
    expect(made.status).toBe(201);
    expect(await made.json()).toEqual({ path: "/Users/ismail/code/site", parent: "/Users/ismail/code", home: "/Users/ismail", dirs: [] });
    expect(await failure(await mkdir("/Users/ismail/code", "taken"))).toMatchObject({ status: 409, message: "taken already exists here." });
    newer.ws.close();
  });

  it("manages Claude Code accounts and redacted settings through the runner", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const side = await connectRunner(token, ["claude-manage"]);
    const loginId = "11111111-1111-4111-8111-111111111111";
    const editorId = "22222222-2222-4222-8222-222222222222";
    const revision = "a".repeat(64);
    let written: Extract<ServerToRunner, { type: "claude.settings.write" }> | undefined;
    side.ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type === "claude.add") {
        side.send({
          type: "claude.login",
          requestId: frame.requestId,
          loginId,
          account: { id: "work", name: frame.name },
          authorizeUrl: "https://claude.ai/oauth/authorize?test-state",
        });
      }
      if (frame.type === "claude.login") {
        expect(frame.code).toBe("test-code");
        side.send({ type: "claude.account", requestId: frame.requestId, account: { id: "work", name: "Work" } });
      }
      if (frame.type === "claude.cancel") side.send({ type: "claude.cancelled", requestId: frame.requestId, loginId: frame.loginId });
      if (frame.type === "claude.settings.read") {
        side.send({ type: "claude.settings", requestId: frame.requestId, editorId, revision, content: '{"token":"__MYREL_HIDDEN_test__"}' });
      }
      if (frame.type === "claude.settings.write") {
        written = frame;
        side.send({ type: "claude.settings", requestId: frame.requestId, editorId, revision, content: frame.content });
      }
    });
    await until(() => side.frames.find((f) => f.type === "welcome"), "welcome");

    const start = await api(`/api/runners/${runner.id}/claude/accounts`, { method: "POST", token: user, body: JSON.stringify({ name: "Work" }) });
    expect(start.status).toBe(201);
    expect(await start.json()).toEqual({
      loginId,
      account: { id: "work", name: "Work" },
      authorizeUrl: "https://claude.ai/oauth/authorize?test-state",
    });
    const complete = await api(`/api/runners/${runner.id}/claude/login`, {
      method: "POST",
      token: user,
      body: JSON.stringify({ loginId, code: "test-code" }),
    });
    expect(complete.status).toBe(200);
    expect(await complete.json()).toEqual({ account: { id: "work", name: "Work" } });

    const read = await api(`/api/runners/${runner.id}/claude/settings?account=work`, { token: user });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ editorId, revision, content: '{"token":"__MYREL_HIDDEN_test__"}' });
    // Writing it asks the person to prove it is them first (step-up.ts).
    await stepUp(user);
    const write = await api(`/api/runners/${runner.id}/claude/settings`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ account: "work", editorId, content: '{"token":"__MYREL_HIDDEN_test__","model":"opus"}' }),
    });
    expect(write.status).toBe(200);
    expect(written).toMatchObject({ account: "work", editorId, content: '{"token":"__MYREL_HIDDEN_test__","model":"opus"}' });
    expect((await api(`/api/runners/${runner.id}/claude/login?loginId=${loginId}`, { method: "DELETE", token: user })).status).toBe(200);

    // Only the computer's owner can manage it, and malformed input never reaches the runner.
    const stranger = await signUp();
    expect((await api(`/api/runners/${runner.id}/claude/settings`, { token: stranger })).status).toBe(404);
    expect((await api(`/api/runners/${runner.id}/claude/accounts`, { method: "POST", token: user, body: JSON.stringify({ name: "" }) })).status).toBe(400);
    expect((await api(`/api/runners/${runner.id}/claude/settings`, { method: "PUT", token: user, body: JSON.stringify({ editorId }) })).status).toBe(400);
    side.ws.close();
  });

  it("runs a command connector's sign-in on its setter's own computer only, keeping the code off the server", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const side = await connectRunner(token, ["connector-login"]);
    const loginId = "33333333-3333-4333-8333-333333333333";
    const seen: ServerToRunner[] = [];
    side.ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type === "connector.login.start") {
        seen.push(frame);
        side.send({ type: "connector.login", requestId: frame.requestId, loginId, url: "https://auth.firebase.tools/login?session=abc", userCode: "2963A", needsCode: true });
      }
      if (frame.type === "connector.login.finish") {
        seen.push(frame);
        side.send({ type: "connector.login.status", requestId: frame.requestId, signedIn: frame.code === "4/good" });
      }
      if (frame.type === "connector.login.check") side.send({ type: "connector.login.status", requestId: frame.requestId, signedIn: false });
      if (frame.type === "connector.login.cancel") side.send({ type: "connector.login.cancelled", requestId: frame.requestId, loginId: frame.loginId });
    });
    await until(() => side.frames.find((f) => f.type === "welcome"), "welcome");

    const project = await createProject(user);
    const signIn = { login: "firebase login --no-localhost", finish: "firebase login {code}", status: "firebase projects:list" };
    const created = await api(`/api/projects/${project.id}/connectors`, {
      method: "POST",
      token: user,
      body: JSON.stringify({ transport: "stdio", name: "Firebase", command: "firebase", args: ["mcp"], runsOn: "local", signIn }),
    });
    expect(created.status).toBe(201);
    const { connector } = (await created.json()) as { connector: { id: string; signIn: unknown; setBy: string } };
    expect(connector.signIn).toEqual(signIn);
    expect(connector.setBy).toBe(await idOf(user));
    const base = `/api/projects/${project.id}/connectors/${connector.id}/sign-in`;

    const start = await api(base, { method: "POST", token: user, body: JSON.stringify({ runnerId: runner.id }) });
    expect(start.status).toBe(200);
    expect(await start.json()).toEqual({ login: { loginId, url: "https://auth.firebase.tools/login?session=abc", userCode: "2963A", needsCode: true } });
    expect(seen[0]).toMatchObject({ type: "connector.login.start", signIn });
    const check = await api(`${base}/check`, { method: "POST", token: user, body: JSON.stringify({ runnerId: runner.id }) });
    expect(await check.json()).toEqual({ signedIn: false });
    const finish = await api(`${base}/finish`, { method: "POST", token: user, body: JSON.stringify({ runnerId: runner.id, loginId, code: "4/good" }) });
    expect(await finish.json()).toEqual({ signedIn: true });
    expect((await api(`${base}?runnerId=${runner.id}&loginId=${loginId}`, { method: "DELETE", token: user })).status).toBe(200);
    // A code that could be read as more than one word never reaches the computer.
    const odd = await api(`${base}/finish`, { method: "POST", token: user, body: JSON.stringify({ runnerId: runner.id, loginId, code: "a b; rm -rf ~" }) });
    expect(odd.status).toBe(400);

    // Someone else's computer is not theirs to run it on, and another admin did not set this command.
    const stranger = await signUp();
    const theirs = await pair(stranger);
    expect((await api(base, { method: "POST", token: user, body: JSON.stringify({ runnerId: theirs.runner.id }) })).status).toBe(404);
    const admin = await signUp();
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)").bind(project.id, await idOf(admin), "admin", Date.now()).run();
    const adminMac = await pair(admin);
    expect((await api(base, { method: "POST", token: admin, body: JSON.stringify({ runnerId: adminMac.runner.id }) })).status).toBe(403);
    // Changing the sign-in makes it theirs: it now starts on their computers, not the first person's.
    const patched = await api(`/api/projects/${project.id}/connectors/${connector.id}`, {
      method: "PATCH",
      token: admin,
      body: JSON.stringify({ signIn: { login: "firebase login --no-localhost --reauth", finish: "firebase login {code}" } }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { connector: { setBy: string } }).connector.setBy).toBe(await idOf(admin));
    expect((await api(base, { method: "POST", token: user, body: JSON.stringify({ runnerId: runner.id }) })).status).toBe(403);
    expect(seen.filter((f) => f.type === "connector.login.start")).toHaveLength(1);
    side.ws.close();
  });

  it("lets the person's Claude Code be the thread's agent, talking through Myrel's tools over MCP", { timeout: 20_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const author = await idOf(user);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "README'yi özetle" });
    const thread = await projectAgent.createThread(root.id, "README özeti");
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "Summarize the README." });

    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const starts = () => runnerSide.frames.filter((f): f is Start => f.type === "task.start");
    const start = await until(() => starts()[0], "agent task.start");
    expect(start.agent?.mcpPath).toBe(`/api/agent-mcp/${thread.id}`);
    expect(start.prompt).toContain("You run as Claude Code on the person's own computer");
    expect(start.prompt).toContain("Summarize the README.");

    const mcp = (body: unknown, bearer = start.agent!.token) =>
      api(start.agent!.mcpPath, { method: "POST", headers: { authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
    expect((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "x".repeat(43))).status).toBe(401);
    expect((await api(start.agent!.mcpPath)).status).toBe(405);

    const init = (await (await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as {
      result: { protocolVersion: string };
    };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const list = (await (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["reply", "update_plan", "ask_decision", "request_coordinator", "memory_read"]));
    expect(names).not.toContain("run_task");

    const call = (id: number, name: string, args: unknown) => mcp({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const planned = (await (await call(3, "update_plan", { title: "README", steps: [{ text: "Oku", state: "active" }] })).json()) as {
      result: { isError: boolean };
    };
    expect(planned.result.isError).toBe(false);
    // The CLI's usage so far, as the runner reports it; only usage, so no new step is shown.
    runnerSide.send({ type: "task.progress", taskId: start.taskId, text: "", usage: { inputTokens: 1200, outputTokens: 80, model: "claude-sonnet-5-5" } });
    await new Promise((r) => setTimeout(r, 200));
    await call(4, "reply", { text: "README'yi okuyorum." });
    const messages = async () => (await projectAgent.getThreadContext(thread.id))?.messages ?? [];
    const bodies = async () => (await messages()).map((m) => m.body);
    expect(await bodies()).toContain("README'yi okuyorum.");
    // Its reply carries the line the coordinator's do: where, which CLI and model, tokens; no price on their own CLI.
    const first = (await messages()).find((m) => m.body === "README'yi okuyorum.")!;
    expect(first.stats).toMatchObject({
      runtime: "local",
      harness: "claude",
      model: "claude-sonnet-5-5",
      inputTokens: 1200,
      outputTokens: 80,
      costMicros: null,
    });

    // Long messages make the thread outgrow the runner's prompt limit: the oldest ones are left out.
    for (let i = 0; i < 4; i++) {
      await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: `uzun ${i} ${"x".repeat(30_000)}` });
    }
    // A message during the turn waits for it instead of starting a second agent.
    const followUp = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "kısa tut" });
    await threadAgent.wake({ kind: "message", messageId: followUp.id });
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toHaveLength(1);

    runnerSide.send({
      type: "task.done",
      taskId: start.taskId,
      ok: true,
      result: "Summary posted.",
      usage: { inputTokens: 1500, outputTokens: 120, cachedInputTokens: 900, modelMs: 2000, model: "claude-sonnet-5-5" },
    });
    // What it used after its last reply joins that reply.
    await until(async () => (await messages()).find((m) => m.id === first.id)?.stats?.inputTokens === 1500, "tail usage");
    expect((await messages()).find((m) => m.id === first.id)!.stats).toMatchObject({ outputTokens: 120, cachedInputTokens: 900, modelMs: 2000, turn: start.taskId });
    // The turn's statistics are kept apart from the billing ledger, which a person's own CLI never touches.
    const row = await until(() => env.DB.prepare("SELECT * FROM turn_stats WHERE id = ?").bind(start.taskId).first(), "the turn's row");
    expect(row).toMatchObject({
      thread_id: thread.id,
      user_id: author,
      runtime: "local",
      harness: "claude",
      model: "claude-sonnet-5-5",
      outcome: "done",
      input_tokens: 1500,
      cached_input_tokens: 900,
      output_tokens: 120,
      model_ms: 2000,
      cost_micros: 0,
    });
    expect(await env.DB.prepare("SELECT 1 FROM usage_events WHERE turn_id = ?").bind(start.taskId).first()).toBeNull();
    // Filling in the past finds the same turns, and leaves the ones already there as they are.
    await env.DB.prepare("DELETE FROM turn_stats WHERE id = ?").bind(start.taskId).run();
    await projectAgent.fillTurnHistory(null);
    expect(await env.DB.prepare("SELECT user_id, model_ms, output_tokens FROM turn_stats WHERE id = ?").bind(start.taskId).first()).toEqual({
      user_id: author,
      model_ms: 2000,
      output_tokens: 120,
    });
    expect(await env.DB.prepare("SELECT turn_history AS n FROM projects WHERE id = ?").bind(project.id).first("n")).toBe(1);
    // The turn's token dies with it, and the waiting message gets the next turn.
    await until(async () => (await mcp({ jsonrpc: "2.0", id: 5, method: "tools/list" })).status === 401, "token revoked");
    const next = await until(() => starts()[1], "next agent turn");
    expect(next.prompt).toContain("kısa tut");
    expect(next.agent?.token).not.toBe(start.agent!.token);
    // The session that continues gets only what changed: not Myrel's instructions or the brief again.
    expect(next.prompt).toContain("You are Myrel");
    expect(next.prompt).toContain("## Brief from the coordinator");
    expect(next.agent?.resume?.after).toBe(start.taskId);
    const short = next.agent!.resume!.prompt;
    expect(short.startsWith(UNCHANGED_NOTE)).toBe(true);
    expect(short).toContain("kısa tut");
    expect(short).toContain("Current time:");
    expect(short).not.toContain("You are Myrel");
    expect(short).not.toContain("## Brief from the coordinator");
    for (const prompt of [next.prompt, short]) {
      expect(prompt.length).toBeLessThanOrEqual(MAX_TASK_TEXT);
      expect(prompt).toMatch(/The \d+ oldest messages are left out/);
      expect(prompt).not.toContain("uzun 0 ");
    }
    // It replied itself, so its final message is not posted again.
    expect((await bodies()).filter((b) => b === "Summary posted.")).toHaveLength(0);

    runnerSide.send({ type: "task.done", taskId: next.taskId, ok: true, result: "Kısa özet: Myrel bir proje asistanı." });
    await until(async () => (await bodies()).includes("Kısa özet: Myrel bir proje asistanı."), "final message as reply");
    // A runner that reports no usage still gets the line, without tokens.
    expect((await messages()).find((m) => m.body.startsWith("Kısa özet"))!.stats).toMatchObject({ runtime: "local", harness: "claude", inputTokens: 0 });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "review_ready", "idle");
    runnerSide.ws.close();
  });

  it("works in the project's folders and asks the person before reaching outside them", { timeout: 30_000 }, async () => {
    const res = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "İsmail" }),
    });
    const user = res.headers.get("set-auth-token")!;
    const me = ((await res.json()) as { user: { id: string } }).user.id;
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent", "folders", "project-folders"]);
    let shared = [{ path: "/Users/ismail/code/myrel", name: "myrel" }];
    runnerSide.ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type === "folder.share") {
        shared = [...shared, { path: frame.path, name: frame.path.split("/").at(-1)! }];
        runnerSide.send({ type: "folders", requestId: frame.requestId, folders: shared });
      }
    });
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    const workspace = async () =>
      ((await (await api(`/api/projects/${project.id}/workspace`, { token: user })).json()) as { workspace: ProjectWorkspace }).workspace;
    const addFolder = (path: string) =>
      api(`/api/projects/${project.id}/workspace/folders`, { method: "POST", token: user, body: JSON.stringify({ path }) });
    // No local folder yet, so no other folders either.
    expect((await addFolder("/Users/ismail/code/myrel")).status).toBe(400);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    // Only a folder shared on that computer.
    expect((await addFolder("/Users/ismail/docs")).status).toBe(400);
    expect((await api(`/api/runners/${runner.id}/folders`, { method: "POST", token: user, body: JSON.stringify({ path: "/Users/ismail/docs" }) })).status).toBe(200);
    expect((await addFolder("/Users/ismail/docs")).status).toBe(200);
    expect((await workspace()).folders).toEqual(["/Users/ismail/docs"]);
    // A project admin who does not own the computer cannot add its other shared folders.
    const otherEmail = `u${crypto.randomUUID()}@example.com`;
    const other = (
      await api("/api/auth/sign-up/email", {
        method: "POST",
        body: JSON.stringify({ email: otherEmail, password: "correct-horse-battery", name: "Ada" }),
      })
    ).headers.get("set-auth-token")!;
    const invited = await api(`/api/projects/${project.id}/invites`, { method: "POST", token: user, body: JSON.stringify({ email: otherEmail, role: "admin" }) });
    const { invite } = (await invited.json()) as { invite: { id: string } };
    expect((await api(`/api/account/invites/${invite.id}/accept`, { method: "POST", token: other })).status).toBe(200);
    const byAdmin = await api(`/api/projects/${project.id}/workspace/folders`, { method: "POST", token: other, body: JSON.stringify({ path: "/Users/ismail/code/myrel" }) });
    expect(byAdmin.status).toBe(403);

    const { projectAgent, thread } = await startThread(project.id, user);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const start = await until(() => runnerSide.frames.find((f): f is Start => f.type === "task.start"), "task.start");
    expect(start.folders).toEqual(["/Users/ismail/docs"]);
    expect(start.prompt).toContain("/Users/ismail/code/myrel and /Users/ismail/docs");
    expect(start.prompt).toContain("Myrel asks the person for you");
    // The CLI works in a worktree, with the project's folders added.
    runnerSide.send({ type: "task.folders", taskId: start.taskId, folders: ["/Users/ismail/.myrel-runner/worktrees/x", "/Users/ismail/code/myrel", "/Users/ismail/docs"] });
    await new Promise((r) => setTimeout(r, 100));

    const mcp = (body: unknown) =>
      api(start.agent!.mcpPath, { method: "POST", headers: { authorization: `Bearer ${start.agent!.token}` }, body: JSON.stringify(body) });
    let id = 10;
    const ask = async (tool_name: string, input: Record<string, unknown>) => {
      const raw = await mcp({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "approve_access", arguments: { tool_name, input } } });
      const res = (await raw.json()) as {
        result: { content: { text: string }[] };
      };
      return JSON.parse(res.result.content[0]!.text) as { behavior: string; message?: string };
    };
    const cards = async () =>
      ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).filter((m) => m.body.includes("```decision"));
    const answer = async (body: string) => {
      const m = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: me, body });
      const agent = await getAgentByName(env.THREAD_AGENT, thread.id);
      await agent.wake({ kind: "message", messageId: m.id, body, authorId: me, seq: m.seq });
    };

    // A file inside its folders asks only when the runner is read-only, which stays as it is.
    expect(await ask("Edit", { file_path: "src/../src/a.ts" })).toMatchObject({ behavior: "deny", message: expect.stringContaining("access level") });
    expect(await cards()).toHaveLength(0);

    // Outside them, the person is asked and the step waits for the answer.
    const once = ask("Read", { file_path: "/Users/ismail/notes/todo.md" });
    const [card] = await until(async () => ((await cards()).length ? cards() : null), "folder card");
    expect(card!.body).toContain("/Users/ismail/notes");
    expect((await projectAgent.getThread(thread.id))?.status).toBe("blocked");
    // Ada, an admin of the project, does not answer for İsmail's computer.
    const ada = await idOf(other);
    const agent = await getAgentByName(env.THREAD_AGENT, thread.id);
    const byAda = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: ada, body: "Bu sefer izin ver" });
    await agent.wake({ kind: "message", messageId: byAda.id, body: byAda.body, authorId: ada, seq: byAda.seq });
    const pending = await Promise.race([once.then(() => "answered"), new Promise((r) => setTimeout(() => r("waiting"), 300))]);
    expect(pending).toBe("waiting");
    await answer("Bu sefer izin ver");
    expect((await once).behavior).toBe("allow");
    // Allowed once: the rest of this turn uses it without asking again.
    expect((await ask("Grep", { pattern: "TODO", path: "/Users/ismail/notes/2026" })).behavior).toBe("allow");
    expect(await cards()).toHaveLength(1);

    const refused = ask("Read", { file_path: "/Users/ismail/.ssh/id_ed25519" });
    await until(async () => (await cards()).length === 2, "second card");
    await answer("İzin verme");
    expect((await refused).behavior).toBe("deny");

    // Two folders at once: one card at a time, and an answer is for that card's folder only.
    const first = ask("Read", { file_path: "/Users/ismail/a/x.md" });
    await until(async () => (await cards()).length === 3, "first of two cards");
    const second = ask("Read", { file_path: "/Users/ismail/b/y.md" });
    await new Promise((r) => setTimeout(r, 300));
    expect(await cards()).toHaveLength(3);
    await answer("Bu sefer izin ver");
    expect((await first).behavior).toBe("allow");
    await until(async () => (await cards()).length === 4, "second of two cards");
    expect((await cards())[3]!.body).toContain("/Users/ismail/b");
    await answer("İzin verme");
    expect((await second).behavior).toBe("deny");

    // Added to the project: shared on the computer and listed in the project's settings.
    const always = ask("Glob", { pattern: "/Users/ismail/code/site/**/*.md" });
    await until(async () => (await cards()).length === 5, "fifth card");
    await answer("Projeye ekle");
    expect((await always).behavior).toBe("allow");
    expect((await workspace()).folders).toEqual(["/Users/ismail/docs", "/Users/ismail/code/site"]);
    expect(shared.map((f) => f.path)).toContain("/Users/ismail/code/site");

    // A command the runner does not run on its own is put to the person instead of a restart.
    const run = ask("Bash", { command: "git push -u origin myrel/readme" });
    await until(async () => (await cards()).length === 6, "command card");
    expect((await cards())[5]!.body).toContain("git push -u origin myrel/readme");
    // A folder card's answer is not an answer to it.
    await answer("Bu sefer izin ver");
    expect(await Promise.race([run.then(() => "answered"), new Promise((r) => setTimeout(() => r("waiting"), 300))])).toBe("waiting");
    await answer("Çalıştır");
    expect((await run).behavior).toBe("allow");
    // Answered, the card shrinks to the command and the card, without the explanation.
    await until(async () => !(await cards())[5]!.body.includes("erişim seviyesi"), "shortened card");
    expect((await cards())[5]!.body.startsWith("`git push -u origin myrel/readme`")).toBe(true);
    // Pull requests go through Myrel's GitHub App, never gh, whatever the person allowed.
    expect(await ask("Bash", { command: "git push && gh pr create --fill" })).toMatchObject({ behavior: "deny", message: expect.stringContaining("open_pull_request") });
    expect(await ask("Bash", { command: "gh issue create --title x" })).toMatchObject({ behavior: "deny", message: expect.stringContaining("open_issues") });
    expect(await ask("Bash", { command: "gh issue close 5" })).toMatchObject({ behavior: "deny", message: expect.stringContaining("update_issue") });
    const denied = ask("Bash", { command: "rm -rf build" });
    await until(async () => (await cards()).length === 7, "second command card");
    await answer("Çalıştırma");
    expect((await denied).behavior).toBe("deny");
    const all = ask("Bash", { command: "pnpm test" });
    await until(async () => (await cards()).length === 8, "third command card");
    await answer("Bu çalışmada hep izin ver");
    expect((await all).behavior).toBe("allow");
    // Commands are allowed for the rest of the turn.
    expect((await ask("Bash", { command: "git status" })).behavior).toBe("allow");
    expect(await cards()).toHaveLength(8);
    // A card left waiting when the turn ends closes: it no longer reads as waiting, nor takes a late tap.
    const unanswered = ask("Read", { file_path: "/Users/ismail/c/z.md" });
    await until(async () => (await cards()).length === 9, "a card nobody answers");
    // Answers to the cards did not queue another turn; Ada's message, an ordinary one, queued one.
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "Done." });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "review_ready", "idle");
    expect((await unanswered).behavior).toBe("deny");
    expect(await cards()).toHaveLength(8);
    const closed = ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).find((m) => m.body.startsWith("`/Users/ismail/c`"));
    expect(closed?.body).toBe("`/Users/ismail/c`\n\nNo answer came in time for this permission, so the agent carried on without it.");
    // The queued turn is put together after the thread goes idle, which can take a while on a busy machine.
    await until(() => runnerSide.frames.filter((f) => f.type === "task.start").length >= 2, "second turn");
    const turns = runnerSide.frames.filter((f): f is Start => f.type === "task.start");
    expect(turns).toHaveLength(2);
    // The first turn has no session to continue; the second can continue the first's with only what is new.
    expect(turns[0]!.agent?.resume).toBeUndefined();
    expect(turns[1]!.agent?.resume?.after).toBe(start.taskId);
    expect(turns[1]!.agent!.resume!.prompt).toContain("New in the thread since your last turn");
    expect(turns[1]!.agent!.resume!.prompt).toContain("Bu sefer izin ver");
    expect(turns[1]!.agent!.resume!.prompt).not.toContain("The message this thread started from");
    expect(turns[1]!.prompt).toContain("The message this thread started from");
    // Nothing is left queued after it: the second turn ends without starting a third.
    runnerSide.send({ type: "task.done", taskId: turns[1]!.taskId, ok: true, result: "Done." });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "review_ready", "idle again");
    expect(runnerSide.frames.filter((f) => f.type === "task.start")).toHaveLength(2);
    runnerSide.ws.close();
  });

  it("puts a connector's question to the person as a card and hands their answer back", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, threadAgent, thread } = await startThread(project.id, user);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const start = await until(() => runnerSide.frames.find((f): f is Start => f.type === "task.start"), "task.start");
    const cards = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).filter((m) => m.body.startsWith("```connector-input"));
    const card = async (i: number) => JSON.parse((await cards())[i]!.body.replace(/^```connector-input\n|\n```$/g, "")) as { id: string; answer?: { action: string; by?: string; content?: object; expired?: boolean } };
    const reply = (cardId: string, answer: unknown, as = user) =>
      api(`/api/projects/${project.id}/threads/${thread.id}/connector-inputs/${cardId}`, { method: "POST", token: as, body: JSON.stringify(answer) });
    const form = {
      mode: "form",
      message: "Which team should the issue go to?",
      requestedSchema: { type: "object", properties: { team: { type: "string", oneOf: [{ const: "web", title: "Web" }, { const: "api", title: "API" }] }, urgent: { type: "boolean" } }, required: ["team"] },
    };

    // A wrong token asks nobody.
    expect(await threadAgent.connectorInput("nope", "Linear", form)).toEqual({ action: "cancel" });

    const asked = threadAgent.connectorInput(start.agent!.token, "Linear", form);
    await until(async () => (await cards()).length === 1, "form card");
    expect((await projectAgent.getThread(thread.id))?.status).toBe("blocked");
    const { id } = await card(0);
    // Values the form does not take are refused; the question keeps waiting.
    expect((await reply(id, { action: "accept", content: { team: "mobile" } })).status).toBe(409);
    expect((await reply(id, { action: "accept", content: {} })).status).toBe(409);
    // A member who is neither the person the thread works for nor an owner or admin cannot answer.
    const otherEmail = `u${crypto.randomUUID()}@example.com`;
    const other = (await api("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: otherEmail, password: "correct-horse-battery", name: "Ada" }) })).headers.get("set-auth-token")!;
    const invited = await api(`/api/projects/${project.id}/invites`, { method: "POST", token: user, body: JSON.stringify({ email: otherEmail, role: "member" }) });
    const { invite } = (await invited.json()) as { invite: { id: string } };
    await api(`/api/account/invites/${invite.id}/accept`, { method: "POST", token: other });
    expect((await reply(id, { action: "accept", content: { team: "web" } }, other)).status).toBe(409);
    expect(await Promise.race([asked.then(() => "answered"), new Promise((r) => setTimeout(() => r("waiting"), 200))])).toBe("waiting");

    expect((await reply(id, { action: "accept", content: { team: "api", urgent: true } })).status).toBe(204);
    expect(await asked).toEqual({ action: "accept", content: { team: "api", urgent: true } });
    expect(await card(0)).toMatchObject({ answer: { action: "accept", by: "İsmail", content: { team: "api", urgent: true } } });
    expect((await reply(id, { action: "decline" })).status).toBe(409);
    expect((await projectAgent.getThread(thread.id))?.status).toBe("working");

    // A link: the person finishes on the connector's page; nothing they type there passes through Myrel.
    const link = threadAgent.connectorInput(start.agent!.token, "Stripe", { mode: "url", message: "Confirm the payment.", url: "https://pay.example.com/c/1" });
    await until(async () => (await cards()).length === 2, "link card");
    expect((await reply((await card(1)).id, { action: "decline" })).status).toBe(204);
    expect(await link).toEqual({ action: "decline" });
    // Not https, or a schema it cannot show whole: declined without a card.
    expect(await threadAgent.connectorInput(start.agent!.token, "X", { mode: "url", message: "", url: "http://x.example.com" })).toEqual({ action: "decline" });
    expect(await threadAgent.connectorInput(start.agent!.token, "X", { message: "", requestedSchema: { type: "object", properties: { a: { type: "object" } } } })).toEqual({ action: "decline" });
    expect(await cards()).toHaveLength(2);

    // The runner's connector_question tool (Codex's app server hands it 2025-06-18 elicitations) takes the same card.
    const viaRunner = api(start.agent!.mcpPath, {
      method: "POST",
      headers: { authorization: `Bearer ${start.agent!.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connector_question", arguments: { server: "db", request: form } } }),
    });
    await until(async () => (await cards()).length === 3, "card from the runner");
    expect((await reply((await card(2)).id, { action: "accept", content: { team: "web" } })).status).toBe(204);
    const viaAnswer = (await (await viaRunner).json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(viaAnswer.result.content[0]!.text)).toEqual({ action: "accept", content: { team: "web" } });

    // A question still open when the turn ends is cancelled, and its card says nobody answered.
    const open = threadAgent.connectorInput(start.agent!.token, "Linear", form);
    await until(async () => (await cards()).length === 4, "fourth card");
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "Done." });
    expect(await open).toEqual({ action: "cancel" });
    await until(async () => (await card(3)).answer?.expired, "expired card");
    runnerSide.ws.close();
  });

  it("asks the person to update a runner that cannot host the agent", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, thread } = await startThread(project.id, user);
    const notice = await until(
      async () => (await projectAgent.getThreadContext(thread.id))?.messages.find((m) => m.authorKind === "system"),
      "the notice",
    );
    expect(notice.body).toContain("npx myrel-runner@latest update");
    expect((await projectAgent.getThread(thread.id))?.status).toBe("blocked");
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    runnerSide.ws.close();
  });

  it("drops Gemini CLI from older runners and asks for another CLI where a folder still uses it", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const clis = [{ id: "claude", version: "2.1.0" }, { id: "gemini", version: "0.40.0" }];
    const runnerSide = await connectRunner(token, ["cancel", "agent", "agent-clis"], { clis });
    const online = await until(async () => (await listRunners(user)).find((r) => r.online && r.folders.length), "hello");
    expect(online.clis).toEqual([{ id: "claude", version: "2.1.0" }]);
    const project = await createProject(user);
    const body = JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "gemini" });
    expect((await api(`/api/projects/${project.id}/workspace`, { method: "PUT", token: user, body })).status).toBe(400);
    // A folder saved before Gemini CLI was dropped.
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    await env.DB.prepare("UPDATE project_workspaces SET cli = 'gemini' WHERE project_id = ?").bind(project.id).run();
    const { projectAgent, thread } = await startThread(project.id, user);
    const notice = await until(
      async () => (await projectAgent.getThreadContext(thread.id))?.messages.find((m) => m.authorKind === "system"),
      "the notice",
    );
    expect(notice.body).toContain("no longer supports the CLI");
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    runnerSide.ws.close();
  });

  it("runs another member's thread in the cloud, never on the folder owner's computer", { timeout: 20_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const email = `m${crypto.randomUUID()}@example.com`;
    const member = (
      await api("/api/auth/sign-up/email", {
        method: "POST",
        body: JSON.stringify({ email, password: "correct-horse-battery", name: "Ada" }),
      })
    ).headers.get("set-auth-token")!;
    const invited = await api(`/api/projects/${project.id}/invites`, { method: "POST", token: user, body: JSON.stringify({ email }) });
    const { invite } = (await invited.json()) as { invite: { id: string } };
    expect((await api(`/api/account/invites/${invite.id}/accept`, { method: "POST", token: member })).status).toBe(200);

    // Auto: the member's thread goes to the sandbox, which this test runtime does not have.
    await openChat(project.id, user);
    const { threadAgent } = await startThread(project.id, member);
    await until(async () => (await threadAgent.getTasks())[0]?.status === "failed", "the cloud turn");
    expect((await threadAgent.getTasks())[0]).toMatchObject({ backend: "sandbox" });
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);

    // Local only: the member's thread says why it cannot run, and still nothing reaches the computer.
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ taskTarget: "local" }) });
    const second = await startThread(project.id, member);
    const bodies = async () => ((await second.projectAgent.getThreadContext(second.thread.id))?.messages ?? []).map((m) => m.body);
    await until(async () => (await bodies()).some((b) => b.includes("only the person whose computer that is")), "the refusal");
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    runnerSide.ws.close();
  });

  it("runs the agent where the project's setting says and stops it on the computer", { timeout: 20_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const chat = await openChat(project.id, user);
    const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);

    // Auto: the computer is online, so the turn goes there.
    const start = await until(
      () => runnerSide.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"),
      "task.start",
    );
    const cancel = await api(`/api/projects/${project.id}/threads/${thread.id}/tasks/${start.taskId}/cancel`, { method: "POST", token: user, body: "{}" });
    expect(cancel.status).toBe(200);
    await until(() => runnerSide.frames.some((f) => f.type === "task.cancel" && f.taskId === start.taskId), "task.cancel");
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: false, cancelled: true, result: "Stopped from Myrel." });
    await until(async () => (await threadAgent.getTasks())[0]?.status === "cancelled", "cancelled");
    expect((await threadAgent.getTasks())[0]).toMatchObject({ backend: "local", harness: "claude", title: "Claude Code" });
    // Stopped, not failed: no "agent failed" line in its terminal.
    expect((await threadAgent.getTasks())[0]!.log.some((l) => l.stream === "stderr" || l.text.includes("failed"))).toBe(false);
    await until(async () => (await bodies()).some((b) => b.startsWith('The task "Claude Code" was cancelled.')), "the report");

    // Cloud: the same project sends the next turn to the sandbox, which this test runtime does not have.
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ taskTarget: "cloud" }) });
    const next = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "again" });
    await threadAgent.wake({ kind: "message", messageId: next.id });
    await until(async () => (await threadAgent.getTasks())[1]?.status === "failed", "cloud turn");
    expect((await threadAgent.getTasks())[1]).toMatchObject({ backend: "sandbox", harness: "opencode" });

    // Local with the computer offline (for a while, so not about to reconnect): the thread says why it cannot work.
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ taskTarget: "local" }) });
    runnerSide.ws.close();
    await until(async () => !(await listRunners(user))[0]?.online, "offline");
    await env.DB.prepare("UPDATE runners SET last_seen_at = ?").bind(Date.now() - 10 * 60_000).run();
    const last = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "once more" });
    await threadAgent.wake({ kind: "message", messageId: last.id });
    await until(async () => (await bodies()).some((b) => b.includes("it is offline")), "offline notice");
    chat.close();
  });

  it("keeps a project without a local folder in the cloud, even with the computer online", async () => {
    const user = await signUp();
    const { token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.online, "online");
    const project = await createProject(user);
    expect(((await (await api(`/api/projects/${project.id}/workspace`, { token: user })).json()) as { workspace: unknown }).workspace).toBeNull();
    const chat = await openChat(project.id, user);
    const { threadAgent } = await startThread(project.id, user);
    await until(async () => (await threadAgent.getTasks())[0]?.status === "failed", "cloud turn");
    expect((await threadAgent.getTasks())[0]).toMatchObject({ backend: "sandbox" });
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    chat.close();
    runnerSide.ws.close();
  });

  it("waits for a computer that just went offline instead of moving the turn to the cloud", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    let runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const chat = await openChat(project.id, user);
    const labels: (string | undefined)[] = [];
    chat.addEventListener("message", (e) => {
      const event = JSON.parse(e.data as string) as { type: string; label?: string };
      if (event.type === "agent.activity") labels.push(event.label);
    });
    const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const starts = (side: typeof runnerSide) => side.frames.filter((f): f is Start => f.type === "task.start");
    const first = await until(() => starts(runnerSide)[0], "task.start");
    runnerSide.send({ type: "task.done", taskId: first.taskId, ok: true, result: "Done." });
    await until(async () => (await threadAgent.getTasks())[0]?.status === "done", "first turn done");

    // The runner restarts for an update; a message written meanwhile waits for it.
    runnerSide.ws.close();
    await until(async () => !(await listRunners(user))[0]?.online, "offline");
    const next = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "again" });
    await threadAgent.wake({ kind: "message", messageId: next.id });
    await until(() => labels.some((l) => l?.includes("to reconnect")), "the waiting line");
    await threadAgent.reconnectRetry();
    await new Promise((r) => setTimeout(r, 200));
    expect(await threadAgent.getTasks()).toHaveLength(1);

    // Back: the next look sends the turn to it, with its own CLI.
    runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.online, "online again");
    await threadAgent.reconnectRetry();
    const second = await until(() => starts(runnerSide)[0], "task.start after the reconnect");
    expect((await threadAgent.getTasks()).map((t) => t.backend)).toEqual(["local", "local"]);
    runnerSide.send({ type: "task.done", taskId: second.taskId, ok: true, result: "Done." });
    await until(async () => (await threadAgent.getTasks())[1]?.status === "done", "second turn done");

    // Gone for longer than a restart takes: the project's auto setting sends the turn to the cloud as before.
    runnerSide.ws.close();
    await until(async () => !(await listRunners(user))[0]?.online, "offline again");
    await env.DB.prepare("UPDATE runners SET last_seen_at = ? WHERE id = ?").bind(Date.now() - 10 * 60_000, runner.id).run();
    const last = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: "once more" });
    await threadAgent.wake({ kind: "message", messageId: last.id });
    await until(async () => (await threadAgent.getTasks())[2], "cloud turn");
    expect((await threadAgent.getTasks())[2]).toMatchObject({ backend: "sandbox" });
    chat.close();
  });

  it("runs one turn at a time in the folder of a project whose threads work in it, the others queued", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent", "shared-folder"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const settings = async () => ((await (await api(`/api/projects/${project.id}/settings`, { token: user })).json()) as { settings: ProjectSettings }).settings;
    // Each thread in its own worktree unless the project says otherwise.
    expect((await settings()).worktrees).toBe(true);
    const patch = await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ worktrees: false }) });
    expect(patch.status).toBe(200);
    expect((await settings()).worktrees).toBe(false);

    const chat = await openChat(project.id, user);
    const labels: (string | undefined)[] = [];
    chat.addEventListener("message", (e) => {
      const event = JSON.parse(e.data as string) as { type: string; label?: string };
      if (event.type === "agent.activity") labels.push(event.label);
    });
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const starts = () => runnerSide.frames.filter((f): f is Start => f.type === "task.start");
    const a = await startThread(project.id, user);
    const first = await until(() => starts()[0], "the first thread's task.start");
    expect(first).toMatchObject({ threadId: a.thread.id, worktree: false });
    expect(first.prompt).toContain("This project's threads work in this folder itself");

    // A second thread waits while the first one's turn works in the folder.
    const b = await startThread(project.id, user);
    await until(() => labels.some((l) => l === 'Queued: "Testler" is working in this folder'), "the queued line");
    await b.threadAgent.folderRetry();
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toHaveLength(1);

    // The first turn ends: the second starts at once, in the folder too.
    runnerSide.send({ type: "task.done", taskId: first.taskId, ok: true, result: "Done." });
    const second = await until(() => starts()[1], "the second thread's task.start");
    expect(second).toMatchObject({ threadId: b.thread.id, worktree: false });
    runnerSide.send({ type: "task.done", taskId: second.taskId, ok: true, result: "Done." });
    await until(async () => (await b.threadAgent.getTasks())[0]?.status === "done", "second turn done");

    // Back on: threads work in their own worktrees again, side by side.
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ worktrees: true }) });
    for (const t of [a, b]) {
      const next = await t.projectAgent.sendMessage({ threadId: t.thread.id, authorKind: "user", authorId: t.author, body: "again" });
      await t.threadAgent.wake({ kind: "message", messageId: next.id });
    }
    await until(() => starts()[3], "both turns");
    expect(starts().slice(2).map((f) => f.worktree)).toEqual([undefined, undefined]);
    expect(starts()[2]!.prompt).not.toContain("This project's threads work in this folder itself");
    chat.close();
    runnerSide.ws.close();
  });

  it("runs the turns side by side in the folder of a project that turned its queue off", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent", "shared-folder"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const settings = async () => ((await (await api(`/api/projects/${project.id}/settings`, { token: user })).json()) as { settings: ProjectSettings }).settings;
    // One turn at a time unless the project says otherwise.
    expect((await settings()).folderQueue).toBe(true);
    const patch = await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ worktrees: false, folderQueue: false }) });
    expect(patch.status).toBe(200);
    expect(await settings()).toMatchObject({ worktrees: false, folderQueue: false });

    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const starts = () => runnerSide.frames.filter((f): f is Start => f.type === "task.start");
    const a = await startThread(project.id, user);
    const first = await until(() => starts()[0], "the first thread's task.start");
    expect(first).toMatchObject({ threadId: a.thread.id, worktree: false });
    expect(first.prompt).toContain("and side by side");
    // A second thread starts while the first one's turn still works in the folder.
    const b = await startThread(project.id, user);
    const second = await until(() => starts()[1], "the second thread's task.start");
    expect(second).toMatchObject({ threadId: b.thread.id, worktree: false });

    // The queue back on: a third thread waits for the turns working there.
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ folderQueue: true }) });
    const c = await startThread(project.id, user);
    await c.threadAgent.folderRetry();
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toHaveLength(2);
    runnerSide.send({ type: "task.done", taskId: first.taskId, ok: true, result: "Done." });
    runnerSide.send({ type: "task.done", taskId: second.taskId, ok: true, result: "Done." });
    const third = await until(() => starts()[2], "the third thread's task.start");
    expect(third).toMatchObject({ threadId: c.thread.id, worktree: false });
    expect(third.prompt).toContain("Myrel runs one thread's turn at a time here");
    runnerSide.ws.close();
  });

  it("asks to update a runner that cannot work in the project's folder itself", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify({ worktrees: false }) });
    const { projectAgent, thread } = await startThread(project.id, user);
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);
    await until(async () => (await bodies()).some((b) => b.includes("cannot do yet") && b.includes("npx myrel-runner@latest update")), "the update notice");
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    runnerSide.ws.close();
  });

  it("stops a thread's turn from its chat with one line, and nothing continues it on its own", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, threadAgent, thread } = await startThread(project.id, user);
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);
    const start = await until(
      () => runnerSide.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"),
      "task.start",
    );
    expect((await api(`/api/projects/${project.id}/threads/${thread.id}/stop`, { method: "POST", token: await signUp(), body: "{}" })).status).toBe(404);
    const stop = await api(`/api/projects/${project.id}/threads/${thread.id}/stop`, { method: "POST", token: user, body: "{}" });
    expect(stop.status).toBe(200);
    await until(() => runnerSide.frames.some((f) => f.type === "task.cancel" && f.taskId === start.taskId), "task.cancel");
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: false, cancelled: true, result: "Stopped from Myrel." });
    await until(async () => (await bodies()).includes("Stopped. Write here to continue."), "the stop line");
    expect((await bodies()).some((b) => b.includes("was cancelled"))).toBe(false);
    expect((await projectAgent.getThread(thread.id))?.status).toBe("review_ready");
    await new Promise((r) => setTimeout(r, 200));
    expect(runnerSide.frames.filter((f) => f.type === "task.start")).toHaveLength(1);
    // Nothing running: still fine, so a tap that comes late does not show an error.
    expect((await api(`/api/projects/${project.id}/threads/${thread.id}/stop`, { method: "POST", token: user, body: "{}" })).status).toBe(200);
    runnerSide.ws.close();
  });

  it("tags a subagent's lines in the terminal", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { threadAgent } = await startThread(project.id, user);
    const start = await until(() => runnerSide.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"), "task.start");
    const explore = { id: "tu1", label: "Explore" };
    runnerSide.send({ type: "task.progress", taskId: start.taskId, text: "Find the auth flow", agent: { ...explore, state: "started" } });
    runnerSide.send({ type: "task.progress", taskId: start.taskId, text: "Grep: session", agent: explore });
    runnerSide.send({ type: "task.progress", taskId: start.taskId, text: "", agent: { ...explore, state: "done" }, ms: 4200 });
    runnerSide.send({ type: "task.progress", taskId: start.taskId, text: "Bash: pnpm test" });
    await until(async () => (await threadAgent.getTasks())[0]?.log.some((l) => l.text.includes("pnpm test")), "progress");
    const log = (await threadAgent.getTasks())[0]!.log.slice(-4);
    expect(log.map(({ text, tool, agent, ms }) => ({ text, tool, agent, ms }))).toEqual([
      { text: "Find the auth flow", tool: undefined, agent: { ...explore, state: "started" }, ms: undefined },
      { text: "→ Grep: session", tool: true, agent: explore, ms: undefined },
      { text: "", tool: undefined, agent: { ...explore, state: "done" }, ms: 4200 },
      { text: "→ Bash: pnpm test", tool: true, agent: undefined, ms: undefined },
    ]);
    runnerSide.ws.close();
  });

  it("shows the CLI compacting its context, and gives the next turn the full prompt once", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const starts = () => runnerSide.frames.filter((f): f is Start => f.type === "task.start");
    /** A person's message, then the running turn ends: the next turn starts for the message. */
    const nextTurn = async (taskId: string, body: string, n: number) => {
      const message = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body });
      await threadAgent.wake({ kind: "message", messageId: message.id });
      runnerSide.send({ type: "task.done", taskId, ok: true, result: "Done." });
      return until(() => starts()[n], `turn ${n + 1}`);
    };

    const first = await until(() => starts()[0], "task.start");
    runnerSide.send({ type: "task.progress", taskId: first.taskId, text: "", compacted: { trigger: "auto", tokens: 167_342 } });
    const line = await until(async () => (await threadAgent.getTasks())[0]?.log.find((l) => l.compacted), "compaction line");
    // Clients word it themselves; older ones show the English text.
    expect(line).toMatchObject({ stream: "system", text: "Context compacted from 167k tokens", compacted: { trigger: "auto", tokens: 167_342 } });

    // The session's summary may have lost the instructions, memory and brief: the next turn sends everything.
    const second = await nextTurn(first.taskId, "devam et", 1);
    expect(second.agent?.resume).toBeUndefined();
    expect(second.prompt).toContain("You are Myrel");
    expect(second.prompt).toContain("## Brief from the coordinator");
    expect(second.prompt).toContain("The message this thread started from");
    expect(second.prompt).toContain("devam et");

    // Once: the turn after it continues with only what changed again.
    const third = await nextTurn(second.taskId, "şimdi testleri yaz", 2);
    expect(third.agent?.resume?.after).toBe(second.taskId);
    expect(third.agent!.resume!.prompt.startsWith(UNCHANGED_NOTE)).toBe(true);
    expect(third.agent!.resume!.prompt).toContain("şimdi testleri yaz");
    expect(third.agent!.resume!.prompt).not.toContain("## Brief from the coordinator");
    runnerSide.send({ type: "task.done", taskId: third.taskId, ok: true, result: "Done." });
    runnerSide.ws.close();
  });

  it("continues a turn the runner's restart cut off, a bounded number of times", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    let runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, threadAgent, thread } = await startThread(project.id, user);
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const startOn = (side: typeof runnerSide) => until(() => side.frames.find((f): f is Start => f.type === "task.start"), "task.start");
    /** The runner restarts: a new connection whose hello reports the task as interrupted. */
    const restart = async (taskId: string) => {
      runnerSide.ws.close();
      runnerSide = await connectRunner(token, ["cancel", "agent"], { interrupted: [taskId] });
    };

    const first = await startOn(runnerSide);
    runnerSide.send({ type: "task.progress", taskId: first.taskId, text: "Bash: pnpm install" });
    await until(async () => (await threadAgent.getTasks())[0]?.log.some((l) => l.text.includes("pnpm install")), "progress");
    await restart(first.taskId);
    await until(async () => (await bodies()).some((b) => b.includes("continues where it left off") && b.includes("(1/3)")), "resume notice");
    expect((await projectAgent.getThread(thread.id))?.status).toBe("working");
    expect((await bodies()).some((b) => b.includes("failed"))).toBe(false);

    // The wait is over: the same session continues, told where it stopped.
    await threadAgent.resumeInterrupted({ taskId: first.taskId });
    const second = await startOn(runnerSide);
    expect(second.prompt).toContain("Your last run was interrupted (automatic continue 1 of 3)");
    expect(second.prompt).toContain("Bash: pnpm install");
    expect(second.agent?.resume?.after).toBe(first.taskId);
    expect(second.agent?.resume?.prompt).toContain("Your last run was interrupted");

    // Cut off again before any step: that counts twice, so this is the last continue.
    await restart(second.taskId);
    await until(async () => (await bodies()).some((b) => b.includes("(2/3)")), "second resume notice");
    await threadAgent.resumeInterrupted({ taskId: second.taskId });
    const third = await startOn(runnerSide);
    await restart(third.taskId);
    await until(async () => (await bodies()).some((b) => b.includes("stopped continuing on its own")), "gave up");
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "failed", "failed");
    expect((await threadAgent.getTasks()).map((t) => t.status)).toEqual(["failed", "failed", "failed"]);
    // Nothing is waiting to continue it any more.
    await threadAgent.resumeInterrupted({ taskId: third.taskId });
    await new Promise((r) => setTimeout(r, 200));
    expect(runnerSide.frames.some((f) => f.type === "task.start")).toBe(false);
    runnerSide.ws.close();
  });

  describe("a CLI's usage limit", () => {
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const HOUR = 60 * 60 * 1000;

    /** A thread whose turn just stopped at Claude Code's session limit, which resets at `resetsAt`. */
    async function limitedThread(options: { settings?: object; status?: string } = {}) {
      const user = await signUp();
      const { runner, token } = await pair(user);
      const side = await connectRunner(token, ["cancel", "agent"]);
      await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
      const project = await createProject(user);
      await api(`/api/projects/${project.id}/workspace`, {
        method: "PUT",
        token: user,
        body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
      });
      if (options.settings) await api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify(options.settings) });
      const { projectAgent, threadAgent, thread, author } = await startThread(project.id, user);
      const starts = () => side.frames.filter((f): f is Start => f.type === "task.start");
      const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);
      const resetsAt = new Date(Date.now() + 3 * HOUR).toISOString();
      const first = await until(() => starts()[0], "task.start");
      /** The turn ends the way the runner reports it: a hello with the new limits, then the failure. */
      const hitLimit = (taskId: string) => {
        const limits = { status: options.status ?? "limited", windows: [{ kind: "session", usedPercent: 100, resetsAt }], at: new Date().toISOString() };
        side.send({
          type: "hello",
          protocol: RUNNER_PROTOCOL_VERSION,
          version: "0.1.0",
          hostname: "mbp",
          platform: "darwin",
          folders: [{ path: "/Users/ismail/code/myrel", name: "myrel" }],
          clis: [{ id: "claude", version: "2.1.0", limits }],
          features: ["cancel", "agent"],
          running: [taskId],
        });
        side.send({ type: "task.done", taskId, ok: false, result: "You've hit your session limit" });
      };
      side.send({ type: "task.progress", taskId: first.taskId, text: "Bash: pnpm test" });
      await until(async () => (await threadAgent.getTasks())[0]?.log.some((l) => l.text.includes("pnpm test")), "progress");
      hitLimit(first.taskId);
      return { user, project, side, projectAgent, threadAgent, thread, author, starts, bodies, resetsAt, first, hitLimit };
    }

    it("waits for the reset and then continues where the turn stopped", { timeout: 30_000 }, async () => {
      const t = await limitedThread();
      await until(async () => (await t.bodies()).some((b) => b.includes("reached its usage limit")), "the line");
      const waiting = await until(async () => {
        const now = await t.projectAgent.getThread(t.thread.id);
        return now?.resumesAt ? now : null;
      }, "resumesAt");
      expect(waiting.status).toBe("working");
      expect(Date.parse(waiting.resumesAt!)).toBeGreaterThan(Date.parse(t.resetsAt));
      expect((await t.bodies()).some((b) => b.includes("You've hit your session limit"))).toBe(false);
      expect(await t.threadAgent.turnState()).toBe("queued");

      // News that is nobody's message waits with it instead of failing at the same limit.
      await t.threadAgent.threadTurn();
      expect(t.starts()).toHaveLength(1);

      await runInDurableObject(t.threadAgent as unknown as DurableObjectStub, (_agent, state) => {
        const row = [...state.storage.sql.exec("SELECT value FROM meta WHERE key = 'resume_pending'")][0]!;
        const wait = JSON.parse(row.value as string);
        state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'resume_pending'", JSON.stringify({ ...wait, at: new Date(Date.now() - 1000).toISOString() }));
      });
      // An older wait's schedule is not this one's.
      await t.threadAgent.resumeAfterLimit({ taskId: "task_other" });
      expect(t.starts()).toHaveLength(1);
      await t.threadAgent.resumeAfterLimit({ taskId: t.first.taskId });
      const second = await until(() => t.starts()[1], "the continued turn");
      expect(second.prompt).toContain("Your last run stopped at the CLI's usage limit");
      expect(second.prompt).toContain("Bash: pnpm test");
      expect((await t.projectAgent.getThread(t.thread.id))?.resumesAt).toBeNull();
      t.side.ws.close();
    });

    it("starts at once when someone writes, and Stop ends the wait", { timeout: 30_000 }, async () => {
      const t = await limitedThread();
      await until(async () => (await t.projectAgent.getThread(t.thread.id))?.resumesAt, "resumesAt");
      const chat = await openChat(t.project.id, t.user);
      chat.send(JSON.stringify({ type: "message.send", threadId: t.thread.id, body: "Go on now" }));
      const second = await until(() => t.starts()[1], "the person's turn");
      t.hitLimit(second.taskId);
      await until(async () => (await t.projectAgent.getThread(t.thread.id))?.resumesAt, "the second wait");
      const res = await api(`/api/projects/${t.project.id}/threads/${t.thread.id}/stop`, { method: "POST", token: t.user });
      expect(res.status).toBe(200);
      expect(await t.projectAgent.getThread(t.thread.id)).toMatchObject({ status: "review_ready", resumesAt: null });
      await t.threadAgent.resumeAfterLimit({ taskId: second.taskId });
      await new Promise((r) => setTimeout(r, 200));
      expect(t.starts()).toHaveLength(2);
      chat.close();
      t.side.ws.close();
    });

    it("fails as before when the project turned it off, or for another reason than the limit", { timeout: 30_000 }, async () => {
      for (const options of [{ settings: { resumeAfterLimit: false } }, { status: "ok" }]) {
        const t = await limitedThread(options);
        await until(async () => (await t.projectAgent.getThread(t.thread.id))?.status === "failed", "failed");
        expect((await t.projectAgent.getThread(t.thread.id))?.resumesAt).toBeNull();
        t.side.ws.close();
      }
    });
  });

  it("does not continue on its own when the computer keeps disconnecting", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    let runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const { projectAgent, thread } = await startThread(project.id, user);
    const bodies = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).map((m) => m.body);
    await until(() => runnerSide.frames.find((f) => f.type === "task.start"), "task.start");
    // Connections that come and go without a hello reporting tasks.
    for (let i = 0; i < 5; i++) {
      runnerSide.ws.close();
      const res = await api("/api/runner/connect", { token, headers: { upgrade: "websocket" } });
      res.webSocket!.accept();
      runnerSide = { ...runnerSide, ws: res.webSocket! };
    }
    runnerSide.ws.close();
    // An older runner: no interrupted list, so the task just disappeared.
    runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await bodies()).some((b) => b.includes("keeps disconnecting")), "flapping notice");
    expect((await bodies()).some((b) => b.includes("The task stopped when the computer disconnected."))).toBe(true);
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "failed", "failed");
    runnerSide.ws.close();
  });

  it("runs a thread with the CLI picked for it, not the folder's", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const clis = [{ id: "claude", version: "2.1.0" }, { id: "codex", version: "0.50.0" }];
    const runnerSide = await connectRunner(token, ["cancel", "agent", "agent-clis"], { clis });
    await until(async () => (await listRunners(user)).find((r) => r.online && r.clis.length === 2), "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const chat = await openChat(project.id, user);
    const errors: string[] = [];
    chat.addEventListener("message", (e) => {
      const event = JSON.parse(e.data as string) as { type: string; code?: string };
      if (event.type === "error") errors.push(event.code!);
    });

    // An ask keeps the CLIs it offered that the computer has, once each and in order.
    chat.send(JSON.stringify({ type: "message.send", body: "Fix the tests", clis: ["codex", "antigravity", "codex", "claude"] }));
    const ask = await until(async () => (await projectAgent.getMessagesAfter(0)).messages.find((m) => m.body === "Fix the tests"), "the ask");
    expect(ask.clis).toEqual(["codex", "claude"]);

    // The thread runs with its own CLI.
    const author = await idOf(user);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "x" });
    const thread = await projectAgent.createThread(root.id, "Testler", null, undefined, {
      id: "codex",
      options: ["claude", "codex"],
      by: "coordinator",
      reason: "Claude Code is at its limit.",
    });
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "x" });
    const start = await until(
      () => runnerSide.frames.find((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start"),
      "task.start",
    );
    expect(start.cli).toBe("codex");
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "done" });
    await until(async () => (await threadAgent.getTasks())[0]?.status === "done", "the turn");
    expect((await threadAgent.getTasks())[0]).toMatchObject({ harness: "codex", title: "Codex CLI" });

    // The computer's owner switches it, but only to a CLI the computer has.
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "antigravity" }));
    await until(() => errors.includes("no_cli"), "the refusal");
    expect((await projectAgent.getThread(thread.id))?.cli?.id).toBe("codex");
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "claude" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli?.id === "claude", "the switch");
    expect((await projectAgent.getThread(thread.id))?.cli).toEqual({ id: "claude", options: ["claude"], by: "person", reason: null });
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: null }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli === null, "back to the folder's");

    // A thread set to a CLI the computer no longer has says so instead of running.
    const other = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "y" });
    const gone = await projectAgent.createThread(other.id, "Gone", null, undefined, { id: "antigravity", options: ["antigravity"], by: "person", reason: null });
    await (await getAgentByName(env.THREAD_AGENT, gone.id)).start({ projectId: project.id, threadId: gone.id, brief: "y" });
    const notice = await until(
      async () => (await projectAgent.getThreadContext(gone.id))?.messages.find((m) => m.authorKind === "system"),
      "the notice",
    );
    expect(notice.body).toContain("Antigravity CLI is not available on Laptop");
    expect(runnerSide.frames.filter((f) => f.type === "task.start")).toHaveLength(1);
    chat.close();
    runnerSide.ws.close();
  });

  it("lets anyone in a project that works in the cloud pick a cloud CLI for a thread, and nothing else", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const project = await createProject(user);
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const chat = await openChat(project.id, user);
    const errors: string[] = [];
    chat.addEventListener("message", (e) => {
      const event = JSON.parse(e.data as string) as { type: string; code?: string };
      if (event.type === "error") errors.push(event.code!);
    });
    // No local folder: an ask keeps only the cloud CLIs it offered.
    chat.send(JSON.stringify({ type: "message.send", body: "Fix the tests", clis: ["cursor", "codex", "claude"] }));
    const ask = await until(async () => (await projectAgent.getMessagesAfter(0)).messages.find((m) => m.body === "Fix the tests"), "the ask");
    expect(ask.clis).toEqual(["codex", "claude"]);

    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: await idOf(user), body: "x" });
    const thread = await projectAgent.createThread(root.id, "Testler");
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "cursor" }));
    await until(() => errors.includes("no_cli"), "the refusal");
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "codex" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli?.id === "codex", "the pick");
    // A model and effort only mean something on a computer.
    chat.send(JSON.stringify({ type: "thread.model", threadId: thread.id, cli: "codex", model: "gpt-x", effort: null }));
    await until(() => errors.filter((e) => e === "no_cli").length === 2, "the model refusal");
    expect((await projectAgent.getThread(thread.id))?.model ?? null).toBeNull();
    chat.close();
  });

  it("runs a thread with its model and effort, else the project's default for its CLI", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const clis = [
      {
        id: "codex",
        version: "0.163.0",
        models: [
          { id: "gpt-6-sol", name: "GPT-6-Sol", efforts: ["low", "medium", "high", "ultra"] },
          { id: "gpt-6-luna", name: "GPT-6-Luna", efforts: ["low", "medium", "high"] },
          { id: "gpt-mini", name: "GPT Mini", efforts: [] },
        ],
      },
      { id: "claude", version: "2.1.0" },
    ];
    const runnerSide = await connectRunner(token, ["cancel", "agent", "agent-clis", "models"], { clis });
    await until(async () => (await listRunners(user)).find((r) => r.online && r.clis[0]?.models?.length === 3), "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "codex" }),
    });
    const settings = (body: unknown) => api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify(body) });
    const saved = (await (await settings({ cliModels: { codex: { model: "gpt-6-sol", effort: "ultra" } } })).json()) as { settings: ProjectSettings };
    expect(saved.settings.cliModels).toEqual({ codex: { model: "gpt-6-sol", effort: "ultra" } });

    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const author = await idOf(user);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "x" });
    const thread = await projectAgent.createThread(root.id, "Model", null);
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    const turn = async (n: number) => {
      if (n === 1) await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "x" });
      else {
        const m = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: `again ${n}` });
        await threadAgent.wake({ kind: "message", messageId: m.id, body: m.body, authorId: author, seq: m.seq });
      }
      const starts = await until(() => {
        const all = runnerSide.frames.filter((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start");
        return all.length >= n ? all : null;
      }, `task.start ${n}`);
      const start = starts[n - 1]!;
      runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "done" });
      await until(async () => (await threadAgent.getTasks()).filter((t) => t.status === "done").length >= n, `turn ${n}`);
      return start.model;
    };

    // The project's default for the thread's CLI.
    expect(await turn(1)).toEqual({ model: "gpt-6-sol", effort: "ultra" });

    // The thread picks another model: the project's effort goes only where that model takes it.
    const chat = await openChat(project.id, user);
    chat.send(JSON.stringify({ type: "thread.model", threadId: thread.id, cli: "codex", model: "gpt-6-luna", effort: null }));
    await until(async () => (await projectAgent.getThread(thread.id))?.model?.model === "gpt-6-luna", "the pick");
    expect((await projectAgent.getThread(thread.id))?.model).toEqual({ cli: "codex", model: "gpt-6-luna", effort: null });
    expect(await turn(2)).toEqual({ model: "gpt-6-luna" });

    // A model that takes no effort gets none; one the CLI no longer lists is left to the CLI.
    chat.send(JSON.stringify({ type: "thread.model", threadId: thread.id, cli: "codex", model: "gpt-mini", effort: "high" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.model?.model === "gpt-mini", "no effort");
    expect(await turn(3)).toEqual({ model: "gpt-mini" });
    chat.send(JSON.stringify({ type: "thread.model", threadId: thread.id, cli: "codex", model: "gpt-old", effort: "low" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.model?.model === "gpt-old", "gone");
    expect(await turn(4)).toEqual({ effort: "low" });

    // Back to the project's defaults; with those cleared, the CLI's own default runs.
    chat.send(JSON.stringify({ type: "thread.model", threadId: thread.id, cli: "codex", model: null, effort: null }));
    await until(async () => (await projectAgent.getThread(thread.id))?.model === null, "cleared");
    await settings({ cliModels: { codex: { model: null, effort: null } } });
    expect(((await (await api(`/api/projects/${project.id}/settings`, { token: user })).json()) as { settings: ProjectSettings }).settings.cliModels).toEqual({});
    expect(await turn(5)).toBeUndefined();
    chat.close();
    runnerSide.ws.close();
  });

  it("runs a thread with the Claude Code account picked for it, else the project's, else Claude Code's own login", { timeout: 30_000 }, async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const clis = [{ id: "claude", version: "2.1.316", defaultAccount: "Personal", accounts: [{ id: "work", name: "Work" }, { id: "side", name: "Side" }] }];
    const runnerSide = await connectRunner(token, ["cancel", "agent", "agent-clis", "models", "cli-accounts"], { clis });
    await until(async () => (await listRunners(user)).find((r) => r.online && r.clis[0]?.accounts?.length === 2), "hello");
    expect((await listRunners(user))[0]!.clis[0]).toMatchObject({ defaultAccount: "Personal", accounts: [{ id: "work", name: "Work" }, { id: "side", name: "Side" }] });
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const settings = (body: unknown) => api(`/api/projects/${project.id}/settings`, { method: "PATCH", token: user, body: JSON.stringify(body) });
    await settings({ cliModels: { claude: { model: null, effort: null, account: "side" } } });
    // A client that does not know accounts keeps the saved one when it changes the model.
    const saved = (await (await settings({ cliModels: { claude: { model: "opus", effort: null } } })).json()) as { settings: ProjectSettings };
    expect(saved.settings.cliModels).toEqual({ claude: { model: "opus", effort: null, account: "side" } });
    // The model that judges OpenCode's commands stays through an update that does not name it, until cleared.
    const oc = async (value: Record<string, unknown>) =>
      ((await (await settings({ cliModels: { opencode: { model: null, effort: null, ...value } } })).json()) as { settings: ProjectSettings }).settings.cliModels.opencode;
    expect(await oc({ reviewModel: "zai/fast" })).toEqual({ model: null, effort: null, reviewModel: "zai/fast" });
    expect(await oc({ model: "zai/big" })).toEqual({ model: "zai/big", effort: null, reviewModel: "zai/fast" });
    expect(await oc({ reviewModel: null })).toBeUndefined();

    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const author = await idOf(user);
    const root = await projectAgent.sendMessage({ threadId: null, authorKind: "user", authorId: author, body: "x" });
    const thread = await projectAgent.createThread(root.id, "Account", null);
    const threadAgent = await getAgentByName(env.THREAD_AGENT, thread.id);
    const turn = async (n: number) => {
      if (n === 1) await threadAgent.start({ projectId: project.id, threadId: thread.id, brief: "x" });
      else {
        const m = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId: author, body: `again ${n}` });
        await threadAgent.wake({ kind: "message", messageId: m.id, body: m.body, authorId: author, seq: m.seq });
      }
      const starts = await until(() => {
        const all = runnerSide.frames.filter((f): f is Extract<ServerToRunner, { type: "task.start" }> => f.type === "task.start");
        return all.length >= n ? all : null;
      }, `task.start ${n}`);
      const start = starts[n - 1]!;
      runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "done" });
      await until(async () => (await threadAgent.getTasks()).filter((t) => t.status === "done").length >= n, `turn ${n}`);
      const task = (await threadAgent.getTasks()).find((t) => t.id === start.taskId) as Task & { log: { text: string }[] };
      return { account: start.account, log: task.log.map((l) => l.text).join("\n") };
    };

    // The project's default account for Claude Code.
    expect((await turn(1)).account).toBe("side");

    // The thread picks another; then Claude Code's own login, even with the project's default set.
    const chat = await openChat(project.id, user);
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "claude", account: "work" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli?.account === "work", "the pick");
    expect((await projectAgent.getThread(thread.id))?.cli).toMatchObject({ id: "claude", by: "person", account: "work" });
    expect((await turn(2)).account).toBe("work");
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "claude", account: OWN_ACCOUNT }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli?.account === OWN_ACCOUNT, "own login");
    expect((await turn(3)).account).toBeUndefined();

    // An account the computer no longer has: Claude Code's own login runs, and the turn says so.
    chat.send(JSON.stringify({ type: "thread.cli", threadId: thread.id, cli: "claude", account: "gone" }));
    await until(async () => (await projectAgent.getThread(thread.id))?.cli?.account === "gone", "gone");
    const gone = await turn(4);
    expect(gone.account).toBeUndefined();
    expect(gone.log).toContain('Claude Code has no account "gone"');
    chat.close();
    runnerSide.ws.close();
  });

  it("keeps only cloud CLIs offered by someone whose computer it is not, since their threads run in the cloud", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent"]);
    await until(async () => (await listRunners(user))[0]?.online, "online");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    const email = `m${crypto.randomUUID()}@example.com`;
    const member = (
      await api("/api/auth/sign-up/email", {
        method: "POST",
        body: JSON.stringify({ email, password: "correct-horse-battery", name: "Ada" }),
      })
    ).headers.get("set-auth-token")!;
    const invited = await api(`/api/projects/${project.id}/invites`, { method: "POST", token: user, body: JSON.stringify({ email }) });
    const { invite } = (await invited.json()) as { invite: { id: string } };
    expect((await api(`/api/account/invites/${invite.id}/accept`, { method: "POST", token: member })).status).toBe(200);
    const chat = await openChat(project.id, member);
    chat.send(JSON.stringify({ type: "message.send", body: "Mine", clis: ["cursor"] }));
    chat.send(JSON.stringify({ type: "message.send", body: "Mine too", clis: ["cursor", "claude"] }));
    const projectAgent = await getAgentByName(env.PROJECT_AGENT, project.id);
    const ask = await until(async () => (await projectAgent.getMessagesAfter(0)).messages.find((m) => m.body === "Mine"), "the ask");
    expect(ask.clis).toBeUndefined();
    const other = await until(async () => (await projectAgent.getMessagesAfter(0)).messages.find((m) => m.body === "Mine too"), "the second ask");
    expect(other.clis).toEqual(["claude"]);
    chat.close();
    runnerSide.ws.close();
  });

  it("asks older runners to update before stopping their tasks", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token);
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const runnerAgent = await getAgentByName(env.RUNNER_AGENT, runner.id);
    const taskId = "task_01JTEST0000000000000000009";
    await runnerAgent.startTask({ taskId, projectId: "proj_x", threadId: "thr_01JTEST0000000000000000000", folder: "/x", cli: "claude", prompt: "p" });
    expect(await runnerAgent.cancelTask(taskId)).toMatchObject({ ok: false, reason: expect.stringContaining("Update myrel-runner") });
    runnerSide.ws.close();
  });
});

describe("runner settings and updates", () => {
  it("shows the runner's settings and changes them on the computer", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const settings = { access: "edit", worktrees: true, autoUpdate: false, remote: true };
    const { frames, send } = await connectRunner(token, ["folders", "settings"], { settings, updates: "service" });
    await until(async () => (await listRunners(user))[0]?.settings, "settings in the list");

    // Full access asks the person to prove it is them first (step-up.ts).
    const refused = await api(`/api/runners/${runner.id}`, { method: "PATCH", token: user, body: JSON.stringify({ settings: { access: "full" } }) });
    expect(refused.status).toBe(403);
    await stepUp(user);
    const patch = api(`/api/runners/${runner.id}`, {
      method: "PATCH",
      token: user,
      body: JSON.stringify({ name: "Work laptop", settings: { access: "full" } }),
    });
    const asked = await until(() => frames.find((f) => f.type === "settings.set"), "settings.set");
    if (asked.type !== "settings.set") throw new Error("unreachable");
    expect(asked.settings).toEqual({ access: "full" });
    send({ type: "settings", requestId: asked.requestId, settings: { ...settings, access: "full" } });
    const res = await patch;
    expect(res.status).toBe(200);
    const { runner: changed } = (await res.json()) as { runner: Runner };
    expect(changed).toMatchObject({ name: "Work laptop", settings: { access: "full" }, updates: "service" });
  });

  it("says why a computer cannot change settings or update from here", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const offline = await api(`/api/runners/${runner.id}`, { method: "PATCH", token: user, body: JSON.stringify({ settings: { access: "auto" } }) });
    expect(offline.status).toBe(409);
    await connectRunner(token, ["folders"]);
    await until(async () => (await listRunners(user))[0]?.online, "online");
    const old = await api(`/api/runners/${runner.id}/update`, { method: "POST", token: user, body: "{}" });
    expect(old.status).toBe(409);
    expect(((await old.json()) as { message: string }).message).toMatch(/npx myrel-runner@latest update/);
    // Only the computer's owner can change it.
    const other = await signUp();
    expect((await api(`/api/runners/${runner.id}`, { method: "PATCH", token: other, body: JSON.stringify({ name: "x" }) })).status).toBe(404);
  });

  it("asks the computer to update to the newest version and shows how it goes", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const list = (await (await api("/api/runners", { token: user })).json()) as { latestVersion: string | null };
    expect(list.latestVersion).toBe("0.13.0");
    const { frames, send } = await connectRunner(token, ["folders", "update"], { updates: "service" });
    await until(async () => (await listRunners(user))[0]?.online, "online");

    const req = api(`/api/runners/${runner.id}/update`, { method: "POST", token: user, body: JSON.stringify({ now: false }) });
    const asked = await until(() => frames.find((f) => f.type === "runner.update"), "runner.update");
    if (asked.type !== "runner.update") throw new Error("unreachable");
    expect(asked).toMatchObject({ version: "0.13.0", now: false });
    const at = new Date().toISOString();
    send({ type: "update.accepted", requestId: asked.requestId, update: { state: "waiting", version: "0.13.0", running: 1, at } });
    expect(((await (await req).json()) as { runner: Runner }).runner.update).toMatchObject({ state: "waiting", running: 1 });

    send({ type: "update.status", update: { state: "restarting", version: "0.13.0", at } });
    await until(async () => (await listRunners(user))[0]?.update?.state === "restarting", "restarting");
    send({ type: "update.status", update: null });
    await until(async () => !(await listRunners(user))[0]?.update, "update cleared");
  });

  it("does not ask a runner that is already on the newest version", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const { frames } = await connectRunner(token, ["update"], { version: "0.13.0", updates: "service" });
    await until(async () => (await listRunners(user))[0]?.version === "0.13.0", "hello");
    const res = await api(`/api/runners/${runner.id}/update`, { method: "POST", token: user, body: "{}" });
    expect(res.status).toBe(200);
    expect(frames.some((f) => f.type === "runner.update")).toBe(false);
  });
});

describe("CLI updates", () => {
  it("asks the computer to update one of its CLIs and shows how it goes, for the owner only", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const clis = [{ id: "claude", version: "2.1.0 (Claude Code)", updatable: true }, { id: "muse", version: "Muse Code 1.4.28" }];
    const { frames, send } = await connectRunner(token, ["folders", "cli-update"], { clis });
    await until(async () => (await listRunners(user))[0]?.online, "online");

    // Someone else's computer is not found; a CLI that is not installed, or has no update command, is refused.
    const other = await signUp();
    expect((await api(`/api/runners/${runner.id}/clis/claude/update`, { method: "POST", token: other })).status).toBe(404);
    expect((await api(`/api/runners/${runner.id}/clis/codex/update`, { method: "POST", token: user })).status).toBe(404);
    expect((await api(`/api/runners/${runner.id}/clis/nope/update`, { method: "POST", token: user })).status).toBe(400);
    const muse = await api(`/api/runners/${runner.id}/clis/muse/update`, { method: "POST", token: user });
    expect(muse.status).toBe(409);
    expect(frames.some((f) => f.type === "cli.update")).toBe(false);

    const req = api(`/api/runners/${runner.id}/clis/claude/update`, { method: "POST", token: user });
    const asked = await until(() => frames.find((f) => f.type === "cli.update"), "cli.update");
    if (asked.type !== "cli.update") throw new Error("unreachable");
    expect(asked.cli).toBe("claude");
    const at = new Date().toISOString();
    send({ type: "cli.update.accepted", requestId: asked.requestId, cli: "claude", update: { state: "waiting", from: "2.1.0 (Claude Code)", running: 1, at } });
    const res = await req;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { runner: Runner }).runner.clis.find((c) => c.id === "claude")?.update).toMatchObject({ state: "waiting", running: 1 });

    send({ type: "cli.update.status", cli: "claude", update: { state: "updated", from: "2.1.0 (Claude Code)", to: "2.2.0 (Claude Code)", at } });
    await until(async () => (await listRunners(user))[0]?.clis.find((c) => c.id === "claude")?.update?.state === "updated", "updated");
    send({ type: "cli.update.status", cli: "claude", update: null });
    await until(async () => !(await listRunners(user))[0]?.clis.find((c) => c.id === "claude")?.update, "update cleared");
  });

  it("asks an older runner to update itself first", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    await connectRunner(token, ["folders"]);
    await until(async () => (await listRunners(user))[0]?.online, "online");
    const res = await api(`/api/runners/${runner.id}/clis/claude/update`, { method: "POST", token: user });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toMatch(/npx myrel-runner@latest update/);
  });
});

describe("SSH", () => {
  const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl myrel:myrel:prod-web";
  const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFZrbg1uJZrbmBhqzqQ0RfyGYeGk1sP4dGv8Vb7Kp2xY";

  it("sets a server up on the owner's computer and asks the owner before each command", { timeout: 30_000 }, async () => {
    const res = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "İsmail" }),
    });
    const user = res.headers.get("set-auth-token")!;
    const me = ((await res.json()) as { user: { id: string } }).user.id;
    const { runner, token } = await pair(user);
    const runnerSide = await connectRunner(token, ["cancel", "agent", "folders", "project-folders", "ssh"]);
    const ran: string[] = [];
    runnerSide.ws.addEventListener("message", (e) => {
      const frame = JSON.parse(e.data as string) as ServerToRunner;
      if (frame.type === "ssh.keygen") runnerSide.send({ type: "ssh.key", requestId: frame.requestId, publicKey: KEY, fingerprint: "SHA256:key", protected: true });
      if (frame.type === "ssh.hostkeys") {
        runnerSide.send({ type: "ssh.hostkeylist", requestId: frame.requestId, keys: [{ type: "ssh-ed25519", key: HOST_KEY, fingerprint: "SHA256:Q3l1x9Vb7Kp2" }] });
      }
      if (frame.type === "ssh.test" || frame.type === "ssh.run") {
        expect(frame.target).toMatchObject({ alias: "prod-web", host: "203.0.113.10", user: "deploy", hostKey: HOST_KEY });
        if (frame.type === "ssh.run") ran.push(frame.command);
        runnerSide.send({ type: "ssh.result", requestId: frame.requestId, exitCode: 0, stdout: frame.type === "ssh.run" ? "up 3 days\n" : "", stderr: "", truncated: false, ms: 400 });
      }
    });
    await until(async () => (await listRunners(user))[0]?.folders.length, "hello");
    const project = await createProject(user);
    await api(`/api/projects/${project.id}/workspace`, {
      method: "PUT",
      token: user,
      body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }),
    });
    // Ada, an admin of the project, cannot put a key on İsmail's computer.
    const otherEmail = `u${crypto.randomUUID()}@example.com`;
    const other = (
      await api("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: otherEmail, password: "correct-horse-battery", name: "Ada" }) })
    ).headers.get("set-auth-token")!;
    const invited = await api(`/api/projects/${project.id}/invites`, { method: "POST", token: user, body: JSON.stringify({ email: otherEmail, role: "admin" }) });
    const { invite } = (await invited.json()) as { invite: { id: string } };
    await api(`/api/account/invites/${invite.id}/accept`, { method: "POST", token: other });
    const host = { runnerId: runner.id, alias: "prod-web", host: "203.0.113.10", user: "deploy" };
    expect((await api(`/api/projects/${project.id}/ssh/hosts`, { method: "POST", token: other, body: JSON.stringify(host) })).status).toBe(403);

    const created = await api(`/api/projects/${project.id}/ssh/hosts`, { method: "POST", token: user, body: JSON.stringify(host) });
    expect(created.status).toBe(201);
    const { host: added } = (await created.json()) as { host: { id: string; publicKey: string; hostFingerprint: string | null; mine: boolean } };
    expect(added).toMatchObject({ publicKey: KEY, hostFingerprint: null, mine: true });
    expect((await api(`/api/projects/${project.id}/ssh/hosts/${added.id}/trust`, { method: "POST", token: other, body: JSON.stringify({ hostKey: HOST_KEY }) })).status).toBe(403);
    const scanned = await api(`/api/projects/${project.id}/ssh/hosts/${added.id}/scan`, { method: "POST", token: user });
    expect(((await scanned.json()) as { keys: { key: string }[] }).keys[0]!.key).toBe(HOST_KEY);
    // Only a key the server shows can be confirmed.
    const wrong = await api(`/api/projects/${project.id}/ssh/hosts/${added.id}/trust`, { method: "POST", token: user, body: JSON.stringify({ hostKey: "ssh-ed25519 AAAAOTHER" }) });
    expect(wrong.status).toBe(409);
    const trusted = await api(`/api/projects/${project.id}/ssh/hosts/${added.id}/trust`, { method: "POST", token: user, body: JSON.stringify({ hostKey: HOST_KEY }) });
    expect(await trusted.json()).toMatchObject({ ok: true, host: { hostFingerprint: "SHA256:Q3l1x9Vb7Kp2" } });

    const { projectAgent, thread } = await startThread(project.id, user);
    type Start = Extract<ServerToRunner, { type: "task.start" }>;
    const start = await until(() => runnerSide.frames.find((f): f is Start => f.type === "task.start"), "task.start");
    const mcp = async (body: unknown) =>
      (await (await api(start.agent!.mcpPath, { method: "POST", headers: { authorization: `Bearer ${start.agent!.token}` }, body: JSON.stringify(body) })).json()) as {
        result: { content: { text: string }[]; isError: boolean; tools?: { name: string; description: string }[] };
      };
    const tools = (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools!;
    expect(tools.find((t) => t.name === "ssh_run")?.description).toContain("prod-web (deploy@203.0.113.10)");
    let id = 10;
    const ssh = (host: string, command: string) => mcp({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: "ssh_run", arguments: { host, command, reason: "nginx 502" } } });
    const cards = async () => ((await projectAgent.getThreadContext(thread.id))?.messages ?? []).filter((m) => m.body.includes("```decision"));
    const answer = async (authorId: string, body: string) => {
      const m = await projectAgent.sendMessage({ threadId: thread.id, authorKind: "user", authorId, body });
      await (await getAgentByName(env.THREAD_AGENT, thread.id)).wake({ kind: "message", messageId: m.id, body, authorId, seq: m.seq });
    };

    // Not one of the project's servers: refused, no card.
    const unknown = await ssh("evil.example.com", "id");
    expect(unknown.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("not one of the project's SSH servers") }] });

    const first = ssh("deploy@prod-web", "journalctl -u nginx -n 200");
    const [card] = await until(async () => ((await cards()).length ? cards() : null), "ssh card");
    expect(card!.body).toContain("journalctl -u nginx -n 200");
    expect(card!.body).toContain("SHA256:Q3l1x9Vb7Kp2");
    expect(card!.body).toContain("nginx 502");
    // Only the computer's owner answers it.
    await answer(await idOf(other), "Çalıştır");
    expect(await Promise.race([first.then(() => "answered"), new Promise((r) => setTimeout(() => r("waiting"), 300))])).toBe("waiting");
    await answer(me, "Bu çalışmada bu sunucuya izin ver");
    const out = await first;
    expect(JSON.parse(out.result.content[0]!.text)).toMatchObject({ exit_code: 0, stdout: "up 3 days\n" });
    // Allowed for the turn: the next command runs without a card.
    expect(JSON.parse((await ssh("prod-web", "df -h")).result.content[0]!.text).exit_code).toBe(0);
    expect(await cards()).toHaveLength(1);
    // A destructive one asks anyway, on a red card that recommends not running it.
    const rm = ssh("prod-web", "rm -rf /var/cache/app");
    await until(async () => (await cards()).length === 2, "danger card");
    expect((await cards())[1]!.body).toContain('"danger": true');
    await answer(me, "Çalıştırma");
    expect((await rm).result.isError).toBe(true);
    expect(ran).toEqual(["journalctl -u nginx -n 200", "df -h"]);

    const history = ((await (await api(`/api/projects/${project.id}/ssh`, { token: other })).json()) as { history: { command: string; decision: string; approvedBy: string | null }[] }).history;
    expect(history.map((h) => [h.command, h.decision, h.approvedBy])).toEqual([
      ["rm -rf /var/cache/app", "deny", "İsmail"],
      ["df -h", "turn", "İsmail"],
      ["journalctl -u nginx -n 200", "turn", "İsmail"],
    ]);
    // An admin can turn the server off, but not back on; agents then cannot use it.
    expect((await api(`/api/projects/${project.id}/ssh/hosts/${added.id}`, { method: "PATCH", token: other, body: JSON.stringify({ rule: "off" }) })).status).toBe(200);
    expect((await api(`/api/projects/${project.id}/ssh/hosts/${added.id}`, { method: "PATCH", token: other, body: JSON.stringify({ rule: "ask" }) })).status).toBe(403);
    expect((await ssh("prod-web", "uptime")).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("turned off") }] });
    runnerSide.send({ type: "task.done", taskId: start.taskId, ok: true, result: "Done." });
    await until(async () => (await projectAgent.getThread(thread.id))?.status === "review_ready", "idle");
    runnerSide.ws.close();
  });
});

describe("computer usage", () => {
  it("shows how busy the computer is while it is connected, from its pings", async () => {
    const user = await signUp();
    const { runner, token } = await pair(user);
    const at = "2026-11-01T12:00:00.000Z";
    const first = { at, cpu: { cores: 8 }, memory: { total: 16e9, available: 7e9 }, tasks: 0 };
    const { ws, send } = await connectRunner(token, ["folders", "stats"], { stats: first });
    const online = await until(async () => (await listRunners(user)).find((r) => r.features.includes("stats")), "hello");
    expect(online.online).toBe(true);
    expect(online.stats).toEqual(first);

    const second = { ...first, cpu: { percent: 41.5, cores: 8 }, memory: { total: 16e9, available: 1e9 }, swap: { total: 0, used: 0 }, disk: { total: 5e11, free: 4e10 }, tasks: 2, runnerMemory: 9e7 };
    send({ type: "ping", stats: second });
    await until(async () => (await listRunners(user))[0]?.stats?.tasks === 2, "ping's stats");
    expect((await listRunners(user))[0]?.stats).toEqual(second);

    // A malformed sample is dropped, not the ping; a ping without one changes nothing.
    send({ type: "ping", stats: { at, cpu: { cores: 0 }, memory: { total: -1 }, tasks: 1 } });
    send({ type: "ping" });
    await new Promise((r) => setTimeout(r, 100));
    expect((await listRunners(user))[0]?.stats).toEqual(second);

    // In a project, the computer's figures go with its folder to its owner only: a member sees the
    // folder, online, without them.
    const project = await createProject(user);
    expect(
      (await api(`/api/projects/${project.id}/workspace`, { method: "PUT", token: user, body: JSON.stringify({ runnerId: runner.id, path: "/Users/ismail/code/myrel", cli: "claude" }) })).status,
    ).toBe(200);
    const workspacesFor = async (token: string) =>
      ((await (await api(`/api/projects/${project.id}/workspace`, { token })).json()) as { workspaces: ProjectWorkspace[] }).workspaces;
    expect((await workspacesFor(user))[0]).toMatchObject({ online: true, stats: second });
    const member = await signUp();
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)")
      .bind(project.id, await idOf(member), Date.now())
      .run();
    const seen = (await workspacesFor(member))[0]!;
    expect(seen.online).toBe(true);
    expect(seen.stats).toBeUndefined();

    // Gone with the connection: a stale figure would be shown for an offline computer otherwise.
    ws.close();
    await until(async () => !(await listRunners(user))[0]?.online, "offline");
    expect((await listRunners(user))[0]?.stats).toBeUndefined();
    expect((await workspacesFor(user))[0]?.stats).toBeUndefined();
  });
});

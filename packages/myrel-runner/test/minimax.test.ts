import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerToServer } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AcpTurn, type AcpTurnOptions, acpSessionOptions } from "../src/acp";
import { ADAPTERS, detectClis, minimaxSubagent, minimaxUsage, type ParseState, parseMinimaxModels, safeModelArg } from "../src/clis";
import { type RunnerConfig, SessionStore } from "../src/config";
import { TaskRunner } from "../src/tasks";

const minimax = ADAPTERS.minimax;

let home: string;
const savedPath = process.env.PATH;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-minimax-"));
  process.env.MYREL_RUNNER_HOME = home;
});
afterEach(() => {
  process.env.PATH = savedPath;
});

/** A stand-in `mcode` alone on PATH. */
async function fakeMcode(script: string) {
  const bin = join(home, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "mcode"), script);
  await chmod(join(bin, "mcode"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
}

/** The model option of a MiniMax Code 0.8 session, as session/new lists it. */
const MODEL_OPTION = {
  type: "select",
  id: "model",
  name: "Model",
  category: "model",
  currentValue: "minimax/MiniMax-M4",
  options: [
    {
      value: "minimax/MiniMax-M4",
      name: "M4",
      _meta: { "minimax-code/model": { providerId: "minimax", modelId: "MiniMax-M4", thinking: { mode: "forced_on", defaultEffort: "default", effortOptions: ["low", "medium", "high", "xhigh", "max", "default"] } } },
    },
    { value: "minimax/MiniMax-M3#none-thinking", name: "M3", _meta: { "minimax-code/model": { thinking: { mode: "switchable" } } } },
    { value: "minimax/MiniMax-M3#thinking", name: "M3 · thinking", _meta: { "minimax-code/model": { thinking: { mode: "switchable" } } } },
    { value: "custom_provider:acme/coder-1", name: "coder-1" },
    { value: "bad model; rm -rf /", name: "x" },
  ],
};

describe("MiniMax Code arguments", () => {
  it("runs its ACP server, with the permission mode, model and effort for each access as session config", () => {
    expect(minimax.bin).toBe("mcode");
    expect(minimax.args({ access: "edit", resume: "s1", dirs: ["/docs"] })).toEqual(["acp"]);
    expect(minimax.args({ access: "edit", extra: ["-x"] })).toEqual(["acp", "-x"]);
    expect(minimax.acp!("read")).toMatchObject({ mode: "plan", allow: false, config: [{ id: "permissionMode", value: "default" }] });
    expect(minimax.acp!("edit")).toMatchObject({ mode: "default", allow: false, config: [{ id: "permissionMode", value: "default" }] });
    expect(minimax.acp!("auto")).toMatchObject({ mode: "default", allow: false, config: [{ id: "permissionMode", value: "auto" }] });
    expect(minimax.acp!("full")).toMatchObject({ mode: "default", allow: true, config: [{ id: "permissionMode", value: "bypassPermissions" }] });
    expect(minimax.acp!("edit").serverTools!("myrel")).toBe("mcp__myrel__");
    expect(minimax.acp!("edit", { model: "minimax/MiniMax-M3#thinking", effort: "high" }).config).toEqual([
      { id: "permissionMode", value: "default" },
      { id: "model", value: "minimax/MiniMax-M3#thinking" },
      { id: "thinkingEffort", value: "high" },
    ]);
    expect(minimax.acpFolders).toBe(true);
    // Its subagents run in sessions of their own, which it reports through its delegation extension.
    expect(minimax.acp!("edit").subagent).toBe(minimaxSubagent);
    expect(minimax.acp!("edit").delegation).toBe(true);
    expect(minimax.acp!("edit").usage).toBe(minimaxUsage);
  });

  it("counts its cache reads and writes as input, and its reasoning as output", () => {
    expect(minimaxUsage({ totalTokens: 1500, inputTokens: 300, outputTokens: 100, thoughtTokens: 50, cachedReadTokens: 1000, cachedWriteTokens: 50 })).toEqual({
      inputTokens: 1350,
      outputTokens: 150,
      cachedInputTokens: 1000,
    });
    // A turn that says nothing about its cache.
    expect(minimaxUsage({ totalTokens: 440, inputTokens: 400, outputTokens: 40 })).toEqual({ inputTokens: 400, outputTokens: 40 });
  });

  it("tells MiniMax Code below full access that what needs approval is declined", () => {
    expect(minimax.input!("a", "full")).toBe("a");
    expect(minimax.input!("a", "read")).toMatch(/^a\n\n\(myrel-runner: this run may only read/);
    expect(minimax.input!("a", "edit")).toMatch(/network commands or files outside this folder, are declined/);
    expect(minimax.input!("a", "auto")).toMatch(/safety check/);
  });

  it("is found when `mcode --version` prints a bare version", () => {
    expect(minimax.isMine!("0.8.3")).toBe(true);
    expect(minimax.isMine!("mcode: some other tool")).toBe(false);
  });

  it("lists the session's models with their thinking efforts, without its own default level", () => {
    expect(parseMinimaxModels([{ id: "permissionMode", options: [{ value: "default" }] }, MODEL_OPTION])).toEqual([
      { id: "minimax/MiniMax-M4", name: "M4", efforts: ["low", "medium", "high", "xhigh", "max"] },
      { id: "minimax/MiniMax-M3#none-thinking", name: "M3", efforts: [] },
      { id: "minimax/MiniMax-M3#thinking", name: "M3 · thinking", efforts: [] },
      { id: "custom_provider:acme/coder-1", name: "coder-1", efforts: [] },
    ]);
    expect(parseMinimaxModels(undefined)).toBeUndefined();
    expect(parseMinimaxModels([{ id: "permissionMode", options: [] }])).toBeUndefined();
    // A model's variant is a plain name too.
    expect(safeModelArg("minimax/MiniMax-M3#thinking")).toBe(true);
    expect(safeModelArg("#thinking")).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("MiniMax Code on this computer", () => {
  it("gives the session Myrel's server and the connectors, the token only in their headers", async () => {
    const connectors = [{ transport: "http" as const, name: "linear", url: "https://myrel.test/api/agent-mcp/thr_1/c/linear" }];
    const mcp = { url: "https://myrel.test/api/agent-mcp/thr_1", token: "t".repeat(32), dir: home, connectors, access: "edit" as const };
    const headers = [{ name: "Authorization", value: `Bearer ${"t".repeat(32)}` }];
    const agent = await minimax.agent(mcp);
    expect(agent.args).toEqual([]);
    expect(agent.mcpServers).toEqual([
      { type: "http", name: "myrel", url: "https://myrel.test/api/agent-mcp/thr_1", headers },
      { type: "http", name: "linear", url: connectors[0]!.url, headers },
    ]);
  });

  it("is found by `mcode --version`", async () => {
    await fakeMcode('#!/bin/sh\necho "0.8.3"\n');
    expect(await detectClis()).toEqual([{ id: "minimax", version: "0.8.3" }]);
  });

  it("reads its models from a new ACP session it closes before any prompt", async () => {
    // A stand-in ACP agent that records the calls it gets in a file.
    const log = join(home, "calls.txt");
    await fakeMcode(`#!${process.execPath}
const fs = require("node:fs");
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    fs.appendFileSync(${JSON.stringify(log)}, m.method + " " + JSON.stringify(m.params.mcpServers ?? null) + "\\n");
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "mvs_1", configOptions: [${JSON.stringify(MODEL_OPTION)}] } });
    if (m.method === "session/close") send({ id: m.id, result: {} });
  }
});
process.stdin.on("end", () => process.exit(0));
`);
    const models = await minimax.models!();
    expect(models?.map((m) => m.id)).toEqual(["minimax/MiniMax-M4", "minimax/MiniMax-M3#none-thinking", "minimax/MiniMax-M3#thinking", "custom_provider:acme/coder-1"]);
    const { readFile } = await import("node:fs/promises");
    await expect.poll(async () => (await readFile(log, "utf8")).trim().split("\n")).toEqual(["initialize null", "session/new []", "session/close null"]);
  });

  it("has no models when its ACP server does not answer", async () => {
    await fakeMcode("#!/bin/sh\nexit 3\n");
    expect(await acpSessionOptions("mcode", ["acp"], 5_000)).toBeUndefined();
    expect(await minimax.models!()).toBeUndefined();
  });

  it("runs a turn over ACP: plan mode for read, its permission mode, then the prompt, and keeps the session", async () => {
    await fakeMcode(`#!${process.execPath}
let buf = "";
const calls = [];
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.method) calls.push(m.method + (m.params?.modeId ? ":" + m.params.modeId : "") + (m.params?.configId ? ":" + m.params.configId + "=" + m.params.value : ""));
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "mvs_abc", modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] } } });
    if (m.method === "session/set_mode") send({ id: m.id, result: {} });
    if (m.method === "session/set_config_option") send({ id: m.id, result: { configOptions: [] } });
    if (m.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: "mvs_abc", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: process.argv.slice(2).join(" ") + " | " + calls.join(", ") } } } });
      send({ id: m.id, result: { stopReason: "end_turn", usage: { totalTokens: 110, inputTokens: 100, outputTokens: 10 } } });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`);
    const folder = join(home, "code");
    await mkdir(folder, { recursive: true });
    const config: RunnerConfig = { folders: [{ path: folder, name: "code" }], access: "read", worktrees: false };
    const sessions = new SessionStore();
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions });
    runner.setSender((f) => frames.push(f));
    const threadId = "thr_01JTEST0000000000000000000";
    await runner.start({ type: "task.start", taskId: "task_01JTEST0000000000000000000", threadId, folder, cli: "minimax", prompt: "hi" });
    await expect.poll(() => frames.find((f) => f.type === "task.done")).toBeTruthy();
    const done = frames.find((f) => f.type === "task.done") as { ok: boolean; result: string };
    expect(done.ok).toBe(true);
    expect(done.result).toBe("acp | initialize, session/new, session/set_mode:plan, session/set_config_option:permissionMode=default, session/prompt");
    expect(await sessions.get(threadId, "minimax")).toMatchObject({ id: "mvs_abc" });
  });
});

describe("ACP turn with the run's folders", () => {
  function turn(opts: Partial<AcpTurnOptions> = {}) {
    const sent: Array<Record<string, unknown>> = [];
    const state: ParseState = {};
    const t = new AcpTurn({ write: (line) => sent.push(JSON.parse(line)), end: () => {} }, { cwd: "/w", prompt: "hi", mcpServers: [], allow: false, ...opts }, state);
    return { t, sent, state };
  }
  // As MiniMax Code asks.
  const options = [
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ];

  it("allows reading the skills and other folders, and changing only the other folders", () => {
    const { t, sent } = turn({ folders: { read: ["/skills"], write: ["/docs"] } });
    const ask = (id: number, kind: string, ...paths: string[]) =>
      t.receive(
        JSON.stringify({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", options, toolCall: { toolCallId: "p", title: kind, kind, locations: paths.map((path) => ({ path })) } } }),
      );
    const picked = () => (sent.at(-1)!.result as { outcome: { optionId: string } }).outcome.optionId;
    ask(1, "read", "/skills/review/SKILL.md");
    expect(picked()).toBe("allow-once");
    ask(2, "read", "/docs/a.md");
    expect(picked()).toBe("allow-once");
    ask(3, "edit", "/docs/a.md");
    expect(picked()).toBe("allow-once");
    ask(4, "edit", "/skills/review/SKILL.md");
    expect(picked()).toBe("deny");
    // Not inside, however it is written.
    ask(5, "read", "/skills/../etc/passwd");
    expect(picked()).toBe("deny");
    ask(6, "read", "/skillsx/a");
    expect(picked()).toBe("deny");
    ask(7, "read", "/docs/a.md", "/etc/passwd");
    expect(picked()).toBe("deny");
    ask(8, "execute");
    expect(picked()).toBe("deny");
    ask(9, "read", "docs/a.md");
    expect(picked()).toBe("deny");
  });

  it("never allows changing a repository's git folder, or a file through a symlink that leads out", async () => {
    const root = await mkdtemp(join(tmpdir(), "myrel-acp-"));
    const docs = join(root, "docs");
    await mkdir(join(docs, ".git", "hooks"), { recursive: true });
    await mkdir(join(root, "elsewhere"));
    await symlink(join(root, "elsewhere"), join(docs, "out"));
    const { t, sent } = turn({ folders: { read: [], write: [docs] } });
    const ask = (id: number, kind: string, path: string) =>
      t.receive(JSON.stringify({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", options, toolCall: { kind, locations: [{ path }] } } }));
    const picked = () => (sent.at(-1)!.result as { outcome: { optionId: string } }).outcome.optionId;
    ask(1, "edit", join(docs, "new.md"));
    expect(picked()).toBe("allow-once");
    ask(2, "edit", join(docs, ".git", "config"));
    expect(picked()).toBe("deny");
    ask(3, "edit", join(docs, "sub", ".git", "hooks", "pre-commit"));
    expect(picked()).toBe("deny");
    ask(4, "read", join(docs, ".git", "config"));
    expect(picked()).toBe("allow-once");
    ask(5, "edit", join(docs, "out", "a.sh"));
    expect(picked()).toBe("deny");
  });

  it("declines files elsewhere when the run has no folders", () => {
    const { t, sent } = turn();
    t.receive(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: { sessionId: "s1", options, toolCall: { kind: "read", locations: [{ path: "/docs/a.md" }] } } }),
    );
    expect(sent.at(-1)).toMatchObject({ id: 1, result: { outcome: { optionId: "deny" } } });
  });
});

describe("MiniMax Code's subagents in the terminal", () => {
  /** A turn with MiniMax Code's options, already prompting; `update` feeds one session/update. */
  function prompting() {
    const sent: Array<Record<string, unknown>> = [];
    const state: ParseState = {};
    const t = new AcpTurn({ write: (line) => sent.push(JSON.parse(line)), end: () => {} }, { cwd: "/w", prompt: "hi", mcpServers: [], ...minimax.acp!("full"), delegationPollMs: 10 }, state);
    const reply = (result: unknown) => t.receive(JSON.stringify({ jsonrpc: "2.0", id: sent.at(-1)!.id, result }));
    t.start();
    reply({ protocolVersion: 1 });
    reply({ sessionId: "s1" });
    reply({});
    reply({});
    let reads = 0;
    const update = (u: Record<string, unknown>) => t.receive(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } }));
    const delegation = (members: Array<Record<string, unknown>>) =>
      t.receive(JSON.stringify({ jsonrpc: "2.0", method: "mcode/session/delegation_update", params: { sessionId: "s1", snapshot: { schemaVersion: 1, rootSessionId: "s1", members } } }));
    /** Answers the next read of the subagent's transcript with `updates`. */
    const transcript = async (updates: unknown[]) => {
      const asked = () => sent.filter((m) => m.method === "mcode/session/delegation/transcript");
      await expect.poll(() => asked().length).toBeGreaterThan(reads);
      reads++;
      t.receive(JSON.stringify({ jsonrpc: "2.0", id: asked().at(-1)!.id, result: { targetSessionId: "mvs_sub", updates, hasMore: false } }));
    };
    const end = () => t.receive(JSON.stringify({ jsonrpc: "2.0", id: sent.find((m) => m.method === "session/prompt")!.id, result: { stopReason: "end_turn" } }));
    return { t, sent, state, update, delegation, transcript, end };
  }
  const member = (status: string, age = 0) => ({
    sessionId: "mvs_sub",
    parentSessionId: "s1",
    agentName: "explore",
    task: "Read a.txt",
    status,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now() + age,
  });
  const started = { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", title: "task", rawInput: { description: "Read a.txt", prompt: "read it", agent_name: "explore" } };
  const background = {
    sessionUpdate: "tool_call_update",
    toolCallId: "call_1",
    status: "completed",
    rawOutput: { content: [{ type: "text", text: '<task_background task_id="bg_1" session_id="mvs_sub" active_child_tasks="1">\nStarted background task bg_1' }] },
  };
  const prompt = { sessionUpdate: "user_message_chunk", messageId: "m1", content: { type: "text", text: "read it" } };
  const read = { sessionUpdate: "tool_call", toolCallId: "sub_1", title: "read", status: "completed", rawInput: { path: "a.txt" } };
  const answer = { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "It says x." } };

  it("names a subagent's tool, in the background unless told otherwise", () => {
    expect(minimaxSubagent({ title: "task", rawInput: { description: "Look around", agent_name: "explore" } })).toEqual({ label: "explore", purpose: "Look around", background: true });
    expect(minimaxSubagent({ title: "task", rawInput: { description: "Look around", run_in_background: false } })).toEqual({ label: "Task", purpose: "Look around", background: false });
    // The other task tools work on a subagent that is already running.
    expect(minimaxSubagent({ title: "task_append", rawInput: { task_id: "bg_1" } })).toBeUndefined();
  });

  it("asks for the agent's extension, so it reports the sessions its subagents run in", () => {
    const { sent } = prompting();
    expect(sent[0]).toMatchObject({ method: "initialize", params: { clientCapabilities: { _meta: { "minimax-code/extensions": { version: 1, notifications: true } } } } });
  });

  it("shows the steps of a subagent that runs in the background, and ends it when its session is finished", async () => {
    const { state, update, delegation, transcript, end } = prompting();
    update(started);
    expect(state.agentNotes).toEqual([{ text: "Read a.txt", agent: { id: "call_1", label: "explore", state: "started" } }]);
    // The call ends at once: the subagent goes on in a session of its own.
    update(background);
    expect(state.agentNotes).toHaveLength(1);
    delegation([member("running")]);
    await transcript([prompt, read]);
    expect(state.progress).toBe("read: a.txt");
    expect(state.progressAgent).toEqual({ id: "call_1", label: "explore" });
    // The same step is not shown again on the next read; its message is a line of its own.
    await transcript([prompt, read, answer]);
    expect(state.agentNotes?.at(-1)).toMatchObject({ text: "It says x.", agent: { id: "call_1", label: "explore" } });
    expect(state.agentNotes).toHaveLength(2);
    delegation([member("completed", 5000)]);
    await transcript([prompt, read, answer]);
    expect(state.agentNotes).toHaveLength(3);
    expect(state.agentNotes?.at(-1)).toMatchObject({ text: "It says x.", agent: { id: "call_1", label: "explore", state: "done" } });
    end();
    expect(state.result).toBe("");
  });

  it("reads a subagent's steps while it runs in the foreground, and ends it with the call's answer", async () => {
    const { state, update, delegation, transcript } = prompting();
    update({ ...started, status: "in_progress", rawInput: { description: "Read a.txt", agent_name: "explore", run_in_background: false } });
    // Its session is not named until the call ends, so the agent's report of its sessions names it.
    delegation([member("running")]);
    await transcript([prompt, read]);
    expect(state.progress).toBe("read: a.txt");
    update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed", rawOutput: { content: [{ type: "text", text: "It says x." }] } });
    expect(state.agentNotes?.at(-1)).toMatchObject({ text: "It says x.", agent: { id: "call_1", label: "explore", state: "done" } });
  });

  it("ends a subagent that is still running when the turn ends", () => {
    const { state, update, delegation, end } = prompting();
    update(started);
    update(background);
    delegation([member("running")]);
    end();
    expect(state.agentNotes).toHaveLength(2);
    expect(state.agentNotes?.at(-1)).toMatchObject({ text: "", agent: { id: "call_1", label: "explore", state: "done" } });
  });

  it("stops reading when the agent does not answer a transcript request", async () => {
    const { t, sent, state, update, delegation, end } = prompting();
    update(started);
    update(background);
    delegation([member("running")]);
    const asked = () => sent.filter((m) => m.method === "mcode/session/delegation/transcript");
    await expect.poll(() => asked().length).toBe(1);
    t.receive(JSON.stringify({ jsonrpc: "2.0", id: asked()[0]!.id, error: { code: -32601, message: "not offered" } }));
    await new Promise((done) => setTimeout(done, 60));
    expect(asked()).toHaveLength(1);
    expect(state.agentNotes).toHaveLength(1);
    // It still ends with the turn.
    end();
    expect(state.agentNotes).toHaveLength(2);
  });
});

describe("MiniMax Code's usage in a turn", () => {
  it("takes the turn's usage from the prompt's answer, with cache reads and writes as input", () => {
    const sent: Array<Record<string, unknown>> = [];
    const state: ParseState = {};
    const t = new AcpTurn({ write: (line) => sent.push(JSON.parse(line)), end: () => {} }, { cwd: "/w", prompt: "hi", mcpServers: [], ...minimax.acp!("full") }, state);
    const reply = (result: unknown) => t.receive(JSON.stringify({ jsonrpc: "2.0", id: sent.at(-1)!.id, result }));
    t.start();
    reply({ protocolVersion: 1 });
    reply({ sessionId: "s1" });
    reply({});
    reply({});
    reply({ stopReason: "end_turn", usage: { totalTokens: 1500, inputTokens: 300, outputTokens: 100, thoughtTokens: 50, cachedReadTokens: 1000, cachedWriteTokens: 50 } });
    expect(state.usage).toEqual({ inputTokens: 1350, outputTokens: 150, cachedInputTokens: 1000 });
  });
});

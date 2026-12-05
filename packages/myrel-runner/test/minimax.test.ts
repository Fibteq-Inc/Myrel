import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerToServer } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AcpTurn, type AcpTurnOptions, acpSessionOptions } from "../src/acp";
import { ADAPTERS, detectClis, type ParseState, parseMinimaxModels, safeModelArg } from "../src/clis";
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

  it("declines files elsewhere when the run has no folders", () => {
    const { t, sent } = turn();
    t.receive(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: { sessionId: "s1", options, toolCall: { kind: "read", locations: [{ path: "/docs/a.md" }] } } }),
    );
    expect(sent.at(-1)).toMatchObject({ id: 1, result: { outcome: { optionId: "deny" } } });
  });
});

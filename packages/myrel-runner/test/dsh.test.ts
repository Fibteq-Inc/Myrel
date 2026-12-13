import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isExperimentalCli, type RunnerToServer } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AcpTurn, acpSessionOptions } from "../src/acp";
import { ADAPTERS, type AgentServer, detectClis, dshAccess, dshModelId, dshModelValue, type ParseState, parseDshModels } from "../src/clis";
import { type RunnerConfig, SessionStore } from "../src/config";
import { TaskRunner } from "../src/tasks";

const dsh = ADAPTERS.dsh;

let home: string;
const savedPath = process.env.PATH;
const savedMode = process.env.DSH_PERMISSION_MODE;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-dsh-"));
  process.env.MYREL_RUNNER_HOME = home;
});
afterEach(() => {
  process.env.PATH = savedPath;
  if (savedMode === undefined) delete process.env.DSH_PERMISSION_MODE;
  else process.env.DSH_PERMISSION_MODE = savedMode;
});

/** A stand-in `dsh` alone on PATH (with the system's own folders). */
async function fakeDsh(script: string) {
  const bin = join(home, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "dsh"), script);
  await chmod(join(bin, "dsh"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
}

/** The config options of a DeepSeek Harness ACP session, as session/new lists them: models grouped by provider. */
const MODEL_OPTION = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: '["deepseek-official","deepseek-v4-flash"]',
  options: [
    {
      group: "deepseek-official",
      name: "DeepSeek",
      options: [
        { value: '["deepseek-official","deepseek-v4-flash"]', name: "DeepSeek V4 Flash" },
        { value: '["deepseek-official","deepseek-v4-pro"]', name: "DeepSeek V4 Pro", description: "Slower, smarter" },
      ],
    },
    {
      group: "openrouter",
      name: "OpenRouter",
      options: [
        { value: '["openrouter","qwen/qwen3-coder"]', name: "Qwen3 Coder" },
        { value: '["openrouter","bad; rm -rf /"]', name: "x" },
        { value: "not json", name: "y" },
      ],
    },
  ],
};
const EFFORT_OPTION = {
  id: "reasoning_effort",
  name: "Reasoning effort",
  category: "thought_level",
  type: "select",
  currentValue: "",
  options: [
    { value: "", name: "Provider default" },
    { value: "high", name: "High" },
    { value: "max", name: "Max" },
  ],
};

describe("DeepSeek Harness arguments", () => {
  it("runs its ACP profile, never with more than edit access", () => {
    expect(dsh.bin).toBe("dsh");
    expect(dsh.args({ access: "full", resume: "s1", dirs: ["/docs"] })).toEqual(["--profile", "acp"]);
    expect(dsh.args({ access: "edit", extra: ["-x"] })).toEqual(["--profile", "acp", "-x"]);
    expect(isExperimentalCli("dsh")).toBe(true);
    expect(isExperimentalCli("claude")).toBe(false);
    expect(dshAccess("read")).toBe("read");
    for (const access of ["edit", "auto", "full"] as const) {
      expect(dshAccess(access)).toBe("edit");
      // Nothing it asks about is allowed but the run's own tools, at any access: it has no modes either.
      expect(dsh.acp!(access)).toMatchObject({ allow: false, config: [] });
      expect(dsh.acp!(access).mode).toBeUndefined();
      expect(dsh.env!(access)).toEqual({ DSH_PERMISSION_MODE: "workspace-write" });
    }
    expect(dsh.env!("read")).toEqual({ DSH_PERMISSION_MODE: "read-only" });
    expect(dsh.acp!("edit").serverTools!("myrel")).toBe("mcp__myrel__");
  });

  it("picks the model and effort as session config, the model as the JSON pair it takes", () => {
    expect(dsh.acp!("edit", { model: "deepseek-official/deepseek-v4-pro", effort: "high" }).config).toEqual([
      { id: "model", value: '["deepseek-official","deepseek-v4-pro"]' },
      { id: "reasoning_effort", value: "high" },
    ]);
    // A model it would not know is left out rather than sent as something else.
    expect(dsh.acp!("edit", { model: "deepseek-v4-pro" }).config).toEqual([]);
    expect(dshModelValue("openrouter/qwen/qwen3-coder")).toBe('["openrouter","qwen/qwen3-coder"]');
    expect(dshModelId('["openrouter","qwen/qwen3-coder"]')).toBe("openrouter/qwen/qwen3-coder");
    expect(dshModelId('["a/b","c"]')).toBeUndefined();
    expect(dshModelId('["deepseek-official","bad; rm -rf /"]')).toBeUndefined();
    expect(dshModelId("deepseek-v4-flash")).toBeUndefined();
    expect(dsh.acp!("edit").modelName!('["deepseek-official","deepseek-v4-flash"]')).toBe("deepseek-official/deepseek-v4-flash");
  });

  it("tells it what is declined, and that it stays at edit", () => {
    expect(dsh.input!("a", "read")).toMatch(/^a\n\n\(myrel-runner: this run may only read/);
    for (const access of ["edit", "auto", "full"] as const) expect(dsh.input!("a", access)).toMatch(/never runs with more than edit access/);
  });

  it("is found when `dsh --version` prints a bare version, not the distributed shell", () => {
    expect(dsh.isMine!("0.3.0-rc.1")).toBe(true);
    expect(dsh.isMine!("Distributed Shell / Dancer's shell. version 0.25.10")).toBe(false);
  });

  it("lists the session's models by provider, with the efforts of its current model", () => {
    expect(parseDshModels([MODEL_OPTION, EFFORT_OPTION])).toEqual([
      { id: "deepseek-official/deepseek-v4-flash", name: "DeepSeek V4 Flash", efforts: ["high", "max"] },
      { id: "deepseek-official/deepseek-v4-pro", name: "DeepSeek V4 Pro", efforts: [] },
      { id: "openrouter/qwen/qwen3-coder", name: "Qwen3 Coder", efforts: [] },
    ]);
    expect(parseDshModels([MODEL_OPTION])?.[0]).toEqual({ id: "deepseek-official/deepseek-v4-flash", name: "DeepSeek V4 Flash", efforts: [] });
    expect(parseDshModels(undefined)).toBeUndefined();
    expect(parseDshModels([EFFORT_OPTION])).toBeUndefined();
  });
});

describe("ACP turn whose permission requests name only the tool call", () => {
  it("allows the run's own MCP tools by the title the call was reported with, and declines the rest", () => {
    const sent: Array<Record<string, unknown>> = [];
    const state: ParseState = {};
    const mcpServers = [{ type: "http" as const, name: "myrel", url: "https://myrel.test/mcp", headers: [] }];
    const t = new AcpTurn({ write: (line) => sent.push(JSON.parse(line)), end: () => {} }, { cwd: "/w", prompt: "hi", mcpServers, ...dsh.acp!("full") }, state);
    t.start();
    t.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }));
    t.receive(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s1", configOptions: [MODEL_OPTION] } }));
    expect(state.model).toBe("deepseek-official/deepseek-v4-flash");
    const update = (toolCallId: string, title: string) =>
      t.receive(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId, title, kind: "other", status: "in_progress", rawInput: {} } },
        }),
      );
    const options = [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ];
    const ask = (id: number, toolCallId: string) =>
      t.receive(JSON.stringify({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", options, toolCall: { toolCallId } } }));
    const picked = () => (sent.at(-1)!.result as { outcome: { optionId: string } }).outcome.optionId;
    update("c1", "mcp__myrel__reply");
    update("c2", "bash");
    ask(90, "c1");
    expect(picked()).toBe("allow-once");
    ask(91, "c2");
    expect(picked()).toBe("reject-once");
    ask(92, "unknown");
    expect(picked()).toBe("reject-once");
  });
});

describe.skipIf(process.platform === "win32")("DeepSeek Harness on this computer", () => {
  it("gives the session Myrel's server and the connectors, a command one by its full path", async () => {
    const bin = join(home, "tools");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "pg-mcp"), "#!/bin/sh\n");
    await chmod(join(bin, "pg-mcp"), 0o755);
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    const connectors: AgentServer[] = [
      { transport: "http", name: "linear", url: "https://myrel.test/api/agent-mcp/thr_1/c/linear" },
      { transport: "stdio", name: "postgres", command: "pg-mcp", args: ["--ro"], env: { DATABASE_URL: "postgres://x" } },
      { transport: "stdio", name: "gone", command: "not-installed-anywhere", args: [], env: {} },
    ];
    const mcp = { url: "https://myrel.test/api/agent-mcp/thr_1", token: "t".repeat(32), dir: home, connectors, access: "edit" as const };
    const headers = [{ name: "Authorization", value: `Bearer ${"t".repeat(32)}` }];
    const agent = await dsh.agent(mcp);
    expect(agent.args).toEqual([]);
    expect(agent.mcpServers).toEqual([
      { type: "http", name: "myrel", url: "https://myrel.test/api/agent-mcp/thr_1", headers },
      { type: "http", name: "linear", url: "https://myrel.test/api/agent-mcp/thr_1/c/linear", headers },
      { name: "postgres", command: join(bin, "pg-mcp"), args: ["--ro"], env: [{ name: "DATABASE_URL", value: "postgres://x" }] },
    ]);
  });

  it("is found by `dsh --version`", async () => {
    await fakeDsh('#!/bin/sh\necho "0.3.0-rc.1"\n');
    expect((await detectClis()).find((c) => c.id === "dsh")).toEqual({ id: "dsh", version: "0.3.0-rc.1" });
  });

  it("is not taken for the distributed shell", async () => {
    await fakeDsh("#!/bin/sh\necho \"Distributed Shell / Dancer's shell. version 0.25.10\"\n");
    expect((await detectClis()).find((c) => c.id === "dsh")).toBeUndefined();
  });

  it("reads its models from a new session of its ACP profile, closed before any prompt", async () => {
    const log = join(home, "calls.txt");
    await fakeDsh(`#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(log)}, "argv " + process.argv.slice(2).join(" ") + "\\n");
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    fs.appendFileSync(${JSON.stringify(log)}, m.method + " " + JSON.stringify(m.params.mcpServers ?? null) + "\\n");
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, authMethods: [] } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "d1", configOptions: [${JSON.stringify(MODEL_OPTION)}, ${JSON.stringify(EFFORT_OPTION)}] } });
    if (m.method === "session/close") send({ id: m.id, result: {} });
  }
});
process.stdin.on("end", () => process.exit(0));
`);
    const models = await dsh.models!();
    expect(models?.map((m) => m.id)).toEqual(["deepseek-official/deepseek-v4-flash", "deepseek-official/deepseek-v4-pro", "openrouter/qwen/qwen3-coder"]);
    await expect.poll(async () => (await readFile(log, "utf8")).trim().split("\n")).toEqual(["argv --profile acp", "initialize null", "session/new []", "session/close null"]);
  });

  it("has no models when its ACP profile does not answer (no credentials, say)", async () => {
    await fakeDsh("#!/bin/sh\nexit 3\n");
    expect(await acpSessionOptions("dsh", ["--profile", "acp"], 5_000)).toBeUndefined();
    expect(await dsh.models!()).toBeUndefined();
  });

  it("runs a turn with full access as edit: its sandbox set over the person's own, the model, then the prompt", async () => {
    // The person's own environment would turn its sandbox off.
    process.env.DSH_PERMISSION_MODE = "danger-full-access";
    await fakeDsh(`#!${process.execPath}
let buf = "";
const calls = [];
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.method) calls.push(m.method + (m.params?.configId ? ":" + m.params.configId + "=" + m.params.value : ""));
    if (m.id === 50) calls.push("permission:" + m.result.outcome.optionId);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {}, list: {} } }, authMethods: [] } });
    if (m.method === "session/new") send({ id: m.id, result: { sessionId: "dsh_abc", configOptions: [] } });
    if (m.method === "session/set_config_option") send({ id: m.id, result: { configOptions: [${JSON.stringify(MODEL_OPTION)}] } });
    if (m.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: "dsh_abc", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "bash", kind: "other", status: "in_progress", rawInput: { command: "curl example.com" } } } });
      send({ id: 50, method: "session/request_permission", params: { sessionId: "dsh_abc", toolCall: { toolCallId: "c1" }, options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }, { optionId: "reject-once", name: "Reject", kind: "reject_once" }] } });
      setTimeout(() => {
        send({ method: "session/update", params: { sessionId: "dsh_abc", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: [process.argv.slice(2).join(" "), process.env.DSH_PERMISSION_MODE, calls.join(", ")].join(" | ") } } } });
        send({ id: m.id, result: { stopReason: "end_turn" } });
      }, 50);
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`);
    const folder = join(home, "code");
    await mkdir(folder, { recursive: true });
    const config: RunnerConfig = { folders: [{ path: folder, name: "code" }], access: "full", worktrees: false };
    const sessions = new SessionStore();
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions });
    runner.setSender((f) => frames.push(f));
    const threadId = "thr_01JTEST0000000000000000000";
    await runner.start({
      type: "task.start",
      taskId: "task_01JTEST0000000000000000000",
      threadId,
      folder,
      cli: "dsh",
      prompt: "hi",
      model: { model: "deepseek-official/deepseek-v4-pro", effort: "high" },
    });
    await expect.poll(() => frames.find((f) => f.type === "task.done")).toBeTruthy();
    const done = frames.find((f) => f.type === "task.done") as { ok: boolean; result: string };
    expect(done.ok).toBe(true);
    expect(done.result).toBe(
      '--profile acp | workspace-write | initialize, session/new, session/set_config_option:model=["deepseek-official","deepseek-v4-pro"], session/set_config_option:reasoning_effort=high, session/prompt, permission:reject-once',
    );
    expect(await sessions.get(threadId, "dsh")).toMatchObject({ id: "dsh_abc" });
  });
});

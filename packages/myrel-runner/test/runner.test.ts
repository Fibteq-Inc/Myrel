import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerToServer } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionsDir } from "../src/claude-sessions";
import { ADAPTERS, type ParseState } from "../src/clis";
import { loadConfig, type RunnerConfig, SessionStore, saveConfig, shareFolder, unshareFolder } from "../src/config";
import { readRunning, saveInterrupted, takeInterrupted, writeRunning } from "../src/restart";
import { RUNNER_VERSION } from "../src/runner";
import { sharedFolder, TaskRunner } from "../src/tasks";
import { isNewer } from "../src/update";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-runner-"));
  process.env.MYREL_RUNNER_HOME = home;
});

describe("config", () => {
  it("shares and unshares folders by absolute path", async () => {
    const config = await loadConfig();
    expect(config).toEqual({ folders: [], access: "edit" });
    expect(shareFolder(config, "/tmp/project/../project")).toBe(true);
    expect(shareFolder(config, "/tmp/project")).toBe(false);
    expect(config.folders).toEqual([{ path: "/tmp/project", name: "project" }]);
    await saveConfig(config);
    expect((await loadConfig()).folders).toHaveLength(1);
    expect(unshareFolder(config, "/tmp/project")).toBe(true);
  });
});

describe("env overrides", () => {
  it("uses MYREL_SERVER and MYREL_RUNNER_TOKEN without saving the token", async () => {
    await saveConfig({ folders: [], access: "edit", server: "https://saved.example", token: "art_saved" });
    process.env.MYREL_SERVER = "https://env.example";
    process.env.MYREL_RUNNER_TOKEN = "art_env";
    try {
      const config = await loadConfig();
      expect(config).toMatchObject({ server: "https://env.example", token: "art_env" });
      shareFolder(config, "/tmp/x");
      await saveConfig(config);
      delete process.env.MYREL_RUNNER_TOKEN;
      expect((await loadConfig()).token).toBe("art_saved");
    } finally {
      delete process.env.MYREL_SERVER;
      delete process.env.MYREL_RUNNER_TOKEN;
    }
  });
});

describe("sharedFolder", () => {
  it("accepts only folders the user shared, after resolving symlinks and ..", async () => {
    const shared = join(home, "code");
    await mkdir(join(shared, "sub"), { recursive: true });
    const config: RunnerConfig = { folders: [{ path: shared, name: "code" }], access: "edit" };
    expect(await sharedFolder(config, shared)).toBeTruthy();
    expect(await sharedFolder(config, join(shared, "sub", ".."))).toBeTruthy();
    expect(await sharedFolder(config, join(shared, "sub"))).toBeNull();
    expect(await sharedFolder(config, home)).toBeNull();
    expect(await sharedFolder(config, "/does/not/exist")).toBeNull();
  });
});

describe("CLI output parsing", () => {
  it("reads Claude Code stream-json", () => {
    const state: ParseState = {};
    const lines = [
      { type: "system", subtype: "init", session_id: "s-1" },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }] } },
      { type: "result", subtype: "success", is_error: false, result: "All 12 tests pass.", session_id: "s-1" },
    ];
    lines.forEach((l, i) => {
      ADAPTERS.claude.line(JSON.stringify(l), state);
      if (i === 1) expect(state.progress).toBe("Bash: pnpm test");
    });
    expect(state).toMatchObject({ sessionId: "s-1", result: "All 12 tests pass.", failed: false });
    expect(ADAPTERS.claude.args({ access: "edit", resume: "s-1" })).toEqual(
      expect.arrayContaining(["--permission-mode", "acceptEdits", "--resume", "s-1"]),
    );
    // codex exec takes its own flags before the resume subcommand, then the session and the prompt.
    expect(ADAPTERS.codex.args({ access: "edit", resume: "s-2" }).slice(-3)).toEqual(["resume", "s-2", "-"]);
  });

  it("reads Claude Code compacting its context", () => {
    const state: ParseState = {};
    // As Claude Code's stream-json prints it (SDKCompactBoundaryMessage): by itself, then on /compact.
    const boundary = (compact_metadata: object) => JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "s-1", uuid: "u-1", compact_metadata });
    ADAPTERS.claude.line(boundary({ trigger: "auto", pre_tokens: 167_342 }), state);
    ADAPTERS.claude.line(boundary({ trigger: "manual", pre_tokens: 0 }), state);
    expect(state.compactions).toEqual([{ trigger: "auto", tokens: 167_342 }, { trigger: "manual" }]);
    expect(state.progress).toBeUndefined();
  });

  it("runs Claude Code in auto mode and keeps Codex's auto sandbox at workspace-write", () => {
    const args = ADAPTERS.claude.args({ access: "auto", asks: true });
    expect(args).toEqual(expect.arrayContaining(["--permission-mode", "auto", "--permission-prompt-tool", "mcp__myrel__approve_access"]));
    expect(ADAPTERS.codex.args({ access: "auto" })).toEqual(expect.arrayContaining(["--sandbox", "workspace-write"]));
    expect(ADAPTERS.antigravity.args({ access: "auto" })).toEqual(expect.arrayContaining(["--mode", "accept-edits"]));
  });

  it("starts Claude Code with only Myrel's MCP servers, its own tools loaded up front", async () => {
    const dir = await mkdtemp(join(tmpdir(), "myrel-agent-"));
    const agent = await ADAPTERS.claude.agent({ url: "https://myrel.test/mcp", token: "t".repeat(32), dir });
    // The person's own MCP servers would hold up the first model call (up to 30s for one that hangs).
    expect(agent.args).toEqual(expect.arrayContaining(["--strict-mcp-config"]));
    expect(agent.env).toMatchObject({ ENABLE_CLAUDEAI_MCP_SERVERS: "false", MCP_TIMEOUT: "10000" });
    const config = JSON.parse(await readFile(agent.args[agent.args.indexOf("--mcp-config") + 1]!, "utf8"));
    expect(config.mcpServers.myrel.alwaysLoad).toBe(true);
  });

  it("passes the project's other folders to each CLI", () => {
    expect(ADAPTERS.claude.args({ access: "full", dirs: ["/a"] })).toEqual(
      expect.arrayContaining(["--permission-mode", "bypassPermissions", "--add-dir", "/a"]),
    );
    expect(ADAPTERS.codex.args({ access: "edit", dirs: ["/a", "/b"] })).toEqual(
      expect.arrayContaining(["--add-dir", "/a", "--add-dir", "/b"]),
    );
    expect(ADAPTERS.antigravity.args({ access: "edit", dirs: ["/a", "/b"] })).toEqual(
      expect.arrayContaining(["--add-dir", "/a", "--add-dir", "/b"]),
    );
  });

  it("reads Codex JSONL and Antigravity's stream-json", () => {
    const codex: ParseState = {};
    ADAPTERS.codex.line(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "ls" } }), codex);
    expect(codex.progress).toBe("$ ls");
    ADAPTERS.codex.line(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Done." } }), codex);
    expect(codex.result).toBe("Done.");

    const agy: ParseState = {};
    ADAPTERS.antigravity.line(JSON.stringify({ event: "init", conversation_id: "c-1", init: { cwd: "/w", tools: [] } }), agy);
    expect(agy.sessionId).toBe("c-1");
    const step = (s: Record<string, unknown>) => JSON.stringify({ event: "step_update", step_update: { conversation_id: "c-1", ...s } });
    ADAPTERS.antigravity.line(step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_info: { name: "run_command", parameters: { command: "ls" } } }), agy);
    expect(agy.progress).toBe("run_command: ls");
    ADAPTERS.antigravity.line(step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "Mer" }), agy);
    ADAPTERS.antigravity.line(step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "haba" }), agy);
    expect(agy.progress).toBe("Merhaba");
    ADAPTERS.antigravity.line(JSON.stringify({ event: "result", result: { conversation_id: "c-1", status: "SUCCESS", response: "Merhaba" } }), agy);
    expect(agy).toMatchObject({ result: "Merhaba", failed: false });
  });

  it("gives Antigravity the prompt on stdin and reads its errors", () => {
    expect(JSON.parse(ADAPTERS.antigravity.input!("a\nb", "full"))).toEqual({ event: "user", message: { content: "a\nb" } });
    // Below full access it is told that a step needing approval would end the run.
    expect(JSON.parse(ADAPTERS.antigravity.input!("a", "edit")).message.content).toMatch(/^a\n\n\(myrel-runner: .*cannot run shell commands/);
    expect(ADAPTERS.antigravity.args({ access: "full", resume: "c-1" })).toEqual(
      expect.arrayContaining(["--dangerously-skip-permissions", "--conversation", "c-1"]),
    );
    // As agy prints it when nobody signed in.
    const agy: ParseState = {};
    ADAPTERS.antigravity.line(
      JSON.stringify({ event: "result", result: { conversation_id: "", status: "ERROR", response: "", error: "authentication failed or timed out" } }),
      agy,
    );
    expect(agy).toMatchObject({ failed: true, result: "authentication failed or timed out" });
  });

  it("says what stopped Antigravity when a step it may not take ended the run", () => {
    // As agy 1.4.6 prints it after declining `ls -la` with --mode accept-edits: a success with no answer.
    const agy: ParseState = {};
    const denied = [{ action: "command", display_name: "RunCommand" }];
    ADAPTERS.antigravity.line(JSON.stringify({ event: "result", result: { conversation_id: "c", status: "SUCCESS", response: "", num_turns: 1, denied_actions: denied } }), agy);
    expect(agy.failed).toBe(true);
    expect(agy.result).toContain('the "command" permission');
    // An answer it still gave stands.
    const answered: ParseState = {};
    ADAPTERS.antigravity.line(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "Bitti.", denied_actions: denied } }), answered);
    expect(answered).toMatchObject({ failed: false, result: "Bitti." });
  });

  it("shows Codex's commands without their shell wrapper and its messages whole", () => {
    const codex: ParseState = {};
    const command = `/bin/zsh -lc "rg --files -g '"'!node_modules'"'"`;
    ADAPTERS.codex.line(JSON.stringify({ type: "item.started", item: { type: "command_execution", command } }), codex);
    expect(codex.progress).toBe("$ rg --files -g '!node_modules'");
    const text = `${"Kayıt adımı bir SQL prosedürünü çağırıyor. ".repeat(10)}\nİkinci satır.`;
    ADAPTERS.codex.line(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }), codex);
    expect(codex.progress).toBe(text.trim());
  });

  it("fails a Codex run only when its turn fails, not on an error it recovered from", () => {
    const recovered: ParseState = {};
    ADAPTERS.codex.line(JSON.stringify({ type: "error", message: "Reconnecting... 1/5" }), recovered);
    ADAPTERS.codex.line(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Bitti." } }), recovered);
    ADAPTERS.codex.line(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }), recovered);
    expect(recovered.failed).toBeFalsy();
    expect(recovered.result).toBe("Bitti.");

    const failed: ParseState = {};
    ADAPTERS.codex.line(JSON.stringify({ type: "error", message: "stream disconnected" }), failed);
    ADAPTERS.codex.line(JSON.stringify({ type: "turn.failed", error: { message: "stream disconnected" } }), failed);
    expect(failed.failed).toBe(true);
    expect(failed.result).toBe("stream disconnected");
  });
});

describe("CLI usage", () => {
  it("sums Claude Code's model calls once each, then takes the run's totals", () => {
    const state: ParseState = {};
    const call = (id: string, text: string) => ({
      type: "assistant",
      message: { id, model: "claude-sonnet-5-5", usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 }, content: [{ type: "text", text }] },
    });
    // One call's parts arrive as separate events with the same usage.
    for (const l of [{ type: "system", subtype: "init", model: "claude-sonnet-5-5" }, call("m1", "a"), call("m1", "b"), call("m2", "c")]) {
      ADAPTERS.claude.line(JSON.stringify(l), state);
    }
    expect(state.usage).toEqual({ inputTokens: 200, outputTokens: 10, cachedInputTokens: 180 });
    expect(state.model).toBe("claude-sonnet-5-5");
    ADAPTERS.claude.line(JSON.stringify({ type: "result", result: "ok", usage: { input_tokens: 30, cache_read_input_tokens: 270, output_tokens: 15 } }), state);
    expect(state.usage).toEqual({ inputTokens: 300, outputTokens: 15, cachedInputTokens: 270 });
  });

  describe("Claude Code's model time", () => {
    /** Figures a real run printed: the totals are the session's, across turns and processes. */
    const result = (apiMs: number, sessionOutput: number, output: number) =>
      JSON.stringify({ type: "result", result: "ok", duration_ms: 9000, duration_api_ms: apiMs, usage: { input_tokens: 4, output_tokens: output }, modelUsage: { "claude-haiku-5-5": { outputTokens: sessionOutput } } });
    const run = (session: ParseState["claudeSession"], ...lines: string[]) => {
      const state: ParseState = { claudeSession: session };
      for (const l of lines) ADAPTERS.claude.line(l, state);
      return state;
    };

    it("is the session's total in a new session, a message put in mid-turn included", () => {
      const state = run({ apiMs: 0, output: 0, fresh: true }, result(1140, 87, 87), result(2356, 394, 307));
      expect(state.usage).toMatchObject({ modelMs: 2356, outputTokens: 394 });
      expect(state.claudeTotals).toEqual({ apiMs: 2356, output: 394 });
    });

    it("is what the total grew by in a resumed one", () => {
      expect(run({ apiMs: 2356, output: 394 }, result(2756, 400, 6)).usage!.modelMs).toBe(400);
    });

    it("is the total itself when the CLI started the resumed session's totals from zero", () => {
      expect(run({ apiMs: 2356, output: 394 }, result(400, 6, 6)).usage!.modelMs).toBe(400);
      expect(run({ apiMs: 300, output: 394 }, result(400, 6, 6)).usage!.modelMs).toBe(400);
    });

    it("is not known when the session's earlier totals are not, or the CLI says none", () => {
      const state = run(undefined, result(2756, 400, 6));
      expect(state.usage).not.toHaveProperty("modelMs");
      // The next run starts from here.
      expect(state.claudeTotals).toEqual({ apiMs: 2756, output: 400 });
      expect(run({ apiMs: 0, output: 0, fresh: true }, JSON.stringify({ type: "result", result: "ok", usage: { input_tokens: 1, output_tokens: 1 } })).usage).not.toHaveProperty("modelMs");
    });
  });

  it("reads Codex's turn usage and Antigravity's run totals", () => {
    const codex: ParseState = {};
    ADAPTERS.codex.line(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 40 } }), codex);
    expect(codex.usage).toEqual({ inputTokens: 500, outputTokens: 40, cachedInputTokens: 400 });

    const agy: ParseState = {};
    ADAPTERS.antigravity.line(JSON.stringify({ event: "init", conversation_id: "c", init: { model: "gemini-3.1-pro" } }), agy);
    const usage = { input_tokens: 300, output_tokens: 50, thinking_tokens: 20, cache_read_tokens: 400, total_tokens: 770 };
    ADAPTERS.antigravity.line(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "ok", usage } }), agy);
    // The total counts the cache reads apart from input_tokens here, so they are input too.
    expect(agy).toMatchObject({ model: "gemini-3.1-pro", usage: { inputTokens: 700, outputTokens: 70 } });
  });
});

describe.skipIf(process.platform === "win32")("as the thread's agent", () => {
  const mcp = () => ({ url: "https://myrel.test/api/agent-mcp/thr_1", token: "t".repeat(32), dir: home });

  it("gives Codex the endpoint as config overrides and the token in its environment", async () => {
    const agent = await ADAPTERS.codex.agent(mcp());
    expect(agent).toEqual({
      args: [
        "-c",
        'mcp_servers.myrel.url="https://myrel.test/api/agent-mcp/thr_1"',
        "-c",
        'mcp_servers.myrel.bearer_token_env_var="MYREL_MCP_TOKEN"',
        // codex exec cannot ask, so Myrel's tools are approved up front.
        "-c",
        'mcp_servers.myrel.default_tools_approval_mode="approve"',
      ],
      env: { MYREL_MCP_TOKEN: "t".repeat(32) },
    });
    // The prompt still comes last, on stdin.
    expect(ADAPTERS.codex.args({ access: "edit", extra: agent.args }).at(-1)).toBe("-");
  });

  it("adds Myrel's bridge to Antigravity's global config once and keeps the run's token out of it", async () => {
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
      await writeFile(join(home, ".gemini", "antigravity-cli", "settings.json"), JSON.stringify({ model: "x", permissions: { allow: ["command(git)"] } }));
      const connectors = [{ transport: "http" as const, name: "linear", url: "https://myrel.test/api/agent-mcp/thr_1/c/linear" }];
      const agent = await ADAPTERS.antigravity.agent({ ...mcp(), dir: await mkdtemp(join(home, "run-")), connectors });
      await ADAPTERS.antigravity.agent({ ...mcp(), dir: await mkdtemp(join(home, "run-")) });

      const global = await readFile(join(home, ".gemini", "config", "mcp_config.json"), "utf8");
      expect(JSON.parse(global).mcpServers.myrel.args.at(-1)).toBe("mcp-bridge");
      expect(global).not.toContain("t".repeat(32));
      const settings = JSON.parse(await readFile(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8"));
      expect(settings).toEqual({ model: "x", permissions: { allow: ["command(git)", "mcp(myrel/*)"] } });

      const run = agent.env!.MYREL_MCP_BRIDGE!;
      expect(JSON.parse(await readFile(run, "utf8"))).toEqual({
        token: "t".repeat(32),
        servers: [{ transport: "http", name: "myrel", url: mcp().url }, connectors[0]],
      });
      expect((await stat(run)).mode & 0o777).toBe(0o600);
    } finally {
      process.env.HOME = saved;
    }
  });

  it("leaves Antigravity's settings alone when they are not JSON", async () => {
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      await mkdir(join(home, ".gemini", "antigravity-cli"), { recursive: true });
      await writeFile(join(home, ".gemini", "antigravity-cli", "settings.json"), "{ broken");
      await expect(ADAPTERS.antigravity.agent(mcp())).rejects.toThrow(/as JSON/);
      expect(await readFile(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8")).toBe("{ broken");
    } finally {
      process.env.HOME = saved;
    }
  });

  it("asks about SSH even with full access and never lets Claude Code read SSH keys", async () => {
    const claude = await ADAPTERS.claude.agent({ ...mcp(), asks: true, access: "full" });
    const allowed = claude.args[claude.args.indexOf("--allowedTools") + 1];
    expect(allowed).toBe("mcp__myrel,Bash,WebFetch,WebSearch");
    expect(claude.args[claude.args.indexOf("--disallowedTools") + 1]).toBe("Bash(gh pr create:*),Bash(gh issue create:*),Bash(gh issue comment:*),Bash(gh issue edit:*),Bash(gh issue close:*),Bash(gh issue reopen:*),Bash(gh issue delete:*)");
    const settings = JSON.parse(await readFile(claude.args[claude.args.indexOf("--settings") + 1]!, "utf8"));
    expect(settings.permissions.ask).toEqual(["Bash(ssh:*)", "Bash(scp:*)", "Bash(sftp:*)", "Bash(rsync:*)"]);
    expect(settings.permissions.deny).toEqual([
      "Read(~/.ssh/**)",
      "Edit(~/.ssh/**)",
      "Read(~/.myrel-runner/ssh/**)",
      "Edit(~/.myrel-runner/ssh/**)",
    ]);

    // Without Myrel to ask (bypassing permissions), SSH is refused outright.
    const bypass = await ADAPTERS.claude.agent({ ...mcp(), access: "full" });
    expect(bypass.args[bypass.args.indexOf("--disallowedTools") + 1]).toContain("Bash(ssh:*)");
    const plain = JSON.parse(await readFile(bypass.args[bypass.args.indexOf("--settings") + 1]!, "utf8"));
    expect(plain.permissions.ask).toBeUndefined();
    expect(plain.disableAllHooks).toBeUndefined();
  });

  it("runs no hooks below full access", async () => {
    for (const access of ["read", "edit", "auto"] as const) {
      const claude = await ADAPTERS.claude.agent({ ...mcp(), asks: true, access });
      const settings = JSON.parse(await readFile(claude.args[claude.args.indexOf("--settings") + 1]!, "utf8"));
      expect(settings.disableAllHooks).toBe(true);
    }
  });

  it("adds the thread's connectors and allows their tools", async () => {
    const connectors = [
      { transport: "http" as const, name: "linear", url: "https://myrel.test/api/agent-mcp/thr_1/c/linear" },
      { transport: "stdio" as const, name: "db", command: "npx", args: ["-y", "pg-mcp"], env: { DATABASE_URL: "postgres://x" } },
    ];
    const claude = await ADAPTERS.claude.agent({ ...mcp(), connectors });
    const at = claude.args.indexOf("--allowedTools");
    expect(claude.args.slice(at, at + 4)).toEqual([
      "--allowedTools",
      "mcp__myrel,mcp__linear,mcp__db",
      "--disallowedTools",
      "Bash(gh pr create:*),Bash(gh issue create:*),Bash(gh issue comment:*),Bash(gh issue edit:*),Bash(gh issue close:*),Bash(gh issue reopen:*),Bash(gh issue delete:*),Bash(ssh:*),Bash(scp:*),Bash(sftp:*),Bash(rsync:*)",
    ]);
    const config = JSON.parse(await readFile(claude.args[1]!, "utf8"));
    expect(config.mcpServers.linear).toEqual({ type: "http", url: connectors[0]!.url, headers: { Authorization: `Bearer ${"t".repeat(32)}` } });
    expect(config.mcpServers.db).toEqual({ type: "stdio", command: "npx", args: ["-y", "pg-mcp"], env: { DATABASE_URL: "postgres://x" } });

    const codex = await ADAPTERS.codex.agent({ ...mcp(), connectors });
    expect(codex.args).toContain('mcp_servers.linear.url="https://myrel.test/api/agent-mcp/thr_1/c/linear"');
    expect(codex.args).toContain('mcp_servers.db.args=["-y","pg-mcp"]');
    expect(codex.args).toContain('mcp_servers.db.env={ DATABASE_URL = "postgres://x" }');
    // A connector may wait on a question to the person; Myrel's own server keeps Codex's timeout.
    expect(codex.args).toContain("mcp_servers.linear.tool_timeout_sec=900");
    expect(codex.args).toContain("mcp_servers.db.tool_timeout_sec=900");
    expect(codex.args.some((a) => a.startsWith("mcp_servers.myrel.tool_timeout_sec"))).toBe(false);
    expect(codex.args).toContain('mcp_servers.linear.default_tools_approval_mode="approve"');
    expect(codex.args).toContain('mcp_servers.db.default_tools_approval_mode="approve"');
  });

  it("pre-approves Codex's app tools unless the run may only read", async () => {
    // `codex exec` cannot ask, so a tool that needs approval would fail even after the person approved in the thread.
    const apps = 'apps._default.default_tools_approval_mode="approve"';
    expect((await ADAPTERS.codex.agent({ ...mcp(), access: "edit" })).args).toContain(apps);
    expect((await ADAPTERS.codex.agent({ ...mcp(), access: "full" })).args).toContain(apps);
    expect((await ADAPTERS.codex.agent({ ...mcp(), access: "read" })).args).not.toContain(apps);
  });
});

describe.skipIf(process.platform === "win32")("TaskRunner", () => {
  // These stand-ins take the prompt on a stdin that ends at once (streaming input: claude-stream.test.ts).
  beforeEach(() => void (process.env.MYREL_CLAUDE_ONESHOT = "1"));
  afterEach(() => void delete process.env.MYREL_CLAUDE_ONESHOT);

  /** A stand-in `claude` on PATH that echoes its prompt and cwd as stream-json. */
  async function fakeClaude(script: string) {
    const bin = join(home, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "claude"), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH}`;
  }

  async function run(config: RunnerConfig, folder: string, threadId = "thr_01JTEST0000000000000000000") {
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    await runner.start({
      type: "task.start",
      taskId: "task_01JTEST0000000000000000000",
      threadId,
      folder,
      cli: "claude",
      prompt: "fix the bug",
    });
    return frames;
  }

  it("stops a task when the server asks", async () => {
    await fakeClaude("read prompt\nsleep 30");
    const folder = join(home, "proj");
    await mkdir(folder);
    const config: RunnerConfig = { folders: [{ path: folder, name: "proj" }], access: "edit" };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    const taskId = "task_01JTEST0000000000000000001";
    const done = runner.start({ type: "task.start", taskId, threadId: "thr_01JTEST0000000000000000000", folder, cli: "claude", prompt: "x" });
    for (let i = 0; i < 100 && !runner.runningIds().includes(taskId); i++) await new Promise((r) => setTimeout(r, 10));
    runner.cancel(taskId);
    await done;
    expect(frames.at(-1)).toEqual({ type: "task.done", taskId, ok: false, cancelled: true, result: "Stopped from Myrel." });
    expect(runner.runningIds()).toEqual([]);
  });

  it("lets a CLI that keeps writing run on and stops one that went quiet, saying why", async () => {
    await fakeClaude("read prompt\nfor i in 1 2 3 4 5 6; do echo '{}'; sleep 0.1; done\nsleep 30");
    const folder = join(home, "proj");
    await mkdir(folder);
    const config: RunnerConfig = { folders: [{ path: folder, name: "proj" }], access: "edit" };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore(), idleMs: 300 });
    runner.setSender((f) => frames.push(f));
    const taskId = "task_01JTEST0000000000000000005";
    const started = Date.now();
    await runner.start({ type: "task.start", taskId, threadId: "thr_01JTEST0000000000000000000", folder, cli: "claude", prompt: "x" });
    // Writing for 600 ms outlasts the 300 ms limit; it is stopped only 300 ms after the last line.
    expect(Date.now() - started).toBeGreaterThanOrEqual(800);
    expect(Date.now() - started).toBeLessThan(10_000);
    const done = frames.at(-1);
    expect(done).toMatchObject({ type: "task.done", taskId, ok: false });
    expect(done?.type === "task.done" && done.result).toContain("wrote nothing for 0 minutes, so Myrel stopped it as stuck");
    expect(runner.runningIds()).toEqual([]);
  });

  it("stops tasks as the runner shuts down without failing them, its session already saved", async () => {
    await fakeClaude(`read prompt
echo '{"type":"system","subtype":"init","session_id":"sess-7"}'
sleep 30`);
    const folder = join(home, "proj");
    await mkdir(folder);
    const config: RunnerConfig = { folders: [{ path: folder, name: "proj" }], access: "edit" };
    const frames: RunnerToServer[] = [];
    const changes: string[][] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore(), onChange: (r) => changes.push(r) });
    runner.setSender((f) => frames.push(f));
    const taskId = "task_01JTEST0000000000000000003";
    const threadId = "thr_01JTEST0000000000000000000";
    const done = runner.start({ type: "task.start", taskId, threadId, folder, cli: "claude", prompt: "x" });
    // The session is saved once the CLI names it, before the run ends.
    for (let i = 0; i < 200 && !(await new SessionStore().get(threadId, "claude")); i++) await new Promise((r) => setTimeout(r, 10));
    expect(await new SessionStore().get(threadId, "claude")).toEqual({ id: "sess-7", task: taskId, cwd: await realpath(folder) });
    expect(runner.stopAll()).toEqual([taskId]);
    await done;
    expect(frames.some((f) => f.type === "task.done")).toBe(false);
    expect(changes).toEqual([[taskId], []]);
  });

  it("hands the tasks it stopped to the next runner once", () => {
    const now = Date.now();
    saveInterrupted(["task_01JTEST0000000000000000004"], now - 2 * 60 * 60 * 1000);
    saveInterrupted(["task_01JTEST0000000000000000005"], now);
    // Too old to report: the server gave it up long ago.
    expect(takeInterrupted(now)).toEqual(["task_01JTEST0000000000000000005"]);
    expect(takeInterrupted(now)).toEqual([]);
    writeRunning(["task_01JTEST0000000000000000006"]);
    expect(readRunning()).toEqual(["task_01JTEST0000000000000000006"]);
  });

  it("runs the CLI in the shared folder with the prompt on stdin and reports the result", async () => {
    await fakeClaude(
      `read prompt
echo '{"type":"system","subtype":"init","session_id":"sess-42"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working on it"}]}}'
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s in %s"}\\n' "$prompt" "$(pwd)"`,
    );
    const folder = join(home, "proj");
    await mkdir(folder);
    const config: RunnerConfig = { folders: [{ path: folder, name: "proj" }], access: "edit" };

    const frames = await run(config, folder);
    expect(frames.at(-1)).toMatchObject({ type: "task.done", ok: true });
    expect((frames.at(-1) as { result: string }).result).toMatch(/^fix the bug in .*proj$/);
    // The thread's next task resumes the same CLI session.
    expect(await new SessionStore().get("thr_01JTEST0000000000000000000", "claude")).toEqual({
      id: "sess-42",
      task: "task_01JTEST0000000000000000000",
      cwd: await realpath(folder),
    });
  });

  it("tells the server when the CLI compacted its context, in a frame older servers skip", async () => {
    await fakeClaude(
      `read prompt
echo '{"type":"system","subtype":"init","session_id":"sess-7"}'
echo '{"type":"system","subtype":"compact_boundary","session_id":"sess-7","compact_metadata":{"trigger":"auto","pre_tokens":158000}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done"}'`,
    );
    const folder = join(home, "proj");
    await mkdir(folder);
    const frames = await run({ folders: [{ path: folder, name: "proj" }], access: "edit" }, folder);
    expect(frames.filter((f) => f.type === "task.progress" && f.compacted)).toEqual([
      { type: "task.progress", taskId: "task_01JTEST0000000000000000000", text: "", compacted: { trigger: "auto", tokens: 158_000 } },
    ]);
    expect(frames.at(-1)).toMatchObject({ type: "task.done", ok: true });
  });

  /** Starts an agent turn that may continue the session of turn `after`. */
  async function agentTurn(folder: string, after: string) {
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => ({ folders: [{ path: folder, name: "proj" }], access: "edit" }), sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    await runner.start({
      type: "task.start",
      taskId: "task_01JTEST0000000000000000002",
      threadId: "thr_01JTEST0000000000000000000",
      folder,
      cli: "claude",
      prompt: "whole thread",
      agent: { mcpPath: "/api/agent-mcp/thr_01JTEST0000000000000000000", token: "t".repeat(32), resume: { after, prompt: "only what is new" } },
    });
    return frames.at(-1) as { ok: boolean; result: string };
  }

  it("continues the last turn's session with only what is new", async () => {
    await fakeClaude(`read prompt
r=""; prev=""; for a in "$@"; do [ "$prev" = "--resume" ] && r="$a"; prev="$a"; done
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s / %s"}\n' "$r" "$prompt"`);
    const folder = join(home, "proj");
    await mkdir(folder);
    const sessions = new SessionStore();
    await sessions.set("thr_01JTEST0000000000000000000", "claude", { id: "sess-1", task: "task_01JTEST0000000000000000001" });
    expect((await agentTurn(folder, "task_01JTEST0000000000000000001")).result).toBe("sess-1 / only what is new");
    // A session that did not see the last turn (it ran in the cloud, say) gets the whole thread.
    await sessions.set("thr_01JTEST0000000000000000000", "claude", { id: "sess-1", task: "task_01JTEST0000000000000000009" });
    expect((await agentTurn(folder, "task_01JTEST0000000000000000001")).result).toBe("sess-1 / whole thread");
  });

  it("continues a copy of the person's own session, once", async () => {
    await fakeClaude(`read prompt
r=""; prev=""; for a in "$@"; do [ "$prev" = "--resume" ] && r="$a"; prev="$a"; done
printf '{"type":"system","subtype":"init","session_id":"%s"}\n' "$r"
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s / %s"}\n' "$r" "$prompt"`);
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
    try {
      const folder = join(home, "proj");
      await mkdir(folder);
      const own = "00000000-0000-4000-8000-000000000001";
      const dir = sessionsDir(await realpath(folder))!;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${own}.jsonl`), `{"type":"user","sessionId":"${own}"}\n`);
      const turn = async (id: string, more: object = {}) => {
        const frames: RunnerToServer[] = [];
        const runner = new TaskRunner({ config: () => ({ folders: [{ path: folder, name: "proj" }], access: "edit" }), sessions: new SessionStore() });
        runner.setSender((f) => frames.push(f));
        await runner.start({ type: "task.start", taskId: "task_01JTEST0000000000000000002", threadId: "thr_01JTEST0000000000000000000", folder, cli: "claude", prompt: "go on", session: { id }, ...more });
        return frames.at(-1) as { ok: boolean; result: string };
      };
      const first = await turn(own);
      expect(first).toMatchObject({ ok: true, result: expect.stringMatching(/^[0-9a-f-]{36} \/ go on$/) });
      expect(first.result).not.toContain(own);
      // The next turn goes on in the thread's own session, not in another copy.
      expect((await turn(own)).result).toBe(first.result);
      expect((await readdir(dir)).length).toBe(2);
      // Gone before its first turn: said, rather than started without the conversation.
      await rm(join(home, "sessions.json"));
      expect(await turn("00000000-0000-4000-8000-000000000009")).toMatchObject({ ok: false, result: expect.stringContaining("no longer on this computer") });
      // A later turn goes on from the thread.
      const agent = { mcpPath: "/api/agent-mcp/thr_01JTEST0000000000000000000", token: "t".repeat(32), resume: { after: "task_01JTEST0000000000000000001", prompt: "new" } };
      expect(await turn("00000000-0000-4000-8000-000000000009", { agent })).toMatchObject({ ok: true, result: " / go on" });
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
    }
  });

  it("starts a new session with the whole thread when the old one cannot be resumed", async () => {
    await fakeClaude(`read prompt
case "$*" in *--resume*) echo "No conversation found with session ID: sess-1" >&2; exit 1 ;; esac
printf '{"type":"result","subtype":"success","is_error":false,"result":"new / %s"}\n' "$prompt"`);
    const folder = join(home, "proj");
    await mkdir(folder);
    await new SessionStore().set("thr_01JTEST0000000000000000000", "claude", { id: "sess-1", task: "task_01JTEST0000000000000000001" });
    expect(await agentTurn(folder, "task_01JTEST0000000000000000001")).toMatchObject({ ok: true, result: "new / whole thread" });
  });

  /** An agent turn against a local stand-in for Myrel whose MCP endpoint answers `status`; the frames it sent. */
  async function unreachableTurn(status: number) {
    const server = createServer((_req, res) => res.writeHead(status).end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const folder = join(home, "proj");
    await mkdir(folder, { recursive: true });
    const config: RunnerConfig = { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, folders: [{ path: folder, name: "proj" }], access: "edit" };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore(), mcpRetryMs: 10 });
    runner.setSender((f) => frames.push(f));
    try {
      await runner.start({
        type: "task.start",
        taskId: "task_01JTEST0000000000000000002",
        threadId: "thr_01JTEST0000000000000000000",
        folder,
        cli: "claude",
        prompt: "answer the person",
        agent: { mcpPath: "/api/agent-mcp/thr_01JTEST0000000000000000000", token: "t".repeat(32) },
      });
    } finally {
      server.close();
    }
    return frames;
  }

  /** A Claude Code that starts without Myrel's tools (as it does when they answer too slowly) for its first `failing` runs. */
  const withoutMyrel = (failing: number) => `read prompt
n=$(cat "${join(home, "runs")}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${join(home, "runs")}"
if [ $n -le ${failing} ]; then
  echo '{"type":"system","subtype":"init","session_id":"sess-down","mcp_servers":[{"name":"myrel","status":"failed"}]}'
  sleep 30
fi
echo '{"type":"system","subtype":"init","session_id":"sess-up","mcp_servers":[{"name":"myrel","status":"connected"}]}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"answered"}'`;

  it("starts Claude Code again, before it does anything, when it started without Myrel's tools", async () => {
    await fakeClaude(withoutMyrel(1));
    const frames = await unreachableTurn(200);
    expect(frames.at(-1)).toMatchObject({ type: "task.done", ok: true, result: expect.stringMatching(/^answered/) });
    expect(await readFile(join(home, "runs"), "utf8")).toBe("2\n");
    // The run that was stopped left no session for the next turn to continue.
    expect((await new SessionStore().get("thr_01JTEST0000000000000000000", "claude"))?.id).toBe("sess-up");
  });

  it("fails the turn saying why when Claude Code cannot reach Myrel's tools twice", async () => {
    await fakeClaude(withoutMyrel(5));
    const frames = await unreachableTurn(401);
    const done = frames.at(-1) as { type: string; ok: boolean; result: string };
    expect(done).toMatchObject({ type: "task.done", ok: false });
    expect(done.result).toMatch(/^claude could not connect to Myrel's tools twice \(its MCP server: failed; Myrel answers HTTP 401\)/);
    expect(await readFile(join(home, "runs"), "utf8")).toBe("2\n");
    expect(frames.some((f) => f.type === "task.progress")).toBe(false);
  });

  it("connects the CLI to the thread's MCP endpoint when it runs as the thread's agent", async () => {
    // Prints the --mcp-config file it was given (which the runner deletes afterwards) as the result.
    await fakeClaude(
      `read prompt
cfg=""; prev=""; for a in "$@"; do [ "$prev" = "--mcp-config" ] && cfg="$a"; prev="$a"; done
printf '{"type":"result","subtype":"success","is_error":false,"result":%s}\n' "$(cat "$cfg" | sed 's/"/\\\\"/g; s/^/"/; s/$/"/')"
echo "args: $*" >&2`,
    );
    const folder = join(home, "proj3");
    await mkdir(folder);
    const config: RunnerConfig = { server: "https://myrel.test/", folders: [{ path: folder, name: "proj3" }], access: "edit" };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    await runner.start({
      type: "task.start",
      taskId: "task_01JTEST0000000000000000002",
      threadId: "thr_01JTEST0000000000000000009",
      folder,
      cli: "claude",
      prompt: "answer the person",
      agent: { mcpPath: "/api/agent-mcp/thr_01JTEST0000000000000000009", token: "t".repeat(32) },
    });
    const done = frames.at(-1) as { ok: boolean; result: string };
    expect(done.ok).toBe(true);
    expect(JSON.parse(done.result)).toEqual({
      mcpServers: {
        myrel: {
          type: "http",
          url: "https://myrel.test/api/agent-mcp/thr_01JTEST0000000000000000009",
          headers: { Authorization: `Bearer ${"t".repeat(32)}` },
          alwaysLoad: true,
        },
      },
    });
  });

  /** Starts a coordinator turn of `cli` in `folder` (shared) on a computer with full access. */
  async function coordinatorTurn(folder: string, cli: "claude" | "codex" = "claude") {
    const config: RunnerConfig = { server: "https://myrel.test/", folders: [{ path: folder, name: "proj" }], access: "full" };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    await runner.start({
      type: "task.start",
      taskId: "task_01JTEST000000000000000000C",
      threadId: "thr_01JTEST000000000000000000C",
      folder,
      cli,
      prompt: "route the new message",
      model: { model: "opus", effort: "low" },
      agent: { mcpPath: "/api/coordinator-mcp/prj_01JTEST000000000000000000C", token: "t".repeat(32) },
      coordinator: { system: "You only route." },
    });
    return frames.at(-1) as { ok: boolean; result: string };
  }

  it("runs a coordinator turn without the CLI's tools, in an empty folder of its own, keeping no session", async () => {
    const args = join(home, "args.txt");
    const where = join(home, "where.txt");
    await fakeClaude(`case "$1" in
--version) echo "9.0.0-coordinator (Claude Code)"; exit 0 ;;
--help) echo '  --tools <tools...>  Use "" to disable all tools'; echo '  --permission-mode <mode>  (choices: "dontAsk", "plan")'; exit 0 ;;
esac
read prompt
for a in "$@"; do printf '%s\n' "$a"; done > "${args}"
sys=""; cfg=""; prev=""; for a in "$@"; do [ "$prev" = "--system-prompt-file" ] && sys="$a"; [ "$prev" = "--mcp-config" ] && cfg="$a"; prev="$a"; done
{ pwd; ls -A; cat "$sys"; echo; cat "$cfg"; } > "${where}"
echo '{"type":"system","subtype":"init","session_id":"sess-c"}'
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\n' "$prompt"`);
    const folder = join(home, "proj");
    await mkdir(folder);
    const done = await coordinatorTurn(folder);
    expect(done).toMatchObject({ ok: true, result: "route the new message" });

    const argv = (await readFile(args, "utf8")).split("\n").slice(0, -1);
    const after = (flag: string) => argv[argv.indexOf(flag) + 1];
    // None of its own tools, whatever the computer's access level; anything not allowed is refused.
    expect(argv).toContain("--tools");
    expect(after("--tools")).toBe("");
    expect(after("--permission-mode")).toBe("dontAsk");
    expect(after("--allowedTools")).toBe("mcp__myrel");
    expect(argv).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]));
    expect(argv).not.toContain("--add-dir");
    expect(argv).not.toContain("bypassPermissions");
    expect(after("--model")).toBe("opus");
    expect(after("--effort")).toBe("low");

    // An empty folder of its own, not the project's; the system prompt and the coordinator's endpoint.
    // Its working folder lists nothing (`ls -A` printed no line), then come the system prompt and the config.
    const [cwd, system, config] = (await readFile(where, "utf8")).split("\n");
    expect(cwd).not.toBe(await realpath(folder));
    expect(cwd).toContain("myrel-coordinator-");
    expect(system).toBe("You only route.");
    expect(JSON.parse(config!)).toEqual({
      mcpServers: {
        myrel: {
          type: "http",
          url: "https://myrel.test/api/coordinator-mcp/prj_01JTEST000000000000000000C",
          headers: { Authorization: `Bearer ${"t".repeat(32)}` },
          alwaysLoad: true,
        },
      },
    });
    // Its folder (and the token in it) goes once the run ends, and no session waits to be continued.
    const gone = async () => !(await stat(join(cwd!, "..")).catch(() => null));
    for (let i = 0; i < 100 && !(await gone()); i++) await new Promise((r) => setTimeout(r, 10));
    expect(await gone()).toBe(true);
    expect(await new SessionStore().get("thr_01JTEST000000000000000000C", "claude")).toBeUndefined();
  });

  it("refuses a coordinator turn for a CLI that cannot run without its own tools", async () => {
    const folder = join(home, "proj");
    await mkdir(folder);
    expect(await coordinatorTurn(folder, "codex")).toMatchObject({ ok: false, result: expect.stringContaining("cannot work as the coordinator") });
    // A Claude Code too old to switch its tools off.
    await fakeClaude(`case "$1" in
--version) echo "1.0.0-old (Claude Code)"; exit 0 ;;
--help) echo '  --permission-mode <mode>  (choices: "plan")'; exit 0 ;;
esac
echo '{"type":"result","subtype":"success","is_error":false,"result":"ran anyway"}'`);
    expect(await coordinatorTurn(folder)).toMatchObject({ ok: false, result: expect.stringContaining("too old to work as the coordinator") });
  });

  it("gives the agent the project's other shared folders and reports where it works", async () => {
    await fakeClaude(`read prompt
printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\n' "$*"`);
    const folder = join(home, "main");
    const docs = join(home, "docs");
    const secret = join(home, "secret");
    await Promise.all([folder, docs, secret].map((d) => mkdir(d)));
    const config: RunnerConfig = {
      server: "https://myrel.test",
      folders: [
        { path: folder, name: "main" },
        { path: docs, name: "docs" },
      ],
      access: "full",
      worktrees: false,
    };
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => config, sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    const taskId = "task_01JTEST0000000000000000003";
    await runner.start({
      type: "task.start",
      taskId,
      threadId: "thr_01JTEST0000000000000000008",
      folder,
      folders: [docs, secret],
      cli: "claude",
      prompt: "x",
      agent: { mcpPath: "/api/agent-mcp/thr_01JTEST0000000000000000008", token: "t".repeat(32) },
    });
    const real = async (p: string) => (await import("node:fs/promises")).realpath(p);
    expect(frames[0]).toEqual({ type: "task.folders", taskId, folders: [await real(folder), await real(docs)] });
    const args = (frames.at(-1) as { result: string }).result;
    expect(args).toContain(`--add-dir ${await real(docs)}`);
    expect(args).not.toContain(secret);
    // Full access still asks about folders outside the project, through Myrel.
    expect(args).toContain("--permission-mode acceptEdits");
    expect(args).toContain("--permission-prompt-tool mcp__myrel__approve_access");
    expect(args).toMatch(/--allowedTools mcp__myrel,Bash,WebFetch,WebSearch/);
  });

  it("refuses folders that are not shared and reports a failing CLI", async () => {
    await fakeClaude(`echo "boom" >&2; exit 3`);
    const folder = join(home, "proj2");
    await mkdir(folder);
    const unshared = await run({ folders: [], access: "edit" }, folder);
    expect(unshared).toEqual([expect.objectContaining({ type: "task.done", ok: false })]);
    expect((unshared[0] as { result: string }).result).toContain("not shared");

    const failed = await run({ folders: [{ path: folder, name: "proj2" }], access: "edit" }, folder);
    expect(failed.at(-1)).toMatchObject({ type: "task.done", ok: false });
    expect((failed.at(-1) as { result: string }).result).toContain("boom");
  });
});

describe.skipIf(process.platform === "win32")("an opencode run that cancelled a form", () => {
  async function run(events: object[], code: number) {
    const bin = join(home, "bin");
    await mkdir(bin, { recursive: true });
    const out = join(home, "events.jsonl");
    await writeFile(out, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    await writeFile(join(bin, "opencode"), `#!/bin/sh\n[ "$1" = --version ] && { echo "opencode v2.4.0"; exit 0; }\ncat > /dev/null\ncat "${out}"\nexit ${code}\n`);
    await chmod(join(bin, "opencode"), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    const folder = join(home, "proj-opencode");
    await mkdir(folder, { recursive: true });
    const frames: RunnerToServer[] = [];
    const runner = new TaskRunner({ config: () => ({ folders: [{ path: folder, name: "p" }], access: "edit" }), sessions: new SessionStore() });
    runner.setSender((f) => frames.push(f));
    await runner.start({ type: "task.start", taskId: "task_01JTEST0000000000000000007", threadId: "thr_01JTEST0000000000000000000", folder, cli: "opencode", prompt: "x" });
    return frames.at(-1);
  }
  const answer = [
    { type: "step_start", sessionID: "s", part: { messageID: "m" } },
    { type: "text", sessionID: "s", part: { messageID: "m", text: "Bitti." } },
    { type: "step_finish", sessionID: "s", part: { messageID: "m", reason: "stop", tokens: { input: 1, output: 1 } } },
  ];
  const cancelled = { type: "error", sessionID: "s", error: { type: "unknown", message: "Cancelled a request for input this run cannot answer: Web Search" } };

  it("is done with its answer, though opencode exits with 1", async () => {
    expect(await run([...answer, cancelled], 1)).toMatchObject({ type: "task.done", ok: true, result: "Bitti." });
  });

  it("still fails on another error, or another exit code", async () => {
    expect(await run([...answer, { type: "error", sessionID: "s", error: { type: "unknown", message: "Overloaded" } }], 1)).toMatchObject({ ok: false, result: "Overloaded" });
    expect(await run([...answer, cancelled], 137)).toMatchObject({ ok: false });
  });
});

describe("package", () => {
  it("reports the version it is published as", async () => {
    const versions = await Promise.all(
      ["../package.json", "../../myrel-runner-alias/package.json"].map(async (p) => {
        const pkg = JSON.parse(await readFile(new URL(p, import.meta.url), "utf8")) as { version: string };
        return pkg.version;
      }),
    );
    expect(versions).toEqual([RUNNER_VERSION, RUNNER_VERSION]);
  });
});

describe("update", () => {
  it("compares versions", () => {
    expect(isNewer("0.3.0", "0.2.9")).toBe(true);
    expect(isNewer("0.2.10", "0.2.9")).toBe(true);
    expect(isNewer("1.0.0", "0.9.9")).toBe(true);
    expect(isNewer("0.2.2", "0.2.2")).toBe(false);
    expect(isNewer("0.2.1", "0.2.2")).toBe(false);
    expect(isNewer("0.3.0-beta.1", "0.2.2")).toBe(true);
  });
});

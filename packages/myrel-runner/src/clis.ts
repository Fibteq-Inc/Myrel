import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access as fileAccess, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { type CliId, type CliLimits, type CliModel, type LineAgent, type LineCompaction, type PermissionRule, type RunnerCli, type TaskModel, unwrapShell } from "@myrel/protocol";
import { type AcpConfigOption, type AcpMcpServer, type AcpSubagent, type AcpToolCall, type AcpTurn, type AcpTurnOptions, type AcpUsage, acpSessionOptions } from "./acp";
import type { AppServerTurn, AppServerTurnOptions } from "./app-server";
import { BRIDGE_VAR, type BridgeRun, ensureBridge } from "./bridge";
import type { ClaudeStreamTurn } from "./claude-stream";
import { projectInstructions } from "./claude-md";
import { type Access, childEnv } from "./config";
import { claudeLimits, readCodexLimits } from "./limits";
import { reviewPlugin } from "./opencode-review";
import { claudePermissions, opencodeV1Permission, opencodeV2Rules } from "./permissions";
import { refreshPath } from "./path";
import { type AgentNote, agentUsage, endAgent, type SubAgent, startAgent, step } from "./subagents";

/** What a run used: cachedInputTokens and modelMs only where the CLI reports them. */
export type RunUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number; modelMs?: number };

/** Claude Code's running totals for a session: time in model calls, and output tokens of every model. */
export type ClaudeSessionTotals = { apiMs: number; output: number };

/** What a CLI's output told us so far. */
export type ParseState = {
  /** The latest human-readable step, e.g. "Edit src/app.ts". */
  progress?: string;
  /** The subagent `progress` comes from; absent for the agent's own steps (see subagents.ts). */
  progressAgent?: LineAgent;
  /** Subagents started this run, by the id their lines carry. */
  agents?: Map<string, SubAgent>;
  /** Subagents that started or ended since the last report. */
  agentNotes?: AgentNote[];
  /** Times the CLI compacted its context since the last report, each a line of its own. */
  compactions?: LineCompaction[];
  /** Session id to resume this conversation later, when the CLI supports it. */
  sessionId?: string;
  /** Final answer, once the CLI printed it. */
  result?: string;
  /** True when the CLI reported a failure in its own output. */
  failed?: boolean;
  /** The CLI finished its work, so exit code 1 is not a failure (see OPENCODE_CANCELLED). */
  completed?: boolean;
  /** The last error the CLI reported, which may have been one it recovered from. */
  error?: string;
  /** Tokens the CLI reported using so far, summed. */
  usage?: RunUsage;
  /** What Claude Code's running totals for the session were before this run (see claudeModelMs). */
  claudeSession?: ClaudeSessionTotals & { fresh?: boolean };
  /** The session's totals by the run's end, for the next run to start from. */
  claudeTotals?: ClaudeSessionTotals;
  /** The output tokens of the run's results so far. */
  claudeOutput?: number;
  /** The model the CLI says it uses. */
  model?: string;
  /** Model calls already counted, for CLIs that repeat a call's usage on each of its parts. */
  counted?: Set<string>;
  /** The subscription limits the CLI reported in its output (Claude Code's rate_limit_event). */
  limits?: CliLimits;
  /** Steps that ended, each a line of its own, sent before the latest step (an ACP agent's finished messages). */
  lines?: string[];
  /** An answer still arriving in pieces, and the step it belongs to (Antigravity CLI, Muse Code). */
  draft?: string;
  draftStep?: unknown;
  /** The last model call ended the turn rather than asking for a tool (OpenCode). */
  draftDone?: boolean;
  /** The ACP conversation of this run, for CLIs that speak ACP (see CliAdapter.acp). */
  acp?: AcpTurn;
  /** The app server turn of this run, when Codex runs as `codex app-server` (see CliAdapter.appServer). */
  appServer?: AppServerTurn;
  /** Claude Code's streaming input of this run (see CliAdapter.streamInput). */
  claudeStream?: ClaudeStreamTurn;
  /**
   * How Claude Code found Myrel's MCP server when it started without it ("failed", "needs-auth"):
   * without Myrel's tools its first step fails (approve_access not found), so the run is stopped.
   */
  mcpDown?: string;
  /**
   * The CLI gave its final answer and its turn is over, whether or not its process exited yet. Claude
   * Code stays open after its result while commands it started in the background (a dev server) run,
   * to tell the model when they end; the runner ends it then (see TaskRunner, EXIT_GRACE_MS).
   */
  turnOver?: boolean;
};

/**
 * One coding CLI. Every adapter takes the prompt on stdin, so prompts never pass
 * through a shell or get mistaken for flags. Logins stay with the CLI itself.
 */
export type CliAdapter = {
  id: CliId;
  bin: string;
  /**
   * extra: flags from `agent`, placed before the CLI's own trailing arguments. dirs: other folders
   * the CLI may work in besides its current one. asks: Claude Code sends permission prompts to
   * Myrel's approve_access tool, which asks the person (see AgentMcp.asks). stream: the prompt goes
   * in as Claude Code's streaming input (see streamInput).
   */
  args(opts: { access: Access; resume?: string; extra?: string[]; dirs?: string[]; asks?: boolean; promptFile?: string; stream?: boolean }): string[];
  /**
   * Connects the CLI to the thread's MCP endpoint for a run as the thread's agent, so it talks
   * to people through Myrel's tools without asking for permission. `dir` is a private folder
   * for config files, deleted after the run.
   */
  agent(mcp: AgentMcp): Promise<{ args: string[]; env?: Record<string, string>; mcpServers?: AcpMcpServer[] }>;
  /** For a CLI that does not read stdin: the prompt goes in a private file, passed to args() as promptFile. */
  promptFile?: boolean;
  /** Environment variables the CLI gets for this access in every run, over the person's own (DeepSeek Harness's sandbox mode). */
  env?(access: Access): Record<string, string>;
  /**
   * What the turn's log says about this access for this CLI, once at the start: what the access level
   * cannot hold it to (settings of the folder it still loads, commands it runs at read access).
   */
  accessNote?(access: Access, cwd: string): string | undefined;
  /** What goes on stdin for this prompt, when the CLI does not take it as plain text. */
  input?(prompt: string, access: Access): string;
  /** Feeds one line of stdout; updates `state` in place. */
  line(line: string, state: ParseState): void;
  /** Called with all of stdout when the CLI exits, for CLIs that print one JSON document. */
  end?(stdout: string, state: ParseState): void;
  /** After a run, the subscription limits the CLI saved somewhere else than its output. */
  limits?(state: ParseState): Promise<CliLimits | undefined>;
  /**
   * For CLIs that speak the Agent Client Protocol on stdin and stdout instead of taking one prompt:
   * the session mode for this access, whether to allow what the agent asks permission for, and the
   * session config for the task's model (already checked with safeModelArg). The prompt (after
   * `input`) and agent()'s mcpServers go in the session (see acp.ts).
   */
  acp?(access: Access, model?: TaskModel): Pick<AcpTurnOptions, "mode" | "allow" | "serverTools" | "config" | "describe" | "subagent" | "delegation" | "usage" | "modelName">;
  /**
   * For an ACP agent whose session takes no other folders: when it asks to read files in the run's
   * other folders and the skills folder, or to change files in the other folders, that is allowed (see
   * AcpTurnOptions.folders).
   */
  acpFolders?: boolean;
  /**
   * For Codex: run `<bin> app-server` with agent()'s flags and these, instead of args(), when the
   * installed version has one (see hasAppServer). `asks`: steps the sandbox does not allow can be put
   * to the person, so the app server may ask instead of failing them.
   */
  appServer?(opts: { access: Access; dirs: string[]; asks: boolean }): Pick<AppServerTurnOptions, "sandbox" | "approvalPolicy" | "approvalsReviewer" | "config">;
  /**
   * For Claude Code: the prompt goes in as streaming input on a stdin that stays open (see
   * claude-stream.ts), so new messages can go in mid-turn, when the installed version takes it
   * (see hasStreamInput).
   */
  streamInput?: boolean;
  /** Whether `<bin> --version` printed this CLI's version, for a binary name another tool also uses. */
  isMine?(version: string): boolean;
  /**
   * The arguments of the CLI's own update command (`<bin> <update…>`), which updates it the way it was
   * installed; run from Devices (cli-update.ts). Absent: it has none, so Myrel offers no update.
   */
  update?: string[];
  /** Output of its update command that means it installed nothing and only said how to (it needs a terminal). */
  updateRefused?: RegExp;
  /** The models the CLI lists, with the efforts each takes; undefined when it could not be asked. */
  models?(): Promise<CliModel[] | undefined>;
  /** The flags that run this model and effort, both already checked with safeModelArg. */
  modelArgs?(model: TaskModel): string[];
  /**
   * For a CLI that can work as the project's coordinator (task.start's `coordinator`): its whole command
   * line for one turn, before the model flags, with none of its built-in tools, only Myrel's
   * coordinator server, `system` instead of its own system prompt and no session kept. `dir` is a
   * private folder for config files, deleted after the run. Null when the installed version cannot run
   * without its tools; a CLI without it never works as the coordinator.
   */
  coordinator?(opts: CoordinatorRun): Promise<{ args: string[]; env?: Record<string, string> } | null>;
};

/** What a coordinator turn's CLI connects to (see CliAdapter.coordinator). */
export type CoordinatorRun = { url: string; token: string; dir: string; system: string };

/**
 * Whether a model id or effort from the server may go on the command line. Windows runs the CLI
 * through a shell, so only plain names pass: the server sends only what the CLI listed anyway.
 */
export function safeModelArg(value: string | undefined): value is string {
  // "#" names a model's variant (MiniMax Code: "minimax/MiniMax-M3#thinking").
  return !!value && value.length <= 200 && /^[A-Za-z0-9][\w.:/@+#-]*$/.test(value);
}

/** A task's model and effort without anything unsafe; undefined when nothing is left. */
export function safeModel(model: TaskModel | undefined): TaskModel | undefined {
  const safe: TaskModel = {
    ...(safeModelArg(model?.model) && { model: model.model }),
    ...(safeModelArg(model?.effort) && { effort: model.effort }),
  };
  return safe.model || safe.effort ? safe : undefined;
}

/** The flags for a task's model and effort, leaving out anything unsafe. */
export function modelFlags(adapter: CliAdapter, model: TaskModel | undefined): string[] {
  const safe = safeModel(model);
  return safe && adapter.modelArgs ? adapter.modelArgs(safe) : [];
}

/** stdout of a short command, or null when it fails or takes too long. */
function output(bin: string, args: string[], timeout = 20_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024, shell: process.platform === "win32", env: childEnv() }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
}

/**
 * Claude Code has no list of models: its --help names the aliases that always mean the newest
 * model of a kind, and the effort levels it takes.
 */
export function parseClaudeHelp(help: string): CliModel[] | undefined {
  const text = help.replace(/\s+/g, " ");
  const aliases = helpParens(text, "--model <model>", "(e.g. ")?.match(/'[a-z0-9-]+'/g)?.map((a) => a.slice(1, -1));
  if (!aliases?.length) return undefined;
  const efforts = helpParens(text, "--effort <level>", "(")?.split(",").map((e) => e.trim()).filter(safeModelArg) ?? [];
  // Haiku takes no effort.
  return [...aliases, ...(aliases.includes("haiku") ? [] : ["haiku"])].map((id) => ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    efforts: id === "haiku" ? [] : efforts,
  }));
}

/** What is inside the parentheses opened by `open` in the description of `flag`, found without regexes over the help. */
function helpParens(text: string, flag: string, open: string): string | undefined {
  const at = text.indexOf(flag);
  if (at < 0) return undefined;
  const description = text.slice(at + flag.length, at + flag.length + 400);
  const start = description.indexOf(open);
  const end = start < 0 ? -1 : description.indexOf(")", start + open.length);
  return end < 0 ? undefined : description.slice(start + open.length, end);
}

/** `codex debug models`: the catalog the person's Codex uses, with each model's reasoning levels. */
export function parseCodexModels(json: string): CliModel[] | undefined {
  try {
    const { models } = JSON.parse(json) as { models?: unknown };
    if (!Array.isArray(models)) return undefined;
    const list = models.flatMap((m: Record<string, unknown>) => {
      if (typeof m.slug !== "string" || !safeModelArg(m.slug) || m.visibility === "hide") return [];
      const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
      const efforts = levels.map((l: { effort?: unknown }) => l?.effort).filter((e): e is string => typeof e === "string" && safeModelArg(e));
      return [{ id: m.slug, name: typeof m.display_name === "string" ? m.display_name : m.slug, efforts }];
    });
    return list.length ? list.slice(0, 100) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One model per line, its id first and maybe a name after a tab or " - " (Antigravity CLI, OpenCode,
 * Cursor CLI). These take no separate effort: where a model thinks more, it is its own model id.
 */
export function parseModelLines(text: string): CliModel[] | undefined {
  const list = text.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim();
    const tab = trimmed.indexOf("\t");
    const cut = tab >= 0 ? tab : trimmed.indexOf(" - ");
    const id = cut >= 0 ? trimmed.slice(0, cut).trim() : trimmed;
    const name = cut >= 0 ? trimmed.slice(cut + (tab >= 0 ? 1 : 3)).trim() : "";
    if (!safeModelArg(id) || /^(available|fetching|loading)$/i.test(id) || id.endsWith(":")) return [];
    return [{ id, name: name || id, efforts: [] }];
  });
  return list.length ? list.slice(0, 100) : undefined;
}

/** Name of Myrel's MCP server in the CLI's config; its tools show up as mcp__myrel__<tool> in Claude Code. */
export const MYREL_MCP_SERVER = "myrel";

/**
 * The thread's MCP endpoint for one agent run, and its connectors: remote ones on the same server
 * with the same token, commands started on this computer with their own environment.
 */
export type AgentMcp = {
  url: string;
  token: string;
  dir: string;
  connectors?: AgentServer[];
  /** The run's skills: a Claude Code plugin folder, and the folder of skill folders inside it. */
  skills?: { plugin: string; dir: string };
  /**
   * Claude Code asks Myrel (the approve_access tool) instead of failing when a step needs
   * permission, so a step outside the project's folders waits for the person's answer.
   */
  asks?: boolean;
  access?: Access;
  /** The project's other folders, for CLIs that take them in their config rather than as flags. */
  dirs?: string[];
  /** The model that judges opencode 2's commands at auto access (see opencode-review.ts); absent: the run's own. */
  reviewModel?: string;
  /** The project's permission rules, in order (see permissions.ts); Myrel's own denies stay in front of them. */
  rules?: PermissionRule[];
  /** The folder the CLI works in, for instructions Myrel reads from it itself (Claude Code below full access). */
  cwd?: string;
};

/** Claude Code's permission prompt tool on Myrel's MCP server. */
export const APPROVE_TOOL = "mcp__myrel__approve_access";
/** An MCP server's statuses in Claude Code's init event that mean it started without that server ("pending" may still connect). */
const MCP_DOWN = new Set(["failed", "needs-auth"]);

/** How long Claude Code waits on one Myrel tool call: the person may take a few minutes to answer. */
const ASK_TIMEOUT_MS = 15 * 60 * 1000;
/** How long a connector's tool call may take under Codex: long enough for a question to the person (a card waits up to ten minutes). */
const CONNECTOR_TOOL_TIMEOUT_SEC = ASK_TIMEOUT_MS / 1000;
/** How long Claude Code waits for an MCP server to start before going on without it. */
const MCP_START_TIMEOUT_MS = 10_000;

export type AgentServer =
  | { transport: "http"; name: string; url: string }
  | { transport: "stdio"; name: string; command: string; args: string[]; env: Record<string, string> };

/** Env var that carries the MCP token for CLIs that read it from the environment. */
const TOKEN_VAR = "MYREL_MCP_TOKEN";

/** Windows runs the CLI through a shell, which would split a path with spaces. */
function quotePath(path: string): string {
  return process.platform === "win32" ? `"${path}"` : path;
}

/** Writes a config file only this user can read: it holds the run's token. */
async function privateFile(dir: string, name: string, content: unknown): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(content), { mode: 0o600 });
  // Windows runs the CLI through a shell, which would split a path with spaces.
  return process.platform === "win32" ? `"${path}"` : path;
}

/** Commands that open a connection to another computer over SSH. */
/** gh commands that change an issue: Myrel's tools do that, with their card. Reading stays allowed. */
const GH_ISSUE_WRITES = ["create", "comment", "edit", "close", "reopen", "delete"].map((c) => `Bash(gh issue ${c}:*)`);

const SSH_COMMANDS = ["ssh", "scp", "sftp", "rsync"].map((c) => `Bash(${c}:*)`);
/** The person's SSH keys and the ones Myrel keeps for its SSH servers. */
const SSH_KEY_READS = ["~/.ssh/**", "~/.myrel-runner/ssh/**"].flatMap((p) => [`Read(${p})`, `Edit(${p})`]);

const claude: CliAdapter = {
  id: "claude",
  bin: "claude",
  // Native installs update themselves; npm and other package-manager installs go through the package manager.
  update: ["update"],
  args: ({ access, resume, extra = [], dirs = [], asks, stream }) => [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    ...(stream ? ["--input-format", "stream-json", "--replay-user-messages"] : []),
    "--permission-mode",
    // Bypassing permissions would skip the question about folders outside the project, so full
    // access with Myrel asking pre-allows the rest instead (see agent()).
    // Auto mode runs the steps its classifier judges safe; what it would ask about goes to Myrel.
    { read: "plan", edit: "acceptEdits", auto: "auto", full: asks ? "acceptEdits" : "bypassPermissions" }[access],
    ...dirs.flatMap((d) => ["--add-dir", quotePath(d)]),
    ...(asks ? ["--permission-prompt-tool", APPROVE_TOOL] : []),
    ...(resume ? ["--resume", resume] : []),
    ...extra,
  ],
  async agent({ url, token, dir, connectors = [], skills, asks, access, rules = [], cwd }) {
    const headers = { Authorization: `Bearer ${token}` };
    // alwaysLoad: Myrel's own tools go in the first model call. Otherwise Claude Code hides them behind
    // ToolSearch, and every turn spends a whole model call finding reply and update_plan first.
    const servers: Record<string, unknown> = { [MYREL_MCP_SERVER]: { type: "http", url, headers, alwaysLoad: true } };
    for (const c of connectors) {
      servers[c.name] =
        c.transport === "http" ? { type: "http", url: c.url, headers } : { type: "stdio", command: c.command, args: c.args, env: c.env };
    }
    const config = await privateFile(dir, "mcp.json", { mcpServers: servers });
    const allowed = [MYREL_MCP_SERVER, ...connectors.map((c) => c.name)].map((name) => `mcp__${name}`);
    // Full access: commands and the web need no question; only files outside the folders do.
    if (asks && access === "full") allowed.push("Bash", "WebFetch", "WebSearch");
    // SSH reaches other computers, so even full access asks about it, and bypassing permissions (no
    // way to ask) refuses it. Ask rules win over --allowedTools. The keys themselves are never read.
    // The project's rules come after; Claude Code lets any deny win over an allow, so none loosens Myrel's.
    // Below full access no hook runs: a hook is a command no permission covers, and the folder's own
    // .claude/settings.json can bring one.
    const project = claudePermissions(rules, !!asks);
    const settings = await privateFile(dir, "settings.json", {
      permissions: {
        ...(project.allow.length && { allow: project.allow }),
        ...((asks || project.ask.length) && { ask: [...(asks ? SSH_COMMANDS : []), ...project.ask] }),
        deny: [...SSH_KEY_READS, ...project.deny],
      },
      ...(access !== "full" && { disableAllHooks: true }),
    });
    // Below full access only the person's own settings load: the folder's .claude/settings.json and
    // settings.local.json could allow commands, set variables or start programs without a question. Its
    // instructions (CLAUDE.md and the files it imports) come in Myrel's own file instead.
    const ownSettings: string[] = [];
    if (access !== "full") {
      ownSettings.push("--setting-sources", "user");
      const instructions = cwd ? await projectInstructions(cwd) : "";
      if (instructions) {
        const file = join(dir, "instructions.md");
        await writeFile(file, instructions, { mode: 0o600 });
        ownSettings.push("--append-system-prompt-file", process.platform === "win32" ? `"${file}"` : file);
      }
    }
    // The skills come as a plugin (myrel:<name>); their folder may be read without asking.
    const skillArgs = skills ? ["--plugin-dir", quotePath(skills.plugin), "--add-dir", quotePath(skills.dir)] : [];
    return {
      // Strict: only the servers above. With --mcp-config, `claude -p` waits for every MCP server the
      // person set up for themselves too before its first model call, up to 30s for one that hangs.
      // Pull requests and issues go through Myrel's tools (the GitHub App), never the person's gh.
      args: [
        "--mcp-config",
        config,
        "--strict-mcp-config",
        "--allowedTools",
        allowed.join(","),
        "--disallowedTools",
        ["Bash(gh pr create:*)", ...GH_ISSUE_WRITES, ...(asks ? [] : SSH_COMMANDS)].join(","),
        "--settings",
        settings,
        ...ownSettings,
        ...skillArgs,
      ],
      env: {
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        // A connector that hangs holds up the start for this long, not 30s. The person's own setting wins.
        ...(!process.env.MCP_TIMEOUT && { MCP_TIMEOUT: String(MCP_START_TIMEOUT_MS) }),
        ...(asks && { MCP_TOOL_TIMEOUT: String(ASK_TIMEOUT_MS) }),
      },
    };
  },
  streamInput: true,
  async coordinator({ url, token, dir, system }) {
    if (!(await hasToolsSwitch("claude"))) return null;
    const config = await privateFile(dir, "mcp.json", {
      mcpServers: { [MYREL_MCP_SERVER]: { type: "http", url, headers: { Authorization: `Bearer ${token}` }, alwaysLoad: true } },
    });
    // A file, not the command line: Windows runs the CLI through a shell, whose command line is short.
    const prompt = join(dir, "system.md");
    await writeFile(prompt, system, { mode: 0o600 });
    return {
      args: [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        // No built-in tool at all (no commands, files, web or subagents), whatever the computer's access level.
        "--tools",
        // Windows: through the shell, an empty argument needs its quotes or it is dropped.
        process.platform === "win32" ? '""' : "",
        // Anything not allowed below is refused, never asked about: nobody could answer.
        "--permission-mode",
        "dontAsk",
        "--mcp-config",
        config,
        "--strict-mcp-config",
        "--allowedTools",
        `mcp__${MYREL_MCP_SERVER}`,
        "--system-prompt-file",
        quotePath(prompt),
        "--disable-slash-commands",
        "--no-session-persistence",
      ],
      env: {
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        ...(!process.env.MCP_TIMEOUT && { MCP_TIMEOUT: String(MCP_START_TIMEOUT_MS) }),
      },
    };
  },
  line(line, state) {
    const event = parseJson(line);
    if (!event) return;
    state.claudeStream?.receive(event);
    if (typeof event.session_id === "string") state.sessionId = event.session_id;
    if (event.type === "system" && typeof event.model === "string") state.model = event.model;
    // Claude Code does not wait for a slow MCP server (5 s per request) and starts without it.
    if (event.type === "system" && event.subtype === "init" && Array.isArray(event.mcp_servers)) {
      const myrel = (event.mcp_servers as Array<{ name?: unknown; status?: unknown }>).find((s) => s?.name === MYREL_MCP_SERVER);
      if (typeof myrel?.status === "string" && MCP_DOWN.has(myrel.status)) state.mcpDown = myrel.status;
    }
    if (event.type === "rate_limit_event") state.limits = claudeLimits(event.rate_limit_info, state.limits);
    // The model at work again (a background command ended and Claude Code woke it): not over yet.
    if (event.type === "assistant") state.turnOver = false;
    // A subagent's messages name the Agent tool use that started it.
    const parent = typeof event.parent_tool_use_id === "string" && event.parent_tool_use_id ? event.parent_tool_use_id : undefined;
    // Claude Code summarized the session to make room (by itself, or on /compact); a subagent's context is its own.
    if (event.type === "system" && event.subtype === "compact_boundary" && !parent) (state.compactions ??= []).push(claudeCompaction(event.compact_metadata));
    if (event.type === "assistant") {
      const message = (event.message ?? {}) as { id?: unknown; model?: unknown; usage?: unknown; content?: unknown[] };
      // A subagent may run on a smaller model; the turn's model is the agent's own.
      if (typeof message.model === "string" && !parent) state.model = message.model;
      // Each part of one model call arrives as its own event carrying the call's usage.
      if (typeof message.id === "string" && message.usage && !state.counted?.has(message.id)) {
        (state.counted ??= new Set()).add(message.id);
        const usage = claudeUsage(message.usage);
        addUsage(state, usage);
        if (parent) agentUsage(state, parent, usage.inputTokens + usage.outputTokens, typeof message.model === "string" ? message.model : undefined);
      }
      const content = message.content ?? [];
      for (const part of content as Array<Record<string, unknown>>) {
        if (part.type === "tool_use") {
          const input = (part.input ?? {}) as Record<string, unknown>;
          if (AGENT_TOOLS.has(String(part.name)) && typeof part.id === "string") {
            const label = typeof input.subagent_type === "string" ? input.subagent_type : "Agent";
            const purpose = typeof input.description === "string" ? input.description : "";
            startAgent(state, part.id, label, purpose, { background: input.run_in_background === true });
          } else step(state, describeTool(String(part.name), part.input), parent);
        } else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          step(state, clip(part.text), parent);
        }
      }
    }
    // The Agent tool's result is the subagent's answer, unless it runs in the background.
    if (event.type === "user") {
      const content = ((event.message ?? {}) as { content?: unknown }).content;
      for (const part of Array.isArray(content) ? (content as Array<Record<string, unknown>>) : []) {
        const agent = part.type === "tool_result" && typeof part.tool_use_id === "string" ? state.agents?.get(part.tool_use_id) : undefined;
        if (agent && !agent.background) endAgent(state, part.tool_use_id as string, part.is_error !== true, resultText(part.content));
      }
    }
    // A background subagent ends with a notification naming its tool use.
    if (event.type === "system" && event.subtype === "task_notification" && typeof event.tool_use_id === "string") {
      const summary = typeof event.summary === "string" ? event.summary : "";
      endAgent(state, event.tool_use_id, event.status === "completed", summary);
    }
    if (event.type === "result") {
      // The run's own totals, when they say more than what was summed along the way.
      if (event.usage) {
        const total = claudeUsage(event.usage);
        // A message put in mid-turn gets a result of its own, so the run's output is all of them.
        state.claudeOutput = (state.claudeOutput ?? 0) + total.outputTokens;
        const sum = state.usage ?? { inputTokens: 0, outputTokens: 0 };
        state.usage = {
          ...sum,
          inputTokens: Math.max(sum.inputTokens, total.inputTokens),
          outputTokens: Math.max(sum.outputTokens, state.claudeOutput),
          cachedInputTokens: Math.max(sum.cachedInputTokens ?? 0, total.cachedInputTokens ?? 0),
        };
        claudeModelMs(event, state);
      }
      state.result = typeof event.result === "string" ? event.result : "";
      state.failed = event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success");
      // With streaming input, a message written meanwhile still gets a turn of its own in this process.
      state.turnOver = !state.claudeStream || state.claudeStream.over;
    }
  },
  models: async () => parseClaudeHelp((await output("claude", ["--help"])) ?? ""),
  modelArgs: ({ model, effort }) => [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])],
};

/** Auto keeps edit's sandbox; its app server uses Codex's reviewer for boundary approvals. */
const CODEX_SANDBOX = { read: "read-only", edit: "workspace-write", auto: "workspace-write", full: "danger-full-access" } as const;

const codex: CliAdapter = {
  id: "codex",
  bin: "codex",
  update: ["update"],
  args: ({ access, resume, extra = [], dirs = [] }) => [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--sandbox",
    CODEX_SANDBOX[access],
    ...dirs.flatMap((d) => ["--add-dir", quotePath(d)]),
    ...extra,
    // exec's own flags go before its resume subcommand, which takes the session and the prompt.
    ...(resume ? ["resume", resume] : []),
    "-",
  ],
  // Config overrides for one run; the token stays in the environment.
  agent: async ({ url, token, connectors = [], access }) => {
    // `codex exec` runs with approval policy "never": a tool that asks for approval (one that is
    // not read-only) fails instead of waiting, since nobody can answer there. People approve in
    // the thread, so Myrel's own servers and its connectors are pre-approved, like Claude Code's
    // --allowedTools.
    // A connector may ask the person something mid-call (a card in the thread waits up to ten
    // minutes), longer than Codex's own tool timeout of a minute.
    const approve = (name: string) => [
      "-c",
      `mcp_servers.${name}.default_tools_approval_mode="approve"`,
      ...(name === MYREL_MCP_SERVER ? [] : ["-c", `mcp_servers.${name}.tool_timeout_sec=${CONNECTOR_TOOL_TIMEOUT_SEC}`]),
    ];
    const remote = (name: string, at: string) => [
      "-c",
      `mcp_servers.${name}.url=${JSON.stringify(at)}`,
      "-c",
      `mcp_servers.${name}.bearer_token_env_var=${JSON.stringify(TOKEN_VAR)}`,
      ...approve(name),
    ];
    const args = remote(MYREL_MCP_SERVER, url);
    for (const c of connectors) {
      if (c.transport === "http") {
        args.push(...remote(c.name, c.url));
        continue;
      }
      // TOML: a JSON string array is a TOML array; the environment is an inline table.
      const env = Object.entries(c.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`);
      args.push("-c", `mcp_servers.${c.name}.command=${JSON.stringify(c.command)}`, "-c", `mcp_servers.${c.name}.args=${JSON.stringify(c.args)}`);
      if (env.length) args.push("-c", `mcp_servers.${c.name}.env={ ${env.join(", ")} }`);
      args.push(...approve(c.name));
    }
    // The person's own ChatGPT apps too, unless the run may only read. A per-app setting in their
    // config.toml still wins.
    if (access && access !== "read") args.push("-c", 'apps._default.default_tools_approval_mode="approve"');
    return { args, env: { [TOKEN_VAR]: token } };
  },
  // Auto uses Approve for me inside edit's sandbox. Explicitly reset the reviewer for other levels,
  // including resumed sessions, so switching back to edit restores the person's approval prompts.
  // The other folders go in the session's config, not on the command line, where a shell could split them.
  appServer: ({ access, dirs, asks }) => ({
    ...(dirs.length && { config: { "sandbox_workspace_write.writable_roots": dirs } }),
    sandbox: CODEX_SANDBOX[access],
    approvalPolicy: access === "auto" || (asks && access === "edit") ? "on-request" : "never",
    approvalsReviewer: access === "auto" ? "auto_review" : "user",
  }),
  line(line, state) {
    if (state.appServer) return state.appServer.receive(line);
    const event = parseJson(line);
    if (!event) return;
    if (event.type === "thread.started" && typeof event.thread_id === "string") state.sessionId = event.thread_id;
    const item = event.item as Record<string, unknown> | undefined;
    if (item?.type === "command_execution" && typeof item.command === "string") state.progress = clip(`$ ${unwrapShell(item.command)}`);
    if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") {
      state.result = item.text;
      state.progress = clip(item.text);
    }
    if (event.type === "turn.completed" && event.usage) {
      const u = event.usage as Record<string, unknown>;
      addUsage(state, { inputTokens: count(u.input_tokens), outputTokens: count(u.output_tokens), ...cached(u.cached_input_tokens) });
    }
    // Codex also reports errors it recovers from this way ("Reconnecting... 1/5"), so only a failed
    // turn (or its exit code) fails the run; a turn that completes after an error is fine.
    const message = (event.error as { message?: string } | undefined)?.message ?? event.message;
    if (event.type === "error" && typeof message === "string") state.error = message;
    if (event.type === "turn.failed") {
      state.failed = true;
      state.result = typeof message === "string" ? message : state.error;
    }
    if (event.type === "turn.completed") state.failed = false;
  },
  // `codex exec --json` leaves its rate limits out; the session file it writes has them. (The app server reports them.)
  limits: (state) => readCodexLimits(state.sessionId),
  models: async () => parseCodexModels((await output("codex", ["debug", "models"])) ?? ""),
  modelArgs: ({ model, effort }) => [
    ...(model ? ["-m", model] : []),
    ...(effort ? ["-c", `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
  ],
};

/** What Antigravity CLI is told below full access, where a step that needs approval ends the run. */
const AGY_LIMITED =
  "(myrel-runner: in this run you cannot run shell commands, open web pages or use any tool that needs approval: asking for one ends your run at once, with no answer. Read and edit the files here and use Myrel's tools. If a command is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)";

const antigravity: CliAdapter = {
  id: "antigravity",
  bin: "agy",
  update: ["update"],
  // -p takes the prompt as its value, so the prompt comes on stdin as stream-json instead (see input).
  args: ({ access, resume, extra = [], dirs = [] }) => [
    "--output-format",
    "stream-json",
    "--input-format",
    "stream-json",
    // Headless runs cannot ask: what the mode does not allow is declined. Its auto mode needs the
    // terminal sandbox and is missing on business accounts, so auto stays with edits like Codex.
    ...{ read: ["--mode", "plan"], edit: ["--mode", "accept-edits"], auto: ["--mode", "accept-edits"], full: ["--dangerously-skip-permissions"] }[access],
    ...dirs.flatMap((d) => ["--add-dir", quotePath(d)]),
    ...(resume ? ["--conversation", resume] : []),
    ...extra,
  ],
  // Below full access, a step that needs approval (a command, a web page) is declined and ends the
  // whole run with no answer, so the agent is told up front to keep to files and Myrel's tools.
  input: (prompt, access) => {
    const content = access === "full" ? prompt : `${prompt}\n\n${AGY_LIMITED}`;
    return `${JSON.stringify({ event: "user", message: { content } })}\n`;
  },
  // Its MCP servers come only from its global config, which holds Myrel's bridge (see bridge.ts):
  // the run's servers and token go to the bridge in a private file, never into that config.
  async agent({ url, token, dir, connectors = [], skills }) {
    await ensureBridge(MYREL_MCP_SERVER);
    const run: BridgeRun = { token, servers: [{ transport: "http", name: MYREL_MCP_SERVER, url }, ...connectors] };
    const file = await privateFile(dir, "bridge.json", run);
    // Its workspace takes in the skills' folder, so it may read them.
    return { args: skills ? ["--add-dir", quotePath(skills.dir)] : [], env: { [BRIDGE_VAR]: file.replace(/^"|"$/g, "") } };
  },
  line(line, state) {
    const event = parseJson(line);
    if (!event) return;
    if (typeof event.conversation_id === "string" && event.conversation_id) state.sessionId = event.conversation_id;
    const init = event.init as { model?: unknown } | undefined;
    if (event.event === "init" && typeof init?.model === "string") state.model = init.model;
    if (event.event === "step_update") {
      const step = (event.step_update ?? {}) as Record<string, unknown>;
      const tool = step.tool_info as { name?: unknown; parameters?: unknown } | undefined;
      if (step.step_type === "tool" && step.state === "ACTIVE") {
        const name = typeof tool?.name === "string" ? tool.name : step.tool_name;
        if (typeof name === "string") state.progress = describeTool(name, tool?.parameters);
      }
      // The answer arrives in pieces; the text so far is the latest step.
      if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
        state.draft = step.step_index === state.draftStep ? (state.draft ?? "") + step.text_delta : step.text_delta;
        state.draftStep = step.step_index;
        if (state.draft.trim()) state.progress = clip(state.draft);
      }
    }
    if (event.event === "result") {
      const result = (event.result ?? {}) as Record<string, unknown>;
      if (typeof result.conversation_id === "string" && result.conversation_id) state.sessionId = result.conversation_id;
      // The run's totals. Whether input_tokens holds the cache reads is not documented: what the total
      // has beyond the output is input either way.
      const u = (result.usage ?? {}) as Record<string, unknown>;
      const output = count(u.output_tokens) + count(u.thinking_tokens);
      const input = Math.max(count(u.input_tokens), count(u.total_tokens) - output);
      if (input || output) state.usage = { inputTokens: input, outputTokens: output };
      state.failed = result.status !== "SUCCESS";
      state.result = state.failed && typeof result.error === "string" && result.error ? result.error : typeof result.response === "string" ? result.response : "";
      // A step it had no permission for ends the run as a success with no answer; say what stopped it.
      const denied = Array.isArray(result.denied_actions) ? (result.denied_actions as Array<{ action?: unknown }>) : [];
      if (denied.length && !state.result.trim()) {
        const actions = [...new Set(denied.map((d) => String(d.action ?? "a tool")))].join(", ");
        state.failed = true;
        state.result = `Antigravity CLI stopped: a step needed the "${actions}" permission, which it cannot ask for when Myrel runs it. Set this computer's access to full in Myrel > Devices, or allow it under permissions.allow in ~/.gemini/antigravity-cli/settings.json (for example command(git)).`;
      }
    }
  },
  // Its model ids carry their thinking level (gemini-…-high), so no effort is offered on top.
  models: async () => parseModelLines((await output("agy", ["models"], 30_000)) ?? ""),
  modelArgs: ({ model }) => (model ? ["--model", model] : []),
};

/**
 * What opencode may do at each access level. They are its last permission rules, so they win over the
 * person's own for these tools. Commands are never sandboxed in opencode, so they need full access; on
 * opencode 2 at auto, the review plugin decides about each one instead (see opencode-review.ts).
 */
const OPENCODE_ACCESS: Record<Access, Record<string, string>> = {
  read: { edit: "deny", bash: "deny" },
  edit: { edit: "allow", bash: "deny" },
  auto: { edit: "allow", bash: "deny" },
  full: { edit: "allow", bash: "allow" },
};

/**
 * opencode 2 remembers a form it had to cancel (the web search consent it asks before the first search)
 * and reports it once the run ended, exiting with 1, although the agent went on without it and answered.
 * It hides a real failure the same way, so it is forgiven only after a model call that ended the turn.
 */
const OPENCODE_CANCELLED = "Cancelled a request for input this run cannot answer";

/** Whether a folder or one above it, up to its repository's root, has OpenCode settings of its own. */
export function hasOpencodeSettings(cwd: string): boolean {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (["opencode.json", "opencode.jsonc", ".opencode"].some((name) => existsSync(join(dir, name)))) return true;
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return false;
  }
}

const opencode: CliAdapter = {
  id: "opencode",
  bin: "opencode",
  // Below full access it still loads the folder's own opencode.json and .opencode plugins: no switch turns them off.
  accessNote: (access, cwd) =>
    access === "full" || !hasOpencodeSettings(cwd)
      ? undefined
      : "OpenCode also loads this folder's own opencode.json and .opencode plugins, which can run code beyond this access level. Myrel cannot turn them off: use it only in folders whose OpenCode settings you trust.",
  // Stays on the installed line: a 2.x install upgrades to the newest 2.x (Myrel pins 2.x).
  update: ["upgrade"],
  // `opencode run` reads the prompt from stdin when it gets no message.
  args: ({ access, resume, extra = [] }) => [
    "run",
    "--format",
    "json",
    // Full access approves whatever would ask (folders outside, the web), except what the person denied.
    ...(access === "full" ? ["--auto"] : []),
    ...(resume ? ["--session", resume] : []),
    ...extra,
  ],
  // Servers, permissions and skills for one run, in the environment: nothing goes into the person's config.
  async agent({ url, token, dir, connectors = [], skills, access = "edit", dirs = [], reviewModel, rules = [] }) {
    const version = await cliVersion("opencode");
    const auth = { Authorization: `Bearer {env:${TOKEN_VAR}}` };
    const servers: Record<string, unknown> = { [MYREL_MCP_SERVER]: { type: "remote", url, headers: auth, oauth: false } };
    for (const c of connectors) {
      servers[c.name] =
        c.transport === "http"
          ? { type: "remote", url: c.url, headers: auth, oauth: false }
          : { type: "local", command: [c.command, ...c.args], environment: c.env };
    }
    const folders = [...dirs, ...(skills ? [skills.dir] : [])];
    let config: Record<string, unknown>;
    if (opencodeMajor(version) >= 2) {
      config = opencodeV2Config(servers, access, folders, skills?.dir);
      // Auto: each command is judged before it runs, and the person is asked about the rest. The last rule wins.
      if (access === "auto") {
        (config.permissions as unknown[]).push({ action: "shell", resource: "*", effect: "ask" });
        config.plugins = [await reviewPlugin(dir, { url, folders, ...(safeModelArg(reviewModel) && { reviewModel }) })];
      }
      // The project's rules last, so they decide what they match; headless, an ask is declined.
      (config.permissions as unknown[]).push(...opencodeV2Rules(rules, false));
    } else {
      // Its tools are <server>_<tool>. Without an allow rule, a tool the person's config asks about is declined.
      let permission: Record<string, unknown> = { ...OPENCODE_ACCESS[access] };
      for (const name of Object.keys(servers)) permission[`${name}_*`] = "allow";
      permission = opencodeV1Permission(permission, rules);
      if (folders.length) permission.external_directory = Object.fromEntries(folders.flatMap((d) => [[d, "allow"], [join(d, "*"), "allow"]]));
      config = {
        mcp: servers,
        permission,
        ...(skills && { skills: { paths: [skills.dir] } }),
        // Headless, a step that would ask is declined; by default that also ends the run with no answer.
        experimental: { continue_loop_on_deny: true },
      };
    }
    return {
      // opencode 2 runs through its background service otherwise, which ignores the run's config.
      args: opencodeServerArgs(version),
      env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config), [TOKEN_VAR]: token },
    };
  },
  line(line, state) {
    const event = parseJson(line);
    if (!event) return;
    if (typeof event.sessionID === "string" && event.sessionID) state.sessionId = event.sessionID;
    const part = (event.part ?? {}) as Record<string, unknown>;
    if (event.type === "tool_use" && typeof part.tool === "string") {
      state.progress = describeTool(part.tool, (part.state as { input?: unknown } | undefined)?.input);
    }
    // The answer is the text of its last message, which may come in several parts.
    if (event.type === "text" && typeof part.text === "string" && part.text.trim()) {
      state.draft = part.messageID === state.draftStep && state.draft ? `${state.draft}\n\n${part.text}` : part.text;
      state.draftStep = part.messageID;
      state.result = state.draft;
      state.progress = clip(part.text);
    }
    if (event.type === "step_start" || event.type === "step_finish") state.draftDone = event.type === "step_finish" && part.reason === "stop";
    // Each model call's tokens; input leaves out cache reads and writes, which Myrel counts as input.
    if (event.type === "step_finish") {
      const t = (part.tokens ?? {}) as Record<string, unknown>;
      const cache = (t.cache ?? {}) as Record<string, unknown>;
      addUsage(state, {
        inputTokens: count(t.input) + count(cache.read) + count(cache.write),
        outputTokens: count(t.output) + count(t.reasoning),
        ...cached(cache.read),
      });
    }
    // opencode 1 puts the message under data, opencode 2 on the error itself.
    if (event.type === "error") {
      const error = (event.error ?? {}) as { name?: unknown; message?: unknown; data?: { message?: unknown } };
      const message = [error.data?.message, error.message, error.name].find((m) => typeof m === "string" && m);
      if (state.draftDone && typeof message === "string" && message.startsWith(OPENCODE_CANCELLED)) {
        state.completed = true;
        return;
      }
      state.failed = true;
      state.result = typeof message === "string" ? message : "opencode reported an error.";
    }
  },
  models: async () => parseModelLines((await output("opencode", ["models"])) ?? ""),
  modelArgs: ({ model }) => (model ? ["--model", model] : []),
};

/** `opencode --version` prints "1.19.4"; opencode 2 prints "opencode v2.0.28": the first number is the major. */
export function opencodeMajor(version: string | null): number {
  return Number(/\d+/.exec(version ?? "")?.[0] ?? 0);
}

export function opencodeServerArgs(version: string | null): string[] {
  return opencodeMajor(version) >= 2 ? ["--standalone"] : [];
}

/**
 * The same run in opencode 2's native config shape. Servers sit under `mcp.servers` with Code Mode
 * off, so the run's tools stay tools of their own instead of calls inside one `execute` script, and
 * skills are one array. Permissions are ordered rules where the last match wins; its `bash` action
 * is `shell` there. opencode 2 ignores `continue_loop_on_deny` and allows folders outside the
 * project by default, so below full access outside folders are denied first and the run's own
 * folders allowed after; full access keeps --auto's reach, which never overrides a deny.
 */
function opencodeV2Config(servers: Record<string, unknown>, access: Access, folders: string[], skillsDir?: string): Record<string, unknown> {
  const permissions: Array<{ action: string; resource: string; effect: string }> = [];
  if (access !== "full") permissions.push({ action: "external_directory", resource: "*", effect: "deny" });
  for (const dir of folders) {
    permissions.push({ action: "external_directory", resource: dir, effect: "allow" });
    permissions.push({ action: "external_directory", resource: join(dir, "*"), effect: "allow" });
  }
  const accessRules = OPENCODE_ACCESS[access];
  permissions.push({ action: "edit", resource: "*", effect: accessRules.edit! });
  permissions.push({ action: "shell", resource: "*", effect: accessRules.bash! });
  // Its tools are <server>_<tool>. Without an allow rule, a tool the person's config asks about is declined.
  for (const name of Object.keys(servers)) permissions.push({ action: `${name}_*`, resource: "*", effect: "allow" });
  const native: Record<string, unknown> = {};
  for (const [name, server] of Object.entries(servers)) native[name] = { ...(server as Record<string, unknown>), codemode: false };
  return {
    mcp: { servers: native },
    permissions,
    ...(skillsDir && { skills: [skillsDir] }),
  };
}

/**
 * What Hermes is told below full access. Its commands cannot be switched off for one run (its toolsets
 * come from its global config), and it asks only about dangerous commands and sensitive files.
 */
const HERMES_LIMITED: Record<Access, string | null> = {
  read: "(myrel-runner: this run may only read. Do not change files or run commands that change anything: steps that need approval are declined.)",
  edit: "(myrel-runner: steps that need approval, such as dangerous commands or sensitive files, are declined in this run. Do not run commands that change anything outside this folder.)",
  auto: "(myrel-runner: steps that need approval, such as dangerous commands or sensitive files, are declined in this run. Do not run commands that change anything outside this folder.)",
  full: null,
};

/** The run's MCP servers for an ACP session. The token goes in the session over the pipe: never on disk or in the environment. */
function acpServers({ url, token, connectors = [] }: AgentMcp): AcpMcpServer[] {
  const headers = [{ name: "Authorization", value: `Bearer ${token}` }];
  const servers: AcpMcpServer[] = [{ type: "http", name: MYREL_MCP_SERVER, url, headers }];
  for (const c of connectors) {
    servers.push(
      c.transport === "http"
        ? { type: "http", name: c.name, url: c.url, headers }
        : { name: c.name, command: c.command, args: c.args, env: Object.entries(c.env).map(([name, value]) => ({ name, value })) },
    );
  }
  return servers;
}

const hermes: CliAdapter = {
  id: "hermes",
  bin: "hermes",
  accessNote: (access) =>
    access === "read" ? "At read access Hermes Agent may still run commands it judges safe; only its instructions keep it from changing anything." : undefined,
  update: ["update"],
  // Its ACP server takes MCP servers per session; `hermes chat` runs in a shared gateway that only
  // knows the global config. The ACP server needs `hermes pm install --extra acp`.
  args: ({ extra = [] }) => ["acp", ...extra],
  acp: (access) => ({
    // Edit modes: default asks before edits (declined here), accept_edits allows edits in the workspace.
    mode: { read: "default", edit: "accept_edits", auto: "accept_edits", full: "dont_ask" }[access],
    allow: access === "full",
  }),
  input: (prompt, access) => (HERMES_LIMITED[access] ? `${prompt}\n\n${HERMES_LIMITED[access]}` : prompt),
  agent: async (mcp) => ({ args: [], mcpServers: acpServers(mcp) }),
  line: (line, state) => state.acp?.receive(line),
  // Another `hermes` (the React Native JavaScript engine) prints something else.
  isMine: (version) => version.startsWith("Hermes Agent"),
};

/**
 * What Cursor CLI may do at each access level. In its sandbox, edits and commands stay in the workspace
 * and commands get no network; what would need approval is declined and the run goes on.
 */
const CURSOR_ACCESS: Record<Access, string[]> = {
  // Plan mode leaves out MCP tools, so Myrel's reply too; ask mode reads and answers.
  read: ["--mode", "ask"],
  edit: ["--sandbox", "enabled"],
  auto: ["--sandbox", "enabled"],
  full: ["--force", "--sandbox", "disabled"],
};

const cursor: CliAdapter = {
  id: "cursor",
  // The installer links both `agent` and `cursor-agent`; only the second is surely Cursor's.
  bin: "cursor-agent",
  update: ["update"],
  // With no prompt argument, print mode reads the prompt from stdin.
  args: ({ access, resume, extra = [], dirs = [] }) => [
    "-p",
    "--output-format",
    "stream-json",
    // Headless, an untrusted folder ends the run instead of asking. Below full access the folder must be
    // one the person trusted in Cursor themselves: trusting it here would load its own Cursor settings.
    ...(access === "full" ? ["--trust"] : []),
    ...CURSOR_ACCESS[access],
    ...dirs.flatMap((d) => ["--add-dir", quotePath(d)]),
    ...(resume ? ["--resume", resume] : []),
    ...extra,
  ],
  accessNote: (access, cwd) =>
    access === "full"
      ? undefined
      : `Below full access, Cursor CLI works only in a folder you have trusted in Cursor yourself. If this turn stops because the folder is not trusted, run cursor-agent once in ${cwd} and trust it there.`,
  // Its MCP servers come from mcp.json files only; a plugin folder of the run brings its own, so
  // nothing goes into the person's ~/.cursor. The folder (and its token) is deleted after the run.
  async agent({ url, token, dir, connectors = [], skills }) {
    // Cursor names a plugin's servers plugin-<folder>-<server>.
    const plugin = join(dir, MYREL_MCP_SERVER);
    await mkdir(join(plugin, ".cursor-plugin"), { recursive: true });
    await writeFile(
      join(plugin, ".cursor-plugin", "plugin.json"),
      JSON.stringify({ name: MYREL_MCP_SERVER, description: "Myrel's tools for this run.", version: "1.0.0" }),
    );
    const headers = { Authorization: `Bearer ${token}` };
    const servers: Record<string, unknown> = { [MYREL_MCP_SERVER]: { url, headers } };
    for (const c of connectors) {
      servers[c.name] = c.transport === "http" ? { url: c.url, headers } : { command: c.command, args: c.args, env: c.env };
    }
    await privateFile(plugin, "mcp.json", { mcpServers: servers });
    // The skills' folder is a Claude Code plugin; a Cursor manifest makes it one for Cursor too.
    // (Cursor does not follow a symlinked skills folder.)
    if (skills) {
      await mkdir(join(skills.plugin, ".cursor-plugin"), { recursive: true });
      await writeFile(
        join(skills.plugin, ".cursor-plugin", "plugin.json"),
        JSON.stringify({ name: `${MYREL_MCP_SERVER}-skills`, description: "Skills added in Myrel for this run.", version: "1.0.0" }),
      );
    }
    // Headless, a tool that would ask is declined, and --force would also take commands out of the
    // sandbox. So the run gets the person's CLI config with allow rules for these servers added.
    const config = await cursorConfig(
      join(dir, "cursor-config"),
      Object.keys(servers).map((name) => `Mcp(plugin-${MYREL_MCP_SERVER}-${name}:*)`),
    );
    // --approve-mcps: a server not approved yet would be left out without asking.
    const plugins = [plugin, ...(skills ? [skills.plugin] : [])].flatMap((p) => ["--plugin-dir", quotePath(p)]);
    return { args: ["--approve-mcps", ...plugins], env: { CURSOR_CONFIG_DIR: config } };
  },
  line(line, state) {
    const event = parseJson(line);
    if (!event) return;
    if (typeof event.session_id === "string" && event.session_id) state.sessionId = event.session_id;
    if (event.type === "system" && typeof event.model === "string") state.model = event.model;
    if (event.type === "tool_call" && event.subtype === "started") {
      // One key per tool: readToolCall, shellToolCall, mcpToolCall... or function for the rest.
      const call = (event.tool_call ?? {}) as Record<string, { args?: Record<string, unknown>; name?: unknown; arguments?: unknown }>;
      const [key, value] = Object.entries(call).find(([k]) => k.endsWith("ToolCall") || k === "function") ?? [];
      const args = value?.args;
      if (key === "mcpToolCall" && typeof args?.toolName === "string") state.progress = describeTool(args.toolName, args.args);
      else if (key === "function" && typeof value?.name === "string") state.progress = describeTool(value.name, parseArgs(value.arguments));
      else if (key) state.progress = describeTool(key.replace(/ToolCall$/, ""), args);
    }
    if (event.type === "assistant") {
      const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Array<Record<string, unknown>>;
      const text = content.map((p) => (p.type === "text" && typeof p.text === "string" ? p.text : "")).join("");
      if (text.trim()) {
        state.draft = text;
        state.progress = clip(text);
      }
    }
    if (event.type === "result") {
      // Its result glues every message of the run together; the answer is the last one.
      state.result = state.draft ?? (typeof event.result === "string" ? event.result : "");
      state.failed = event.is_error === true || event.subtype !== "success";
      // Its input tokens leave out cache reads and writes, which Myrel counts as input.
      const u = (event.usage ?? {}) as Record<string, unknown>;
      const input = count(u.inputTokens) + count(u.cacheReadTokens) + count(u.cacheWriteTokens);
      // Its duration_api_ms is the whole run, commands included, so it is no model time.
      if (input || count(u.outputTokens)) state.usage = { inputTokens: input, outputTokens: count(u.outputTokens), ...cached(u.cacheReadTokens) };
    }
  },
  models: async () => parseModelLines((await output("cursor-agent", ["models"])) ?? ""),
  modelArgs: ({ model }) => (model ? ["--model", model] : []),
};

/** Where Cursor CLI keeps its config (cli-config.json) and chats. */
export function cursorConfigDir(): string {
  return process.env.CURSOR_CONFIG_DIR?.trim() || (process.env.XDG_CONFIG_HOME?.trim() ? join(process.env.XDG_CONFIG_HOME, "cursor") : join(homedir(), ".cursor"));
}

/**
 * A config folder for one Cursor run: the person's cli-config.json with `allow` added to its
 * permissions, and their chats folder linked in, so the thread's next turn can resume this chat.
 */
export async function cursorConfig(dir: string, allow: string[], own = cursorConfigDir()): Promise<string> {
  await mkdir(dir, { recursive: true });
  const config = ((await readFile(join(own, "cli-config.json"), "utf8").then(JSON.parse, () => null)) ?? { version: 1 }) as Record<string, unknown>;
  const permissions = (config.permissions ?? {}) as { allow?: unknown; deny?: unknown };
  config.permissions = { ...permissions, allow: [...(Array.isArray(permissions.allow) ? permissions.allow : []), ...allow] };
  await writeFile(join(dir, "cli-config.json"), JSON.stringify(config), { mode: 0o600 });
  // A junction on Windows needs no admin rights. Without the link the run still works, as a new chat.
  await mkdir(join(own, "chats"), { recursive: true })
    .then(() => symlink(join(own, "chats"), join(dir, "chats"), process.platform === "win32" ? "junction" : "dir"))
    .catch(() => {});
  return dir;
}

/**
 * What Muse Code may do at each access level. With approval "never" nothing waits for an answer: MCP tools
 * run, and below full its sandbox keeps writes in the workspace (and /tmp) while the run goes on.
 */
const MUSE_ACCESS: Record<Access, string[]> = {
  // Its read-only profile waits forever on a command's approval, so read takes the write and shell tools away.
  read: ["--approval-mode", "never", "--disable-write", "--disable-shell"],
  // Trust loads the folder's own rules and skills (AGENTS.md); it is not saved.
  edit: ["--approval-mode", "never", "--trust-workspace"],
  auto: ["--approval-mode", "never", "--trust-workspace"],
  full: ["--yolo"],
};

/**
 * Muse Code puts a temp folder with a new random name into its instructions on every start, ahead of the
 * conversation, so a resumed turn's first model call finds none of the session in the provider's prompt
 * cache and reads all of it again: about 2.5 minutes at 350k tokens. Its own compaction waits until 75%
 * of a 1M window; summarizing from 15% (about 150k tokens) keeps that first call under a minute. Soft
 * compaction runs in the background during a turn and takes effect on the next one.
 */
const MUSE_COMPACTION = ["--context-compaction-soft-threshold", "0.15"];

/** Env var that carries the Authorization header for Muse Code, which takes a secret only as a whole `${VAR}`. */
const MUSE_AUTH_VAR = "MYREL_MCP_AUTH";

const muse: CliAdapter = {
  id: "muse",
  bin: "muse",
  // `muse exec` does not read stdin; the prompt comes in a file.
  promptFile: true,
  args: ({ access, resume, extra = [], promptFile }) => [
    "exec",
    "--json",
    ...MUSE_COMPACTION,
    ...MUSE_ACCESS[access],
    ...(resume ? ["--session-id", resume] : []),
    ...extra,
    ...(promptFile ? ["--prompt-file", quotePath(promptFile)] : []),
  ],
  // Servers for one run as -c overrides: nothing goes into the person's settings.json. Secrets stay in the
  // environment, since -c takes them only as a whole `${VAR}`.
  async agent({ url, token, connectors = [] }) {
    const env: Record<string, string> = { [MUSE_AUTH_VAR]: `Bearer ${token}` };
    const headers = { Authorization: `\${${MUSE_AUTH_VAR}}` };
    // Its HTTP servers have no `type`: one with a type is refused as an unknown setting.
    const servers: Array<[string, unknown]> = [[MYREL_MCP_SERVER, { url, headers }]];
    for (const [i, c] of connectors.entries()) {
      if (c.transport === "http") {
        servers.push([c.name, { url: c.url, headers }]);
        continue;
      }
      const vars = Object.entries(c.env).map(([key, value], j) => {
        const name = `MYREL_MCP_${i}_${j}`;
        env[name] = value;
        return [key, `\${${name}}`];
      });
      servers.push([c.name, { command: c.command, args: c.args, env: Object.fromEntries(vars) }]);
    }
    // The whole mcpServers map cannot be set at once, only one server at a time.
    return { args: servers.flatMap(([name, server]) => ["-c", `mcpServers.${name}=${JSON.stringify(server)}`]), env };
  },
  line(line, state) {
    const event = parseJson(line);
    if (!event) return;
    const stream = event.stream as { kind?: unknown; id?: unknown } | undefined;
    if (stream?.kind === "session" && typeof stream.id === "string" && stream.id) state.sessionId = stream.id;
    const p = (event.payload ?? {}) as Record<string, unknown>;
    switch (event.payload_type) {
      case "run.model.configured":
        if (typeof p.model_id === "string") state.model = p.model_id;
        break;
      case "task.lifecycle.proposed": {
        // A tool call starts; the answer so far was said before it.
        const kind = (p.event as { task_kind?: unknown } | undefined)?.task_kind;
        if (typeof kind === "string" && kind.startsWith("tool.")) {
          state.progress = describeTool(kind.slice("tool.".length), undefined);
          state.draft = undefined;
        }
        break;
      }
      case "tool.result": {
        // Only the result says what a command or edit was about.
        const tool = (p.correlation_facts as { tool_name?: unknown } | undefined)?.tool_name;
        const edit = p.edit_facts as { path?: unknown } | undefined;
        const command = typeof p.text === "string" && p.text.startsWith("{") ? (parseArgs(p.text) as { command?: unknown } | undefined)?.command : undefined;
        if (typeof command === "string") state.progress = clip(`$ ${unwrapShell(command)}`);
        else if (typeof tool === "string") state.progress = describeTool(tool, edit);
        break;
      }
      case "run.output.delta":
        if (typeof p.text === "string") {
          state.draft = (state.draft ?? "") + p.text;
          if (state.draft.trim()) state.progress = clip(state.draft);
        }
        break;
      case "run.usage": {
        // The run's totals per model; input already holds the cached tokens.
        const models = Array.isArray(p.models) ? (p.models as Array<Record<string, unknown>>) : [];
        const input = models.reduce((n, m) => n + count(m.input_tokens), 0);
        const output = models.reduce((n, m) => n + count(m.output_tokens), 0);
        const read = models.some((m) => typeof m.cached_tokens === "number") ? models.reduce((n, m) => n + count(m.cached_tokens), 0) : undefined;
        if (input || output) state.usage = { inputTokens: input, outputTokens: output, ...cached(read) };
        break;
      }
      default:
        if (typeof event.payload_type === "string" && event.payload_type.startsWith("run.terminal.")) {
          state.failed = p.terminal !== "completed";
          const text = typeof p.text === "string" ? p.text : "";
          const reason = typeof p.reason === "string" ? p.reason : "";
          state.result = state.failed ? text || reason || `Muse Code stopped (${String(p.terminal ?? "failed")}).` : text || state.draft || "";
        }
    }
  },
  // Other tools are called muse too.
  isMine: (version) => version.startsWith("Muse Code"),
  models: () => readMuseModels(),
  modelArgs: ({ model, effort }) => [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])],
};

/**
 * Muse Code has no command that lists its models; it keeps the provider's catalog, with each model's
 * effort tiers, in <data>/muse/model-catalog/*.json.
 */
async function readMuseModels(): Promise<CliModel[] | undefined> {
  const dir = join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "muse", "model-catalog");
  const files = await readdir(dir).catch(() => [] as string[]);
  const lists = await Promise.all(
    files.filter((f) => f.endsWith(".json")).map((f) => readFile(join(dir, f), "utf8").then(parseMuseCatalog, () => undefined)),
  );
  const seen = new Set<string>();
  const models = lists.flatMap((l) => l ?? []).filter((m) => !seen.has(m.id) && seen.add(m.id));
  return models.length ? models : undefined;
}

/** One catalog file: the models it shows (hidden ones are variants such as contributor mode). */
export function parseMuseCatalog(json: string): CliModel[] | undefined {
  try {
    const { rows } = JSON.parse(json) as { rows?: unknown };
    if (!Array.isArray(rows)) return undefined;
    return rows.flatMap((r: Record<string, unknown>) => {
      if (typeof r.model_id !== "string" || !safeModelArg(r.model_id) || r.visibility === "hidden") return [];
      const tiers = Array.isArray(r.reasoning_effort_variants) ? (r.reasoning_effort_variants as Array<{ tier?: unknown }>) : [];
      const efforts = tiers.map((t) => t?.tier).filter((t): t is string => typeof t === "string" && safeModelArg(t));
      const name = typeof r.display_label === "string" && r.display_label ? r.display_label : r.model_id;
      return [{ id: r.model_id, name, efforts }];
    });
  } catch {
    return undefined;
  }
}

/**
 * What Kimi Code is told below full access. Nobody can answer its approval questions mid-run, so they
 * are declined; it has no sandbox to keep commands in the folder instead.
 */
const KIMI_LIMITED: Record<Access, string | null> = {
  read: "(myrel-runner: this run may only read. Do not change files, run commands that change anything, write a plan file or call ExitPlanMode: steps that need approval are declined. Answer with Myrel's tools.)",
  edit: "(myrel-runner: in this run shell commands and edits outside this folder's git repository are declined, as is anything else that needs approval. Read and edit the files here and use Myrel's tools. If a command is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  auto: "(myrel-runner: in this run shell commands and edits outside this folder's git repository are declined, as is anything else that needs approval. Read and edit the files here and use Myrel's tools. If a command is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  full: null,
};

const kimi: CliAdapter = {
  id: "kimi",
  bin: "kimi",
  update: ["upgrade", "--yes"],
  // `kimi -p` takes MCP servers only from the person's own config; its ACP server takes them per session.
  args: ({ extra = [] }) => ["acp", ...extra],
  acp: (access, model) => ({
    // default: reads, and edits inside the folder's git repository, run; the rest asks (declined here).
    // plan: no edits but its plan file. auto ("never ask"): everything but what the person's config denies.
    // Its yolo mode asks only about system commands (shutdown, mkfs): no sandbox, so auto stays with edit.
    mode: { read: "plan", edit: "default", auto: "default", full: "auto" }[access],
    allow: access === "full",
    // Its MCP tools are mcp__<server>__<tool>, and it asks about each: the run's own servers are allowed.
    serverTools: (server) => `mcp__${server}__`,
    config: [
      ...(model?.model ? [{ id: "model", value: model.model }] : []),
      ...(model?.effort ? [{ id: "thinking", value: model.effort }] : []),
    ],
  }),
  input: (prompt, access) => (KIMI_LIMITED[access] ? `${prompt}\n\n${KIMI_LIMITED[access]}` : prompt),
  agent: async (mcp) => ({ args: [], mcpServers: acpServers(mcp) }),
  line: (line, state) => state.acp?.receive(line),
  // Kimi Code prints its bare version; the archived Python kimi-cli prints "kimi, version …" and has no per-session MCP.
  isMine: (version) => /^v?\d+\.\d+/.test(version),
  models: async () => parseKimiModels((await output("kimi", ["provider", "list", "--json"])) ?? ""),
};

/**
 * What Qwen Code is told below full access. Nobody can answer its approval questions mid-run, so they
 * are declined; 0.x then ends the whole turn, 1.x goes on without the step.
 */
const QWEN_LIMITED: Record<Access, string | null> = {
  read: "(myrel-runner: this run may only read. Do not change files or run commands: steps that need approval are declined, and a declined step may end your run at once. Answer with Myrel's tools.)",
  edit: "(myrel-runner: in this run shell commands, web pages and anything else that needs approval are declined, and a declined step may end your run at once. Read and edit the files here and use Myrel's tools. If a command is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  auto: "(myrel-runner: in this run a step Qwen Code's safety check does not let through is declined, and a declined step may end your run at once. Keep to this folder and Myrel's tools. If a blocked command is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  full: null,
};

/**
 * The tools Qwen Code 0.x would ask about at each access. There a declined step ends the whole turn with
 * no answer, so they are left out of the run instead. Its question tool is left out everywhere: people
 * are asked through Myrel, and its questions would only be declined.
 */
const QWEN0_EXCLUDED: Record<Access, string[]> = {
  read: ["run_shell_command", "monitor", "web_fetch", "write_file", "edit", "notebook_edit", "ask_user_question"],
  edit: ["run_shell_command", "monitor", "web_fetch", "ask_user_question"],
  auto: ["ask_user_question"],
  full: ["ask_user_question"],
};

/**
 * Flags that depend on the installed Qwen Code: `qwen --version` prints "0.27.4", or "1.0.0-preview.2"
 * for the 1.x previews. 1.x has no --exclude-tools, and declining a step there does not end the turn.
 */
export function qwenVersionArgs(version: string | null, access: Access): string[] {
  const major = Number(/^v?(\d+)\./.exec(version ?? "")?.[1] ?? 0);
  return major >= 1 ? [] : QWEN0_EXCLUDED[access].flatMap((tool) => ["--exclude-tools", tool]);
}

/** The tool name Qwen Code gives a tool call: `_meta.qwen.toolName` in 1.x, `_meta.toolName` in 0.x. */
function qwenTool(call: AcpToolCall): string | undefined {
  const meta = (call._meta ?? {}) as { toolName?: unknown; qwen?: { toolName?: unknown } };
  const name = meta.qwen?.toolName ?? meta.toolName;
  return typeof name === "string" ? name : undefined;
}

/**
 * The line for a Qwen Code step. Its CodeMode tool runs a script that calls other tools, and no step
 * of the script is reported on its own: the line names the tools the script calls.
 */
export function qwenStep(call: AcpToolCall): string | undefined {
  const code = call.rawInput?.code;
  if (qwenTool(call) !== "CodeMode" || typeof code !== "string") return undefined;
  const called = [...code.matchAll(/\btools(?:\.([A-Za-z_$][\w$]*)|\[\s*(["'`])([^"'`]+)\2\s*\])/g)].map((m) => m[1] ?? m[3]!);
  const tools = [...new Set(called)];
  const first = code.trim().split("\n")[0] ?? "";
  return `CodeMode: ${tools.length ? tools.slice(0, 10).join(", ") : first}`;
}

/** Qwen Code's subagent tool (Agent in 1.x, agent in 0.x), which runs in the background when asked or in 0.x's ACP. */
export function qwenSubagent(call: AcpToolCall): AcpSubagent | undefined {
  const name = qwenTool(call) ?? call.title;
  if (name !== "Agent" && name !== "agent") return undefined;
  const input = call.rawInput ?? {};
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return { label: text(input.subagent_type) || "Agent", purpose: text(input.description), background: input.run_in_background === true };
}

const qwen: CliAdapter = {
  id: "qwen",
  bin: "qwen",
  update: ["update"],
  // Its ACP server takes MCP servers per session and speaks the same in 0.x and 1.x, whose -p flags
  // differ. The other folders go in as flags too, for 0.x, whose session takes none.
  args: ({ extra = [], dirs = [] }) => ["--acp", ...dirs.flatMap((d) => ["--add-dir", quotePath(d)]), ...extra],
  acp: (access) => ({
    // default asks about edits and commands (declined here). Edits without asking: 1.x calls it
    // acceptEdits, 0.x auto-edit. auto: its safety classifier decides; yolo: nothing asks.
    mode: { read: "default", edit: ["acceptEdits", "auto-edit"], auto: "auto", full: "yolo" }[access],
    allow: access === "full",
    // It asks about every MCP tool, naming it mcp__<server>__<tool> in the request's _meta: the run's own are allowed.
    serverTools: (server) => `mcp__${server}__`,
    describe: qwenStep,
    subagent: qwenSubagent,
  }),
  input: (prompt, access) => (QWEN_LIMITED[access] ? `${prompt}\n\n${QWEN_LIMITED[access]}` : prompt),
  agent: async (mcp) => ({
    // Its workspace takes in the skills' folder, so it may read them.
    args: [...qwenVersionArgs(await cliVersion("qwen"), mcp.access ?? "edit"), ...(mcp.skills ? ["--add-dir", quotePath(mcp.skills.dir)] : [])],
    mcpServers: acpServers(mcp),
  }),
  line: (line, state) => state.acp?.receive(line),
  isMine: (version) => /^v?\d+\.\d+/.test(version),
  // No models: 0.x cannot list them, and 1.x's ACP session offers only its current model (it takes
  // neither another one nor -m), so a pick would be dropped. It runs on the model set in Qwen Code.
};

/**
 * What MiniMax Code is told below full access. Nobody can answer its approval questions mid-run, so they
 * are declined; it has no sandbox, so its shell commands are not kept in the folder by anything else.
 */
const MINIMAX_LIMITED: Record<Access, string | null> = {
  read: "(myrel-runner: this run may only read. Do not change files or run commands that change anything: steps that need approval are declined. Answer with Myrel's tools.)",
  edit: "(myrel-runner: in this run steps that need approval, such as network commands or files outside this folder, are declined. Read and edit the files here, do not run commands that change anything outside this folder, and use Myrel's tools. If a blocked step is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  auto: "(myrel-runner: in this run a step MiniMax Code's safety check does not let through is declined. Keep to this folder and Myrel's tools. If a blocked step is essential, say so in a reply: it needs full access on this computer, which the person sets in Myrel > Devices.)",
  full: null,
};

/**
 * MiniMax Code's permission mode for each access, a config option of its ACP session that lasts only
 * for the process. default ("Ask") asks about reads and writes outside the folder, network and commands
 * it does not know to be safe (declined here); auto lets its safety check decide; bypassPermissions
 * asks nothing.
 */
const MINIMAX_PERMISSION: Record<Access, string> = { read: "default", edit: "default", auto: "auto", full: "bypassPermissions" };

/**
 * MiniMax Code's subagent tool. `task` starts one in a session of its own, in the background unless told
 * otherwise, so its steps are not among the turn's own updates (see AcpTurnOptions.delegation).
 */
export function minimaxSubagent(call: AcpToolCall): AcpSubagent | undefined {
  if (call.title !== "task") return undefined;
  const input = call.rawInput ?? {};
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  return { label: text(input.agent_name) || "Task", purpose: text(input.description), background: input.run_in_background !== false };
}

/**
 * MiniMax Code's turn usage. Its input tokens leave out cache reads and writes, which Myrel counts as
 * input (as with the other CLIs); it names them cachedReadTokens and cachedWriteTokens.
 */
export function minimaxUsage(usage: Record<string, unknown>): AcpUsage {
  return {
    inputTokens: count(usage.inputTokens) + count(usage.cachedReadTokens) + count(usage.cachedWriteTokens),
    outputTokens: count(usage.outputTokens) + count(usage.thoughtTokens),
    ...cached(usage.cachedReadTokens),
  };
}

const minimax: CliAdapter = {
  id: "minimax",
  bin: "mcode",
  accessNote: (access) =>
    access === "read" ? "At read access MiniMax Code may still run commands it judges safe; only its instructions keep it from changing anything." : undefined,
  // Without a terminal it asks nothing and installs nothing, printing the command to run instead.
  update: ["update"],
  updateRefused: /no interactive confirmation/i,
  // Its ACP server takes MCP servers per session; `mcode exec` reads them only from its own config.
  args: ({ extra = [] }) => ["acp", ...extra],
  acp: (access, model) => ({
    // plan: no edits but its plan file (its shell still runs, hence the note in the prompt).
    mode: access === "read" ? "plan" : "default",
    allow: access === "full",
    // Its MCP tools are mcp__<server>__<tool>: the run's own are allowed if it asks about them.
    serverTools: (server) => `mcp__${server}__`,
    config: [
      { id: "permissionMode", value: MINIMAX_PERMISSION[access] },
      ...(model?.model ? [{ id: "model", value: model.model }] : []),
      ...(model?.effort ? [{ id: "thinkingEffort", value: model.effort }] : []),
    ],
    subagent: minimaxSubagent,
    delegation: true,
    usage: minimaxUsage,
  }),
  acpFolders: true,
  input: (prompt, access) => (MINIMAX_LIMITED[access] ? `${prompt}\n\n${MINIMAX_LIMITED[access]}` : prompt),
  agent: async (mcp) => ({ args: [], mcpServers: acpServers(mcp) }),
  line: (line, state) => state.acp?.receive(line),
  // `mcode --version` prints its bare version.
  isMine: (version) => /^v?\d+\.\d+/.test(version),
  // Its models, from its own login and providers, come with a new ACP session (nothing is spent).
  models: async () => parseMinimaxModels(await acpSessionOptions("mcode", ["acp"])),
};

/**
 * MiniMax Code's models, from the model option of a new ACP session: "provider/model", "#variant" where a
 * model has several, and the thinking efforts each takes ("default" is its own default, left out).
 */
export function parseMinimaxModels(options: AcpConfigOption[] | undefined): CliModel[] | undefined {
  const model = options?.find((o) => o.id === "model" || o.category === "model");
  if (!Array.isArray(model?.options)) return undefined;
  const list = model.options.flatMap((o) => {
    const id = o?.value;
    if (typeof id !== "string" || !safeModelArg(id)) return [];
    const meta = (o._meta ?? {}) as { "minimax-code/model"?: { thinking?: { effortOptions?: unknown } } };
    const levels = meta["minimax-code/model"]?.thinking?.effortOptions;
    const efforts = (Array.isArray(levels) ? levels : []).filter((e): e is string => typeof e === "string" && e !== "default" && safeModelArg(e) && e.length <= 20);
    return [{ id, name: typeof o.name === "string" && o.name ? o.name.slice(0, 200) : id, efforts: efforts.slice(0, 10) }];
  });
  return list.length ? list.slice(0, 100) : undefined;
}

/**
 * The access DeepSeek Harness runs with. It is a developer preview without a security audit (its
 * SAFETY.md says so, and warns its sandbox and approvals guarantee nothing), so Myrel never runs it
 * without its sandbox: auto and full run as edit, where its sandbox lets commands and edits write
 * only in the folder and what would step outside is declined.
 */
export function dshAccess(access: Access): Access {
  return access === "read" ? "read" : "edit";
}

/**
 * What DeepSeek Harness is told. Nobody can answer its approval questions mid-run, so they are
 * declined; its sandbox (read-only, or writes only in the folder) holds either way.
 */
const DSH_LIMITED: Record<"read" | "edit", string> = {
  read: "(myrel-runner: this run may only read. Its sandbox is read-only, and steps that need approval are declined. Do not try to change files; answer with Myrel's tools.)",
  edit: "(myrel-runner: in this run commands and edits may write only inside this folder, and steps the sandbox does not allow on its own (such as writing outside this folder) are declined. Read and edit the files here and use Myrel's tools. If a blocked step is essential, say so in a reply: DeepSeek Harness is an experimental CLI in Myrel and never runs with more than edit access.)",
};

/**
 * The model option's value DeepSeek Harness takes for a model Myrel lists as "provider/model": the
 * JSON pair it uses as the value (see dshModelId).
 */
export function dshModelValue(id: string): string | undefined {
  const cut = id.indexOf("/");
  return cut > 0 && cut < id.length - 1 ? JSON.stringify([id.slice(0, cut), id.slice(cut + 1)]) : undefined;
}

/** A model option's value, `["provider","model"]` in JSON, as "provider/model"; undefined for anything else. */
export function dshModelId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let pair: unknown;
  try {
    pair = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(pair) || pair.length !== 2) return undefined;
  const [provider, model] = pair as unknown[];
  if (typeof provider !== "string" || typeof model !== "string" || provider.includes("/")) return undefined;
  const id = `${provider}/${model}`;
  return safeModelArg(provider) && safeModelArg(id) ? id : undefined;
}

/**
 * The command of a connector started on this computer, as a full path: DeepSeek Harness refuses a
 * session whose stdio MCP server's command is not absolute. Undefined when it is not on the PATH.
 */
async function absoluteCommand(command: string): Promise<string | undefined> {
  if (isAbsolute(command)) return command;
  if (command.includes("/") || command.includes("\\")) return undefined;
  const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, command + ext);
      if (await fileAccess(candidate, constants.X_OK).then(() => stat(candidate).then((s) => s.isFile()), () => false)) return candidate;
    }
  }
  return undefined;
}

const dsh: CliAdapter = {
  id: "dsh",
  bin: "dsh",
  // No update command of its own (no `update` here, so Devices offers none): it updates with npm,
  // `npm install -g @deepseek-ai/dsh@latest`.
  // Its ACP profile (dsh-acp-app) takes MCP servers per session; its headless profile only from its own config.
  args: ({ extra = [] }) => ["--profile", "acp", ...extra],
  acp: (access, model) => {
    const value = model?.model ? dshModelValue(model.model) : undefined;
    return {
      // It has no session modes: the sandbox mode goes in its environment (see env). What it asks
      // about is declined (allow never holds: no full access), except the run's own MCP tools.
      allow: false,
      // Its MCP tools are mcp__<server>__<tool>; a permission request names only the tool call.
      serverTools: (server) => `mcp__${server}__`,
      config: [
        ...(value ? [{ id: "model", value }] : []),
        // Its efforts are the model's own; "" would be the provider's default, which is what no effort means.
        ...(model?.effort ? [{ id: "reasoning_effort", value: model.effort }] : []),
      ],
      modelName: dshModelId,
    };
  },
  // Its sandbox mode for the run, whatever the person's own environment says: read-only for read,
  // workspace-write (writes only in the folder) for everything else, never danger-full-access. The
  // sandbox covers file writes, not the network.
  env: (access) => ({ DSH_PERMISSION_MODE: dshAccess(access) === "read" ? "read-only" : "workspace-write" }),
  input: (prompt, access) => `${prompt}\n\n${DSH_LIMITED[dshAccess(access) === "read" ? "read" : "edit"]}`,
  agent: async (mcp) => {
    // A connector whose command is not found would fail the whole session, so it is left out.
    const servers = await Promise.all(
      acpServers(mcp).map(async (s) => {
        if ("type" in s) return s;
        const command = await absoluteCommand(s.command);
        return command ? { ...s, command } : null;
      }),
    );
    return { args: [], mcpServers: servers.filter((s): s is AcpMcpServer => s !== null) };
  },
  line: (line, state) => state.acp?.receive(line),
  // `dsh --version` prints its bare version; the distributed shell also called dsh prints a banner.
  isMine: (version) => /^v?\d+\.\d+/.test(version),
  // Its models come with a new ACP session (nothing is spent; it needs its credentials set up).
  models: async () => parseDshModels(await acpSessionOptions("dsh", ["--profile", "acp"])),
  // No subagents: its subagent tool returns at once and the child's work is not reported over ACP,
  // so a subagent shows as the step that started it.
};

/**
 * DeepSeek Harness's models, from the model option of a new ACP session: grouped by provider, each a
 * JSON pair of provider and model, listed as "provider/model". Reasoning efforts come only for the
 * session's current model (its reasoning_effort option); "" there is the provider's default, left out.
 */
export function parseDshModels(options: AcpConfigOption[] | undefined): CliModel[] | undefined {
  const model = options?.find((o) => o.id === "model");
  if (!model || !Array.isArray(model.options)) return undefined;
  const effortOption = options?.find((o) => o.id === "reasoning_effort");
  const efforts = (effortOption?.options ?? [])
    .map((o) => o?.value)
    .filter((e): e is string => typeof e === "string" && !!e && e.length <= 20 && safeModelArg(e))
    .slice(0, 10);
  const choices = model.options.flatMap((o) => (Array.isArray(o?.options) ? (o.options as typeof model.options) : [o]));
  const seen = new Set<string>();
  const list = choices.flatMap((o) => {
    const id = dshModelId(o?.value);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const name = typeof o.name === "string" && o.name ? o.name.slice(0, 200) : id;
    return [{ id, name, efforts: o.value === model.currentValue ? efforts : [] }];
  });
  return list.length ? list.slice(0, 100) : undefined;
}

/**
 * `kimi provider list --json`: the model aliases the person set up or got with their login, with the
 * thinking levels each takes. The providers next to them (with their keys) are left alone.
 */
export function parseKimiModels(json: string): CliModel[] | undefined {
  try {
    const { models } = JSON.parse(json) as { models?: unknown };
    if (!models || typeof models !== "object") return undefined;
    const list = Object.entries(models as Record<string, Record<string, unknown>>).flatMap(([id, m]) => {
      if (!safeModelArg(id) || !m || typeof m !== "object") return [];
      const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
      const thinks = caps.some((c) => c === "thinking" || c === "always_thinking");
      const levels = thinks && Array.isArray(m.supportEfforts) ? m.supportEfforts : [];
      const efforts = levels.filter((e): e is string => typeof e === "string" && e !== "off" && safeModelArg(e));
      const name = [m.displayName, m.model].find((n): n is string => typeof n === "string" && !!n) ?? id;
      return [{ id, name, efforts }];
    });
    return list.length ? list.slice(0, 100) : undefined;
  } catch {
    return undefined;
  }
}

export const ADAPTERS: Record<CliId, CliAdapter> = { claude, codex, antigravity, opencode, hermes, cursor, muse, kimi, qwen, minimax, dsh };

/** How long `<bin> --version` may take: a first start on Windows, behind a virus scan, can be slow. */
const VERSION_TIMEOUT = process.platform === "win32" ? 30_000 : 10_000;

/** The first line `<bin> --version` prints, or null when it does not run. */
export function cliVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: VERSION_TIMEOUT, shell: process.platform === "win32", env: childEnv() }, (err, stdout) => {
      resolve(err ? null : firstLine(stdout) || null);
    });
  });
}

/** Whether each Codex version has an app server, by version. */
const appServers = new Map<string, Promise<boolean>>();

/**
 * Whether `<bin> app-server` runs on this computer's Codex, asked once per version. Older versions
 * have none; MYREL_CODEX_EXEC=1 keeps `codex exec` for everyone.
 */
export async function hasAppServer(bin: string): Promise<boolean> {
  if (process.env.MYREL_CODEX_EXEC === "1") return false;
  const version = await cliVersion(bin);
  if (!version) return false;
  let known = appServers.get(version);
  if (!known) {
    known = output(bin, ["app-server", "--help"], 10_000).then((help) => !!help?.includes("--listen"));
    appServers.set(version, known);
  }
  return known;
}

/** Whether each Claude Code version takes streaming input, by version. */
const streamInputs = new Map<string, Promise<boolean>>();

/**
 * Whether this computer's Claude Code takes streaming input with echoes, asked once per version.
 * MYREL_CLAUDE_ONESHOT=1 keeps the prompt on a stdin that ends at once, as before.
 */
export async function hasStreamInput(bin: string): Promise<boolean> {
  if (process.env.MYREL_CLAUDE_ONESHOT === "1") return false;
  const version = await cliVersion(bin);
  if (!version) return false;
  let known = streamInputs.get(version);
  if (!known) {
    known = output(bin, ["--help"], 10_000).then((help) => !!help?.includes("--replay-user-messages"));
    streamInputs.set(version, known);
  }
  return known;
}

/** Whether each Claude Code version can run with none of its tools, by version. */
const toolSwitches = new Map<string, Promise<boolean>>();

/**
 * Whether this computer's Claude Code can run with none of its built-in tools and refuse whatever
 * was not allowed (`--tools ""`, permission mode dontAsk), asked once per version.
 */
export async function hasToolsSwitch(bin: string): Promise<boolean> {
  const version = await cliVersion(bin);
  if (!version) return false;
  let known = toolSwitches.get(version);
  if (!known) {
    known = output(bin, ["--help"], 10_000).then((help) => !!help?.includes("--tools <") && help.includes("dontAsk"));
    toolSwitches.set(version, known);
  }
  return known;
}

/** A CLI that was not found, and what running it said. */
export type MissingCli = { id: CliId; reason: string };

/**
 * Which CLIs are installed, by running `<bin> --version`. The PATH is looked at again first
 * (see refreshPath), so a CLI installed while the runner runs is found on the next look.
 */
export async function detectClis(missing?: MissingCli[]): Promise<RunnerCli[]> {
  await refreshPath().catch(() => {});
  const found = await Promise.all(
    Object.values(ADAPTERS).map(
      (a) =>
        new Promise<RunnerCli | null>((resolve) => {
          execFile(a.bin, ["--version"], { timeout: VERSION_TIMEOUT, shell: process.platform === "win32", env: childEnv(), windowsHide: true }, (err, stdout, stderr) => {
            if (err || (a.isMine && !a.isMine(firstLine(stdout)))) {
              missing?.push({ id: a.id, reason: err ? missingReason(err, stderr) : `\`${a.bin} --version\` printed "${firstLine(stdout)}"` });
              return resolve(null);
            }
            resolve({ id: a.id, version: firstLine(stdout) || null });
          });
        }),
    ),
  );
  return found.filter((c): c is RunnerCli => c !== null);
}

/** Why `<bin> --version` failed, in one line. */
export function missingReason(err: Error & { code?: unknown; killed?: boolean }, stderr = ""): string {
  if (err.killed) return `no answer in ${VERSION_TIMEOUT / 1000}s`;
  if (err.code === "ENOENT") return "not on PATH";
  return firstLine(stderr) || err.message.split("\n")[0] || "failed";
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

/** Claude's input tokens leave out cache reads and writes; Myrel counts all of them as input. */
function claudeUsage(usage: unknown): RunUsage {
  const u = (usage ?? {}) as Record<string, unknown>;
  return {
    inputTokens: count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens),
    outputTokens: count(u.output_tokens),
    ...cached(u.cache_read_input_tokens),
  };
}

/**
 * The run's time in model calls, from Claude Code's result. Its duration_api_ms is the session's running
 * total, also across processes: a resumed session starts from what its earlier runs added up to. So the
 * run's own time is what the total grew by. A session an older Claude Code resumes starts from zero
 * instead, which its output token total tells. Nothing is said when the start is not known (the session
 * last ran under an older runner, or a run was cut off before its result): a guess would mix turns.
 */
function claudeModelMs(event: Record<string, unknown>, state: ParseState) {
  const ms = event.duration_api_ms;
  if (typeof ms !== "number" || !(ms >= 0)) return;
  const models = Object.values((event.modelUsage ?? {}) as Record<string, { outputTokens?: unknown }>);
  const output = models.length ? models.reduce((n, m) => n + count(m?.outputTokens), 0) : undefined;
  if (output !== undefined) state.claudeTotals = { apiMs: ms, output };
  const before = state.claudeSession;
  if (!before || !state.usage) return;
  const carried = !before.fresh && output !== undefined && ms >= before.apiMs && output >= before.output + (state.claudeOutput ?? 0);
  if (!before.fresh && output === undefined) return;
  state.usage.modelMs = Math.round(carried ? ms - before.apiMs : ms);
}

/** Claude Code's compact_metadata: how it compacted (auto or manual) and the tokens before (pre_tokens). */
export function claudeCompaction(metadata: unknown): LineCompaction {
  const m = (metadata ?? {}) as { trigger?: unknown; pre_tokens?: unknown };
  const tokens = count(m.pre_tokens);
  return { ...((m.trigger === "auto" || m.trigger === "manual") && { trigger: m.trigger }), ...(tokens > 0 && { tokens }) };
}

/** The cached part of the input, when the CLI says what it was. */
function cached(tokens: unknown): { cachedInputTokens?: number } {
  return typeof tokens === "number" ? { cachedInputTokens: count(tokens) } : {};
}

function addUsage(state: ParseState, add: RunUsage) {
  const u = (state.usage ??= { inputTokens: 0, outputTokens: 0 });
  u.inputTokens += add.inputTokens;
  u.outputTokens += add.outputTokens;
  if (add.cachedInputTokens !== undefined) u.cachedInputTokens = (u.cachedInputTokens ?? 0) + add.cachedInputTokens;
}

function parseJson(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A tool call's arguments, which may come as a JSON string. */
function parseArgs(args: unknown): unknown {
  if (typeof args !== "string") return args;
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}

/** Claude Code's tool for starting a subagent ("Task" in older versions). */
const AGENT_TOOLS = new Set(["Agent", "Task"]);

/** The text of a tool result: a string, or text blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => ((c as { type?: unknown }).type === "text" ? String((c as { text?: unknown }).text ?? "") : ""))
    .filter(Boolean)
    .join("\n");
}

function describeTool(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const detail = i.command ?? i.file_path ?? i.filePath ?? i.path ?? i.pattern ?? i.description;
  return typeof detail === "string" ? clip(`${name}: ${detail}`) : name;
}

/** Progress text as the protocol takes it: whole, up to its limit. */
function clip(text: string): string {
  return text.trim().slice(0, 2000);
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").slice(0, 200);
}

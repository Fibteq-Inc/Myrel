import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { PermissionRule } from "@myrel/protocol";
import type { ParseState } from "./clis";
import { childEnv } from "./config";
import { type AskedStep, decide } from "./permissions";
import { endAgent, startAgent, step } from "./subagents";

/**
 * A minimal Agent Client Protocol client (https://agentclientprotocol.com) for one turn: newline-
 * delimited JSON-RPC over the CLI's stdin and stdout. The runner offers no file system or terminal of
 * its own, so the agent uses its own tools; it gets the run's MCP servers with the session.
 */

/** An MCP server as ACP's session/new takes it. */
export type AcpMcpServer =
  | { type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> }
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> };

/** A tool call as the agent reports it, its updates merged in. */
export type AcpToolCall = { title?: string; kind?: string; status?: string; rawInput?: Record<string, unknown>; _meta?: unknown };

/** What a turn used, as Myrel counts it: all input, cached part included, and output with reasoning. */
export type AcpUsage = { inputTokens: number; outputTokens: number; cachedInputTokens?: number };

/** A subagent a tool call starts: its name, what it is for, and whether it runs on after the call returns. */
export type AcpSubagent = { label: string; purpose: string; background: boolean };

export type AcpTurnOptions = {
  cwd: string;
  prompt: string;
  mcpServers: AcpMcpServer[];
  /** A session to continue instead of starting one. */
  resume?: string;
  /**
   * The session mode to switch to before the prompt, when the agent has modes. Several: the first one
   * the session lists, for an agent whose versions name their modes differently (Qwen Code).
   */
  mode?: string | string[];
  /** Whether to allow a step the agent asks permission for. Nobody can answer mid-run, so this decides. */
  allow: boolean;
  /**
   * How a tool of one of the run's MCP servers begins, in the title the agent gives it or the tool name
   * in its `_meta` (Qwen Code): such tools are allowed at any access, like the other CLIs pre-approve them.
   */
  serverTools?: (server: string) => string;
  /** Session config options to set before the prompt (model, thinking level), in order. One the agent refuses is skipped. */
  config?: Array<{ id: string; value: string }>;
  /** Other folders the session may work in, for an agent that takes them. */
  dirs?: string[];
  /**
   * Folders the agent may read (read) or also change (write) when it asks: a request whose files all lie
   * in them is allowed at any access, for an agent whose session takes no other folders (MiniMax Code),
   * so it can still use the skills folder and the project's other folders.
   */
  folders?: { read: string[]; write: string[] };
  /** The line for a tool call, when the agent's own title says too little (Qwen Code's CodeMode). */
  describe?: (call: AcpToolCall) => string | undefined;
  /** The subagent a tool call starts, if it is the agent's subagent tool. */
  subagent?: (call: AcpToolCall) => AcpSubagent | undefined;
  /**
   * For an agent that runs each subagent in a session of its own and reports those sessions through
   * an extension of its own (MiniMax Code's "mcode/session/delegation"): a subagent's steps are read
   * from its session's transcript while it runs, and one started in the background ends when its
   * session is finished, not with its tool call.
   */
  delegation?: boolean;
  /** How often a running subagent's transcript is read, in ms. */
  delegationPollMs?: number;
  /**
   * How the agent's turn usage is counted, for one that leaves cached tokens out of its input
   * (MiniMax Code). By default its input is what it calls input, and its reasoning counts as output.
   */
  usage?: (usage: Record<string, unknown>) => AcpUsage;
  /**
   * The project's permission rules: what the agent asks permission for is answered by them first
   * (the last matching rule decides; ask declines, since nobody can answer mid-run). The run's own
   * Myrel tools stay allowed.
   */
  rules?: PermissionRule[];
  /**
   * The run's model as Myrel names it, from the value of the session's model option, for an agent
   * whose values are not plain model names (DeepSeek Harness: a JSON pair of provider and model).
   */
  modelName?: (value: string) => string | undefined;
};

type Message = { jsonrpc?: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };

/** A subagent that runs in a session of its own (MiniMax Code): its steps come from that session's transcript. */
type Delegated = {
  /** The id of the tool call that started it. */
  id: string;
  label: string;
  /** Its session, once it is known. */
  sessionId?: string;
  /** Whether its session was seen running, and the state it ended in. */
  ran: boolean;
  ended?: string;
  /** What was shown already, by a key that stays the same on every read. */
  seen: Set<string>;
  /** Its last message: the answer it ends with. */
  answer: string;
};

export class AcpTurn {
  private nextId = 0;
  private readonly pending = new Map<number, (m: Message) => void>();
  private finished = false;
  /** Updates before the prompt replay the session's history (session/resume, session/load): not this turn. */
  private prompting = false;
  /** The modes the session listed when it opened, if any. */
  private modes: string[] = [];
  /** This turn's tool calls by id, with their updates merged in. */
  private readonly calls = new Map<string, AcpToolCall>();
  /** The latest tool call, whose line the progress shows. */
  private latest?: string;
  /** Subagent tool calls whose subagent runs on after the call returned; it ends with its own notice. */
  private readonly background = new Set<string>();
  /** Subagents that run in sessions of their own, by the id of the tool call that started them. */
  private readonly delegated = new Map<string, Delegated>();
  /** The timer reading those sessions' transcripts, while any of them is open. */
  private delegationTimer?: ReturnType<typeof setInterval>;
  /** Whether a read of the transcripts is waiting for its answers. */
  private delegationReading = false;
  /** Set when the agent does not answer a transcript request: its subagents' steps are not to be had. */
  private delegationOff = false;
  /** When this turn began, to tell the subagent sessions it started from older ones. */
  private readonly startedAt = Date.now();
  /** A message ended by a notice after the last step, kept as the answer if no text follows it. */
  private message?: string;

  constructor(
    private readonly io: { write(line: string): void; end(): void },
    private readonly opts: AcpTurnOptions,
    private readonly state: ParseState,
  ) {}

  start(): void {
    const clientCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };
    // The extension lets the agent report the sessions its subagents run in.
    const capabilities = this.opts.delegation ? { ...clientCapabilities, _meta: { "minimax-code/extensions": { version: 1, notifications: true } } } : clientCapabilities;
    this.call("initialize", { protocolVersion: 1, clientCapabilities: capabilities }, (init) => {
      const { cwd, mcpServers, resume, dirs = [] } = this.opts;
      const caps = (init as { agentCapabilities?: { sessionCapabilities?: Record<string, unknown> } } | undefined)?.agentCapabilities?.sessionCapabilities;
      const extra = dirs.length && caps?.additionalDirectories ? { additionalDirectories: dirs } : {};
      if (resume)
        this.call("session/resume", { sessionId: resume, cwd, mcpServers }, (r) => {
          this.listed(r);
          this.opened(resume);
        });
      else
        this.call("session/new", { cwd, mcpServers, ...extra }, (r) => {
          this.configured(r);
          this.listed(r);
          this.opened(String((r as { sessionId?: unknown }).sessionId ?? ""));
        });
    });
  }

  /** One line of the agent's stdout. */
  receive(line: string): void {
    let m: Message;
    try {
      m = JSON.parse(line) as Message;
    } catch {
      return;
    }
    if (m.method && m.id !== undefined) return this.answer(m);
    if (m.method === "session/update") return this.update(((m.params as { update?: unknown })?.update ?? {}) as Record<string, unknown>);
    if (m.method === "mcode/session/delegation_update") return this.delegation((m.params as { snapshot?: unknown } | undefined)?.snapshot);
    if (typeof m.id === "number") {
      const handler = this.pending.get(m.id);
      this.pending.delete(m.id);
      handler?.(m);
    }
  }

  private opened(sessionId: string) {
    if (!sessionId) return this.fail("The agent started no session.");
    this.state.sessionId = sessionId;
    const prompt = () => {
      this.prompting = true;
      this.call("session/prompt", { sessionId, prompt: [{ type: "text", text: this.opts.prompt }] }, (r) => {
        const { stopReason, usage } = (r ?? {}) as { stopReason?: unknown; usage?: Record<string, unknown> };
        // Qwen Code 1.x sends all zeros: that is no usage, not a free turn.
        const used = usage && (this.opts.usage ?? turnUsage)(usage);
        if (used && used.inputTokens + used.outputTokens > 0) this.state.usage = used;
        this.state.failed = stopReason === "refusal" || stopReason === "cancelled";
        this.state.result = (this.state.draft ?? "").trim() || this.message || "";
        if (this.state.failed && !this.state.result) this.state.result = `The agent stopped: ${String(stopReason)}.`;
        this.finish();
      });
    };
    // Config options one after another, then the prompt. A model or level the agent no longer has is
    // skipped: the turn runs with its default rather than not at all.
    const config = [...(this.opts.config ?? [])];
    const next = () => {
      const option = config.shift();
      if (!option) return prompt();
      this.request("session/set_config_option", { sessionId, configId: option.id, value: option.value }, (m) => {
        if (!m.error) this.configured(m.result);
        next();
      });
    };
    const mode = this.mode();
    if (mode) this.call("session/set_mode", { sessionId, modeId: mode }, next);
    else next();
  }

  /** The modes a session lists when it opens. */
  private listed(result: unknown) {
    const modes = (result as { modes?: { availableModes?: unknown } } | undefined)?.modes?.availableModes;
    if (Array.isArray(modes)) this.modes = modes.map((m: { id?: unknown }) => m?.id).filter((id): id is string => typeof id === "string");
  }

  /** The mode to switch to: of several, the first the session lists, else the first. */
  private mode(): string | undefined {
    const { mode } = this.opts;
    if (!Array.isArray(mode)) return mode;
    return mode.find((m) => this.modes.includes(m)) ?? mode[0];
  }

  /** The model a session or config change reports, as the run's model. */
  private configured(result: unknown) {
    const options = (result as { configOptions?: unknown } | undefined)?.configOptions;
    if (!Array.isArray(options)) return;
    const model = (options as Array<{ category?: unknown; currentValue?: unknown }>).find((o) => o.category === "model");
    if (typeof model?.currentValue !== "string" || !model.currentValue) return;
    const name = this.opts.modelName ? this.opts.modelName(model.currentValue) : model.currentValue;
    if (name) this.state.model = name;
  }

  private update(u: Record<string, unknown>) {
    if (!this.prompting) return;
    const content = u.content as { type?: unknown; text?: unknown } | undefined;
    if (u.sessionUpdate === "agent_message_chunk" && typeof content?.text === "string") {
      // A notice the agent puts between messages (Qwen Code: a background subagent finished) is not
      // part of the answer; it ends the message before it.
      const meta = (u._meta ?? {}) as { qwenDiscreteMessage?: unknown; backgroundTask?: { toolUseId?: unknown; status?: unknown } };
      if (meta.backgroundTask || meta.qwenDiscreteMessage) {
        this.settle();
        const id = meta.backgroundTask?.toolUseId;
        if (typeof id === "string" && this.background.has(id)) endAgent(this.state, id, meta.backgroundTask?.status !== "failed", "");
        return;
      }
      // A message becomes a line once it is whole: its first piece alone would say nothing.
      this.state.draft = (this.state.draft ?? "") + content.text;
    }
    if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") this.tool(u);
  }

  /** A message the agent finished before a step: a line of its own. The answer is the text after the last step. */
  private settle() {
    const text = this.state.draft?.trim();
    this.state.draft = undefined;
    if (!text) return;
    this.message = text;
    (this.state.lines ??= []).push(text.slice(0, 2000));
  }

  /** A tool call starting or changing: the latest step, or a subagent starting or ending. */
  private tool(u: Record<string, unknown>) {
    const id = typeof u.toolCallId === "string" ? u.toolCallId : "";
    const isNew = u.sessionUpdate === "tool_call";
    if (isNew) {
      this.settle();
      this.message = undefined;
    }
    const call: AcpToolCall = { ...(this.calls.get(id) ?? {}) };
    if (typeof u.title === "string" && u.title) call.title = u.title;
    if (typeof u.kind === "string") call.kind = u.kind;
    if (typeof u.status === "string") call.status = u.status;
    if (u.rawInput && typeof u.rawInput === "object" && Object.keys(u.rawInput).length) call.rawInput = u.rawInput as Record<string, unknown>;
    if (u._meta && typeof u._meta === "object" && !("toolLifecycle" in u._meta)) call._meta = u._meta;
    if (id) this.calls.set(id, call);

    const sub = id ? this.opts.subagent?.(call) : undefined;
    if (sub) {
      const ended = call.status === "completed" || call.status === "failed";
      // Its purpose may come only with a later update (Qwen Code 0.x); it starts once it is known or the call ends.
      if (call.rawInput || ended) startAgent(this.state, id, sub.label, sub.purpose, { background: sub.background });
      if (this.opts.delegation) return this.delegate(id, call, u, sub, ended);
      if (!ended || this.background.has(id)) return;
      const answer = toolText(u.content);
      // A subagent launched in the background ends with its own notice, not with the call.
      if (sub.background || /^(Background|Async) agent launched/.test(answer)) this.background.add(id);
      else endAgent(this.state, id, call.status === "completed", answer);
      return;
    }
    if (isNew) this.latest = id;
    // A later update can say more than the first title (Qwen Code 0.x: "ToolSearch", then "ToolSearch: select:…").
    if (id !== this.latest || (!isNew && !u.title && !u.rawInput)) return;
    const line = this.opts.describe?.(call) ?? describe(call);
    if (line) step(this.state, line.slice(0, 2000));
  }

  /**
   * A subagent that runs in a session of its own. Started in the background, its tool call ends at once
   * and its steps come from its session's transcript until that session is finished; run in the
   * foreground, the transcript is read while it runs and the call ends with its answer.
   */
  private delegate(id: string, call: AcpToolCall, u: Record<string, unknown>, sub: AcpSubagent, ended: boolean) {
    const d = this.delegated.get(id) ?? { id, label: sub.label, ran: false, seen: new Set<string>(), answer: "" };
    this.delegated.set(id, d);
    if (!ended) return this.readDelegated();
    const output = textOf((u.rawOutput as { content?: unknown } | undefined)?.content) || toolText(u.content);
    const sessionId = /session_id="([\w-]+)"/.exec(output)?.[1];
    if (sessionId) d.sessionId = sessionId;
    if (call.status !== "failed" && sub.background) {
      this.background.add(id);
      return this.readDelegated();
    }
    endAgent(this.state, id, call.status === "completed", output);
    this.delegated.delete(id);
  }

  /** What the agent reports of the subagent sessions under this one: which run, and which are finished. */
  private delegation(snapshot: unknown) {
    const members = (snapshot as { members?: unknown } | undefined)?.members;
    if (!Array.isArray(members)) return;
    const unbound = [...this.delegated.values()].filter((d) => !d.sessionId);
    for (const m of members as Array<Record<string, unknown>>) {
      const sessionId = typeof m.sessionId === "string" ? m.sessionId : "";
      // Only the ones this session started itself in this turn; a subagent's own subagents are its steps.
      if (!sessionId || m.parentSessionId !== this.state.sessionId) continue;
      let d = [...this.delegated.values()].find((x) => x.sessionId === sessionId);
      if (!d) {
        if (typeof m.createdAtMs !== "number" || m.createdAtMs < this.startedAt) continue;
        d = unbound.shift();
        if (!d) continue;
        d.sessionId = sessionId;
      }
      const status = typeof m.status === "string" ? m.status : "";
      if (status === "running" || status === "waiting") d.ran = true;
      // A session counts as "completed" for a moment when it is created: one that never ran is not finished.
      else if (status && (d.ran || (typeof m.updatedAtMs === "number" && typeof m.createdAtMs === "number" && m.updatedAtMs > m.createdAtMs))) d.ended = status;
    }
  }

  /** Reads the transcripts of the subagents that run in sessions of their own, every so often while any is open. */
  private readDelegated() {
    if (this.finished || this.delegationReading || this.delegationOff) return;
    if (!this.delegated.size) {
      if (this.delegationTimer) clearInterval(this.delegationTimer);
      this.delegationTimer = undefined;
      return;
    }
    this.delegationTimer ??= setInterval(() => this.readDelegated(), this.opts.delegationPollMs ?? 1500).unref();
    const open = [...this.delegated.values()].filter((d) => d.sessionId);
    if (!open.length) return;
    this.delegationReading = true;
    let left = open.length;
    for (const d of open) {
      this.request("mcode/session/delegation/transcript", { sessionId: this.state.sessionId, targetSessionId: d.sessionId, limit: 50 }, (m) => {
        if (--left === 0) this.delegationReading = false;
        if (m.error) {
          // An agent without the extension: its subagents end with their tool call or with the turn.
          this.delegationOff = true;
          if (this.delegationTimer) clearInterval(this.delegationTimer);
          this.delegationTimer = undefined;
          return;
        }
        if (!this.delegated.has(d.id)) return;
        this.transcript(d, (m.result as { updates?: unknown } | undefined)?.updates);
        if (!d.ended) return;
        endAgent(this.state, d.id, d.ended === "completed", d.answer);
        this.delegated.delete(d.id);
        this.background.delete(d.id);
      });
    }
  }

  /** What a subagent's session shows: its steps and messages, each once however often the transcript is read. */
  private transcript(d: Delegated, updates: unknown) {
    if (!Array.isArray(updates)) return;
    for (const u of updates as Array<Record<string, unknown>>) {
      if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        const callId = typeof u.toolCallId === "string" ? u.toolCallId : "";
        const key = `call:${callId}:${String(u.status ?? "")}`;
        if (!callId || d.seen.has(key)) continue;
        d.seen.add(key);
        const line = describe({ title: typeof u.title === "string" ? u.title : undefined, rawInput: u.rawInput as Record<string, unknown> | undefined });
        if (line) step(this.state, (u.status === "failed" ? `${line} (failed)` : line).slice(0, 2000), d.id);
      } else if (u.sessionUpdate === "agent_message_chunk") {
        const text = (u.content as { text?: unknown } | undefined)?.text;
        const key = `message:${String(u.messageId ?? "")}:${String(text)}`;
        if (typeof text !== "string" || !text.trim() || d.seen.has(key)) continue;
        d.seen.add(key);
        d.answer = text.trim();
        (this.state.agentNotes ??= []).push({ text: d.answer.slice(0, 2000), agent: { id: d.id, label: d.label } });
      }
    }
  }

  /** The agent's own requests: permissions are decided by the run's access; nothing else is offered. */
  private answer(m: Message) {
    if (m.method === "session/request_permission") {
      const params = (m.params ?? {}) as { options?: unknown; toolCall?: AcpPermissionCall & { toolCallId?: unknown } };
      const options = (params.options ?? []) as Array<{ optionId?: unknown; kind?: unknown }>;
      // A request may name only the tool call it is about (DeepSeek Harness): its title is the one the call was reported with.
      const id = params.toolCall?.toolCallId;
      const known = typeof id === "string" ? this.calls.get(id) : undefined;
      const toolCall = known && !params.toolCall?.title ? { ...known, ...params.toolCall } : params.toolCall;
      const allow = this.decide(toolCall);
      const pick = options.find((o) => o.kind === (allow ? "allow_once" : "reject_once"));
      const outcome = pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" };
      return this.send({ jsonrpc: "2.0", id: m.id, result: { outcome } });
    }
    this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `${m.method} is not offered by myrel-runner` } });
  }

  /** Whether to allow a step the agent asks about: Myrel's own tools, then the project's rules, then the run's access. */
  private decide(toolCall: AcpPermissionCall | undefined): boolean {
    const server = this.serverTool(toolCall);
    if (server?.server === MYREL_SERVER) return true;
    const rules = this.opts.rules;
    if (rules?.length && toolCall) {
      const asked = askedStep(toolCall, server);
      const ruled = asked ? decide(rules, asked, this.opts.cwd) : undefined;
      if (ruled) return ruled === "allow";
    }
    return this.opts.allow || !!server || this.inFolders(toolCall);
  }

  /**
   * Which of the run's MCP servers a requested tool belongs to, and the tool's name there, by its title
   * or the tool name in its `_meta` (Qwen Code names it in `_meta.toolName` on 0.x, `_meta.qwen.toolName` on 1.x).
   */
  private serverTool(toolCall: { title?: unknown; _meta?: unknown } | undefined): { server: string; name: string } | null {
    const { serverTools, mcpServers } = this.opts;
    if (!serverTools || !toolCall) return null;
    const meta = (toolCall._meta ?? {}) as Record<string, unknown>;
    const names = [toolCall.title, meta.toolName, ...Object.values(meta).map((v) => (v as { toolName?: unknown } | null)?.toolName)];
    for (const name of names) {
      if (typeof name !== "string") continue;
      for (const s of mcpServers) {
        const prefix = serverTools(s.name);
        if (name.startsWith(prefix)) return { server: s.name, name: name.slice(prefix.length).split(/\s/)[0] ?? "" };
      }
    }
    return null;
  }

  /** Whether a permission request only reads (or, where allowed, changes) files inside the run's folders. */
  private inFolders(toolCall: AcpPermissionCall | undefined): boolean {
    const { folders } = this.opts;
    if (!folders || !toolCall || !Array.isArray(toolCall.locations) || !toolCall.locations.length) return false;
    const reads = toolCall.kind === "read" || toolCall.kind === "search";
    const dirs = reads ? [...folders.read, ...folders.write] : toolCall.kind === "edit" ? folders.write : [];
    // Where a path really is (a symlink inside may point anywhere); a change never goes in a repository's git folder.
    return toolCall.locations.every((l) => {
      if (typeof l?.path !== "string" || !isAbsolute(l.path)) return false;
      const path = real(l.path);
      return dirs.some((d) => {
        const dir = real(d);
        return inside(dir, path) && (reads || !relative(dir, path).split(sep).includes(".git"));
      });
    });
  }

  private call(method: string, params: unknown, then: (result: unknown) => void) {
    this.request(method, params, (m) => (m.error ? this.fail(m.error.message || `${method} failed`) : then(m.result)));
  }

  private request(method: string, params: unknown, then: (m: Message) => void) {
    const id = ++this.nextId;
    this.pending.set(id, then);
    this.send({ jsonrpc: "2.0", id, method, params });
  }

  private fail(message: string) {
    this.state.failed = true;
    this.state.result = message;
    this.finish();
  }

  /** Ends the agent's stdin, which ends the ACP connection and the process. */
  private finish() {
    if (this.finished) return;
    this.finished = true;
    if (this.delegationTimer) clearInterval(this.delegationTimer);
    this.delegationTimer = undefined;
    // A subagent still running in its own session when the turn ends is shown as finished, with what it said last.
    for (const d of this.delegated.values()) endAgent(this.state, d.id, d.ended !== "failed" && d.ended !== "error", d.answer);
    this.delegated.clear();
    this.io.end();
  }

  private send(m: Message) {
    this.io.write(`${JSON.stringify(m)}\n`);
  }
}

/** A tool call as a permission request names it. */
type AcpPermissionCall = { title?: unknown; kind?: unknown; locations?: Array<{ path?: unknown }>; rawInput?: unknown; _meta?: unknown };

/** Myrel's own MCP server (clis.ts MYREL_MCP_SERVER), which no rule may name. */
const MYREL_SERVER = "myrel";

/** A permission request as a step the project's rules can decide, or null when it names too little. */
function askedStep(call: AcpPermissionCall, server: { server: string; name: string } | null): AskedStep | null {
  if (server) return { tool: "mcp", server: server.server, name: server.name };
  const input = (call.rawInput ?? {}) as Record<string, unknown>;
  const paths = (Array.isArray(call.locations) ? call.locations : []).map((l) => l?.path).filter((p): p is string => typeof p === "string");
  switch (call.kind) {
    case "execute": {
      const command = Array.isArray(input.command) ? input.command.join(" ") : input.command;
      return typeof command === "string" && command ? { tool: "bash", command } : null;
    }
    case "edit":
    case "delete":
    case "move":
      return paths.length ? { tool: "edit", paths } : null;
    case "read":
    case "search":
      return paths.length ? { tool: "read", paths } : null;
    case "fetch":
      return typeof input.url === "string" ? { tool: "web", url: input.url } : null;
    default:
      return null;
  }
}

/** Whether `path` is `dir` or lies inside it. */
/** A path with its symlinks resolved, as far as it exists (a file about to be made does not yet). */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : resolve(real(parent), basename(path));
  }
}

function inside(dir: string, path: string): boolean {
  if (!isAbsolute(path)) return false;
  const rel = relative(resolve(dir), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** A session config option as session/new lists it, with the choices it offers. */
export type AcpConfigOption = {
  id?: unknown;
  category?: unknown;
  currentValue?: unknown;
  /** Its choices, or groups of them (each with a name and its own `options`). */
  options?: Array<{ value?: unknown; name?: unknown; _meta?: unknown; group?: unknown; options?: unknown }>;
};

/**
 * The config options an ACP agent offers a new session (its models, among others), read by opening a
 * session with no MCP servers in the temporary folder and closing it before any prompt: nothing is
 * spent. Undefined when the agent does not answer within `timeout`.
 */
export function acpSessionOptions(bin: string, args: string[], timeout = 30_000): Promise<AcpConfigOption[] | undefined> {
  return new Promise((done) => {
    let settled = false;
    const child = spawn(bin, args, { cwd: tmpdir(), env: childEnv(), stdio: ["pipe", "pipe", "ignore"], shell: process.platform === "win32", windowsHide: true });
    const finish = (options: AcpConfigOption[] | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      setTimeout(() => child.kill(), 2_000).unref();
      done(options);
    };
    const timer = setTimeout(() => finish(undefined), timeout);
    const send = (m: Message) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.on("error", () => finish(undefined));
    child.on("exit", () => finish(undefined));
    child.stdin.on("error", () => {});
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let m: Message;
        try {
          m = JSON.parse(line) as Message;
        } catch {
          continue;
        }
        if (m.id === 1) {
          if (m.error) return finish(undefined);
          send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: tmpdir(), mcpServers: [] } });
        } else if (m.id === 2) {
          const result = (m.result ?? {}) as { sessionId?: unknown; configOptions?: unknown };
          const options = Array.isArray(result.configOptions) ? (result.configOptions as AcpConfigOption[]) : undefined;
          if (typeof result.sessionId === "string") send({ jsonrpc: "2.0", id: 3, method: "session/close", params: { sessionId: result.sessionId } });
          finish(m.error ? undefined : options);
        } else if (m.method && m.id !== undefined) {
          send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `${m.method} is not offered by myrel-runner` } });
        }
      }
    });
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } });
  });
}

/** A tool call's line: its title, with its main argument when the title is only the tool's name. */
function describe(call: AcpToolCall): string | undefined {
  const title = call.title?.trim();
  const input = call.rawInput ?? {};
  const detail = [input.command, input.file_path, input.absolute_path, input.path, input.pattern, input.query, input.url, input.description].find(
    (v): v is string => typeof v === "string" && !!v.trim(),
  );
  if (title && /^[\w.-]+$/.test(title) && detail) return `${title}: ${detail.trim().split("\n")[0]}`;
  return title;
}

/** A turn's usage as the agent reports it: its reasoning tokens count as output. */
function turnUsage(usage: Record<string, unknown>): AcpUsage {
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v) : 0);
  return { inputTokens: n(usage.inputTokens), outputTokens: n(usage.outputTokens) + n(usage.thoughtTokens) };
}

/** The text of a tool call's content blocks. */
function toolText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { content?: { type?: unknown; text?: unknown } }) => (c?.content?.type === "text" && typeof c.content.text === "string" ? c.content.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** The text of a tool call's output, which MiniMax Code puts in `rawOutput.content`. */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { type?: unknown; text?: unknown }) => (c?.type === "text" && typeof c.text === "string" ? c.text : ""))
    .filter(Boolean)
    .join("\n");
}

import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { CLI_NAMES, type CliId, type CliLimits, type RunnerToServer, type ServerToRunner, type TaskGithub } from "@myrel/protocol";
import { type AcpMcpServer, AcpTurn } from "./acp";
import { type AppServerAsk, type AppServerAskInput, AppServerTurn, type AppServerTurnOptions, approveAccess, askConnectorQuestion } from "./app-server";
import { checkpointTurn } from "./checkpoints";
import { copyClaudeSession } from "./claude-sessions";
import { signInNotes } from "./connector-login";
import { ClaudeStreamTurn } from "./claude-stream";
import { accountEnv, signInHint } from "./accounts";
import { ADAPTERS, type ClaudeSessionTotals, type CliAdapter, hasAppServer, hasStreamInput, modelFlags, type ParseState, safeModel } from "./clis";
import { rulesNote } from "./permissions";
import { childEnv, type RunnerConfig, type SessionStore, type StoredSession } from "./config";
import { GitCredentials, threadTrailerEnv } from "./github";
import { sandboxed, sandboxNote } from "./sandbox";
import { downloadSkills, type RunSkills } from "./skills";
import { installShim } from "./ssh-shim";
import { listWorktrees, threadWorktree, type Worktree } from "./worktrees";

type TaskStart = Extract<ServerToRunner, { type: "task.start" }>;
type Send = (frame: RunnerToServer) => void;

/** The CLIs whose sessions a thread's next turn continues. */
const RESUMES = new Set<CliId>(["claude", "codex", "antigravity", "opencode", "hermes", "cursor", "muse", "kimi", "qwen", "minimax", "dsh"]);
/** Results are cut to fit the protocol's limit. */
const MAX_RESULT = 90_000;
/** How long a CLI may write nothing before its task is stopped as stuck. */
export const IDLE_MS = 60 * 60 * 1000;
/** At most one progress frame per this many ms. */
const PROGRESS_EVERY_MS = 1000;
/** The wait before starting Claude Code once more when it could not connect to Myrel's tools. */
const MCP_RETRY_MS = 5000;
/**
 * How long a CLI whose turn is over (ParseState.turnOver) may take to exit before the runner ends it.
 * Claude Code stays open after its final answer while commands it started in the background run (a dev
 * server for a browser check), which kept the thread working with its answer unseen until someone
 * pressed Stop. Ending it stops those commands too, the same way Claude Code's own exit would.
 */
export const EXIT_GRACE_MS = 15_000;

export type TaskRunnerOptions = {
  config: () => RunnerConfig;
  sessions: SessionStore;
  /** Called whenever a task starts or ends, e.g. to tell `myrel-runner update` what is running. */
  onChange?: (running: string[]) => void;
  /**
   * Stop a task whose CLI wrote nothing for this long, as stuck. Default 60 minutes. A CLI that keeps
   * working runs for as long as it needs (İsmail, 2026-11-16).
   */
  idleMs?: number;
  /** For tests: replaces child_process.spawn. */
  spawn?: typeof spawn;
  log?: (line: string) => void;
  /** The subscription limits a CLI reported during or after a run, with the login it ran with (task.start's `account`). */
  onLimits?: (cli: CliId, limits: CliLimits, account?: string) => void;
  /** This runner's version, which it gives the CLIs that ask (Codex's app server). */
  version?: string;
  /** For tests: the wait before trying again when Claude Code started without Myrel's tools. Default MCP_RETRY_MS. */
  mcpRetryMs?: number;
  /** For tests: how long a CLI whose turn is over may stay open. Default EXIT_GRACE_MS. */
  exitGraceMs?: number;
};

/** Runs tasks the server sends, one CLI process per task, in shared folders only. */
export class TaskRunner {
  private readonly running = new Map<string, ChildProcess>();
  /** The CLI each task runs (kept after it ends; only running tasks are looked up). */
  private readonly clis = new Map<string, CliId>();
  /** Running tasks' turns that take new messages mid-turn and stop by interrupting (Codex's app server, Claude Code's streaming input). */
  private readonly turns = new Map<string, Pick<AppServerTurn, "steer" | "interrupt">>();
  /** The worktree each running task works in. */
  private readonly worktrees = new Map<string, string>();
  /** Tasks the server asked to stop. */
  private readonly cancelled = new Set<string>();
  /** Tasks stopped because this runner shuts down: the server continues them after it restarts. */
  private readonly interrupted = new Set<string>();
  /** The GitHub tokens lent to running tasks' git. */
  private readonly git = new GitCredentials();
  private send: Send = () => {};

  constructor(private readonly opts: TaskRunnerOptions) {}

  /** Where results go. Swapped on reconnect, so a task that outlives a connection still reports. */
  setSender(send: Send) {
    this.send = send;
  }

  runningIds(): string[] {
    return [...this.running.keys()];
  }

  /** How many tasks run with this CLI right now. */
  runningWith(cli: CliId): number {
    return this.runningIds().filter((id) => this.clis.get(id) === cli).length;
  }

  /** Whether a task is running in this worktree right now. */
  inUse(w: Worktree): boolean {
    return [...this.worktrees.values()].includes(w.path);
  }

  async start(task: TaskStart): Promise<void> {
    const fail = (result: string) => this.send({ type: "task.done", taskId: task.taskId, ok: false, result });
    const config = this.opts.config();
    const folder = await sharedFolder(config, task.folder);
    if (!folder) return fail(`The folder ${task.folder} is not shared on this computer. Run \`myrel-runner share\` in it.`);
    // The login the CLI runs with: its own, or another the person added (Claude Code's config folder).
    const login = accountEnv(config, task.cli, task.account);
    if ("error" in login) return fail(login.error);
    if (task.coordinator) return this.startCoordinator(task, task.coordinator.system, login);

    // Read-only tasks change nothing, so they can share the folder. A project whose threads work in its
    // folder itself (its setting, task.worktree false) shares it too; Myrel then runs one of its turns at a time.
    let isolated: Awaited<ReturnType<typeof threadWorktree>> = null;
    if (config.worktrees !== false && task.worktree !== false && config.access !== "read") {
      try {
        isolated = await threadWorktree(folder, task.threadId);
      } catch (err) {
        return fail(
          `Could not make a git worktree for this thread in ${folder}: ${errorLine(err)}\nTo run tasks in the folder itself instead, run \`myrel-runner worktrees off\`.`,
        );
      }
    }
    const cwd = isolated?.cwd ?? folder;
    const log = this.opts.log ?? (() => {});

    // The project's other folders, each only when it is shared too; the main one when a worktree is the cwd.
    const dirs: string[] = cwd === folder ? [] : [folder];
    for (const requested of task.folders ?? []) {
      const other = await sharedFolder(config, requested);
      if (!other) log(`  skipping ${requested}: not shared on this computer`);
      else if (other !== cwd && !dirs.includes(other)) dirs.push(other);
    }

    const adapter = ADAPTERS[task.cli];
    const appServerAvailable = !!adapter.appServer && (await hasAppServer(adapter.bin));
    if (task.cli === "codex" && config.access === "auto" && !appServerAvailable) {
      return fail("Codex auto access needs its app server for Approve for me. Update Codex and unset MYREL_CODEX_EXEC, or choose edit access for codex exec.");
    }
    // Claude Code asks the person through Myrel before stepping outside those folders.
    const asks = !!task.agent && task.cli === "claude";
    // A CLI session belongs to the folder it ran in, so a new worktree (or the folder itself, after one) starts a new one.
    const stored = RESUMES.has(task.cli) && !isolated?.created ? await this.opts.sessions.get(task.threadId, task.cli, task.account) : undefined;
    let session = stored && (await ranIn(stored, cwd, isolated ? null : { folder, threadId: task.threadId })) ? stored : undefined;
    // A thread made from the person's own session starts with a copy of it, which gets the whole prompt.
    if (!session && task.session && task.cli === "claude") {
      try {
        session = { id: await copyClaudeSession({ id: task.session.id, folder, cwd, configDir: login.CLAUDE_CONFIG_DIR }), cwd };
        log("  continuing a copy of a Claude Code session started here");
      } catch (err) {
        // Only the first turn needs it: a later one here has the thread itself to go on from.
        if (!task.agent?.resume) return fail(`Could not continue the Claude Code session this thread was made from: ${errorLine(err)}.`);
        log(`  the Claude Code session this thread was made from is gone (${errorLine(err)}); starting a new one`);
      }
    }
    // A session that saw the thread's last turn already holds the thread: it only needs what is new.
    const short = session && task.agent?.resume && session.task === task.agent.resume.after ? task.agent.resume.prompt : undefined;
    log(`▶ ${adapter.id}${task.account ? `@${task.account}` : ""} in ${cwd}: ${task.prompt.split("\n")[0]!.slice(0, 80)}`);

    // As the thread's agent, the CLI reaches the thread's MCP endpoint on this runner's server.
    let agentDir: string | undefined;
    let agent: { args: string[]; env?: Record<string, string>; mcpServers?: AcpMcpServer[] } = { args: [] };
    let skills: RunSkills | null = null;
    let ask: AppServerAsk | undefined;
    let askInput: AppServerAskInput | undefined;
    if (task.agent && config.server) {
      agentDir = await mkdtemp(join(tmpdir(), "myrel-agent-"));
      const origin = config.server.replace(/\/$/, "");
      ask = approveAccess(`${origin}${task.agent.mcpPath}`, task.agent.token);
      askInput = askConnectorQuestion(`${origin}${task.agent.mcpPath}`, task.agent.token);
      const connectors = (task.agent.connectors ?? []).map((c) =>
        c.transport === "http"
          ? { transport: c.transport, name: c.name, url: `${origin}${c.path}` }
          : { transport: c.transport, name: c.name, command: c.command, args: c.args, env: c.env },
      );
      // A command whose CLI is not signed in here fails to start, out of sight: say so in the thread.
      void signInNotes(task.agent.connectors ?? []).then(
        (notes) => notes.forEach((text) => this.send({ type: "task.note", taskId: task.taskId, text })),
        () => {},
      );
      skills = task.agent.skills ? await downloadSkills(`${origin}${task.agent.skills.path}`, task.agent.token, agentDir) : null;
      agent = await adapter.agent({
        url: `${origin}${task.agent.mcpPath}`,
        token: task.agent.token,
        dir: agentDir,
        connectors,
        asks,
        access: config.access,
        dirs,
        ...(task.reviewModel && { reviewModel: task.reviewModel }),
        ...(task.rules && { rules: task.rules }),
        ...(skills && { skills: { plugin: skills.plugin, dir: skills.skills } }),
        cwd,
      });
    }
    const cleanup = () => (agentDir ? rm(agentDir, { recursive: true, force: true }).catch(() => {}) : Promise.resolve());

    // Tells Myrel where the work is, since it is not in the shared folder itself.
    const where = isolated
      ? `\n\n(myrel-runner: worked on branch ${isolated.worktree.branch} in ${isolated.cwd}, a git worktree of ${folder}.)`
      : "";
    if (isolated) this.worktrees.set(task.taskId, isolated.worktree.path);
    // The worktree as it is before the agent's turn, so the person can put its files back later.
    if (isolated && task.agent) {
      const commit = await checkpointTurn(isolated.worktree.path, task.threadId, task.taskId);
      if (commit) this.send({ type: "task.checkpoint", taskId: task.taskId, commit });
      else log("  could not save a checkpoint of the worktree before this turn");
    }
    // Where the CLI works without asking, so Myrel only asks about what is really outside.
    if (task.agent) this.send({ type: "task.folders", taskId: task.taskId, folders: [cwd, ...dirs] });
    // The project's permission rules this CLI cannot apply, said once in the turn's log.
    const ruled = task.rules?.length && task.agent ? rulesNote(task.cli, CLI_NAMES[task.cli], task.rules) : null;
    if (ruled) this.send({ type: "task.note", taskId: task.taskId, text: ruled });
    // What this access level cannot hold the CLI to, said once too.
    const limited = task.agent ? adapter.accessNote?.(config.access, cwd) : undefined;
    if (limited) this.send({ type: "task.note", taskId: task.taskId, text: limited });

    // A session that cannot be resumed (deleted, or from another CLI version) fails before any
    // output: the turn then starts a new session with the whole thread.
    // Git clones and pushes the project's repositories with the turn's GitHub token, lent only for this run.
    let env: Record<string, string> = { ...login, ...agent.env, ...adapter.env?.(config.access), ...(task.github && (await this.git.lend(task.taskId, task.github))) };
    // Each commit of the run names the thread that made it (a Myrel-Thread trailer).
    if (task.threadUrl) {
      const trailer = await threadTrailerEnv(task.threadUrl, env.GIT_CONFIG_PARAMETERS ?? process.env.GIT_CONFIG_PARAMETERS).catch((err: unknown) => {
        log(`  could not set up the thread's commit trailer: ${errorLine(err)}`);
        return {};
      });
      env = { ...env, ...trailer };
    }
    // The agent's ssh goes through Myrel's ssh_run (a card, the project's servers, Myrel's keys).
    if (task.agent && agentDir && config.server) {
      const shim = await installShim(agentDir, { url: `${config.server.replace(/\/$/, "")}${task.agent.mcpPath}`, token: task.agent.token }).catch((err: unknown) => {
        log(`  could not put Myrel's ssh on PATH: ${errorLine(err)}`);
        return {};
      });
      env = { ...env, ...shim };
    }
    try {
      // Codex runs as its app server where it has one, which can ask the person about a step.
      const appServer = appServerAvailable ? { ...adapter.appServer!({ access: config.access, dirs, asks: !!ask }), ask, askInput } : undefined;
      if (appServer) log("  as its app server");
      // Claude Code keeps its stdin open while the turn runs, so new messages can go in mid-turn.
      const stream = !!adapter.streamInput && (await hasStreamInput(adapter.bin));
      const run = { cwd, adapter, agent, env, dirs, asks: asks && !!agentDir, skills, where, cleanup, appServer, stream, totals: session?.totals };
      const retry = await this.attempt(task, run, session?.id, short ?? task.prompt);
      if (retry) {
        log(`  could not resume the ${adapter.id} session; starting a new one`);
        await this.attempt(task, run, undefined, task.prompt);
      }
    } finally {
      this.git.end(task.taskId);
    }
  }

  /**
   * One turn of the project's coordinator (task.start's `coordinator`). Every member's message starts
   * one on this computer, so the CLI gets none of its built-in tools whatever this computer's access
   * level, an empty folder of its own to work in, and no session, connectors, skills, GitHub token or
   * other folders: only Myrel's coordinator tools.
   */
  private async startCoordinator(task: TaskStart, system: string, login: Record<string, string>): Promise<void> {
    const fail = (result: string) => this.send({ type: "task.done", taskId: task.taskId, ok: false, result });
    const config = this.opts.config();
    const adapter = ADAPTERS[task.cli];
    if (!task.agent || !config.server) return fail("A coordinator turn needs Myrel's coordinator endpoint.");
    if (!adapter.coordinator) return fail(`${adapter.bin} cannot work as the coordinator: it cannot run without its own tools.`);
    // The config files (they hold the turn's token) stay outside the folder the CLI works in.
    const dir = await mkdtemp(join(tmpdir(), "myrel-coordinator-"));
    const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});
    try {
      const cwd = join(dir, "work");
      await mkdir(cwd);
      const url = `${config.server.replace(/\/$/, "")}${task.agent.mcpPath}`;
      const run = await adapter.coordinator({ url, token: task.agent.token, dir, system });
      if (!run) {
        await cleanup();
        return fail(`This computer's ${adapter.bin} is too old to work as the coordinator, which needs it without its own tools. Update it.`);
      }
      (this.opts.log ?? (() => {}))(`▶ ${adapter.id}${task.account ? `@${task.account}` : ""} as the coordinator`);
      const env = { ...login, ...run.env };
      await this.attempt(task, { cwd, adapter, agent: { args: [] }, env, dirs: [], asks: false, skills: null, where: "", cleanup, fixed: run.args }, undefined, task.prompt);
    } catch (err) {
      await cleanup();
      fail(`Could not start ${adapter.bin} as the coordinator: ${errorLine(err)}`);
    }
  }

  /**
   * People's new messages for a running task, mid-turn ("task.steer"): true once its CLI took them.
   * Only Codex's app server and Claude Code's streaming input take them; for other CLIs they reach the
   * agent with its next Myrel tool call.
   */
  async steer(taskId: string, text: string): Promise<boolean> {
    return (await this.turns.get(taskId)?.steer(text)) ?? false;
  }

  /** A running task's new GitHub token ("task.github"). */
  renewGithub(taskId: string, github: TaskGithub) {
    this.git.renew(taskId, github);
  }

  /** One run of the CLI. True when a resumed session failed before any output, so the caller can start a new one. */
  private async attempt(
    task: TaskStart,
    run: {
      cwd: string;
      adapter: CliAdapter;
      agent: { args: string[]; env?: Record<string, string>; mcpServers?: AcpMcpServer[] };
      /** The CLI's environment variables besides the runner's own. */
      env?: Record<string, string>;
      dirs: string[];
      asks: boolean;
      skills: RunSkills | null;
      where: string;
      cleanup: () => Promise<unknown>;
      /** How to run the CLI as Codex's app server, instead of args(). */
      appServer?: Pick<AppServerTurnOptions, "sandbox" | "approvalPolicy" | "approvalsReviewer" | "config" | "ask" | "askInput">;
      /** Claude Code's streaming input instead of a prompt on a stdin that ends at once. */
      stream?: boolean;
      /** What Claude Code's session had added up to before this run, when it resumes one (see claudeModelMs). */
      totals?: ClaudeSessionTotals;
      /** A coordinator turn's whole command line (CliAdapter.coordinator), instead of args(): it keeps no session either. */
      fixed?: string[];
      /** Set on the run started again because the first could not connect to Myrel's tools (ParseState.mcpDown). */
      again?: boolean;
    },
    resume: string | undefined,
    prompt: string,
  ): Promise<boolean> {
    const config = this.opts.config();
    const log = this.opts.log ?? (() => {});
    const { cwd, adapter, agent, dirs, skills, where, cleanup } = run;
    // The prompt lists the skills; only the runner knows where they are on this computer.
    const withSkills = skills ? `${prompt}\n\nSkills folder for this run: ${skills.skills}` : prompt;
    // A sandbox AppArmor blocks fails every command; the agent is told why, and the fix, instead of retrying.
    const blocked = !run.fixed && sandboxed(adapter.id, config.access) ? await sandboxNote(adapter.id).catch(() => null) : null;
    const text = blocked ? `${withSkills}\n\n${blocked}` : withSkills;
    const input = adapter.input ? adapter.input(text, config.access) : text;
    // A CLI that reads the prompt only from a file gets a private one, deleted when the run ends.
    const promptDir = adapter.promptFile ? await mkdtemp(join(tmpdir(), "myrel-prompt-")) : undefined;
    const promptFile = promptDir ? join(promptDir, "prompt.md") : undefined;
    if (promptFile) await writeFile(promptFile, input, { mode: 0o600 });
    // The app server takes the model in the session; its flags are agent()'s config overrides.
    const extra = [...(run.appServer ? [] : modelFlags(adapter, task.model)), ...agent.args];
    const args = run.fixed
      ? [...run.fixed, ...modelFlags(adapter, task.model)]
      : run.appServer
        ? ["app-server", ...agent.args]
        : adapter.args({ access: config.access, resume, extra, dirs, asks: run.asks, promptFile, stream: run.stream });
    // A coordinator turn starts afresh each time: nothing to continue next turn.
    const keepsSession = !run.fixed && RESUMES.has(task.cli);
    const child = (this.opts.spawn ?? spawn)(adapter.bin, args, {
      cwd,
      // A runner started in a terminal has that terminal's PWD, and opencode works in PWD rather than its cwd.
      env: childEnv({ ...run.env, ...(process.platform !== "win32" && { PWD: cwd }) }),
      stdio: ["pipe", "pipe", "pipe"],
      // Windows CLIs are .cmd shims. Only fixed flags are on the command line; the prompt goes on stdin.
      shell: process.platform === "win32",
    });
    if (promptDir) {
      const removePrompt = () => void rm(promptDir, { recursive: true, force: true }).catch(() => {});
      child.once("close", removePrompt);
      child.once("error", removePrompt);
    }
    this.running.set(task.taskId, child);
    this.clis.set(task.taskId, task.cli);
    this.opts.onChange?.(this.runningIds());

    // Stuck, not slow: only a CLI that writes nothing for this long is stopped; each output starts it again.
    const idleMs = this.opts.idleMs ?? IDLE_MS;
    let idled = false;
    const idle = setTimeout(() => {
      idled = true;
      child.kill("SIGTERM");
      setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 5000).unref();
    }, idleMs);

    // The session is saved anew without its totals while the run goes on, so one cut off leaves none behind.
    const state: ParseState = { claudeSession: resume ? run.totals : { apiMs: 0, output: 0, fresh: true } };
    let stdout = "";
    let stderr = "";
    let buffered = "";
    let lastProgress = 0;
    let sentProgress: string | undefined;
    let sentUsage = "";
    let sentLimits: CliLimits | undefined;
    let savedSession: string | undefined;
    let stoppedForMcp = false;
    // Its turn over, the CLI did not exit: ended by the runner, as finished (see EXIT_GRACE_MS).
    let lingering: NodeJS.Timeout | undefined;
    let lingered = false;
    const reportLimits = (limits: CliLimits | undefined) => {
      if (!limits || limits === sentLimits) return;
      sentLimits = limits;
      this.opts.onLimits?.(task.cli, limits, task.account);
    };
    /** The CLI's usage so far, for the server to show under the agent's replies. */
    const usage = () => (state.usage ? { ...state.usage, ...(state.model && { model: state.model.slice(0, 200) }) } : undefined);
    const flushProgress = () => {
      // A message the agent finished between two steps is a line of its own, never skipped for the
      // step after it (ACP agents, whose messages arrive in pieces).
      for (const text of state.lines?.splice(0) ?? []) this.send({ type: "task.progress", taskId: task.taskId, text });
      // A subagent starting or ending is a line of its own, never skipped for a later step; it goes
      // first, since the latest step comes after it.
      for (const note of state.agentNotes?.splice(0) ?? []) {
        this.send({ type: "task.progress", taskId: task.taskId, text: note.text, agent: note.agent, ...(note.ms !== undefined && { ms: note.ms }) });
      }
      // The CLI compacting its context: no text, so a server that does not know it skips the frame.
      for (const compacted of state.compactions?.splice(0) ?? []) this.send({ type: "task.progress", taskId: task.taskId, text: "", compacted });
      const u = usage();
      const usageKey = u ? JSON.stringify(u) : "";
      const textChanged = !!state.progress && state.progress !== sentProgress;
      if (textChanged || usageKey !== sentUsage) {
        sentProgress = state.progress;
        sentUsage = usageKey;
        lastProgress = Date.now();
        // Unchanged text goes as empty, so the server does not log the same step twice.
        const agent = textChanged && state.progressAgent;
        this.send({ type: "task.progress", taskId: task.taskId, text: textChanged ? state.progress! : "", ...(u && { usage: u }), ...(agent && { agent }) });
      }
    };

    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      idle.refresh();
      if (stdout.length < 4 * MAX_RESULT) stdout += chunk;
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop()!;
      for (const line of lines) adapter.line(line.trim(), state);
      // Without Myrel's tools the agent would work unseen and fail at its first step: stopped before it.
      if (state.mcpDown && task.agent) {
        if (!stoppedForMcp) {
          stoppedForMcp = true;
          child.kill("SIGTERM");
          setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), 5000).unref();
        }
        return;
      }
      reportLimits(state.limits);
      if (state.turnOver && !lingering && !lingered) {
        lingering = setTimeout(() => {
          lingered = true;
          log(`  ${adapter.bin} answered but did not exit (commands it started in the background still run); ending it`);
          child.kill("SIGTERM");
          setTimeout(() => child.exitCode === null && child.signalCode === null && child.kill("SIGKILL"), 5000).unref();
        }, this.opts.exitGraceMs ?? EXIT_GRACE_MS);
      } else if (!state.turnOver && lingering) {
        clearTimeout(lingering);
        lingering = undefined;
      }
      // Saved as soon as the CLI names it, not only at the end: a run stopped midway (the runner
      // restarting for an update) is then continued in the same session instead of a new one.
      if (state.sessionId && state.sessionId !== savedSession && keepsSession) {
        savedSession = state.sessionId;
        void this.opts.sessions.set(task.threadId, task.cli, { id: state.sessionId, task: task.taskId, cwd }, task.account).catch(() => {});
      }
      // New usage goes at once, so a reply the agent sends right after can count it.
      const u = usage();
      if (Date.now() - lastProgress >= PROGRESS_EVERY_MS || (u && JSON.stringify(u) !== sentUsage) || state.agentNotes?.length || state.lines?.length || state.compactions?.length) flushProgress();
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => {
      idle.refresh();
      if (stderr.length < 20_000) stderr += chunk;
    });
    child.stdin!.on("error", () => {}); // the CLI may exit before reading all of stdin
    if (adapter.acp) {
      // An ACP agent gets the prompt in a session; the turn ends its stdin once the prompt is answered.
      const io = { write: (line: string) => void child.stdin!.write(line), end: () => child.stdin!.end() };
      // An agent whose session takes no other folders may still read them and the skills, and change the
      // other folders when the run may change files at all.
      const writable = config.access === "read" ? [] : dirs;
      const folders = adapter.acpFolders ? { read: [...(skills ? [skills.skills] : []), ...(config.access === "read" ? dirs : [])], write: writable } : undefined;
      const session = {
        cwd,
        prompt: input,
        mcpServers: agent.mcpServers ?? [],
        resume,
        dirs,
        folders,
        ...(task.rules && task.agent && { rules: task.rules }),
        ...adapter.acp(config.access, safeModel(task.model)),
      };
      state.acp = new AcpTurn(io, session, state);
      state.acp.start();
    } else if (run.appServer) {
      const io = { write: (line: string) => void child.stdin!.write(line), end: () => child.stdin!.end() };
      const options = { cwd, prompt: input, resume, model: safeModel(task.model), clientVersion: this.opts.version ?? "0", ...run.appServer };
      state.appServer = new AppServerTurn(io, options, state);
      this.turns.set(task.taskId, state.appServer);
      state.appServer.start();
    } else if (run.stream) {
      const io = { write: (line: string) => void child.stdin!.write(line), end: () => child.stdin!.end() };
      state.claudeStream = new ClaudeStreamTurn(io, input);
      this.turns.set(task.taskId, state.claudeStream);
      state.claudeStream.start();
    } else child.stdin!.end(promptFile ? "" : input);


    return await new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean, result: string) => {
        if (done) return;
        done = true;
        clearTimeout(idle);
        clearTimeout(lingering);
        void cleanup();
        this.running.delete(task.taskId);
        this.clis.delete(task.taskId);
        this.turns.delete(task.taskId);
        this.worktrees.delete(task.taskId);
        this.opts.onChange?.(this.runningIds());
        // The next runner reports it as interrupted; a failure sent now would end the turn instead.
        if (this.interrupted.delete(task.taskId)) {
          log(`■ ${adapter.id} task interrupted; it continues after the runner restarts`);
          return resolve(false);
        }
        if (this.cancelled.delete(task.taskId)) {
          log(`■ ${adapter.id} task stopped`);
          this.send({ type: "task.done", taskId: task.taskId, ok: false, cancelled: true, result: "Stopped from Myrel." });
          return resolve(false);
        }
        log(`${ok ? "✓" : "✗"} ${adapter.id} task finished`);
        const u = usage();
        this.send({
          type: "task.done",
          taskId: task.taskId,
          ok,
          result: result.slice(0, MAX_RESULT - where.length) + where,
          ...(u && { usage: u }),
        });
        resolve(false);
      };
      child.on("error", (err: NodeJS.ErrnoException) => {
        finish(
          false,
          err.code === "ENOENT"
            ? `${adapter.bin} is not installed on this computer, or not on PATH for myrel-runner.`
            : `Could not start ${adapter.bin}: ${err.message}`,
        );
      });
      // Claude Code started without Myrel's tools and was stopped (see ParseState.mcpDown): a server slow
      // for a moment or a connection that dropped, so it starts once more after a pause, in the same session.
      let startingAgain = false;
      const startAgain = async () => {
        if (startingAgain || done) return;
        startingAgain = true;
        clearTimeout(idle);
        clearTimeout(lingering);
        // New messages wait for the next run, which gets them with its first call to Myrel.
        this.turns.delete(task.taskId);
        const why = await this.mcpProbe(task);
        if (run.again) return finish(false, mcpDownMessage(adapter.bin, state.mcpDown!, why));
        log(`  ${adapter.bin} could not connect to Myrel's tools (${state.mcpDown}${why ? `; ${why}` : ""}); starting it again`);
        await new Promise((r) => setTimeout(r, this.opts.mcpRetryMs ?? MCP_RETRY_MS));
        // Stopped from Myrel, or the runner shutting down, meanwhile: finish says which.
        if (this.cancelled.has(task.taskId) || this.interrupted.has(task.taskId)) return finish(false, "");
        done = true;
        resolve(await this.attempt(task, { ...run, again: true }, resume, prompt));
      };
      // A stopped CLI can leave children holding its output open, so "close" may come late.
      child.on("exit", () => {
        if (this.cancelled.has(task.taskId) || this.interrupted.has(task.taskId)) finish(false, "");
        else if (stoppedForMcp) void startAgain();
        else if (idled) finish(false, idleMessage(adapter.bin, idleMs));
      });
      child.on("close", async (code, signal) => {
        if (stoppedForMcp) return;
        if (buffered.trim()) adapter.line(buffered.trim(), state);
        adapter.end?.(stdout, state);
        reportLimits(state.limits ?? (await adapter.limits?.(state).catch(() => undefined)));
        clearTimeout(lingering);
        const ok = (code === 0 || (code === 1 && !!state.completed) || lingered) && !state.failed && !idled;
        if (resume && !ok && !idled && !state.usage && !state.progress && !this.cancelled.has(task.taskId)) {
          done = true;
          clearTimeout(idle);
          this.running.delete(task.taskId);
          this.clis.delete(task.taskId);
          this.turns.delete(task.taskId);
          // Stopping now: the new session would only be killed too.
          if (this.interrupted.has(task.taskId)) {
            this.interrupted.delete(task.taskId);
            this.worktrees.delete(task.taskId);
            this.opts.onChange?.(this.runningIds());
            void cleanup();
            return resolve(false);
          }
          return resolve(true);
        }
        // The session now holds this turn too, so the next one can continue it with only what is new.
        if (state.sessionId && keepsSession) {
          await this.opts.sessions.set(task.threadId, task.cli, { id: state.sessionId, task: task.taskId, cwd, ...(state.claudeTotals && { totals: state.claudeTotals }) }, task.account).catch(() => {});
        }
        const result = idled
          ? idleMessage(adapter.bin, idleMs)
          : (state.result ?? (ok ? stdout.trim() : exitMessage(adapter.bin, code, signal, state.error ?? (stderr.trim() || stdout.trim()))));
        finish(ok, (ok ? result : signInHint(config, task.cli, task.account, result)) || "(no output)");
      });
    });
  }

  /** Stops one task, as asked from Myrel. Its "task.done" says it was cancelled. */
  cancel(taskId: string) {
    const child = this.running.get(taskId);
    if (!child) return;
    this.cancelled.add(taskId);
    // An app server or streaming turn is interrupted first, which ends it with its session whole; killed if it does not end.
    const graceMs = this.turns.get(taskId)?.interrupt() ? 5000 : 0;
    const kill = () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 5000).unref();
    };
    if (graceMs) setTimeout(kill, graceMs).unref();
    else kill();
  }

  /**
   * Stops every running task as this runner shuts down (an update, a restart) and returns their ids,
   * for the next runner to report as interrupted. No "task.done" is sent for them.
   */
  stopAll(): string[] {
    const ids = this.runningIds();
    for (const [taskId, child] of this.running) {
      this.interrupted.add(taskId);
      child.kill("SIGTERM");
    }
    return ids;
  }

  /** What Myrel's MCP endpoint of a task answers now, for why its CLI could not connect; undefined without one. */
  private async mcpProbe(task: TaskStart): Promise<string | undefined> {
    const server = this.opts.config().server;
    if (!server || !task.agent) return undefined;
    const started = Date.now();
    try {
      const res = await fetch(`${server.replace(/\/$/, "")}${task.agent.mcpPath}`, {
        method: "POST",
        headers: { authorization: `Bearer ${task.agent.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        // What Claude Code waits for before it starts without the server.
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "myrel-runner", version: this.opts.version ?? "0" } },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel();
      if (!res.ok) return `Myrel answers HTTP ${res.status}`;
      return `Myrel answers now, in ${((Date.now() - started) / 1000).toFixed(1)} s`;
    } catch (err) {
      const cause = (err as { cause?: { code?: unknown } }).cause?.code;
      const detail = (err as Error).name === "TimeoutError" ? "no answer in 15 s" : typeof cause === "string" ? cause : errorLine(err);
      return `${new URL(server).host} cannot be reached from here (${detail})`;
    }
  }
}

/** Why a turn failed when its CLI could not connect to Myrel's tools twice (see ParseState.mcpDown). */
export function mcpDownMessage(bin: string, status: string, why: string | undefined): string {
  return [
    `${bin} could not connect to Myrel's tools twice (its MCP server: ${status}${why ? `; ${why}` : ""}), so it was stopped before doing anything.`,
    "This is usually Myrel answering too slowly for a moment or this computer's connection dropping: send your message again.",
  ].join(" ");
}

/** The shared folder `requested` is (after resolving symlinks), or null. Never trust the server's path alone. */
export async function sharedFolder(config: RunnerConfig, requested: string): Promise<string | null> {
  const real = await realpath(requested).catch(() => null);
  if (!real) return null;
  for (const f of config.folders) {
    if ((await realpath(f.path).catch(() => null)) === real) return real;
  }
  return null;
}

/**
 * Whether a stored session ran in `cwd`, so the turn can continue it. One saved before runners kept its
 * folder: in a worktree it ran there (as before); in the folder itself (`inFolder`), it ran in the thread's
 * worktree of the folder when there is one, since a worktree was the only reason the folders differed.
 */
async function ranIn(session: StoredSession, cwd: string, inFolder: { folder: string; threadId: string } | null): Promise<boolean> {
  if (session.cwd) return session.cwd === cwd;
  if (!inFolder) return true;
  const { folder, threadId } = inFolder;
  return !(await listWorktrees().catch(() => [])).some((w) => w.threadId === threadId && (folder === w.repo || folder.startsWith(w.repo + sep)));
}

const errorLine = (err: unknown) =>
  ((err as { stderr?: string }).stderr || (err as Error).message || String(err)).trim().split("\n").at(-1);

/**
 * Why a CLI failed, for the thread. A SIGKILL nobody here sent (Stop and shutdown are handled before
 * this) is nearly always the kernel's out-of-memory killer, so it says so instead of dumping the
 * CLI's first output lines.
 */
/** Why a task stopped when its CLI went quiet, for the person reading the thread. */
export function idleMessage(bin: string, idleMs: number): string {
  const minutes = Math.round(idleMs / 60_000);
  return `${bin} wrote nothing for ${minutes} minutes, so Myrel stopped it as stuck. Write here to continue; the next turn picks up where it left off.`;
}

export function exitMessage(bin: string, code: number | null, signal: NodeJS.Signals | null, detail: string): string {
  if (signal === "SIGKILL") {
    return `${bin} was killed (SIGKILL), most likely because this computer ran out of memory. Stop programs it does not need (dev servers left running, say) or add swap, then send the message again.`;
  }
  return `${bin} exited with ${signal ?? `code ${code}`}.\n${detail}`;
}

import { z } from "zod";
import { idPattern } from "./ids";
import { LineAgent, LineCompaction, ProjectId, TaskId, ThreadId, Timestamp } from "./models";
import { ConnectorSignIn, SignInCode } from "./connectors";
import { PermissionRules } from "./permissions";
import { SshHostKey, SshHostName, SshKeyRef, SshLocalKey, SshResult, SshTarget } from "./ssh";

/**
 * myrel-runner: a small daemon on the user's own computer. It opens an
 * outbound WebSocket to the server and runs tasks with the user's own CLI
 * (Claude Code, Codex, Antigravity CLI, OpenCode, Hermes, Cursor CLI, Muse Code, Kimi Code, Qwen Code, MiniMax Code, DeepSeek Harness) in folders the user shared on that
 * computer. The CLI keeps its own login; no subscription token ever reaches
 * the server.
 */

/** Bump on breaking changes to the runner wire protocol. */
export const RUNNER_PROTOCOL_VERSION = 2;

export const RunnerId = z.string().regex(idPattern("runner"));

export const CliId = z.enum(["claude", "codex", "antigravity", "opencode", "hermes", "cursor", "muse", "kimi", "qwen", "minimax", "dsh"]);
export type CliId = z.infer<typeof CliId>;

export const CLI_NAMES: Record<CliId, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity CLI",
  opencode: "OpenCode",
  hermes: "Hermes Agent",
  cursor: "Cursor CLI",
  muse: "Muse Code",
  kimi: "Kimi Code",
  qwen: "Qwen Code",
  minimax: "MiniMax Code",
  dsh: "DeepSeek Harness",
};

/**
 * CLIs Myrel runs as an experiment: DeepSeek Harness is a developer preview whose makers warn of
 * breaking changes and which has had no security audit. Pickers label them, and the runner caps
 * their access at edit.
 */
export const EXPERIMENTAL_CLIS: readonly CliId[] = ["dsh"];

/** Whether a CLI (or a cloud harness id) is one of EXPERIMENTAL_CLIS. */
export function isExperimentalCli(id: string | null | undefined): boolean {
  return EXPERIMENTAL_CLIS.includes(id as CliId);
}

/** A folder the user shared from their computer with `myrel-runner share`. */
export const RunnerFolder = z.object({ path: z.string().min(1).max(1024), name: z.string().max(255) });
export type RunnerFolder = z.infer<typeof RunnerFolder>;

/**
 * One usage window of a CLI's subscription. kind: "session" (5 hours), "weekly", "weekly_opus",
 * "weekly_sonnet", or another name a newer runner knows; the web app skips kinds it does not know.
 */
export const CliLimitWindow = z.object({
  kind: z.string().max(40),
  /** Share of the window used, 0-100; can pass 100 when the CLI lets usage run over. */
  usedPercent: z.number().min(0).max(1000).nullable(),
  resetsAt: Timestamp.nullable(),
});
export type CliLimitWindow = z.infer<typeof CliLimitWindow>;

/**
 * A CLI's subscription limits, as the CLI itself last reported them: Claude Code in its
 * rate_limit_event, Codex in its session files. Never asked from the providers' APIs.
 */
export const CliLimits = z.object({
  /** "limited" when the CLI refuses work until a window resets. */
  status: z.enum(["ok", "warning", "limited"]).optional(),
  windows: z.array(CliLimitWindow).max(8),
  /** When the CLI reported them. */
  at: Timestamp,
});
export type CliLimits = z.infer<typeof CliLimits>;

/** Effort (thinking) levels a CLI may take, lowest first; a CLI's own list may hold others too. */
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

/**
 * A model a CLI offers, as the CLI itself lists it. `efforts`: the effort levels this model takes;
 * empty when the CLI takes no effort for it, so none is offered.
 */
export const CliModel = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200),
  efforts: z.array(z.string().min(1).max(20)).max(10),
});
export type CliModel = z.infer<typeof CliModel>;

/**
 * The efforts to offer for `model` of a CLI's list. With no model picked the CLI's default runs, which
 * may be any of them: then only the efforts every model that takes one takes. Empty: offer none.
 */
export function effortsFor(models: CliModel[], model: string | null): string[] {
  if (model) return models.find((m) => m.id === model)?.efforts ?? [];
  const taking = models.filter((m) => m.efforts.length > 0);
  return taking.reduce<string[]>((all, m, i) => (i === 0 ? [...m.efforts] : all.filter((e) => m.efforts.includes(e))), []);
}

/**
 * A login of a CLI the person added on the computer besides the CLI's own (`myrel-runner claude add
 * <name>`), e.g. a work account next to a personal one. Only its name and id leave the computer; the
 * login itself stays in its own config folder there (Claude Code's CLAUDE_CONFIG_DIR).
 */
export const CliAccountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export type CliAccountId = z.infer<typeof CliAccountId>;

/**
 * A thread's pick of the CLI's own login even where the project's default is another one. Never an
 * account's id (the runner makes "default-2" of that name), never sent to a runner.
 */
export const OWN_ACCOUNT = "default";

export const CliAccount = z.object({
  id: CliAccountId,
  name: z.string().min(1).max(80),
  /** This login's limits, as the CLI last reported them in a run with it. */
  limits: CliLimits.optional().catch(undefined),
});
export type CliAccount = z.infer<typeof CliAccount>;

/**
 * One login a thread can run a CLI with: `account` null for the CLI's own, with `name` the one the
 * person gave it (or null); limits are that login's.
 */
export type CliLogin = { account: CliAccountId | null; name: string | null; limits?: CliLimits };

/** A CLI's logins, its own first; just its own when it has no other (feature "cli-accounts"). */
export function cliLogins(cli: Pick<RunnerCli, "limits" | "accounts" | "defaultAccount">): CliLogin[] {
  const own: CliLogin = { account: null, name: cli.accounts?.length ? (cli.defaultAccount ?? null) : null, ...(cli.limits && { limits: cli.limits }) };
  return [own, ...(cli.accounts ?? []).map((a) => ({ account: a.id, name: a.name, ...(a.limits && { limits: a.limits }) }))];
}

/**
 * The login a turn runs `cli` with: the thread's pick, else the project's default for the CLI, when
 * the computer still has it; else the CLI's own (undefined). `missing`: the account asked for that the
 * computer no longer has, so the turn can say it falls back.
 */
export function resolveAccount(
  wanted: { thread?: string | null; project?: string | null },
  installed: Pick<RunnerCli, "accounts"> | undefined,
): { account?: CliAccountId; missing?: string } {
  const id = wanted.thread ?? wanted.project ?? null;
  if (!id || id === OWN_ACCOUNT) return {};
  return installed?.accounts?.some((a) => a.id === id) ? { account: id } : { missing: id };
}

/**
 * Where a CLI's own update, asked for from Devices (feature "cli-update"), is. waiting: for the CLI's
 * running tasks (`running`) to finish. updating: its own update command runs. updated / current: it
 * ended, with a new version or already the newest. failed: why in `message`.
 */
export const CliUpdateState = z.object({
  state: z.enum(["waiting", "updating", "updated", "current", "failed"]),
  /** The version before the update, as `<bin> --version` printed it. */
  from: z.string().max(200).nullable(),
  /** The version after it (states "updated" and "current"). */
  to: z.string().max(200).nullable().optional(),
  running: z.number().int().nonnegative().optional(),
  message: z.string().max(500).optional(),
  at: Timestamp,
});
export type CliUpdateState = z.infer<typeof CliUpdateState>;

/** A CLI the runner found installed on the computer. */
export const RunnerCli = z.object({
  id: CliId,
  version: z.string().max(200).nullable(),
  /** Older runners never send it; a malformed one is dropped, not the whole hello. */
  limits: CliLimits.optional().catch(undefined),
  /**
   * The models the CLI lists, read in the background after the runner starts (feature "models").
   * Absent when the CLI lists none or could not be asked: then nothing is offered and it runs with its own default.
   */
  models: z.array(CliModel).max(100).optional().catch(undefined),
  /**
   * The CLI's other logins on the computer (feature "cli-accounts"; Claude Code only so far): each runs
   * with the same version and models, but has limits of its own. `limits` above stay the CLI's own login's.
   */
  accounts: z.array(CliAccount).max(10).optional().catch(undefined),
  /** The name the person gave the CLI's own login when it has other accounts too, e.g. "Personal". */
  defaultAccount: z.string().min(1).max(80).optional().catch(undefined),
  /** The CLI has an update command of its own the runner can run (feature "cli-update"). */
  updatable: z.boolean().optional().catch(undefined),
  /** Its update in progress, or how the last one ended a short while ago. */
  update: CliUpdateState.optional().catch(undefined),
});
export type RunnerCli = z.infer<typeof RunnerCli>;

/**
 * Optional abilities a runner announces in hello, so the server only asks
 * what that version can do. "folders": browse and share folders from the web app.
 * "agent": run Claude Code as the thread's agent, with Myrel's tools over MCP (task.start's `agent`).
 * "agent-clis": the same for Codex CLI, Antigravity CLI, OpenCode, Hermes Agent, Cursor CLI, Muse Code, Kimi Code, Qwen Code, MiniMax Code and DeepSeek Harness.
 * "connectors": the agent also gets the thread's connectors (task.start's `agent.connectors`).
 * "skills": the runner downloads the turn's skills (task.start's `agent.skills`) into a folder of the run.
 * "files": reads a file in the project's folders for the web app to show ("file.read").
 * "project-folders": the CLI also gets the project's other folders (task.start's `folders`), reports
 * the folders it works in ("task.folders"), and Claude Code asks people through Myrel before touching
 * anything outside them (the thread's approve_access tool).
 * "settings": reports its settings in hello and changes them when asked ("settings.set").
 * "update": updates itself to a newer version when asked ("runner.update"), if it can (`updates`).
 * "models": lists each CLI's models (RunnerCli.models) and runs the one in task.start's `model`.
 * "git-tokens": also takes the tokens of the project's other GitHub App installations (`github.more`).
 * "git-token": lends git the turn's GitHub token (task.start's `github`, renewed by "task.github")
 * for the project's repositories on github.com, without writing it anywhere.
 * "github-token": the same in runner 0.21.0 only, which takes tokens of up to 255 characters and so
 * drops a task.start carrying one of GitHub's longer installation tokens: never sent one.
 * "steer": hands people's new messages to a running task's CLI mid-turn ("task.steer"), when that CLI
 * takes them (Codex's app server); answered "task.steered" with taken false when it does not.
 * "steer-claude": the same for Claude Code, which runs with streaming input and stops with an
 * interrupt request (runner 0.26.0).
 * "ssh": keeps SSH keys for the project's servers and runs one command at a time on them when asked
 * ("ssh.keygen", "ssh.keys", "ssh.hostkeys", "ssh.test", "ssh.run", "ssh.forget"); its agent runs put
 * an `ssh` on PATH that goes through Myrel's ssh_run tool instead.
 * "stats": measures how busy the computer is and sends it with each "ping" (RunnerStats).
 * "cli-accounts": lists a CLI's other logins (RunnerCli.accounts) and runs the one in task.start's `account`.
 * "shared-folder": runs a task in the shared folder itself when task.start's `worktree` is false (a project
 * whose threads work in its folder, ProjectSettings.worktrees), and leaves the thread's worktrees out of
 * "file.read" when its `worktrees` is false.
 * "coordinator": runs task.start's `coordinator` turns (ProjectSettings.coordinator): the CLI with none of
 * its built-in tools, in an empty folder of its own, with only Myrel's coordinator tools.
 * "mkdir": makes a new folder inside the one being browsed in the folder picker ("dir.create").
 * "claude-manage": adds a Claude Code login through its own browser sign-in and edits each login's
 * settings.json with its secret values kept on the computer ("claude.add", "claude.settings.read/write").
 * "cli-update": updates a CLI with its own update command when asked ("cli.update"), after the CLI's
 * running tasks finish (RunnerCli.updatable, RunnerCli.update).
 * "checkpoints": saves the thread's worktree before each agent turn under a hidden git ref and reports it
 * ("task.checkpoint"), and puts the worktree's files back to one when asked ("checkpoint.restore").
 * "permission-rules": applies task.start's `rules` (ProjectSettings.permissionRules) to the CLI's own
 * permission settings, and says in a "task.note" which of them the CLI cannot apply.
 * "connector-login": runs a command connector's own sign-in on the computer and hands its link to
 * Myrel ("connector.login.start/finish/cancel/check"); the login it makes stays on the computer.
 * "cli-sessions": lists the person's own Claude Code sessions in a shared folder ("sessions.list") and
 * starts a thread's session as a copy of one (task.start's `session`).
 */
export const RunnerFeature = z.enum([
  "folders",
  "cancel",
  "agent",
  "agent-clis",
  "connectors",
  "skills",
  "project-folders",
  "files",
  "settings",
  "update",
  "models",
  "github-token",
  "git-token",
  "git-tokens",
  "steer",
  "steer-claude",
  "ssh",
  "stats",
  "cli-accounts",
  "shared-folder",
  "coordinator",
  "mkdir",
  "claude-manage",
  "goal-check",
  "cli-update",
  "checkpoints",
  "permission-rules",
  "connector-login",
  "cli-sessions",
]);

/**
 * A connector (MCP server) for the CLI running as the thread's agent. A remote one is on this
 * runner's server (origin + path, with the run's token); a command starts on this computer with
 * these environment variables.
 */
export const AgentConnector = z.discriminatedUnion("transport", [
  z.object({ transport: z.literal("http"), name: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/), path: z.string().regex(/^\/api\/[\w/-]+$/).max(300) }),
  z.object({
    transport: z.literal("stdio"),
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/),
    command: z.string().min(1).max(200),
    args: z.array(z.string().max(2000)).max(50),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4000)),
    /**
     * The connector's sign-in status command (ConnectorSignIn.status) and its name: a runner with
     * "connector-login" runs it as the turn starts and notes in the thread when the CLI is not signed in.
     */
    signInStatus: z.string().min(1).max(500).optional(),
    title: z.string().max(60).optional(),
  }),
]);
export type AgentConnector = z.infer<typeof AgentConnector>;
export type RunnerFeature = z.infer<typeof RunnerFeature>;

/**
 * What the CLI may do without asking. read: look only. edit: change files in the folders. auto: Claude
 * Code's auto mode or Codex's Approve for me (edit for other CLIs).
 * full: also run any command.
 */
export const RunnerAccess = z.enum(["read", "edit", "auto", "full"]);
export type RunnerAccess = z.infer<typeof RunnerAccess>;

/** The runner's settings, as saved in its config.json on the computer (feature "settings"). */
export const RunnerSettings = z.object({
  access: RunnerAccess,
  /** Each thread works in its own git worktree and branch. */
  worktrees: z.boolean(),
  /** Installs a newer version by itself when no task is running. */
  autoUpdate: z.boolean(),
  /**
   * false when the person turned off changing these from Myrel on the computer itself
   * (`myrel-runner settings remote off`). Only the computer can turn it back on.
   */
  remote: z.boolean(),
});
export type RunnerSettings = z.infer<typeof RunnerSettings>;

/** What the web app may change; `remote` is only changed on the computer. */
export const RunnerSettingsInput = RunnerSettings.omit({ remote: true }).partial();
export type RunnerSettingsInput = z.infer<typeof RunnerSettingsInput>;

/**
 * How the runner can be updated. service: the background runner updates itself ("runner.update").
 * app: it came with the desktop app, which updates it. manual: it runs in a terminal, so the person
 * starts the new version there.
 */
export const RunnerUpdates = z.enum(["service", "app", "manual"]);
export type RunnerUpdates = z.infer<typeof RunnerUpdates>;

/** How long a CLI's update waits for that CLI's running tasks before it gives up. */
export const CLI_UPDATE_WAIT_MS = 10 * 60 * 1000;

/** Where an update the runner was asked for (or started itself) is. */
export const RunnerUpdateState = z.object({
  state: z.enum(["waiting", "downloading", "restarting", "failed", "rolled-back"]),
  /** The version being installed. */
  version: z.string().max(50),
  /** Tasks it waits for (state "waiting"). */
  running: z.number().int().nonnegative().optional(),
  /** What went wrong (states "failed" and "rolled-back"). */
  message: z.string().max(500).optional(),
  at: Timestamp,
});
export type RunnerUpdateState = z.infer<typeof RunnerUpdateState>;

/** What the runner last told the server about the computer. */
/**
 * Whether a visual check's headless browser can start on the computer (feature-free: older runners
 * never say). missing-libs: Linux lacks Chromium's system libraries, which one command run with sudo
 * installs (VISUAL_CHECK_DEPS_COMMAND).
 */
export const RunnerBrowser = z.object({
  status: z.enum(["ok", "missing-libs", "unknown"]),
  missing: z.array(z.string().max(80)).max(30).optional(),
});
export type RunnerBrowser = z.infer<typeof RunnerBrowser>;

/** What installs Chromium's system libraries for visual checks on Linux, once, with sudo. */
export const VISUAL_CHECK_DEPS_COMMAND = "sudo npx playwright@1.64.1 install-deps chromium";

export const RunnerInfo = z.object({
  version: z.string().max(50),
  hostname: z.string().max(255),
  platform: z.string().max(50),
  folders: z.array(RunnerFolder).max(200),
  /** CLIs Myrel no longer supports (Gemini CLI, from older runners) are dropped, not refused. */
  clis: z
    .array(z.unknown())
    .max(10)
    .transform((all) =>
      all.flatMap((c) => {
        const cli = RunnerCli.safeParse(c);
        return cli.success ? [cli.data] : [];
      }),
    ),
  /** Unknown features from newer runners are dropped, not refused. */
  features: z
    .array(z.string().max(50))
    .max(40)
    .default([])
    .transform((all) => all.filter((f): f is RunnerFeature => RunnerFeature.safeParse(f).success)),
  // Older runners never send these; a malformed one is dropped, not the whole hello.
  settings: RunnerSettings.optional().catch(undefined),
  updates: RunnerUpdates.optional().catch(undefined),
  /** An update in progress, or one that did not work out lately. */
  update: RunnerUpdateState.optional().catch(undefined),
  browser: RunnerBrowser.optional().catch(undefined),
});
export type RunnerInfo = z.infer<typeof RunnerInfo>;

/** A number of bytes, as JSON carries it. */
const Bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/**
 * How busy the computer is, as the runner measured it (feature "stats"): with every "ping", and with
 * hello. Numbers only, never a process name, a path or a user name. The server keeps the latest
 * sample only while the computer is connected; nothing is stored for later.
 */
export const RunnerStats = z.object({
  at: Timestamp,
  cpu: z.object({
    /** Of all cores together since the previous sample, 0–100. Absent in the first sample after a start. */
    percent: z.number().min(0).max(100).optional(),
    cores: z.number().int().min(1).max(1024),
  }),
  /**
   * `available`: what programs can still take without swapping (Linux MemAvailable; macOS: not
   * active, wired or compressed; elsewhere the OS's free figure), so used = total - available.
   */
  memory: z.object({ total: Bytes, available: Bytes }),
  /** Linux only; total 0 means the computer has no swap, so an out-of-memory kill comes sooner. */
  swap: z.object({ total: Bytes, used: Bytes }).optional(),
  /** The volume the runner's home folder is on. */
  disk: z.object({ total: Bytes, free: Bytes }).optional(),
  /** CLIs running tasks from Myrel right now. */
  tasks: z.number().int().nonnegative().max(1000),
  /** The runner process's own resident memory. */
  runnerMemory: Bytes.optional(),
});
export type RunnerStats = z.infer<typeof RunnerStats>;

/** Longest prompt (and result) a task carries; the server fits an agent's prompt within it. */
export const MAX_TASK_TEXT = 100_000;

/** Ties a runner's answer to the server's request. */
export const RunnerRequestId = z.string().min(1).max(64);

/** A folder inside the one being browsed. */
export const RunnerDir = z.object({ name: z.string().max(255), path: z.string().max(1024) });
export type RunnerDir = z.infer<typeof RunnerDir>;

/**
 * A new folder's name, made from the folder picker: one name, not a path. The runner checks it again
 * against its own system's rules.
 */
export const RunnerDirName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => name !== "." && name !== ".." && !/[\\/\0]/.test(name), "A folder name cannot contain / or \\.");

/** Makes a folder from the folder picker: `name` inside `path`. */
export const RunnerDirCreateInput = z.object({ path: z.string().trim().min(1).max(1024), name: RunnerDirName });
export type RunnerDirCreateInput = z.infer<typeof RunnerDirCreateInput>;

/** One level of the computer's folders, as shown in the folder picker. */
export const RunnerDirListing = z.object({
  path: z.string().max(1024),
  /** null at the top (the filesystem root). */
  parent: z.string().max(1024).nullable(),
  /** The user's home folder, where browsing starts. */
  home: z.string().max(1024),
  dirs: z.array(RunnerDir).max(1000),
});
export type RunnerDirListing = z.infer<typeof RunnerDirListing>;

/** Most sessions "sessions.list" sends back, the latest ones. */
export const MAX_CLI_SESSIONS = 20;

/**
 * One of the person's own Claude Code sessions in a project's folder, for them to continue as a thread.
 * Read from the computer when they open the list, shown only to them and never stored.
 */
export const CliSession = z.object({
  id: z.string().uuid(),
  /** The start of the first message they wrote in it. */
  title: z.string().max(200),
  /** When it was last used. */
  at: Timestamp,
  branch: z.string().max(200).optional(),
});
export type CliSession = z.infer<typeof CliSession>;

/** What the CLI reported using so far in one task, summed from its start. Older runners never send it. */
export const CliUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** The part of inputTokens read from the prompt cache, when the CLI says. Older runners never send it. */
  cachedInputTokens: z.number().int().nonnegative().optional(),
  /** Time this run spent in model calls, only when the CLI reports it. Older runners never send it. */
  modelMs: z.number().int().nonnegative().optional(),
  /** The model the CLI says it used, when it says. */
  model: z.string().max(200).optional(),
});
export type CliUsage = z.infer<typeof CliUsage>;

/** Largest file "file.read" sends back, in bytes; a longer text file comes cut. */
export const MAX_LOCAL_FILE_BYTES = 512 * 1024;

/** A file in a project's folders, read for someone to look at (feature "files"). */
export const RunnerFile = z.object({
  /** Where the file really is on the computer. */
  path: z.string().max(4096),
  size: z.number().int().nonnegative(),
  /** Base64 of the file, or of its first MAX_LOCAL_FILE_BYTES when `truncated`. */
  data: z.string().max(Math.ceil(MAX_LOCAL_FILE_BYTES / 3) * 4 + 4),
  truncated: z.boolean(),
});
export type RunnerFile = z.infer<typeof RunnerFile>;

/**
 * The model and effort a run uses (feature "models"). Either may be absent: then the CLI's own
 * default. The server only sends a model the CLI listed and an effort that model takes.
 */
export const TaskModel = z.object({
  model: z.string().min(1).max(200).optional(),
  effort: z.string().min(1).max(20).optional(),
});
export type TaskModel = z.infer<typeof TaskModel>;

/**
 * A short-lived GitHub App installation token for a turn on the person's computer (feature
 * "git-token"): git clones and pushes the project's connected repositories over HTTPS with it
 * when the computer's own git login does not answer first. `repos` (owner/name) are the ones it
 * covers; their SSH addresses are sent over HTTPS for the turn.
 */
const TaskGithubToken = z.object({
  // GitHub's installation tokens are about 520 characters since its 2026 format (ghs_<app id>_<JWT>).
  token: z.string().min(20).max(4096),
  expiresAt: Timestamp,
  repos: z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/).max(200)).max(100),
});
export const TaskGithub = TaskGithubToken.extend({
  /**
   * A token reaches one GitHub App installation, so the project's repositories of any other have
   * their own here (feature "git-tokens").
   */
  more: z.array(TaskGithubToken).max(20).optional(),
});
export type TaskGithub = z.infer<typeof TaskGithub>;

/** Largest Claude settings document the Devices editor reads or writes. */
export const MAX_CLAUDE_SETTINGS_CHARS = 512_000;

/** Starts a Claude Code account's own browser sign-in from Devices. */
export const ClaudeAccountInput = z.object({ name: z.string().trim().min(1).max(80) });
export type ClaudeAccountInput = z.infer<typeof ClaudeAccountInput>;

/** The sign-in Claude Code started on the computer. The URL carries no login or token. */
export const ClaudeLoginStart = z.object({
  loginId: z.string().uuid(),
  account: CliAccount,
  // Checked here too, not only on the runner: web and desktop open this link as given.
  authorizeUrl: z
    .string()
    .url()
    .max(4000)
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "claude.ai" && url.pathname === "/oauth/authorize";
    }, "Not Claude's sign-in page"),
});
export type ClaudeLoginStart = z.infer<typeof ClaudeLoginStart>;

/**
 * A command connector's sign-in waiting for the person (feature "connector-login"): the link its CLI
 * printed, and the short code it asked to compare on that page, if any. needsCode: the page gives a
 * code to bring back; otherwise the CLI finishes by itself once the page is done.
 */
export const ConnectorLoginStart = z.object({
  loginId: z.string().uuid(),
  url: z.url({ protocol: /^https$/ }).max(4000),
  userCode: z.string().max(40).optional(),
  needsCode: z.boolean(),
});
export type ConnectorLoginStart = z.infer<typeof ConnectorLoginStart>;

/** Whether the connector's CLI is signed in on the computer; null when it has no status command to tell. */
export const ConnectorLoginStatus = z.object({ signedIn: z.boolean().nullable() });
export type ConnectorLoginStatus = z.infer<typeof ConnectorLoginStatus>;

/** The code Claude Code shows after its browser sign-in; sent only to that computer's runner. */
export const ClaudeLoginInput = z.object({ loginId: z.string().uuid(), code: z.string().trim().min(1).max(4096) });
export type ClaudeLoginInput = z.infer<typeof ClaudeLoginInput>;

/**
 * A Claude Code settings.json for editing. Secret string values are random placeholders whose real
 * values stay in the runner's memory; `revision` detects a file changed elsewhere since it was read. It is
 * keyed with a secret that never leaves the runner, so it cannot be used to guess hidden values.
 */
export const ClaudeSettingsFile = z.object({
  editorId: z.string().uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  content: z.string().max(MAX_CLAUDE_SETTINGS_CHARS),
});
export type ClaudeSettingsFile = z.infer<typeof ClaudeSettingsFile>;

/** Writes the edited document, restoring its placeholders on the computer. */
export const ClaudeSettingsInput = z.object({
  account: CliAccountId.optional(),
  editorId: z.string().uuid(),
  content: z.string().max(MAX_CLAUDE_SETTINGS_CHARS),
});
export type ClaudeSettingsInput = z.infer<typeof ClaudeSettingsInput>;

/** A git commit id (SHA-1 or SHA-256). */
export const GitCommit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** Frames the runner sends. */
export const RunnerToServer = z.discriminatedUnion("type", [
  RunnerInfo.extend({
    type: z.literal("hello"),
    protocol: z.number().int().positive(),
    /** Tasks still running on the computer, e.g. after a reconnect. */
    running: z.array(TaskId).max(100).default([]),
    /**
     * Tasks the runner's previous process stopped when it shut down (an update, a restart), so the
     * server can continue them instead of failing them. Older runners never send it.
     */
    interrupted: z.array(TaskId).max(100).default([]),
    /** The first measurement (feature "stats"); a malformed one is dropped, not the hello. */
    stats: RunnerStats.optional().catch(undefined),
  }),
  /** A line of progress from the CLI (what it is doing now). Empty when only its usage changed. */
  z.object({
    type: z.literal("task.progress"),
    taskId: TaskId,
    text: z.string().max(2000),
    usage: CliUsage.optional(),
    /** The subagent this step is from; absent for the agent's own steps. Older runners never send it. */
    agent: LineAgent.optional(),
    /** How long the step took, when known (a subagent's run, on its ending line). */
    ms: z.number().nonnegative().optional(),
    /**
     * The CLI compacted its context (its text is empty, so older servers skip the frame). Older
     * runners never send it.
     */
    compacted: LineCompaction.optional(),
  }),
  z.object({
    type: z.literal("task.done"),
    taskId: TaskId,
    ok: z.boolean(),
    usage: CliUsage.optional(),
    /** The CLI's final answer, or what went wrong. */
    result: z.string().max(MAX_TASK_TEXT),
    /** Stopped because the server asked ("task.cancel"). */
    cancelled: z.boolean().optional(),
  }),
  /** Every 25 seconds; carries the computer's latest measurement (feature "stats"). */
  z.object({ type: z.literal("ping"), stats: RunnerStats.optional().catch(undefined) }),
  /**
   * The checkpoint of the thread's worktree saved before this turn started (feature "checkpoints"):
   * its files as they were, which "checkpoint.restore" can put back.
   */
  z.object({ type: z.literal("task.checkpoint"), taskId: TaskId, commit: GitCommit }),
  /** Answers "checkpoint.restore": how many files it wrote or removed, and the checkpoint that undoes it. */
  z.object({ type: z.literal("checkpoint.restored"), requestId: RunnerRequestId, files: z.number().int().nonnegative(), undo: GitCommit }),
  /**
   * A line about the run for its thread's log, from Myrel rather than the CLI: the project's permission
   * rules the CLI cannot apply (feature "permission-rules").
   */
  z.object({ type: z.literal("task.note"), taskId: TaskId, text: z.string().min(1).max(2000) }),
  /** The folders a task's CLI can work in without asking: where it runs first (feature "project-folders"). */
  z.object({ type: z.literal("task.folders"), taskId: TaskId, folders: z.array(z.string().min(1).max(1024)).max(60) }),
  // Answers to the server's folder requests (feature "folders").
  RunnerDirListing.extend({ type: z.literal("dirs"), requestId: RunnerRequestId }),
  z.object({ type: z.literal("folders"), requestId: RunnerRequestId, folders: z.array(RunnerFolder).max(200) }),
  z.object({ type: z.literal("request.failed"), requestId: RunnerRequestId, message: z.string().max(500) }),
  RunnerFile.extend({ type: z.literal("file"), requestId: RunnerRequestId }),
  /** Answers "sessions.list". */
  z.object({ type: z.literal("sessions"), requestId: RunnerRequestId, sessions: z.array(CliSession).max(MAX_CLI_SESSIONS) }),
  /** Answers "settings.set" with the settings now saved (feature "settings"). */
  z.object({ type: z.literal("settings"), requestId: RunnerRequestId, settings: RunnerSettings }),
  /** Answers "claude.add": Claude Code's sign-in is waiting for the person (feature "claude-manage"). */
  ClaudeLoginStart.extend({ type: z.literal("claude.login"), requestId: RunnerRequestId }),
  /** Answers "claude.login" once the account is signed in and saved. */
  z.object({ type: z.literal("claude.account"), requestId: RunnerRequestId, account: CliAccount }),
  /** Answers "claude.cancel"; the unfinished login is gone and its account was not added. */
  z.object({ type: z.literal("claude.cancelled"), requestId: RunnerRequestId, loginId: z.string().uuid() }),
  /**
   * Answers "connector.login.start": the sign-in waits for the person. A CLI that was signed in
   * already, and so showed no link, is answered with "connector.login.status" instead.
   */
  ConnectorLoginStart.extend({ type: z.literal("connector.login"), requestId: RunnerRequestId }),
  /** Answers "connector.login.finish" and "connector.login.check". */
  ConnectorLoginStatus.extend({ type: z.literal("connector.login.status"), requestId: RunnerRequestId }),
  /** Answers "connector.login.cancel"; its CLI was stopped. */
  z.object({ type: z.literal("connector.login.cancelled"), requestId: RunnerRequestId, loginId: z.string().uuid() }),
  /** Answers "claude.settings.read/write" with a redacted document and a fresh editor session. */
  ClaudeSettingsFile.extend({ type: z.literal("claude.settings"), requestId: RunnerRequestId }),
  /** Answers "runner.update": the update has started (feature "update"). */
  z.object({ type: z.literal("update.accepted"), requestId: RunnerRequestId, update: RunnerUpdateState }),
  /** How an update goes on; null once there is nothing to show any more. */
  z.object({ type: z.literal("update.status"), update: RunnerUpdateState.nullable() }),
  /** Answers "cli.update": the CLI's update has started (feature "cli-update"). */
  z.object({ type: z.literal("cli.update.accepted"), requestId: RunnerRequestId, cli: CliId, update: CliUpdateState }),
  /** How a CLI's update goes on; null once there is nothing to show any more. */
  z.object({ type: z.literal("cli.update.status"), cli: CliId, update: CliUpdateState.nullable() }),
  /**
   * Answers "goal.check": how a standing goal's check command ended (feature "goal-check"). `ran` is
   * false when nothing could be run (no git repository, a branch that would not merge). Always sent,
   * also when the check fails early, so the server never waits for its own time limit.
   */
  z.object({
    type: z.literal("goal.check"),
    requestId: RunnerRequestId,
    /** Which check of the goal this answers; the server drops an answer for any other. */
    checkId: z.string().min(1).max(64),
    ran: z.boolean(),
    passed: z.boolean(),
    code: z.number().int().nullable(),
    output: z.string().max(20_000),
    /** The default branch it started from, e.g. "main@1a2b3c4"; "" when there was none. */
    base: z.string().max(300),
    /** How many branches were merged onto it. */
    branches: z.number().int().nonnegative(),
    /** "read-only": the computer gives Myrel read-only access, so it runs no commands. */
    reason: z.enum(["read-only"]).nullable().optional(),
  }),
  /** Answers "task.steer": whether the running CLI took the message (feature "steer"). */
  z.object({ type: z.literal("task.steered"), requestId: RunnerRequestId, taken: z.boolean() }),
  // Answers to the server's SSH requests (feature "ssh"); never a private key or a passphrase.
  /** Answers "ssh.keygen": the key's public half. `protected`: it has a passphrase kept in the OS keychain. */
  z.object({ type: z.literal("ssh.key"), requestId: RunnerRequestId, publicKey: z.string().max(16_000), fingerprint: z.string().max(200), protected: z.boolean() }),
  /** Answers "ssh.keys". */
  z.object({ type: z.literal("ssh.keylist"), requestId: RunnerRequestId, keys: z.array(SshLocalKey).max(100) }),
  /** Answers "ssh.hostkeys". */
  z.object({ type: z.literal("ssh.hostkeylist"), requestId: RunnerRequestId, keys: z.array(SshHostKey).max(10) }),
  /** Answers "ssh.test", "ssh.run" and "ssh.forget" (exit code 0, no output). */
  SshResult.extend({ type: z.literal("ssh.result"), requestId: RunnerRequestId }),
]);
export type RunnerToServer = z.infer<typeof RunnerToServer>;

/** Frames the server sends. */
export const ServerToRunner = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), runnerId: RunnerId, name: z.string() }),
  z.object({
    type: z.literal("task.start"),
    taskId: TaskId,
    /** Tasks of one thread continue the same CLI session where the CLI supports it. */
    threadId: ThreadId,
    /** Must be one of the runner's shared folders; the runner refuses anything else. */
    folder: z.string().min(1).max(1024),
    cli: CliId,
    prompt: z.string().min(1).max(MAX_TASK_TEXT),
    /** The model and effort to run with (feature "models"); absent: the CLI's own default. */
    model: TaskModel.optional(),
    /**
     * The model that judges the CLI's commands at auto access (OpenCode 2), one it listed; absent: the
     * run's own. Runners before 0.42.0 ignore it.
     */
    reviewModel: z.string().min(1).max(200).optional(),
    /**
     * Which of the CLI's logins runs the turn (feature "cli-accounts"): one of RunnerCli.accounts.
     * Absent: the CLI's own. The runner fails a task naming one it no longer has.
     */
    account: CliAccountId.optional(),
    /** The project's other folders the CLI may also work in; each must be shared too (feature "project-folders"). */
    folders: z.array(z.string().min(1).max(1024)).max(50).optional(),
    /**
     * false: the CLI works in `folder` itself, never in a worktree of it (feature "shared-folder"), as the
     * project's setting says (ProjectSettings.worktrees). Absent: the runner's own setting decides.
     */
    worktree: z.boolean().optional(),
    /**
     * Present when the CLI runs as the thread's agent instead of doing one task for it: the
     * runner connects the CLI to the thread's MCP endpoint (server origin + mcpPath) with this
     * token, so it talks to people through Myrel's tools. Needs feature "agent".
     */
    agent: z
      .object({
        mcpPath: z.string().regex(/^\/api\/[\w/-]+$/).max(300),
        token: z.string().min(20).max(200),
        /** Connectors besides Myrel's tools (feature "connectors"); older runners ignore them. */
        connectors: z.array(AgentConnector).max(30).optional(),
        /**
         * The turn's skills (feature "skills"): a SkillBundle on this runner's server (origin + path,
         * with the run's token), for the CLI to find in a folder of the run.
         */
        skills: z.object({ path: z.string().regex(/^\/api\/[\w/-]+$/).max(300) }).optional(),
        /**
         * A shorter prompt for a CLI session that continues the thread's last turn, `after` (that
         * turn's task id): the same instructions, but only what is new in the thread since then, as
         * the session already holds the rest. Older runners ignore it and send `prompt`.
         */
        resume: z.object({ after: TaskId, prompt: z.string().min(1).max(MAX_TASK_TEXT) }).optional(),
      })
      .optional(),
    /** The turn's GitHub token (feature "git-token"); older runners ignore it. */
    github: TaskGithub.optional(),
    /**
     * The thread's page: each commit the CLI makes in this run carries it as a Myrel-Thread trailer
     * (see git-hooks.ts). Older runners ignore it.
     */
    threadUrl: z.string().url().max(500).optional(),
    /**
     * Present when the CLI works as the project's coordinator for one turn (feature "coordinator",
     * ProjectSettings.coordinator), with `agent` naming the coordinator's MCP endpoint: `system`
     * replaces the CLI's own system prompt. Every member's message starts such a turn on this computer,
     * so the CLI gets none of its built-in tools whatever the computer's access level, works in an
     * empty folder of its own (`folder` only shows the project is shared here), keeps no session and
     * takes no connectors, skills, GitHub token or other folders. `threadId` is a fresh id the runner
     * does nothing with. A CLI that cannot run like that fails the task.
     */
    coordinator: z.object({ system: z.string().min(1).max(MAX_TASK_TEXT) }).optional(),
    /**
     * The project's permission rules, in order (feature "permission-rules"; only when there are some):
     * the runner puts them in the CLI's own permission settings for this run, over the computer's
     * access level, and never lets one loosen Myrel's own denies. Older runners ignore them.
     */
    rules: PermissionRules.min(1).optional(),
    /**
     * One of the person's own Claude Code sessions in `folder` (feature "cli-sessions"): while the thread
     * has no session of its own here, its first turn continues a copy of this one. The person's stays as it is.
     */
    session: z.object({ id: z.string().uuid() }).optional(),
  }),
  /** A new GitHub token for a running task, before its last one expires (feature "git-token"). */
  z.object({ type: z.literal("task.github"), taskId: TaskId, github: TaskGithub }),
  /**
   * People's new messages for a running task's CLI, mid-turn (feature "steer"). Answered with
   * "task.steered": taken false when the task is gone or its CLI takes nothing mid-turn.
   */
  z.object({ type: z.literal("task.steer"), requestId: RunnerRequestId, taskId: TaskId, text: z.string().min(1).max(MAX_TASK_TEXT) }),
  /** Stop a running task. The runner answers with its "task.done" (cancelled: true). Needs feature "cancel". */
  z.object({ type: z.literal("task.cancel"), taskId: TaskId }),
  z.object({ type: z.literal("pong") }),
  /** List the folders inside `path` (the home folder when absent). Answered with "dirs". */
  z.object({ type: z.literal("dirs.list"), requestId: RunnerRequestId, path: z.string().max(1024).optional() }),
  /**
   * Make a folder named `name` inside `path`, from the folder picker (feature "mkdir"). Answered with
   * "dirs": the new folder's listing, so the picker opens it.
   */
  z.object({ type: z.literal("dir.create"), requestId: RunnerRequestId, path: z.string().min(1).max(1024), name: RunnerDirName }),
  /** Share or stop sharing a folder, as asked in the web app. Answered with "folders". */
  /** The person's own latest Claude Code sessions in a shared folder (feature "cli-sessions"). Answered with "sessions". */
  z.object({ type: z.literal("sessions.list"), requestId: RunnerRequestId, folder: z.string().min(1).max(1024) }),
  z.object({ type: z.literal("folder.share"), requestId: RunnerRequestId, path: z.string().min(1).max(1024) }),
  z.object({ type: z.literal("folder.unshare"), requestId: RunnerRequestId, path: z.string().min(1).max(1024) }),
  /**
   * Read one file, e.g. one an agent's message links to (feature "files"). Answered with "file".
   * `path` is absolute or relative to `folders`, the project's folders; the runner reads it only
   * inside those (each shared) or the thread's worktree of them. `worktrees` false (feature
   * "shared-folder"): the project's threads work in its folders, so a worktree left from before is not looked in.
   */
  z.object({
    type: z.literal("file.read"),
    requestId: RunnerRequestId,
    path: z.string().min(1).max(4096),
    folders: z.array(z.string().min(1).max(1024)).min(1).max(51),
    threadId: ThreadId.optional(),
    worktrees: z.boolean().optional(),
  }),
  /**
   * Run a standing goal's check command (feature "goal-check"): in a throwaway worktree of the
   * repository's default branch with `branches` merged in (each at the commit its pull request is
   * at; pull requests from forks are left out), inside the project's folder `folder`. Answered with
   * "goal.check".
   */
  z.object({
    type: z.literal("goal.check"),
    requestId: RunnerRequestId,
    /** Which check of the goal this is; the answer carries it back. */
    checkId: z.string().min(1).max(64),
    folder: z.string().min(1).max(1024),
    branches: z
      .array(
        z.object({
          // A git branch name: never one that git could read as an option.
          name: z.string().min(1).max(200).regex(/^[^-\s][^\s]*$/),
          sha: z.string().max(64),
          /** Its pull request's number. Pull requests from forks are left out, and runners never fetch refs/pull/<n>/head. */
          pull: z.number().int().positive().optional(),
        }),
      )
      .max(60),
    command: z.string().min(1).max(500),
    timeoutSec: z.number().int().positive().max(900),
  }),
  /**
   * Put the files of the thread's worktree of `folder` back to one of its checkpoints (feature
   * "checkpoints"), saving the current state first. Refused while a turn works there. Answered with
   * "checkpoint.restored".
   */
  z.object({ type: z.literal("checkpoint.restore"), requestId: RunnerRequestId, threadId: ThreadId, folder: z.string().min(1).max(1024), commit: GitCommit }),
  /** Change some of the runner's settings (feature "settings"). Answered with "settings". */
  z.object({ type: z.literal("settings.set"), requestId: RunnerRequestId, settings: RunnerSettingsInput }),
  /** Add a Claude Code account with its own browser sign-in (feature "claude-manage"). */
  ClaudeAccountInput.extend({ type: z.literal("claude.add"), requestId: RunnerRequestId }),
  /** Give Claude Code the browser sign-in's code. Answered with "claude.account". */
  ClaudeLoginInput.extend({ type: z.literal("claude.login"), requestId: RunnerRequestId }),
  /** Cancel an unfinished sign-in. Answered with "claude.cancelled". */
  z.object({ type: z.literal("claude.cancel"), requestId: RunnerRequestId, loginId: z.string().uuid() }),
  /**
   * Start a command connector's sign-in command (feature "connector-login"), one at a time. Answered
   * with "connector.login" once it printed its link.
   */
  z.object({ type: z.literal("connector.login.start"), requestId: RunnerRequestId, signIn: ConnectorSignIn }),
  /** Finish the waiting sign-in, with the page's code if it gave one. Answered with "connector.login.status". */
  z.object({ type: z.literal("connector.login.finish"), requestId: RunnerRequestId, loginId: z.string().uuid(), code: SignInCode.optional() }),
  /** Stop the waiting sign-in. Answered with "connector.login.cancelled". */
  z.object({ type: z.literal("connector.login.cancel"), requestId: RunnerRequestId, loginId: z.string().uuid() }),
  /** Run the sign-in's status command. Answered with "connector.login.status". */
  z.object({ type: z.literal("connector.login.check"), requestId: RunnerRequestId, signIn: ConnectorSignIn }),
  /** Read one login's settings.json with its secrets replaced by placeholders. */
  z.object({ type: z.literal("claude.settings.read"), requestId: RunnerRequestId, account: CliAccountId.optional() }),
  /** Write the edited settings.json, restoring its placeholders from the read session. */
  ClaudeSettingsInput.extend({ type: z.literal("claude.settings.write"), requestId: RunnerRequestId }),
  /**
   * Update to `version` (feature "update", `updates` "service"): after the running tasks finish, or
   * right away when `now` (Myrel continues the tasks it stops). Answered with "update.accepted".
   */
  z.object({
    type: z.literal("runner.update"),
    requestId: RunnerRequestId,
    version: z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/).max(50),
    now: z.boolean().default(false),
  }),
  /**
   * Update this CLI with its own update command (feature "cli-update"), once its running tasks finish
   * (at most CLI_UPDATE_WAIT_MS). The command is the runner's own; only the CLI's id comes from Myrel.
   * Answered with "cli.update.accepted", then "cli.update.status" as it goes.
   */
  z.object({ type: z.literal("cli.update"), requestId: RunnerRequestId, cli: CliId }),
  /**
   * Make an ed25519 key for this project's server (feature "ssh"), or, with `existing`, use that key
   * file in the computer's ~/.ssh for it. Answered with "ssh.key".
   */
  SshKeyRef.extend({ type: z.literal("ssh.keygen"), requestId: RunnerRequestId, comment: z.string().max(200), existing: z.string().min(1).max(1024).optional() }),
  /** List the keys in the computer's ~/.ssh by name and fingerprint. Answered with "ssh.keylist". */
  z.object({ type: z.literal("ssh.keys"), requestId: RunnerRequestId }),
  /** Fetch a server's own keys (ssh-keyscan) for the person to confirm. Answered with "ssh.hostkeylist". */
  z.object({ type: z.literal("ssh.hostkeys"), requestId: RunnerRequestId, host: SshHostName, port: z.number().int().min(1).max(65535) }),
  /** Trust `hostKey` for this alias (replacing an earlier one) and try a login. Answered with "ssh.result". */
  z.object({ type: z.literal("ssh.test"), requestId: RunnerRequestId, target: SshTarget }),
  /** Run one command, which the person allowed. Answered with "ssh.result". */
  z.object({ type: z.literal("ssh.run"), requestId: RunnerRequestId, target: SshTarget, command: z.string().min(1).max(20_000) }),
  /** The server left the project: delete the key Myrel made for it and its known host. Answered with "ssh.result". */
  SshKeyRef.extend({ type: z.literal("ssh.forget"), requestId: RunnerRequestId }),
]);
export type ServerToRunner = z.infer<typeof ServerToRunner>;
/** What a task.start gives a CLI that runs as the thread's agent. */
export type AgentStart = NonNullable<Extract<ServerToRunner, { type: "task.start" }>["agent"]>;

// ---- REST ------------------------------------------------------------------

/** A computer paired with the user's account. */
export const Runner = RunnerInfo.extend({
  id: RunnerId,
  name: z.string(),
  /** null until the runner has connected once. */
  version: z.string().nullable(),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  createdAt: Timestamp,
  /** The computer's latest measurement, while it is online and its runner sends them (feature "stats"). */
  stats: RunnerStats.optional(),
});
export type Runner = z.infer<typeof Runner>;

/** Rename a computer, or change its runner's settings (sent to the computer). */
export const UpdateRunnerInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  settings: RunnerSettingsInput.optional(),
});
export type UpdateRunnerInput = z.infer<typeof UpdateRunnerInput>;

/** Ask a computer to update myrel-runner to the newest version. */
export const UpdateRunnerRequest = z.object({ now: z.boolean().default(false) });
export type UpdateRunnerRequest = z.infer<typeof UpdateRunnerRequest>;

/** GET /api/runners. */
export const RunnerList = z.object({
  runners: z.array(Runner),
  /** The newest myrel-runner on npm; null when it could not be looked up. */
  latestVersion: z.string().nullable(),
});
export type RunnerList = z.infer<typeof RunnerList>;

/** Shown in the web app; typed into `myrel-runner pair` within a few minutes. */
export const RunnerPairingCode = z.object({ code: z.string(), expiresAt: Timestamp });
export type RunnerPairingCode = z.infer<typeof RunnerPairingCode>;

/** Sent by `myrel-runner pair`, without a user session: the code is the proof. */
export const PairRunnerInput = z.object({
  code: z.string().trim().min(4).max(20),
  name: z.string().trim().min(1).max(80),
  hostname: z.string().max(255).default(""),
  platform: z.string().max(50).default(""),
});
export type PairRunnerInput = z.infer<typeof PairRunnerInput>;

export const PairRunnerResult = z.object({
  runner: z.object({ id: RunnerId, name: z.string() }),
  /** Long-lived secret the runner keeps on the computer. Shown once. */
  token: z.string(),
});
export type PairRunnerResult = z.infer<typeof PairRunnerResult>;

/** The local folder a project works in. */
export const ProjectWorkspace = z.object({
  projectId: ProjectId,
  runnerId: RunnerId,
  runnerName: z.string(),
  path: z.string(),
  /** Other folders on the same computer the agent may work in too. Anything else needs the person's OK. */
  folders: z.array(z.string()).default([]),
  cli: CliId,
  online: z.boolean(),
  /** The project's default computer: local work goes here unless a thread was set to another. */
  isDefault: z.boolean().default(true),
  /** How busy the computer is, only on the viewer's own computers while online (feature "stats"). */
  stats: RunnerStats.optional(),
});
export type ProjectWorkspace = z.infer<typeof ProjectWorkspace>;

/** Share or stop sharing a folder on one of your computers. */
export const RunnerFolderInput = z.object({ path: z.string().trim().min(1).max(1024) });
export type RunnerFolderInput = z.infer<typeof RunnerFolderInput>;

export const SetWorkspaceInput = z.object({
  runnerId: RunnerId,
  path: z.string().min(1).max(1024),
  cli: CliId,
  /**
   * Adds this computer's folder to the project next to its others (or changes it), instead of making
   * it the project's only local folder. The first one becomes the default.
   */
  add: z.boolean().optional(),
});
export type SetWorkspaceInput = z.infer<typeof SetWorkspaceInput>;

/** Adds one of the computer's shared folders to the project's other folders. */
export const WorkspaceFolderInput = z.object({
  path: z.string().min(1).max(1024),
  /** The computer whose local folder it goes with; the project's default one when left out. */
  runnerId: RunnerId.optional(),
});
export type WorkspaceFolderInput = z.infer<typeof WorkspaceFolderInput>;

/** Makes one of the project's computers its default. */
export const WorkspaceDefaultInput = z.object({ runnerId: RunnerId });
export type WorkspaceDefaultInput = z.infer<typeof WorkspaceDefaultInput>;

/** How many other folders a project can have besides its main one. */
export const MAX_WORKSPACE_FOLDERS = 20;

/** Whether myrel-runner version `a` is newer than `b` (major.minor.patch; pre-release tags are ignored). */
export function isNewerRunner(a: string, b: string): boolean {
  const parse = (v: string) => v.split("-")[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { CliId, RunnerAccess, RunnerFolder } from "@myrel/protocol";
import type { ClaudeAccount } from "./accounts";
import type { ClaudeSessionTotals } from "./clis";

/**
 * What the CLI may do without asking. read: look only. edit (default): change files, but not run
 * arbitrary commands. auto: Claude Code's auto mode or Codex's Approve for me; other CLIs treat it
 * like edit. full: anything, no prompts.
 */
export type Access = RunnerAccess;

export type RunnerConfig = {
  /** Origin of the Myrel server, e.g. https://myrel.example.com */
  server?: string;
  runnerId?: string;
  /** The runner's secret. Only ever sent to `server`. */
  token?: string;
  folders: RunnerFolder[];
  access: Access;
  /**
   * Run each thread's tasks in its own git worktree and branch when the folder is a git
   * repository, so threads working at the same time never touch each other's files. Default on.
   */
  worktrees?: boolean;
  /** Install newer versions by itself when no task is running (background runner only). Default off. */
  autoUpdate?: boolean;
  /** false: settings cannot be changed from Myrel, only here. Default on. */
  remoteSettings?: boolean;
  /** false: do not tell Myrel how busy this computer is (CPU, memory, disk; shown in Devices). Default on. */
  stats?: boolean;
  /**
   * Claude Code logins besides its own, each in its own config folder (`myrel-runner claude add`),
   * which a thread can choose to run with. Myrel only keeps their names and folders, never the login.
   */
  claudeAccounts?: ClaudeAccount[];
  /** The name of Claude Code's own login when there are others too, e.g. "Personal" (`claude rename default`). */
  claudeDefaultName?: string;
};

/** ~/.myrel-runner, or MYREL_RUNNER_HOME. Holds config.json (mode 600) and sessions.json. */
export function runnerHome(): string {
  return process.env.MYREL_RUNNER_HOME || join(homedir(), ".myrel-runner");
}

export const configPath = () => join(runnerHome(), "config.json");

/**
 * The saved config. MYREL_SERVER and MYREL_RUNNER_TOKEN override the saved pairing, so an
 * app that paired the runner itself (the desktop app) can start it without writing the token to disk.
 */
export async function loadConfig(): Promise<RunnerConfig> {
  const raw = await readJson<Partial<RunnerConfig>>(configPath());
  const config: RunnerConfig = { folders: [], access: "edit", ...raw };
  if (process.env.MYREL_SERVER) config.server = process.env.MYREL_SERVER;
  if (process.env.MYREL_RUNNER_TOKEN) config.token = process.env.MYREL_RUNNER_TOKEN;
  return config;
}

/** The runner's own credentials in its environment, which no process it starts may inherit. */
const RUNNER_SECRETS = ["MYREL_RUNNER_TOKEN"];

/**
 * The person's SSH agent: with it a CLI could reach any server their loaded keys open without asking.
 * SSH from a thread goes through Myrel instead, where each command is put to the person first.
 */
const PERSON_SECRETS = ["SSH_AUTH_SOCK"];

/**
 * The environment for a process the runner starts (an agent CLI, git, a version check): the runner's
 * own, minus its device token and the person's SSH agent. A task runs repository code (tests, builds,
 * scripts) that must never be able to read the token and connect as this computer.
 */
export function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of [...RUNNER_SECRETS, ...PERSON_SECRETS]) delete env[key];
  return env;
}

/**
 * Options for every git command the runner runs on its own in a folder an agent works in: settings
 * in that folder's git config must not make git start a program (an fsmonitor command or a hook).
 */
export const GIT_SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

export async function saveConfig(config: RunnerConfig): Promise<void> {
  // Never persist a token that only came from the environment.
  const saved = { ...config };
  if (process.env.MYREL_RUNNER_TOKEN && saved.token === process.env.MYREL_RUNNER_TOKEN) {
    saved.token = (await readJson<Partial<RunnerConfig>>(configPath()))?.token;
  }
  await writeJson(configPath(), saved);
}

/** Adds a folder (resolved to an absolute path). Returns false if it was already shared. */
export function shareFolder(config: RunnerConfig, folder: string): boolean {
  const path = resolve(folder);
  if (config.folders.some((f) => f.path === path)) return false;
  config.folders.push({ path, name: basename(path) || path });
  return true;
}

export function unshareFolder(config: RunnerConfig, folder: string): boolean {
  const path = resolve(folder);
  const before = config.folders.length;
  config.folders = config.folders.filter((f) => f.path !== path);
  return config.folders.length !== before;
}

/** Per-thread CLI session ids, so later tasks in a thread continue the same conversation. */
/**
 * A thread's CLI session, the task whose turn it last ran, and the folder it ran in (`cwd`; none in
 * sessions saved before runners kept it): a session is continued only in the folder it ran in.
 */
export type StoredSession = {
  id: string;
  task?: string;
  cwd?: string;
  /** Claude Code's running totals when the session's last run ended with a result (see claudeModelMs). */
  totals?: ClaudeSessionTotals;
};

export class SessionStore {
  constructor(private readonly path = join(runnerHome(), "sessions.json")) {}

  async get(threadId: string, cli: CliId = "claude", account?: string): Promise<StoredSession | undefined> {
    const value = (await readJson<Record<string, string | StoredSession>>(this.path))?.[sessionKey(threadId, cli, account)];
    // Runners before 0.11.1 kept only the id.
    return typeof value === "string" ? { id: value } : value;
  }

  /** Every session Myrel's threads run in, of any CLI. */
  async ids(): Promise<Set<string>> {
    const all = (await readJson<Record<string, string | StoredSession>>(this.path)) ?? {};
    return new Set(Object.values(all).map((s) => (typeof s === "string" ? s : s.id)));
  }

  async set(threadId: string, cli: CliId, session: StoredSession, account?: string): Promise<void> {
    const all = (await readJson<Record<string, string | StoredSession>>(this.path)) ?? {};
    all[sessionKey(threadId, cli, account)] = session;
    await writeJson(this.path, all);
  }
}

/**
 * Claude Code's sessions keep the bare thread id they always had. A session lives in its login's
 * config folder, so another login (`<cli>@<account>:`) never resumes it: switching starts a new one.
 */
export const sessionKey = (threadId: string, cli: CliId, account?: string) =>
  account ? `${cli}@${account}:${threadId}` : cli === "claude" ? threadId : `${cli}:${threadId}`;

export async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/** Written to a temp file and renamed, readable by the owner only: it can hold the runner token. */
/** Tells apart the temporary files of writes that overlap in this process. */
let writes = 0;

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(runnerHome(), { recursive: true, mode: 0o700 });
  // One temporary file per write: two overlapping writes to one path (a session saved early and again
  // at the end of a turn) shared one before, so a rename could move the other's half-written file into
  // place and the next read failed with "Unexpected end of JSON input".
  const tmp = `${path}.${process.pid}.${++writes}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

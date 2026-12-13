import { execFile } from "node:child_process";
import { CLI_UPDATE_WAIT_MS, type CliId, type CliUpdateState } from "@myrel/protocol";
import { childEnv } from "./config";

/** How long a CLI's own update command may run before it is stopped. */
export const CLI_UPDATE_TIMEOUT_MS = 10 * 60 * 1000;
/** How long how an update ended stays on the Devices page. */
export const CLI_UPDATE_SHOWN_MS = 60 * 60 * 1000;

/** A CLI's own update command; `refused`: output meaning it installed nothing and only said how to. */
export type UpdateCommand = { bin: string; args: string[]; refused?: RegExp };

/** What running a CLI's update command printed, and whether it ended well. */
export type CliUpdateRun = { ok: boolean; output: string };

export type CliUpdaterOptions = {
  /** The CLI's update command (its binary and arguments), or undefined when it has none. */
  command: (cli: CliId) => UpdateCommand | undefined;
  /** What `<bin> --version` prints now, or null when it does not run. */
  version: (cli: CliId) => Promise<string | null>;
  /** How many tasks run with this CLI right now. */
  running: (cli: CliId) => number;
  /** Tells the server how an update goes (null: nothing to show any more). */
  report: (cli: CliId, update: CliUpdateState | null) => void;
  /** After an update ended: the CLI list is looked at again, so its new version shows. */
  done?: (cli: CliId) => Promise<void>;
  log: (line: string) => void;
  // For tests.
  run?: (bin: string, args: string[]) => Promise<CliUpdateRun>;
  pollMs?: number;
  waitMs?: number;
  now?: () => number;
};

/**
 * Updates a CLI on this computer with its own update command, when its owner asks in Devices: waits
 * for the tasks running with that CLI (at most CLI_UPDATE_WAIT_MS, then gives up and says why), runs
 * the command, and reports the version it ends with. Tasks for the CLI that arrive while its command
 * runs wait for it (ready), so none starts a half-installed copy. The command is the runner's own;
 * Myrel only names the CLI.
 */
export class CliUpdater {
  private readonly states = new Map<CliId, CliUpdateState>();
  /** CLIs whose update command runs now, and when it ends. */
  private readonly gates = new Map<CliId, Promise<void>>();
  private readonly clearing = new Map<CliId, ReturnType<typeof setTimeout>>();

  constructor(private readonly opts: CliUpdaterOptions) {}

  private get now() {
    return (this.opts.now ?? Date.now)();
  }

  /** Whether this CLI has an update command the runner knows. */
  updatable(cli: CliId): boolean {
    return !!this.opts.command(cli);
  }

  /** The CLI's update in progress, or how the last one ended, for hello. */
  state(cli: CliId): CliUpdateState | undefined {
    return this.states.get(cli);
  }

  /** Resolves once the CLI's update command (if one runs) has ended. */
  ready(cli: CliId): Promise<void> {
    return this.gates.get(cli) ?? Promise.resolve();
  }

  /**
   * Starts updating the CLI, from the version installed now. An update already under way is
   * returned as it is. Throws when the CLI has no update command of its own.
   */
  request(cli: CliId, from: string | null): CliUpdateState {
    const current = this.states.get(cli);
    if (current && (current.state === "waiting" || current.state === "updating")) return current;
    const command = this.opts.command(cli);
    if (!command) throw new Error(`This CLI has no update command of its own; update it the way it was installed.`);
    clearTimeout(this.clearing.get(cli));
    const running = this.opts.running(cli);
    const state: CliUpdateState = running
      ? { state: "waiting", from, running, at: new Date(this.now).toISOString() }
      : { state: "updating", from, at: new Date(this.now).toISOString() };
    this.states.set(cli, state);
    void this.go(cli, command, from);
    return state;
  }

  private set(cli: CliId, state: CliUpdateState) {
    this.states.set(cli, state);
    this.opts.report(cli, state);
  }

  private async go(cli: CliId, command: UpdateCommand, from: string | null) {
    const { log } = this.opts;
    const until = this.now + (this.opts.waitMs ?? CLI_UPDATE_WAIT_MS);
    let running = this.opts.running(cli);
    if (running) log(`Updating ${command.bin} once its ${running} running task(s) finish (from Myrel)`);
    while (running > 0) {
      if (this.now >= until) {
        log(`✗ Did not update ${command.bin}: ${running} task(s) still running`);
        this.finish(cli, {
          state: "failed",
          from,
          running,
          message: `${running} task(s) were still running with it after ${Math.round((this.opts.waitMs ?? CLI_UPDATE_WAIT_MS) / 60_000)} minutes, so it was not updated. Try again when they finish.`,
          at: new Date(this.now).toISOString(),
        });
        return;
      }
      await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 2000));
      const now = this.opts.running(cli);
      if (now !== running && now > 0) this.set(cli, { state: "waiting", from, running: now, at: new Date(this.now).toISOString() });
      running = now;
    }
    let release!: () => void;
    this.gates.set(cli, new Promise<void>((r) => (release = r)));
    try {
      this.set(cli, { state: "updating", from, at: new Date(this.now).toISOString() });
      log(`Updating ${command.bin}: ${[command.bin, ...command.args].join(" ")} (from Myrel)`);
      const result = await (this.opts.run ?? runUpdate)(command.bin, command.args).catch(
        (err: unknown): CliUpdateRun => ({ ok: false, output: err instanceof Error ? err.message : String(err) }),
      );
      const to = await this.opts.version(cli).catch(() => null);
      const refused = result.ok && command.refused ? matchingLine(result.output, command.refused) : null;
      if (refused) {
        log(`✗ ${command.bin} did not update: ${refused}`);
        this.finish(cli, { state: "failed", from, to, message: refused, at: new Date(this.now).toISOString() });
      } else if (!result.ok) {
        log(`✗ ${command.bin} update failed: ${lastLine(result.output)}`);
        this.finish(cli, { state: "failed", from, to, message: lastLine(result.output) || "The update command failed.", at: new Date(this.now).toISOString() });
      } else {
        log(to && to !== from ? `✓ Updated ${command.bin}: ${from ?? "?"} → ${to}` : `✓ ${command.bin} is already the newest (${to ?? from ?? "?"})`);
        const changed = !!to && to !== from;
        // What the CLI said when nothing changed ("Already up to date", or how it wants to be updated).
        const said = changed ? "" : lastLine(result.output);
        this.finish(cli, { state: changed ? "updated" : "current", from, to, ...(said && { message: said }), at: new Date(this.now).toISOString() });
      }
      await this.opts.done?.(cli).catch(() => {});
    } finally {
      this.gates.delete(cli);
      release();
    }
  }

  /** An ended update shows for a while, then goes. */
  private finish(cli: CliId, state: CliUpdateState) {
    this.set(cli, state);
    const timer = setTimeout(() => {
      if (this.states.get(cli) !== state) return;
      this.states.delete(cli);
      this.opts.report(cli, null);
    }, CLI_UPDATE_SHOWN_MS);
    timer.unref?.();
    this.clearing.set(cli, timer);
  }

  /** Stops the timers, when the runner stops. */
  stop() {
    for (const timer of this.clearing.values()) clearTimeout(timer);
  }
}

function lines(output: string): string[] {
  return (
    output
      // Colors and cursor moves.
      .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
      .split(/\r?\n|\r/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
}

/** The first line of the output that matches, cut to fit the state's message. */
function matchingLine(output: string, pattern: RegExp): string | null {
  return lines(output).find((l) => pattern.test(l))?.slice(0, 500) ?? null;
}

/** The last line of a command's output worth showing, cut to fit the state's message. */
export function lastLine(output: string): string {
  return (lines(output).at(-1) ?? "").slice(0, 500);
}

/**
 * Runs the update command with no input (a question it asks gets end-of-file rather than waiting
 * forever) and without the runner's own secrets in its environment.
 */
function runUpdate(bin: string, args: string[]): Promise<CliUpdateRun> {
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      { timeout: CLI_UPDATE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: childEnv(), shell: process.platform === "win32", windowsHide: true },
      (err, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`;
        if (!err) return resolve({ ok: true, output });
        const killed = (err as { killed?: boolean }).killed;
        resolve({ ok: false, output: killed ? `${output}\nThe update command did not finish within ${CLI_UPDATE_TIMEOUT_MS / 60_000} minutes.` : `${output}\n${stderr.trim() ? "" : err.message}` });
      },
    );
    child.stdin?.end();
  });
}

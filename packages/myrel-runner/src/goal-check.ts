import { execFile, spawn } from "node:child_process";
import { mkdir, readdir, realpath, rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import { childEnv, GIT_SAFE, runnerHome } from "./config";

const run = promisify(execFile);

/** The longest output sent back: its end, where a failure is. The protocol allows 20,000 characters. */
const OUTPUT_CHARS = 16_000;
/** How long fetching the default branch or one of the goal's branches may take, at most. */
const FETCH_MS = 120_000;
/** The most a single local git step (worktree, merge) may take; never more than the check has left. */
const GIT_STEP_MS = 60_000;

/** What the server asks for (ServerToRunner "goal.check"), less its request id. */
export type GoalCheckInput = {
  checkId: string;
  /** The project's shared folder, already checked against this computer's shared folders. */
  folder: string;
  /**
   * The goal's pull request branches, each at the commit its pull request is at ("" when unknown), with
   * its number. Only branches of the repository itself are fetched, never a fork's pull request head.
   */
  branches: { name: string; sha: string; pull?: number }[];
  command: string;
  timeoutSec: number;
};

/** How it ended (RunnerToServer "goal.check", less its ids). */
export type GoalCheckOutcome = { ran: boolean; passed: boolean; code: number | null; output: string; base: string; branches: number };

// Never ask for a password: a fetch that needs one fails and the local commits are used.
const gitEnv = () => childEnv({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
const git = (cwd: string, args: string[], timeout = 60_000) =>
  run("git", ["-C", cwd, ...GIT_SAFE, ...args], { maxBuffer: 4 * 1024 * 1024, env: gitEnv(), timeout }).then((r) => r.stdout.trim());
const commitOf = (cwd: string, ref: string) => git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => null);
const ident = ["-c", "user.name=myrel-runner", "-c", "user.email=runner@localhost", "-c", "commit.gpgSign=false"];

/**
 * Fetches one branch of origin into its remote-tracking ref. The full refspec keeps a name from ever
 * being read as an option; a name git would not accept as a branch is not fetched at all.
 */
async function fetchBranch(root: string, name: string, ms: number): Promise<void> {
  await git(root, ["check-ref-format", "--branch", name]);
  await git(root, ["fetch", "--no-tags", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`], ms);
}

const tail = (text: string) => (text.length <= OUTPUT_CHARS ? text : `…${text.slice(-OUTPUT_CHARS)}`);

/** The remote's default branch, e.g. "main": what origin/HEAD points at, else main or master. */
async function defaultBranch(root: string): Promise<string | null> {
  const head = await git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).catch(() => null);
  if (head?.startsWith("refs/remotes/origin/")) return head.slice("refs/remotes/origin/".length);
  for (const name of ["main", "master"]) {
    if (await commitOf(root, `refs/remotes/origin/${name}`)) return name;
  }
  return null;
}

/**
 * Runs a standing goal's check command (feature "goal-check"): in a throwaway worktree of the
 * repository's default branch as it is on the remote now, with the goal's pull request branches
 * merged in at the commits their pull requests are at, so "done" does not wait for anyone to merge.
 * The command gets the same environment as the CLIs (none of the runner's own secrets), runs in the
 * same subfolder of the worktree as `folder` is of the repository. The time limit covers the whole
 * request, fetches, the worktree and merges included, since Myrel stops waiting for the answer soon
 * after it: no step starts once it is used up and the command gets whatever is left. The worktree is
 * removed after the answer, not before it (see goalCheckCleanup). Never throws: anything that keeps
 * the command from running comes back as ran: false with the reason.
 */
export async function runGoalCheck(input: GoalCheckInput): Promise<GoalCheckOutcome> {
  const limitMs = input.timeoutSec * 1000;
  const deadline = Date.now() + limitMs;
  const left = () => deadline - Date.now();
  /** A fetch gets at most FETCH_MS, a local git step GIT_STEP_MS, and never more than the time left. */
  const fetchMs = () => Math.max(1, Math.min(FETCH_MS, left()));
  const stepMs = () => Math.max(1, Math.min(GIT_STEP_MS, left()));
  const notRun = (output: string, base = ""): GoalCheckOutcome => ({ ran: false, passed: false, code: null, output, base, branches: 0 });
  const usedUp = (base: string) =>
    notRun(`Preparing the check (fetching, the worktree, merging) used up its ${minutes(limitMs)} limit, so the command did not start.`, base);
  // A check waits for the cleanup of the one before, so two do not touch the repository's worktrees at
  // once; never past its own limit, though.
  let waited: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([cleanup, new Promise((r) => (waited = setTimeout(r, limitMs)))]);
  clearTimeout(waited);
  const root = await git(input.folder, ["rev-parse", "--show-toplevel"])
    .then((r) => realpath(r))
    .catch(() => null);
  if (!root) return notRun(`${input.folder} is not in a git repository, so there is no default branch to check.`);

  // The default branch as it is on the remote now; offline, as last fetched.
  const name = await defaultBranch(root);
  const notes: string[] = [];
  if (name && left() > 0) {
    await fetchBranch(root, name, fetchMs()).catch(() =>
      notes.push(`Could not fetch ${name} from origin; checked it as last fetched on this computer.`),
    );
  }
  const baseSha = (name && (await commitOf(root, `refs/remotes/origin/${name}`))) || (await commitOf(root, "HEAD"));
  if (!baseSha) return notRun("The repository has no commit to check.");
  const base = `${name ?? "HEAD"}@${baseSha.slice(0, 7)}`;

  // Each branch at the commit its pull request is at: fetched when this computer does not have it.
  const merges: { name: string; sha: string }[] = [];
  for (const b of input.branches) {
    let sha = b.sha && (await commitOf(root, b.sha));
    if (!sha && left() <= 0) return usedUp(base);
    if (!sha) {
      // Only from the repository's own branches: a pull request's head from a fork (refs/pull/<n>/head)
      // is never fetched, since the command would run its code on this computer. Myrel leaves those out.
      await fetchBranch(root, b.name, fetchMs()).catch(() => {});
      sha = b.sha
        ? await commitOf(root, b.sha)
        : ((await commitOf(root, `refs/remotes/origin/${b.name}`)) ?? (await commitOf(root, `refs/heads/${b.name}`)));
    }
    if (!sha) {
      return notRun(
        `The branch ${b.name}${b.sha ? ` at ${b.sha.slice(0, 7)}` : ""} is not on this computer and could not be fetched from origin.${b.pull ? " Pull requests from forks are not merged into goal checks." : ""}`,
        base,
      );
    }
    merges.push({ name: b.name, sha });
  }

  const parent = join(runnerHome(), "goal-checks");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = join(await realpath(parent), `${basename(root)}-${input.checkId.replace(/[^\w-]/g, "").slice(0, 12) || "check"}`);
  await rm(path, { recursive: true, force: true });
  if (left() <= 0) return usedUp(base);
  try {
    await git(root, ["worktree", "add", "--detach", path, baseSha], stepMs());
  } catch (err) {
    removeLater(root, path);
    if (left() <= 0) return usedUp(base);
    return notRun(`Could not make a worktree for the check: ${err instanceof Error ? err.message : String(err)}`, base);
  }
  try {
    for (const m of merges) {
      if (left() <= 0) return usedUp(base);
      try {
        await git(path, [...ident, "merge", "--no-edit", "--no-ff", "-m", `Goal check: merge ${m.name}`, m.sha], stepMs());
      } catch {
        if (left() <= 0) return usedUp(base);
        const files = await git(path, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
        return notRun(
          `The branch ${m.name} does not merge cleanly onto ${base}${files ? ` (conflicts in ${files.split("\n").slice(0, 10).join(", ")})` : ""}. Bring the default branch into it first.`,
          base,
        );
      }
    }
    const cwd = join(path, relative(root, await realpath(input.folder)));
    // Whatever is left, however little: a quick command still fits in a second.
    const remaining = left();
    if (remaining <= 0) return usedUp(base);
    const result = await runCommand(input.command, cwd, remaining, limitMs);
    const output = [...notes, result.output].filter(Boolean).join("\n");
    return { ran: true, passed: result.code === 0, code: result.code, output: tail(output), base, branches: merges.length };
  } finally {
    // After the answer: a slow removal must not hold back a result Myrel stops waiting for.
    removeLater(root, path);
  }
}

/** The removal of the last check's worktree, still running after its answer went out. */
let cleanup: Promise<void> = Promise.resolve();

/** Settles once the last check's worktree is gone (for the next check, and tests). */
export function goalCheckCleanup(): Promise<void> {
  return cleanup;
}

/** Removes a check's worktree in the background, after the ones before it. */
function removeLater(root: string, path: string): void {
  cleanup = cleanup.then(async () => {
    await git(root, ["worktree", "remove", "--force", path]).catch(() => {});
    await rm(path, { recursive: true, force: true }).catch(() => {});
    await git(root, ["worktree", "prune"]).catch(() => {});
  });
}

/**
 * Removes what checks left behind when the runner stopped during one (each check removes its own
 * worktree otherwise): the folders under goal-checks and their entries in each repository. Called at
 * start, when no check runs.
 */
export async function cleanGoalChecks(): Promise<void> {
  const parent = join(runnerHome(), "goal-checks");
  const left = await readdir(parent).catch(() => [] as string[]);
  for (const name of left) {
    const path = join(parent, name);
    // The repository the worktree belongs to, so its record of the worktree goes too.
    // Only the folder itself: a leftover that is no worktree must not find a repository above it.
    const common = await run("git", ["-C", path, ...GIT_SAFE, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      env: { ...gitEnv(), GIT_CEILING_DIRECTORIES: parent },
      timeout: 60_000,
    })
      .then((r) => r.stdout.trim())
      .catch(() => null);
    await rm(path, { recursive: true, force: true }).catch(() => {});
    if (common) await run("git", ["--git-dir", common, ...GIT_SAFE, "worktree", "prune"], { env: gitEnv(), timeout: 60_000 }).catch(() => {});
  }
}

/** How long output may still arrive after the shell exits, from processes that escaped its group. */
const DRAIN_MS = 2_000;

const minutes = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000}-minute` : `${Math.round(ms / 1000)}-second`);

/**
 * Stops the command's whole process group. On Windows only the shell's own tree while it runs (the
 * time limit): once the shell has exited, taskkill can no longer reach what it left running in the
 * background, which then runs on until it ends by itself.
 */
function stopTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Runs `command` in a shell; its output (both streams) and exit code; code null when it was stopped
 * after `ms` (what was left of the check's limit, `limitMs`). The result is the shell's exit: whatever
 * the command left running in the background is stopped then (not on Windows, see stopTree), so it
 * neither holds the result back nor runs on after the worktree is removed.
 */
function runCommand(command: string, cwd: string, ms: number, limitMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    const add = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      // Only the end is kept; the front is dropped as it grows.
      if (output.length > OUTPUT_CHARS * 2) output = output.slice(-OUTPUT_CHARS);
    };
    // The person approved this command on a card in Myrel to run on this computer: running it is the
    // feature. Its own process group (not on Windows), so stopping it also stops what it started.
    const child = spawn(command, { cwd, shell: true, env: childEnv({ CI: "1" }), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let settled = false;
    const finish = (code: number | null, note = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, output: `${output}${note ? `\n${note}` : ""}`.trim() });
    };
    const timer = setTimeout(() => {
      stopTree(child.pid);
      finish(null, `Stopped at the check's ${minutes(limitMs)} limit.`);
    }, ms);
    child.on("error", (err) => finish(127, err.message));
    child.on("exit", (code, signal) => {
      // Ended by the time limit: finish has already run.
      if (settled) return;
      const exit = code ?? (signal ? 128 : 1);
      // What it started in the background goes with it; the output still in the pipes is read first.
      stopTree(child.pid);
      const drained = setTimeout(() => finish(exit), DRAIN_MS);
      child.on("close", () => {
        clearTimeout(drained);
        finish(exit);
      });
    });
  });
}

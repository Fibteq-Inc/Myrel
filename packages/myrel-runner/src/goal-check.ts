import { execFile, spawn } from "node:child_process";
import { mkdir, realpath, rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import { childEnv, runnerHome } from "./config";

const run = promisify(execFile);

/** The longest output sent back: its end, where a failure is. The protocol allows 20,000 characters. */
const OUTPUT_CHARS = 16_000;
/** How long fetching the default branch or one of the goal's branches may take. */
const FETCH_MS = 120_000;

/** What the server asks for (ServerToRunner "goal.check"), less its request id. */
export type GoalCheckInput = {
  checkId: string;
  /** The project's shared folder, already checked against this computer's shared folders. */
  folder: string;
  /** The goal's pull request branches, each at the commit its pull request is at ("" when unknown). */
  branches: { name: string; sha: string }[];
  command: string;
  timeoutSec: number;
};

/** How it ended (RunnerToServer "goal.check", less its ids). */
export type GoalCheckOutcome = { ran: boolean; passed: boolean; code: number | null; output: string; base: string; branches: number };

// Never ask for a password: a fetch that needs one fails and the local commits are used.
const gitEnv = () => childEnv({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
const git = (cwd: string, args: string[], timeout = 60_000) =>
  run("git", ["-C", cwd, ...args], { maxBuffer: 4 * 1024 * 1024, env: gitEnv(), timeout }).then((r) => r.stdout.trim());
const commitOf = (cwd: string, ref: string) => git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => null);
const ident = ["-c", "user.name=myrel-runner", "-c", "user.email=runner@localhost", "-c", "commit.gpgSign=false"];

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
 * same subfolder of the worktree as `folder` is of the repository, and is stopped after its time
 * limit. The worktree is removed afterwards. Never throws: anything that keeps the command from
 * running comes back as ran: false with the reason.
 */
export async function runGoalCheck(input: GoalCheckInput): Promise<GoalCheckOutcome> {
  const notRun = (output: string, base = ""): GoalCheckOutcome => ({ ran: false, passed: false, code: null, output, base, branches: 0 });
  const root = await git(input.folder, ["rev-parse", "--show-toplevel"])
    .then((r) => realpath(r))
    .catch(() => null);
  if (!root) return notRun(`${input.folder} is not in a git repository, so there is no default branch to check.`);

  // The default branch as it is on the remote now; offline, as last fetched.
  const name = await defaultBranch(root);
  const notes: string[] = [];
  if (name) {
    await git(root, ["fetch", "--no-tags", "--quiet", "origin", name], FETCH_MS).catch(() =>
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
    if (!sha) {
      await git(root, ["fetch", "--no-tags", "--quiet", "origin", b.name], FETCH_MS).catch(() => {});
      sha = b.sha
        ? await commitOf(root, b.sha)
        : ((await commitOf(root, `refs/remotes/origin/${b.name}`)) ?? (await commitOf(root, `refs/heads/${b.name}`)));
    }
    if (!sha) {
      return notRun(
        `The branch ${b.name}${b.sha ? ` at ${b.sha.slice(0, 7)}` : ""} is not on this computer and could not be fetched from origin.`,
        base,
      );
    }
    merges.push({ name: b.name, sha });
  }

  const parent = join(runnerHome(), "goal-checks");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = join(await realpath(parent), `${basename(root)}-${input.checkId.replace(/[^\w-]/g, "").slice(0, 12) || "check"}`);
  await rm(path, { recursive: true, force: true });
  try {
    await git(root, ["worktree", "add", "--detach", path, baseSha]);
  } catch (err) {
    return notRun(`Could not make a worktree for the check: ${err instanceof Error ? err.message : String(err)}`, base);
  }
  try {
    for (const m of merges) {
      try {
        await git(path, [...ident, "merge", "--no-edit", "--no-ff", "-m", `Goal check: merge ${m.name}`, m.sha]);
      } catch {
        const files = await git(path, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
        return notRun(
          `The branch ${m.name} does not merge cleanly onto ${base}${files ? ` (conflicts in ${files.split("\n").slice(0, 10).join(", ")})` : ""}. Bring the default branch into it first.`,
          base,
        );
      }
    }
    const cwd = join(path, relative(root, await realpath(input.folder)));
    const result = await runCommand(input.command, cwd, input.timeoutSec * 1000);
    const output = [...notes, result.output].filter(Boolean).join("\n");
    return { ran: true, passed: result.code === 0, code: result.code, output: tail(output), base, branches: merges.length };
  } finally {
    await git(root, ["worktree", "remove", "--force", path]).catch(() => {});
    await rm(path, { recursive: true, force: true }).catch(() => {});
    await git(root, ["worktree", "prune"]).catch(() => {});
  }
}

/** Runs `command` in a shell; its output (both streams) and exit code; code null when it was stopped at `limitMs`. */
function runCommand(command: string, cwd: string, limitMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    const add = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      // Only the end is kept; the front is dropped as it grows.
      if (output.length > OUTPUT_CHARS * 2) output = output.slice(-OUTPUT_CHARS);
    };
    // Its own process group (not on Windows), so stopping it also stops what it started.
    const child = spawn(command, { cwd, shell: true, env: childEnv({ CI: "1" }), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let stopped = false;
    const timer = setTimeout(() => {
      stopped = true;
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }, limitMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 127, output: `${output}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (stopped) return resolve({ code: null, output: `${output}\nStopped after ${Math.round(limitMs / 60_000)} minutes.`.trim() });
      resolve({ code: code ?? 1, output: output.trim() });
    });
  });
}

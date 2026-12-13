import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanGoalChecks, goalCheckCleanup, runGoalCheck } from "../src/goal-check";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgSign=false", ...args], { encoding: "utf8" }).trim();

let home: string;
/** The computer's checkout, cloned from `origin`. */
let repo: string;
/** Another person's clone, to push work this computer has not seen. */
let other: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "myrel-goal-")));
  process.env.MYREL_RUNNER_HOME = join(home, ".runner");
  const seed = join(home, "seed");
  await mkdir(join(seed, "web"), { recursive: true });
  git(seed, "init", "-q", "-b", "main");
  await writeFile(join(seed, "web", "a.txt"), "a\n");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "init");
  execFileSync("git", ["clone", "-q", "--bare", seed, join(home, "origin.git")]);
  execFileSync("git", ["clone", "-q", join(home, "origin.git"), join(home, "repo")]);
  execFileSync("git", ["clone", "-q", join(home, "origin.git"), join(home, "other")]);
  repo = join(home, "repo");
  other = join(home, "other");
});
afterEach(() => void delete process.env.MYREL_RUNNER_HOME);

/** A commit on `branch` in the other clone, pushed to origin; its sha. */
async function push(branch: string, file: string, text: string, from = "main"): Promise<string> {
  git(other, "checkout", "-q", "-B", branch, `origin/${from}`);
  await writeFile(join(other, file), text);
  git(other, "add", ".");
  git(other, "commit", "-qm", `${branch}: ${file}`);
  git(other, "push", "-q", "origin", `${branch}`);
  return git(other, "rev-parse", "HEAD");
}

const check = (input: Partial<Parameters<typeof runGoalCheck>[0]>) =>
  runGoalCheck({ checkId: "chk-1", folder: repo, branches: [], command: "true", timeoutSec: 60, ...input });

describe.skipIf(process.platform === "win32")("a goal's check command", { timeout: 30_000 }, () => {
  it("runs on the remote's default branch with the goal's branches merged, then removes its worktree", async () => {
    // Work this computer has not fetched: a newer main and a pull request branch.
    const main = await push("main", "web/main.txt", "main\n");
    const sha = await push("feat", "web/feat.txt", "feat\n");
    const out = await check({ branches: [{ name: "feat", sha }], command: "test -f web/main.txt && test -f web/feat.txt && echo both there" });
    expect(out).toMatchObject({ ran: true, passed: true, code: 0, branches: 1, base: `main@${main.slice(0, 7)}` });
    expect(out.output).toContain("both there");
    // The worktree goes after the answer.
    await goalCheckCleanup();
    expect(await readdir(join(home, ".runner", "goal-checks"))).toEqual([]);
    expect(git(repo, "worktree", "list")).not.toContain("goal-checks");
    // The person's own checkout is left as it was.
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("runs in the same subfolder as the shared folder", async () => {
    const out = await check({ folder: join(repo, "web"), command: "test -f a.txt" });
    expect(out).toMatchObject({ ran: true, passed: true });
  });

  it("reports a failing command with its exit code and the end of its output", async () => {
    const out = await check({ command: "echo FAIL src/settings.test.tsx; exit 3" });
    expect(out).toMatchObject({ ran: true, passed: false, code: 3 });
    expect(out.output).toContain("FAIL src/settings.test.tsx");
  });

  it("stops a command at its time limit and counts it as failed", async () => {
    const out = await check({ command: "sleep 30", timeoutSec: 3 });
    expect(out).toMatchObject({ ran: true, passed: false, code: null });
    expect(out.output).toContain("Stopped at the check's 3-second limit");
  });

  it("does not run when a branch does not merge cleanly", async () => {
    const a = await push("one", "web/a.txt", "one\n");
    const b = await push("two", "web/a.txt", "two\n");
    const out = await check({ branches: [{ name: "one", sha: a }, { name: "two", sha: b }], command: "touch ran" });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("two does not merge cleanly");
    expect(out.output).toContain("web/a.txt");
    await goalCheckCleanup();
    expect(await readdir(join(home, ".runner", "goal-checks"))).toEqual([]);
  });

  it("does not run when a branch's commit cannot be found", async () => {
    const out = await check({ branches: [{ name: "gone", sha: "0123456789abcdef0123456789abcdef01234567" }] });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("gone at 0123456");
  });

  it("does not run outside a git repository", async () => {
    const plain = join(home, "plain");
    await mkdir(plain);
    const out = await check({ folder: plain });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("not in a git repository");
  });

  it("uses the default branch as last fetched when origin cannot be reached", async () => {
    git(repo, "remote", "set-url", "origin", join(home, "missing.git"));
    const out = await check({ command: "test -f web/a.txt" });
    expect(out).toMatchObject({ ran: true, passed: true });
    expect(out.output).toContain("Could not fetch main");
  });
  it("ends with the command, stopping what it left running in the background", async () => {
    const started = Date.now();
    const out = await check({ command: `(sleep 3; echo late > ${join(home, "late.txt")}) & echo done`, timeoutSec: 20 });
    expect(out).toMatchObject({ ran: true, passed: true, code: 0 });
    expect(out.output).toContain("done");
    expect(Date.now() - started).toBeLessThan(10_000);
    // The background job went with it, so it did not run on after the worktree was removed.
    await new Promise((r) => setTimeout(r, 4_000));
    await expect(readFile(join(home, "late.txt"), "utf8")).rejects.toThrow();
  });

  it("never fetches a fork's pull request from its pull ref, and runs nothing then", async () => {
    // A fork's branch is not on origin; GitHub keeps its head at refs/pull/<n>/head.
    git(other, "checkout", "-q", "-B", "fork-work", "origin/main");
    await writeFile(join(other, "web", "fork.txt"), "fork\n");
    git(other, "add", ".");
    git(other, "commit", "-qm", "fork");
    const sha = git(other, "rev-parse", "HEAD");
    git(other, "push", "-q", "origin", "HEAD:refs/pull/7/head");
    const out = await check({ branches: [{ name: "fork-work", sha, pull: 7 }], command: "touch ran.txt" });
    expect(out).toMatchObject({ ran: false, passed: false, branches: 0 });
    expect(out.output).toContain("Pull requests from forks are not merged into goal checks.");
    // The fork's commit never reached this computer.
    expect(() => execFileSync("git", ["-C", repo, "cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" })).toThrow();
  });

  it("does not fetch a branch name git could read as an option", async () => {
    const out = await check({ branches: [{ name: "--upload-pack=touch pwned", sha: "" }] });
    expect(out.ran).toBe(false);
    expect(await readdir(repo)).not.toContain("pwned");
  });

  it("removes at start what a check stopped in the middle left behind", async () => {
    const left = join(home, ".runner", "goal-checks", "repo-old");
    await mkdir(join(home, ".runner", "goal-checks"), { recursive: true });
    git(repo, "worktree", "add", "-q", "--detach", left);
    await cleanGoalChecks();
    expect(await readdir(join(home, ".runner", "goal-checks"))).toEqual([]);
    expect(git(repo, "worktree", "list")).not.toContain("goal-checks");
  });
  it("counts fetching and merging toward the time limit, giving the command only what is left", async () => {
    // A fetch that takes 2 s out of a 4 s limit: a 3 s command no longer fits, though it would alone.
    const hook = join(home, "slow-upload-pack");
    await writeFile(hook, "#!/bin/sh\nsleep 2\nexec git-upload-pack \"$@\"\n", { mode: 0o755 });
    git(repo, "config", "remote.origin.uploadpack", hook);
    const started = Date.now();
    const out = await check({ command: "sleep 3", timeoutSec: 4 });
    expect(out).toMatchObject({ ran: true, passed: false, code: null });
    expect(Date.now() - started).toBeLessThan(6_000);
  });

  it("still starts a quick command with the little time preparing left", async () => {
    // A fetch that takes 2 s out of a 3 s limit: about a second is left, enough for a quick command.
    const hook = join(home, "slow-upload-pack");
    await writeFile(hook, "#!/bin/sh\nsleep 2\nexec git-upload-pack \"$@\"\n", { mode: 0o755 });
    git(repo, "config", "remote.origin.uploadpack", hook);
    const out = await check({ command: "echo quick", timeoutSec: 3 });
    expect(out).toMatchObject({ ran: true, passed: true, code: 0 });
    expect(out.output).toContain("quick");
  });

  it("does not start the command when preparing it used up the limit", async () => {
    // The fetch is stopped at the limit, and nothing after it starts.
    const hook = join(home, "slow-upload-pack");
    await writeFile(hook, "#!/bin/sh\nsleep 5\nexec git-upload-pack \"$@\"\n", { mode: 0o755 });
    git(repo, "config", "remote.origin.uploadpack", hook);
    const started = Date.now();
    const out = await check({ command: "touch ran", timeoutSec: 2 });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("used up its 2-second limit");
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("stops making the worktree at the limit and answers without waiting for its removal", async () => {
    // Making the worktree runs the repository's post-checkout hook: here a slow one.
    const hooks = join(repo, ".git", "hooks");
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, "post-checkout"), "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
    const started = Date.now();
    const out = await check({ command: "touch ran", timeoutSec: 2 });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("used up its 2-second limit");
    expect(Date.now() - started).toBeLessThan(4_000);
    await goalCheckCleanup();
    expect(git(repo, "worktree", "list")).not.toContain("goal-checks");
  });
});

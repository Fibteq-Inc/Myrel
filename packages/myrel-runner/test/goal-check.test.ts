import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runGoalCheck } from "../src/goal-check";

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
    const out = await check({ command: "sleep 30", timeoutSec: 1 });
    expect(out).toMatchObject({ ran: true, passed: false, code: null });
    expect(out.output).toContain("Stopped after");
  });

  it("does not run when a branch does not merge cleanly", async () => {
    const a = await push("one", "web/a.txt", "one\n");
    const b = await push("two", "web/a.txt", "two\n");
    const out = await check({ branches: [{ name: "one", sha: a }, { name: "two", sha: b }], command: "touch ran" });
    expect(out.ran).toBe(false);
    expect(out.output).toContain("two does not merge cleanly");
    expect(out.output).toContain("web/a.txt");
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
});

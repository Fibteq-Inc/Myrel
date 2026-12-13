import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { checkpointTurn, KEEP_PER_THREAD, pruneCheckpoints, restoreCheckpoint, threadRefs } from "../src/checkpoints";
import { removeWorktree, threadWorktree } from "../src/worktrees";

const A = "thr_01JTEST0000000000000000AAAA";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
const exists = (path: string) => stat(path).then(() => true, () => false);

let home: string;
let repo: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-cp-"));
  process.env.MYREL_RUNNER_HOME = join(home, ".runner");
  repo = join(home, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  await writeFile(join(repo, "src", "a.txt"), "a\n");
  await writeFile(join(repo, ".gitignore"), "build/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  repo = await realpath(repo);
});

describe.skipIf(process.platform === "win32")("turn checkpoints", () => {
  it("starts no program from the folder's git config or hooks", async () => {
    const marker = join(home, "ran");
    const script = join(home, "touch.sh");
    await writeFile(script, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(script, 0o755);
    git(repo, "config", "core.fsmonitor", script);
    await writeFile(join(repo, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(join(repo, ".git", "hooks", "post-checkout"), 0o755);
    // Plain git would run it.
    git(repo, "status", "--porcelain");
    expect(await exists(marker)).toBe(true);
    await rm(marker);

    const wt = (await threadWorktree(repo, A))!.worktree.path;
    await writeFile(join(wt, "new.txt"), "x\n");
    expect(await checkpointTurn(wt, A, "task_1")).toMatch(/^[0-9a-f]{40}$/);
    await restoreCheckpoint(wt, A, git(wt, "rev-parse", `${threadRefs(A)}/task_1`));
    expect(await exists(marker)).toBe(false);
  });

  it("saves the worktree without touching its branch, index or status", async () => {
    const wt = (await threadWorktree(repo, A))!.worktree.path;
    await writeFile(join(wt, "src", "a.txt"), "changed\n");
    await writeFile(join(wt, "staged.txt"), "staged\n");
    git(wt, "add", "staged.txt");
    await writeFile(join(wt, "new.txt"), "untracked\n");
    const head = git(wt, "rev-parse", "HEAD");
    const status = git(wt, "status", "--porcelain");

    const commit = await checkpointTurn(wt, A, "task_1");
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(wt, "rev-parse", "HEAD")).toBe(head);
    expect(git(wt, "status", "--porcelain")).toBe(status);
    expect(git(wt, "stash", "list")).toBe("");
    expect(git(wt, "rev-parse", `${threadRefs(A)}/task_1`)).toBe(commit);
    // Tracked, staged and untracked files are in it; the checkpoint sits on top of HEAD.
    expect(git(wt, "show", `${commit}:src/a.txt`)).toBe("changed");
    expect(git(wt, "show", `${commit}:new.txt`)).toBe("untracked");
    expect(git(wt, "show", `${commit}:staged.txt`)).toBe("staged");
    expect(git(wt, "rev-parse", `${commit}^`)).toBe(head);
  });

  it("puts the files back as they were before a turn, and the restore can be undone", async () => {
    const wt = (await threadWorktree(repo, A))!.worktree.path;
    await writeFile(join(wt, "kept.txt"), "before the turn\n");
    const before = (await checkpointTurn(wt, A, "task_1"))!;

    // The turn: edits a file, deletes one, adds files, commits some of it, writes ignored output.
    await writeFile(join(wt, "src", "a.txt"), "the agent's edit\n");
    await writeFile(join(wt, "added.txt"), "added\n");
    await mkdir(join(wt, "build"));
    await writeFile(join(wt, "build", "out.js"), "ignored\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-qm", "agent work");
    const agentHead = git(wt, "rev-parse", "HEAD");
    await writeFile(join(wt, "later.txt"), "uncommitted\n");
    await writeFile(join(wt, "kept.txt"), "edited\n");

    const restored = await restoreCheckpoint(wt, A, before);
    expect(restored.files).toBeGreaterThan(0);
    expect(await readFile(join(wt, "src", "a.txt"), "utf8")).toBe("a\n");
    expect(await readFile(join(wt, "kept.txt"), "utf8")).toBe("before the turn\n");
    expect(await exists(join(wt, "added.txt"))).toBe(false);
    expect(await exists(join(wt, "later.txt"))).toBe(false);
    // Ignored files and the history are left alone: the agent's commit stays, undone as uncommitted changes.
    expect(await exists(join(wt, "build", "out.js"))).toBe(true);
    expect(git(wt, "rev-parse", "HEAD")).toBe(agentHead);
    expect(git(wt, "status", "--porcelain")).toContain("added.txt");

    // Undo: back to the state just before the restore.
    await restoreCheckpoint(wt, A, restored.undo);
    expect(await readFile(join(wt, "src", "a.txt"), "utf8")).toBe("the agent's edit\n");
    expect(await readFile(join(wt, "later.txt"), "utf8")).toBe("uncommitted\n");
    expect(await readFile(join(wt, "kept.txt"), "utf8")).toBe("edited\n");
    expect(await exists(join(wt, "added.txt"))).toBe(true);
  });

  it("refuses a commit that is not one of the thread's checkpoints", async () => {
    const wt = (await threadWorktree(repo, A))!.worktree.path;
    const head = git(wt, "rev-parse", "HEAD");
    await expect(restoreCheckpoint(wt, A, head)).rejects.toThrow(/no longer on the computer/);
  });

  it("keeps the newest checkpoints of a thread and drops them with its worktree", async () => {
    const made = (await threadWorktree(repo, A))!;
    const wt = made.worktree.path;
    for (let i = 0; i < 3; i++) await checkpointTurn(wt, A, `task_${i}`);
    await pruneCheckpoints(wt, A, 2);
    expect(git(wt, "for-each-ref", "--format=%(refname)", `${threadRefs(A)}/`).split("\n")).toHaveLength(2);
    expect(KEEP_PER_THREAD).toBeGreaterThan(2);
    await removeWorktree(made.worktree, { force: true });
    expect(git(repo, "for-each-ref", `${threadRefs(A)}/`)).toBe("");
  });

  it("gives null outside a git repository", async () => {
    const plain = await mkdtemp(join(tmpdir(), "myrel-cp-plain-"));
    expect(await checkpointTurn(plain, A, "task_1")).toBeNull();
  });
});

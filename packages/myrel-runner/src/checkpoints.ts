import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "./config";

const run = promisify(execFile);

/**
 * Turn checkpoints (feature "checkpoints"): before each turn of a thread's agent in the thread's git
 * worktree, the runner saves the whole working tree (tracked and untracked files, not ignored ones) as
 * a commit under a hidden ref, refs/myrel/checkpoints/<thread>/<task>. The person's branch, index,
 * stash and commit history are never touched: the commit is made with a throwaway index and only a ref
 * of Myrel's own points to it. Restoring puts the worktree's files back as they were before that turn,
 * as uncommitted changes, after saving the current state the same way, so a restore can be undone too.
 */
export const CHECKPOINT_REFS = "refs/myrel/checkpoints";
/** Checkpoints kept per thread; older ones are dropped (git collects their objects later). */
export const KEEP_PER_THREAD = 50;
/** A checkpoint that takes longer than this is skipped rather than holding up the turn. */
const TIMEOUT_MS = 60_000;

const IDENTITY = {
  GIT_AUTHOR_NAME: "myrel-runner",
  GIT_AUTHOR_EMAIL: "runner@localhost",
  GIT_COMMITTER_NAME: "myrel-runner",
  GIT_COMMITTER_EMAIL: "runner@localhost",
};

function git(cwd: string, args: string[], env: Record<string, string> = {}, input?: string) {
  const child = run("git", ["-C", cwd, "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: TIMEOUT_MS,
    env: { ...childEnv(), ...env },
  });
  if (input !== undefined) child.child.stdin?.end(input);
  return child.then((r) => r.stdout);
}

/** The ref folder of one thread's checkpoints, as worktree branches name threads (last 10 characters). */
export function threadRefs(threadId: string): string {
  return `${CHECKPOINT_REFS}/${threadId.slice(-10).toLowerCase()}`;
}

/** Ref names allow letters, digits, `_` and `-` here; ids always fit. */
function refPart(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * Saves the working tree of the git checkout at `root` under `ref` and returns the commit, or null
 * when it cannot (not a repository, no commit yet, git missing, too slow). Never throws.
 */
export async function saveCheckpoint(root: string, ref: string, message: string): Promise<string | null> {
  const dir = await mkdtemp(join(tmpdir(), "myrel-checkpoint-"));
  try {
    const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim();
    if (!head) return null;
    const index = join(dir, "index");
    // A copy of the real index keeps git's file timestamps, so only changed files are read again.
    const real = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).trim();
    const copied = await copyFile(real, index).then(
      () => true,
      () => false,
    );
    const env = { GIT_INDEX_FILE: index };
    if (!copied) await git(root, ["read-tree", "HEAD"], env);
    await git(root, ["add", "--all", "--", "."], env);
    const tree = (await git(root, ["write-tree"], env)).trim();
    const commit = (await git(root, ["commit-tree", tree, "-p", head, "-m", message], IDENTITY)).trim();
    await git(root, ["update-ref", "-m", "myrel checkpoint", ref, commit]);
    return commit;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Saves the checkpoint taken before a turn of `threadId` (task `taskId`), and drops the thread's oldest beyond KEEP_PER_THREAD. */
export async function checkpointTurn(root: string, threadId: string, taskId: string): Promise<string | null> {
  const commit = await saveCheckpoint(root, `${threadRefs(threadId)}/${refPart(taskId)}`, `Before Myrel turn ${taskId}`);
  if (commit) await pruneCheckpoints(root, threadId).catch(() => {});
  return commit;
}

/** Drops a thread's checkpoints beyond the newest `keep`. */
export async function pruneCheckpoints(root: string, threadId: string, keep = KEEP_PER_THREAD): Promise<void> {
  const out = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", `${threadRefs(threadId)}/`]);
  const old = out.split("\n").filter(Boolean).slice(keep);
  if (old.length) await git(root, ["update-ref", "--stdin"], {}, old.map((r) => `delete ${r}\n`).join(""));
}

/** Drops all of a thread's checkpoints, e.g. when its worktree is removed. */
export async function dropCheckpoints(root: string, threadId: string): Promise<void> {
  await pruneCheckpoints(root, threadId, 0);
}

export type RestoreResult = {
  /** Files written or removed. */
  files: number;
  /** The checkpoint of the files as they were just before the restore, to undo it. */
  undo: string;
};

/**
 * Puts the files of the checkout at `root` back to checkpoint `commit` of `threadId`: files changed
 * since are written back, files added since are removed. Ignored files are left alone, and so are the
 * branch, the commits and the index: what changed shows as uncommitted changes. The state just before
 * is saved first (RestoreResult.undo), so this can be undone with another restore. Throws with a
 * message for people when it cannot.
 */
export async function restoreCheckpoint(root: string, threadId: string, commit: string): Promise<RestoreResult> {
  const refs = await git(root, ["for-each-ref", "--format=%(objectname)", `${threadRefs(threadId)}/`]);
  if (!refs.split("\n").includes(commit)) throw new Error("This checkpoint is no longer on the computer.");
  const undo = await saveCheckpoint(root, `${threadRefs(threadId)}/restore-${Date.now()}`, "Before restoring a Myrel checkpoint");
  if (!undo) throw new Error("Could not save the files as they are now, so nothing was changed.");
  const changed = (await git(root, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", undo, commit])).split("\0").filter(Boolean);
  if (changed.length === 0) return { files: 0, undo };
  const inTarget = new Set((await git(root, ["ls-tree", "-r", "-z", "--name-only", commit, "--", ...changed])).split("\0").filter(Boolean));
  const dir = await mkdtemp(join(tmpdir(), "myrel-checkpoint-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await git(root, ["read-tree", commit], env);
    const write = changed.filter((p) => inTarget.has(p));
    if (write.length) await git(root, ["checkout-index", "--force", "-z", "--stdin"], env, write.map((p) => `${p}\0`).join(""));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  for (const path of changed) {
    if (inTarget.has(path)) continue;
    const full = resolve(root, path);
    // git names paths inside the checkout; anything else is not ours to remove.
    if (isAbsolute(path) || !full.startsWith(root.endsWith(sep) ? root : root + sep)) continue;
    await unlink(full).catch(() => {});
  }
  await git(root, ["update-index", "-q", "--refresh"]).catch(() => "");
  return { files: changed.length, undo };
}

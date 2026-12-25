import { createDb, schema } from "@myrel/db";
import type { MergeMethod, MergePullInput, MergePullResult, PullFile, PullFiles, PullMergeState, PullRequest } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { and, eq, gte, inArray, or } from "drizzle-orm";
import { GithubError, githubFetch, installationToken, type RepoPermissions } from "./app";
import { wrapExternal } from "../agents/external";
import { AUTO_MERGE_SETTLE_SEC } from "./auto-merge";
import { type PullCredit, hasAttribution, withAttribution } from "./attribution";
import { githubAccountOf, listProjectRepos, projectRepoToken } from "./store";

const { pullRequests } = schema;

type Row = typeof pullRequests.$inferSelect;
export type PullRow = Row;
type PullsEnv = Env;

/** What reading a pull request and its CI needs; the app asks for nothing more. */
export const READ: RepoPermissions = { pull_requests: "read", checks: "read", statuses: "read", metadata: "read" };
/**
 * Opening a pull request, crediting it and assigning it; issues covers the assignees. GitHub reads
 * the head and base branches when it opens one, so without contents it answers "not all refs are
 * readable".
 */
const WRITE: RepoPermissions = { contents: "read", pull_requests: "write", issues: "write", metadata: "read" };

/** Only a pull request opened this recently is credited when first followed, never an older one a reply mentions. */
const CREDIT_WINDOW_MS = 6 * 60 * 60 * 1000;

type ApiPull = {
  number: number;
  html_url: string;
  title: string;
  state: "open" | "closed";
  merged?: boolean;
  merged_at?: string | null;
  draft?: boolean;
  body?: string | null;
  created_at?: string;
  user?: { login: string };
  head: { sha: string; ref: string; repo?: { full_name: string } | null };
  base: { ref: string };
  /** Whether the branch merges cleanly into its base; null while GitHub is still working it out. */
  mergeable?: boolean | null;
  /** GitHub's verdict on merging: clean, unstable (checks), dirty (conflicts), blocked (protection), behind, draft or unknown. */
  mergeable_state?: string;
  /** The size of the change; only on a single pull request and its webhook events, not in lists. */
  additions?: number;
  deletions?: number;
  changed_files?: number;
};
type ApiCheckRun = { name: string; status: string; conclusion: string | null };

/** Check run conclusions that mean the commit is broken. Neutral and skipped ones do not count. */
const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
/**
 * Of those, the ones an agent can fix, which wake its thread with what the run said. A cancelled run
 * was stopped by a person or replaced by newer commits; action_required waits on a person.
 */
const BROKEN = new Set(["failure", "timed_out", "startup_failure"]);

/** How long to wait, and how many times, while GitHub works out whether a pull request merges cleanly. */
export const CONFLICT_RETRY_SEC = 10;
const CONFLICT_RETRIES = 6;
export type ConflictCheck = { repoId: number; number: number; attempt: number };

export function toPullRequest(row: Row): PullRequest {
  return {
    repo: row.fullName,
    number: row.number,
    url: row.url,
    threadId: row.threadId,
    title: row.title,
    state: row.state,
    draft: row.draft,
    checks: row.checks,
    review: row.review,
    conflict: row.conflict,
    branch: row.headRef,
    additions: row.additions,
    deletions: row.deletions,
    changedFiles: row.changedFiles,
    autoMerge: row.autoMerge && { by: row.autoMerge.name, method: row.autoMerge.method, sha: row.autoMerge.sha },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Whether a pull request's branch is in another repository than `fullName` (a fork, or one GitHub no longer shows). */
export function headInFork(pull: Pick<ApiPull, "head">, fullName: string): boolean {
  return pull.head.repo?.full_name.toLowerCase() !== fullName.toLowerCase();
}

/** owner/name and number from a pull request's web address. */
export function parsePullUrl(url: string): { fullName: string; number: number } | null {
  const m = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/);
  return m ? { fullName: m[1]!, number: Number(m[2]) } : null;
}

export async function listPullRequests(db: D1Database, projectId: string, threadId?: string): Promise<PullRequest[]> {
  const rows = await createDb(db)
    .select()
    .from(pullRequests)
    .where(threadId ? and(eq(pullRequests.projectId, projectId), eq(pullRequests.threadId, threadId)) : eq(pullRequests.projectId, projectId))
    .orderBy(pullRequests.createdAt);
  return rows.map(toPullRequest);
}

/** How far back currentPullRequests goes for merged and closed ones. */
const SETTLED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The project's open pull requests, and the ones that changed lately: an app that still holds one of
 * those as open from before it lost its connection learns that it is not.
 */
export async function currentPullRequests(db: D1Database, projectId: string): Promise<PullRequest[]> {
  const rows = await createDb(db)
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.projectId, projectId),
        or(eq(pullRequests.state, "open"), gte(pullRequests.updatedAt, new Date(Date.now() - SETTLED_WINDOW_MS))),
      ),
    )
    .orderBy(pullRequests.createdAt);
  return rows.map(toPullRequest);
}

/**
 * Remembers a pull request a thread's task opened, so the webhook keeps it
 * current. Only repositories connected to the project are followed. Returns
 * null when the address is not one of those.
 */
export async function trackPullRequest(
  env: PullsEnv,
  projectId: string,
  threadId: string,
  url: string,
  /** Given when the thread opened it: the first time it is followed, it is credited (see creditPull). */
  credit?: PullCredit,
  /** The thread opened it through Myrel's GitHub App, so it may close it (closePullRequest). */
  opened = false,
): Promise<PullRequest | null> {
  const parsed = parsePullUrl(url);
  if (!parsed) return null;
  const repo = (await listProjectRepos(env.DB, projectId)).find((r) => r.fullName.toLowerCase() === parsed.fullName.toLowerCase());
  if (!repo) return null;
  const { token } = await installationToken(env, repo.installationId, { repositoryIds: [repo.repoId], permissions: READ });
  const pull = await githubFetch<ApiPull>(token, `/repos/${repo.fullName}/pulls/${parsed.number}`);
  if (credit) {
    const [known] = await createDb(env.DB)
      .select({ number: pullRequests.number })
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, repo.repoId), eq(pullRequests.number, pull.number)))
      .limit(1);
    const opened = pull.created_at ? Date.parse(pull.created_at) : Date.now();
    const recent = credit.since ? opened >= Date.parse(credit.since) : Date.now() - opened < CREDIT_WINDOW_MS;
    if (!known && recent && pull.state === "open") {
      await creditPull(env, repo, pull, credit).catch((err) => console.warn("crediting pull request failed", pull.html_url, err));
    }
  }
  const checks = await checkState(token, repo.fullName, pull.head.sha);
  // One the agent opened with gh during this turn (an app bot is its author) is its own too.
  const own = opened || (!!credit?.since && !!pull.created_at && pull.created_at >= credit.since && !!pull.user?.login.endsWith("[bot]"));
  const values = {
    repoId: repo.repoId,
    number: pull.number,
    fullName: repo.fullName,
    installationId: repo.installationId,
    projectId,
    threadId,
    url: pull.html_url,
    title: pull.title,
    state: pullState(pull),
    draft: pull.draft ?? false,
    headSha: pull.head.sha,
    headRef: pull.head.ref,
    headFork: headInFork(pull, repo.fullName),
    checks: checks.state,
    conflict: pull.mergeable === false,
    ...pullSize(pull),
    // Following a pull request never takes it away from the thread that opened it.
    ...(own && { openedByThread: threadId }),
  };
  const [row] = await createDb(env.DB)
    .insert(pullRequests)
    .values(values)
    .onConflictDoUpdate({ target: [pullRequests.repoId, pullRequests.number], set: { ...values, updatedAt: new Date() } })
    .returning();
  const pr = toPullRequest(row!);
  await broadcast(env, projectId, pr);
  return pr;
}

/**
 * Puts Myrel's block (who asked, a link to the thread) on top of the body when it is missing, then
 * assigns the person and asks them for a review. Every step is best effort: GitHub refuses a review
 * from the pull request's own author, and an assignee who cannot reach the repository.
 */
async function creditPull(env: PullsEnv, repo: { installationId: number; repoId: number; fullName: string }, pull: ApiPull, credit: PullCredit) {
  const { token } = await installationToken(env, repo.installationId, { repositoryIds: [repo.repoId], permissions: WRITE });
  if (!hasAttribution(pull.body)) {
    const body = withAttribution(pull.body, credit);
    if (body !== (pull.body ?? "")) {
      await githubFetch(token, `/repos/${repo.fullName}/pulls/${pull.number}`, { method: "PATCH", body: { body } }).catch((err) =>
        console.warn("pull request body not credited", pull.html_url, err),
      );
    }
  }
  const login = credit.login;
  if (!login) return;
  await githubFetch(token, `/repos/${repo.fullName}/issues/${pull.number}/assignees`, { method: "POST", body: { assignees: [login] } }).catch(
    (err) => console.warn("pull request not assigned", pull.html_url, err),
  );
  if (pull.user?.login.toLowerCase() !== login.toLowerCase()) {
    await githubFetch(token, `/repos/${repo.fullName}/pulls/${pull.number}/requested_reviewers`, {
      method: "POST",
      body: { reviewers: [login] },
    }).catch((err) => console.warn("review not requested", pull.html_url, err));
  }
}

export type OpenPullInput = { repo: string; head: string; base?: string; title: string; body?: string; draft?: boolean };

/**
 * Opens a pull request on a connected repository through Myrel's GitHub App, so the agent needs no
 * GitHub sign-in of its own (a local CLI only pushes the branch). The body starts with Myrel's block,
 * and the pull request is followed like any other. An open one for the same branch is reused.
 */
export async function openPullRequest(
  env: PullsEnv,
  projectId: string,
  threadId: string,
  input: OpenPullInput,
  credit: PullCredit,
): Promise<{ pr: PullRequest; created: boolean }> {
  const { token, repo } = await projectRepoToken(env, projectId, input.repo, WRITE);
  const owner = repo.fullName.split("/")[0]!;
  const head = input.head.includes(":") ? input.head : `${owner}:${input.head}`;
  let url: string;
  let created = true;
  try {
    const pull = await githubFetch<ApiPull>(token, `/repos/${repo.fullName}/pulls`, {
      method: "POST",
      body: {
        title: input.title,
        head: input.head,
        base: input.base || repo.defaultBranch,
        body: withAttribution(input.body, credit),
        draft: input.draft ?? false,
      },
    });
    url = pull.html_url;
  } catch (err) {
    if (!(err instanceof GithubError) || err.status !== 422) throw err;
    // GitHub answers 422 both for a branch that already has an open pull request and for one it
    // does not know (not pushed yet); only the first can be picked up.
    const open = await githubFetch<ApiPull[]>(token, `/repos/${repo.fullName}/pulls?state=open&head=${encodeURIComponent(head)}`);
    if (!open[0]) throw new Error(`GitHub refused the pull request: ${err.message}. Push the branch ${input.head} first, and check that it differs from the base.`);
    url = open[0].html_url;
    created = false;
  }
  const pr = await trackPullRequest(env, projectId, threadId, url, credit, created);
  if (!pr) throw new Error(`The pull request ${url} was opened but could not be followed.`);
  return { pr, created };
}

type ApiPullFile = {
  filename: string;
  previous_filename?: string;
  status: PullFile["status"];
  additions: number;
  deletions: number;
  patch?: string;
};

/** At most this many files are listed (three of GitHub's pages); the rest are on GitHub. */
const FILES_PAGE = 100;
const FILES_PAGES = 3;
/** Diffs past these sizes are left out, so one huge file cannot make the answer megabytes. */
const PATCH_MAX = 100_000;
const PATCHES_MAX = 1_000_000;

/**
 * The files a thread's pull request changes, with their diffs, at its latest commit. GitHub is
 * asked once per commit: the answer is kept in the edge cache under the head sha, so opening the
 * same pull request again costs nothing until new commits arrive. Null when the thread has no
 * such pull request.
 */
export async function pullFiles(env: PullsEnv, projectId: string, threadId: string, fullName: string, number: number): Promise<PullFiles | null> {
  const [row] = await createDb(env.DB)
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.projectId, projectId),
        eq(pullRequests.threadId, threadId),
        eq(pullRequests.fullName, fullName),
        eq(pullRequests.number, number),
      ),
    )
    .limit(1);
  if (!row) return null;
  const key = new Request(`https://cache.myrel.internal/pull-files/${row.repoId}/${row.number}/${row.headSha}`);
  const cache = await caches.open("pull-files");
  const hit = await cache.match(key);
  if (hit) return (await hit.json()) as PullFiles;

  const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: READ });
  const raw: ApiPullFile[] = [];
  for (let page = 1; page <= FILES_PAGES; page++) {
    const batch = await githubFetch<ApiPullFile[]>(token, `/repos/${row.fullName}/pulls/${row.number}/files?per_page=${FILES_PAGE}&page=${page}`);
    raw.push(...batch);
    if (batch.length < FILES_PAGE) break;
  }
  let budget = PATCHES_MAX;
  const files = raw.map((f): PullFile => {
    const fits = f.patch !== undefined && f.patch.length <= PATCH_MAX && f.patch.length <= budget;
    if (fits) budget -= f.patch!.length;
    return {
      path: f.filename,
      previousPath: f.previous_filename ?? null,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: fits ? f.patch! : null,
    };
  });
  const result: PullFiles = {
    files,
    truncated: (row.changedFiles ?? 0) > files.length || raw.length === FILES_PAGE * FILES_PAGES,
    nextPage: null,
  };
  await cache.put(key, Response.json(result, { headers: { "cache-control": "max-age=604800" } }));
  return result;
}

/** A page of files holds at most this many, and stops early once its diffs reach PAGE_PATCHES characters. */
export const PAGE_FILES = 50;
export const PAGE_PATCHES = 200_000;

/**
 * One page (from 1) of a pull request's files, so a phone opening a big one fetches and draws
 * a screenful at a time. Pages are cut the same way on every call for the same files, so the
 * cached answer pages consistently. A page past the end is empty.
 */
export function pageOfFiles(all: PullFiles, page: number): PullFiles {
  let start = 0;
  for (let n = 1; start < all.files.length; n++) {
    let end = start;
    let size = 0;
    while (end < all.files.length && end - start < PAGE_FILES) {
      const patch = all.files[end]!.patch?.length ?? 0;
      if (end > start && size + patch > PAGE_PATCHES) break;
      size += patch;
      end++;
    }
    if (n === page) {
      const more = end < all.files.length;
      return { files: all.files.slice(start, end), truncated: !more && all.truncated, nextPage: more ? page + 1 : null };
    }
    start = end;
  }
  return { files: [], truncated: all.truncated, nextPage: null };
}

// --- Merging ---

/** What merging needs: write on contents is what GitHub's merge asks of an app. */
const MERGE: RepoPermissions = { contents: "write", pull_requests: "write", checks: "read", statuses: "read", metadata: "read" };
const METHODS: MergeMethod[] = ["merge", "squash", "rebase"];

export class MergeError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "forbidden" | "blocked" | "head_moved" | "github",
  ) {
    super(message);
  }
}

export async function threadPull(env: PullsEnv, projectId: string, threadId: string, fullName: string, number: number) {
  const [row] = await createDb(env.DB)
    .select()
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.projectId, projectId),
        eq(pullRequests.threadId, threadId),
        eq(pullRequests.fullName, fullName),
        eq(pullRequests.number, number),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Whether the person may merge on GitHub themselves: asked live of GitHub for the account they
 * connected, by its id (a login can be renamed and taken by someone else). Write, maintain and
 * admin can merge; read, triage and strangers cannot.
 */
async function personCanMerge(env: PullsEnv, token: string, fullName: string, userId: string): Promise<boolean> {
  const account = await githubAccountOf(env.DB, userId);
  if (!account) return false;
  try {
    const { login } = await githubFetch<{ login: string }>(token, `/user/${account.githubId}`);
    const perm = await githubFetch<{ permission: string }>(token, `/repos/${fullName}/collaborators/${encodeURIComponent(login)}/permission`);
    return perm.permission === "admin" || perm.permission === "write";
  } catch (err) {
    if (err instanceof GithubError && (err.status === 404 || err.status === 403)) return false;
    throw err;
  }
}

/** Why GitHub's current view of a pull request keeps it from being merged, or null. */
function mergeBlock(pull: ApiPull, checks: Row["checks"], review: Row["review"]): PullMergeState["blocked"] {
  if (pull.state !== "open" || pull.merged) return "closed";
  if (pull.draft) return "draft";
  if (pull.mergeable === false || pull.mergeable_state === "dirty") return "conflict";
  if (checks === "failure") return "checks_failed";
  if (checks === "pending") return "checks_pending";
  if (review === "changes_requested") return "changes_requested";
  if (pull.mergeable_state === "blocked") return "protected";
  if (pull.mergeable === null || pull.mergeable === undefined || pull.mergeable_state === "unknown") return "checking";
  return null;
}

export async function mergeView(env: PullsEnv, row: Row, userId: string) {
  const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: READ });
  const [pull, repo, permitted] = await Promise.all([
    githubFetch<ApiPull>(token, `/repos/${row.fullName}/pulls/${row.number}`),
    githubFetch<{ allow_merge_commit?: boolean; allow_squash_merge?: boolean; allow_rebase_merge?: boolean }>(token, `/repos/${row.fullName}`),
    personCanMerge(env, token, row.fullName, userId),
  ]);
  const checks = (await checkState(token, row.fullName, pull.head.sha)).state;
  // Fields GitHub leaves out are taken as allowed; GitHub refuses a method the repository turned off.
  const allowed = { merge: repo.allow_merge_commit, squash: repo.allow_squash_merge, rebase: repo.allow_rebase_merge };
  const blocked = mergeBlock(pull, checks, row.review);
  const state: PullMergeState = {
    permitted,
    blocked,
    methods: METHODS.filter((m) => allowed[m] !== false),
    sha: pull.head.sha,
    whenGreen: permitted && blocked === "checks_pending",
  };
  return { state, pull };
}

/** Whether the person may merge this thread's pull request from Myrel, and why not right now. Null when the thread has no such pull request. */
export async function pullMergeState(
  env: PullsEnv,
  projectId: string,
  threadId: string,
  fullName: string,
  number: number,
  userId: string,
): Promise<PullMergeState | null> {
  const row = await threadPull(env, projectId, threadId, fullName, number);
  if (!row) return null;
  return (await mergeView(env, row, userId)).state;
}

/**
 * Merges a thread's pull request for a person who can merge on GitHub themselves, after checking
 * everything the dialog showed again: still open and clean, and still at the commit they saw
 * (GitHub's sha guard refuses it otherwise). Myrel's app makes the merge; the commit message says
 * who asked. The webhook then marks it merged and wakes the thread. With deleteBranch, the branch
 * goes too unless it must stay (a fork's, the default, protected or used by another pull request).
 */
export async function mergePullRequest(
  env: PullsEnv,
  projectId: string,
  threadId: string,
  fullName: string,
  number: number,
  userId: string,
  input: MergePullInput,
): Promise<MergePullResult> {
  const row = await threadPull(env, projectId, threadId, fullName, number);
  if (!row) throw new MergeError("No such pull request in this thread.", "not_found");
  const { state, pull } = await mergeView(env, row, userId);
  if (!state.permitted) throw new MergeError("Your GitHub account cannot merge into this repository.", "forbidden");
  if (state.sha !== input.sha) throw new MergeError("New commits arrived since you looked; check the changes again.", "head_moved");
  if (state.blocked) throw new MergeError(`It cannot be merged right now (${state.blocked}).`, "blocked");
  if (!state.methods.includes(input.method)) throw new MergeError(`The repository does not allow ${input.method} merges.`, "blocked");

  const { token } = await projectRepoToken(env, projectId, row.fullName, MERGE);
  const account = await githubAccountOf(env.DB, userId);
  try {
    await githubFetch(token, `/repos/${row.fullName}/pulls/${row.number}/merge`, {
      method: "PUT",
      body: {
        merge_method: input.method,
        sha: input.sha,
        ...(input.method !== "rebase" && {
          commit_message: `Merged by ${account ? `@${account.login}` : "a project member"} via Myrel.`,
        }),
      },
    });
  } catch (err) {
    if (err instanceof GithubError && err.status === 409) throw new MergeError("New commits arrived since you looked; check the changes again.", "head_moved");
    if (err instanceof GithubError && (err.status === 405 || err.status === 422)) throw new MergeError(`GitHub refused the merge: ${err.message}`, "blocked");
    throw new MergeError(`GitHub could not merge it: ${err instanceof Error ? err.message : String(err)}`, "github");
  }
  if (!input.deleteBranch) return { merged: true, branchDeleted: false, branchKept: null };
  try {
    const branch = await deletePullBranch(env, projectId, { repo: row.fullName, number: pull.number });
    return { merged: true, branchDeleted: branch.blocked === null, branchKept: branch.blocked?.kind ?? null };
  } catch (err) {
    console.warn("branch not deleted after merge", row.url, err);
    return { merged: true, branchDeleted: false, branchKept: "failed" };
  }
}

/** Why a pull request's branch must stay; `pr`: the open pull request that uses it, or this one reopened. */
export type BranchBlock = { kind: "fork" | "default" | "protected" | "gone" | "in_use" | "reopened"; pr?: number };

/** A pull request's branch, and why it may not be deleted when it may not. */
export type PullBranch = { repo: string; number: number; branch: string; blocked: BranchBlock | null };

/** What closing did: closed now or already, and the branch the person may be asked to delete. */
export type ClosedPull = { pr: PullRequest; already: boolean; branch: PullBranch };

/**
 * Closes, without merging, a pull request this thread opened, after leaving the reason as a
 * comment. Only its own: one it merely follows (track_pull_request) is someone else's work. A
 * merged one cannot be closed. The branch stays; deleting it is the person's call (deletePullBranch).
 */
export async function closePullRequest(env: PullsEnv, projectId: string, threadId: string, url: string, reason: string): Promise<ClosedPull> {
  const parsed = parsePullUrl(url);
  if (!parsed) throw new Error("That is not a pull request link (https://github.com/<owner>/<name>/pull/<number>).");
  const { token, repo } = await projectRepoToken(env, projectId, parsed.fullName, WRITE);
  const [row] = await createDb(env.DB)
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repo.repoId), eq(pullRequests.number, parsed.number)))
    .limit(1);
  if (row?.openedByThread !== threadId) {
    throw new Error(
      `${repo.fullName}#${parsed.number} was not opened by this thread, so it cannot close it. If it should be closed, ask the person to close it on GitHub.`,
    );
  }
  const pull = await githubFetch<ApiPull>(token, `/repos/${repo.fullName}/pulls/${parsed.number}`);
  if (pull.merged || pull.merged_at) throw new Error(`${repo.fullName}#${pull.number} is already merged; a merged pull request cannot be closed.`);
  const already = pull.state === "closed";
  if (!already) {
    await githubFetch(token, `/repos/${repo.fullName}/issues/${pull.number}/comments`, { method: "POST", body: { body: reason } }).catch((err) =>
      console.warn("closing comment not posted", pull.html_url, err),
    );
    await githubFetch(token, `/repos/${repo.fullName}/pulls/${pull.number}`, { method: "PATCH", body: { state: "closed" } });
  }
  // Saved before GitHub's event arrives, so the close is not news that wakes the thread again.
  const next = await savePull(env, row, { state: "closed", autoMerge: null });
  const branch = { repo: repo.fullName, number: pull.number, branch: pull.head.ref, blocked: await branchBlocked(token, repo, pull) };
  return { pr: toPullRequest(next), already, branch };
}

/**
 * Why a closed pull request's branch must stay, or null when it can go: it is in a fork, it is
 * the default or a protected branch, another open pull request uses it, or it is already gone.
 */
async function branchBlocked(token: string, repo: { fullName: string; defaultBranch: string }, pull: ApiPull): Promise<BranchBlock | null> {
  const ref = pull.head.ref;
  if (headInFork(pull, repo.fullName)) return { kind: "fork" };
  if (ref === repo.defaultBranch) return { kind: "default" };
  const path = ref.split("/").map(encodeURIComponent).join("/");
  let protectedBranch: boolean;
  try {
    protectedBranch = (await githubFetch<{ protected?: boolean }>(token, `/repos/${repo.fullName}/branches/${path}`)).protected === true;
  } catch (err) {
    if (err instanceof GithubError && err.status === 404) return { kind: "gone" };
    throw err;
  }
  if (protectedBranch) return { kind: "protected" };
  const owner = repo.fullName.split("/")[0]!;
  const open = await githubFetch<ApiPull[]>(token, `/repos/${repo.fullName}/pulls?state=open&head=${encodeURIComponent(`${owner}:${ref}`)}`);
  const other = open.find((p) => p.number !== pull.number);
  if (other) return { kind: "in_use", pr: other.number };
  return null;
}

/**
 * Deletes the branch of a closed pull request a thread opened, once a person said so on the card.
 * Checked again here, since the branch may have changed hands since. Says what happened.
 */
export async function deletePullBranch(env: PullsEnv, projectId: string, b: { repo: string; number: number }): Promise<PullBranch> {
  const { token, repo } = await projectRepoToken(env, projectId, b.repo, { contents: "write", pull_requests: "read", metadata: "read" });
  const pull = await githubFetch<ApiPull>(token, `/repos/${repo.fullName}/pulls/${b.number}`);
  const branch = { repo: repo.fullName, number: pull.number, branch: pull.head.ref };
  if (pull.state !== "closed") return { ...branch, blocked: { kind: "reopened", pr: pull.number } };
  const blocked = await branchBlocked(token, repo, pull);
  if (blocked) return { ...branch, blocked };
  const path = pull.head.ref.split("/").map(encodeURIComponent).join("/");
  await githubFetch(token, `/repos/${repo.fullName}/git/refs/heads/${path}`, { method: "DELETE" });
  return { ...branch, blocked: null };
}

/** The combined CI result on a commit: check runs plus legacy commit statuses. */
async function checkState(
  token: string,
  fullName: string,
  sha: string,
): Promise<{ state: Row["checks"]; failed: string[]; broken: boolean }> {
  const [runs, status] = await Promise.all([
    githubFetch<{ check_runs: ApiCheckRun[] }>(token, `/repos/${fullName}/commits/${sha}/check-runs?per_page=100`),
    githubFetch<{ state: string; total_count: number; statuses: { context: string; state: string }[] }>(
      token,
      `/repos/${fullName}/commits/${sha}/status`,
    ),
  ]);
  const failed = [
    ...runs.check_runs.filter((r) => r.status === "completed" && FAILED.has(r.conclusion ?? "")).map((r) => r.name),
    ...status.statuses.filter((s) => s.state === "failure" || s.state === "error").map((s) => s.context),
  ];
  const pending = runs.check_runs.some((r) => r.status !== "completed") || status.statuses.some((s) => s.state === "pending");
  const any = runs.check_runs.length > 0 || status.total_count > 0;
  const broken = runs.check_runs.some((r) => r.status === "completed" && BROKEN.has(r.conclusion ?? ""));
  return { state: failed.length ? "failure" : pending ? "pending" : any ? "success" : null, failed, broken };
}

/** How long after a push CI may take to show its first check run before a commit counts as having none. */
export const CI_START_GRACE_SEC = 120;

/** A thread's open pull request whose CI is not green yet, which keeps the thread from resolving (see ciHolds). */
export type CiHold = { pr: string; url: string; branch: string; state: "pending" | "failure"; failed: string[]; notStarted?: boolean };

/**
 * The thread's open pull requests whose CI is still running or red on their latest commit, read
 * live from GitHub rather than from the stored state: the webhook for a push the agent just made may
 * not have come yet, and a commit no workflow runs for would otherwise stay "pending" for good. A
 * commit pushed moments ago in a repository that has CI, with no check run yet, counts as pending
 * (notStarted) for CI_START_GRACE_SEC. A pull request GitHub cannot be asked about is left out, so a
 * GitHub outage never keeps a thread from finishing. No CI at all: no hold.
 */
export async function ciHolds(env: PullsEnv, projectId: string, threadId: string): Promise<CiHold[]> {
  const rows = await createDb(env.DB)
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.projectId, projectId), eq(pullRequests.threadId, threadId), eq(pullRequests.state, "open")));
  const holds: CiHold[] = [];
  for (const row of rows.slice(0, 5)) {
    try {
      const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: { ...READ, contents: "read" } });
      const pull = await githubFetch<ApiPull>(token, `/repos/${row.fullName}/pulls/${row.number}`);
      if (pull.state !== "open") continue;
      const checks = await checkState(token, row.fullName, pull.head.sha);
      const pr = `${row.fullName}#${row.number}`;
      const hold = { pr, url: row.url, branch: pull.head.ref };
      if (checks.state === "failure" || checks.state === "pending") {
        holds.push({ ...hold, state: checks.state, failed: checks.failed });
      } else if (checks.state === null && (await ciStarting(token, row.fullName, pull))) {
        holds.push({ ...hold, state: "pending", failed: [], notStarted: true });
      }
    } catch (err) {
      console.warn("CI state not read", row.fullName, row.number, err);
    }
  }
  return holds;
}

/** The commit was pushed less than CI_START_GRACE_SEC ago, and the repository runs CI on its base branch. */
async function ciStarting(token: string, fullName: string, pull: ApiPull): Promise<boolean> {
  const commit = await githubFetch<{ commit: { committer?: { date?: string } | null } }>(token, `/repos/${fullName}/commits/${pull.head.sha}`);
  const at = Date.parse(commit.commit.committer?.date ?? "");
  if (!Number.isFinite(at) || Date.now() - at > CI_START_GRACE_SEC * 1000) return false;
  const base = await githubFetch<{ total_count: number }>(
    token,
    `/repos/${fullName}/commits/${encodeURIComponent(pull.base.ref)}/check-runs?per_page=1`,
  );
  return base.total_count > 0;
}

/** What resolve answers while ciHolds found some. */
export function ciHoldNote(holds: CiHold[]): string {
  const lines = holds.map((h) =>
    h.state === "failure"
      ? `- ${h.pr} (branch ${h.branch}): CI is red${h.failed.length ? ` (${h.failed.slice(0, 5).join(", ")})` : ""}.`
      : `- ${h.pr} (branch ${h.branch}): CI ${h.notStarted ? "has not started yet on the latest commit" : "is still running"}.`,
  );
  const red = holds.some((h) => h.state === "failure");
  return [
    "Not resolved: the work is not finished while its pull request's CI is not green.",
    ...lines,
    red
      ? "Fix what fails and push to the same branch; the failure details came (or come) as a GitHub event. If a check fails for a reason you cannot fix (it was cancelled, waits on a person, needs a secret), tell the person in one line."
      : "",
    "End your turn without resolving: Myrel wakes you once CI passes.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** A completed check run that failed in a way an agent can fix (BROKEN), as the webhook reports it. */
type FailedRun = { id: number; name: string; conclusion: string; headSha: string; url?: string; app?: string };

function failedRun(run: NonNullable<PullWebhookPayload["check_run"]>): FailedRun | null {
  if (run.id === undefined || !run.name || !BROKEN.has(run.conclusion ?? "")) return null;
  return { id: run.id, name: run.name, conclusion: run.conclusion!, headSha: run.head_sha, url: run.html_url, app: run.app?.slug };
}

type ApiAnnotation = { path: string; start_line: number | null; annotation_level: string; title: string | null; message: string };

/** At most this many of a failed run's error notes go into the event, each cut to NOTE_CHARS. */
const MAX_NOTES = 5;
const NOTE_CHARS = 800;

/**
 * What a failed check run said, for the agent woken by it: its link, the steps that failed and its
 * error annotations, the ones on a file first (vitest reports each failing test as one, with the
 * assertion; setup-node's problem matcher does the same for tsc errors). Annotations need only the
 * checks: read the app asks for; the steps come from the Actions API, which a private repository
 * refuses without actions: read, so they are left out there. The notes come from the code under
 * test, so they reach the agent as repository text (see agents/external.ts).
 */
async function failureDetails(token: string, fullName: string, run: FailedRun): Promise<string> {
  const [notes, job] = await Promise.all([
    githubFetch<ApiAnnotation[]>(token, `/repos/${fullName}/check-runs/${run.id}/annotations?per_page=50`).catch(() => []),
    githubFetch<{ steps?: { name: string; conclusion: string | null }[] }>(token, `/repos/${fullName}/actions/jobs/${run.id}`).catch(() => null),
  ]);
  const errors = notes.filter((a) => a.annotation_level === "failure");
  // GitHub puts the generic ones ("Process completed with exit code 1") on .github; they say least.
  const ordered = [...errors.filter((a) => a.path !== ".github"), ...errors.filter((a) => a.path === ".github")].slice(0, MAX_NOTES);
  const steps = (job?.steps ?? []).filter((s) => s.conclusion === "failure").map((s) => s.name);
  const lines = [`Check "${run.name}" ended with ${run.conclusion}${run.url ? `: ${run.url}` : ""}`];
  if (steps.length) lines.push(`Failed step: ${steps.join(", ")}`);
  if (!ordered.length) {
    lines.push("GitHub has no error notes for it; its log at the link above says why.");
    return lines.join("\n");
  }
  const body = ordered
    .map((a) => {
      const where = a.path === ".github" ? "" : `${a.path}${a.start_line ? `:${a.start_line}` : ""} `;
      const message = a.message.length > NOTE_CHARS ? `${a.message.slice(0, NOTE_CHARS)}…` : a.message;
      return `${where}${a.title ? `${a.title}\n` : ""}${message}`;
    })
    .join("\n\n");
  const extra = errors.length > ordered.length ? ` (${ordered.length} of ${errors.length})` : "";
  lines.push(`Its error notes${extra}:`, wrapExternal({ source: "github-ci", ref: `${fullName}@${run.headSha.slice(0, 7)}`, trust: "repository" }, body).text);
  return lines.join("\n");
}

/**
 * Looks again at whether a pull request merges cleanly into its base. GitHub sends no event
 * when a pull request starts to conflict (a push to its base branch does that), so pushes and
 * new commits on the pull request bring us here. Newly conflicting wakes the thread once;
 * resolving it clears the mark. While GitHub has not worked mergeability out yet, the thread's
 * agent asks again a little later. base: only look when the pull request targets this branch.
 */
export async function checkConflict(env: PullsEnv, repoId: number, number: number, attempt = 0, base?: string): Promise<void> {
  const d = createDb(env.DB);
  const [row] = await d.select().from(pullRequests).where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number))).limit(1);
  if (!row || row.state !== "open") return;
  const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: READ });
  const pull = await githubFetch<ApiPull>(token, `/repos/${row.fullName}/pulls/${row.number}`);
  // Merging and closing come through the pull_request event.
  if (pull.state !== "open" || (base !== undefined && pull.base.ref !== base)) return;
  if (pull.mergeable === null || pull.mergeable === undefined) {
    if (attempt < CONFLICT_RETRIES) {
      const agent = await getAgentByName(env.THREAD_AGENT, row.threadId);
      await agent.scheduleConflictCheck({ repoId, number, attempt: attempt + 1 });
    }
    return;
  }
  const conflict = !pull.mergeable;
  if (conflict === row.conflict) return;
  await savePull(env, row, { conflict });
  if (conflict) await lookAtAutoMerge(env, row);
  if (conflict) await wake(env, row, `has merge conflicts with its base branch ${pull.base.ref} and cannot be merged until they are resolved.`);
}

/** The size GitHub reported, leaving out what it did not send. */
function pullSize(pull: Pick<ApiPull, "additions" | "deletions" | "changed_files">): Partial<Pick<Row, "additions" | "deletions" | "changedFiles">> {
  return {
    ...(pull.additions !== undefined && { additions: pull.additions }),
    ...(pull.deletions !== undefined && { deletions: pull.deletions }),
    ...(pull.changed_files !== undefined && { changedFiles: pull.changed_files }),
  };
}

function pullState(pull: Pick<ApiPull, "state" | "merged" | "merged_at">): Row["state"] {
  return pull.merged || pull.merged_at ? "merged" : pull.state;
}

// --- Webhook ---

type Sender = { login: string; type?: string };
export type PullWebhookPayload = {
  action?: string;
  sender?: Sender;
  repository?: { id: number; full_name: string; default_branch?: string };
  installation?: { id: number };
  pull_request?: ApiPull;
  check_run?: {
    id?: number;
    name?: string;
    head_sha: string;
    conclusion?: string | null;
    html_url?: string;
    /** head_branch: the branch the commit was pushed to, or a pull request's head branch. */
    check_suite?: { head_branch?: string | null };
    app?: { slug?: string };
    pull_requests?: { number: number }[];
  };
  review?: { state: string; body: string | null; user: Sender; html_url: string; author_association?: string };
  comment?: { body: string; user: Sender; html_url: string; path?: string; author_association?: string };
  issue?: { number: number; pull_request?: unknown };
  /** push: the branch that moved, and whether it was deleted. */
  ref?: string;
  deleted?: boolean;
};

/**
 * Pull request, CI, review and comment events for pull requests a thread
 * opened: updates the stored state, shows it live, and wakes the thread's
 * agent when something needs it (CI failed, changes requested, a person
 * commented, it started to conflict with its base, merged or closed). Events
 * about other pull requests are ignored.
 */
export async function handlePullEvent(env: PullsEnv, event: string, payload: PullWebhookPayload): Promise<void> {
  const repoId = payload.repository?.id;
  if (!repoId) return;
  const d = createDb(env.DB);
  const find = async (number: number) =>
    (await d.select().from(pullRequests).where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number))).limit(1))[0];

  if (event === "pull_request" && payload.pull_request) {
    const pull = payload.pull_request;
    const row = await find(pull.number);
    if (!row) return;
    const moved = pull.head.sha !== row.headSha;
    const next = await savePull(env, row, {
      title: pull.title,
      state: pullState(pull),
      draft: pull.draft ?? false,
      headSha: pull.head.sha,
      headRef: pull.head.ref,
      headFork: headInFork(pull, row.fullName),
      ...pullSize(pull),
      // New commits start a new CI run; an earlier review may no longer apply either.
      ...(moved ? { checks: row.checks === null ? null : ("pending" as const) } : {}),
      ...(pull.state !== "open" && { autoMerge: null }),
    });
    await lookAtAutoMerge(env, next);
    if (next.state !== row.state && next.state !== "open") {
      const merged = next.state === "merged";
      await wake(env, row, merged ? "was merged." : "was closed without merging.", { pr: `${row.fullName}#${row.number}`, merged });
    } else if (next.state === "open" && (moved || payload.action === "edited")) {
      // New commits can resolve a conflict or bring one in; a new base branch can too.
      await checkConflict(env, repoId, pull.number);
    }
    return;
  }

  if (event === "push" && payload.ref?.startsWith("refs/heads/") && !payload.deleted) {
    // A push to a branch can leave the open pull requests that merge into it conflicting.
    const branch = payload.ref.slice("refs/heads/".length);
    const rows = await d.select().from(pullRequests).where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, "open")));
    for (const row of rows) {
      if (row.headRef === branch) continue;
      await checkConflict(env, repoId, row.number, 0, branch).catch((err) => console.error("conflict check failed", row.fullName, row.number, err));
    }
    return;
  }

  if (event === "check_run" && payload.check_run && payload.action === "completed") {
    const sha = payload.check_run.head_sha;
    const failed = failedRun(payload.check_run);
    const rows = await d.select().from(pullRequests).where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.headSha, sha)));
    for (const row of rows) {
      const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: READ });
      const checks = await checkState(token, row.fullName, sha);
      const changed = checks.state !== row.checks;
      if (changed) await savePull(env, row, { checks: checks.state });
      if (row.state !== "open") continue;
      if (checks.state !== "pending") await lookAtAutoMerge(env, row, checks.state === "failure" ? undefined : AUTO_MERGE_SETTLE_SEC);
      if (failed) {
        // Each failed run wakes the thread with what it said, also one failing after another already turned the pull request red.
        await wake(env, row, `has failing CI on its latest commit.\n${await failureDetails(token, row.fullName, failed)}`);
      } else if (changed && checks.state === "failure" && !checks.broken) {
        // Red from something that reports no failed run of its own, such as a commit status.
        await wake(env, row, `has failing CI on its latest commit: ${checks.failed.join(", ")}.`);
      } else if (changed && checks.state === "success") {
        // Green: the thread decides whether that needs it (it waits to resolve, or a code review starts).
        const agent = await getAgentByName(env.THREAD_AGENT, row.threadId);
        await agent.ciPassed(ciPassedOf(row, sha));
      }
    }
    const base = payload.repository?.default_branch;
    if (failed && base && payload.check_run.check_suite?.head_branch === base) await baseBranchFailed(env, payload, failed, base);
    return;
  }

  if (event === "pull_request_review" && payload.review && payload.pull_request) {
    const row = await find(payload.pull_request.number);
    if (!row || ignored(payload.sender)) return;
    const state = payload.review.state.toLowerCase();
    if (payload.action === "dismissed") {
      await savePull(env, row, { review: null });
    } else if (!trusted(payload.review.author_association)) {
      // On a public repository anyone can review, even ask for changes: their words do not reach the agent.
      return;
    } else if (payload.action === "submitted" && (state === "approved" || state === "changes_requested")) {
      await savePull(env, row, { review: state });
      await lookAtAutoMerge(env, row);
      if (state === "changes_requested") {
        const q = quote(payload.review.body, "github-pr-review", row, payload.review.user.login);
        await wake(env, row, `got a review from ${payload.review.user.login} asking for changes:\n${q.text}`, undefined, q.external);
      }
    } else if (payload.action === "submitted" && payload.review.body?.trim()) {
      const q = quote(payload.review.body, "github-pr-review", row, payload.review.user.login);
      await wake(env, row, `got a review comment from ${payload.review.user.login}:\n${q.text}`, undefined, q.external);
    }
    return;
  }

  const number = event === "issue_comment" && payload.issue?.pull_request ? payload.issue.number : payload.pull_request?.number;
  if ((event === "issue_comment" || event === "pull_request_review_comment") && payload.comment && number) {
    if (payload.action !== "created" || ignored(payload.sender) || !trusted(payload.comment.author_association)) return;
    const row = await find(number);
    if (!row) return;
    const where = payload.comment.path ? ` on ${payload.comment.path}` : "";
    const q = quote(payload.comment.body, "github-pr-comment", row, payload.comment.user.login);
    await wake(env, row, `got a comment from ${payload.comment.user.login}${where}:\n${q.text}`, undefined, q.external);
  }
}

/**
 * CI failed on the default branch, which no thread follows: when the commit is the merge of a pull
 * request a thread opened, and the same check was not failing on the commit before, that thread is
 * told, as its merge most likely turned the branch red. A check that was already failing before
 * tells nobody again (the merge that broke it already did); neither does one no thread's merge made.
 */
async function baseBranchFailed(env: PullsEnv, payload: PullWebhookPayload, run: FailedRun, branch: string): Promise<void> {
  const repo = payload.repository!;
  const installationId = payload.installation?.id;
  if (!installationId) return;
  const d = createDb(env.DB);
  // Most repositories' CI is none of Myrel's business: only one with a merged pull request a thread followed is looked at.
  const [followed] = await d
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repo.id), eq(pullRequests.state, "merged")))
    .limit(1);
  if (!followed) return;
  // The commit's own pull requests and parent: contents read, which the app has (threads push with it).
  const { token } = await installationToken(env, installationId, { repositoryIds: [repo.id], permissions: { ...READ, contents: "read" } });
  if (run.app === "github-actions" && !(await pushedRun(token, repo.full_name, run))) return;
  const made = await githubFetch<{ number: number; merged_at: string | null; base: { ref: string } }[]>(
    token,
    `/repos/${repo.full_name}/commits/${run.headSha}/pulls`,
  );
  const numbers = made.filter((p) => p.merged_at && p.base.ref === branch).map((p) => p.number);
  if (!numbers.length) return;
  const rows = await d.select().from(pullRequests).where(and(eq(pullRequests.repoId, repo.id), inArray(pullRequests.number, numbers)));
  if (!rows.length) return;
  const commit = await githubFetch<{ parents: { sha: string }[] }>(token, `/repos/${repo.full_name}/git/commits/${run.headSha}`);
  const parent = commit.parents[0]?.sha;
  if (parent) {
    const before = await githubFetch<{ check_runs: ApiCheckRun[] }>(
      token,
      `/repos/${repo.full_name}/commits/${parent}/check-runs?check_name=${encodeURIComponent(run.name)}`,
    );
    if (before.check_runs.some((r) => r.status === "completed" && BROKEN.has(r.conclusion ?? ""))) return;
  }
  const details = await failureDetails(token, repo.full_name, run);
  for (const row of rows) {
    await wake(
      env,
      row,
      `was merged, and CI then failed on ${branch} at the commit the merge made (${run.headSha.slice(0, 7)}); this check was not failing on the commit before.\n${details}\nThe pull request is merged, so the fix goes in a new pull request from ${branch}, also when the cause turns out to be a flaky test rather than this change.`,
    );
  }
}

/**
 * Whether a GitHub Actions run ran because the commit was pushed. Others land on the branch's latest
 * commit too, without the merge having anything to do with them: pull_request_target runs of other
 * pull requests (the CLA check) and Dependabot's update jobs. A private repository refuses to say
 * without the app's actions: read, and then nobody is told.
 */
async function pushedRun(token: string, fullName: string, run: FailedRun): Promise<boolean> {
  try {
    const job = await githubFetch<{ run_id: number }>(token, `/repos/${fullName}/actions/jobs/${run.id}`);
    const workflowRun = await githubFetch<{ event: string }>(token, `/repos/${fullName}/actions/runs/${job.run_id}`);
    return workflowRun.event === "push";
  } catch {
    return false;
  }
}

/** Our own app's activity and other bots' chatter do not wake anyone (GitHub marks both as bots). */
function ignored(sender?: Sender) {
  return !sender || sender.type === "Bot";
}

/**
 * Only people with a hand in the repository wake the agent with their words; on a public
 * repository anyone can comment, and their text should not steer the agent or spend its budget.
 */
function trusted(association?: string) {
  return association === "OWNER" || association === "MEMBER" || association === "COLLABORATOR";
}

/**
 * Their words as data (see agents/external.ts), at most 2000 characters. Only members get here, but
 * text that looks like steering still marks the thread (`external`).
 */
function quote(text: string | null, source: string, row: Row, author: string): { text: string; external?: string } {
  const body = (text ?? "").trim().slice(0, 2000);
  if (!body) return { text: "(no text)" };
  const wrapped = wrapExternal({ source, ref: `${row.fullName}#${row.number}`, author, trust: "member" }, body);
  return { text: wrapped.text, ...(wrapped.taints && { external: `${source}:${row.fullName}#${row.number}` }) };
}

/** Stores what changed and shows it live. */
export async function savePull(env: PullsEnv, row: Row, set: Partial<Row>): Promise<Row> {
  const [next] = await createDb(env.DB)
    .update(pullRequests)
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(pullRequests.repoId, row.repoId), eq(pullRequests.number, row.number)))
    .returning();
  await broadcast(env, next!.projectId, toPullRequest(next!));
  return next!;
}

async function broadcast(env: PullsEnv, projectId: string, pr: PullRequest) {
  const project = await getAgentByName(env.PROJECT_AGENT, projectId);
  await project.broadcastPullRequest(pr);
}

/** What a thread hears when CI turned green on its pull request's latest commit. */
export type CiPassed = { pr: string; repo: string; number: number; url: string; title: string; branch: string; sha: string; event: string };

export function ciPassedOf(row: Row, sha: string): CiPassed {
  return {
    pr: `${row.fullName}#${row.number}`,
    repo: row.fullName,
    number: row.number,
    url: row.url,
    title: row.title,
    branch: row.headRef,
    sha,
    event: `Pull request ${row.fullName}#${row.number} "${row.title}" (${row.url}, branch ${row.headRef}) passed CI on its latest commit (${sha.slice(0, 7)}).`,
  };
}

/** Something changed on a pull request waiting to merge when CI passes: its thread's agent looks at it shortly. */
async function lookAtAutoMerge(env: PullsEnv, row: Row, delaySec = 1): Promise<void> {
  if (!row.autoMerge) return;
  try {
    const agent = await getAgentByName(env.THREAD_AGENT, row.threadId);
    await agent.autoMergeSoon({ repoId: row.repoId, number: row.number }, delaySec);
  } catch (err) {
    // The repeating check comes round anyway.
    console.warn("auto merge check not scheduled", row.url, err);
  }
}

async function wake(env: PullsEnv, row: Row, what: string, settled?: { pr: string; merged: boolean }, external?: string) {
  const agent = await getAgentByName(env.THREAD_AGENT, row.threadId);
  const event = `Pull request ${row.fullName}#${row.number} "${row.title}" (${row.url}, branch ${row.headRef}) ${what}`;
  await agent.wake({ kind: "github", event, ...(settled && { settled }), ...(external && { external }) });
}


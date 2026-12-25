import { createDb, schema } from "@myrel/db";
import type { MergePullInput, PullMergeState, PullRequest } from "@myrel/protocol";
import { and, eq, sql } from "drizzle-orm";
import { githubFetch, installationToken } from "./app";
import { type CiPassed, ciPassedOf, MergeError, mergePullRequest, mergeView, type PullRow, READ, savePull, threadPull, toPullRequest } from "./pulls";

/**
 * "Merge when CI passes": a person who can merge on GitHub chooses it for one pull request at the
 * commit they looked at, and Myrel merges that commit once its CI is done and green. It is only ever
 * a person's press of the button (the routes), never an agent's tool. Anything that changes what
 * they agreed to (new commits, a failure, requested changes, a conflict) ends it.
 *
 * The thread's agent does the looking: shortly after a webhook that may matter (autoMergeSoon), and
 * every AUTO_MERGE_CHECK_SEC, as commit statuses send Myrel no event.
 */

const { projects, pullRequests } = schema;

export const AUTO_MERGE_CHECK_SEC = 120;
/** After a check passed: a workflow's next job may not be there yet, so not at once. */
export const AUTO_MERGE_SETTLE_SEC = 15;
/** One nobody's CI ever finished for is given up on, rather than merging days later. */
export const AUTO_MERGE_EXPIRES_MS = 24 * 60 * 60 * 1000;

/** set: which wait the repeating check belongs to (its `at`); a check without it looks at whichever there is. */
export type AutoMergeCheck = { repoId: number; number: number; set?: string };

/** Why a waiting merge ended without merging. */
export type AutoMergeStop =
  | "head_moved"
  | "draft"
  | "conflict"
  | "checks_failed"
  | "changes_requested"
  | "review_changes"
  | "forbidden"
  | "not_member"
  | "archived"
  | "method"
  | "refused"
  | "expired";

export type AutoMergeStep =
  /** Nothing waits here any more (merged, closed, cancelled or set anew). */
  | { do: "nothing" }
  | { do: "wait" }
  | { do: "stop"; row: PullRow; reason: AutoMergeStop }
  /** CI is done and green, and nothing on GitHub is in the way. */
  | { do: "merge"; row: PullRow; ci: CiPassed };

/** Chooses it for the person, or throws MergeError. A commit whose CI passed meanwhile is taken too: the first check merges it. */
export async function setAutoMerge(
  env: Env,
  projectId: string,
  threadId: string,
  fullName: string,
  number: number,
  user: { id: string; name: string },
  input: MergePullInput,
): Promise<{ pr: PullRequest; check: Required<AutoMergeCheck> }> {
  const row = await threadPull(env, projectId, threadId, fullName, number);
  if (!row) throw new MergeError("No such pull request in this thread.", "not_found");
  const { state } = await mergeView(env, row, user.id);
  if (!state.permitted) throw new MergeError("Your GitHub account cannot merge into this repository.", "forbidden");
  if (state.sha !== input.sha) throw new MergeError("New commits arrived since you looked; check the changes again.", "head_moved");
  if (state.blocked && state.blocked !== "checks_pending") throw new MergeError(`It cannot be merged right now (${state.blocked}).`, "blocked");
  if (!state.methods.includes(input.method)) throw new MergeError(`The repository does not allow ${input.method} merges.`, "blocked");
  const at = new Date().toISOString();
  const next = await savePull(env, row, { autoMerge: { userId: user.id, name: user.name, ...input, at } });
  return { pr: toPullRequest(next), check: { repoId: row.repoId, number: row.number, set: at } };
}

/** Any member may call it off. cancelled: false when none was waiting (it may just have merged). */
export async function cancelAutoMerge(
  env: Env,
  projectId: string,
  threadId: string,
  fullName: string,
  number: number,
): Promise<{ pr: PullRequest; cancelled: boolean } | null> {
  const row = await threadPull(env, projectId, threadId, fullName, number);
  if (!row) return null;
  const cancelled = !!row.autoMerge && (await claim(env, row));
  const after = cancelled ? await savePull(env, row, {}) : ((await threadPull(env, projectId, threadId, fullName, number)) ?? row);
  return { pr: toPullRequest(after), cancelled };
}

/** Looks at a waiting merge on GitHub and says what to do now. Throws when GitHub cannot be asked; the next check looks again. */
export async function autoMergeStep(env: Env, check: AutoMergeCheck): Promise<AutoMergeStep> {
  const [row] = await createDb(env.DB)
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, check.repoId), eq(pullRequests.number, check.number)))
    .limit(1);
  const auto = row?.autoMerge;
  if (!auto || row.state !== "open" || (check.set !== undefined && check.set !== auto.at)) return { do: "nothing" };
  const stop = (reason: AutoMergeStop): AutoMergeStep => ({ do: "stop", row, reason });
  if (Date.now() - Date.parse(auto.at) > AUTO_MERGE_EXPIRES_MS) return stop("expired");
  // An archived project changes nothing on GitHub either; the wait does not come back with a restore.
  const [project] = await createDb(env.DB).select({ archivedAt: projects.archivedAt }).from(projects).where(eq(projects.id, row.projectId));
  if (project?.archivedAt) return stop("archived");
  const member = await env.DB.prepare("SELECT 1 AS y FROM project_members WHERE project_id = ? AND user_id = ?").bind(row.projectId, auto.userId).first();
  if (!member) return stop("not_member");

  const { state } = await mergeView(env, row, auto.userId);
  // Someone merged or closed it; the pull_request event tells the thread.
  if (state.blocked === "closed") {
    await stopAutoMerge(env, row);
    return { do: "nothing" };
  }
  if (state.sha !== auto.sha) return stop("head_moved");
  if (!state.permitted) return stop("forbidden");
  const ended = stopFor(state.blocked);
  if (ended) return stop(ended);
  if (!state.methods.includes(auto.method)) return stop("method");
  if (state.blocked || !(await suitesDone(env, row, auto.sha))) return { do: "wait" };
  return { do: "merge", row, ci: ciPassedOf(row, auto.sha) };
}

/**
 * What in the way ends the wait. Running CI does not, nor GitHub still working it out, nor a branch
 * rule: a required check that has not reported yet and a required review look the same from here.
 */
function stopFor(blocked: PullMergeState["blocked"]): AutoMergeStop | null {
  if (blocked === "draft" || blocked === "conflict" || blocked === "checks_failed" || blocked === "changes_requested") return blocked;
  return null;
}

/**
 * Whether every check suite on the commit is finished. Between two jobs of a workflow all check runs
 * that exist have passed while the next one is still to come; its suite says so. Installed apps that
 * never report leave an empty suite queued for good, so those do not count; an empty one of GitHub
 * Actions is a workflow about to start.
 */
async function suitesDone(env: Env, row: PullRow, sha: string): Promise<boolean> {
  const { token } = await installationToken(env, row.installationId, { repositoryIds: [row.repoId], permissions: READ });
  const { check_suites } = await githubFetch<{
    check_suites: { status: string | null; latest_check_runs_count?: number; app?: { slug?: string } | null }[];
  }>(token, `/repos/${row.fullName}/commits/${sha}/check-suites?per_page=100`);
  return check_suites.every((s) => s.status === "completed" || (!s.latest_check_runs_count && s.app?.slug !== "github-actions"));
}

/** Ends the wait this row holds; false when someone else did meanwhile, so only one check merges or reports it. */
async function claim(env: Env, row: PullRow): Promise<boolean> {
  const taken = await createDb(env.DB)
    .update(pullRequests)
    .set({ autoMerge: null })
    .where(
      and(
        eq(pullRequests.repoId, row.repoId),
        eq(pullRequests.number, row.number),
        sql`json_extract(${pullRequests.autoMerge}, '$.at') = ${row.autoMerge!.at}`,
      ),
    )
    .returning({ number: pullRequests.number });
  return taken.length > 0;
}

/** Ends the wait without merging; false when it had ended already. */
export async function stopAutoMerge(env: Env, row: PullRow): Promise<boolean> {
  if (!(await claim(env, row))) return false;
  await savePull(env, row, {});
  return true;
}

/**
 * Merges for the person who chose it, through the same checks as their own press of Merge. null: it
 * was not this check's to do, or GitHub could not be reached and the wait goes on.
 */
export async function runAutoMerge(env: Env, row: PullRow): Promise<{ merged: true } | { merged: false; reason: AutoMergeStop; message?: string } | null> {
  const auto = row.autoMerge!;
  if (!(await claim(env, row))) return null;
  try {
    await mergePullRequest(env, row.projectId, row.threadId, row.fullName, row.number, auto.userId, {
      method: auto.method,
      sha: auto.sha,
      deleteBranch: auto.deleteBranch,
    });
    await savePull(env, row, {});
    return { merged: true };
  } catch (err) {
    if (err instanceof MergeError && err.code !== "github") {
      await savePull(env, row, {});
      if (err.code === "head_moved" || err.code === "forbidden") return { merged: false, reason: err.code };
      return { merged: false, reason: "refused", message: err.message };
    }
    console.warn("merge when CI passes: GitHub could not merge, trying again", row.url, err);
    // Put back, unless the person chose anew meanwhile.
    await createDb(env.DB)
      .update(pullRequests)
      .set({ autoMerge: auto })
      .where(
        and(
          eq(pullRequests.repoId, row.repoId),
          eq(pullRequests.number, row.number),
          eq(pullRequests.state, "open"),
          sql`${pullRequests.autoMerge} IS NULL`,
        ),
      );
    return null;
  }
}

type Named = { fullName: string; number: number };
const nameOf = (pr: Named) => `${pr.fullName}#${pr.number}`;

export function autoMergeSetMessage(pr: Named, by: string, sha: string, tr: boolean): string {
  const commit = sha.slice(0, 7);
  return tr
    ? `${by}, ${nameOf(pr)} için "CI geçince merge et" seçti (commit ${commit}).`
    : `${by} chose "Merge when CI passes" for ${nameOf(pr)} (commit ${commit}).`;
}

export function autoMergeCancelledMessage(pr: Named, by: string, tr: boolean): string {
  return tr ? `${by}, ${nameOf(pr)} için "CI geçince merge et" seçimini iptal etti.` : `${by} cancelled "Merge when CI passes" for ${nameOf(pr)}.`;
}

export function autoMergeDoneMessage(pr: Named, by: string, tr: boolean): string {
  return tr ? `CI geçti, ${nameOf(pr)} merge edildi (${by} seçmişti).` : `CI passed and ${nameOf(pr)} was merged, as ${by} chose.`;
}

const STOPPED: Record<AutoMergeStop, { en: string; tr: string }> = {
  head_moved: { en: "new commits arrived after it was chosen", tr: "seçildikten sonra yeni commit'ler geldi" },
  draft: { en: "it was turned into a draft", tr: "draft'a çevrildi" },
  conflict: { en: "it conflicts with its base branch", tr: "base dalıyla conflict var" },
  checks_failed: { en: "CI failed", tr: "CI başarısız oldu" },
  changes_requested: { en: "a review asked for changes", tr: "bir review değişiklik istedi" },
  review_changes: { en: "the code review found something to change", tr: "kod incelemesi değişiklik istedi" },
  forbidden: { en: "the person who chose it can no longer merge into the repository on GitHub", tr: "seçen kişinin GitHub'da bu repoya merge yetkisi kalmadı" },
  not_member: { en: "the person who chose it is no longer in the project", tr: "seçen kişi artık projede değil" },
  archived: { en: "the project was archived", tr: "proje arşivlendi" },
  method: { en: "the repository no longer allows that way of merging", tr: "repo bu merge yöntemine artık izin vermiyor" },
  refused: { en: "GitHub did not allow the merge", tr: "GitHub merge'e izin vermedi" },
  expired: { en: "it did not become ready to merge within 24 hours", tr: "24 saat içinde merge edilebilir hale gelmedi" },
};

export function autoMergeStoppedMessage(pr: Named, reason: AutoMergeStop, tr: boolean, detail?: string): string {
  const why = `${STOPPED[reason][tr ? "tr" : "en"]}${detail ? ` (${detail})` : ""}`;
  return tr
    ? `${nameOf(pr)} kendiliğinden merge edilmeyecek: ${why}. Hazır olunca Pull request sekmesinden yeniden seçebilirsiniz.`
    : `${nameOf(pr)} will not merge by itself any more: ${why}. Choose it again in the Pull request tab when it is ready.`;
}

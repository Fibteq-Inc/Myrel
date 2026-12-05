import type { HomeThreadPeek, LiveThread, Notification, Project } from "@myrel/protocol";

export type LiveThreadRow = { project: Project; thread: LiveThread };

/** The ongoing list's parts: what waits on a person, by what it asks of them, then the rest. */
export type LiveThreadGroups = {
  /** A card or a question waits for the person's choice. */
  decisions: LiveThreadRow[];
  /** The agent handed something over for the person to look at. */
  reviews: LiveThreadRow[];
  /** Stuck on something only the person can change. */
  blocked: LiveThreadRow[];
  /** Its turn failed. */
  failed: LiveThreadRow[];
  /** All that wait on a person, in the list's order. */
  waiting: LiveThreadRow[];
  working: LiveThreadRow[];
  replied: LiveThreadRow[];
};

/**
 * Open threads across the person's projects, split by who is up: a person, or an agent; then those that
 * answered and ask nothing but are not closed yet. What waits on a person is split further by what it
 * asks (a decision, a review, something to unblock, a failure). Waiting and working rows follow the
 * project list's own order, then each project's oldest thread first, so they keep their place as plans
 * move; replied rows come newest first.
 */
export function liveThreadGroups(projects: Project[]): LiveThreadGroups {
  const rows = projects.flatMap((project) => (project.live ?? []).map((thread) => ({ project, thread })));
  const waits = ({ thread }: LiveThreadRow) => thread.state === "waiting" || thread.state === "failed";
  const waiting = rows.filter(waits);
  const replied = projects
    .flatMap((project) => (project.replied ?? []).map((thread) => ({ project, thread })))
    .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt));
  return {
    decisions: waiting.filter(({ thread }) => thread.state !== "failed" && (thread.cards > 0 || thread.needs === "decision")),
    reviews: waiting.filter(({ thread }) => thread.state !== "failed" && !thread.cards && thread.needs !== "decision" && thread.needs !== "blocked"),
    blocked: waiting.filter(({ thread }) => thread.state !== "failed" && !thread.cards && thread.needs === "blocked"),
    failed: waiting.filter(({ thread }) => thread.state === "failed"),
    waiting,
    working: rows.filter((row) => !waits(row)),
    replied,
  };
}

/** How far a working thread's plan is, from its "2/5", as a share of the whole (null: no plan to show). */
export function liveProgress(thread: LiveThread): number | null {
  const m = /^(\d+)\/(\d+)$/.exec(thread.progress ?? "");
  if (!m) return null;
  const total = Number(m[2]);
  return total > 0 ? Math.min(1, Number(m[1]) / total) : null;
}

/** Every thread the ongoing list holds, by id. */
function listedThreads(projects: Project[]): Set<string> {
  return new Set(projects.flatMap((p) => [...(p.live ?? []), ...(p.replied ?? [])].map((t) => t.id as string)));
}

export type RecentThread = { project: Project; notification: Notification };

/** How many threads the home page lists as having last finished or answered. */
const RECENT_THREADS = 5;

/**
 * The threads that last finished or answered, newest first, from the person's notifications (which come
 * newest first): each thread once, by its latest news, and none the ongoing list holds (at work, waiting
 * or replied and not closed).
 */
export function recentThreads(notifications: Notification[], projects: Project[]): RecentThread[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const seen = listedThreads(projects);
  const rows: RecentThread[] = [];
  for (const notification of notifications) {
    const project = byId.get(notification.projectId);
    if (!project || !notification.threadId || seen.has(notification.threadId)) continue;
    seen.add(notification.threadId);
    // The thread's latest news decides: one that last failed or asked something is not "recently done".
    if (notification.kind === "done" || notification.kind === "ready") rows.push({ project, notification });
    if (rows.length === RECENT_THREADS) break;
  }
  return rows;
}

/** How many closed threads the ongoing list's "recently closed" holds. */
const CLOSED_THREADS = 10;

/**
 * The threads that were last closed, newest first, from the person's notifications (which come newest
 * first): each thread once, by its latest news, so one reopened and at work again, or one whose latest
 * news is not its closing, is left out.
 */
export function closedThreads(notifications: Notification[], projects: Project[]): RecentThread[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const seen = listedThreads(projects);
  const rows: RecentThread[] = [];
  for (const notification of notifications) {
    const project = byId.get(notification.projectId);
    if (!project || !notification.threadId || seen.has(notification.threadId)) continue;
    seen.add(notification.threadId);
    if (notification.kind === "done") rows.push({ project, notification });
    if (rows.length === CLOSED_THREADS) break;
  }
  return rows;
}

/** How long the pointer rests on a row before its preview opens (and its details are asked for). */
export const PEEK_HOVER_MS = 350;
/** A thread's preview details are asked for again after this long. */
export const PEEK_STALE_MS = 30_000;
/** While a thread's quick window is open, it is asked again this often. */
export const PEEK_POLL_MS = 5_000;

type PeekStep = NonNullable<HomeThreadPeek["plan"]>["steps"][number];

/**
 * A plan's top-level steps for a small preview, at most `max`: the finished ones before the step at
 * work fold into a count (`done`), the ones past what fits into another (`more`).
 */
export function peekPlan(plan: HomeThreadPeek["plan"], max = 5): { done: number; steps: PeekStep[]; more: number } {
  const steps = (plan?.steps ?? []).filter((s) => s.depth === 0 && s.state !== "skipped");
  if (steps.length <= max) return { done: 0, steps, more: 0 };
  const at = steps.findIndex((s) => s.state !== "done");
  // Everything finished: the last ones show.
  const from = at < 0 ? steps.length - max + 1 : Math.max(0, Math.min(at - 1, steps.length - max + 1));
  const shown = steps.slice(from, from + max - 1);
  return { done: from, steps: shown, more: steps.length - from - shown.length };
}

/** The agent's newest message in a preview, if any. */
export function peekReply(peek: HomeThreadPeek | undefined): HomeThreadPeek["messages"][number] | undefined {
  return peek?.messages.findLast((m) => m.authorKind === "agent" && m.text);
}

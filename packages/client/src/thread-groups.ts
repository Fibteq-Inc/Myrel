import { type Thread, threadWaitsOnPerson } from "@myrel/protocol";
import { type ProjectState, threadChildren } from "./project-state";
import { compareIso } from "./tasks";

/**
 * Where an open thread stands, in the order the Threads tab lists them: a person's turn, at work, a pull
 * request of its open for review, or answered with nothing left open.
 */
export const THREAD_GROUPS = ["waiting", "working", "review", "idle"] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];

export type GroupedThreads = {
  /** The groups that hold a thread, in THREAD_GROUPS order. */
  open: { group: ThreadGroup; threads: Thread[] }[];
  resolved: Thread[];
  /** Threads shown under the one they check (see threadChildren), not in a group of their own. */
  children: Map<string, Thread[]>;
};

function groupOf(thread: Thread, reviewable: Set<string>): ThreadGroup {
  if (threadWaitsOnPerson({ ...thread, waiting: thread.summary?.waiting })) return "waiting";
  if (thread.status === "working") return "working";
  return reviewable.has(thread.id) ? "review" : "idle";
}

/** The project's threads by where they stand, most recently active first; `query` keeps the titles that have it. */
export function groupThreads(state: Pick<ProjectState, "threads" | "pullRequests">, query = ""): GroupedThreads {
  const q = query.trim().toLocaleLowerCase();
  const all = Object.values(state.threads)
    .filter((t) => !t.parentId || !state.threads[t.parentId])
    .filter((t) => !q || t.title.toLocaleLowerCase().includes(q))
    .sort((a, b) => compareIso(b.updatedAt, a.updatedAt));
  const reviewable = new Set<string>(Object.values(state.pullRequests).flatMap((pr) => (pr.state === "open" ? [pr.threadId] : [])));
  const open = all.filter((t) => !t.resolved);
  return {
    open: THREAD_GROUPS.map((group) => ({ group, threads: open.filter((t) => groupOf(t, reviewable) === group) })).filter((g) => g.threads.length > 0),
    resolved: all.filter((t) => t.resolved),
    children: threadChildren(state),
  };
}

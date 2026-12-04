import type { HomeSummary, HomeSummaryThread, Project } from "@myrel/protocol";
import type { HomeNotification } from "./prompt";

/** Threads each part of a morning summary names at most. */
const SUMMARY_ITEMS = 8;

/**
 * The morning summary from what the home page already knows, without a model: the threads that wait on
 * the person (from each project's live threads), and what finished or failed in the last day (from
 * their notifications). The apps word it.
 */
export function morningSummary(projects: Project[], lastDay: HomeNotification[]): HomeSummary {
  const waiting: HomeSummaryThread[] = [];
  let working = 0;
  for (const p of projects) {
    for (const t of p.live ?? []) {
      if (t.state === "waiting" || t.state === "failed") waiting.push({ projectId: p.id, projectName: p.name, threadId: t.id, title: t.title });
      else if (t.state === "working") working++;
    }
  }
  const latest = new Map<string, HomeNotification>();
  // Newest first: a thread's latest notification says how it stands.
  for (const n of lastDay) {
    const key = n.threadId ?? `${n.projectId}:${n.title}`;
    if (!latest.has(key)) latest.set(key, n);
  }
  const of = (kind: string) =>
    [...latest.values()]
      .filter((n) => n.kind === kind)
      .slice(0, SUMMARY_ITEMS)
      .map((n) => ({ projectId: n.projectId, projectName: n.projectName, threadId: n.threadId, title: n.title }));
  return { waiting: waiting.slice(0, SUMMARY_ITEMS), finished: of("done"), failed: of("failed"), working };
}

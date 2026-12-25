import { checklistProgress, limitResumesAt, parseChecklist, resumeTime } from "@myrel/client";
import type { MessageKey, Translate } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import type { Thread, ThreadCloseReason } from "@myrel/protocol";
import { CircleAlert, CircleCheck, CircleDot, CircleMinus, CirclePause, Clock, LoaderCircle } from "lucide-react";

type StatusKey = "working" | "limited" | "blocked" | "review_ready" | "replied" | "done" | "failed" | "closed";

const STATUS: Record<StatusKey, { label: MessageKey; tone: string }> = {
  working: { label: "status.working", tone: "text-subtle" },
  limited: { label: "status.limited", tone: "text-subtle" },
  blocked: { label: "status.reviewReady", tone: "text-warn" },
  review_ready: { label: "status.reviewReady", tone: "text-warn" },
  replied: { label: "status.replied", tone: "text-subtle" },
  done: { label: "status.done", tone: "text-subtle" },
  failed: { label: "status.failed", tone: "text-bad" },
  closed: { label: "status.closedCancelled", tone: "text-subtle" },
};

/** A thread closed as opened by mistake says why. */
const CLOSED: Record<ThreadCloseReason, MessageKey> = {
  duplicate: "status.closedDuplicate",
  misrouted: "status.closedMisrouted",
  cancelled: "status.closedCancelled",
};

function statusKey(thread: Thread): StatusKey {
  if (thread.closeReason) return "closed";
  if (thread.resolved) return "done";
  if (limitResumesAt(thread)) return "limited";
  return thread.status === "review_ready" && !thread.needs ? "replied" : thread.status;
}

/** The thread's state in a few words, plus the color class it reads in. */
export function threadStatus(thread: Thread, t: Translate) {
  const { label, tone } = STATUS[statusKey(thread)];
  const resumes = limitResumesAt(thread);
  if (resumes) return { label: t("status.limited", { time: resumeTime(resumes) }), tone };
  return { label: t(thread.closeReason ? CLOSED[thread.closeReason] : label), tone };
}

/**
 * What the thread is doing right now: its active checklist step and how far
 * its plan is (e.g. "2/5"), else its status.
 */
export function threadActivity(thread: Thread, t: Translate): { label: string; tone: string; progress?: string } {
  if (thread.status === "working" && !thread.resolved && !thread.resumesAt && thread.statusText) {
    const { items } = parseChecklist(thread.statusText);
    const step = activeStep(items);
    const { done, total } = checklistProgress(items);
    if (step) return { label: step, tone: "text-muted", progress: total > 1 ? `${done}/${total}` : undefined };
  }
  return threadStatus(thread, t);
}

export function currentStep(statusText: string) {
  return activeStep(parseChecklist(statusText).items);
}

/** The innermost active step: a running task's own step says more than the plan step it sits under. */
function activeStep(items: ReturnType<typeof parseChecklist>["items"]) {
  return items.findLast((i) => i.state === "active")?.text ?? null;
}

export function ThreadStatusIcon({ thread, size = 16 }: { thread: Thread; size?: number }) {
  const key = statusKey(thread);
  const props = { size, "aria-hidden": true, className: "flex-none" } as const;
  switch (key) {
    case "working":
      return <LoaderCircle {...props} className="flex-none animate-spin text-accent" />;
    case "limited":
      return <Clock {...props} className="flex-none text-subtle" />;
    case "blocked":
      return <CirclePause {...props} className="flex-none text-warn" />;
    case "review_ready":
      return <CircleDot {...props} className="flex-none text-warn" />;
    case "replied":
      return <CircleDot {...props} className="flex-none text-subtle" />;
    case "done":
      return <CircleCheck {...props} className="flex-none text-ok" />;
    case "failed":
      return <CircleAlert {...props} className="flex-none text-bad" />;
    case "closed":
      return <CircleMinus {...props} className="flex-none text-subtle" />;
  }
}

/** "⚠ N": cards in the thread still waiting for people (ThreadSummary.waiting); nothing when none. */
export function WaitingBadge({ count }: { count: number | undefined }) {
  const t = useT();
  if (!count) return null;
  const label = t("chat.waiting", { count });
  return (
    <span role="img" aria-label={label} title={label} className="flex flex-none items-center gap-1 text-xs font-medium tabular-nums text-warn">
      <CircleAlert size={13} aria-hidden="true" />
      {count}
    </span>
  );
}

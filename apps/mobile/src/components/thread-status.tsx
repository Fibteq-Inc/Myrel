import { limitResumesAt, parseChecklist, resumeTime } from "@myrel/client";
import type { MessageKey } from "@myrel/i18n";
import type { Thread, ThreadCloseReason } from "@myrel/protocol";
import { useT } from "@myrel/i18n/react";
import { CircleAlert, CircleCheck, CircleDot, CircleMinus, CirclePause, Clock } from "lucide-react-native";
import { Text, View } from "react-native";
import { type Colors, useColors } from "../theme";
import { Spinner } from "./ui";

type StatusKey = "working" | "limited" | "blocked" | "review_ready" | "replied" | "done" | "failed" | "closed";

const STATUS: Record<StatusKey, { label: MessageKey; color: keyof Colors }> = {
  working: { label: "status.working", color: "subtle" },
  limited: { label: "status.limited", color: "subtle" },
  blocked: { label: "status.reviewReady", color: "warn" },
  review_ready: { label: "status.reviewReady", color: "warn" },
  replied: { label: "status.replied", color: "subtle" },
  done: { label: "status.done", color: "subtle" },
  failed: { label: "status.failed", color: "bad" },
  closed: { label: "status.closedCancelled", color: "subtle" },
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

type Translate = (key: MessageKey, values?: { time: string }) => string;

/** The thread's state in a few words, plus the color it reads in. */
export function threadStatus(thread: Thread, t: Translate, colors: Colors) {
  const s = STATUS[statusKey(thread)];
  const resumes = limitResumesAt(thread);
  if (resumes) return { label: t("status.limited", { time: resumeTime(resumes) }), color: colors[s.color] };
  return { label: t(thread.closeReason ? CLOSED[thread.closeReason] : s.label), color: colors[s.color] };
}

/** What the thread is doing right now: its active checklist step, else its status. */
export function threadActivity(thread: Thread, t: Translate, colors: Colors) {
  if (thread.status === "working" && !thread.resolved && !thread.resumesAt && thread.statusText) {
    const step = parseChecklist(thread.statusText).items.find((i) => i.state === "active")?.text;
    if (step) return { label: step, color: colors.muted };
  }
  return threadStatus(thread, t, colors);
}

export function ThreadStatusIcon({ thread, size = 16 }: { thread: Thread; size?: number }) {
  const colors = useColors();
  switch (statusKey(thread)) {
    case "working":
      return <Spinner size={size} />;
    case "limited":
      return <Clock size={size} color={colors.subtle} />;
    case "blocked":
      return <CirclePause size={size} color={colors.warn} />;
    case "review_ready":
      return <CircleDot size={size} color={colors.warn} />;
    case "replied":
      return <CircleDot size={size} color={colors.subtle} />;
    case "done":
      return <CircleCheck size={size} color={colors.ok} />;
    case "failed":
      return <CircleAlert size={size} color={colors.bad} />;
    case "closed":
      return <CircleMinus size={size} color={colors.subtle} />;
  }
}

/** "⚠ N": cards in the thread still waiting for people (ThreadSummary.waiting); nothing when none. */
export function WaitingBadge({ count }: { count: number | undefined }) {
  const t = useT();
  const colors = useColors();
  if (!count) return null;
  return (
    <View accessible accessibilityLabel={t("chat.waiting", { count })} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <CircleAlert size={13} color={colors.warn} />
      <Text style={{ color: colors.warn, fontSize: 12, fontWeight: "600" }}>{count}</Text>
    </View>
  );
}

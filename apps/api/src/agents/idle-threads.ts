import { IDLE_RESOLVE_DAYS, type Thread, threadWaitsOnPerson } from "@myrel/protocol";

/** How often a project with threads that answered looks for ones to resolve. */
export const IDLE_SWEEP_SEC = 24 * 60 * 60;
/** The first look after the project's object starts, and the next one when a look left some for later. */
export const IDLE_SWEEP_SOON_SEC = 5 * 60;
/** Threads one look resolves at most: each is asked whether it is really idle. */
export const IDLE_SWEEP_MAX = 25;

/** An open thread that answered and asks nothing of anyone: it may be resolved once it has been quiet long enough. */
export function answered(thread: Pick<Thread, "status" | "needs" | "resolved" | "summary">): boolean {
  return !thread.resolved && thread.status === "review_ready" && !threadWaitsOnPerson({ ...thread, waiting: thread.summary?.waiting });
}

/** Whether nothing happened in the thread for IDLE_RESOLVE_DAYS: no change to it and no message in it. */
export function quietLongEnough(updatedAt: string, lastMessageAt: string | null, now: number): boolean {
  const last = Math.max(Date.parse(updatedAt), lastMessageAt ? Date.parse(lastMessageAt) : 0);
  return now - last >= IDLE_RESOLVE_DAYS * 24 * 60 * 60 * 1000;
}

/** The line in the thread that says why it is resolved. */
export function idleResolvedMessage(language: string): string {
  return language === "tr"
    ? `Bu thread ${IDLE_RESOLVE_DAYS} gündür sessizdi ve bekleyen bir şeyi yoktu, bu yüzden çözüldü olarak işaretlendi. Devam etmek için buraya yazman yeterli.`
    : `This thread was quiet for ${IDLE_RESOLVE_DAYS} days with nothing left open, so it was marked resolved. Write here to pick it up again.`;
}

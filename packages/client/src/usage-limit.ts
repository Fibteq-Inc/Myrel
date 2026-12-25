import type { Thread } from "@myrel/protocol";

/** When an open thread goes on by itself after its CLI's usage limit (Thread.resumesAt); null when it waits for none. */
export function limitResumesAt(thread: Pick<Thread, "status" | "resolved" | "resumesAt">): string | null {
  return thread.status === "working" && !thread.resolved ? thread.resumesAt : null;
}

// Kept: building an Intl formatter is slow on phones, and lists draw many threads.
let formats: { time: Intl.DateTimeFormat; day: Intl.DateTimeFormat } | undefined;

/** That time in the device's time zone: "17:00" today, with the day on any other ("28 Dec, 17:00"). */
export function resumeTime(at: string, now = new Date()): string {
  formats ??= {
    time: new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }),
    day: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
  };
  const date = new Date(at);
  return (date.toDateString() === now.toDateString() ? formats.time : formats.day).format(date);
}

import { z } from "zod";

/**
 * Work Myrel noticed but nobody asked for yet, offered as a card of threads a person starts one by
 * one or all at once. Posted by the coordinator in the project chat or by a thread's agent in its
 * thread. Nothing starts without a person's tap. The card travels as a message body holding a fenced
 * ```threads block of JSON; Myrel edits that message as its threads start.
 */
export const MAX_SUGGESTED_THREADS = 6;

export const SuggestedThread = z.object({
  title: z.string().trim().min(1).max(80),
  /** The whole brief the thread gets, shown on the card: people read what they start. */
  brief: z.string().trim().min(1).max(800),
  /** The thread it became, once started. */
  threadId: z.string().optional(),
});
export type SuggestedThread = z.infer<typeof SuggestedThread>;

export const ThreadSuggestions = z.object({
  /** One line over the list, in the person's language. */
  intro: z.string().trim().min(1).max(400),
  threads: z.array(SuggestedThread).min(1).max(MAX_SUGGESTED_THREADS),
  /** dismissed: a person said not now to the ones not started. */
  state: z.enum(["open", "dismissed"]).default("open"),
});
export type ThreadSuggestions = z.infer<typeof ThreadSuggestions>;
export type ThreadSuggestionsInput = z.input<typeof ThreadSuggestions>;

export const THREADS_LANG = "threads";

/** The message body for a card of suggested threads. */
export function formatThreadSuggestions(card: ThreadSuggestionsInput): string {
  return "```" + THREADS_LANG + "\n" + JSON.stringify(ThreadSuggestions.parse(card), null, 2) + "\n```";
}

/** The suggested threads a card's body carries, or null when the body is not one. */
export function parseThreadSuggestions(body: string): ThreadSuggestions | null {
  const m = /^```threads\n([\s\S]*)\n```$/.exec(body.trim());
  if (!m) return null;
  try {
    const result = ThreadSuggestions.safeParse(JSON.parse(m[1]!));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** The card as plain text, where a card cannot be drawn (previews, copying); null for any other body. */
export function threadSuggestionsText(body: string): string | null {
  const card = parseThreadSuggestions(body);
  return card && [card.intro, ...card.threads.map((s, i) => `${i + 1}. ${s.title}`)].join("\n");
}

/** Which of a card's threads to start, by their place in its list (from 0). */
export const StartSuggestedInput = z.object({
  threads: z.array(z.number().int().min(0).max(MAX_SUGGESTED_THREADS - 1)).min(1).max(MAX_SUGGESTED_THREADS),
});
export type StartSuggestedInput = z.infer<typeof StartSuggestedInput>;

/** The threads asked for, in the same order; one already started keeps its thread. */
export type StartSuggestedResult = { threadIds: string[] };

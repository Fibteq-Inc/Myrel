import { z } from "zod";
import { parseConnectorInput } from "./connector-input";
import { parseConnectorSuggestion } from "./connector-suggestion";
import { type DecisionAnswer, decisionsIn, decisionState, withoutDecisions } from "./decision";
import type { Message, Thread } from "./models";
import { isPlanMessage } from "./plan";
import { parseResearch } from "./research";
import { parseThreadSuggestions } from "./thread-suggestions";
import { parseVisualCheck } from "./visual-check";

/**
 * A thread read through its link (Thread.share) by someone signed in to Myrel, a member of the project
 * or not. It is a copy of what was said up to the moment it was shared, holding only what this file
 * names: nothing else about the project, its people or its computers leaves with it.
 */
export const SharedQuestion = z.object({
  question: z.string(),
  /** The option picked or the person's own words; null while nothing answered it. */
  answer: z.string().nullable(),
});
export type SharedQuestion = z.infer<typeof SharedQuestion>;

export const SharedEntry = z.object({
  from: z.enum(["person", "myrel"]),
  /** The person's display name; null for Myrel, and for an account that is gone. */
  name: z.string().nullable(),
  at: z.string(),
  body: z.string(),
  /** Names of what was attached or delivered. The files themselves are not shared. */
  files: z.array(z.string()),
  questions: z.array(SharedQuestion),
});
export type SharedEntry = z.infer<typeof SharedEntry>;

/** What the link shows. */
export const SharedThread = z.object({
  title: z.string(),
  /** The moment it shows the thread as of. */
  updatedAt: z.string(),
  entries: z.array(SharedEntry),
});
export type SharedThread = z.infer<typeof SharedThread>;

/** What the link would show if it were made now. */
export const SharePreview = z.object({
  title: z.string(),
  entries: z.array(SharedEntry),
  /** Sent back with ShareThreadInput, so a message that came in after the look stays out of the link. */
  upTo: z.number().int().nonnegative(),
});
export type SharePreview = z.infer<typeof SharePreview>;

export const ShareThreadInput = z.object({ upTo: z.number().int().nonnegative() });
export type ShareThreadInput = z.infer<typeof ShareThreadInput>;

/** The link's secret part, for those who may share the thread. The link is `<server>/shared/<token>`. */
export type ThreadShareLink = { token: string };

/** The page a thread's link opens, on the server at `origin`. */
export function sharedThreadUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/shared/${encodeURIComponent(token)}`;
}

/** Who may make, renew and end a thread's link: the person it works for and the project's owner and admins. */
export function mayShareThread(thread: Pick<Thread, "ownerId">, userId: string, role: string | undefined): boolean {
  return role === "owner" || role === "admin" || (role !== undefined && !!thread.ownerId && thread.ownerId === userId);
}

/** An entry as the server keeps it: with the author's account id, so the name is looked up when read. */
export type SharedEntryDraft = Omit<SharedEntry, "name"> & { authorId: string | null };

/**
 * The entries a conversation (oldest message first) shares. Left out whole: Myrel's system notes, the
 * plan, notes from the project's coordinator, and every card Myrel acts on itself (a permission, a
 * connector, a research, a visual check, suggested threads), since those name commands, computers,
 * memory and other threads. An agent's own questions stay, with their answers.
 */
export function sharedEntries(messages: readonly Message[]): SharedEntryDraft[] {
  const { answers, picks } = decisionState(messages);
  const entries: SharedEntryDraft[] = [];
  for (const m of messages) {
    // A pick shows on its question, and a pick on a card left out stays out with it.
    if (m.authorKind === "system" || m.relay || picks.has(m.id)) continue;
    const files = [...(m.attachments ?? []).map((a) => a.name), ...(m.artifacts ?? []).map((a) => a.title)];
    if (m.authorKind === "user") {
      if (m.body.trim() || files.length) entries.push({ from: "person", authorId: m.authorId, at: m.createdAt, body: m.body, files, questions: [] });
      continue;
    }
    if (isPlanMessage(m.body) || isMyrelCard(m.body)) continue;
    const cards = decisionsIn(m.body);
    if (cards.some((d) => !d.fromAgent)) continue;
    const given: readonly (DecisionAnswer | undefined)[] = answers.get(m.id) ?? [];
    const questions = cards.map((d, i) => ({ question: d.question, answer: given[i] ?? null }));
    const body = cards.length ? withoutDecisions(m.body) : m.body;
    if (body.trim() || files.length || questions.length) entries.push({ from: "myrel", authorId: null, at: m.createdAt, body, files, questions });
  }
  return entries;
}

function isMyrelCard(body: string): boolean {
  return !!(parseConnectorSuggestion(body) || parseConnectorInput(body) || parseResearch(body) || parseVisualCheck(body) || parseThreadSuggestions(body));
}

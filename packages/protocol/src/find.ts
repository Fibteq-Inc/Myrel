// Finding things in one conversation: the strip beside it that marks people's messages (the outline)
// and search inside it (Ctrl/Cmd+F). Both reach messages the device has not loaded, so the server
// builds them from the whole conversation with the same functions the apps use on what they hold.

import { parsePlanUpdate, planChecklist } from "./plan";

/** Characters of a person's message the strip's preview shows. */
export const OUTLINE_TEXT = 140;
/** Characters of the reply under it the preview shows. */
export const OUTLINE_REPLY = 200;
/** Shortest search, in characters. */
export const SEARCH_MIN = 2;
/** Longest search, in characters. */
export const SEARCH_MAX = 200;
/** Messages a search names at most, the newest ones. */
export const SEARCH_MAX_HITS = 500;
/** Messages one `since` page brings at most; a jump further back asks again. */
export const RANGE_PAGE_SIZE = 1000;
/** Messages a `since` page also brings from before the message jumped to. */
export const RANGE_CONTEXT = 8;

/** Days of people's messages the strip shows; older ones are reached by scrolling up or searching. */
export const RAIL_DAYS = 30;
/** People's messages the strip shows at least, however old, so a quiet conversation still has one. */
export const RAIL_MIN = 20;
/** Height (px) a point of the strip needs at least to be told apart and picked; more than fit leave the newest. */
export const RAIL_GAP = 6;

/** One person's message on the strip. */
export type OutlineEntry = {
  id: string;
  seq: number;
  authorId: string;
  createdAt: string;
  /** Its start, on one line. */
  text: string;
  /** Its length in characters (the strip draws longer messages a little longer). */
  length: number;
  /** The start of the first reply after it, on one line. */
  reply?: string;
};

/** The strip of a conversation: its people's messages, oldest first. */
export type ConversationOutline = {
  entries: OutlineEntry[];
  /** The newest message the server looked at; newer ones come from what the device holds. */
  lastSeq: number;
  /** People's messages older than `entries` were left out (see railEntries). */
  older?: boolean;
};

/** A message a search found, with how many times. */
export type SearchHit = { id: string; seq: number; count: number };

/** What a search found in a conversation, oldest first. */
export type ConversationSearch = {
  hits: SearchHit[];
  /** More messages matched than SEARCH_MAX_HITS; the oldest are left out. */
  truncated: boolean;
  /** The newest message the server looked at. */
  lastSeq: number;
};

/** What the strip and search read of a message. */
export type FindableMessage = {
  id: string;
  seq: number;
  authorKind: string;
  authorId: string;
  body: string;
  createdAt: string;
  /** A tap on a decision card: shown on the card, so not a point of its own on the strip. */
  pick?: unknown;
};

const DOTTED_I = /[İIı]/g;

/**
 * Text folded for matching: lower case, with Turkish dotted and dotless i the same as i. It keeps
 * every character where it was (same length), so a match found in it marks the original text.
 */
export function foldText(text: string): string {
  const quick = text.replace(DOTTED_I, "i").toLowerCase();
  if (quick.length === text.length) return quick;
  // A character whose lower case is longer stays as it is, so positions still line up.
  let out = "";
  for (const ch of text.replace(DOTTED_I, "i")) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

/** Where `query` occurs in `text`, ignoring case: [start, end) pairs, without overlaps. */
export function findMatches(text: string, query: string): Array<[number, number]> {
  const q = foldText(query.trim());
  if (q.length < SEARCH_MIN) return [];
  const t = foldText(text);
  const out: Array<[number, number]> = [];
  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + q.length)) out.push([at, at + q.length]);
  return out;
}

/** A message's start on one line, without code blocks or markdown marks. */
export function previewText(body: string, max: number): string {
  const plain = body
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(#{1,6}|>|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = plain || body.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A reply the strip's preview can show: not a plan card or a plan update line. */
function readableReply(m: FindableMessage): boolean {
  return m.authorKind === "agent" && planChecklist(m.body) === null && !parsePlanUpdate(m.body);
}

/**
 * The strip of a conversation from its messages (oldest first): each person's message, with the
 * start of the first reply after it. `lengths` gives full lengths when the bodies were cut short.
 */
export function buildOutline(messages: FindableMessage[], lengths?: Map<string, number>): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let open: OutlineEntry | null = null;
  for (const m of messages) {
    if (m.authorKind === "user") {
      if (m.pick) continue;
      open = {
        id: m.id,
        seq: m.seq,
        authorId: m.authorId,
        createdAt: m.createdAt,
        text: previewText(m.body, OUTLINE_TEXT),
        length: lengths?.get(m.id) ?? m.body.length,
      };
      out.push(open);
    } else if (open && !open.reply && readableReply(m)) {
      const reply = previewText(m.body, OUTLINE_REPLY);
      if (reply) open.reply = reply;
    }
  }
  return out;
}

/** Messages (oldest first) where `query` occurs, oldest first. */
export function searchMessages(messages: FindableMessage[], query: string): SearchHit[] {
  const out: SearchHit[] = [];
  for (const m of messages) {
    const count = findMatches(m.body, query).length;
    if (count) out.push({ id: m.id, seq: m.seq, count });
  }
  return out;
}

/**
 * The strip of a conversation from what the server sent (absent: everything is held) and the
 * messages the device holds: a held message wins (it is the freshest, e.g. after an edit), and
 * messages newer than the server's answer come from what is held.
 */
export function mergeOutline(held: FindableMessage[], server?: ConversationOutline | null): OutlineEntry[] {
  const mine = buildOutline(held);
  if (!server) return mine;
  const byId = new Map(server.entries.map((e) => [e.id, e]));
  for (const e of mine) {
    const old = byId.get(e.id);
    // A held message whose reply is not held yet keeps the server's reply.
    byId.set(e.id, old && !e.reply && old.reply ? { ...e, reply: old.reply } : e);
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** Search results from the server (absent: everything is held) together with the held messages. */
export function mergeSearch(held: FindableMessage[], query: string, server?: ConversationSearch | null): SearchHit[] {
  const mine = searchMessages(held, query);
  if (!server) return mine;
  // A held message is judged by what is held (an edit may have taken the words out).
  const heldIds = new Set(held.map((m) => m.id));
  return [...server.hits.filter((h) => !heldIds.has(h.id)), ...mine].sort((a, b) => a.seq - b.seq);
}

/**
 * The part of a strip it draws: people's messages of the last RAIL_DAYS days, at least the newest
 * RAIL_MIN, and at most `fit` (the newest). A long conversation drawn whole squeezes thousands of
 * points into one column, too close to tell apart or pick, so the strip covers recent work only.
 */
export function railEntries(
  entries: OutlineEntry[],
  now: number = Date.now(),
  fit: number = Number.POSITIVE_INFINITY,
): { entries: OutlineEntry[]; older: boolean } {
  const since = now - RAIL_DAYS * 86_400_000;
  let from = entries.length;
  while (from > 0 && Date.parse(entries[from - 1]!.createdAt) >= since) from--;
  from = Math.min(from, Math.max(0, entries.length - RAIL_MIN));
  from = Math.max(from, entries.length - Math.max(2, Math.floor(fit)));
  return { entries: from > 0 ? entries.slice(from) : entries, older: from > 0 };
}

/** How many points fit on a strip `height` px tall, RAIL_GAP apart. */
export function railFit(height: number): number {
  return Math.max(2, Math.floor(height / RAIL_GAP) + 1);
}

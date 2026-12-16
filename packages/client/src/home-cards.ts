import type { HomeCard, Message, Project } from "@myrel/protocol";

/**
 * What the project list says of the cards waiting across projects: whether any does, and a key that changes
 * with every card that comes or is answered, so the cards are asked for again exactly then. A project from
 * an older server (or not synced yet) names no cards; its count of waiting threads stands in.
 */
export function waitingCardsKey(projects: readonly Project[]): { waiting: boolean; key: string } {
  const parts = projects.flatMap(({ id, activity }) => {
    if (!activity) return [];
    if (!activity.cards) return activity.waiting > 0 ? [`${id}:${activity.waiting}`] : [];
    return activity.cards.length > 0 ? [`${id}:${activity.cards.map((c) => `${c.messageId}/${c.card}`).join("+")}`] : [];
  });
  return { waiting: parts.length > 0, key: parts.join(",") };
}

/**
 * The fetched cards that still wait, of the projects shown: one the project list no longer names was
 * answered since, so it leaves the list and the count before the cards are fetched again.
 */
export function cardsStillWaiting(cards: readonly HomeCard[], projects: readonly Project[]): HomeCard[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  return cards.filter((card) => {
    const project = byId.get(card.projectId);
    if (!project) return false;
    const named = project.activity?.cards;
    return !named || named.some((c) => c.messageId === card.messageId && c.card === card.card);
  });
}

/** Whether a card waits in the project chat above the messages held, so it has to be fetched to be reached. */
export function chatCardAbove(project: Project | undefined, held: readonly Pick<Message, "id">[]): boolean {
  const waiting = project?.activity?.cards?.filter((c) => c.threadId === null) ?? [];
  if (!waiting.length) return false;
  const ids = new Set<string>(held.map((m) => m.id));
  return waiting.some((c) => !ids.has(c.messageId));
}

/** The open questions of one message: answered in turn, so the home page shows them as one card. */
export type HomeCardGroup = {
  key: string;
  /** Its open questions, in the message's order. */
  cards: HomeCard[];
  /** How many questions the message asks in all; those before the first open one are answered. */
  total: number;
};

/** Cards grouped by the message that asks them, in the order of each message's first card (oldest first). */
export function homeCardGroups(cards: readonly HomeCard[]): HomeCardGroup[] {
  const groups = new Map<string, HomeCardGroup>();
  for (const card of cards) {
    const key = `${card.projectId}:${card.messageId}`;
    const group = groups.get(key);
    if (group) group.cards.push(card);
    else groups.set(key, { key, cards: [card], total: card.total ?? 1 });
  }
  for (const group of groups.values()) {
    group.cards.sort((a, b) => a.card - b.card);
    group.total = Math.max(group.total, group.cards.at(-1)!.card + 1);
  }
  return [...groups.values()];
}

/** A piece of a card's message text: prose, or a fenced code block (a command to approve, say). */
export type ContextPart = { kind: "text"; text: string } | { kind: "code"; text: string; more: boolean };

/** At most this many lines of a code block show on a home card. */
export const CONTEXT_CODE_LINES = 6;

/**
 * A card's message text for a small preview: prose without Markdown marks, code blocks kept as code
 * (cut at CONTEXT_CODE_LINES). A fence left open (the text was cut) runs to the end.
 */
export function contextParts(context: string): ContextPart[] {
  const parts: ContextPart[] = [];
  const lines = context.split("\n");
  let prose: string[] = [];
  let code: string[] | null = null;
  const flushProse = () => {
    const text = plainText(prose.join("\n"));
    if (text) parts.push({ kind: "text", text });
    prose = [];
  };
  const flushCode = () => {
    if (!code) return;
    while (code.length && !code.at(-1)!.trim()) code.pop();
    if (code.length) parts.push({ kind: "code", text: code.slice(0, CONTEXT_CODE_LINES).join("\n"), more: code.length > CONTEXT_CODE_LINES });
    code = null;
  };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (code) flushCode();
      else {
        flushProse();
        code = [];
      }
      continue;
    }
    if (code) code.push(line);
    else prose.push(line);
  }
  flushCode();
  flushProse();
  return parts;
}

/** Markdown prose as plain words on one run: links keep their text, marks and headings go. */
function plainText(markdown: string): string {
  return withoutLinks(markdown)
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Markdown links as their text and images dropped: `[text](url)` → `text`, `![alt](url)` → nothing.
 * A scan, not a regular expression, so text with many unclosed `[` or `](` stays fast.
 */
function withoutLinks(markdown: string): string {
  let out = "";
  let at = 0;
  while (at < markdown.length) {
    const open = markdown.indexOf("[", at);
    if (open < 0) break;
    const close = markdown.indexOf("]", open + 1);
    if (close < 0) break;
    const inner = markdown.lastIndexOf("[", close);
    if (inner !== open) {
      // `[a [b](c)`: only the innermost `[` before the `]` can start the link.
      out += markdown.slice(at, inner);
      at = inner;
      continue;
    }
    const end = markdown[close + 1] === "(" ? markdown.indexOf(")", close + 2) : -1;
    if (end < 0) {
      if (markdown[close + 1] === "(") break;
      out += markdown.slice(at, close + 1);
      at = close + 1;
      continue;
    }
    out += markdown.slice(at, open);
    // An image drops whole; its `!` is the last character written.
    if (markdown[open - 1] === "!") out = out.slice(0, -1);
    else out += markdown.slice(open + 1, close);
    at = end + 1;
  }
  return out + markdown.slice(at);
}

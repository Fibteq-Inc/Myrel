import type { HomeCard } from "@myrel/protocol";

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
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

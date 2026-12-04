import { parseConnectorSuggestion } from "./connector-suggestion";
import { type DecisionAnswer, openCards } from "./decision";

/**
 * The messages of a conversation with a card still waiting for people, oldest first: an open
 * decision card (an agent's question, a permission, a repository to connect…) or a connector card
 * nobody connected or dismissed yet (a sign-in again among them). Clients point at them, since the
 * agent often carries on and its later messages push the card out of view.
 *
 * `answers` is decisionState's for the same messages.
 */
export function waitingMessages(
  messages: readonly { id: string; authorKind: string; threadId?: string | null; body: string }[],
  answers: ReadonlyMap<string, readonly (DecisionAnswer | undefined)[]>,
): string[] {
  const open = new Set(openCards(answers).map((c) => c.messageId));
  return messages
    .filter((m) => open.has(m.id) || (m.authorKind === "agent" && !!m.threadId && parseConnectorSuggestion(m.body)?.state === "open"))
    .map((m) => m.id);
}

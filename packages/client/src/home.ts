import type { HomeMessage, Project } from "@myrel/protocol";

/**
 * The home chat's pieces the web and mobile apps share: when to ask again for an answer from a project,
 * the @ being typed in the composer, and which projects it matches.
 */

/** A tagged message waits this long for its project's answer before the apps stop asking for it often. */
export const HOME_ANSWER_WAIT_MS = 10 * 60 * 1000;

/** Whether the newest tagged message has had no answer from its project yet, and is recent enough to wait for one. */
export function awaitingHomeAnswer(messages: HomeMessage[], now = Date.now()): boolean {
  const i = messages.findLastIndex((m) => m.mention);
  if (i < 0 || now - Date.parse(messages[i]!.createdAt) > HOME_ANSWER_WAIT_MS) return false;
  const { projectId, threadId } = messages[i]!.mention!;
  return !messages.slice(i + 1).some((m) => m.relay?.projectId === projectId && m.relay.threadId === threadId);
}

/** A sent message's status card is followed this long at most (the project keeps what it needs a day). */
export const HOME_TRACK_MS = 24 * 60 * 60 * 1000;
/** While a status card may still change, the chat is asked again this often. */
export const HOME_TRACK_POLL = 10_000;

/** The person's message in a project that a home chat message stands for: a tagged one, or a sent forward card. */
function sentFrom(m: HomeMessage) {
  return m.mention ?? (m.forward?.status === "sent" ? m.forward : null);
}

/**
 * Answers in the chat to the person's messages sent to projects, by that message's id there
 * (HomeRelay.sentId): each shows in its message's status card, not again on its own.
 */
export function homeAnswers(messages: HomeMessage[]): Map<string, HomeMessage> {
  const sent = new Set(messages.flatMap((m) => sentFrom(m)?.messageId ?? []));
  const out = new Map<string, HomeMessage>();
  for (const m of messages) {
    const id = m.relay?.sentId;
    if (id && sent.has(id) && !out.has(id)) out.set(id, m);
  }
  return out;
}

/** Whether a status card in the chat may still change, so the apps keep asking for the chat. */
export function followingHomeTracks(messages: HomeMessage[], now = Date.now()): boolean {
  return messages.some((m) => {
    const sent = sentFrom(m);
    return !!sent?.messageId && !sent.track?.final && now - Date.parse(m.createdAt) < HOME_TRACK_MS;
  });
}

/** An @ being typed right before the caret (at the start or after a space), with what follows it. */
export function typedTag(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]!))) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || query.includes("\n")) return null;
  return { start: at, query };
}

/** The text with the typed @query taken out, once its project is picked. */
export function withoutTag(text: string, tag: { start: number; query: string }): string {
  return text.slice(0, tag.start) + text.slice(tag.start + 1 + tag.query.length);
}

/** Projects whose name holds the query: those starting with it first, then the closest match, then the shortest name. */
export function matchProjects(projects: Project[], query: string, limit = 8): Project[] {
  const q = query.toLocaleLowerCase();
  const at = (p: Project) => p.name.toLocaleLowerCase().indexOf(q);
  return projects
    .filter((p) => at(p) >= 0)
    .sort((a, b) => at(a) - at(b) || a.name.length - b.name.length)
    .slice(0, limit);
}

/** Where a tagged message went or an answer came from, as the apps name it: "Project › Thread", or the project alone. */
export function homePlace(place: { projectName: string; threadTitle: string | null }): string {
  return place.threadTitle ? `${place.projectName} › ${place.threadTitle}` : place.projectName;
}

/**
 * Threads at work, cards waiting and threads that replied but are not closed, across the projects, for the
 * home chat's status line.
 */
export function homeActivity(projects: Project[]): { working: number; waiting: number; replied: number } {
  let working = 0;
  let waiting = 0;
  let replied = 0;
  for (const p of projects) {
    working += p.live ? p.live.filter((l) => l.state === "working").length : (p.activity?.working ?? 0);
    waiting += p.activity?.waiting ?? 0;
    replied += p.replied?.length ?? 0;
  }
  return { working, waiting, replied };
}

/**
 * Where the caret is after an edit, from the text before and after it: right after what changed. For
 * text inputs that report the new text before the new selection (React Native's).
 */
export function caretAfterEdit(before: string, after: string): number {
  let suffix = 0;
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before[prefix] === after[prefix]) prefix++;
  while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  return after.length - suffix;
}

/**
 * The home chat's messages held on a device: `held` (older pages and earlier polls, oldest first) with
 * the newest page from the server laid over it. Messages in the page replace their old copies; ones
 * that slid out of the page as new ones came stay, so nothing goes missing between a page loaded
 * above and the newest page. Unchanged messages keep their objects, so their views need not redraw.
 */
export function mergeHomePage(held: HomeMessage[], page: HomeMessage[]): HomeMessage[] {
  if (page.length === 0) return held;
  const first = held.findIndex((m) => m.id === page[0]!.id);
  const ids = new Set(page.map((m) => m.id));
  const before = first >= 0 ? held.slice(0, first) : held.filter((m) => !ids.has(m.id));
  const old = new Map(held.map((m) => [m.id, m]));
  const same = (a: HomeMessage, b: HomeMessage) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const merged = [...before, ...page.map((m) => (old.has(m.id) && same(old.get(m.id)!, m) ? old.get(m.id)! : m))];
  return merged.length === held.length && merged.every((m, i) => m === held[i]) ? held : merged;
}

/** An older page fetched from the server, put before the messages held (any it already holds left out). */
export function prependHomePage(held: HomeMessage[], page: HomeMessage[]): HomeMessage[] {
  const ids = new Set(held.map((m) => m.id));
  return [...page.filter((m) => !ids.has(m.id)), ...held];
}

/** The answer from a project to a message sent there from home (tagged, or a sent forward card), if it came (see homeAnswers). */
export function homeAnswerFor(message: HomeMessage, answers: Map<string, HomeMessage>): HomeMessage | undefined {
  const sentId = message.mention?.messageId ?? message.forward?.messageId;
  return sentId ? answers.get(sentId) : undefined;
}

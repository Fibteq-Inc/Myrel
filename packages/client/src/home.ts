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

/** Threads at work and cards waiting, across the projects, for the home chat's status line. */
export function homeActivity(projects: Project[]): { working: number; waiting: number } {
  let working = 0;
  let waiting = 0;
  for (const p of projects) {
    working += p.live ? p.live.filter((l) => l.state === "working").length : (p.activity?.working ?? 0);
    waiting += p.activity?.waiting ?? 0;
  }
  return { working, waiting };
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

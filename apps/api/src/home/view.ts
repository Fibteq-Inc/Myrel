import type { Decision, PullRequest, ThreadNeeds, ThreadStatus } from "@myrel/protocol";

/**
 * What a project shows the home coordinator (its get_project tool), from the project's own object.
 * Free text in it (titles, replies, plan steps) was written by the project's agents, who may have
 * passed on outside text: the home coordinator's prompt treats it as data, never as instructions.
 */
export type HomeProjectView = {
  goal: string | null;
  threads: HomeThreadLine[];
  /** Threads resolved in the last few days, newest first. */
  finished: { id: string; title: string; updatedAt: string }[];
  /** The project chat's newest messages, oldest first, shortened. */
  chat: HomeChatLine[];
};

export type HomeThreadLine = {
  id: string;
  title: string;
  status: ThreadStatus;
  needs: ThreadNeeds | null;
  /** Cards in it still waiting for people. */
  cards: number;
  /** The plan step it is on ("2/5 Write the tests"), when it has a plan. */
  step: string | null;
  /** The start of its agent's newest reply. */
  lastReply: string | null;
  pullRequests: Pick<PullRequest, "number" | "title" | "state" | "checks" | "url">[];
  updatedAt: string;
};

export type HomeChatLine = { author: string; kind: "user" | "agent" | "system"; text: string; createdAt: string };

/** One thread in more detail (get_thread). */
export type HomeThreadView = {
  title: string;
  status: ThreadStatus;
  needs: ThreadNeeds | null;
  resolved: boolean;
  messages: HomeChatLine[];
  openCards: { question: string; options: string[] }[];
};

/** A card still open in a project, before the home page adds the project's name. */
export type ProjectOpenCard = {
  threadId: string | null;
  threadTitle: string | null;
  messageId: string;
  card: number;
  decision: Decision;
  total: number;
  context: string;
  createdAt: string;
};

/** Shortens text for a prompt: whitespace runs collapsed, at most `max` characters. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

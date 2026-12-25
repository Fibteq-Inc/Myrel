import { z } from "zod";
import { type CliSession, RunnerId } from "./runner";

/**
 * Continuing one of a person's own Claude Code sessions, started in a terminal on their computer, as a
 * thread of the project. The list goes only to the computer's owner and is not stored; the thread works
 * from a copy, and members see a summary its agent writes, never the old conversation.
 */

/** The sessions in the project's folder on one of the caller's computers, newest first. */
export type CliSessionList = { sessions: CliSession[] };

export const ImportSessionInput = z.object({
  runnerId: RunnerId,
  sessionId: z.string().uuid(),
  /** The thread's name, which every member sees; a plain one when left out. */
  title: z.string().trim().max(120).optional(),
  /** What to do next, in the person's words. */
  note: z.string().trim().max(4000).optional(),
  /** The language the ask is written in, which the thread then answers in. */
  language: z.enum(["en", "tr"]).catch("en"),
});
export type ImportSessionInput = z.input<typeof ImportSessionInput>;
export type ImportSessionResult = { threadId: string };

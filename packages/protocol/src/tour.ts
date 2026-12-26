import { z } from "zod";

/**
 * Getting to know a project: once a repository or the person's own folder is connected to a project
 * with no instructions and no memory yet, its chat offers a thread that reads it and proposes both,
 * with a few routines. Offered once per project; it never starts by itself and saves nothing on its own.
 */

/** Whether the project chat shows the offer to the person asking. */
export type ProjectTour = { due: boolean };

/** The language the person's own ask is written in, which the thread then answers in. */
export const StartTourInput = z.object({ language: z.enum(["en", "tr"]).catch("en") });
export type StartTourInput = z.infer<typeof StartTourInput>;

/** The thread that reads the project: the one already started when someone else was first. */
export type StartTourResult = { threadId: string };

/** What the thread proposes at most, each on a card of its own: the instructions, notes and routines. */
export const TOUR_LIMITS = { notes: 5, routines: 3 } as const;

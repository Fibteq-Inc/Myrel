import { MAX_SUGGESTED_THREADS, SuggestedThread } from "@myrel/protocol";
import { z } from "zod";
import { type Tool, tool } from "../llm";

/** Posts the card (see thread-suggestions.ts in protocol); returns its message's id. */
export type SuggestThreadsHost = (intro: string, threads: { title: string; brief: string }[]) => string | Promise<string>;

/** suggest_threads, for the coordinator (in the project chat) and for thread agents (in their thread). */
export function suggestThreadsTool(post: SuggestThreadsHost): Tool {
  return tool({
    name: "suggest_threads",
    description:
      "Offer work nobody asked for yet as a card of suggested threads: people start each with a tap, or all at once, and nothing runs until they do. For separate pieces of work that would each be their own thread, such as the open items of a report or an answer to \"what could we do next?\". Not for work a person already asked for, for steps of the work at hand, or for a choice between options.",
    input: z.object({
      intro: z.string().trim().min(1).max(400).describe("One line over the list, in the person's language."),
      threads: z
        .array(
          z.object({
            title: SuggestedThread.shape.title.describe("A few words naming the thread."),
            brief: SuggestedThread.shape.brief.describe(
              "The whole brief its agent gets, in the person's language: what to do, where, and what the result is. That agent sees nothing of this conversation, and people read this on the card, so write full sentences.",
            ),
          }),
        )
        .min(1)
        .max(MAX_SUGGESTED_THREADS)
        .describe("Most useful first."),
    }),
    run: async ({ intro, threads }) =>
      `The card is posted (message ${await post(intro, threads)}). People start the threads from it; do not list them again in words.`,
  });
}

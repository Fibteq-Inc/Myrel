import { z } from "zod";
import { UsageBudget } from "./budget";

/**
 * A standing goal: a person told the coordinator to keep going ("work through the night", "keep at
 * it until it is done"). While one is open, the coordinator wakes by itself when the last open
 * thread finishes, so the work goes on without anyone writing. At most one per project.
 */
/**
 * A check command is one line of plain text: no line break, no backtick and no control character, so
 * the card that asks for it shows all of it and nothing can hide in the rest of a line.
 */
export const GOAL_COMMAND_PATTERN = /^[^`\n\r\u0000-\u001f\u007f]+$/;

/**
 * What "done" means for a goal: the person's words, and the command that proves it. The command runs
 * on the computer of the person who set the goal, so it does so only once they approved it (approved).
 */
export const GoalCriterion = z.object({
  text: z.string(),
  /** The command that proves the goal is done; null: words only, the coordinator judges. */
  command: z.string().nullable().default(null),
  /** The person approved the command: only then does Myrel run it. */
  approved: z.boolean().default(false),
});
export type GoalCriterion = z.infer<typeof GoalCriterion>;

/** What a person sends to change a goal's criterion; whether the command is approved is the server's. */
export const GoalCriterionInput = z.object({
  text: z.string().trim().min(1).max(2000),
  command: z.string().trim().max(500).regex(GOAL_COMMAND_PATTERN, "A check command is one line without backticks.").nullable().default(null),
});
export type GoalCriterionInput = z.infer<typeof GoalCriterionInput>;

/**
 * Why a check could not run, when Myrel knows: people read it in their own language. Anything else
 * (null) is explained by the computer's own words in `output`.
 */
export const GoalCheckReason = z.enum(["no-computer", "offline", "outdated", "read-only", "no-answer"]);
export type GoalCheckReason = z.infer<typeof GoalCheckReason>;

/** The last run of a goal's check command. */
export const GoalCheck = z.object({
  at: z.string(),
  /** The command ran; false when it could not (no computer, a runner too old, a branch that would not merge). */
  ran: z.boolean(),
  /** It exited 0, with every branch merged. */
  passed: z.boolean(),
  /** Its exit code; null when it did not run or was stopped at its time limit. */
  code: z.number().int().nullable(),
  /** The end of its output, or why it could not run. */
  output: z.string(),
  /** The default branch it started from, e.g. "main@1a2b3c4"; "" when unknown. */
  base: z.string().default(""),
  /** How many of the goal's branches were merged onto it. */
  branches: z.number().int().nonnegative().default(0),
  /** How many of the goal's pull requests were left out because their branch is in a fork; absent in older results. */
  forks: z.number().int().nonnegative().optional(),
  /** Why it could not run, when Myrel knows; null otherwise. */
  reason: GoalCheckReason.nullable().default(null),
});
export type GoalCheck = z.infer<typeof GoalCheck>;

export const Goal = z.object({
  text: z.string(),
  /** When it ends on its own, whatever is left. */
  until: z.string(),
  /** The person who asked for it; threads the coordinator opens for it work for them. */
  createdBy: z.string(),
  createdAt: z.string(),
  /** Turns the coordinator was woken for it without anyone writing. */
  wakes: z.number().int().nonnegative(),
  /** Threads opened while it was open. */
  threads: z.number().int().nonnegative(),
  /** Wakes in a row that started no work. */
  idle: z.number().int().nonnegative(),
  /** What it may use in all, the coordinator's turns and its threads' together; null: no limit. Older servers never send it. */
  budget: UsageBudget.nullable().default(null),
  /** What it used so far, counted the same way (cost: priced turns only). */
  spent: z.object({ tokens: z.number().int().nonnegative(), costMicros: z.number().int().nonnegative() }).default({ tokens: 0, costMicros: 0 }),
  /** What "done" means, when the person said so; null: the coordinator's own judgement. Older servers never send it. */
  criterion: GoalCriterion.nullable().default(null),
  /** The last run of the criterion's command; null: never run. Older servers never send it. */
  check: GoalCheck.nullable().default(null),
  /** Checks in a row that ran and failed. Older servers never send it. */
  fails: z.number().int().nonnegative().default(0),
  /** Automatic wakes the person allowed beyond GOAL_MAX_WAKES. Older servers never send it. */
  extraWakes: z.number().int().nonnegative().default(0),
  /** Its check command is running on the computer right now. Older servers never send it. */
  checking: z.boolean().default(false),
});
export type Goal = z.infer<typeof Goal>;

/** A goal ends after this many automatic wakes, so it cannot run up turns all night. */
export const GOAL_MAX_WAKES = 20;
/** Threads opened while a goal is open, beyond which the coordinator starts no more for it. */
export const GOAL_MAX_THREADS = 15;
/** How many automatic wakes a goal may have in all: its own, plus what a person allowed. */
export const goalMaxWakes = (goal: Pick<Goal, "extraWakes">): number => GOAL_MAX_WAKES + (goal.extraWakes ?? 0);

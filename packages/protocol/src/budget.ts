import { z } from "zod";

/**
 * How much a thread (or a standing goal) may use before it stops and asks. tokens: every turn's input
 * and output tokens, on a person's computer too. costMicros: millionths of a US dollar, which only turns
 * Myrel puts a price on count toward (cloud turns and the coordinator on the server's model; a person's
 * own CLI is never priced). A null part sets no limit on that measure.
 */
export const UsageBudget = z.object({
  tokens: z.number().int().positive().max(1e12).nullable(),
  costMicros: z.number().int().positive().max(1e12).nullable(),
});
export type UsageBudget = z.infer<typeof UsageBudget>;

/** What counts toward a budget so far. */
export type BudgetSpend = { tokens: number; costMicros: number };

/** Past this share of its budget, a thread says so. */
export const BUDGET_WARN = 0.8;

/** What the card at a full budget offers: raising it by half, or doubling it. */
export const BUDGET_RAISES = [0.5, 1] as const;
export type BudgetRaise = (typeof BUDGET_RAISES)[number];

/** Figures to start from when someone turns budgets on. */
export const DEFAULT_THREAD_BUDGET: UsageBudget = { tokens: 20_000_000, costMicros: 10_000_000 };
export const DEFAULT_GOAL_BUDGET: UsageBudget = { tokens: 100_000_000, costMicros: 50_000_000 };

/** A budget with neither part set limits nothing: read as no budget. */
export function budgetOrNull(budget: UsageBudget | null | undefined): UsageBudget | null {
  return budget && (budget.tokens !== null || budget.costMicros !== null) ? budget : null;
}

/**
 * The budget a thread works within: its own when it has one, else the project's. The project's switch
 * decides: with the project's budget off, no thread has one.
 */
export function threadBudget(project: UsageBudget | null | undefined, own: UsageBudget | null | undefined): UsageBudget | null {
  const base = budgetOrNull(project);
  return base && (budgetOrNull(own) ?? base);
}

/** The largest share of a limit used so far (1 = full), over the parts that are set; null without any. */
export function budgetShare(budget: UsageBudget | null, spend: BudgetSpend): number | null {
  if (!budget) return null;
  const shares = [
    budget.tokens !== null ? spend.tokens / budget.tokens : null,
    budget.costMicros !== null ? spend.costMicros / budget.costMicros : null,
  ].filter((s): s is number => s !== null);
  return shares.length ? Math.max(...shares) : null;
}

/** The budget after raising each of its parts by `by` (0.5: half again). */
export function raiseBudget(budget: UsageBudget, by: number): UsageBudget {
  const up = (v: number | null) => (v === null ? null : Math.min(1e12, Math.round(v * (1 + by))));
  return { tokens: up(budget.tokens), costMicros: up(budget.costMicros) };
}

/** Same limits. */
export function sameBudget(a: UsageBudget | null | undefined, b: UsageBudget | null | undefined): boolean {
  return (a?.tokens ?? null) === (b?.tokens ?? null) && (a?.costMicros ?? null) === (b?.costMicros ?? null);
}

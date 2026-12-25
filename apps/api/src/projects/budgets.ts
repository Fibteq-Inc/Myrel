import { createDb, schema } from "@myrel/db";
import { budgetOrNull, UsageBudget } from "@myrel/protocol";
import { eq } from "drizzle-orm";

const { projects } = schema;

/** A stored budget column (JSON UsageBudget); null when it is off or cannot be read. */
export function parseBudget(raw: string | null | undefined): UsageBudget | null {
  if (!raw) return null;
  try {
    return budgetOrNull(UsageBudget.parse(JSON.parse(raw)));
  } catch {
    return null;
  }
}

/** A budget as its column stores it: null when it limits nothing. */
export function storeBudget(budget: UsageBudget | null): string | null {
  const set = budgetOrNull(budget);
  return set ? JSON.stringify(set) : null;
}

/** The project's budgets for its threads and for a standing goal (ProjectSettings.threadBudget / goalBudget); null parts are off. */
export async function projectBudgets(env: Env, projectId: string): Promise<{ thread: UsageBudget | null; goal: UsageBudget | null }> {
  const [row] = await createDb(env.DB)
    .select({ thread: projects.threadBudget, goal: projects.goalBudget })
    .from(projects)
    .where(eq(projects.id, projectId));
  return { thread: parseBudget(row?.thread), goal: parseBudget(row?.goal) };
}

/** Whether the project's threads continue on their own once a CLI's usage limit resets (ProjectSettings.resumeAfterLimit). */
export async function resumesAfterLimit(env: Env, projectId: string): Promise<boolean> {
  const [row] = await createDb(env.DB).select({ on: projects.resumeAfterLimit }).from(projects).where(eq(projects.id, projectId));
  return row?.on ?? false;
}

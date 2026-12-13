import { createDb, schema } from "@myrel/db";
import { PermissionRule } from "@myrel/protocol";
import { eq } from "drizzle-orm";

/**
 * The project's permission rules (ProjectSettings.permissionRules): one ordered list the runner on a
 * member's computer compiles into the CLI's own permission settings (task.start's `rules`).
 */

/** The project column's value: null for none. */
export function storePermissionRules(rules: PermissionRule[]): string | null {
  return rules.length ? JSON.stringify(rules) : null;
}

export function parsePermissionRules(stored: string | null): PermissionRule[] {
  if (!stored) return [];
  try {
    const all = JSON.parse(stored) as unknown;
    if (!Array.isArray(all)) return [];
    return all.flatMap((r) => {
      const rule = PermissionRule.safeParse(r);
      return rule.success ? [rule.data] : [];
    });
  } catch {
    return [];
  }
}

export async function projectPermissionRules(env: Env, projectId: string): Promise<PermissionRule[]> {
  const [row] = await createDb(env.DB).select({ rules: schema.projects.permissionRules }).from(schema.projects).where(eq(schema.projects.id, projectId));
  return parsePermissionRules(row?.rules ?? null);
}

/** What a turn's log says when the computer's runner cannot apply the project's rules. */
export const RULES_OUTDATED =
  "This project has permission rules, but myrel-runner on this computer is too old to apply them, so this turn runs with the computer's access level only. Update it with `npx myrel-runner@latest update`.";

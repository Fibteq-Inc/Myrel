import type { ProjectCategory } from "@myrel/protocol";

/**
 * A person's categories in their order, those for their own projects first, then each organization's.
 * Without those of an organization they have left; they come back with the membership.
 */
export async function listCategories(env: Env, userId: string): Promise<ProjectCategory[]> {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.name, c.organization_id AS organizationId FROM project_categories c
     WHERE c.user_id = ?1
       AND (c.organization_id IS NULL
         OR EXISTS (SELECT 1 FROM member m WHERE m.organization_id = c.organization_id AND m.user_id = ?1))
     ORDER BY c.organization_id, c.position, c.created_at, c.id`,
  )
    .bind(userId)
    .all<ProjectCategory>();
  return results;
}

/** Whether the category is this person's own and for this scope: an organization's id, or null for their own projects. */
export async function ownsCategory(env: Env, id: string, userId: string, organizationId: string | null): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 FROM project_categories WHERE id = ?1 AND user_id = ?2 AND organization_id IS ?3")
    .bind(id, userId, organizationId)
    .first();
  return row !== null;
}

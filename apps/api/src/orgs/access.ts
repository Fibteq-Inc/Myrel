import { createDb, schema } from "@myrel/db";
import type { ProjectRole } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { and, eq, sql } from "drizzle-orm";

const { projectMembers, projects, projectWorkspaces } = schema;

/**
 * The project role an organization role gives. Better Auth may store several roles comma separated;
 * the highest counts.
 */
export function projectRoleOf(orgRole: string): ProjectRole {
  const roles = orgRole.split(",").map((r) => r.trim());
  if (roles.includes("owner")) return "owner";
  if (roles.includes("admin")) return "admin";
  return "member";
}

/** The same rule in SQL, on a member row aliased as `m`. */
const PROJECT_ROLE_SQL = `CASE
  WHEN ',' || REPLACE(m.role, ' ', '') || ',' LIKE '%,owner,%' THEN 'owner'
  WHEN ',' || REPLACE(m.role, ' ', '') || ',' LIKE '%,admin,%' THEN 'admin'
  ELSE 'member' END`;

/**
 * Brings an organization's projects' members in line with the organization's members. Everyone in
 * the organization is a member of each of its projects, with the role their organization role gives
 * (İsmail, 2026-12-13: members see all of the organization's projects), and nobody else is: an
 * organization's project has no outside members. The rows are kept in project_members (marked
 * via_org) so every check that asks "is this person in the project" keeps working as it is, and a
 * person's pin stays on their row.
 *
 * Someone who is no longer in the organization leaves its projects the way a removed project member
 * does (detachMember). Safe to run any number of times.
 */
export async function syncOrgAccess(env: Env, organizationId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO project_members (project_id, user_id, role, via_org, created_at)
     SELECT p.id, m.user_id, ${PROJECT_ROLE_SQL}, 1, ?2
     FROM projects p JOIN member m ON m.organization_id = p.organization_id
     WHERE p.organization_id = ?1
     ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role, via_org = 1`,
  )
    .bind(organizationId, Date.now())
    .run();
  const { results: gone } = await env.DB.prepare(
    `SELECT pm.project_id AS projectId, pm.user_id AS userId
     FROM project_members pm JOIN projects p ON p.id = pm.project_id
     WHERE p.organization_id = ?1
       AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organization_id = ?1 AND m.user_id = pm.user_id)`,
  )
    .bind(organizationId)
    .all<{ projectId: string; userId: string }>();
  for (const { projectId, userId } of gone) await detachMember(env, projectId, userId);
}

/**
 * Takes a person out of a project. What they brought ends with them: the project no longer works on
 * their computer or spends their model key, and a connection they still have open is closed.
 */
export async function detachMember(env: Env, projectId: string, userId: string): Promise<void> {
  const db = createDb(env.DB);
  await db.batch([
    db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId))),
    db
      .delete(projectWorkspaces)
      .where(
        and(eq(projectWorkspaces.projectId, projectId), sql`${projectWorkspaces.runnerId} IN (SELECT id FROM runners WHERE user_id = ${userId})`),
      ),
    db
      .update(projects)
      .set({ llmKeyId: null })
      .where(and(eq(projects.id, projectId), sql`${projects.llmKeyId} IN (SELECT id FROM api_keys WHERE owner_id = ${userId})`)),
  ]);
  // An open connection was let in as a member: it ends with the membership.
  await (await getAgentByName(env.PROJECT_AGENT, projectId)).disconnectUser(userId);
}

/** The organization a project belongs to, or null for a person's own project (or no such project). */
export async function projectOrganization(env: Env, projectId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT organization_id AS org FROM projects WHERE id = ?").bind(projectId).first<{ org: string | null }>();
  return row?.org ?? null;
}

/** The person's role in an organization, or null when they are not in it. */
export async function orgRole(env: Env, organizationId: string, userId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT role FROM member WHERE organization_id = ? AND user_id = ?")
    .bind(organizationId, userId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

/** What a member route answers when it is asked to change who is in an organization's project. */
export const MANAGED_BY_ORG = {
  error: "managed_by_org",
  message: "People reach this project through its organization: add, remove or change them in the organization's members.",
} as const;

/**
 * A person's organizations before their account goes: one they alone own passes to its oldest admin,
 * else its oldest member; one with nobody else in it is deleted with its projects. Then they leave
 * each, which takes them out of its projects (syncOrgAccess).
 */
export async function leaveOrganizationsForGood(
  env: Env,
  userId: string,
  deleteProject: (env: Env, projectId: string) => Promise<void>,
): Promise<void> {
  const { results: mine } = await env.DB.prepare("SELECT organization_id AS org, role FROM member WHERE user_id = ?")
    .bind(userId)
    .all<{ org: string; role: string }>();
  for (const { org, role } of mine) {
    if (projectRoleOf(role) === "owner") {
      const { results: others } = await env.DB.prepare(
        "SELECT user_id AS userId, role FROM member WHERE organization_id = ? AND user_id != ? ORDER BY created_at",
      )
        .bind(org, userId)
        .all<{ userId: string; role: string }>();
      if (others.length === 0) {
        const { results: owned } = await env.DB.prepare("SELECT id FROM projects WHERE organization_id = ?").bind(org).all<{ id: string }>();
        for (const { id } of owned) await deleteProject(env, id);
        await env.DB.prepare("DELETE FROM organization WHERE id = ?").bind(org).run();
        continue;
      }
      if (!others.some((m) => projectRoleOf(m.role) === "owner")) {
        const heir = others.find((m) => projectRoleOf(m.role) === "admin") ?? others[0]!;
        await env.DB.prepare("UPDATE member SET role = 'owner' WHERE organization_id = ? AND user_id = ?").bind(org, heir.userId).run();
      }
    }
    await env.DB.prepare("DELETE FROM member WHERE organization_id = ? AND user_id = ?").bind(org, userId).run();
    await syncOrgAccess(env, org);
  }
}

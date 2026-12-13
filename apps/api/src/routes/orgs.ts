import type { MyOrgInvitation, Organization, OrganizationDetail, OrgInvitation, OrgMember } from "@myrel/protocol";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { projectRoleOf } from "../orgs/access";

type OrgRow = { id: string; name: string; slug: string; logo: string | null; role: string; memberCount: number; projectCount: number; createdAt: number };

const ORG_SELECT = `SELECT o.id, o.name, o.slug, o.logo, me.role, o.created_at AS createdAt,
    (SELECT COUNT(*) FROM member x WHERE x.organization_id = o.id) AS memberCount,
    (SELECT COUNT(*) FROM projects p WHERE p.organization_id = o.id) AS projectCount
  FROM organization o JOIN member me ON me.organization_id = o.id AND me.user_id = ?1`;

const iso = (ms: number) => new Date(ms).toISOString();

function toOrganization(r: OrgRow): Organization {
  return { id: r.id, name: r.name, slug: r.slug, logo: r.logo, role: projectRoleOf(r.role), memberCount: r.memberCount, projectCount: r.projectCount, createdAt: iso(r.createdAt) };
}

/**
 * What the apps read about organizations (mounted at /api/orgs). Creating one, inviting, changing
 * roles, removing, leaving and accepting go through Better Auth's endpoints under
 * /api/auth/organization, whose hooks keep the projects in line (orgs/plugin.ts).
 */
export const orgRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const { results } = await c.env.DB.prepare(`${ORG_SELECT} ORDER BY o.name COLLATE NOCASE`).bind(c.get("user").id).all<OrgRow>();
    return c.json({ organizations: results.map(toOrganization) });
  })
  // Invitations addressed to me; listed before /:id so the word is not taken for an id.
  .get("/invitations", async (c) => {
    const me = c.get("user");
    // An invitation is for whoever owns the address, which an unverified account has not shown.
    if (!me.verified) return c.json({ invitations: [] });
    const { results } = await c.env.DB.prepare(
      `SELECT i.id, i.organization_id AS organizationId, o.name AS organizationName, i.role, u.name AS invitedBy,
              i.expires_at AS expiresAt, i.created_at AS createdAt
       FROM invitation i JOIN organization o ON o.id = i.organization_id JOIN user u ON u.id = i.inviter_id
       WHERE i.email = ?1 AND i.status = 'pending' AND i.expires_at > ?2
         AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organization_id = i.organization_id AND m.user_id = ?3)
       ORDER BY i.created_at DESC`,
    )
      .bind(me.email.toLowerCase(), Date.now(), me.id)
      .all<{ id: string; organizationId: string; organizationName: string; role: string | null; invitedBy: string; expiresAt: number; createdAt: number }>();
    const invitations: MyOrgInvitation[] = results.map((r) => ({
      ...r,
      role: projectRoleOf(r.role ?? "member"),
      expiresAt: iso(r.expiresAt),
      createdAt: iso(r.createdAt),
    }));
    return c.json({ invitations });
  })
  .get("/:id", async (c) => {
    const me = c.get("user");
    const org = await c.env.DB.prepare(`${ORG_SELECT} WHERE o.id = ?2`).bind(me.id, c.req.param("id")).first<OrgRow>();
    if (!org) return c.json({ error: "not_found" }, 404);
    const { results: memberRows } = await c.env.DB.prepare(
      `SELECT m.id, m.user_id AS userId, u.name, u.email, u.image, m.role, m.created_at AS createdAt
       FROM member m JOIN user u ON u.id = m.user_id WHERE m.organization_id = ? ORDER BY m.created_at`,
    )
      .bind(org.id)
      .all<{ id: string; userId: string; name: string; email: string; image: string | null; role: string; createdAt: number }>();
    const members: OrgMember[] = memberRows.map((r) => ({ ...r, role: projectRoleOf(r.role), createdAt: iso(r.createdAt) }));
    const detail = toOrganization(org);
    let invitations: OrgInvitation[] = [];
    // Who was invited, and by whom, is for the people who can invite.
    if (detail.role !== "member") {
      const { results } = await c.env.DB.prepare(
        `SELECT i.id, i.email, i.role, u.name AS invitedBy, i.expires_at AS expiresAt, i.created_at AS createdAt
         FROM invitation i JOIN user u ON u.id = i.inviter_id
         WHERE i.organization_id = ?1 AND i.status = 'pending' AND i.expires_at > ?2 ORDER BY i.created_at DESC`,
      )
        .bind(org.id, Date.now())
        .all<{ id: string; email: string; role: string | null; invitedBy: string; expiresAt: number; createdAt: number }>();
      invitations = results.map((r) => ({ ...r, role: projectRoleOf(r.role ?? "member"), expiresAt: iso(r.expiresAt), createdAt: iso(r.createdAt) }));
    }
    return c.json({ ...detail, members, invitations } satisfies OrganizationDetail);
  });

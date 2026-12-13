import { z } from "zod";

/** A person's role in an organization: it is also their role in each of the organization's projects. */
export const OrgRole = z.enum(["owner", "admin", "member"]);
export type OrgRole = z.infer<typeof OrgRole>;

/** An organization the signed-in person is in (GET /api/orgs). */
export const Organization = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  logo: z.string().nullable(),
  /** The signed-in person's role in it. */
  role: OrgRole,
  memberCount: z.number(),
  projectCount: z.number(),
  createdAt: z.iso.datetime(),
});
export type Organization = z.infer<typeof Organization>;

export const OrgMember = z.object({
  /** The membership's id, which Better Auth's member endpoints take. */
  id: z.string(),
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  role: OrgRole,
  createdAt: z.iso.datetime(),
});
export type OrgMember = z.infer<typeof OrgMember>;

/** A pending invitation, as the organization's owners and admins see it. */
export const OrgInvitation = z.object({
  id: z.string(),
  email: z.string(),
  role: OrgRole,
  invitedBy: z.string(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type OrgInvitation = z.infer<typeof OrgInvitation>;

/** One organization with its people (GET /api/orgs/:id). Invitations are listed to owners and admins only. */
export const OrganizationDetail = Organization.extend({
  members: z.array(OrgMember),
  invitations: z.array(OrgInvitation),
});
export type OrganizationDetail = z.infer<typeof OrganizationDetail>;

/** An invitation to an organization addressed to the signed-in person (GET /api/orgs/invitations). */
export const MyOrgInvitation = z.object({
  id: z.string(),
  organizationId: z.string(),
  organizationName: z.string(),
  role: OrgRole,
  invitedBy: z.string(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type MyOrgInvitation = z.infer<typeof MyOrgInvitation>;

/** Moves a person's own project into one of their organizations (POST /api/projects/:id/organization). */
export const MoveProjectInput = z.object({ organizationId: z.string().min(1) });
export type MoveProjectInput = z.infer<typeof MoveProjectInput>;

/**
 * Why a project cannot move into an organization yet: an organization's project has no outside
 * members, so these people must join the organization or leave the project first (409 outside_org).
 */
export const OutsideOrg = z.object({
  error: z.literal("outside_org"),
  message: z.string(),
  people: z.array(z.object({ userId: z.string(), name: z.string(), email: z.string() })),
  invites: z.array(z.object({ id: z.string(), email: z.string() })),
});
export type OutsideOrg = z.infer<typeof OutsideOrg>;

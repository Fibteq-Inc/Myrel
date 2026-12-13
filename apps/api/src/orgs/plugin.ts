import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { organization } from "better-auth/plugins/organization";
import { emailEnabled } from "../notifications/channels";
import { inviteLink, sendInviteEmail } from "../notifications/invite";
import { verificationRequired } from "../verification";
import { syncOrgAccess } from "./access";

/** How long an invitation to an organization can be accepted. */
export const ORG_INVITE_SEC = 7 * 24 * 60 * 60;

/**
 * Organizations, through Better Auth's organization plugin (its tables: organization, member,
 * invitation; its endpoints under /api/auth/organization). Myrel's own rules hang on its hooks: a
 * change to who is in an organization is mirrored into its projects (syncOrgAccess), and an
 * organization with projects cannot be deleted. Its teams and dynamic roles stay off; "Team" is the
 * name of a plan here.
 */
export function orgPlugins(env: Env): BetterAuthPlugin[] {
  const sync = async ({ organization }: { organization: { id: string } }) => syncOrgAccess(env, organization.id);
  return [
    organization({
      // An address nobody proved is theirs could otherwise start organizations and hand out invitations under it.
      allowUserToCreateOrganization: (user) => !verificationRequired(env) || Boolean(user.emailVerified),
      invitationExpiresIn: ORG_INVITE_SEC,
      cancelPendingInvitationsOnReInvite: true,
      // Accepting, rejecting or reading an invitation takes the verified owner of its address.
      requireEmailVerificationOnInvitation: true,
      // As with a project invitation: the invitee hears of it by email when the server can send one.
      // A failed email leaves the invitation in place; they still find it under Settings → Invitations.
      sendInvitationEmail: async ({ email, organization, inviter }, request) => {
        const base = request?.url ?? env.BETTER_AUTH_URL;
        if (!emailEnabled(env) || !base) return;
        try {
          const link = await inviteLink(env, base, email);
          await sendInviteEmail(env, { to: email, organizationName: organization.name, inviterName: inviter.user.name, link });
        } catch (err) {
          console.error("organization invite email failed", (err as { code?: unknown }).code, err);
        }
      },
      organizationHooks: {
        afterAddMember: sync,
        afterAcceptInvitation: sync,
        afterUpdateMemberRole: sync,
        afterRemoveMember: sync,
        beforeDeleteOrganization: async ({ organization }) => {
          const row = await env.DB.prepare("SELECT 1 AS y FROM projects WHERE organization_id = ? LIMIT 1").bind(organization.id).first();
          if (row) {
            throw new APIError("BAD_REQUEST", {
              message: "Delete the organization's projects first.",
              code: "ORGANIZATION_HAS_PROJECTS",
            });
          }
        },
      },
    }) as BetterAuthPlugin,
    leaveSync(env),
  ];
}

/** Leaving an organization runs none of the plugin's member hooks, so its projects are brought in line here. */
function leaveSync(env: Env): BetterAuthPlugin {
  return {
    id: "myrel-org-leave",
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/organization/leave",
          handler: createAuthMiddleware(async (ctx) => {
            const id = (ctx.body as { organizationId?: unknown } | undefined)?.organizationId;
            if (typeof id === "string") await syncOrgAccess(env, id);
          }),
        },
      ],
    },
  };
}

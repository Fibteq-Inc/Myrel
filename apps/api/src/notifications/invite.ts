import { sendEmail } from "./channels";

export type InviteEmail = {
  to: string;
  inviterName: string;
  /** Where the invitee opens it: the invitations page, or sign-up when they have no account yet. */
  link: string;
} & ({ projectName: string; organizationName?: never } | { organizationName: string; projectName?: never });

/** The invitation email, to a project or to an organization, in English and Turkish (the invitee's language is not known). */
export async function sendInviteEmail(env: Env, input: InviteEmail): Promise<void> {
  const { to, inviterName, link } = input;
  const org = input.organizationName !== undefined;
  const name = input.organizationName ?? input.projectName;
  const what = org ? `the organization "${name}"` : `the project "${name}"`;
  const tr = org
    ? `${inviterName} sizi Myrel'de "${name}" organizasyonuna davet etti. Katılınca organizasyonun bütün projelerine erişirsiniz. Bu e-posta adresiyle giriş yapın ya da hesap açın.`
    : `${inviterName} sizi Myrel'de "${name}" projesine davet etti. Bu e-posta adresiyle giriş yapın ya da hesap açın.`;
  const text = [
    `${inviterName} invited you to ${what} on Myrel.${org ? " Its members work in all of its projects." : ""}`,
    `Open it here, signing in or creating an account with this email address (${to}):`,
    link,
    tr,
    "If you did not expect this, ignore this email.",
  ].join("\n\n");
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;color:#18181b">
<h2 style="font-size:18px;margin:0 0 12px">${esc(inviterName)} invited you to ${esc(name)}</h2>
<p style="line-height:1.5">Sign in or create an account with <b>${esc(to)}</b> to join the ${org ? "organization" : "project"} on Myrel.<br>${esc(tr)}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#5b6cff;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none">Open invitation · Daveti aç</a></p>
<p style="color:#71717a;font-size:13px">If you did not expect this, ignore this email.</p>
</div>`;
  await sendEmail(env, { to, subject: `${inviterName} invited you to ${name} on Myrel`, text, html });
}

/** Where an invitee opens an invitation: their invitations page, or sign-up when the address has no account. */
export async function inviteLink(env: Env, requestUrl: string, email: string): Promise<string> {
  const account = await env.DB.prepare("SELECT 1 AS y FROM user WHERE lower(email) = ?").bind(email.toLowerCase()).first();
  const origin = env.BETTER_AUTH_URL?.replace(/\/$/, "") || new URL(requestUrl).origin;
  return `${origin}${account ? "/settings/invites" : "/login?signup"}`;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

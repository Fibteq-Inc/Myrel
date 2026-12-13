import type { HomeChat, Member, MyOrgInvitation, Organization, OrganizationDetail, OutsideOrg, Project } from "@myrel/protocol";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { homeAgentName, parseHomeAgentName } from "../src/home/scope";
import { admitNewUser } from "../src/instance";

const BASE = "http://myrel.test";

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (typeof init.body === "string") headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

const post = (path: string, token: string, body: unknown) => api(path, { method: "POST", token, body: JSON.stringify(body) });

async function signUp() {
  const email = `u${crypto.randomUUID()}@example.com`;
  const res = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password: "correct-horse-battery", name: "Test" }),
  });
  const { user } = (await res.json()) as { user: { id: string } };
  return { token: res.headers.get("set-auth-token")!, email, id: user.id };
}
type Person = Awaited<ReturnType<typeof signUp>>;

async function createOrg(owner: Person) {
  const res = await post("/api/auth/organization/create", owner.token, { name: "Acme", slug: `acme-${crypto.randomUUID()}` });
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: string }).id;
}

/** Invites `who` with `role` and has them accept. */
async function join(org: string, by: Person, who: Person, role: "admin" | "member" = "member") {
  const res = await post("/api/auth/organization/invite-member", by.token, { organizationId: org, email: who.email, role });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  expect((await post("/api/auth/organization/accept-invitation", who.token, { invitationId: id })).status).toBe(200);
}

async function createProject(token: string, name: string, organizationId?: string) {
  const res = await post("/api/projects", token, { name, organizationId });
  return { status: res.status, project: ((await res.json()) as { project?: Project }).project };
}

async function members(token: string, projectId: string) {
  const res = await api(`/api/projects/${projectId}/members`, { token });
  if (res.status !== 200) return null;
  return ((await res.json()) as { members: Member[] }).members.map((m) => `${m.id}:${m.role}`).sort();
}

describe("organizations", () => {
  it("lets everyone in an organization into its projects, with the role their organization role gives", async () => {
    const owner = await signUp();
    const admin = await signUp();
    const plain = await signUp();
    const outsider = await signUp();
    const org = await createOrg(owner);
    await join(org, owner, admin, "admin");

    // Anyone in the organization starts a project in it; someone outside cannot.
    const { project } = await createProject(admin.token, "Shared", org);
    expect(project).toMatchObject({ organizationId: org, role: "admin" });
    expect((await createProject(outsider.token, "Nope", org)).status).toBe(404);
    expect(await members(owner.token, project!.id)).toEqual([`${admin.id}:admin`, `${owner.id}:owner`].sort());

    // Joining later brings the project with it.
    await join(org, owner, plain);
    expect(await members(plain.token, project!.id)).toEqual([`${admin.id}:admin`, `${owner.id}:owner`, `${plain.id}:member`].sort());
    const list = (await (await api("/api/projects", { token: plain.token })).json()) as { projects: Project[] };
    expect(list.projects.map((p) => p.id)).toContain(project!.id);
    expect(await members(outsider.token, project!.id)).toBeNull();

    // A role change in the organization follows into the project.
    const memberRow = await env.DB.prepare("SELECT id FROM member WHERE organization_id = ? AND user_id = ?").bind(org, plain.id).first<{ id: string }>();
    const update = await post("/api/auth/organization/update-member-role", owner.token, { organizationId: org, memberId: memberRow!.id, role: "admin" });
    expect(update.status).toBe(200);
    expect(await members(owner.token, project!.id)).toContain(`${plain.id}:admin`);

    // A pin stays the person's own on their mirrored row.
    expect((await api(`/api/projects/${project!.id}/pin`, { method: "PUT", token: plain.token, body: JSON.stringify({ pinned: true }) })).status).toBe(200);
    await post("/api/auth/organization/update-member-role", owner.token, { organizationId: org, memberId: memberRow!.id, role: "member" });
    const pinned = await env.DB.prepare("SELECT pinned_at FROM project_members WHERE project_id = ? AND user_id = ?")
      .bind(project!.id, plain.id)
      .first<{ pinned_at: number | null }>();
    expect(pinned?.pinned_at).not.toBeNull();
  });

  it("takes people out of its projects when they leave or are removed, with what they brought", async () => {
    const owner = await signUp();
    const leaver = await signUp();
    const removed = await signUp();
    const org = await createOrg(owner);
    await join(org, owner, leaver);
    await join(org, owner, removed);
    const { project } = await createProject(owner.token, "P", org);
    const key = await post("/api/account/keys", removed.token, { provider: "fireworks", label: "k", key: "fw_secret_value_123456" });
    expect(key.status).toBe(201);
    const keyId = ((await key.json()) as { key: { id: string } }).key.id;
    await env.DB.prepare("UPDATE projects SET llm_key_id = ? WHERE id = ?").bind(keyId, project!.id).run();

    expect((await post("/api/auth/organization/leave", leaver.token, { organizationId: org })).status).toBe(200);
    expect(await members(leaver.token, project!.id)).toBeNull();

    const res = await post("/api/auth/organization/remove-member", owner.token, { organizationId: org, memberIdOrEmail: removed.email });
    expect(res.status).toBe(200);
    expect(await members(removed.token, project!.id)).toBeNull();
    const row = await env.DB.prepare("SELECT llm_key_id FROM projects WHERE id = ?").bind(project!.id).first<{ llm_key_id: string | null }>();
    expect(row?.llm_key_id).toBeNull();
  });

  it("manages an organization's project members only in the organization", async () => {
    const owner = await signUp();
    const other = await signUp();
    const org = await createOrg(owner);
    await join(org, owner, other);
    const { project } = await createProject(owner.token, "P", org);

    const invite = await post(`/api/projects/${project!.id}/invites`, owner.token, { email: "someone@example.com" });
    expect(invite.status).toBe(409);
    expect(((await invite.json()) as { error: string }).error).toBe("managed_by_org");
    const patch = await api(`/api/projects/${project!.id}/members/${other.id}`, { method: "PATCH", token: owner.token, body: JSON.stringify({ role: "admin" }) });
    expect(patch.status).toBe(409);
    expect((await api(`/api/projects/${project!.id}/members/${other.id}`, { method: "DELETE", token: owner.token })).status).toBe(409);
    expect((await api(`/api/projects/${project!.id}/members/${other.id}`, { method: "DELETE", token: other.token })).status).toBe(409);

    // A person's own projects work as before.
    const { project: mine } = await createProject(owner.token, "Mine");
    expect(mine?.organizationId).toBeNull();
    expect((await post(`/api/projects/${mine!.id}/invites`, owner.token, { email: "someone@example.com" })).status).toBe(201);
  });

  it("keeps an organization with projects from being deleted", async () => {
    const owner = await signUp();
    const org = await createOrg(owner);
    const { project } = await createProject(owner.token, "P", org);
    expect((await post("/api/auth/organization/delete", owner.token, { organizationId: org })).status).toBe(400);
    expect((await api(`/api/projects/${project!.id}`, { method: "DELETE", token: owner.token })).status).toBe(204);
    expect((await post("/api/auth/organization/delete", owner.token, { organizationId: org })).status).toBe(200);
  });

  it("hands an organization on when its only owner deletes their account, or deletes it when nobody is left", async () => {
    const owner = await signUp();
    const admin = await signUp();
    const member = await signUp();
    const shared = await createOrg(owner);
    await join(shared, owner, member);
    await join(shared, owner, admin, "admin");
    const { project: kept } = await createProject(owner.token, "Kept", shared);
    const alone = await createOrg(owner);
    const { project: gone } = await createProject(owner.token, "Gone", alone);

    expect((await api("/api/account", { method: "DELETE", token: owner.token })).status).toBe(204);

    // The admin comes before an older plain member.
    const heir = await env.DB.prepare("SELECT role FROM member WHERE organization_id = ? AND user_id = ?").bind(shared, admin.id).first<{ role: string }>();
    expect(heir?.role).toBe("owner");
    expect(await members(admin.token, kept!.id)).toEqual([`${admin.id}:owner`, `${member.id}:member`].sort());
    expect(await env.DB.prepare("SELECT id FROM organization WHERE id = ?").bind(alone).first()).toBeNull();
    expect(await env.DB.prepare("SELECT id FROM projects WHERE id = ?").bind(gone!.id).first()).toBeNull();
  });

  it("lets an address with an open organization invitation sign up while sign-up is closed", async () => {
    const owner = await signUp();
    const org = await createOrg(owner);
    const email = `invited-${crypto.randomUUID()}@example.com`;
    const closed = { ...env, SIGNUP_ENABLED: "false" } as Env;
    expect(await admitNewUser(closed, email)).toEqual({ ok: false });
    expect((await post("/api/auth/organization/invite-member", owner.token, { organizationId: org, email, role: "member" })).status).toBe(200);
    expect(await admitNewUser(closed, email)).toMatchObject({ ok: true });
    // An expired one does not.
    await env.DB.prepare("UPDATE invitation SET expires_at = 0 WHERE email = ?").bind(email).run();
    expect(await admitNewUser(closed, email)).toEqual({ ok: false });
  });

  it("lists a person's organizations, their people and the invitations addressed to them", async () => {
    const owner = await signUp();
    const plain = await signUp();
    const invitee = await signUp();
    const outsider = await signUp();
    const org = await createOrg(owner);
    await join(org, owner, plain);
    await createProject(owner.token, "P", org);
    await createProject(owner.token, "Mine");
    expect((await post("/api/auth/organization/invite-member", owner.token, { organizationId: org, email: invitee.email, role: "admin" })).status).toBe(200);

    const list = (await (await api("/api/orgs", { token: plain.token })).json()) as { organizations: Organization[] };
    expect(list.organizations).toEqual([expect.objectContaining({ id: org, name: "Acme", role: "member", memberCount: 2, projectCount: 1 })]);
    expect(((await (await api("/api/orgs", { token: outsider.token })).json()) as { organizations: Organization[] }).organizations).toEqual([]);

    // Owners and admins see who was invited; members see only the people.
    const asOwner = (await (await api(`/api/orgs/${org}`, { token: owner.token })).json()) as OrganizationDetail;
    expect(asOwner.members.map((m) => `${m.userId}:${m.role}`).sort()).toEqual([`${owner.id}:owner`, `${plain.id}:member`].sort());
    expect(asOwner.invitations).toEqual([expect.objectContaining({ email: invitee.email, role: "admin" })]);
    const asMember = (await (await api(`/api/orgs/${org}`, { token: plain.token })).json()) as OrganizationDetail;
    expect(asMember.invitations).toEqual([]);
    expect((await api(`/api/orgs/${org}`, { token: outsider.token })).status).toBe(404);

    const mine = (await (await api("/api/orgs/invitations", { token: invitee.token })).json()) as { invitations: MyOrgInvitation[] };
    expect(mine.invitations).toEqual([expect.objectContaining({ organizationId: org, organizationName: "Acme", role: "admin" })]);
    expect(((await (await api("/api/orgs/invitations", { token: outsider.token })).json()) as { invitations: MyOrgInvitation[] }).invitations).toEqual([]);
  });

  it("moves a person's own project into an organization once everyone in it is in the organization", async () => {
    const owner = await signUp();
    const plain = await signUp();
    const partner = await signUp();
    const org = await createOrg(owner);
    await join(org, owner, plain);
    const { project } = await createProject(owner.token, "Mine");
    const move = (token: string) => post(`/api/projects/${project!.id}/organization`, token, { organizationId: org });

    // The partner was let into the project, and someone else is still invited: both must be in the organization first.
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)").bind(project!.id, partner.id, Date.now()).run();
    expect((await post(`/api/projects/${project!.id}/invites`, owner.token, { email: "later@example.com" })).status).toBe(201);
    const blocked = await move(owner.token);
    expect(blocked.status).toBe(409);
    const why = (await blocked.json()) as OutsideOrg;
    expect(why.people.map((p) => p.userId)).toEqual([partner.id]);
    expect(why.invites.map((i) => i.email)).toEqual(["later@example.com"]);

    // A plain member of the organization cannot move it in, and the partner, not its owner, cannot either.
    await join(org, owner, partner);
    expect((await move(partner.token)).status).toBe(403);
    await env.DB.prepare("DELETE FROM project_invites WHERE project_id = ?").bind(project!.id).run();

    const moved = await move(owner.token);
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { project: Project }).project).toMatchObject({ organizationId: org, role: "owner" });
    // Everyone in the organization is in it now, with their organization role.
    expect(await members(owner.token, project!.id)).toEqual([`${owner.id}:owner`, `${plain.id}:member`, `${partner.id}:member`].sort());
    expect((await move(owner.token)).status).toBe(409);
  });

  it("scopes usage to the person's own projects or one organization's", async () => {
    const owner = await signUp();
    const org = await createOrg(owner);
    for (const q of ["", "?org=personal", `?org=${org}`]) {
      expect((await api(`/api/usage${q}`, { token: owner.token })).status).toBe(200);
    }
  });

  it("keeps one home chat per scope, each reaching only its own projects", async () => {
    const owner = await signUp();
    const outsider = await signUp();
    const org = await createOrg(owner);
    const { project: shared } = await createProject(owner.token, "Shared", org);
    const { project: mine } = await createProject(owner.token, "Mine");
    const tag = (projectId: string, scope?: string) =>
      post(`/api/home/messages${scope ? `?org=${scope}` : ""}`, owner.token, { body: "Ne durumda?", mention: { projectId } });

    // The person's own home chat reaches their own projects only, the organization's chat its projects only.
    expect((await tag(shared!.id)).status).toBe(409);
    expect((await tag(mine!.id, org)).status).toBe(409);
    expect((await tag(mine!.id)).status).toBe(200);
    expect((await tag(shared!.id, org)).status).toBe(200);
    const chat = async (scope?: string) =>
      ((await (await api(`/api/home${scope ? `?org=${scope}` : ""}`, { token: owner.token })).json()) as HomeChat).messages.map((m) => m.mention?.projectId);
    expect(await chat()).toEqual([mine!.id]);
    expect(await chat(org)).toEqual([shared!.id]);
    expect(await chat("personal")).toEqual([mine!.id]);

    // Someone outside the organization has no home chat of it.
    expect((await api(`/api/home?org=${org}`, { token: outsider.token })).status).toBe(404);
    expect(parseHomeAgentName(homeAgentName(owner.id, org))).toEqual({ userId: owner.id, organizationId: org });
    expect(parseHomeAgentName(homeAgentName(owner.id, null))).toEqual({ userId: owner.id, organizationId: null });
  });
});

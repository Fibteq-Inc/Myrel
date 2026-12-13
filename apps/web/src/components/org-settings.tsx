import { useT } from "@myrel/i18n/react";
import { ApiError } from "@myrel/client";
import type { Organization, OrganizationDetail, OrgRole, OutsideOrg, Project } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { Building2, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, myOrgInvitesQuery, orgQuery, orgsQuery, projectQuery, projectsQuery } from "../lib/api";
import { saveOrgScope } from "../lib/org-scope";
import { Button, cn, errorMessage, GhostButton, IconButton, initials, Input } from "../lib/ui";
import { ProjectBadge } from "./project-badge";
import { Badge, Field, List, Notice, Row, Section, Select } from "./settings";
import { useConfirm } from "./ui/confirm";

const orgRoleKey = (role: OrgRole) => `role.${role}` as const;

/** An address for a new organization from its name: lowercase ASCII words joined by dashes. */
export function slugify(name: string): string {
  const base = name
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "org";
}

/** Settings › Organizations: the ones the person is in, and a new one from a name. */
export function OrgsSettings() {
  const t = useT();
  const { data: orgs = [] } = useQuery(orgsQuery);
  return (
    <>
      <Section title={t("orgs.title")} description={t("orgs.description")}>
        <NewOrg />
        <List empty={t("orgs.empty")}>
          {orgs.map((o) => (
            <Row key={o.id}>
              <ProjectBadge name={o.name} size={28} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{o.name}</div>
                <div className="truncate text-xs text-subtle">
                  {t(orgRoleKey(o.role))} · {t("orgs.members", { count: o.memberCount })} · {t("orgs.projects", { count: o.projectCount })}
                </div>
              </div>
              <Link
                to="/settings/orgs/$orgId"
                params={{ orgId: o.id }}
                className="inline-flex h-8 items-center rounded-lg border border-edge px-3 text-[13px] text-fg hover:bg-hover"
              >
                {t("orgs.open")}
              </Link>
            </Row>
          ))}
        </List>
      </Section>
    </>
  );
}

function NewOrg() {
  const t = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: async (name: string) => {
      const slug = slugify(name);
      try {
        return await api.createOrg({ name, slug });
      } catch (err) {
        // Someone has the address already: a short suffix makes it the new one's own.
        const code = err instanceof ApiError ? (err.body as { code?: unknown } | null)?.code : null;
        if (code !== "ORGANIZATION_ALREADY_EXISTS" && code !== "ORGANIZATION_SLUG_ALREADY_TAKEN") throw err;
        return api.createOrg({ name, slug: `${slug}-${crypto.randomUUID().slice(0, 4)}` });
      }
    },
    onSuccess: async (org) => {
      setName("");
      await queryClient.invalidateQueries({ queryKey: orgsQuery.queryKey });
      saveOrgScope(org.id);
      await navigate({ to: "/settings/orgs/$orgId", params: { orgId: org.id } });
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("orgs.newName")}
          aria-label={t("orgs.newName")}
          maxLength={80}
          className="flex-1"
        />
        <Button type="submit" disabled={create.isPending || !name.trim()}>
          {t("orgs.create")}
        </Button>
      </div>
      {create.error && <Notice>{errorMessage(create.error, t)}</Notice>}
    </form>
  );
}

export type OrgTab = "general" | "members";

/** Settings › Organizations › one organization: General and Members. */
export function OrgPage({ orgId, tab, onTab }: { orgId: string; tab: OrgTab; onTab: (tab: OrgTab) => void }) {
  const t = useT();
  const { data: org, error, isPending } = useQuery(orgQuery(orgId));
  if (isPending) return null;
  if (!org) {
    return (
      <Section title={t("orgs.title")}>
        <Notice>{error ? errorMessage(error, t) : t("orgs.notFound")}</Notice>
        <Link to="/settings/orgs" className="text-[13px] text-accent">
          {t("orgs.back")}
        </Link>
      </Section>
    );
  }
  const tabs: { id: OrgTab; label: string }[] = [
    { id: "general", label: t("orgs.tab.general") },
    { id: "members", label: t("orgs.tab.members") },
  ];
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Link to="/settings/orgs" className="text-[13px] text-subtle hover:text-fg">
          {t("orgs.title")}
        </Link>
        <div className="flex items-center gap-3">
          <ProjectBadge name={org.name} size={32} />
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold">{org.name}</h2>
            <p className="text-xs text-subtle">
              {t(orgRoleKey(org.role))} · {t("orgs.members", { count: org.memberCount })} · {t("orgs.projects", { count: org.projectCount })}
            </p>
          </div>
        </div>
        <div role="tablist" aria-label={org.name} className="flex gap-5 border-b border-line">
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={tab === x.id}
              onClick={() => onTab(x.id)}
              className={cn("-mb-px border-b-2 py-2 text-[13.5px]", tab === x.id ? "border-accent text-fg" : "border-transparent text-subtle hover:text-fg")}
            >
              {x.label}
            </button>
          ))}
        </div>
      </div>
      {tab === "general" ? <OrgGeneral org={org} /> : <OrgMembers org={org} />}
    </div>
  );
}

function OrgGeneral({ org }: { org: OrganizationDetail }) {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const canManage = org.role !== "member";
  const [name, setName] = useState(org.name);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orgsQuery.queryKey });
  const rename = useMutation({ mutationFn: () => api.updateOrg(org.id, { name: name.trim() }), onSuccess: refresh });
  const gone = async () => {
    await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })]);
    await navigate({ to: "/settings/orgs" });
  };
  const leave = useMutation({ mutationFn: () => api.leaveOrg(org.id), onSuccess: gone });
  const remove = useMutation({ mutationFn: () => api.deleteOrg(org.id), onSuccess: gone });

  return (
    <>
      <Section title={t("orgs.tab.general")}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && name.trim() !== org.name) rename.mutate();
          }}
          className="space-y-3"
        >
          <Field label={t("orgs.name")}>
            <div className="flex gap-2">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={!canManage} className="flex-1" />
              {canManage && (
                <Button type="submit" disabled={rename.isPending || !name.trim() || name.trim() === org.name}>
                  {t("orgs.save")}
                </Button>
              )}
            </div>
          </Field>
          <Field label={t("orgs.address")}>
            <Input value={org.slug} readOnly disabled />
          </Field>
          {rename.error && <Notice>{errorMessage(rename.error, t)}</Notice>}
        </form>
      </Section>

      <Section title={t("orgs.leave")} description={t("orgs.leaveDescription")}>
        <div>
          <GhostButton
            type="button"
            disabled={leave.isPending}
            onClick={async () => {
              if (await confirm({ title: t("orgs.leaveConfirm", { name: org.name }), body: t("orgs.leaveBody"), action: t("orgs.leave"), danger: true })) leave.mutate();
            }}
          >
            {t("orgs.leave")}
          </GhostButton>
        </div>
        {leave.error && <Notice>{errorMessage(leave.error, t)}</Notice>}
      </Section>

      {org.role === "owner" && (
        <Section title={t("orgs.delete")}>
          <div className="flex flex-col gap-3 rounded-xl border border-bad/40 bg-bad/5 px-4 py-3 sm:flex-row sm:items-center">
            <p className="flex-1 text-[13px] text-muted">{org.projectCount > 0 ? t("orgs.deleteHasProjects", { count: org.projectCount }) : t("orgs.deleteDescription")}</p>
            <button
              type="button"
              disabled={org.projectCount > 0 || remove.isPending}
              onClick={async () => {
                if (await confirm({ title: t("orgs.deleteConfirm", { name: org.name }), action: t("orgs.delete"), danger: true })) remove.mutate();
              }}
              className="inline-flex h-8 flex-none items-center justify-center rounded-lg border border-bad/50 px-3 text-[13px] font-medium text-bad hover:bg-bad/10 disabled:opacity-50"
            >
              {t("orgs.delete")}
            </button>
          </div>
          {remove.error && <Notice>{errorMessage(remove.error, t)}</Notice>}
        </Section>
      )}
    </>
  );
}

/** The organization's people and, for owners and admins, its pending invitations in the same list. */
function OrgMembers({ org }: { org: OrganizationDetail }) {
  const t = useT();
  const confirm = useConfirm();
  const { user } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const canManage = org.role !== "member";
  const [inviting, setInviting] = useState(false);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orgQuery(org.id).queryKey }),
      queryClient.invalidateQueries({ queryKey: orgsQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    ]);
  const setRole = useMutation({
    mutationFn: ({ memberId, role }: { memberId: string; role: OrgRole }) => api.updateOrgMemberRole(org.id, memberId, role),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: (memberId: string) => api.removeOrgMember(org.id, memberId), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelOrgInvitation(id), onSuccess: refresh });
  const roleOptions: OrgRole[] = org.role === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];

  return (
    <Section
      title={t("orgs.tab.members")}
      description={t("orgs.membersDescription")}
      action={
        canManage && !inviting ? (
          <Button type="button" onClick={() => setInviting(true)}>
            {t("orgs.invite")}
          </Button>
        ) : undefined
      }
    >
      {inviting && <OrgInviteForm org={org} onClose={() => setInviting(false)} />}
      <List empty={t("members.empty")}>
        {[
          ...org.members.map((m) => {
            const isMe = m.userId === user.id;
            const editable = canManage && !isMe && (m.role !== "owner" || org.role === "owner");
            return (
              <Row key={m.id}>
                <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full bg-hover text-xs font-semibold text-muted">
                  {initials(m.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{m.name}</span>
                    {isMe && <Badge>{t("members.you")}</Badge>}
                  </div>
                  <div className="truncate text-xs text-subtle">{m.email}</div>
                </div>
                {editable ? (
                  <Select
                    className="w-28"
                    aria-label={t("members.roleOf", { name: m.name })}
                    value={m.role}
                    disabled={setRole.isPending}
                    onChange={(e) => setRole.mutate({ memberId: m.id, role: e.target.value as OrgRole })}
                  >
                    {roleOptions.map((r) => (
                      <option key={r} value={r}>
                        {t(orgRoleKey(r))}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="text-[13px] text-subtle">{t(orgRoleKey(m.role))}</span>
                )}
                {editable && (
                  <IconButton
                    type="button"
                    aria-label={t("members.removeLabel", { name: m.name })}
                    title={t("members.remove")}
                    disabled={remove.isPending}
                    onClick={async () => {
                      const ok = await confirm({
                        title: t("members.removeConfirm", { name: m.name }),
                        body: t("orgs.removeBody", { org: org.name }),
                        action: t("members.remove"),
                        danger: true,
                      });
                      if (ok) remove.mutate(m.id);
                    }}
                  >
                    <X size={15} />
                  </IconButton>
                )}
              </Row>
            );
          }),
          ...org.invitations.map((i) => (
            <Row key={`invite-${i.id}`}>
              <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full border border-dashed border-edge text-xs text-subtle">
                @
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate">{i.email}</span>
                  <Badge>{t("projectInvites.waiting")}</Badge>
                </div>
                <div className="truncate text-xs text-subtle">{t("projectInvites.pending", { role: t(orgRoleKey(i.role)), name: i.invitedBy })}</div>
              </div>
              <GhostButton type="button" disabled={cancel.isPending} onClick={() => cancel.mutate(i.id)}>
                {t("projectInvites.revoke")}
              </GhostButton>
            </Row>
          )),
        ]}
      </List>
      {(setRole.error || remove.error || cancel.error) && <Notice>{errorMessage(setRole.error ?? remove.error ?? cancel.error, t)}</Notice>}
    </Section>
  );
}

function OrgInviteForm({ org, onClose }: { org: Organization; onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const refresh = () => queryClient.invalidateQueries({ queryKey: orgQuery(org.id).queryKey });
  const invite = useMutation({
    mutationFn: () => api.inviteToOrg(org.id, email.trim(), role),
    onSuccess: () => {
      setEmail("");
      return refresh();
    },
  });
  return (
    <div className="space-y-2 rounded-xl border border-line bg-panel p-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@example.com"
          aria-label={t("projectInvites.email")}
          required
          autoFocus
          className="flex-1"
        />
        <Select className="sm:w-32" value={role} onChange={(e) => setRole(e.target.value as "admin" | "member")} aria-label={t("projectInvites.role")}>
          <option value="member">{t("role.member")}</option>
          <option value="admin">{t("role.admin")}</option>
        </Select>
        <Button type="submit" disabled={invite.isPending || !email.trim()}>
          {t("projectInvites.invite")}
        </Button>
        <GhostButton type="button" onClick={onClose}>
          {t("projectInvites.close")}
        </GhostButton>
      </form>
      <p className="text-xs text-subtle">{t("orgs.inviteDescription", { name: org.name })}</p>
      {invite.error && <Notice>{errorMessage(invite.error, t)}</Notice>}
    </div>
  );
}

/** Project settings › Members of an organization's project: who is in it comes from the organization. */
export function OrgManagedNotice({ organizationId }: { organizationId: string }) {
  const t = useT();
  const { data: orgs = [] } = useQuery(orgsQuery);
  const org = orgs.find((o) => o.id === organizationId);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 rounded-xl border border-accent/30 bg-accent-soft px-3 py-2.5 text-[13px]">
      <Building2 size={14} className="text-accent" aria-hidden="true" />
      {t("orgs.managedNotice", { name: org?.name ?? "" })}
      <Link to="/settings/orgs/$orgId" params={{ orgId: organizationId }} search={{ tab: "members" }} className="text-accent underline-offset-2 hover:underline">
        {t("orgs.manageMembers")}
      </Link>
    </p>
  );
}

function outsideOrg(err: unknown): OutsideOrg | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as Partial<OutsideOrg> | null;
  return body?.error === "outside_org" && Array.isArray(body.people) && Array.isArray(body.invites) ? (body as OutsideOrg) : null;
}

/**
 * Project settings › General, for the owner of a person's own project: moves it into an organization
 * they own or administer. Everyone in the project must be in the organization first.
 */
export function MoveToOrg({ project }: { project: Project }) {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const { data: orgs = [] } = useQuery(orgsQuery);
  const targets = orgs.filter((o) => o.role !== "member");
  const [orgId, setOrgId] = useState("");
  const chosen = targets.find((o) => o.id === orgId) ?? targets[0];
  const move = useMutation({
    mutationFn: (id: string) => api.moveProjectToOrg(project.id, id),
    onSuccess: async (moved) => {
      saveOrgScope(moved.organizationId ?? "personal");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQuery(project.id).queryKey }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: orgsQuery.queryKey }),
      ]);
    },
  });
  if (targets.length === 0 || !chosen) return null;
  const blocked = outsideOrg(move.error);

  return (
    <Section title={t("orgs.move")} description={t("orgs.moveDescription")}>
      <div className="flex flex-col gap-2 sm:flex-row">
        {targets.length > 1 ? (
          <Select className="sm:w-56" value={chosen.id} onChange={(e) => setOrgId(e.target.value)} aria-label={t("orgs.moveTo")}>
            {targets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        ) : (
          <span className="flex h-9 items-center gap-2 text-[13px] text-fg">
            <ProjectBadge name={chosen.name} size={20} />
            {chosen.name}
          </span>
        )}
        <GhostButton
          type="button"
          disabled={move.isPending}
          onClick={async () => {
            const ok = await confirm({
              title: t("orgs.moveConfirm", { project: project.name, org: chosen.name }),
              body: t("orgs.moveBody", { org: chosen.name }),
              action: t("orgs.moveAction"),
            });
            if (ok) move.mutate(chosen.id);
          }}
        >
          {t("orgs.moveAction")}
        </GhostButton>
      </div>
      {blocked ? (
        <div className="space-y-1.5 rounded-xl border border-warn-line bg-warn-soft px-3 py-2.5 text-[13px]">
          <p>{t("orgs.moveBlocked", { org: chosen.name })}</p>
          <ul className="list-disc pl-5 text-muted">
            {blocked.people.map((p) => (
              <li key={p.userId}>
                {p.name} <span className="text-subtle">({p.email})</span>
              </li>
            ))}
            {blocked.invites.map((i) => (
              <li key={i.id}>
                {i.email} <span className="text-subtle">({t("orgs.openInvite")})</span>
              </li>
            ))}
          </ul>
          <Link to="/settings/orgs/$orgId" params={{ orgId: chosen.id }} search={{ tab: "members" }} className="text-accent underline-offset-2 hover:underline">
            {t("orgs.inviteTo", { name: chosen.name })}
          </Link>
        </div>
      ) : (
        move.error && <Notice>{errorMessage(move.error, t)}</Notice>
      )}
      {move.isSuccess && <Notice tone="ok">{t("orgs.moved", { org: chosen.name })}</Notice>}
    </Section>
  );
}

/** Invitations to organizations addressed to the person, on Settings › Invitations. */
export function OrgInvitations() {
  const t = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: invitations = [] } = useQuery(myOrgInvitesQuery);
  const refresh = () => queryClient.invalidateQueries({ queryKey: myOrgInvitesQuery.queryKey });
  const accept = useMutation({
    mutationFn: (id: string) => api.acceptOrgInvitation(id),
    onSuccess: async (_, id) => {
      const org = invitations.find((i) => i.id === id)?.organizationId;
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({ queryKey: orgsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
      ]);
      if (org) {
        saveOrgScope(org);
        await navigate({ to: "/" });
      }
    },
  });
  const reject = useMutation({ mutationFn: (id: string) => api.rejectOrgInvitation(id), onSuccess: refresh });
  if (invitations.length === 0) return null;
  return (
    <Section title={t("orgs.invitationsTitle")} description={t("orgs.invitationsDescription")}>
      <List empty="">
        {invitations.map((i) => (
          <Row key={i.id}>
            <ProjectBadge name={i.organizationName} size={28} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{i.organizationName}</span>
                <Badge>{t("orgs.badge")}</Badge>
              </div>
              <div className="text-xs text-subtle">{t("invites.invitedYou", { name: i.invitedBy, role: t(orgRoleKey(i.role)) })}</div>
            </div>
            <GhostButton type="button" disabled={reject.isPending} onClick={() => reject.mutate(i.id)}>
              {t("invites.decline")}
            </GhostButton>
            <Button type="button" className="h-8" disabled={accept.isPending} onClick={() => accept.mutate(i.id)}>
              {t("invites.join")}
            </Button>
          </Row>
        ))}
      </List>
      {(accept.error || reject.error) && <Notice>{errorMessage(accept.error ?? reject.error, t)}</Notice>}
    </Section>
  );
}

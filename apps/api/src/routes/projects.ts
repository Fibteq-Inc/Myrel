import { createDb, schema } from "@myrel/db";
import {
  AddProjectRepoInput,
  ArchiveProjectInput,
  MergePullInput,
  type CliModelDefaults,
  CreateInviteInput,
  CreateProjectInput,
  createId,
  PinProjectInput,
  type ProjectNotify,
  SetProjectNotifyInput,
  SetProjectCategoryInput,
  type Invite,
  type Member,
  type Project,
  type ProjectCost,
  type ProjectRole,
  type ProjectSettings,
  UpdateMemberInput,
  MAX_WORKSPACE_FOLDERS,
  SetWorkspaceInput,
  WorkspaceDefaultInput,
  WorkspaceFolderInput,
  CloudCli,
  ProjectColor,
  LiveThread,
  OpenCardRef,
  REPLIED_LIVE_DAYS,
  ProjectIcon,
  TaskTarget,
  UpdateProjectSettingsInput,
  CONVERSATION_PAGE_SIZE,
  SEARCH_MAX,
  SEARCH_MIN,
  SYNC_PAGE_SIZE,
  ThreadId,
  MoveProjectInput,
  type OutsideOrg,
} from "@myrel/protocol";
import type { ZodType } from "zod";
import { getAgentByName } from "agents";
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { SESSION_HEADER, USER_ID_HEADER } from "../agents/project-agent";
import { GithubError, githubConfigured, installationToken } from "../github/app";
import { projectIssue, projectIssues } from "../github/issues";
import { cancelAutoMerge, setAutoMerge } from "../github/auto-merge";
import { currentPullRequests, listPullRequests, MergeError, mergePullRequest, pageOfFiles, pullFiles, pullMergeState } from "../github/pulls";
import { freshGithubGrant } from "../github/grant";
import { canUseInstallation, listProjectRepos, userCanReachRepo } from "../github/store";
import { type AppEnv, requireUser } from "../middleware";
import { canCreateProject } from "../extensions";
import { parseBudget, storeBudget } from "../projects/budgets";
import { ownsCategory } from "../projects/categories";
import { deleteProject } from "../projects/delete";
import { detachMember, MANAGED_BY_ORG, orgRole, projectRoleOf, syncOrgAccess } from "../orgs/access";
import { blockedIds } from "../moderation";
import { emailEnabled } from "../notifications/channels";
import { inviteLink, sendInviteEmail } from "../notifications/invite";
import { coordinatorSettings, type StoredCoordinator } from "../coordinator-cli";
import { type StoredUpkeep, upkeepSettings } from "../upkeep-settings";
import { getWorkspace, listWorkspaces, notifyProject, parseFolders, parseInfo, projectWorktrees, setWorkspaceFolder, workspaceClis } from "../runners";
import { ownsComputer } from "../sandbox/backend";
import { changeCloudEnv, parseCloudEnv } from "../sandbox/cloud-env";
import { parseCloudNetwork, storeCloudNetwork } from "../sandbox/egress";
import { parsePermissionRules, storePermissionRules } from "../permission-rules";
import { parseCliModels } from "../task-model";
import { parseCheckModels } from "../checks/visual";

const { apiKeys, projects, projectInvites, projectMembers, projectRepos, projectWorkspaces, runners, user } = schema;

const projectColumns = {
  id: projects.id,
  name: projects.name,
  role: projectMembers.role,
  icon: projects.icon,
  color: projects.color,
  createdAt: projects.createdAt,
  pinnedAt: projectMembers.pinnedAt,
  categoryId: projectMembers.categoryId,
  notify: projectMembers.notify,
  activeCount: projects.activeCount,
  waitingCount: projects.waitingCount,
  lastActivityAt: projects.lastActivityAt,
  liveThreads: projects.liveThreads,
  openCards: projects.openCards,
  organizationId: projects.organizationId,
  archivedAt: projects.archivedAt,
};

/** The projects a person is a member of (the archived ones apart), in the project list's order, with what is going on in each. */
function memberProjectRows(env: Env, userId: string, archived = false) {
  return (
    createDb(env.DB)
      .select(projectColumns)
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(and(eq(projectMembers.userId, userId), archived ? isNotNull(projects.archivedAt) : isNull(projects.archivedAt)))
      // Pinned first (in the order they were pinned), then the rest: working ones, then latest activity.
      // Mirrored by compareUnpinnedProjects in @myrel/client.
      .orderBy(
        sql`${projectMembers.pinnedAt} IS NULL`,
        projectMembers.pinnedAt,
        sql`${projects.activeCount} > 0 DESC`,
        sql`COALESCE(${projects.lastActivityAt}, ${projects.createdAt}) DESC`,
      )
  );
}

/** The projects a person is a member of, as the project list has them (without costs or archived ones). */
export async function memberProjects(env: Env, userId: string): Promise<Project[]> {
  return (await memberProjectRows(env, userId)).map(toProject);
}

export const projectRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const userId = c.get("user").id;
    const archived = c.req.query("archived") === "true";
    const [rows, costs] = await Promise.all([memberProjectRows(c.env, userId, archived), projectCosts(c.env.DB, userId)]);
    return c.json({ projects: rows.map((row) => ({ ...toProject(row), cost: costs.get(row.id) ?? emptyCost })) });
  })
  .post("/", async (c) => {
    const input = CreateProjectInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);

    const userId = c.get("user").id;
    const organizationId = input.data.organizationId ?? null;
    // Anyone in an organization may start a project in it; everyone in it then reaches the project.
    const inOrg = organizationId ? await orgRole(c.env, organizationId, userId) : null;
    if (organizationId && !inOrg) return c.json({ error: "not_found", message: "No such organization." }, 404);
    const allowed = await canCreateProject(c.env, userId);
    if (!allowed.ok) return c.json({ error: "limit_reached", message: allowed.reason }, 402);
    const id = createId("project");
    const createdAt = new Date();
    const db = createDb(c.env.DB);
    await db.batch([
      db.insert(projects).values({ id, name: input.data.name, createdBy: userId, organizationId, createdAt, updatedAt: createdAt }),
      inOrg
        ? db.insert(projectMembers).values({ projectId: id, userId, role: projectRoleOf(inOrg), viaOrg: true, createdAt })
        : db.insert(projectMembers).values({ projectId: id, userId, role: "owner", createdAt }),
    ]);
    if (organizationId) await syncOrgAccess(c.env, organizationId);
    const role = inOrg ? projectRoleOf(inOrg) : "owner";
    return c.json(
      {
        project: toProject({
          id,
          name: input.data.name,
          role,
          icon: null,
          color: null,
          createdAt,
          pinnedAt: null,
          categoryId: null,
          notify: "all",
          activeCount: 0,
          waitingCount: 0,
          lastActivityAt: null,
          liveThreads: null,
          openCards: null,
          organizationId,
          archivedAt: null,
        }),
      },
      201,
    );
  })
  .put("/:id/pin", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const input = PinProjectInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    // Only the caller's own membership row: a pin is personal, never a project setting.
    if (input.data.pinned !== project.pinned) {
      await createDb(c.env.DB)
        .update(projectMembers)
        .set({ pinnedAt: input.data.pinned ? new Date() : null })
        .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId)));
    }
    return c.json({ project: { ...project, pinned: input.data.pinned } });
  })
  // Personal like the pin: what the caller is notified about in the project.
  .put("/:id/notify", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const input = SetProjectNotifyInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    await createDb(c.env.DB)
      .update(projectMembers)
      .set({ notify: input.data.notify })
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId)));
    return c.json({ project: { ...project, notify: input.data.notify } });
  })
  // Personal like the pin: which of the caller's own categories the project sits in.
  .put("/:id/category", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const input = SetProjectCategoryInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    const { categoryId } = input.data;
    if (categoryId && !(await ownsCategory(c.env, categoryId, userId, project.organizationId ?? null))) {
      return c.json({ error: "not_found", message: "No such category." }, 404);
    }
    await createDb(c.env.DB)
      .update(projectMembers)
      .set({ categoryId })
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId)));
    return c.json({ project: { ...project, categoryId } });
  })
  .get("/:id", async (c) => {
    const project = await findMembership(c.env, c.req.param("id"), c.get("user").id);
    return project ? c.json({ project }) : c.json({ error: "not_found" }, 404);
  })
  // Reversible, unlike deleting: out of everyone's lists and read-only until restored (projects/archive.ts).
  .put("/:id/archive", async (c) => {
    const id = c.req.param("id");
    const me = c.get("user");
    const input = ArchiveProjectInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const project = await findMembership(c.env, id, me.id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only owners and admins can archive a project." }, 403);
    const { archived } = input.data;
    const archivedAt = archived ? (project.archivedAt ? new Date(project.archivedAt) : new Date()) : null;
    // The row first when archiving, so nothing new comes in while its work is stopped; when restoring,
    // last, so nobody writes to a project that still refuses.
    const save = () => createDb(c.env.DB).update(projects).set({ archivedAt }).where(eq(projects.id, id));
    const agent = await getAgentByName(c.env.PROJECT_AGENT, id);
    if (archived) await save();
    await agent.setArchived(archived, me.name);
    if (!archived) await save();
    return c.json({ project: { ...project, archivedAt: archivedAt?.toISOString() ?? null } });
  })
  .delete("/:id", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (project.role !== "owner") return c.json({ error: "forbidden", message: "Only owners can delete a project." }, 403);
    await deleteProject(c.env, id);
    return c.body(null, 204);
  })
  // Moves a person's own project into one of their organizations. One way only for now (İsmail,
  // 2026-12-13): an organization's project does not go back to a person.
  .post("/:id/organization", async (c) => {
    const id = c.req.param("id");
    const me = c.get("user");
    const project = await findMembership(c.env, id, me.id);
    if (!project) return c.json({ error: "not_found" }, 404);
    const input = MoveProjectInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { organizationId } = input.data;
    if (project.organizationId) {
      return c.json({ error: "already_in_org", message: "The project already belongs to an organization." }, 409);
    }
    const role = await orgRole(c.env, organizationId, me.id);
    if (!role) return c.json({ error: "not_found", message: "No such organization." }, 404);
    // It hands the project to the organization's people, so it takes both sides' say.
    if (project.role !== "owner" || projectRoleOf(role) === "member") {
      return c.json({ error: "forbidden", message: "Moving a project takes its owner who is also an owner or admin of the organization." }, 403);
    }
    // An organization's project has no outside members: everyone else must be in the organization first.
    const [{ results: people }, { results: invites }] = await Promise.all([
      c.env.DB.prepare(
        `SELECT u.id AS userId, u.name, u.email FROM project_members pm JOIN user u ON u.id = pm.user_id
         WHERE pm.project_id = ?1 AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organization_id = ?2 AND m.user_id = pm.user_id)
         ORDER BY pm.created_at`,
      )
        .bind(id, organizationId)
        .all<{ userId: string; name: string; email: string }>(),
      c.env.DB.prepare("SELECT id, email FROM project_invites WHERE project_id = ? ORDER BY created_at").bind(id).all<{ id: string; email: string }>(),
    ]);
    if (people.length > 0 || invites.length > 0) {
      return c.json(
        {
          error: "outside_org",
          message: "Everyone in the project must be in the organization first: invite them to it, or remove them and cancel open invitations.",
          people,
          invites,
        } satisfies OutsideOrg,
        409,
      );
    }
    await c.env.DB.batch([
      // The guard keeps two moves at once from both going through.
      c.env.DB.prepare("UPDATE projects SET organization_id = ? WHERE id = ? AND organization_id IS NULL").bind(organizationId, id),
      // Its members' categories were for their own projects; in the organization it starts without one.
      c.env.DB.prepare("UPDATE project_members SET category_id = NULL WHERE project_id = ?").bind(id),
    ]);
    await syncOrgAccess(c.env, organizationId);
    const moved = await findMembership(c.env, id, me.id);
    return moved ? c.json({ project: moved }) : c.json({ error: "not_found" }, 404);
  })
  .get("/:id/settings", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    return c.json({ settings: await readSettings(c.env, id) });
  })
  .patch("/:id/settings", async (c) => {
    const id = c.req.param("id");
    const me = c.get("user");
    const project = await findMembership(c.env, id, me.id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    const input = UpdateProjectSettingsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);

    const db = createDb(c.env.DB);
    const current = await readSettings(c.env, id);
    const { name, icon, color, model, taskTarget, cloudCli, cloudNetwork, permissionRules, cliModels, visualCheck, codeReview, checkModels, worktrees, folderQueue, coordinator, upkeep, threadBudget, goalBudget, resumeAfterLimit, cloudEnv } =
      input.data;
    // The coordinator works with a CLI only on a computer of the person turning it on, one with this
    // project's folder and that CLI: their own subscription, and every member's message starts it there.
    let storedCoordinator: string | null | undefined;
    if (coordinator?.mode === "cli") {
      if (!(await ownsComputer(c.env, coordinator.runnerId, me.id))) {
        return c.json({ error: "forbidden", message: "Only the computer's owner can have the coordinator work on it." }, 403);
      }
      const installed = await workspaceClis(c.env, id, { runnerId: coordinator.runnerId });
      if (!installed) return c.json({ error: "invalid_input", message: "This project has no folder on that computer." }, 400);
      const installedCli = installed.clis.find((cli) => cli.id === coordinator.cli);
      if (!installedCli) return c.json({ error: "invalid_input", message: "That CLI is not on that computer." }, 400);
      const { runnerId, cli, model: cliModel, effort } = coordinator;
      // Absent: the saved login stays while the computer and CLI do (apps that predate the choice send none).
      const saved = current.coordinator;
      const before = saved.mode === "cli" && saved.runnerId === runnerId && saved.cli === cli ? saved.account : null;
      const account = coordinator.account === undefined ? before : coordinator.account;
      // A new pick must be a login the computer has; the saved one may stay after it lost it (its turns then run with the CLI's own).
      if (account && account !== before && !installedCli.accounts?.some((a) => a.id === account)) {
        return c.json({ error: "invalid_input", message: "That account is not on that computer." }, 400);
      }
      storedCoordinator = JSON.stringify({ mode: "cli", runnerId, cli, model: cliModel, effort, account, by: me.id } satisfies StoredCoordinator);
    } else if (coordinator) storedCoordinator = null;
    // Memory upkeep on a CLI: like the coordinator's, only on a computer of the person picking it, one with
    // this project's folder and that CLI. The cloud or the default: any owner or admin.
    let storedUpkeep: string | null | undefined;
    if (upkeep?.mode === "cli") {
      if (!(await ownsComputer(c.env, upkeep.runnerId, me.id))) {
        return c.json({ error: "forbidden", message: "Only the computer's owner can have memory upkeep run on it." }, 403);
      }
      const installed = await workspaceClis(c.env, id, { runnerId: upkeep.runnerId });
      if (!installed) return c.json({ error: "invalid_input", message: "This project has no folder on that computer." }, 400);
      const installedCli = installed.clis.find((cli) => cli.id === upkeep.cli);
      if (!installedCli) return c.json({ error: "invalid_input", message: "That CLI is not on that computer." }, 400);
      const saved = current.upkeep;
      const before = saved.mode === "cli" && saved.runnerId === upkeep.runnerId && saved.cli === upkeep.cli ? saved.account : null;
      // A new pick must be a login the computer has; the saved one may stay after it lost it.
      if (upkeep.account && upkeep.account !== before && !installedCli.accounts?.some((a) => a.id === upkeep.account)) {
        return c.json({ error: "invalid_input", message: "That account is not on that computer." }, 400);
      }
      const { runnerId, cli, model: cliModel, effort, account } = upkeep;
      storedUpkeep = JSON.stringify({ mode: "cli", runnerId, cli, model: cliModel, effort, account, by: me.id } satisfies StoredUpkeep);
    } else if (upkeep?.mode === "cloud") {
      storedUpkeep = JSON.stringify({ mode: "cloud", cli: upkeep.cli } satisfies StoredUpkeep);
    } else if (upkeep) storedUpkeep = null;
    let { provider = current.provider, keyId = current.keyId } = input.data;
    if (input.data.keyId) {
      // Only your own keys or the server's shared ones can be attached to a project.
      const [key] = await db
        .select({ provider: apiKeys.provider })
        .from(apiKeys)
        .where(and(eq(apiKeys.id, input.data.keyId), or(eq(apiKeys.ownerId, me.id), isNull(apiKeys.ownerId))));
      if (!key) return c.json({ error: "invalid_input", message: "Unknown key." }, 400);
      provider = key.provider as ProjectSettings["provider"];
    } else if (input.data.keyId === undefined && input.data.provider !== undefined && provider !== current.provider) {
      keyId = null; // the old key belongs to the old provider
    }
    const storedCloudEnv = cloudEnv && (await changeCloudEnv(c.env, id, cloudEnv));
    if (storedCloudEnv && "error" in storedCloudEnv) return c.json({ error: "invalid_input", message: storedCloudEnv.error }, 400);
    await db
      .update(projects)
      .set({
        ...storedCloudEnv,
        ...(name !== undefined && { name }),
        ...(icon !== undefined && { icon }),
        ...(color !== undefined && { color }),
        ...(model !== undefined && { llmModel: model || null }),
        ...(taskTarget !== undefined && { taskTarget }),
        ...(cloudCli !== undefined && { cloudCli: cloudCli === "opencode" ? null : cloudCli }),
        ...(cloudNetwork !== undefined && { cloudNetwork: storeCloudNetwork(cloudNetwork) }),
        ...(permissionRules !== undefined && { permissionRules: storePermissionRules(permissionRules) }),
        ...(cliModels !== undefined && { cliModels: mergeCliModels(current.cliModels, cliModels) }),
        ...(visualCheck !== undefined && { visualCheck }),
        ...(codeReview !== undefined && { codeReview }),
        ...(checkModels !== undefined && { checkModels: Object.keys(checkModels).length ? JSON.stringify(checkModels) : null }),
        ...(worktrees !== undefined && { worktrees }),
        ...(folderQueue !== undefined && { folderQueue }),
        ...(storedCoordinator !== undefined && { coordinator: storedCoordinator }),
        ...(storedUpkeep !== undefined && { upkeep: storedUpkeep }),
        ...(threadBudget !== undefined && { threadBudget: storeBudget(threadBudget) }),
        ...(goalBudget !== undefined && { goalBudget: storeBudget(goalBudget) }),
        ...(resumeAfterLimit !== undefined && { resumeAfterLimit }),
        llmProvider: provider,
        llmKeyId: keyId,
      })
      .where(eq(projects.id, id));
    return c.json({ settings: await readSettings(c.env, id) });
  })

  // ---- Members ----

  .get("/:id/members", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    const [rows, blocked] = await Promise.all([
      createDb(c.env.DB)
        .select({ id: user.id, name: user.name, email: user.email, role: projectMembers.role })
        .from(projectMembers)
        .innerJoin(user, eq(user.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, id))
        .orderBy(projectMembers.createdAt),
      blockedIds(c.env, c.get("user").id),
    ]);
    const members: Member[] = rows.map(({ email, ...m }) => ({
      ...m,
      ...(canManage(project.role) && { email }),
      ...(blocked.has(m.id) && { blocked: true }),
    }));
    return c.json({ members });
  })
  .patch("/:id/members/:userId", async (c) => {
    const { id, userId } = c.req.param();
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    const input = UpdateMemberInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const target = await memberRole(c.env, id, userId);
    if (!target) return c.json({ error: "not_found" }, 404);
    if (project.organizationId) return c.json(MANAGED_BY_ORG, 409);

    // Admins manage admins and members; only owners grant or take away ownership.
    const touchesOwner = target === "owner" || input.data.role === "owner";
    if (!canManage(project.role) || (touchesOwner && project.role !== "owner")) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (target === "owner" && input.data.role !== "owner" && (await ownerCount(c.env, id)) <= 1) {
      return c.json({ error: "last_owner", message: "A project needs at least one owner." }, 409);
    }
    await createDb(c.env.DB)
      .update(projectMembers)
      .set({ role: input.data.role })
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.userId, userId)));
    return c.json({ ok: true });
  })
  .delete("/:id/members/:userId", async (c) => {
    const { id, userId } = c.req.param();
    const me = c.get("user");
    const project = await findMembership(c.env, id, me.id);
    if (!project) return c.json({ error: "not_found" }, 404);
    const target = await memberRole(c.env, id, userId);
    if (!target) return c.json({ error: "not_found" }, 404);
    // Leaving an organization's project means leaving the organization.
    if (project.organizationId) return c.json(MANAGED_BY_ORG, 409);

    // Anyone may leave; removing others takes an admin, and removing an owner takes an owner.
    const leaving = userId === me.id;
    if (!leaving && (!canManage(project.role) || (target === "owner" && project.role !== "owner"))) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (target === "owner" && (await ownerCount(c.env, id)) <= 1) {
      return c.json({ error: "last_owner", message: "A project needs at least one owner." }, 409);
    }
    await detachMember(c.env, id, userId);
    return c.body(null, 204);
  })

  // ---- Invitations ----

  .get("/:id/invites", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    const rows = await createDb(c.env.DB)
      .select({
        id: projectInvites.id,
        projectId: projectInvites.projectId,
        email: projectInvites.email,
        role: projectInvites.role,
        invitedBy: user.name,
        createdAt: projectInvites.createdAt,
      })
      .from(projectInvites)
      .innerJoin(user, eq(user.id, projectInvites.invitedBy))
      .where(eq(projectInvites.projectId, id))
      .orderBy(desc(projectInvites.createdAt));
    const invites: Invite[] = rows.map((r) => ({ ...r, projectName: project.name, createdAt: r.createdAt.toISOString() }));
    return c.json({ invites });
  })
  .post("/:id/invites", async (c) => {
    const id = c.req.param("id");
    const me = c.get("user");
    const project = await findMembership(c.env, id, me.id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    // An organization's project has no outside members (İsmail, 2026-12-13): people join the organization.
    if (project.organizationId) return c.json(MANAGED_BY_ORG, 409);
    const input = CreateInviteInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { email, role } = input.data;

    const db = createDb(c.env.DB);
    const [existing] = await db
      .select({ id: user.id })
      .from(projectMembers)
      .innerJoin(user, eq(user.id, projectMembers.userId))
      .where(and(eq(projectMembers.projectId, id), sql`lower(${user.email}) = ${email}`));
    if (existing) return c.json({ error: "already_member", message: "This person is already in the project." }, 409);

    const invite = { id: createId("invite"), projectId: id, email, role, invitedBy: me.id, createdAt: new Date() };
    await db
      .insert(projectInvites)
      .values(invite)
      .onConflictDoUpdate({ target: [projectInvites.projectId, projectInvites.email], set: { role, invitedBy: me.id } });
    const [saved] = await db
      .select({ id: projectInvites.id, createdAt: projectInvites.createdAt })
      .from(projectInvites)
      .where(and(eq(projectInvites.projectId, id), eq(projectInvites.email, email)));

    // The invitee hears of it by email when the server can send one; someone with an account opens
    // their invitations, anyone else signs up with the address.
    if (emailEnabled(c.env)) {
      const link = await inviteLink(c.env, c.req.url, email);
      try {
        await sendInviteEmail(c.env, { to: email, projectName: project.name, inviterName: me.name, link });
      } catch (err) {
        // Email Service throws errors with a string code (E_SENDER_NOT_VERIFIED and so on) that names the cause.
        const code = (err as { code?: unknown }).code;
        console.error("invite email failed", code, err);
        const reason = typeof code === "string" ? ` (${code})` : "";
        return c.json(
          {
            error: "invite_email_failed",
            message: `The invitation is saved, but the email to ${email} could not be sent${reason}. They still see it under Settings → Invitations after signing in with this address.`,
          },
          502,
        );
      }
    }
    return c.json(
      {
        invite: {
          ...invite,
          id: saved!.id,
          projectName: project.name,
          invitedBy: me.name,
          createdAt: saved!.createdAt.toISOString(),
        } satisfies Invite,
      },
      201,
    );
  })
  .delete("/:id/invites/:inviteId", async (c) => {
    const { id, inviteId } = c.req.param();
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    await createDb(c.env.DB)
      .delete(projectInvites)
      .where(and(eq(projectInvites.id, inviteId), eq(projectInvites.projectId, id)));
    return c.body(null, 204);
  })
  .get("/:id/repos", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    return c.json({ repos: await listProjectRepos(c.env.DB, id) });
  })
  // The Issues tab: each connected repository's issues, read with a token limited to issues (github/issues.ts).
  .get("/:id/issues", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const state = c.req.query("state");
    const repos = (await listProjectRepos(c.env.DB, id)).map((r) => r.fullName);
    return c.json({ repos: await projectIssues(c.env, id, repos, state === "closed" || state === "all" ? state : "open") });
  })
  // One issue, opened in the Issues tab. A repository that is not connected is as unknown as a missing issue.
  .get("/:id/issues/:owner/:name/:number", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const repo = `${c.req.param("owner")}/${c.req.param("name")}`.toLowerCase();
    const number = Number(c.req.param("number"));
    const page = Number(c.req.query("page") ?? 1);
    if (!Number.isInteger(number) || number < 1 || !Number.isInteger(page) || page < 1) return c.json({ error: "not_found" }, 404);
    const connected = (await listProjectRepos(c.env.DB, id)).some((r) => r.fullName.toLowerCase() === repo);
    if (!connected) return c.json({ error: "not_found" }, 404);
    try {
      const issue = await projectIssue(c.env, id, repo, number, page);
      return issue ? c.json({ issue }) : c.json({ error: "not_found" }, 404);
    } catch (err) {
      console.warn("reading an issue failed", repo, number, err);
      return c.json({ error: "github_failed" }, 502);
    }
  })
  .post("/:id/repos", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    if (!githubConfigured(c.env)) return c.json({ error: "github_not_configured" }, 503);
    const input = AddProjectRepoInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { installationId, repoId } = input.data;
    // A reading too old to go by is read again with the person's refresh token, when Myrel has one.
    const fresh = await freshGithubGrant(c.env, userId);
    const grant = await canUseInstallation(c.env.DB, userId, installationId);
    if (grant === "no") return c.json({ error: "forbidden" }, 403);
    if (!fresh || grant === "stale") {
      return c.json({ error: "github_reauth", message: "Sign in to GitHub again to pick repositories." }, 409);
    }
    // The installation may cover repositories this person cannot see on GitHub.
    if (!(await userCanReachRepo(c.env.DB, userId, installationId, repoId))) return c.json({ error: "repo_not_accessible" }, 404);

    // Narrowing a token to the repo fails unless the installation really covers it.
    let repo;
    try {
      const res = await installationToken(c.env, installationId, {
        repositoryIds: [repoId],
        permissions: { metadata: "read" },
      });
      repo = res.repositories?.find((r) => r.id === repoId);
    } catch (err) {
      if (!(err instanceof GithubError) || err.status >= 500) throw err;
    }
    if (!repo) return c.json({ error: "repo_not_accessible" }, 404);

    await createDb(c.env.DB)
      .insert(projectRepos)
      .values({
        projectId: id,
        repoId,
        installationId,
        fullName: repo.full_name,
        defaultBranch: repo.default_branch,
        private: repo.private,
        addedBy: userId,
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [projectRepos.projectId, projectRepos.repoId],
        set: { installationId, fullName: repo.full_name, defaultBranch: repo.default_branch, private: repo.private },
      });
    const repos = await listProjectRepos(c.env.DB, id);
    return c.json({ repo: repos.find((r) => r.repoId === repoId) }, 201);
  })
  .delete("/:id/repos/:repoId", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden" }, 403);
    await createDb(c.env.DB)
      .delete(projectRepos)
      .where(and(eq(projectRepos.projectId, id), eq(projectRepos.repoId, Number(c.req.param("repoId")))));
    return c.body(null, 204);
  })
  .get("/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, id);
    // One page of a conversation, from its newest message back: `conversation` is "chat" or a thread id.
    const conversation = c.req.query("conversation");
    if (conversation !== undefined) {
      const threadId = conversation === "chat" ? null : conversation;
      if (threadId !== null && !ThreadId.safeParse(threadId).success) return c.json({ error: "invalid_input" }, 400);
      const before = Number(c.req.query("before"));
      const limit = Math.min(SYNC_PAGE_SIZE, Math.max(1, Number(c.req.query("limit")) || CONVERSATION_PAGE_SIZE));
      // `since`: down to that message, for a jump to one not loaded yet (the strip, search).
      const since = Number(c.req.query("since"));
      return c.json(
        await agent.getConversationPage(
          threadId,
          Number.isInteger(before) && before > 0 ? before : null,
          limit,
          Number.isInteger(since) && since > 0 ? since : undefined,
        ),
      );
    }
    const after = Math.max(0, Number(c.req.query("after") ?? 0) || 0);
    return c.json(await agent.getMessagesAfter(after));
  })
  // The strip beside a conversation: its people's messages, loaded or not.
  .get("/:id/messages/outline", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const threadId = conversationParam(c.req.query("conversation"));
    if (threadId === undefined) return c.json({ error: "invalid_input" }, 400);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, id);
    return c.json(await agent.conversationOutline(threadId));
  })
  // Search inside one conversation, loaded or not.
  .get("/:id/messages/search", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const threadId = conversationParam(c.req.query("conversation"));
    const q = (c.req.query("q") ?? "").trim();
    if (threadId === undefined || q.length < SEARCH_MIN || q.length > SEARCH_MAX) return c.json({ error: "invalid_input" }, 400);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, id);
    return c.json(await agent.searchConversation(threadId, q));
  })
  // A thread's replies with a stats line, for its usage breakdown (the conversation itself is paged).
  .get("/:id/threads/:threadId/usage", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, c.req.param("id"));
    return c.json({ messages: await agent.threadStatsMessages(c.req.param("threadId")) });
  })
  .get("/:id/threads/:threadId/tasks", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    return c.json({ tasks: await agent.getTaskList() });
  })
  // One task's terminal output, fetched when it is opened in the Terminal tab.
  .get("/:id/threads/:threadId/tasks/:taskId/log", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    const log = await agent.getTaskLog(c.req.param("taskId"));
    return log ? c.json({ log }) : c.json({ error: "not_found" }, 404);
  })
  // The project's open pull requests and the ones that changed lately, for the Threads tab's groups.
  .get("/:id/pull-requests", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    return c.json({ pullRequests: await currentPullRequests(c.env.DB, id) });
  })
  // Pull requests the thread's tasks opened, with their live state.
  .get("/:id/threads/:threadId/pull-requests", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    return c.json({ pullRequests: await listPullRequests(c.env.DB, c.req.param("id"), thread) });
  })
  // The files one of them changes, with their diffs (?repo=owner/name). With ?page=n only that
  // page of them; without it all at once, as apps before paging ask.
  .get("/:id/threads/:threadId/pull-requests/:number/files", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    const number = Number(c.req.param("number"));
    const repo = c.req.query("repo");
    const page = c.req.query("page") === undefined ? null : Number(c.req.query("page"));
    if (!thread || !repo || !Number.isInteger(number) || (page !== null && !(Number.isInteger(page) && page >= 1))) {
      return c.json({ error: "not_found" }, 404);
    }
    const files = await pullFiles(c.env, c.req.param("id"), thread, repo, number);
    if (!files) return c.json({ error: "not_found" }, 404);
    return c.json(page === null ? { ...files, nextPage: null } : pageOfFiles(files, page));
  })
  // Whether the signed-in person may merge it from here (their own GitHub rights), and why not right now.
  .get("/:id/threads/:threadId/pull-requests/:number/merge", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    const number = Number(c.req.param("number"));
    const repo = c.req.query("repo");
    if (!thread || !repo || !Number.isInteger(number)) return c.json({ error: "not_found" }, 404);
    const state = await pullMergeState(c.env, c.req.param("id"), thread, repo, number, c.get("user").id);
    return state ? c.json(state) : c.json({ error: "not_found" }, 404);
  })
  // Merges it, for a person who can merge on GitHub, at the commit they saw.
  .post("/:id/threads/:threadId/pull-requests/:number/merge", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    const number = Number(c.req.param("number"));
    const repo = c.req.query("repo");
    if (!thread || !repo || !Number.isInteger(number)) return c.json({ error: "not_found" }, 404);
    const input = MergePullInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    try {
      return c.json(await mergePullRequest(c.env, c.req.param("id"), thread, repo, number, c.get("user").id, input.data));
    } catch (err) {
      if (!(err instanceof MergeError)) throw err;
      return c.json({ error: err.code, message: err.message }, mergeErrorStatus(err));
    }
  })
  // "Merge when CI passes", for a person who can merge on GitHub, at the commit they saw. Only a person's press sets it.
  .put("/:id/threads/:threadId/pull-requests/:number/merge/when-green", async (c) => {
    const user = c.get("user");
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), user.id);
    const number = Number(c.req.param("number"));
    const repo = c.req.query("repo");
    if (!thread || !repo || !Number.isInteger(number)) return c.json({ error: "not_found" }, 404);
    const input = MergePullInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    try {
      const { pr, check } = await setAutoMerge(c.env, c.req.param("id"), thread, repo, number, user, input.data);
      await (await getAgentByName(c.env.THREAD_AGENT, thread)).autoMergeStarted(check, pr);
      return c.json({ pullRequest: pr });
    } catch (err) {
      if (!(err instanceof MergeError)) throw err;
      return c.json({ error: err.code, message: err.message }, mergeErrorStatus(err));
    }
  })
  // Calls it off; any member may.
  .delete("/:id/threads/:threadId/pull-requests/:number/merge/when-green", async (c) => {
    const user = c.get("user");
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), user.id);
    const number = Number(c.req.param("number"));
    const repo = c.req.query("repo");
    if (!thread || !repo || !Number.isInteger(number)) return c.json({ error: "not_found" }, 404);
    const result = await cancelAutoMerge(c.env, c.req.param("id"), thread, repo, number);
    if (!result) return c.json({ error: "not_found" }, 404);
    if (result.cancelled) await (await getAgentByName(c.env.THREAD_AGENT, thread)).autoMergeCancelled(result.pr, user.name);
    return c.json({ pullRequest: result.pr });
  })
  // What the thread's cloud tasks saved (its Artifacts workspace): history and one folder or file.
  .get("/:id/threads/:threadId/files", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    return c.json({ workspace: await agent.readWorkspace(c.req.query("path") ?? "", c.req.query("ref") || undefined) });
  })
  .post("/:id/threads/:threadId/tasks/:taskId/cancel", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    const cancelled = await agent.cancelTask(c.req.param("taskId"));
    return cancelled.ok ? c.json({ ok: true }) : c.json({ error: "cannot_cancel", message: cancelled.error }, 409);
  })
  // Puts the files of the thread's worktree back to how they were before a turn (undo: undoes that),
  // on the computer the turn ran on: only by the person whose computer it is.
  .post("/:id/threads/:threadId/tasks/:taskId/restore", async (c) => {
    const user = c.get("user");
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), user.id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { undo?: unknown } | null;
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    const done = await agent.restoreTurn(c.req.param("taskId"), { id: user.id, name: user.name }, body?.undo === true);
    if (done.ok) return c.json({ ok: true, files: done.files });
    return c.json({ error: done.code, message: done.error }, done.code === "not_found" ? 404 : done.code === "forbidden" ? 403 : 409);
  })
  // Stops the thread's running turn so the messages waiting for it go now.
  .post("/:id/threads/:threadId/interrupt", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    const done = await agent.interrupt();
    return done.ok ? c.json({ ok: true }) : c.json({ error: "cannot_interrupt", message: done.error }, 409);
  })
  // Stops the thread's work: its running turn, and anything waiting to continue it on its own.
  .post("/:id/threads/:threadId/stop", async (c) => {
    const thread = await findThread(c.env, c.req.param("id"), c.req.param("threadId"), c.get("user").id);
    if (!thread) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.THREAD_AGENT, thread);
    const done = await agent.stop();
    return done.ok ? c.json({ ok: true }) : c.json({ error: "cannot_stop", message: done.error }, 409);
  })
  // The local folders this project works in, one per computer; `workspace` is the default one.
  .get("/:id/workspace", async (c) => {
    const id = c.req.param("id");
    if (!(await findMembership(c.env, id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const workspaces = await listWorkspaces(c.env, id, undefined, c.get("user").id);
    return c.json({ workspace: workspaces[0] ?? null, workspaces });
  })
  // A file in the project's local folders (or a thread's worktree of them), e.g. one an agent's
  // message links to. Read from the computer, so only by the person whose computer it is.
  .get("/:id/workspace/file", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const path = c.req.query("path");
    const threadId = c.req.query("thread") || undefined;
    if (!path || path.length > 4096) return c.json({ error: "invalid_input", message: "Which file?" }, 400);
    if (threadId ? !(await findThread(c.env, id, threadId, userId)) : !(await findMembership(c.env, id, userId))) {
      return c.json({ error: "not_found" }, 404);
    }
    // The viewer's own computer: only its owner can read from one.
    const workspace = await getWorkspace(c.env, id, { runnerId: c.req.query("runner") || undefined, ownerId: userId });
    if (!workspace) return c.json({ error: "not_found", message: "This project has no local folder." }, 404);
    const [runner] = await createDb(c.env.DB).select({ userId: runners.userId }).from(runners).where(eq(runners.id, workspace.runnerId));
    if (runner?.userId !== userId) {
      return c.json({ error: "forbidden", message: "Only the person whose computer this is can open its files." }, 403);
    }
    const agent = await getAgentByName(c.env.RUNNER_AGENT, workspace.runnerId);
    // Threads that work in the folder itself leave older worktrees behind, whose copy of a file is not the one meant.
    const worktrees = await projectWorktrees(c.env, id);
    const result = await agent.readFile({ path, folders: [workspace.path, ...workspace.folders], ...(threadId && { threadId }), ...(!worktrees && { worktrees }) });
    if (!result.ok) return c.json({ error: "runner_failed", message: result.reason }, 409);
    const { file } = result;
    const bytes = Uint8Array.from(atob(file.data), (ch) => ch.charCodeAt(0));
    return c.body(bytes, 200, {
      "content-type": localFileType(file.path, bytes),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-file-path": encodeURIComponent(file.path),
      "x-file-size": String(file.size),
      "x-file-truncated": file.truncated ? "1" : "0",
    });
  })
  .put("/:id/workspace", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only project owners and admins can do this." }, 403);
    const input = SetWorkspaceInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);

    // Only your own computers, and only a folder you shared on it with `myrel-runner share`.
    const db = createDb(c.env.DB);
    const [runner] = await db
      .select()
      .from(runners)
      .where(and(eq(runners.id, input.data.runnerId), eq(runners.userId, userId)));
    if (!runner) return c.json({ error: "invalid_input", message: "Unknown computer." }, 400);
    const info = parseInfo(runner.info);
    if (!info?.folders.some((f) => f.path === input.data.path)) {
      return c.json({ error: "invalid_input", message: "That folder is not shared on this computer." }, 400);
    }

    const now = new Date();
    const { add, ...data } = input.data;
    const values = { ...data, updatedAt: now };
    // The other folders belong to the computer: they stay only while the project stays on it.
    const before = await db.select().from(projectWorkspaces).where(eq(projectWorkspaces.projectId, id));
    const same = before.find((w) => w.runnerId === data.runnerId);
    const kept = same ? parseFolders(same.folders).filter((f) => f !== data.path) : [];
    // Without `add`, the project's only local folder (as before several computers); with it, one more,
    // the default only when it is the first.
    const others = and(eq(projectWorkspaces.projectId, id), ne(projectWorkspaces.runnerId, data.runnerId));
    const isDefault = add ? (same?.isDefault ?? !before.some((w) => w.runnerId !== data.runnerId)) : true;
    const upsert = db
      .insert(projectWorkspaces)
      .values({ projectId: id, createdBy: userId, createdAt: now, ...values, isDefault, folders: JSON.stringify(kept) })
      .onConflictDoUpdate({
        target: [projectWorkspaces.projectId, projectWorkspaces.runnerId],
        set: { ...values, isDefault, folders: JSON.stringify(kept), createdBy: userId },
      });
    if (add) await upsert;
    else await db.batch([db.delete(projectWorkspaces).where(others), upsert]);
    await notifyProject(c.env, id);
    return c.json({ workspace: await getWorkspace(c.env, id, { runnerId: data.runnerId, viewerId: userId }), workspaces: await listWorkspaces(c.env, id, undefined, userId) });
  })
  // Makes one of the project's computers its default, where its local work goes unless a thread says otherwise.
  .put("/:id/workspace/default", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only project owners and admins can do this." }, 403);
    const input = WorkspaceDefaultInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!(await getWorkspace(c.env, id, { runnerId: input.data.runnerId }))) {
      return c.json({ error: "invalid_input", message: "This project has no local folder on that computer." }, 400);
    }
    const db = createDb(c.env.DB);
    await db
      .update(projectWorkspaces)
      .set({ isDefault: sql`${projectWorkspaces.runnerId} = ${input.data.runnerId}` })
      .where(eq(projectWorkspaces.projectId, id));
    await notifyProject(c.env, id);
    const workspaces = await listWorkspaces(c.env, id, undefined, c.get("user").id);
    return c.json({ workspace: workspaces[0] ?? null, workspaces });
  })
  // Other folders on the same computer the project's agent may work in, besides its main folder.
  .post("/:id/workspace/folders", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only project owners and admins can do this." }, 403);
    const input = WorkspaceFolderInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const workspace = await getWorkspace(c.env, id, { runnerId: input.data.runnerId });
    if (!workspace) return c.json({ error: "invalid_input", message: "Connect a local folder to this project first." }, 400);
    if (workspace.folders.length >= MAX_WORKSPACE_FOLDERS) {
      return c.json({ error: "invalid_input", message: `A project can have at most ${MAX_WORKSPACE_FOLDERS} other folders.` }, 400);
    }
    // Like the main folder, only one shared on that computer (the folder picker shares it first), and
    // only by the computer's owner: its other shared folders may belong to their other projects.
    const [runner] = await createDb(c.env.DB).select().from(runners).where(eq(runners.id, workspace.runnerId));
    if (runner?.userId !== c.get("user").id) {
      return c.json({ error: "forbidden", message: "Only the person whose computer this is can add its folders." }, 403);
    }
    if (!parseInfo(runner?.info ?? null)?.folders.some((f) => f.path === input.data.path)) {
      return c.json({ error: "invalid_input", message: "That folder is not shared on this computer." }, 400);
    }
    await setWorkspaceFolder(c.env, id, input.data.path, true, workspace.runnerId);
    return c.json({ workspace: await getWorkspace(c.env, id, { runnerId: workspace.runnerId, viewerId: c.get("user").id }) });
  })
  .delete("/:id/workspace/folders", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only project owners and admins can do this." }, 403);
    const path = c.req.query("path");
    if (!path) return c.json({ error: "invalid_input", message: "Which folder?" }, 400);
    const runnerId = c.req.query("runner") || undefined;
    await setWorkspaceFolder(c.env, id, path, false, runnerId);
    return c.json({ workspace: await getWorkspace(c.env, id, { runnerId, viewerId: c.get("user").id }) });
  })
  .delete("/:id/workspace", async (c) => {
    const id = c.req.param("id");
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!canManage(project.role)) return c.json({ error: "forbidden", message: "Only project owners and admins can do this." }, 403);
    // One computer's local folder (`?runner=`), or all of them.
    const runnerId = c.req.query("runner");
    const one = runnerId ? and(eq(projectWorkspaces.projectId, id), eq(projectWorkspaces.runnerId, runnerId)) : eq(projectWorkspaces.projectId, id);
    await createDb(c.env.DB).delete(projectWorkspaces).where(one);
    await notifyProject(c.env, id);
    const workspaces = await listWorkspaces(c.env, id, undefined, c.get("user").id);
    return c.json({ workspace: workspaces[0] ?? null, workspaces });
  })
  .get("/:id/ws", async (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return c.json({ error: "expected_websocket" }, 426);
    }
    const id = c.req.param("id");
    const user = c.get("user");
    if (!(await findMembership(c.env, id, user.id))) return c.json({ error: "not_found" }, 404);

    // The DO trusts this header; it is always overwritten here, never taken from the client.
    const headers = new Headers(c.req.raw.headers);
    headers.set(USER_ID_HEADER, user.id);
    const session = c.get("session");
    headers.set(SESSION_HEADER, `${session.id}:${session.expiresAt}`);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, id);
    return agent.fetch(new Request(c.req.raw, { headers }));
  });

export async function findMembership(env: Env, projectId: string, userId: string): Promise<Project | null> {
  const [row] = await createDb(env.DB)
    .select(projectColumns)
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .limit(1);
  return row ? toProject(row) : null;
}

/** The thread's id when it exists in a project the user belongs to. */
/** Previewable types by extension; anything else is text unless it has NUL bytes. Never HTML, so it cannot run. */
const LOCAL_FILE_TYPES: Record<string, string> = {
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};

function localFileType(path: string, bytes: Uint8Array): string {
  const known = LOCAL_FILE_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ""];
  if (known) return known;
  return bytes.subarray(0, 8000).includes(0) ? "application/octet-stream" : "text/plain; charset=utf-8";
}

function mergeErrorStatus(err: MergeError) {
  return err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : err.code === "github" ? 502 : 409;
}

async function findThread(env: Env, projectId: string, threadId: string, userId: string): Promise<string | null> {
  if (!(await findMembership(env, projectId, userId))) return null;
  const project = await getAgentByName(env.PROJECT_AGENT, projectId);
  return (await project.getThread(threadId)) ? threadId : null;
}

/** Null until the project first syncs; written by ProjectAgent, so a bad value only hides the list. */
function parseList<T>(schema: ZodType<T[]>, json: string | null): T[] | undefined {
  if (!json) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The stored list as the apps get it: threads waiting or at work in `live`, the replied ones apart (see
 * Project.replied), without those whose last change is now older than REPLIED_LIVE_DAYS.
 */
function splitLiveThreads(all: LiveThread[] | undefined): Pick<Project, "live" | "replied"> {
  if (!all) return {};
  const since = new Date(Date.now() - REPLIED_LIVE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return { live: all.filter((t) => t.state !== "replied"), replied: all.filter((t) => t.state === "replied" && t.updatedAt >= since) };
}

function toProject(row: {
  id: string;
  name: string;
  role: Project["role"];
  icon: string | null;
  color: string | null;
  createdAt: Date;
  pinnedAt: Date | null;
  categoryId: string | null;
  notify: ProjectNotify;
  activeCount: number;
  waitingCount: number;
  lastActivityAt: Date | null;
  liveThreads: string | null;
  openCards: string | null;
  organizationId: string | null;
  archivedAt: Date | null;
}): Project {
  const { activeCount, waitingCount, lastActivityAt, liveThreads, openCards, pinnedAt, icon, color, ...rest } = row;
  const cards = parseList(OpenCardRef.array(), openCards);
  return {
    ...rest,
    icon: ProjectIcon.nullable().catch(null).parse(icon),
    color: ProjectColor.nullable().catch(null).parse(color),
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    pinned: pinnedAt !== null,
    activity: { working: activeCount, waiting: waitingCount, ...(cards && { cards }) },
    ...splitLiveThreads(parseList(LiveThread.array(), liveThreads)),
    lastActivityAt: (lastActivityAt ?? row.createdAt).toISOString(),
  };
}

const emptyCost: ProjectCost = { monthMicros: 0, totalMicros: 0 };

/** This month's and all-time model cost of every project the user is in, keyed by project. */
async function projectCosts(d1: D1Database, userId: string) {
  const now = new Date();
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const { results } = await d1
    .prepare(
      `SELECT project_id AS projectId,
         COALESCE(SUM(CASE WHEN created_at >= ?2 THEN cost_micros END), 0) AS monthMicros,
         COALESCE(SUM(cost_micros), 0) AS totalMicros
       FROM usage_events
       WHERE project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1)
       GROUP BY project_id`,
    )
    .bind(userId, monthStart)
    .all<{ projectId: string; monthMicros: number; totalMicros: number }>();
  return new Map(
    results.map((r) => [r.projectId, { monthMicros: Number(r.monthMicros), totalMicros: Number(r.totalMicros) }]),
  );
}

/** The `conversation` query value: null for "chat", a thread id, or undefined when it is neither. */
function conversationParam(value: string | undefined): string | null | undefined {
  if (value === "chat") return null;
  return value !== undefined && ThreadId.safeParse(value).success ? value : undefined;
}

function canManage(role: ProjectRole) {
  return role === "owner" || role === "admin";
}

async function memberRole(env: Env, projectId: string, userId: string): Promise<ProjectRole | null> {
  const [row] = await createDb(env.DB)
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  return row?.role ?? null;
}

async function ownerCount(env: Env, projectId: string): Promise<number> {
  const rows = await createDb(env.DB)
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, "owner")));
  return rows.length;
}

async function readSettings(env: Env, projectId: string): Promise<ProjectSettings> {
  const [row] = await createDb(env.DB)
    .select({
      name: projects.name,
      icon: projects.icon,
      color: projects.color,
      provider: projects.llmProvider,
      model: projects.llmModel,
      keyId: projects.llmKeyId,
      taskTarget: projects.taskTarget,
      cloudCli: projects.cloudCli,
      cloudNetwork: projects.cloudNetwork,
      cloudEnv: projects.cloudEnv,
      permissionRules: projects.permissionRules,
      cliModels: projects.cliModels,
      visualCheck: projects.visualCheck,
      codeReview: projects.codeReview,
      checkModels: projects.checkModels,
      worktrees: projects.worktrees,
      folderQueue: projects.folderQueue,
      coordinator: projects.coordinator,
      upkeep: projects.upkeep,
      threadBudget: projects.threadBudget,
      goalBudget: projects.goalBudget,
      resumeAfterLimit: projects.resumeAfterLimit,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  return {
    ...row!,
    coordinator: await coordinatorSettings(env, projectId, row!.coordinator),
    upkeep: await upkeepSettings(env, projectId, row!.upkeep),
    provider: row!.provider as ProjectSettings["provider"],
    icon: ProjectIcon.nullable().catch(null).parse(row!.icon),
    color: ProjectColor.nullable().catch(null).parse(row!.color),
    taskTarget: TaskTarget.catch("auto").parse(row!.taskTarget),
    cloudCli: CloudCli.catch("opencode").parse(row!.cloudCli ?? "opencode"),
    cloudNetwork: parseCloudNetwork(row!.cloudNetwork),
    cloudEnv: parseCloudEnv(row!.cloudEnv),
    permissionRules: parsePermissionRules(row!.permissionRules),
    cliModels: parseCliModels(row!.cliModels),
    checkModels: parseCheckModels(row!.checkModels),
    threadBudget: parseBudget(row!.threadBudget),
    goalBudget: parseBudget(row!.goalBudget),
  };
}

/** The project's per-CLI defaults with `changes` applied; a CLI set to null and null is dropped. Null when none is left. */
function mergeCliModels(current: CliModelDefaults, changes: CliModelDefaults): string | null {
  const next: CliModelDefaults = { ...current };
  for (const [cli, value] of Object.entries(changes) as [keyof CliModelDefaults, CliModelDefaults[keyof CliModelDefaults]][]) {
    // A client that does not know accounts leaves the saved one as it is.
    const account = value?.account === undefined ? current[cli]?.account : value.account;
    // The same for the model that judges its commands.
    const reviewModel = value?.reviewModel === undefined ? current[cli]?.reviewModel : value.reviewModel;
    const merged = value && { model: value.model, effort: value.effort, ...(account && { account }), ...(reviewModel && { reviewModel }) };
    if (merged && (merged.model || merged.effort || merged.account || merged.reviewModel)) next[cli] = merged;
    else delete next[cli];
  }
  return Object.keys(next).length ? JSON.stringify(next) : null;
}

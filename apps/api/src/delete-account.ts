import { createDb, schema } from "@myrel/db";
import { getAgentByName } from "agents";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { beforeDeleteAccount, type LimitCheck } from "./extensions";
import { leaveOrganizationsForGood } from "./orgs/access";
import { deleteProject } from "./projects/delete";
import { deleteOwnerFiles } from "./skills/store";

const { projectMembers, projects, turnStats, usageEvents, user } = schema;

const SUCCESSION = { owner: 0, admin: 1, member: 2 } as const;

/**
 * Deletes a person's account, as the app stores require. Projects they own alone go with it
 * (through deleteProject, so files, artifacts and agents are wiped too); a shared project passes
 * to its next owner, else its oldest admin, else its oldest member. Their sessions, keys,
 * runners, memberships, notifications and push devices cascade from the user row. Usage rows
 * stay as the billing ledger but lose the person's id. A last server admin hands the role to the
 * oldest remaining account, so the server is never left without one.
 *
 * First a deployment's extension ends what it bills the person for (the hosted service cancels a
 * web subscription); when it cannot, nothing is deleted and the reason comes back.
 */
export async function deleteAccount(env: Env, userId: string): Promise<LimitCheck> {
  const ready = await beforeDeleteAccount(env, userId);
  if (!ready.ok) return ready;
  // Organizations first, so their projects already have their next owner when the loop below looks.
  await leaveOrganizationsForGood(env, userId, deleteProject);
  const db = createDb(env.DB);
  const mine = await db
    .select({ projectId: projectMembers.projectId, role: projectMembers.role })
    .from(projectMembers)
    .where(eq(projectMembers.userId, userId));

  for (const { projectId, role } of mine) {
    const others = await db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), ne(projectMembers.userId, userId)))
      .orderBy(asc(projectMembers.createdAt));
    if (role === "owner" && !others.some((m) => m.role === "owner")) {
      if (others.length === 0) {
        await deleteProject(env, projectId);
        continue;
      }
      const heir = [...others].sort((a, b) => SUCCESSION[a.role] - SUCCESSION[b.role])[0]!;
      await db
        .update(projectMembers)
        .set({ role: "owner" })
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, heir.userId)));
    }
  }

  // projects.created_by has no cascade: point the ones this person started at a current owner.
  const started = await db.select({ id: projects.id }).from(projects).where(eq(projects.createdBy, userId));
  for (const { id } of started) {
    const [owner] = await db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.role, "owner"), ne(projectMembers.userId, userId)))
      .orderBy(asc(projectMembers.createdAt))
      .limit(1);
    if (owner) await db.update(projects).set({ createdBy: owner.userId }).where(eq(projects.id, id));
    else await deleteProject(env, id);
  }

  const [me] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId));
  if (me?.role === "admin") {
    const admins = await db.select({ id: user.id }).from(user).where(and(eq(user.role, "admin"), ne(user.id, userId)));
    if (admins.length === 0) {
      const [next] = await db.select({ id: user.id }).from(user).where(ne(user.id, userId)).orderBy(asc(user.createdAt)).limit(1);
      if (next) await db.update(user).set({ role: "admin" }).where(eq(user.id, next.id));
    }
  }

  await deleteOwnerFiles(env, { userId }).catch((err) => console.error("account delete: skill files", userId, err));
  await db.batch([
    db.update(usageEvents).set({ userId: null }).where(eq(usageEvents.userId, userId)),
    db.update(turnStats).set({ userId: null }).where(eq(turnStats.userId, userId)),
    db.delete(user).where(eq(user.id, userId)),
  ]);
  // Connections the person still has open to shared projects end with the account.
  const shared = mine.length
    ? await db.select({ projectId: projects.id }).from(projects).where(inArray(projects.id, mine.map((m) => m.projectId)))
    : [];
  for (const { projectId } of shared) {
    await (await getAgentByName(env.PROJECT_AGENT, projectId))
      .disconnectUser(userId)
      .catch((err: unknown) => console.error("account delete: connections", projectId, err));
  }
  return { ok: true };
}

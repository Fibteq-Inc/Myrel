import { createDb, schema } from "@myrel/db";
import { mayShareThread, type SharedEntryDraft, type SharedThread, type SharePreview, ShareThreadInput, type ThreadShareLink } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { findMembership } from "./projects";

/** The entries with their authors' names as they are now, and without their account ids. */
async function named(env: Env, entries: SharedEntryDraft[]): Promise<SharedThread["entries"]> {
  const ids = [...new Set(entries.flatMap((e) => e.authorId ?? []))];
  const names = new Map<string, string>();
  // D1 takes at most 100 values in one statement.
  for (let i = 0; i < ids.length; i += 90) {
    const rows = await createDb(env.DB)
      .select({ id: schema.user.id, name: schema.user.name })
      .from(schema.user)
      .where(inArray(schema.user.id, ids.slice(i, i + 90)));
    for (const r of rows) names.set(r.id, r.name);
  }
  return entries.map(({ authorId, ...entry }) => ({ ...entry, name: authorId ? (names.get(authorId) ?? null) : null }));
}

/** The project's agent and the thread, for someone who may share it; else the refusal to send. */
async function sharer(c: Context<AppEnv>) {
  const projectId = c.req.param("id")!;
  const threadId = c.req.param("threadId")!;
  const me = c.get("user");
  const member = await findMembership(c.env, projectId, me.id);
  if (!member) return { refused: c.json({ error: "not_found" }, 404) };
  const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
  const thread = await project.getThread(threadId);
  if (!thread) return { refused: c.json({ error: "not_found" }, 404) };
  if (!mayShareThread(thread, me.id, member.role)) {
    return { refused: c.json({ error: "forbidden", message: "Only the person the thread works for, or a project owner or admin, can share it." }, 403) };
  }
  return { project, threadId, me };
}

/** Mounted at /api/projects/:id/threads/:threadId/share: the thread's read-only link, for those who may share it. */
export const threadShareRoutes = new Hono<AppEnv>()
  .use(requireUser)
  // The link as it is, to copy it again.
  .get("/", async (c) => {
    const s = await sharer(c);
    if (s.refused) return s.refused;
    const link = await s.project.shareLink(s.threadId);
    return link ? c.json(link satisfies ThreadShareLink) : c.json({ error: "not_found" }, 404);
  })
  .get("/preview", async (c) => {
    const s = await sharer(c);
    if (s.refused) return s.refused;
    const preview = await s.project.sharePreview(s.threadId);
    if (!preview) return c.json({ error: "not_found" }, 404);
    return c.json({ title: preview.title, upTo: preview.upTo, entries: await named(c.env, preview.entries) } satisfies SharePreview);
  })
  // Makes the link, or brings a shared thread's copy up to date under the same link.
  .put("/", async (c) => {
    const s = await sharer(c);
    if (s.refused) return s.refused;
    const input = ShareThreadInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const link = await s.project.shareThread(s.threadId, { id: s.me.id, name: s.me.name }, input.data.upTo);
    return link ? c.json(link satisfies ThreadShareLink) : c.json({ error: "not_found" }, 404);
  })
  .delete("/", async (c) => {
    const s = await sharer(c);
    if (s.refused) return s.refused;
    await s.project.unshareThread(s.threadId);
    return c.body(null, 204);
  });

/**
 * Mounted at /api/shared: what a thread's link shows, to anyone signed in who has it. Every link that
 * opens nothing (wrong, ended, its project archived or deleted) gives the same answer.
 */
export const sharedThreadRoutes = new Hono<AppEnv>().use(requireUser).get("/:token", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "private, no-store");
  const token = c.req.param("token");
  const [row] = await createDb(c.env.DB)
    .select({ projectId: schema.threadShares.projectId, threadId: schema.threadShares.threadId })
    .from(schema.threadShares)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.threadShares.projectId))
    .where(and(eq(schema.threadShares.token, token), isNull(schema.projects.archivedAt)));
  const shared = row && (await (await getAgentByName(c.env.PROJECT_AGENT, row.projectId)).sharedThread(row.threadId, token));
  if (!shared) return c.json({ error: "not_found", message: "This link does not work any more." }, 404);
  return c.json({ title: shared.title, updatedAt: shared.updatedAt, entries: await named(c.env, shared.entries) } satisfies SharedThread);
});

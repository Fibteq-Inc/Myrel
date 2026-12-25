import { createDb, schema } from "@myrel/db";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { ARCHIVED_MESSAGE } from "../agents/project-agent";
import { type AppEnv, requireUser } from "../middleware";
import { findMembership } from "../routes/projects";

/**
 * What stays open in an archived project besides reading: restoring or deleting it, a person's own
 * list settings, leaving, and reporting or blocking someone.
 */
const STILL_ALLOWED = [
  ["DELETE", /^$/],
  ["PUT", /^\/(archive|pin|category|notify)$/],
  ["DELETE", /^\/members\/[^/]+$/],
  ["POST", /^\/reports$/],
  ["*", /^\/blocks(\/|$)/],
] as const;

/**
 * An archived project is read-only: every other change under /api/projects/:id is refused here, in one
 * place, rather than in each route. What does not come over HTTP (the socket, routines, webhooks, the
 * agents) is stopped in the ProjectAgent and ThreadAgent.
 */
export const archivedReadOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD") return next();
  const id = c.req.param("id")!;
  const rest = new URL(c.req.url).pathname.split(`/projects/${encodeURIComponent(id)}`)[1] ?? "";
  if (STILL_ALLOWED.some(([method, path]) => (method === "*" || method === c.req.method) && path.test(rest))) return next();
  const [row] = await createDb(c.env.DB).select({ at: schema.projects.archivedAt }).from(schema.projects).where(eq(schema.projects.id, id));
  if (!row?.at) return next();
  // Only its members learn that it exists.
  return requireUser(c, async () => {
    const member = await findMembership(c.env, id, c.get("user").id);
    c.res = member ? c.json({ error: "archived", message: ARCHIVED_MESSAGE }, 409) : c.json({ error: "not_found" }, 404);
  });
});

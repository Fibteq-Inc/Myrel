import { type ProjectTour, StartTourInput, type StartTourResult } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { Hono } from "hono";
import { listProjectRepos } from "../github/store";
import { type AppEnv, requireUser } from "../middleware";
import { listWorkspaces } from "../runners";
import { findMembership } from "./projects";

const manages = (role: string) => role === "owner" || role === "admin";

/**
 * Mounted at /api/projects/:id/tour: the offer to get to know the project (protocol tour.ts). Only
 * owners and admins see and answer it, since it proposes the rules everyone's threads follow.
 */
export const tourRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const id = c.req.param("id")!;
    const userId = c.get("user").id;
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    const answer = (due: boolean) => c.json({ due } satisfies ProjectTour);
    if (!manages(project.role) || project.archivedAt) return answer(false);
    if (!(await (await getAgentByName(c.env.PROJECT_AGENT, id)).tourOpen())) return answer(false);
    // Something it could read: a repository, or a folder on the person's own computer, where their threads run.
    const [repos, folders] = await Promise.all([listProjectRepos(c.env.DB, id), listWorkspaces(c.env, id, userId)]);
    return answer(repos.length > 0 || folders.length > 0);
  })
  .post("/start", async (c) => {
    const id = c.req.param("id")!;
    const userId = c.get("user").id;
    const project = await findMembership(c.env, id, userId);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!manages(project.role)) return c.json({ error: "forbidden" }, 403);
    const input = StartTourInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const threadId = await (await getAgentByName(c.env.PROJECT_AGENT, id)).startTour(userId, input.data.language);
    if (!threadId) return c.json({ error: "not_found", message: "This offer was already answered." }, 404);
    return c.json({ threadId } satisfies StartTourResult);
  })
  .post("/dismiss", async (c) => {
    const id = c.req.param("id")!;
    const project = await findMembership(c.env, id, c.get("user").id);
    if (!project) return c.json({ error: "not_found" }, 404);
    if (!manages(project.role)) return c.json({ error: "forbidden" }, 403);
    await (await getAgentByName(c.env.PROJECT_AGENT, id)).dismissTour();
    return c.body(null, 204);
  });

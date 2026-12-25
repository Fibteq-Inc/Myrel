import { StartSuggestedInput, type StartSuggestedResult } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { findMembership } from "./projects";

/**
 * Mounted at /api/projects/:id/thread-suggestions: the answers to a card of suggested threads, named by
 * its message. Any member may start them, as any member may ask for work; each runs as their own ask.
 */
export const threadSuggestionRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .post("/:messageId/start", async (c) => {
    const projectId = c.req.param("id")!;
    const userId = c.get("user").id;
    if (!(await findMembership(c.env, projectId, userId))) return c.json({ error: "not_found" }, 404);
    const input = StartSuggestedInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
    // What starts is read from the card Myrel posted, never from the request.
    const threadIds = await project.startSuggested(c.req.param("messageId"), userId, input.data.threads);
    if (!threadIds) return c.json({ error: "not_found", message: "This card was already answered." }, 404);
    return c.json({ threadIds } satisfies StartSuggestedResult);
  })
  .post("/:messageId/dismiss", async (c) => {
    const projectId = c.req.param("id")!;
    if (!(await findMembership(c.env, projectId, c.get("user").id))) return c.json({ error: "not_found" }, 404);
    const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
    if (!(await project.dismissSuggested(c.req.param("messageId")))) return c.json({ error: "not_found" }, 404);
    return c.body(null, 204);
  });

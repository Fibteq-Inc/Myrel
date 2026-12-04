import { ConnectorInputAnswer } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { Hono } from "hono";
import { type AppEnv, requireUser } from "../middleware";
import { findMembership } from "./projects";

/**
 * Mounted at /api/projects/:id/threads/:threadId/connector-inputs: a person's answer to a connector's
 * question (MCP 2026-07-28 elicitation) from its card. The thread checks who may answer and the form's
 * values; the connector call waiting on it goes on with them.
 */
export const connectorInputRoutes = new Hono<AppEnv>().use(requireUser).post("/:cardId", async (c) => {
  const projectId = c.req.param("id")!;
  const threadId = c.req.param("threadId")!;
  const answer = ConnectorInputAnswer.safeParse(await c.req.json().catch(() => null));
  if (!answer.success) return c.json({ error: "invalid", message: "That is not an answer to this question." }, 400);
  const me = c.get("user");
  if (!(await findMembership(c.env, projectId, me.id))) return c.json({ error: "not_found" }, 404);
  const project = await getAgentByName(c.env.PROJECT_AGENT, projectId);
  if (!(await project.getThread(threadId))) return c.json({ error: "not_found" }, 404);
  const thread = await getAgentByName(c.env.THREAD_AGENT, threadId);
  const refused = await thread.connectorInputAnswer({ cardId: c.req.param("cardId"), answer: answer.data, by: { id: me.id, name: me.name } });
  if (refused) return c.json({ error: "refused", message: refused }, 409);
  return c.body(null, 204);
});

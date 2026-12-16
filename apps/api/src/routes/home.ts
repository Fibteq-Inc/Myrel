import { HomeAgentInput, type HomeCard, HomeCardPick, HomeForwardSend, HomePost, HomeSummarySettings, type HomeThreadPeek, HomeThreadPost, MessageId, SEARCH_MAX, SEARCH_MIN } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { type Context, Hono } from "hono";
import { homeAgentName } from "../home/scope";
import { orgRole } from "../orgs/access";
import { homeSettings, saveHomeAgent, saveHomeSummary } from "../home/settings";
import { type AppEnv, requireUser } from "../middleware";
import { blockedIds } from "../moderation";
import { findMembership, memberProjects } from "./projects";

/** An IANA time zone this runtime knows, so the hourly check can tell the person's local hour. */
function knownZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The home coordinator of the scope the apps' org switcher picked (home/scope.ts): `?org=<id>` for an
 * organization the person is in, else their own projects'. Null for an organization they are not in.
 */
async function homeOf(c: Context<AppEnv>) {
  const userId = c.get("user").id;
  const org = c.req.query("org");
  if (!org || org === "personal") return getAgentByName(c.env.HOME_AGENT, userId);
  if (!(await orgRole(c.env, org, userId))) return null;
  return getAgentByName(c.env.HOME_AGENT, homeAgentName(userId, org));
}

/** Projects whose open cards the home page asks for at once; each wakes that project's object. */
const CARD_PROJECTS = 20;

/**
 * Mounted at /api/home: the signed-in person's home coordinator (its chat, forward cards and settings)
 * and the cards waiting for them across their projects. The chat routes take `?org=` (homeOf).
 */
export const homeRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    const before = Number(c.req.query("before"));
    // `since`: down to that message, for a jump to one not loaded yet (the strip, search).
    const since = Number(c.req.query("since"));
    const { firstSeq, ...chat } = await home.chatTracked(
      Number.isInteger(before) && before > 0 ? before : undefined,
      Number.isInteger(since) && since > 0 ? since : undefined,
    );
    return c.json({ ...chat, before: firstSeq });
  })
  // The strip beside the home chat: the person's messages, loaded or not.
  .get("/outline", async (c) => {
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.outline());
  })
  // Search inside the home chat, loaded or not.
  .get("/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < SEARCH_MIN || q.length > SEARCH_MAX) return c.json({ error: "invalid_input" }, 400);
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.search(q));
  })
  .post("/messages", async (c) => {
    const input = HomePost.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    const posted = await home.post(input.data);
    if (!posted.ok) return c.json({ error: "cannot_send", message: posted.error }, 409);
    return c.json(posted.chat);
  })
  .post("/retry", async (c) => {
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.retryTurn());
  })
  .post("/ask-server", async (c) => {
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.askServer());
  })
  .post("/forwards/:messageId/send", async (c) => {
    const id = MessageId.safeParse(c.req.param("messageId"));
    const input = HomeForwardSend.safeParse(await c.req.json().catch(() => ({})));
    if (!id.success || !input.success) return c.json({ error: "invalid_input" }, 400);
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    const sent = await home.sendForward(id.data, input.data);
    if (!sent.ok) return c.json({ error: "cannot_send", message: sent.error }, 409);
    return c.json(sent.chat);
  })
  .post("/forwards/:messageId/dismiss", async (c) => {
    const id = MessageId.safeParse(c.req.param("messageId"));
    if (!id.success) return c.json({ error: "invalid_input" }, 400);
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.dismissForward(id.data));
  })
  .post("/summary", async (c) => {
    const home = await homeOf(c);
    if (!home) return c.json({ error: "not_found" }, 404);
    return c.json(await home.writeSummary());
  })
  // Cards waiting for people in the person's projects, oldest first. Only projects that say a card waits
  // are asked (one that has not said yet: when something in it waits on people), so the others stay asleep.
  .get("/cards", async (c) => {
    const userId = c.get("user").id;
    const projects = (await memberProjects(c.env, userId)).filter((p) => (p.activity?.cards?.length ?? p.activity?.waiting ?? 0) > 0).slice(0, CARD_PROJECTS);
    const lists = await Promise.all(
      projects.map(async (p) => {
        try {
          const cards = await (await getAgentByName(c.env.PROJECT_AGENT, p.id)).homeCards();
          return cards.map((card): HomeCard => ({ ...card, projectId: p.id, projectName: p.name }));
        } catch (err) {
          console.error("home cards", p.id, err);
          return [];
        }
      }),
    );
    const cards = lists.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return c.json({ cards });
  })
  .post("/cards/pick", async (c) => {
    const input = HomeCardPick.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const userId = c.get("user").id;
    if (!(await findMembership(c.env, input.data.projectId, userId))) return c.json({ error: "not_found" }, 404);
    const { projectId, ...pick } = input.data;
    const done = await (await getAgentByName(c.env.PROJECT_AGENT, projectId)).pickFromHome(userId, pick);
    if (!done.ok) return c.json({ error: "cannot_pick", message: done.error }, 409);
    return c.json({ ok: true });
  })
  // One thread as the home page previews it (on hover, and in its quick window). Wakes only its project.
  .get("/threads/:projectId/:threadId", async (c) => {
    const projectId = c.req.param("projectId");
    const userId = c.get("user").id;
    const [project, blocked] = await Promise.all([findMembership(c.env, projectId, userId), blockedIds(c.env, userId)]);
    if (!project) return c.json({ error: "not_found" }, 404);
    const peek = await (await getAgentByName(c.env.PROJECT_AGENT, projectId)).homePeek(c.req.param("threadId"), [...blocked]);
    if (!peek) return c.json({ error: "not_found" }, 404);
    const cards = peek.cards.map((card): HomeCard => ({ ...card, projectId, projectName: project.name }));
    return c.json({ ...peek, projectId, cards } satisfies HomeThreadPeek);
  })
  // The person's message to a thread from its quick window: theirs, as if written in the thread. Unlike a
  // tagged message in the home chat, it leaves nothing in the home chat and no answer comes back there.
  .post("/threads/:projectId/:threadId/messages", async (c) => {
    const input = HomeThreadPost.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const projectId = c.req.param("projectId");
    const userId = c.get("user").id;
    if (!(await findMembership(c.env, projectId, userId))) return c.json({ error: "not_found" }, 404);
    const agent = await getAgentByName(c.env.PROJECT_AGENT, projectId);
    const sent = await agent.postFromHome(userId, input.data.body, c.req.param("threadId"), [], false);
    if ("error" in sent) return c.json({ error: "not_found", message: sent.error }, 404);
    return c.json({ ok: true });
  })
  .get("/settings", async (c) => c.json(await homeSettings(c.env, c.get("user").id)))
  .put("/settings/agent", async (c) => {
    const input = HomeAgentInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const userId = c.get("user").id;
    const saved = await saveHomeAgent(c.env, userId, input.data);
    if (!saved.ok) return c.json({ error: "invalid_input", message: saved.error }, 400);
    // A question waiting for the old computer gets another look with the new setting.
    await (await homeOf(c))?.retryTurn();
    return c.json(await homeSettings(c.env, userId));
  })
  .put("/settings/summary", async (c) => {
    const input = HomeSummarySettings.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    if (!knownZone(input.data.timezone)) return c.json({ error: "invalid_input", message: "Unknown time zone." }, 400);
    const userId = c.get("user").id;
    await saveHomeSummary(c.env, userId, input.data);
    await (await getAgentByName(c.env.HOME_AGENT, userId)).summaryChanged();
    return c.json(await homeSettings(c.env, userId));
  });

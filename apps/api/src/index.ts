import { API_VERSION, ProjectId, type ServerInfo, ThreadId } from "@myrel/protocol";
import { getAgentByName } from "agents";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { matchedRoutes } from "hono/route";
import { cors } from "hono/cors";
import { createAuth } from "./auth";
import { BOOKMARK_HEADER, withD1Session } from "./d1-session";
import { authLimit } from "./auth-limit";
import { CAPTCHA_HEADER, captchaConfig } from "./captcha";
import { needsVerifiedAddress, TWO_FACTOR_HEADERS } from "./two-factor";
import { legalLinks, sellsPlans } from "./extensions";
import { signUpEnabled } from "./instance";
import { verificationRequired } from "./verification";
import type { AppEnv } from "./middleware";
import { trustedOrigins } from "./origins";
import { accountRoutes } from "./routes/account";
import { orgRoutes } from "./routes/orgs";
import { homeAgentName } from "./home/scope";
import { adminRoutes } from "./routes/admin";
import { fileLinkRoutes, knowledgeRoutes } from "./routes/knowledge";
import { githubRoutes } from "./routes/github";
import { archivedReadOnly } from "./projects/archive";
import { artifactRoutes } from "./routes/artifacts";
import { projectCategoryRoutes } from "./routes/project-categories";
import { projectRoutes } from "./routes/projects";
import { usageRoutes } from "./routes/usage";
import { startTurnHistory } from "./projects/turn-history";
import { runnerDeviceRoutes, runnerRoutes } from "./routes/runners";
import { notificationRoutes } from "./routes/notifications";
import { routineRoutes } from "./routes/routines";
import { homeRoutes } from "./routes/home";
import { blockRoutes, reportRoutes } from "./routes/moderation";
import { accountConnectorRoutes, connectorCatalogRoutes, connectorOAuthRoutes, projectConnectorRoutes } from "./routes/connectors";
import { syncCatalog } from "./connectors/catalog";
import { renewExpiringConnectors } from "./connectors/oauth";
import { personalInProjectRoutes } from "./routes/personal-in-project";
import { connectorSuggestionRoutes } from "./routes/connector-suggestions";
import { cliSessionRoutes } from "./routes/cli-sessions";
import { threadSuggestionRoutes } from "./routes/thread-suggestions";
import { sharedThreadRoutes, threadShareRoutes } from "./routes/thread-share";
import { tourRoutes } from "./routes/tour";
import { visualCheckRoutes } from "./routes/visual-checks";
import { connectorInputRoutes } from "./routes/connector-inputs";
import { researchRoutes } from "./routes/research";
import { accountSkillRoutes, projectSkillRoutes } from "./routes/skills";
import { sshRoutes } from "./routes/ssh";
import { streamSkillBundle } from "./skills/store";
import { gatewayError, proxyMcp, signedOutMessage } from "./connectors/gateway";
import { toolGuard } from "./connectors/store";
import { projectTaskModel } from "./keys";
import { pruneErrors, reportError } from "./errors";
import { DEFAULT_PRICES, mcpStatus, messagesBaseUrl, modelCallAllowed, parsePrices, proxyModel } from "./llm";

export { HomeAgent } from "./agents/home-agent";
export { ProjectAgent } from "./agents/project-agent";
export { RunnerAgent } from "./agents/runner-agent";
export { ThreadAgent } from "./agents/thread-agent";
export { Sandbox } from "./sandbox/sandbox";
export { SandboxEgress } from "./sandbox/egress";

const app = new Hono<AppEnv>()
  .basePath("/api")
  // Cross-origin clients (desktop app, a web UI on another domain) use bearer tokens.
  .use("*", (c, next) =>
    cors({
      origin: trustedOrigins(c.env),
      credentials: true,
      allowHeaders: [
        "authorization",
        "content-type",
        BOOKMARK_HEADER,
        CAPTCHA_HEADER,
        TWO_FACTOR_HEADERS.cookieless,
        TWO_FACTOR_HEADERS.challenge,
        TWO_FACTOR_HEADERS.trustDevice,
      ],
      exposeHeaders: ["set-auth-token", BOOKMARK_HEADER, TWO_FACTOR_HEADERS.setChallenge, TWO_FACTOR_HEADERS.setTrustDevice],
    })(c, next),
  )
  .get("/health", (c) => c.json({ ok: true }))
  // Lets desktop and mobile apps check that an address is a Myrel server they can talk to.
  .get("/info", async (c) =>
    c.json({
      app: "myrel",
      apiVersion: API_VERSION,
      name: c.env.INSTANCE_NAME || "Myrel",
      auth: {
        emailPassword: true,
        signUp: await signUpEnabled(c.env),
        emailVerification: verificationRequired(c.env),
        captcha: captchaConfig(c.env),
        passwordReset: verificationRequired(c.env),
        twoFactor: true,
        passkey: true,
      },
      billing: sellsPlans(),
      legal: legalLinks(c.env, new URL(c.req.url).origin),
    } satisfies ServerInfo),
  )
  .use("/auth/*", authLimit)
  .use("/auth/*", needsVerifiedAddress)
  .on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env, new URL(c.req.url).origin).handler(c.req.raw))
  // MCP endpoint of a thread whose agent is the person's Claude Code (thread engine "harness"). No user
  // session: the bearer token is the one the thread gave that agent turn. Stateless JSON, so no SSE stream.
  .on(["GET", "DELETE"], "/agent-mcp/:threadId", (c) => c.body(null, 405))
  .post("/agent-mcp/:threadId", async (c) => {
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const threadId = ThreadId.safeParse(c.req.param("threadId"));
    if (!token || !threadId.success) return c.json({ error: "unauthorized" }, 401);
    const body: unknown = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    const thread = await getAgentByName(c.env.THREAD_AGENT, threadId.data);
    const result = await thread.agentMcp(token, body);
    if (!result.ok) return c.json({ error: "unauthorized" }, 401);
    return result.answer === null ? c.body(null, 202) : c.json(result.answer, mcpStatus(result.answer));
  })
  // MCP endpoint of the coordinator while it works with a member's CLI (ProjectSettings.coordinator): the
  // bearer token is the one the project gave that coordinator turn, which opens only its tools.
  .on(["GET", "DELETE"], "/coordinator-mcp/:projectId", (c) => c.body(null, 405))
  .post("/coordinator-mcp/:projectId", async (c) => {
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const projectId = ProjectId.safeParse(c.req.param("projectId"));
    if (!token || !projectId.success) return c.json({ error: "unauthorized" }, 401);
    const body: unknown = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    const project = await getAgentByName(c.env.PROJECT_AGENT, projectId.data);
    const result = await project.coordinatorMcp(token, body);
    if (!result.ok) return c.json({ error: "unauthorized" }, 401);
    return result.answer === null ? c.body(null, 202) : c.json(result.answer, mcpStatus(result.answer));
  })
  // MCP endpoint of a person's home coordinator while it works with their CLI: the bearer token is the
  // one its turn got, which opens only that turn's tools.
  // An organization's home coordinator (home/scope.ts) adds its id: /home-mcp/<userId>/<organizationId>.
  .on(["GET", "DELETE"], "/home-mcp/:userId/:orgId?", (c) => c.body(null, 405))
  .post("/home-mcp/:userId/:orgId?", async (c) => {
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const { userId, orgId } = c.req.param();
    const ids = /^[\w-]{1,100}$/;
    if (!token || !ids.test(userId) || (orgId !== undefined && !ids.test(orgId))) return c.json({ error: "unauthorized" }, 401);
    const body: unknown = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    const home = await getAgentByName(c.env.HOME_AGENT, homeAgentName(userId, orgId ?? null));
    const result = await home.homeMcp(token, body);
    if (!result.ok) return c.json({ error: "unauthorized" }, 401);
    return result.answer === null ? c.body(null, 202) : c.json(result.answer, mcpStatus(result.answer));
  })
  // A remote connector (MCP server) of the thread's agent, through Myrel: the turn's token in, the
  // connector's own credentials added here. Streams the server's answer (JSON or SSE) back as is.
  .on(["GET", "POST", "DELETE"], "/agent-mcp/:threadId/c/:name", async (c) => {
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const threadId = ThreadId.safeParse(c.req.param("threadId"));
    if (!token || !threadId.success) return c.json({ error: "unauthorized" }, 401);
    const thread = await getAgentByName(c.env.THREAD_AGENT, threadId.data);
    const target = await thread.connectorTarget(token, c.req.param("name"));
    // A JSON-RPC error the agent can read, not a 401 its CLI would answer with a sign-in of its own.
    if (!target.ok && target.error === "signed_out") return gatewayError(signedOutMessage(target.title), -32001);
    if (!target.ok) return c.json({ error: target.error }, target.error === "unauthorized" ? 401 : 404);
    const name = c.req.param("name");
    return proxyMcp(
      c.req.raw,
      target,
      fetch,
      // A tool's answer is outside text: the thread is marked before it reaches the agent (agents/external.ts).
      () => thread.markExternal(`connector:${target.title}`),
      // A refused token is renewed (or the person asked to sign in again) and the call sent once more.
      (sent, again) => thread.connectorRefused(token, name, sent, again),
      // A connector's question (MCP 2026-07-28) goes to the person as a card; the call waits for the answer.
      (params) => thread.connectorInput(token, name, params),
      // Tools new or changed since approval, or that look like prompt injection, wait for a person (connectors/pins.ts).
      toolGuard(c.env, target),
      // In a thread that read outside text, a tool set to ask waits for a person's OK on a card.
      // A tool set to "auto" goes directly; one allowed for the rest of the thread too, while it is the version it was.
      (tool, args) => thread.connectorApproval(token, name, tool, args, target.pinning.pins && Object.hasOwn(target.pinning.pins, tool) ? target.pinning.pins[tool] : undefined),
    );
  })
  // The model of a cloud turn's harness, through Myrel: the turn's token in, the project's key added
  // here, and each call's cost counted on the turn (see proxyModel).
  .all("/agent-mcp/:threadId/model/*", async (c) => {
    // OpenCode sends the turn's token where the provider expects its key: a bearer token, or Anthropic's x-api-key.
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? c.req.header("x-api-key");
    const threadId = ThreadId.safeParse(c.req.param("threadId"));
    if (!token || !threadId.success) return c.json({ error: "unauthorized" }, 401);
    const thread = await getAgentByName(c.env.THREAD_AGENT, threadId.data);
    const caller = await thread.modelCaller(token);
    if (!caller) return c.json({ error: "unauthorized" }, 401);
    const model = await projectTaskModel(c.env, caller.projectId);
    if (!model.ok || !model.model.baseUrl) return c.json({ error: { message: model.ok ? "The project's model has no address" : model.reason } }, 502);
    const rest = new URL(c.req.url).pathname.split("/model/").slice(1).join("/model/");
    // Claude Code speaks Anthropic's Messages API: an OpenAI-compatible provider that serves it too
    // (Fireworks) takes those calls at its own Messages address, with the same key and model.
    const messages = rest.startsWith("v1/messages") ? messagesBaseUrl(model.model) : null;
    const kind = messages ? "anthropic" : model.model.kind;
    if (!modelCallAllowed(kind, c.req.method, rest)) return c.json({ error: { message: "Only model calls go through here." } }, 403);
    // Fireworks has no token counting there; Claude Code estimates instead.
    if (messages && rest === "v1/messages/count_tokens") {
      return c.json({ type: "error", error: { type: "not_found_error", message: "Token counting is not available for this model." } }, 404);
    }
    const url = `${(messages ?? model.model.baseUrl).replace(/\/+$/, "")}/${rest}`;
    return proxyModel(
      c.req.raw,
      {
        url,
        apiKey: model.apiKey,
        kind,
        model: model.model.id,
        prices: { ...DEFAULT_PRICES, ...parsePrices(c.env.LLM_PRICES) },
        // Fireworks caches prompts per replica, Messages calls included (see ChatRequest.cacheKey).
        ...(model.model.kind === "openai" && { cacheKey: threadId.data }),
      },
      (call) => thread.modelCall(caller.taskId, call),
      (p) => c.executionCtx.waitUntil(p),
    );
  })
  // The skills of the running turn (see turnSkills), for the sandbox or the runner to put next to the agent.
  .get("/agent-mcp/:threadId/skills", async (c) => {
    const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const threadId = ThreadId.safeParse(c.req.param("threadId"));
    if (!token || !threadId.success) return c.json({ error: "unauthorized" }, 401);
    const thread = await getAgentByName(c.env.THREAD_AGENT, threadId.data);
    const given = await thread.givenSkills(token);
    if (!given) return c.json({ error: "unauthorized" }, 401);
    return new Response(streamSkillBundle(c.env, given), { headers: { "content-type": "application/json" } });
  })
  .route("/file-links", fileLinkRoutes)
  .route("/connectors/oauth", connectorOAuthRoutes)
  .route("/connectors/catalog", connectorCatalogRoutes)
  .use("/account/step-up", authLimit)
  .route("/account/connectors", accountConnectorRoutes)
  .route("/account/skills", accountSkillRoutes)
  .route("/account", accountRoutes)
  .route("/orgs", orgRoutes)
  .route("/admin", adminRoutes)
  .use("/projects/:id/*", archivedReadOnly)
  .route("/projects/:id/artifacts", artifactRoutes)
  .route("/projects/:projectId/routines", routineRoutes)
  .route("/projects/:id/connectors", projectConnectorRoutes)
  .route("/projects/:id/skills", projectSkillRoutes)
  .route("/projects/:id/ssh", sshRoutes)
  .route("/projects/:id/reports", reportRoutes)
  .route("/projects/:id/blocks", blockRoutes)
  .route("/projects/:id/personal", personalInProjectRoutes)
  .route("/projects/:id/threads/:threadId/connector-suggestions", connectorSuggestionRoutes)
  .route("/projects/:id/threads/:threadId/share", threadShareRoutes)
  .route("/shared", sharedThreadRoutes)
  .route("/projects/:id/threads/:threadId/visual-checks", visualCheckRoutes)
  .route("/projects/:id/threads/:threadId/connector-inputs", connectorInputRoutes)
  .route("/projects/:id/research", researchRoutes)
  .route("/projects/:id/thread-suggestions", threadSuggestionRoutes)
  .route("/projects/:id/cli-sessions", cliSessionRoutes)
  .route("/projects/:id/tour", tourRoutes)
  .route("/projects", projectRoutes)
  // Shares the /projects base, whose auth middleware (in projectRoutes) also covers these routes.
  .route("/projects", knowledgeRoutes)
  .route("/project-categories", projectCategoryRoutes)
  .route("/usage", usageRoutes)
  .route("/github", githubRoutes)
  .use("/runner/pair", authLimit)
  .route("/runner", runnerDeviceRoutes)
  .route("/runners", runnerRoutes)
  .route("/notifications", notificationRoutes)
  .route("/home", homeRoutes)
  .notFound((c) => c.json({ error: "not_found" }, 404))
  // An uncaught failure answers 500 as before, and is counted for admins under its route.
  .onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    // The route's pattern, not its path, so /projects/a and /projects/b fall in one group.
    const routes = matchedRoutes(c);
    const route = routes.findLast((r) => r.method !== "ALL") ?? routes.at(-1);
    c.executionCtx.waitUntil(reportError(c.env, "api", `${c.req.method} ${route?.path ?? "?"}`, err));
    return c.text("Internal Server Error", 500);
  });

export type AppType = typeof app;

async function serveBuiltAsset(request: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  if (!res.headers.get("content-type")?.startsWith("text/html")) return res;
  return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
}

// Built files are hashed; one missing from this deploy (a tab opened before it) gets a 404, not the
// app's index.html, so the browser fails the import and the page can reload itself.
const root = new Hono<AppEnv>().get("/assets/*", (c) => serveBuiltAsset(c.req.raw, c.env)).route("/", app);

/**
 * Cron triggers (wrangler.jsonc): every hour, copy what changed in the MCP Registry to the connector
 * catalog. Awaited rather than left to waitUntil, so the run gets the cron's full time; one that
 * still stops early continues from its saved page next hour.
 */
async function scheduled(_controller: ScheduledController, env: Env) {
  try {
    const r = await syncCatalog(env);
    console.log(`connector catalog: read ${r.read}, kept ${r.kept}`);
  } catch (err) {
    await reportError(env, "cron", "connector catalog sync", err);
  }
  // OAuth connectors renewed ahead of expiry: turns start with a fresh token, idle sign-ins stay alive.
  await renewExpiringConnectors(env)
    .then((r) => console.log(`connector sign-ins: renewed ${r.renewed}, failed ${r.failed}`))
    .catch((err) => reportError(env, "cron", "connector sign-in renewal", err));
  await pruneErrors(env).catch((err) => console.error("pruning errors failed", err));
  await startTurnHistory(env).catch((err) => reportError(env, "cron", "turn history", err));
}

export default {
  fetch: withD1Session(root.fetch),
  scheduled,
} satisfies ExportedHandler<Env>;

import { createDb, schema } from "@myrel/db";
import { createId, CreateApiKeyInput, type Invite, type Me, ProviderId, type ProviderInfo, SetCheckModelsInput, SetReviewModelsInput, TipId, ClientErrorInput } from "@myrel/protocol";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { createAuth, firstPasswordKey } from "../auth";
import { encryptSecret, keyHint } from "../crypto";
import { deleteAccount } from "../delete-account";
import { toApiKey } from "../keys";
import { PROVIDERS, serverProviderId } from "../llm";
import { type AppEnv, requireUser } from "../middleware";
import { stepUp } from "../step-up";
import { UNVERIFIED_MESSAGE } from "../verification";
import { recordError } from "../errors";
import { parseCheckModels } from "../checks/visual";
import { parseReviewModels } from "../task-model";
import { MANAGED_BY_ORG, projectOrganization } from "../orgs/access";

const { apiKeys, projectInvites, projectMembers, projects, user } = schema;

/** The signed-in user (mounted at /api/account): profile, model providers and keys, invitations. */
export const accountRoutes = new Hono<AppEnv>()
  .use(requireUser)
  // Proves it is still the person before a step that lets their computer run code (see step-up.ts).
  .post("/step-up", stepUp)
  .get("/", async (c) => {
    const { id, name, email, role } = c.get("user");
    const [row] = await createDb(c.env.DB)
      .select({ onboardedAt: user.onboardedAt, tipsSeen: user.tipsSeen, checkModels: user.checkModels, reviewModels: user.reviewModels })
      .from(user)
      .where(eq(user.id, id));
    return c.json({
      user: {
        id,
        name,
        email,
        role,
        onboarded: !!row?.onboardedAt,
        tips: row?.tipsSeen ?? [],
        checkModels: parseCheckModels(row?.checkModels),
        reviewModels: parseReviewModels(row?.reviewModels),
      } satisfies Me,
    });
  })
  // The CLIs that may judge the visual checks of this person's projects that list none (see CheckModels).
  .put("/check-models", async (c) => {
    const input = SetCheckModelsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { checkModels } = input.data;
    await createDb(c.env.DB)
      .update(user)
      .set({ checkModels: Object.keys(checkModels).length ? JSON.stringify(checkModels) : null })
      .where(eq(user.id, c.get("user").id));
    return c.json({ checkModels });
  })
  // The models that judge CLIs' commands at auto access in this person's projects that pick none (see ReviewModels).
  .put("/review-models", async (c) => {
    const input = SetReviewModelsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const { reviewModels } = input.data;
    await createDb(c.env.DB)
      .update(user)
      .set({ reviewModels: Object.keys(reviewModels).length ? JSON.stringify(reviewModels) : null })
      .where(eq(user.id, c.get("user").id));
    return c.json({ reviewModels });
  })
  // The "Get started" list is done or hidden, for this account on every device.
  .post("/onboarded", async (c) => {
    await createDb(c.env.DB)
      .update(user)
      .set({ onboardedAt: new Date() })
      .where(and(eq(user.id, c.get("user").id), isNull(user.onboardedAt)));
    return c.body(null, 204);
  })
  // A one-time tip was seen or closed, for this account on every device.
  .post("/tips/:tip", async (c) => {
    const tip = TipId.safeParse(c.req.param("tip"));
    if (!tip.success) return c.json({ error: "unknown_tip" }, 404);
    const db = createDb(c.env.DB);
    const id = c.get("user").id;
    const [row] = await db.select({ tipsSeen: user.tipsSeen }).from(user).where(eq(user.id, id));
    const seen = row?.tipsSeen ?? [];
    if (!seen.includes(tip.data)) await db.update(user).set({ tipsSeen: [...seen, tip.data] }).where(eq(user.id, id));
    return c.body(null, 204);
  })
  // An app's own failure, counted with the server's for admins (see recordError).
  .post("/client-errors", async (c) => {
    const input = ClientErrorInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input" }, 400);
    const { platform, where, name, message, stack, version } = input.data;
    const error = Object.assign(new Error(message), { name, stack: stack && version ? `app ${version}\n${stack}` : stack });
    c.executionCtx.waitUntil(recordError(c.env, platform, where, error));
    return c.body(null, 204);
  })
  // Where a first email verification leads (see firstVerification in auth.ts): on to the page that
  // sets a new password, with the link made for it. Anyone else goes home.
  .get("/first-password", async (c) => {
    const ctx = await createAuth(c.env).$context;
    const key = firstPasswordKey(c.get("user").id);
    const row = await ctx.internalAdapter.findVerificationValue(key);
    if (!row || row.expiresAt < new Date()) return c.redirect("/");
    await ctx.internalAdapter.deleteVerificationByIdentifier(key);
    return c.redirect(`/reset-password?first=1&token=${encodeURIComponent(row.value)}`);
  })
  .delete("/", async (c) => {
    const done = await deleteAccount(c.env, c.get("user").id);
    // Kept, for example because a subscription could not be cancelled yet: the person tries again.
    if (!done.ok) return c.json({ error: "not_deleted", message: done.reason }, 503);
    return c.body(null, 204);
  })

  // ---- Model providers and keys ----

  .get("/providers", async (c) => {
    const instanceKeys = await createDb(c.env.DB)
      .select({ provider: apiKeys.provider })
      .from(apiKeys)
      .where(isNull(apiKeys.ownerId));
    const providers: ProviderInfo[] = ProviderId.options.map((id) => {
      const def = PROVIDERS[id];
      return {
        id,
        name: PROVIDER_NAMES[id],
        defaultModel: id === serverProviderId(c.env) && c.env.LLM_MODEL ? c.env.LLM_MODEL : def.defaultModel,
        serverKey: Boolean(c.env[def.keyVar]) || instanceKeys.some((k) => k.provider === id),
      };
    });
    return c.json({ providers, serverDefault: serverProviderId(c.env) });
  })
  .get("/keys", async (c) => {
    const rows = await createDb(c.env.DB)
      .select()
      .from(apiKeys)
      .where(or(eq(apiKeys.ownerId, c.get("user").id), isNull(apiKeys.ownerId)))
      .orderBy(desc(apiKeys.createdAt));
    return c.json({ keys: rows.map(toApiKey) });
  })
  .post("/keys", async (c) => {
    const input = CreateApiKeyInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_input", issues: input.error.issues }, 400);
    const me = c.get("user");
    if (input.data.scope === "instance" && me.role !== "admin") return c.json({ error: "forbidden" }, 403);

    const id = createId("apiKey");
    const createdAt = new Date();
    const row = {
      id,
      ownerId: input.data.scope === "instance" ? null : me.id,
      provider: input.data.provider,
      label: input.data.label,
      secret: await encryptSecret(c.env, input.data.key, id),
      hint: keyHint(input.data.key),
      createdAt,
      updatedAt: createdAt,
    };
    await createDb(c.env.DB).insert(apiKeys).values(row);
    return c.json({ key: toApiKey(row) }, 201);
  })
  .delete("/keys/:id", async (c) => {
    const me = c.get("user");
    const db = createDb(c.env.DB);
    const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, c.req.param("id")));
    const mayDelete = key && (key.ownerId ? key.ownerId === me.id : me.role === "admin");
    if (!mayDelete) return c.json({ error: "not_found" }, 404);
    await db.batch([
      db.update(projects).set({ llmKeyId: null }).where(eq(projects.llmKeyId, key.id)),
      db.delete(apiKeys).where(eq(apiKeys.id, key.id)),
    ]);
    return c.body(null, 204);
  })

  // ---- Invitations addressed to me ----

  .get("/invites", async (c) => {
    // An invitation is for whoever owns the address, which an unverified account has not shown.
    if (!c.get("user").verified) return c.json({ invites: [] });
    const rows = await createDb(c.env.DB)
      .select({
        id: projectInvites.id,
        projectId: projectInvites.projectId,
        projectName: projects.name,
        email: projectInvites.email,
        role: projectInvites.role,
        invitedBy: user.name,
        createdAt: projectInvites.createdAt,
      })
      .from(projectInvites)
      .innerJoin(projects, eq(projects.id, projectInvites.projectId))
      .innerJoin(user, eq(user.id, projectInvites.invitedBy))
      .where(eq(projectInvites.email, c.get("user").email.toLowerCase()))
      .orderBy(desc(projectInvites.createdAt));
    return c.json({ invites: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }) satisfies Invite) });
  })
  .post("/invites/:id/accept", async (c) => {
    const me = c.get("user");
    if (!me.verified) return c.json({ error: "email_not_verified", message: UNVERIFIED_MESSAGE }, 403);
    const db = createDb(c.env.DB);
    const invite = await myInvite(c.env, c.req.param("id"), me.email);
    if (!invite) return c.json({ error: "not_found" }, 404);
    // A project that went to an organization since the invitation takes only the organization's members.
    if (await projectOrganization(c.env, invite.projectId)) {
      await db.delete(projectInvites).where(eq(projectInvites.id, invite.id));
      return c.json(MANAGED_BY_ORG, 409);
    }
    await db.batch([
      db
        .insert(projectMembers)
        .values({ projectId: invite.projectId, userId: me.id, role: invite.role })
        .onConflictDoNothing(),
      db.delete(projectInvites).where(eq(projectInvites.id, invite.id)),
    ]);
    return c.json({ projectId: invite.projectId });
  })
  .delete("/invites/:id", async (c) => {
    const invite = await myInvite(c.env, c.req.param("id"), c.get("user").email);
    if (!invite) return c.json({ error: "not_found" }, 404);
    await createDb(c.env.DB).delete(projectInvites).where(eq(projectInvites.id, invite.id));
    return c.body(null, 204);
  });

const PROVIDER_NAMES: Record<ProviderId, string> = {
  fireworks: "Fireworks AI",
  anthropic: "Anthropic",
  openai: "OpenAI",
};

async function myInvite(env: Env, id: string, email: string) {
  const [invite] = await createDb(env.DB)
    .select()
    .from(projectInvites)
    .where(and(eq(projectInvites.id, id), eq(projectInvites.email, email.toLowerCase())));
  return invite ?? null;
}

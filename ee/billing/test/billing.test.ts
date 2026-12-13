import type { BillingGift, BillingSummary, Project } from "@myrel/protocol";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { billingExtensions } from "../src/limits";
import { freeSpendMicros } from "../src/store";
import { eventUserIds, type RevenueCatSubscription, storeSubscriptions } from "../src/revenuecat";
import { encodeForm, hmacHex, verifyWebhook } from "../src/stripe";

const BASE = "http://myrel.test";
/** The test bindings, typed as the Worker's own. */
const workerEnv = env as unknown as Env;

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`${BASE}${path}`, { ...init, headers }));
}

async function signUp(email = `u${crypto.randomUUID()}@example.com`) {
  const res = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password: "correct-horse-battery", name: "Test", acceptTerms: true }),
  });
  const token = res.headers.get("set-auth-token")!;
  const me = (await (await api("/api/auth/get-session", { token })).json()) as { user: { id: string } };
  return { token, email, userId: me.user.id };
}

const createProject = (token: string, name = "P") => api("/api/projects", { method: "POST", token, body: JSON.stringify({ name }) });

async function webhook(event: unknown, secret = "whsec_test") {
  const payload = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const signature = await hmacHex(secret, `${t}.${payload}`);
  return api("/api/billing/webhook", { method: "POST", body: payload, headers: { "stripe-signature": `t=${t},v1=${signature}` } });
}

function subscriptionEvent(userId: string, lookupKey: string, status = "active", extra: Record<string, unknown> = {}) {
  return {
    id: `evt_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    data: {
      object: {
        id: `sub_${userId}`,
        customer: `cus_${userId}`,
        status,
        cancel_at_period_end: false,
        trial_end: null,
        metadata: { user_id: userId },
        items: {
          data: [
            {
              id: "si_1",
              quantity: 1,
              current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
              price: { id: "price_1", lookup_key: lookupKey, recurring: { interval: "month" } },
            },
          ],
        },
        ...extra,
      },
    },
  };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("hosted billing", () => {
  it("tells clients this server sells plans and which terms sign-up accepts", async () => {
    expect(await (await api("/api/info")).json()).toMatchObject({
      billing: true,
      legal: { terms: `${BASE}/terms/`, privacy: `${BASE}/privacy/`, version: "2026-11-09" },
    });
  });

  it("requires accepting the terms at sign-up and records which version", async () => {
    const body = { email: `u${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", name: "Test" };
    const refused = await api("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify(body) });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "TERMS_NOT_ACCEPTED" });
    const { userId } = await signUp();
    const row = await env.DB.prepare("SELECT terms_accepted_at, terms_version FROM user WHERE id = ?").bind(userId).first();
    expect(row).toMatchObject({ terms_version: "2026-11-09" });
    expect(row?.terms_accepted_at).toBeGreaterThan(Date.now() - 60_000);
  });

  it("limits Free to three projects and lifts it when a Pro subscription arrives", async () => {
    const { token, userId } = await signUp();
    for (const name of ["a", "b", "c"]) expect((await createProject(token, name)).status).toBe(201);
    const refused = await createProject(token, "d");
    expect(refused.status).toBe(402);
    expect(((await refused.json()) as { message: string }).message).toContain("3 projects");

    const event = subscriptionEvent(userId, "myrel_pro_monthly");
    expect((await webhook(event)).status).toBe(200);
    // A redelivery is ignored.
    expect(await (await webhook(event)).json()).toMatchObject({ duplicate: true });

    const summary = (await (await api("/api/billing", { token })).json()) as BillingSummary;
    expect(summary).toMatchObject({ plan: "pro", status: "active", interval: "month", owner: true, trialAvailable: true });
    expect(summary.limits.projects).toBeNull();
    expect(summary.usage.projects).toBe(3);
    expect((await createProject(token, "d")).status).toBe(201);

    // Canceled: back to Free, nothing deleted, but no new projects over the limit.
    await webhook(subscriptionEvent(userId, "myrel_pro_monthly", "canceled"));
    expect(((await (await api("/api/billing", { token })).json()) as BillingSummary).plan).toBe("free");
    expect((await createProject(token, "e")).status).toBe(402);
  });

  it("never limits the server's admins and leaves their use out of the Free budget", async () => {
    const { token, userId: adminId } = await signUp("admin@example.com");
    const summary = (await (await api("/api/billing", { token })).json()) as BillingSummary;
    expect(summary).toMatchObject({
      plan: "admin",
      limits: { projects: null, sandboxSeconds: null, modelMicros: null, connectors: null },
    });

    for (const name of ["A", "B", "C", "D"]) expect((await createProject(token, name)).status).toBe(201);
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    const before = await freeSpendMicros(workerEnv);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO sandbox_runs (id, project_id, thread_id, started_at, ended_at, seconds, billed_to) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(`task_${crypto.randomUUID()}`, project.id, "thread_1", now - 360_000_000, now, 360_000, adminId),
      env.DB.prepare(
        `INSERT INTO usage_events (id, created_at, project_id, agent, turn_id, provider, model, input_tokens, output_tokens, cost_micros, latency_ms, billed_to, service_key)
         VALUES (?, ?, ?, 'thread', 't', 'fireworks', 'm', 1, 1, 100000000, 1, ?, 1)`,
      ).bind(`usage_${crypto.randomUUID()}`, now, project.id, adminId),
    ]);
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id)).toEqual({ ok: true });
    expect(await billingExtensions.canUseCoordinator!(workerEnv, project.id)).toEqual({ ok: true });
    expect(await freeSpendMicros(workerEnv)).toBe(before);
  });

  it("rejects webhooks without a valid signature", async () => {
    const res = await webhook(subscriptionEvent("x", "myrel_pro_monthly"), "whsec_wrong");
    expect(res.status).toBe(400);
  });

  it("stops cloud sandbox and model use at the plan's monthly allowance", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id)).toEqual({ ok: true });
    expect(await billingExtensions.canUseCoordinator!(workerEnv, project.id)).toEqual({ ok: true });

    const now = Date.now();
    await env.DB.prepare("INSERT INTO sandbox_runs (id, project_id, thread_id, started_at, ended_at, seconds, billed_to) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(`task_${crypto.randomUUID()}`, project.id, "thread_1", now - 7200_000, now, 7200, userId)
      .run();
    const sandbox = await billingExtensions.canUseSandbox!(workerEnv, project.id);
    expect(sandbox.ok || sandbox.reason).toContain("2 hours");
    expect(await billingExtensions.canUseCoordinator!(workerEnv, project.id)).toEqual({ ok: true });

    // The cloud thread agent's model calls on the service's key count too: $1 is Free's allowance.
    await env.DB.prepare(
      `INSERT INTO usage_events (id, created_at, project_id, agent, turn_id, provider, model, input_tokens, output_tokens, cost_micros, latency_ms, billed_to, service_key)
       VALUES (?, ?, ?, 'thread', 't', 'fireworks', 'm', 1, 1, 1000000, 1, ?, 1)`,
    )
      .bind(`usage_${crypto.randomUUID()}`, now, project.id, userId)
      .run();
    const coordinator = await billingExtensions.canUseCoordinator!(workerEnv, project.id);
    expect(coordinator.ok || coordinator.reason).toContain("model usage");

    // Deleting the project that used it does not give the month back.
    const fresh = ((await (await createProject(token, "Fresh")).json()) as { project: Project }).project;
    expect((await api(`/api/projects/${project.id}`, { method: "DELETE", token })).status).toBe(204);
    const after = await billingExtensions.canUseCoordinator!(workerEnv, fresh.id);
    expect(after.ok || after.reason).toContain("model usage");

    // A project with its own model key pays for its coordinator itself.
    const keyId = `key_${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO api_keys (id, owner_id, provider, label, secret, hint) VALUES (?, ?, 'fireworks', 'Own', 'x', 'x')").bind(keyId, userId),
      env.DB.prepare("UPDATE projects SET llm_key_id = ? WHERE id = ?").bind(keyId, fresh.id),
    ]);
    expect(await billingExtensions.canUseCoordinator!(workerEnv, fresh.id)).toEqual({ ok: true });
  });

  it("counts a running cloud turn's use and runs one at a time on Free", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    // Nothing recorded yet, but the turn itself has spent the month's $1.
    const spent = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 1_000_000, seconds: 60 });
    expect(spent.ok || spent.reason).toContain("model usage");
    const long = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 0, seconds: 7200 });
    expect(long.ok || long.reason).toContain("2 hours");
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 10_000, seconds: 60 })).toEqual({ ok: true });
    // Calls that could not be priced count one by one ($0.02 each by default): 50 make $1.
    const unpriced = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 0, seconds: 60, unpricedCalls: 50 });
    expect(unpriced.ok || unpriced.reason).toContain("model usage");

    // Another turn running: a new one waits, the running one carries on.
    const now = Date.now();
    await env.DB.prepare("INSERT INTO sandbox_active (id, project_id, started_at, billed_to) VALUES (?, ?, ?, ?)")
      .bind(`task_${crypto.randomUUID()}`, project.id, now, userId)
      .run();
    const second = await billingExtensions.canUseSandbox!(workerEnv, project.id);
    expect(second.ok || second.reason).toContain("at a time");
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 0, seconds: 60 })).toEqual({ ok: true });

    // A row left by a turn lost long ago no longer counts.
    await env.DB.prepare("UPDATE sandbox_active SET started_at = ? WHERE billed_to = ?").bind(now - 2 * 3600_000, userId).run();
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id)).toEqual({ ok: true });
  });

  it("counts what the account's other running cloud turns spent so far", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    const other = ((await (await createProject(token, "Other")).json()) as { project: Project }).project;
    const now = Date.now();
    const active = (id: string, projectId: string, startedAt: number, modelMicros: number, unpricedCalls = 0) =>
      env.DB.prepare("INSERT INTO sandbox_active (id, project_id, started_at, billed_to, model_micros, unpriced_calls) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, projectId, startedAt, userId, modelMicros, unpricedCalls)
        .run();
    const mine = `task_${crypto.randomUUID()}`;
    await active(mine, project.id, now, 0);
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 500_000, seconds: 60 }, mine)).toEqual({ ok: true });

    // A turn in the owner's other project has spent $0.60 so far: together they are past Free's $1.
    const theirs = `task_${crypto.randomUUID()}`;
    await active(theirs, other.id, now - 60_000, 600_000);
    const over = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 500_000, seconds: 60 }, mine);
    expect(over.ok || over.reason).toContain("model usage");
    // Its own row is not counted twice.
    await env.DB.prepare("UPDATE sandbox_active SET model_micros = 400000 WHERE id = ?").bind(mine).run();
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 300_000, seconds: 60 }, mine)).toEqual({ ok: true });
    // Unpriced calls count at their fallback ($0.02 each): 20 more make $1.
    await env.DB.prepare("UPDATE sandbox_active SET unpriced_calls = 20 WHERE id = ?").bind(theirs).run();
    const unpriced = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 0, seconds: 60 }, mine);
    expect(unpriced.ok || unpriced.reason).toContain("model usage");
    // Their sandbox time counts too.
    await env.DB.prepare("UPDATE sandbox_active SET model_micros = 0, unpriced_calls = 0 WHERE id = ?").bind(theirs).run();
    const time = await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 0, seconds: 7170 }, mine);
    expect(time.ok || time.reason).toContain("2 hours");

    // A turn on a project with its own model key spends none of the plan's model usage.
    const keyId = `key_${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO api_keys (id, owner_id, provider, label, secret, hint) VALUES (?, ?, 'fireworks', 'Own', 'x', 'x')").bind(keyId, userId),
      env.DB.prepare("UPDATE projects SET llm_key_id = ? WHERE id = ?").bind(keyId, other.id),
      env.DB.prepare("UPDATE sandbox_active SET model_micros = 900000 WHERE id = ?").bind(theirs),
    ]);
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, { modelMicros: 500_000, seconds: 60 }, mine)).toEqual({ ok: true });
  });

  it("lets only the first of cloud turns starting together hold Free's one place", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    const now = Date.now();
    const [first, second] = [`task_a${crypto.randomUUID()}`, `task_b${crypto.randomUUID()}`];
    // Both took their place before either was checked.
    for (const id of [first, second]) {
      await env.DB.prepare("INSERT INTO sandbox_active (id, project_id, started_at, billed_to) VALUES (?, ?, ?, ?)").bind(id, project.id, now, userId).run();
    }
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, undefined, first)).toEqual({ ok: true });
    const late = await billingExtensions.canUseSandbox!(workerEnv, project.id, undefined, second);
    expect(late.ok || late.reason).toContain("at a time");
    // Once the first gives its place back, the next fits.
    await env.DB.prepare("DELETE FROM sandbox_active WHERE id = ?").bind(first).run();
    expect(await billingExtensions.canUseSandbox!(workerEnv, project.id, undefined, second)).toEqual({ ok: true });
  });

  it("runs a model with no known price only on the project's own key", async () => {
    const { token } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    await env.DB.prepare("UPDATE projects SET llm_model = ? WHERE id = ?").bind("accounts/fireworks/models/some-huge-unpriced-model", project.id).run();
    for (const check of [
      await billingExtensions.canUseCoordinator!(workerEnv, project.id),
      await billingExtensions.canUseSandbox!(workerEnv, project.id),
    ]) {
      expect(check.ok || check.reason).toContain("no known price");
    }
    // A priced model, or the server's default, is fine.
    await env.DB.prepare("UPDATE projects SET llm_model = ? WHERE id = ?").bind("claude-opus-5-5", project.id).run();
    expect(await billingExtensions.canUseCoordinator!(workerEnv, project.id)).toEqual({ ok: true });
    await env.DB.prepare("UPDATE projects SET llm_model = NULL WHERE id = ?").bind(project.id).run();
    expect(await billingExtensions.canUseCoordinator!(workerEnv, project.id)).toEqual({ ok: true });
  });

  it("limits how much a project's files take on Free", async () => {
    const { token } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    expect(await billingExtensions.canStoreFile!(workerEnv, project.id, 900_000_000)).toEqual({ ok: true });
    const full = await billingExtensions.canStoreFile!(workerEnv, project.id, 1_100_000_000);
    expect(full.ok || full.reason).toContain("1 GB");
  });

  it("spends nothing of the service's on a project whose owner has not verified their address", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    await env.DB.prepare("UPDATE user SET email_verified = 0 WHERE id = ?").bind(userId).run();
    for (const check of [
      await billingExtensions.canUseSandbox!(workerEnv, project.id),
      await billingExtensions.canUseCoordinator!(workerEnv, project.id),
    ]) {
      expect(check.ok || check.reason).toContain("verify their email address");
    }
  });

  it("sets a Team switched to in the billing portal to at least two seats", async () => {
    const { userId } = await signUp();
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      calls.push({ url, body: String(init?.body ?? "") });
      const event = subscriptionEvent(userId, "myrel_team_monthly");
      event.data.object.items.data[0]!.quantity = 2;
      return Response.json(event.data.object);
    };
    expect((await webhook(subscriptionEvent(userId, "myrel_team_monthly"))).status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([`https://api.stripe.com/v1/subscriptions/sub_${userId}`]);
    expect(new URLSearchParams(calls[0]!.body).get("items[0][quantity]")).toBe("2");
    // More seats are charged at once and only if the payment goes through.
    expect(new URLSearchParams(calls[0]!.body).get("proration_behavior")).toBe("always_invoice");
    expect(new URLSearchParams(calls[0]!.body).get("payment_behavior")).toBe("error_if_incomplete");
    const seats = await env.DB.prepare("SELECT seats FROM billing_subscriptions WHERE user_id = ?").bind(userId).first<{ seats: number }>();
    expect(seats?.seats).toBe(2);
  });

  it("keeps a past_due plan for 14 days, then ends it on the next failed payment", async () => {
    const { token, userId } = await signUp();
    for (const name of ["a", "b", "c"]) expect((await createProject(token, name)).status).toBe(201);
    expect((await webhook(subscriptionEvent(userId, "myrel_pro_monthly", "past_due"))).status).toBe(200);
    expect((await createProject(token, "d")).status).toBe(201);

    // Fifteen days later the grace period is over: Free limits apply and the next failure cancels.
    await env.DB.prepare("UPDATE billing_subscriptions SET past_due_since = ? WHERE user_id = ?").bind(Date.now() - 15 * 86400_000, userId).run();
    expect((await createProject(token, "e")).status).toBe(402);
    const calls: { url: string; method: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      calls.push({ url, method: init?.method ?? "GET" });
      return Response.json(subscriptionEvent(userId, "myrel_pro_monthly", "canceled").data.object);
    };
    const failed = {
      id: `evt_${crypto.randomUUID()}`,
      type: "invoice.payment_failed",
      data: { object: { id: "in_1", parent: { subscription_details: { subscription: `sub_${userId}` } } } },
    };
    expect((await webhook(failed)).status).toBe(200);
    expect(calls).toEqual([{ url: `https://api.stripe.com/v1/subscriptions/sub_${userId}`, method: "DELETE" }]);
    const row = await env.DB.prepare("SELECT status, past_due_since FROM billing_subscriptions WHERE user_id = ?").bind(userId).first();
    expect(row).toEqual({ status: "canceled", past_due_since: null });
  });

  it("allows two connectors on Free, counting the person's own and their projects'", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    const add = (column: "owner_id" | "project_id", value: string) =>
      env.DB.prepare(`INSERT INTO connectors (id, ${column}, name, slug, transport) VALUES (?, ?, 'C', 'c', 'http')`)
        .bind(`connector_${crypto.randomUUID()}`, value)
        .run();
    expect(await billingExtensions.canAddConnector!(workerEnv, { userId })).toEqual({ ok: true });
    await add("owner_id", userId);
    await add("project_id", project.id);
    const refused = await billingExtensions.canAddConnector!(workerEnv, { projectId: project.id });
    expect(refused.ok || refused.reason).toContain("2 connectors");
    await webhook(subscriptionEvent(userId, "myrel_pro_monthly"));
    expect(await billingExtensions.canAddConnector!(workerEnv, { userId })).toEqual({ ok: true });
  });

  it("allows one SSH server on Free, counting the servers on the person's computers", async () => {
    const { token, userId } = await signUp();
    const project = ((await (await createProject(token)).json()) as { project: Project }).project;
    expect(await billingExtensions.canAddSshHost!(workerEnv, userId)).toEqual({ ok: true });
    const runnerId = `rnr_${crypto.randomUUID()}`;
    await env.DB.prepare("INSERT INTO runners (id, user_id, name, token_hash) VALUES (?, ?, 'Laptop', ?)").bind(runnerId, userId, crypto.randomUUID()).run();
    await env.DB.prepare("INSERT INTO project_ssh_hosts (id, project_id, alias, host, user, runner_id) VALUES (?, ?, 'prod-web', '203.0.113.10', 'deploy', ?)")
      .bind(`ssh_${crypto.randomUUID()}`, project.id, runnerId)
      .run();
    const refused = await billingExtensions.canAddSshHost!(workerEnv, userId);
    expect(refused.ok || refused.reason).toContain("1 SSH server");
    await webhook(subscriptionEvent(userId, "myrel_pro_monthly"));
    expect(await billingExtensions.canAddSshHost!(workerEnv, userId)).toEqual({ ok: true });
  });

  it("keeps a person's own plan first when a Team owner adds them, and lets them leave", async () => {
    const owner = await signUp();
    await webhook(subscriptionEvent(owner.userId, "myrel_team_monthly"));
    const stripeCalls: string[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      stripeCalls.push(url);
      return Response.json(subscriptionEvent(owner.userId, "myrel_team_monthly").data.object);
    };
    const addMember = (email: string) => api("/api/billing/team/members", { method: "POST", token: owner.token, body: JSON.stringify({ email }) });
    const paying = await signUp();
    await webhook(subscriptionEvent(paying.userId, "myrel_pro_monthly"));
    expect((await addMember(paying.email)).status).toBe(409);

    const free = await signUp();
    expect((await addMember(free.email)).status).toBe(204);
    const plan = async (token: string) => ((await (await api("/api/billing", { token })).json()) as BillingSummary).plan;
    expect(await plan(free.token)).toBe("team");
    expect((await api("/api/billing/team/membership", { method: "DELETE", token: free.token })).status).toBe(204);
    expect(await plan(free.token)).toBe("free");

    // A seat that cannot be paid for is not added.
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      if (init?.method === "POST") return Response.json({ error: { message: "Your card was declined." } }, { status: 402 });
      return Response.json(subscriptionEvent(owner.userId, "myrel_team_monthly").data.object);
    };
    const another = await signUp();
    const declined = await addMember(another.email);
    expect(declined.status).toBe(402);
    expect(await plan(another.token)).toBe("free");
  });

  it("gives a Team on trial the smallest Team's allowance, whatever its seats", async () => {
    const { token, userId } = await signUp();
    const trial = subscriptionEvent(userId, "myrel_team_monthly", "trialing", { trial_end: Math.floor(Date.now() / 1000) + 7 * 86400 });
    trial.data.object.items.data[0]!.quantity = 50;
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      return Response.json(trial.data.object);
    };
    expect((await webhook(trial)).status).toBe(200);
    const summary = (await (await api("/api/billing", { token })).json()) as BillingSummary;
    expect(summary.limits.sandboxSeconds).toBe(2 * 150 * 3600);
  });

  it("gives no second trial to an address whose account was deleted", async () => {
    const first = await signUp();
    const trial = subscriptionEvent(first.userId, "myrel_pro_monthly", "trialing", { trial_end: Math.floor(Date.now() / 1000) + 7 * 86400 });
    expect((await webhook(trial)).status).toBe(200);
    // Deleting the account cancels the trial in Stripe.
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      return Response.json({ ...trial.data.object, status: "canceled" });
    };
    expect((await api("/api/account", { method: "DELETE", token: first.token })).status).toBe(204);

    const again = await signUp(first.email.replace("@", "+again@").toUpperCase());
    const summary = (await (await api("/api/billing", { token: again.token })).json()) as BillingSummary;
    expect(summary.trialAvailable).toBe(false);
  });

  it("cancels a web subscription at once when its account is deleted", async () => {
    const { token, userId } = await signUp();
    expect((await webhook(subscriptionEvent(userId, "myrel_pro_monthly"))).status).toBe(200);
    await env.DB.prepare("INSERT INTO billing_customers (user_id, stripe_customer_id, trial_used, created_at) VALUES (?, ?, 0, ?)")
      .bind(userId, `cus_${userId}`, Date.now())
      .run();
    const sub = (id: string, status: string) => ({ ...subscriptionEvent(userId, "myrel_pro_monthly", status).data.object, id });
    const calls: { method: string; url: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      const method = init?.method ?? "GET";
      calls.push({ method, url: decodeURIComponent(url) });
      // Stripe also knows one whose webhook has not arrived yet, and an old one already cancelled.
      if (method === "GET") return Response.json({ data: [sub(`sub_${userId}`, "active"), sub("sub_late", "trialing"), sub("sub_old", "canceled")] });
      return Response.json(sub(url.split("/").pop()!, "canceled"));
    };
    expect((await api("/api/account", { method: "DELETE", token })).status).toBe(204);
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(calls[0]!.url).toContain(`customer=cus_${userId}`);
    expect(calls[0]!.url).toContain("status=all");
    // Both, in no particular order: sorted alike on both sides, as the user id is random.
    const byUrl = (a: { url: string }, b: { url: string }) => a.url.localeCompare(b.url);
    expect(calls.slice(1).sort(byUrl)).toEqual(
      [
        { method: "DELETE", url: "https://api.stripe.com/v1/subscriptions/sub_late" },
        { method: "DELETE", url: `https://api.stripe.com/v1/subscriptions/sub_${userId}` },
      ].sort(byUrl),
    );
    const row = await env.DB.prepare("SELECT status FROM billing_subscriptions WHERE id = ?").bind(`sub_${userId}`).first();
    expect(row).toEqual({ status: "canceled" });
  });

  it("keeps the account when Stripe cannot cancel its subscription", async () => {
    const { token, userId } = await signUp();
    expect((await webhook(subscriptionEvent(userId, "myrel_pro_monthly"))).status).toBe(200);
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      return Response.json({ error: { message: "Something went wrong." } }, { status: 500 });
    };
    const res = await api("/api/account", { method: "DELETE", token });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { message: string }).message).toContain("was not deleted");
    // Nothing was deleted: the session still works and the plan is still there.
    expect(((await (await api("/api/billing", { token })).json()) as BillingSummary).plan).toBe("pro");
  });

  it("takes a deleted account off Teams: a member's seat is dropped, an owner's Team ends", async () => {
    const owner = await signUp();
    await webhook(subscriptionEvent(owner.userId, "myrel_team_monthly"));
    const team = (quantity: number, status = "active") => {
      const object = subscriptionEvent(owner.userId, "myrel_team_monthly", status).data.object;
      object.items.data[0]!.quantity = quantity;
      return object;
    };
    let seats = 1;
    const calls: { method: string; url: string; body: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      const method = init?.method ?? "GET";
      const body = String(init?.body ?? "");
      calls.push({ method, url, body });
      if (method === "POST") seats = Number(new URLSearchParams(body).get("items[0][quantity]"));
      return Response.json(team(seats, method === "DELETE" ? "canceled" : "active"));
    };
    const a = await signUp();
    const b = await signUp();
    for (const m of [a, b]) {
      expect((await api("/api/billing/team/members", { method: "POST", token: owner.token, body: JSON.stringify({ email: m.email }) })).status).toBe(204);
    }
    expect(seats).toBe(3);

    // A member leaves with their account: the owner pays for one seat fewer.
    calls.length = 0;
    expect((await api("/api/account", { method: "DELETE", token: a.token })).status).toBe(204);
    const fewer = calls.find((c) => c.method === "POST")!;
    expect(new URLSearchParams(fewer.body).get("items[0][quantity]")).toBe("2");
    expect(new URLSearchParams(fewer.body).get("proration_behavior")).toBe("none");

    // The owner leaves: the Team is cancelled and its members are free to join another.
    calls.length = 0;
    expect((await api("/api/account", { method: "DELETE", token: owner.token })).status).toBe(204);
    expect(calls).toEqual([{ method: "DELETE", url: `https://api.stripe.com/v1/subscriptions/sub_${owner.userId}`, body: "" }]);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM billing_team_members WHERE owner_id = ? OR user_id IN (?, ?)")
      .bind(owner.userId, a.userId, b.userId)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
    expect(((await (await api("/api/billing", { token: b.token })).json()) as BillingSummary).plan).toBe("free");
  });

  it("offers a trial only to a verified address", async () => {
    const { token, userId } = await signUp();
    await env.DB.prepare("UPDATE user SET email_verified = 0 WHERE id = ?").bind(userId).run();
    const res = await api("/api/billing/checkout", { method: "POST", token, body: JSON.stringify({ plan: "pro" }) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "email_not_verified" });
  });

  it("opens a Checkout with a seven-day trial and tax for a first subscription", async () => {
    const { token } = await signUp();
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      calls.push({ url, body: String(init?.body ?? "") });
      const reply = url.includes("/customers")
        ? { id: "cus_new" }
        : url.includes("/prices")
          ? { data: [{ id: "price_pro" }] }
          : { url: "https://checkout.stripe.test/session" };
      return Response.json(reply);
    };
    const res = await api("/api/billing/checkout", { method: "POST", token, body: JSON.stringify({ plan: "pro", interval: "month" }) });
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/session" });
    const prices = calls.find((c) => c.url.includes("/prices"))!;
    expect(decodeURIComponent(prices.url)).toContain("lookup_keys[0]=myrel_pro_monthly");
    const session = new URLSearchParams(calls.find((c) => c.url.endsWith("/checkout/sessions"))!.body);
    expect(session.get("customer")).toBe("cus_new");
    expect(session.get("line_items[0][price]")).toBe("price_pro");
    expect(session.get("subscription_data[trial_period_days]")).toBe("7");
    // With no card by the end, the trial ends rather than turning into an unpaid plan.
    expect(session.get("subscription_data[trial_settings][end_behavior][missing_payment_method]")).toBe("cancel");
    expect(session.get("automatic_tax[enabled]")).toBe("true");
    expect(session.get("payment_method_collection")).toBe("if_required");
  });
});

describe("gift links", () => {
  /** Stripe for a gift Checkout: no coupon yet, so it is made on first use. */
  function fakeStripe() {
    const calls: { method: string; url: string; body: string }[] = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: String(init?.body ?? "") });
      if (url.includes("/coupons/") && method === "GET") return Response.json({ error: { message: "No such coupon" } }, { status: 404 });
      const reply = url.includes("/customers")
        ? { id: "cus_gift" }
        : url.includes("/prices")
          ? { data: [{ id: "price_pro", product: "prod_pro" }] }
          : url.endsWith("/coupons")
            ? { id: "myrel_gift_pro_12m" }
            : { url: "https://checkout.stripe.test/gift" };
      return Response.json(reply);
    };
    return calls;
  }

  async function makeGift(months = 12) {
    const admin = await signUp("admin@example.com").catch(() => null);
    // The admin account is made once per test file run; sign in when it already exists.
    const token =
      admin?.token ??
      (
        await api("/api/auth/sign-in/email", {
          method: "POST",
          body: JSON.stringify({ email: "admin@example.com", password: "correct-horse-battery" }),
        })
      ).headers.get("set-auth-token")!;
    const res = await api("/api/billing/gifts", { method: "POST", token, body: JSON.stringify({ note: "Ayşe", months }) });
    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    return { adminToken: token, url, gift: url.split("/gift/")[1]! };
  }

  it("lets only admins make gift links", async () => {
    const { token } = await signUp();
    expect((await api("/api/billing/gifts", { method: "POST", token, body: JSON.stringify({}) })).status).toBe(403);
    expect((await api("/api/billing/gifts", { token })).status).toBe(403);
  });

  it("gives one person Pro with no card and no trial, then marks the link used", async () => {
    const { adminToken, gift } = await makeGift();
    const friend = await signUp();
    const calls = fakeStripe();

    expect(await (await api(`/api/billing/gift/${gift}`, { token: friend.token })).json()).toEqual({ status: "open", months: 12 });
    const res = await api("/api/billing/checkout", { method: "POST", token: friend.token, body: JSON.stringify({ plan: "pro", gift }) });
    expect(await res.json()).toEqual({ url: "https://checkout.stripe.test/gift" });

    const coupon = new URLSearchParams(calls.find((c) => c.url.endsWith("/coupons") && c.method === "POST")!.body);
    expect(coupon.get("percent_off")).toBe("100");
    expect(coupon.get("duration")).toBe("repeating");
    expect(coupon.get("duration_in_months")).toBe("12");
    expect(coupon.get("applies_to[products][0]")).toBe("prod_pro");
    const session = new URLSearchParams(calls.find((c) => c.url.endsWith("/checkout/sessions"))!.body);
    expect(session.get("discounts[0][coupon]")).toBe("myrel_gift_pro_12m");
    expect(session.get("allow_promotion_codes")).toBeNull();
    expect(session.get("subscription_data[trial_period_days]")).toBeNull();
    expect(session.get("payment_method_collection")).toBe("if_required");
    const giftId = session.get("subscription_data[metadata][gift_id]")!;
    expect(giftId).toMatch(/^[0-9a-f]{64}$/);

    // Someone else cannot use the same link once it is claimed.
    const other = await signUp();
    expect(await (await api(`/api/billing/gift/${gift}`, { token: other.token })).json()).toEqual({ status: "unavailable", months: null });
    const stolen = await api("/api/billing/checkout", { method: "POST", token: other.token, body: JSON.stringify({ plan: "pro", gift }) });
    expect(stolen.status).toBe(410);

    // The subscription starts: the friend is on Pro and the link shows as used.
    await webhook(subscriptionEvent(friend.userId, "myrel_pro_monthly", "active", { metadata: { user_id: friend.userId, gift_id: giftId } }));
    expect(((await (await api("/api/billing", { token: friend.token })).json()) as BillingSummary).plan).toBe("pro");
    const { gifts } = (await (await api("/api/billing/gifts", { token: adminToken })).json()) as { gifts: BillingGift[] };
    expect(gifts.find((g) => g.id === giftId)).toMatchObject({ status: "redeemed", note: "Ayşe", person: { email: friend.email } });
    // Not twice, and a used link cannot be cancelled.
    const again = await api("/api/billing/checkout", { method: "POST", token: friend.token, body: JSON.stringify({ plan: "pro", gift }) });
    expect(again.status).toBe(409);
    expect((await api(`/api/billing/gifts/${giftId}`, { method: "DELETE", token: adminToken })).status).toBe(404);
  });

  it("stops a cancelled link and keeps the hash, not the link, in the database", async () => {
    const { adminToken, gift } = await makeGift(3);
    expect(await env.DB.prepare("SELECT 1 FROM billing_gifts WHERE id = ?").bind(gift).first()).toBeNull();
    const { gifts } = (await (await api("/api/billing/gifts", { token: adminToken })).json()) as { gifts: BillingGift[] };
    const made = gifts.find((g) => g.months === 3 && g.status === "open")!;
    expect((await api(`/api/billing/gifts/${made.id}`, { method: "DELETE", token: adminToken })).status).toBe(204);

    const friend = await signUp();
    const res = await api("/api/billing/checkout", { method: "POST", token: friend.token, body: JSON.stringify({ plan: "pro", gift }) });
    expect(res.status).toBe(410);
  });
});

describe("in-app purchases", () => {
  const DAY = 86400_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const appStoreMonthly = (extra: Partial<RevenueCatSubscription> = {}): Record<string, RevenueCatSubscription> => ({
    "io.fibteq.myrel.pro.monthly": { store: "app_store", expires_date: iso(Date.now() + 30 * DAY), period_type: "normal", ...extra },
  });

  /** RevenueCat's REST API, answering with the given subscriptions per person. */
  function fakeRevenueCat(byUser: Record<string, Record<string, RevenueCatSubscription>>) {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (url.hostname !== "api.revenuecat.com") return realFetch(input, init);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk_rc_test");
      const userId = decodeURIComponent(url.pathname.split("/").pop()!);
      calls.push(userId);
      return Response.json({ subscriber: { subscriptions: byUser[userId] ?? {} } });
    }) as typeof fetch;
    return calls;
  }

  const rcWebhook = (event: unknown, auth = "Bearer rc-hook-test") =>
    api("/api/billing/revenuecat", { method: "POST", body: JSON.stringify({ event }), headers: { authorization: auth } });

  it("grants Pro for an App Store purchase and leaves it to the store to manage", async () => {
    const { token, userId } = await signUp();
    const subs: Record<string, Record<string, RevenueCatSubscription>> = { [userId]: appStoreMonthly({ period_type: "trial" }) };
    fakeRevenueCat(subs);

    expect((await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: userId }, "Bearer wrong")).status).toBe(401);
    expect((await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: userId })).status).toBe(200);

    const summary = (await (await api("/api/billing", { token })).json()) as BillingSummary;
    expect(summary).toMatchObject({ plan: "pro", status: "trialing", interval: "month", source: "app_store", storeSales: true });
    expect(summary.trialEnd).not.toBeNull();

    // No second plan on the web, and no Stripe portal for a store plan.
    const checkout = await api("/api/billing/checkout", { method: "POST", token, body: JSON.stringify({ plan: "pro" }) });
    expect(checkout.status).toBe(409);
    expect(((await checkout.json()) as { message: string }).message).toContain("App Store");
    expect((await api("/api/billing/portal", { method: "POST", token })).status).toBe(409);

    // Expired: back to Free on the next sync.
    subs[userId] = appStoreMonthly({ expires_date: iso(Date.now() - DAY), unsubscribe_detected_at: iso(Date.now() - 2 * DAY) });
    expect((await api("/api/billing/store/sync", { method: "POST", token })).status).toBe(204);
    expect(((await (await api("/api/billing", { token })).json()) as BillingSummary).plan).toBe("free");
  });

  it("leaves an App Store subscription to the store when its account is deleted", async () => {
    const { token, userId } = await signUp();
    fakeRevenueCat({ [userId]: appStoreMonthly() });
    expect((await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: userId })).status).toBe(200);
    // A Stripe customer from a Checkout opened once and left: still nothing to cancel there.
    await env.DB.prepare("INSERT INTO billing_customers (user_id, stripe_customer_id, trial_used, created_at) VALUES (?, ?, 0, ?)")
      .bind(userId, `cus_${userId}`, Date.now())
      .run();
    const stripeCalls: { method: string; url: string }[] = [];
    const revenueCat = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.stripe.com/")) return revenueCat(input, init);
      stripeCalls.push({ method: init?.method ?? "GET", url });
      return Response.json({ data: [] });
    }) as typeof fetch;
    expect((await api("/api/account", { method: "DELETE", token })).status).toBe(204);
    // Only the customer's subscriptions are read; the store subscription never reaches Stripe.
    expect(stripeCalls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("follows a purchase moved to another account by a restore", async () => {
    const a = await signUp();
    const b = await signUp();
    const subs: Record<string, Record<string, RevenueCatSubscription>> = { [a.userId]: appStoreMonthly() };
    const calls = fakeRevenueCat(subs);
    await rcWebhook({ type: "RENEWAL", app_user_id: a.userId });
    expect(((await (await api("/api/billing", { token: a.token })).json()) as BillingSummary).plan).toBe("pro");

    subs[b.userId] = subs[a.userId]!;
    delete subs[a.userId];
    expect((await rcWebhook({ type: "TRANSFER", transferred_from: [a.userId], transferred_to: [b.userId, "$RCAnonymousID:x"] })).status).toBe(200);
    expect(calls).not.toContain("$RCAnonymousID:x");
    expect(((await (await api("/api/billing", { token: a.token })).json()) as BillingSummary).plan).toBe("free");
    expect(((await (await api("/api/billing", { token: b.token })).json()) as BillingSummary).plan).toBe("pro");
  });

  it("gives Pro for test purchases only to the listed review accounts", async () => {
    const other = await signUp();
    const review = await signUp("Review@example.com");
    const sandbox = appStoreMonthly({ is_sandbox: true });
    fakeRevenueCat({ [other.userId]: sandbox, [review.userId]: sandbox });
    await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: other.userId });
    await rcWebhook({ type: "INITIAL_PURCHASE", app_user_id: review.userId });
    expect(((await (await api("/api/billing", { token: other.token })).json()) as BillingSummary).plan).toBe("free");
    expect(((await (await api("/api/billing", { token: review.token })).json()) as BillingSummary).plan).toBe("pro");
  });

  it("reads Google Play base plans, the store's grace period and refunds", () => {
    const now = Date.now();
    const subs = storeSubscriptions(
      "u1",
      {
        pro: { store: "play_store", product_plan_identifier: "yearly", expires_date: iso(now - DAY), grace_period_expires_date: iso(now + 3 * DAY), period_type: "normal" },
        "io.fibteq.myrel.pro.monthly": { store: "app_store", expires_date: iso(now + DAY), period_type: "normal", refunded_at: iso(now) },
        "other.product": { store: "app_store", expires_date: iso(now + DAY), period_type: "normal" },
        "pro:monthly": { store: "stripe", expires_date: iso(now + DAY), period_type: "normal" },
      },
      now,
    );
    expect(subs).toEqual([
      expect.objectContaining({ id: "rc:play_store:pro:yearly:u1", interval: "year", status: "active" }),
      expect.objectContaining({ id: "rc:app_store:io.fibteq.myrel.pro.monthly:u1", status: "expired" }),
    ]);
    expect(eventUserIds({ type: "X", app_user_id: "u1", original_app_user_id: "u1", aliases: ["$RCAnonymousID:1", "u2"] })).toEqual(["u1", "u2"]);
  });
});

describe("stripe helpers", () => {
  it("encodes nested params the way Stripe expects", () => {
    expect(decodeURIComponent(encodeForm({ a: { b: 1 }, c: [{ d: "x" }], e: ["y"], skip: undefined }).toString())).toBe(
      "a[b]=1&c[0][d]=x&e[0]=y",
    );
  });

  it("refuses stale webhook timestamps", async () => {
    const t = Math.floor(Date.now() / 1000) - 3600;
    const sig = await hmacHex("s", `${t}.{}`);
    expect(await verifyWebhook("{}", `t=${t},v1=${sig}`, "s")).toBe(false);
    expect(await verifyWebhook("{}", `t=${t},v1=${sig}`, "s", t * 1000)).toBe(true);
  });
});

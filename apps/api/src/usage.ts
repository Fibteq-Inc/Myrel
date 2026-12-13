import { createDb, schema } from "@myrel/db";
import { createId, type MessageStats, type Runtime, type TaskStats } from "@myrel/protocol";
import type { TaskProgress } from "@myrel/runner-core";
import { eq } from "drizzle-orm";
import { parseHomeAgentName } from "./home/scope";
import { type CallRecord, costMicros, DEFAULT_PRICES, type LlmEnv, metered, type ModelProvider, parsePrices, type Price, priceFor } from "./llm";

/** Who a turn's model calls are billed to. */
export type UsageContext = {
  /** A project's id; the home coordinator's calls use homeUsageId(userId), which no project has. */
  projectId: string;
  threadId: string | null;
  userId: string | null;
  agent: "coordinator" | "thread" | "home";
};

/**
 * The project id the home coordinator's usage rows carry: no project's, so they show in no project's
 * usage. `name` is the home coordinator's (home/scope.ts): the person's id, then `:<organizationId>`
 * for an organization's.
 */
export function homeUsageId(name: string): string {
  return `home:${name}`;
}

/**
 * Sums a turn's model calls between the agent's messages, so each message can
 * say what it took: which model, how long, how many tokens, what it cost.
 */
export class TurnMeter {
  private since = Date.now();
  private model: string | null = null;
  private calls = 0;
  private inputTokens = 0;
  private cachedInputTokens = 0;
  private outputTokens = 0;
  private costMicros: number | null = 0;

  constructor(private readonly fallbackModel: string) {}

  add(call: CallRecord, cost: number | null) {
    this.model = call.servedModel ?? call.model;
    this.calls++;
    this.inputTokens += call.usage.inputTokens;
    this.cachedInputTokens += call.usage.cachedInputTokens ?? 0;
    this.outputTokens += call.usage.outputTokens;
    // One unpriced call makes the total unknown rather than quietly low.
    this.costMicros = cost === null || this.costMicros === null ? null : this.costMicros + cost;
  }

  /** Stats since the previous take, then starts counting afresh. Null when there is nothing to report. */
  take(task?: TaskStats): MessageStats | null {
    if (this.calls === 0 && !task) return null;
    const stats: MessageStats = {
      model: this.model ?? this.fallbackModel,
      durationMs: Date.now() - this.since,
      calls: this.calls,
      inputTokens: this.inputTokens,
      cachedInputTokens: this.cachedInputTokens,
      outputTokens: this.outputTokens,
      costMicros: this.costMicros,
      // The agent loop runs in the cloud; a task decides where the real work ran.
      runtime: task?.runtime ?? "cloud",
      ...(task && { task }),
    };
    this.since = Date.now();
    this.calls = this.inputTokens = this.cachedInputTokens = this.outputTokens = 0;
    this.costMicros = 0;
    return stats;
  }
}

/** The provider for one agent turn, writing a usage row for every model call it makes. */
export function meteredForTurn(
  provider: ModelProvider,
  env: LlmEnv & { DB: D1Database },
  ctx: UsageContext,
  meter?: TurnMeter,
) {
  const turnId = crypto.randomUUID();
  const prices = { ...DEFAULT_PRICES, ...parsePrices(env.LLM_PRICES) };
  return metered(provider, async (call) => {
    const cost = callCostMicros(call, prices);
    meter?.add(call, cost);
    await recordUsage(env.DB, { ...ctx, turnId }, call, cost);
  });
}

/**
 * The provider's own figure when the response carries one; otherwise the price table,
 * trying a router's served model first, since that is what was actually billed.
 */
export function callCostMicros(call: CallRecord, prices: Record<string, Price>): number | null {
  if (call.costUsd !== undefined) return Math.round(call.costUsd * 1_000_000);
  const price = (call.servedModel && priceFor(call.servedModel, prices)) || priceFor(call.model, prices);
  return price ? costMicros(call.usage, price) : null;
}

/**
 * Whose plan a project's usage counts against right now, written with each usage row: its owner,
 * and whether it runs on the service's key (no key of its own; a server-wide key is the service's).
 * A project that is gone counts as on the service's key, billed to nobody in particular.
 */
async function billing(d1: D1Database, projectId: string): Promise<{ billedTo: string | null; serviceKey: boolean }> {
  // The home coordinator works on the server's key for its person, so it counts against their own plan.
  if (projectId.startsWith("home:")) return { billedTo: parseHomeAgentName(projectId.slice("home:".length)).userId, serviceKey: true };
  const row = await d1
    .prepare(
      `SELECT p.created_by AS owner, (p.llm_key_id IS NULL OR p.llm_key_id IN (SELECT id FROM api_keys WHERE owner_id IS NULL)) AS service
       FROM projects p WHERE p.id = ?`,
    )
    .bind(projectId)
    .first<{ owner: string; service: number }>();
  return row ? { billedTo: row.owner, serviceKey: Boolean(row.service) } : { billedTo: null, serviceKey: true };
}

async function recordUsage(d1: D1Database, ctx: UsageContext & { turnId: string }, call: CallRecord, cost: number | null) {
  await createDb(d1)
    .insert(schema.usageEvents)
    .values({
      id: createId("usage"),
      createdAt: new Date(),
      ...ctx,
      ...(await billing(d1, ctx.projectId)),
      provider: call.provider,
      model: call.model,
      servedModel: call.servedModel,
      inputTokens: call.usage.inputTokens,
      cachedInputTokens: call.usage.cachedInputTokens ?? 0,
      outputTokens: call.usage.outputTokens,
      costMicros: cost,
      latencyMs: call.latencyMs,
    });
}

/**
 * One row for a finished run_task: the coding harness's own model calls, summed. A cloud turn's
 * calls that could not be priced (`unpricedCalls`, see proxyModel) add one unpriced row each, so
 * plan limits charge each of them rather than the turn once. The task id is the turn id. Billed as
 * the thread's work. Returns what it cost, for the turn's statistics.
 */
export async function recordTaskUsage(
  env: LlmEnv & { DB: D1Database },
  ctx: { projectId: string; threadId: string; taskId: string; provider: string; model: string },
  usage: { inputTokens: number; outputTokens: number; costUsd: number },
  latencyMs: number,
  unpricedCalls = 0,
): Promise<{ costMicros: number; unpricedCalls: number }> {
  if (usage.inputTokens === 0 && usage.outputTokens === 0 && unpricedCalls === 0) return { costMicros: 0, unpricedCalls: 0 };
  // With per-call counting the priced calls' sum is the turn's known cost; the rest is in the unpriced rows.
  const cost = unpricedCalls > 0 ? Math.round(usage.costUsd * 1_000_000) : taskCostMicros(env, ctx.model, usage);
  const bill = await billing(env.DB, ctx.projectId);
  const unpriced = Array.from({ length: unpricedCalls }, () => ({
    id: createId("usage"),
    createdAt: new Date(),
    projectId: ctx.projectId,
    ...bill,
    threadId: ctx.threadId,
    userId: null,
    agent: "thread" as const,
    turnId: ctx.taskId,
    provider: ctx.provider,
    model: ctx.model,
    servedModel: null,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    costMicros: null,
    latencyMs: 0,
  }));
  // One statement per row: D1 caps the bound parameters of a single statement.
  const db = createDb(env.DB);
  const [first, ...more] = unpriced.map((row) => db.insert(schema.usageEvents).values(row));
  if (first) await db.batch([first, ...more]);
  await db
    .insert(schema.usageEvents)
    .values({
      id: createId("usage"),
      createdAt: new Date(),
      projectId: ctx.projectId,
      ...bill,
      threadId: ctx.threadId,
      userId: null,
      agent: "thread",
      turnId: ctx.taskId,
      provider: ctx.provider,
      model: ctx.model,
      servedModel: null,
      inputTokens: usage.inputTokens,
      cachedInputTokens: 0,
      outputTokens: usage.outputTokens,
      costMicros: cost,
      latencyMs,
    });
  return { costMicros: cost ?? 0, unpricedCalls: unpricedCalls || (cost === null ? 1 : 0) };
}

export type TurnRow = typeof schema.turnStats.$inferInsert;

/** Writes a finished turn's statistics row. The figures a turn never reported stay null, not zero. */
export async function recordTurn(d1: D1Database, row: TurnRow): Promise<void> {
  await createDb(d1).insert(schema.turnStats).values(row).onConflictDoNothing();
}

/** A run's figures as its statistics row has them. */
export function turnFigures(usage: TaskProgress["usage"]) {
  return {
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens ?? null,
    outputTokens: usage.outputTokens,
    modelMs: usage.modelMs ? Math.round(usage.modelMs) : null,
    waitMs: Math.round(usage.waitMs ?? 0),
  };
}

/**
 * Marks an agent turn as running in a cloud sandbox (see schema.sandboxActive), until recordSandboxRun,
 * or releaseSandboxActive when it never started. Written before the plan's limits are checked, so turns
 * starting at the same time see each other.
 */
export async function markSandboxActive(d1: D1Database, run: { taskId: string; projectId: string; startedAt: Date }) {
  await createDb(d1)
    .insert(schema.sandboxActive)
    .values({ id: run.taskId, projectId: run.projectId, startedAt: run.startedAt, billedTo: (await billing(d1, run.projectId)).billedTo })
    .onConflictDoNothing();
}

/** Gives up the place markSandboxActive held for a turn that did not start. */
export async function releaseSandboxActive(d1: D1Database, taskId: string) {
  await createDb(d1).delete(schema.sandboxActive).where(eq(schema.sandboxActive.id, taskId));
}

/** What a running cloud turn spent so far, so plan checks of the same account's other turns count it. */
export async function updateSandboxSpend(d1: D1Database, taskId: string, spend: { modelMicros: number; unpricedCalls?: number }) {
  await createDb(d1)
    .update(schema.sandboxActive)
    .set({ modelMicros: Math.round(spend.modelMicros), unpricedCalls: spend.unpricedCalls ?? 0 })
    .where(eq(schema.sandboxActive.id, taskId));
}

/**
 * One row for a model call of a cloud turn that reported after the turn ended (a stream the harness
 * dropped, say): the turn's own row is written already, so this one is billed on its own.
 * `costMicros` null is a call that could not be priced.
 */
export async function recordLateModelCall(
  d1: D1Database,
  ctx: { projectId: string; threadId: string; taskId: string; provider: string; model: string },
  costMicros: number | null,
  latencyMs: number,
) {
  await createDb(d1)
    .insert(schema.usageEvents)
    .values({
      id: createId("usage"),
      createdAt: new Date(),
      projectId: ctx.projectId,
      ...(await billing(d1, ctx.projectId)),
      threadId: ctx.threadId,
      userId: null,
      agent: "thread",
      turnId: ctx.taskId,
      provider: ctx.provider,
      model: ctx.model,
      servedModel: null,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      costMicros,
      latencyMs: Math.round(latencyMs),
    });
}

/** One row for a finished agent turn that ran in a cloud sandbox: how long it ran. */
export async function recordSandboxRun(
  d1: D1Database,
  run: { taskId: string; projectId: string; threadId: string; startedAt: Date; endedAt: Date },
) {
  const seconds = Math.max(0, Math.round((run.endedAt.getTime() - run.startedAt.getTime()) / 1000));
  const db = createDb(d1);
  await db.delete(schema.sandboxActive).where(eq(schema.sandboxActive.id, run.taskId));
  await db
    .insert(schema.sandboxRuns)
    .values({
      id: run.taskId,
      projectId: run.projectId,
      threadId: run.threadId,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      seconds,
      billedTo: (await billing(d1, run.projectId)).billedTo,
    })
    .onConflictDoNothing();
}

/** A task's cost: the harness's own figure when it gives one, else an estimate from the price table. */
export function taskCostMicros(
  env: LlmEnv,
  model: string | null,
  usage: { inputTokens: number; outputTokens: number; costUsd: number },
): number | null {
  if (usage.costUsd > 0) return Math.round(usage.costUsd * 1_000_000);
  if (usage.inputTokens === 0 && usage.outputTokens === 0) return null;
  const price = model ? priceFor(model, { ...DEFAULT_PRICES, ...parsePrices(env.LLM_PRICES) }) : null;
  return price ? costMicros(usage, price) : null;
}

/** Where a task's backend runs it. */
export function taskRuntime(backend: string): Runtime {
  return backend === "local" ? "local" : "cloud";
}

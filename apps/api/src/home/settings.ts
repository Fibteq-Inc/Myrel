import { createDb, schema } from "@myrel/db";
import {
  CliAccountId,
  type CliId,
  COORDINATOR_CLIS,
  CoordinatorCli,
  type HomeAgentInput,
  type HomeAgentSettings,
  type HomeSettings,
  HomeSummarySettings,
  resolveAccount,
  RunnerId,
  type TaskModel,
} from "@myrel/protocol";
import { getAgentByName } from "agents";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { parseInfo } from "../runners";
import { resolveTaskModel } from "../task-model";

const { runners, user } = schema;

/** What user.home_agent holds when the home coordinator works with a CLI on one of the person's computers. */
const StoredHomeAgent = z.object({
  mode: z.literal("cli"),
  runnerId: RunnerId,
  cli: CoordinatorCli,
  model: z.string().nullable(),
  effort: z.string().nullable(),
  account: CliAccountId.nullable(),
});
type StoredHomeAgent = z.infer<typeof StoredHomeAgent>;

/** The default summary: off, at 8 in the morning UTC until the person picks their own time zone. */
export const DEFAULT_HOME_SUMMARY: HomeSummarySettings = { enabled: false, hour: 8, timezone: "UTC" };

function parseJson<T>(raw: string | null | undefined, schema: z.ZodType<T>): T | null {
  if (!raw) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function stored(env: Env, userId: string): Promise<{ agent: StoredHomeAgent | null; summary: HomeSummarySettings }> {
  const [row] = await createDb(env.DB).select({ agent: user.homeAgent, summary: user.homeSummary }).from(user).where(eq(user.id, userId));
  return {
    agent: parseJson(row?.agent, StoredHomeAgent),
    summary: parseJson(row?.summary, HomeSummarySettings) ?? DEFAULT_HOME_SUMMARY,
  };
}

/** The person's home coordinator settings as the apps get them, with the computer's name. */
export async function homeSettings(env: Env, userId: string): Promise<HomeSettings> {
  const { agent, summary } = await stored(env, userId);
  if (!agent) return { agent: { mode: "model" }, summary };
  const [runner] = await createDb(env.DB)
    .select({ name: runners.name })
    .from(runners)
    .where(and(eq(runners.id, agent.runnerId), eq(runners.userId, userId)));
  const settings: HomeAgentSettings = { ...agent, computer: runner?.name ?? "" };
  return { agent: settings, summary };
}

/** Saves which model the home coordinator works with; a CLI only on one of the person's own computers. */
export async function saveHomeAgent(env: Env, userId: string, input: HomeAgentInput): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = createDb(env.DB);
  if (input.mode === "model") {
    await db.update(user).set({ homeAgent: null }).where(eq(user.id, userId));
    return { ok: true };
  }
  const [runner] = await db
    .select({ id: runners.id })
    .from(runners)
    .where(and(eq(runners.id, input.runnerId), eq(runners.userId, userId)));
  if (!runner) return { ok: false, error: "That computer is not one of yours." };
  const value: StoredHomeAgent = { ...input };
  await db.update(user).set({ homeAgent: JSON.stringify(value) }).where(eq(user.id, userId));
  return { ok: true };
}

export async function saveHomeSummary(env: Env, userId: string, input: HomeSummarySettings): Promise<void> {
  await createDb(env.DB)
    .update(user)
    .set({ homeSummary: JSON.stringify(input) })
    .where(eq(user.id, userId));
}

export async function homeSummarySettings(env: Env, userId: string): Promise<HomeSummarySettings> {
  return (await stored(env, userId)).summary;
}

/** Where a home coordinator turn with the person's CLI runs: a folder the runner shares (it needs one), the CLI, model and login. */
export type HomeCliTarget = { runnerId: string; computer: string; folder: string; cli: CliId; model?: TaskModel; account?: CliAccountId };

/**
 * Where the person's home coordinator works this turn. model: the server's model. cli: their CLI can
 * run now. offline: the computer is not connected, so the question waits for it (İsmail chose that over
 * switching to the server's model). unavailable: the computer is there but the CLI cannot run, and why.
 */
export type HomeTarget =
  | { kind: "model" }
  | { kind: "cli"; target: HomeCliTarget }
  | { kind: "offline"; computer: string }
  | { kind: "unavailable"; computer: string; reason: string };

export async function homeTarget(env: Env, userId: string): Promise<HomeTarget> {
  const { agent } = await stored(env, userId);
  if (!agent) return { kind: "model" };
  const [row] = await createDb(env.DB)
    .select({ name: runners.name, info: runners.info })
    .from(runners)
    .where(and(eq(runners.id, agent.runnerId), eq(runners.userId, userId)));
  if (!row) return { kind: "unavailable", computer: "", reason: "The computer picked for your home coordinator is no longer paired. Pick another in Settings." };
  const computer = row.name;
  if (!(COORDINATOR_CLIS as readonly string[]).includes(agent.cli)) {
    return { kind: "unavailable", computer, reason: `${agent.cli} cannot work as the home coordinator.` };
  }
  const online = await (await getAgentByName(env.RUNNER_AGENT, agent.runnerId)).isOnline();
  if (!online) return { kind: "offline", computer };
  const info = parseInfo(row.info);
  if (!info?.features.includes("coordinator")) {
    return { kind: "unavailable", computer, reason: `myrel-runner on ${computer} is too old to run the home coordinator. Update it.` };
  }
  const installed = info.clis.find((c) => c.id === agent.cli);
  if (!installed) return { kind: "unavailable", computer, reason: `${agent.cli} is not installed on ${computer} any more.` };
  // The runner starts a coordinator turn in an empty folder of its own, but takes the task only for a folder it shares.
  const folder = info.folders[0]?.path;
  if (!folder) return { kind: "unavailable", computer, reason: `${computer} shares no folder with Myrel, which its runner needs to take a turn.` };
  const model = resolveTaskModel(agent.cli, null, { [agent.cli]: { model: agent.model, effort: agent.effort } }, installed);
  const login = resolveAccount({ project: agent.account }, installed);
  return {
    kind: "cli",
    target: { runnerId: agent.runnerId, computer, folder, cli: agent.cli, ...(model && { model }), ...(login.account && { account: login.account }) },
  };
}

import { createDb, schema } from "@myrel/db";
import {
  CliAccountId,
  CliId,
  CLOUD_RUNNER,
  CloudCli,
  RunnerId,
  type ThreadCli,
  type ThreadModel,
  type ThreadRunner,
  type UpkeepSettings,
} from "@myrel/protocol";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getWorkspace } from "./runners";
import { ownsComputer } from "./sandbox/backend";

/** What projects.upkeep holds (UpkeepSettings without the computer's name); null: the default. */
export const StoredUpkeep = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    cli: CliId,
    model: z.string().nullable(),
    effort: z.string().nullable(),
    account: CliAccountId.nullable().catch(null).default(null),
    /** The computer's owner, who picked it. */
    by: z.string(),
  }),
  z.object({ mode: z.literal("cloud"), cli: CloudCli }),
]);
export type StoredUpkeep = z.infer<typeof StoredUpkeep>;

/** The upkeep setting from its JSON column; anything unreadable counts as none (the default). */
export function parseUpkeep(raw: string | null | undefined): StoredUpkeep | null {
  if (!raw) return null;
  try {
    return StoredUpkeep.nullable().catch(null).parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function projectUpkeep(env: Env, projectId: string): Promise<StoredUpkeep | null> {
  const [row] = await createDb(env.DB)
    .select({ upkeep: schema.projects.upkeep })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId));
  return parseUpkeep(row?.upkeep);
}

/** The computer's name when it still has the project's folder; null when it no longer does. */
async function computerName(env: Env, projectId: string, runnerId: string): Promise<string | null> {
  const { runners, projectWorkspaces } = schema;
  const [row] = await createDb(env.DB)
    .select({ name: runners.name })
    .from(projectWorkspaces)
    .innerJoin(runners, eq(runners.id, projectWorkspaces.runnerId))
    .where(and(eq(projectWorkspaces.projectId, projectId), eq(projectWorkspaces.runnerId, runnerId)));
  return row?.name ?? null;
}

/**
 * The setting as the apps get it, with the computer's name. A computer that is gone, or no longer has
 * the project's folder, reads as the default, which is what upkeep then runs with.
 */
export async function upkeepSettings(env: Env, projectId: string, raw: string | null | undefined): Promise<UpkeepSettings> {
  const stored = parseUpkeep(raw);
  if (!stored) return { mode: "default" };
  if (stored.mode === "cloud") return stored;
  const computer = await computerName(env, projectId, stored.runnerId);
  if (!computer) return { mode: "default" };
  const { mode, runnerId, cli, model, effort, account, by } = stored;
  return { mode, runnerId, computer, by, cli, model, effort, account };
}

/** How an upkeep thread is opened: its CLI, computer (or the cloud) and model, and who it works for. */
export type UpkeepPlacement = {
  cli: ThreadCli;
  runner: ThreadRunner;
  model: ThreadModel | null;
  /** The computer's owner for a CLI on their computer; null: whoever upkeep works for by default. */
  actor: string | null;
  /** Whether that computer is connected now (always true in the cloud). */
  online: boolean;
};

/**
 * Where an upkeep thread runs from the setting, or null for the default (no CLI, computer or model of
 * its own). A CLI on a computer counts only while that computer still has the project's folder and still
 * belongs to the person who picked it; otherwise upkeep runs as by default.
 */
export function placementFor(stored: StoredUpkeep | null): Omit<UpkeepPlacement, "online"> | null {
  if (!stored) return null;
  if (stored.mode === "cloud") {
    return {
      cli: { id: stored.cli, options: [stored.cli], by: "person", reason: null },
      runner: { id: CLOUD_RUNNER, by: "person", reason: null },
      model: null,
      actor: null,
    };
  }
  return {
    cli: { id: stored.cli, options: [stored.cli], by: "person", reason: null, account: stored.account },
    runner: { id: stored.runnerId, by: "person", reason: null },
    model: stored.model || stored.effort ? { cli: stored.cli, model: stored.model, effort: stored.effort } : null,
    actor: stored.by,
  };
}

export async function upkeepPlacement(env: Env, projectId: string): Promise<UpkeepPlacement | null> {
  const stored = await projectUpkeep(env, projectId);
  const placement = placementFor(stored);
  if (!placement || stored?.mode !== "cli") return placement && { ...placement, online: true };
  const workspace = await getWorkspace(env, projectId, { runnerId: stored.runnerId });
  if (!workspace || !(await ownsComputer(env, stored.runnerId, stored.by))) return null;
  return { ...placement, online: workspace.online };
}

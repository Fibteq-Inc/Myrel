import { createDb, schema } from "@myrel/db";
import { CloudEnv, type CloudEnvInput, cloudVarReserved, MAX_CLOUD_VARS } from "@myrel/protocol";
import { eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "../crypto";

/**
 * A project's cloud environment (ProjectSettings.cloudEnv): kept on the project as JSON, the secret
 * values apart from it and encrypted, bound to the project. Only `projectCloudEnv` reads those, for a
 * cloud turn's sandbox; the settings answer their names.
 */

type Stored = { cloudEnv: string | null; cloudSecrets: string | null };

/** What a cloud turn's sandbox is given. */
export type SandboxEnv = { setup: string; vars: Record<string, string>; secrets: Record<string, string> };

/** Everything the project's values may add up to, so the sandbox's processes can still be started with them. */
const MAX_TOTAL = 64 * 1024;

const boundTo = (projectId: string) => `cloud-env:${projectId}`;

export function parseCloudEnv(stored: string | null): CloudEnv {
  try {
    return CloudEnv.parse(stored ? JSON.parse(stored) : {});
  } catch {
    return CloudEnv.parse({});
  }
}

async function readValues(env: Env, projectId: string, stored: string | null): Promise<Record<string, string>> {
  return stored ? (JSON.parse(await decryptSecret(env, stored, boundTo(projectId))) as Record<string, string>) : {};
}

/** The project's columns after a change, or why it cannot be made. */
export async function changeCloudEnv(env: Env, projectId: string, input: CloudEnvInput): Promise<Stored | { error: string }> {
  const [row] = await createDb(env.DB)
    .select({ cloudEnv: schema.projects.cloudEnv, cloudSecrets: schema.projects.cloudSecrets })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId));
  const before = parseCloudEnv(row?.cloudEnv ?? null);
  const values = new Map(Object.entries(await readValues(env, projectId, row?.cloudSecrets ?? null).catch(() => ({}))));
  for (const name of input.removeSecrets ?? []) values.delete(name);
  for (const { name, value } of input.setSecrets ?? []) values.set(name, value);
  const added = new Set((input.setSecrets ?? []).map((s) => s.name));
  // A variable made secret stops being a readable one.
  const vars = [...new Map((input.vars ?? before.vars).map((v) => [v.name, v])).values()].filter((v) => !added.has(v.name));
  const both = vars.find((v) => values.has(v.name));
  if (both) return { error: `${both.name} is already a secret variable. Remove that one first.` };
  if (values.size > MAX_CLOUD_VARS) return { error: `At most ${MAX_CLOUD_VARS} secret variables.` };
  const size = [...vars.map((v) => [v.name, v.value] as const), ...values].reduce((sum, [name, value]) => sum + name.length + value.length, 0);
  if (size > MAX_TOTAL) return { error: `The variables are too long together (at most ${MAX_TOTAL / 1024} KB).` };
  const setup = (input.setup ?? before.setup).replace(/\r\n/g, "\n").trimEnd();
  const secretNames = [...values.keys()].sort();
  return {
    cloudEnv: setup.trim() || vars.length || secretNames.length ? JSON.stringify({ setup: setup.trim() ? setup : "", vars, secretNames } satisfies CloudEnv) : null,
    cloudSecrets: values.size ? await encryptSecret(env, JSON.stringify(Object.fromEntries(values)), boundTo(projectId)) : null,
  };
}

/** The project's environment for a cloud turn, null when it has none. Throws when its secret values cannot be read any more. */
export async function projectCloudEnv(env: Env, projectId: string): Promise<SandboxEnv | null> {
  const [row] = await createDb(env.DB)
    .select({ cloudEnv: schema.projects.cloudEnv, cloudSecrets: schema.projects.cloudSecrets })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId));
  if (!row?.cloudEnv) return null;
  const { setup, vars } = parseCloudEnv(row.cloudEnv);
  let secrets: Record<string, string>;
  try {
    secrets = await readValues(env, projectId, row.cloudSecrets);
  } catch {
    throw new Error("the project's secret variables can no longer be read, as the server's encryption key changed. An owner or admin needs to add them again in the project's settings (Work › Cloud).");
  }
  // One saved before Myrel took its name for itself is left out rather than breaking the turn.
  const usable = (entries: [string, string][]) => Object.fromEntries(entries.filter(([name]) => !cloudVarReserved(name)));
  return { setup, vars: usable(vars.map((v) => [v.name, v.value])), secrets: usable(Object.entries(secrets)) };
}

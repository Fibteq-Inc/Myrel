import { z } from "zod";

/**
 * What a project's cloud sandbox starts with (ProjectSettings.cloudEnv): a setup script that runs once
 * in each new sandbox, environment variables, and secret variables whose values Myrel never shows
 * again. Only cloud turns get them; a person's computer has its own environment.
 */

/** Names the sandbox and the CLIs in it use themselves. A value here would break a turn or be ignored. */
const RESERVED = new Set([
  "HOME",
  "PATH",
  "SHELL",
  "USER",
  "PWD",
  "IFS",
  "ENV",
  "CI",
  "BASH_ENV",
  "BASHOPTS",
  "SHELLOPTS",
  "NODE_OPTIONS",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "OPENAI_BASE_URL",
  "DISABLE_AUTOUPDATER",
  "ENABLE_TOOL_SEARCH",
  "ENABLE_CLAUDEAI_MCP_SERVERS",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "PIP_CERT",
  "SSL_CERT_FILE",
]);
const RESERVED_PREFIXES = ["MYREL_", "GITHUB_TOKEN_", "GITHUB_REPOS_", "GIT_", "LD_", "ANTHROPIC_", "CLAUDE_", "OPENCODE_", "CODEX_"];

export function cloudVarReserved(name: string): boolean {
  return RESERVED.has(name) || RESERVED_PREFIXES.some((p) => name.startsWith(p));
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

export const CloudVarName = z
  .string()
  .regex(NAME, "Letters, digits and _, not starting with a digit")
  .refine((name) => !cloudVarReserved(name), "Myrel uses this name itself");

export const MAX_CLOUD_SETUP = 10_000;
export const MAX_CLOUD_VARS = 50;
/** A value cannot hold a NUL: no process can be given one. */
const Value = z.string().max(8_000).refine((v) => !v.includes("\0"), "Not a text value");

export const CloudVar = z.object({ name: CloudVarName, value: Value });
export type CloudVar = z.infer<typeof CloudVar>;

/** As the settings show it: secret variables by name only. */
export const CloudEnv = z.object({
  setup: z.string().default(""),
  vars: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  secretNames: z.array(z.string()).default([]),
});
export type CloudEnv = z.infer<typeof CloudEnv>;

export const NO_CLOUD_ENV: CloudEnv = { setup: "", vars: [], secretNames: [] };

/** What to change; a part left out stays as it is. */
export const CloudEnvInput = z.object({
  setup: z.string().max(MAX_CLOUD_SETUP).optional(),
  /** Replaces the whole list. */
  vars: z.array(CloudVar).max(MAX_CLOUD_VARS).optional(),
  /** Adds these secret variables, or gives them a new value. */
  setSecrets: z.array(z.object({ name: CloudVarName, value: Value.min(1) })).max(MAX_CLOUD_VARS).optional(),
  removeSecrets: z.array(z.string().max(100)).max(MAX_CLOUD_VARS).optional(),
});
export type CloudEnvInput = z.infer<typeof CloudEnvInput>;

/**
 * Variables typed one per line as in an .env file (NAME=value; quotes around the value, `export` and
 * # comment lines are fine): the variables, or the lines that are not one. Of a name given twice the
 * last counts.
 */
export function parseCloudVars(text: string): { vars: CloudVar[] } | { invalid: string[] } {
  const vars = new Map<string, string>();
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const name = (eq < 0 ? line : line.slice(0, eq)).replace(/^export\s+/, "").trim();
    if (eq < 0 || !CloudVarName.safeParse(name).success) {
      // The name only: the rest of the line may be something not to repeat on the screen.
      invalid.push(name.slice(0, 40) || "=");
      continue;
    }
    const value = line.slice(eq + 1).trim();
    const quoted = value.length > 1 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0];
    vars.set(name, quoted ? value.slice(1, -1) : value);
  }
  if (invalid.length) return { invalid };
  return { vars: [...vars].map(([name, value]) => ({ name, value })) };
}

export function formatCloudVars(vars: readonly { name: string; value: string }[]): string {
  return vars.map((v) => `${v.name}=${/^\s|\s$|^(["']).*\1$/s.test(v.value) ? `"${v.value}"` : v.value}`).join("\n");
}

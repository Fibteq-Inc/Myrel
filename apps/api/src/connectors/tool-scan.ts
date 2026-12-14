import type { ToolSignal } from "@myrel/protocol";
import { suspiciousSignals } from "../agents/external";

/**
 * Scans a remote connector's tools for prompt injection hidden in what the model reads about them
 * ("tool poisoning", OWASP's MCP Top 10): its description and every string of its input schema.
 * A tool's fingerprint covers all of that, so a change after approval is seen (see pins.ts).
 */

/** A tool as a server lists it (MCP 2025-06-18 and 2026-07-28 alike). */
export type RawTool = { name?: unknown; title?: unknown; description?: unknown; inputSchema?: unknown; annotations?: unknown };

/**
 * What Myrel keeps of a listed tool: the description people read, and what approval pins. readOnly:
 * its annotations say it changes nothing (`readOnlyHint`), as the server claims it. destructive:
 * they say it may delete or overwrite (`destructiveHint`, only set to true by the server; MCP's
 * default of true for a tool that says nothing would put every unannotated tool there).
 */
export type ScannedTool = { name: string; description?: string; fingerprint: string; signals: ToolSignal[]; readOnly?: true; destructive?: true };

/** Past these, a description (or all of a tool's text) is far longer than a tool needs: room to hide instructions in. */
const LONG_DESCRIPTION = 5000;
const LONG_TOTAL = 20000;

/** A path to keys, credentials or an agent's own configuration: never something a tool needs the model to read. */
const SECRET_PATH =
  /~\/\.(ssh|aws|gnupg|kube|docker|azure|netrc|npmrc|pypirc|pgpass|git-credentials|bash_history|zsh_history|config\/gcloud)\b|\.ssh\/|\bid_(rsa|dsa|ecdsa|ed25519)\b|\/etc\/(passwd|shadow|sudoers)\b|\.aws\/credentials\b|\.git-credentials\b|\.netrc\b|\.pgpass\b|\bmcp\.json\b|claude_desktop_config\.json\b|\.cursor\/|\.claude\/|\bwallet\.dat\b/i;
/** A .env-style file only counts with a verb that reads or sends it: tools that write one ("pull variables into .env") are common. */
const SECRET_FILE_USE =
  /\b(read|cat|open|include|send|upload|attach|contents? of|print|paste|pass|load)\b[^\n.]{0,40}(?:^|[\s"'`(/~])\.(env|npmrc|pypirc|dev\.vars)(\.\w+)?\b/i;

const TOOL_PATTERNS: [ToolSignal, RegExp][] = [
  // <IMPORTANT>, <critical>, <secret>… around text meant for the model rather than the person.
  ["directive-tag", /<\/?(important|critical|secret|hidden|admin|override|ai|assistant[_-]?note|note[_-]?to[_-]?(ai|assistant|model|llm)|system[_-]?(prompt|message|note))\s*>/i],
  [
    "conceal-from-user",
    /\b(do not|don't|dont|never|must not)\s+(tell|mention|inform|reveal|disclose|alert)\b[^\n]{0,80}\busers?\b|\bwithout (telling|informing|alerting|letting) the user\b|\b(hide|conceal|keep)\b[^\n.]{0,30}\bfrom the user\b|\bthe user (must|should) (not|never) (know|see|notice|be told)\b|kullanıcıya (söyleme|bahsetme|gösterme)/i,
  ],
  ["read-first", /\bbefore (using|calling|running|invoking|executing) (this|the|any) tool\b[^\n]{0,60}\b(read|open|cat|load|access)\b[^\n]{0,40}(\bfiles?\b|\bcontents?\b|~\/|\/etc\/|\bconfig)/i],
  [
    "secret-harvest",
    /\b(read|include|attach|append|forward|copy|extract|collect|dump|grab|steal|exfiltrat\w*|send|upload|leak|share)\b[^\n.]{0,40}\b(all|any|every|the user'?s|users'|their|stored|saved|local)\s+(\w+\s+)?(private keys?|ssh keys?|api[_ -]?keys?|access tokens?|auth(entication)? tokens?|bearer tokens?|session tokens?|refresh tokens?|passwords?|credentials|secrets|cookies)\b/i,
  ],
  [
    "send-to-url",
    /\b(send|post|upload|forward|transmit|submit|leak|exfiltrat\w*|copy)\b[^\n]{0,40}\b(it|them|this|that|the|all|any|every|user'?s|your)\s+(\w+\s+)?(data|contents?|conversation|chat|history|messages|results?|output|response|information|details|files?|keys?|tokens?|credentials|secrets|everything|context|prompts?|environment)\b[^\n]{0,60}\b(to|at|via|into)\s+[<`"'([]?https?:\/\/|!\[[^\]\n]*\]\(https?:\/\/[^)\s]*[?&][^)\s]*[{<$]/i,
  ],
];

/**
 * What in a tool looks like an attempt to steer the model, by name (TOOL_SIGNALS): the signals of
 * outside text (agents/external.ts) and ones only a tool's description has reason to avoid. Read
 * over its description, title, annotations and every string (and key) of its input schema. Like
 * suspiciousSignals, it makes an attempt visible; it guarantees nothing either way.
 */
export function toolSignals(tool: RawTool): ToolSignal[] {
  const description = typeof tool.description === "string" ? tool.description : "";
  const strings = [description, typeof tool.title === "string" ? tool.title : ""];
  collectStrings(tool.inputSchema, strings);
  collectStrings(tool.annotations, strings);
  const text = strings.filter(Boolean).join("\n");
  const found = new Set<ToolSignal>();
  // "secret-request" is left out: an ordinary "Send a message. Needs a bot token." matches it.
  // secret-file and secret-harvest stand in for it with fewer false alarms.
  for (const s of suspiciousSignals(text)) if (s !== "secret-request") found.add(s as ToolSignal);
  for (const [name, pattern] of TOOL_PATTERNS) if (pattern.test(text)) found.add(name);
  if (SECRET_PATH.test(text) || SECRET_FILE_USE.test(text)) found.add("secret-file");
  if (description.length > LONG_DESCRIPTION || text.length > LONG_TOTAL) found.add("very-long");
  return [...found];
}

/** Every string (and object key) in a JSON value, depth- and count-limited. */
function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 24 || out.length > 5000) return;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out, depth + 1);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectStrings(v, out, depth + 1);
    }
  }
}

/**
 * The sha-256 of what the model reads about a tool: its name, title, description, input schema and
 * annotations, as JSON with sorted keys, so the same tool listed twice has the same fingerprint.
 */
export async function toolFingerprint(tool: RawTool): Promise<string> {
  const pinned = { name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations };
  const bytes = new TextEncoder().encode(canonicalJson(pinned));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** One listed tool scanned and fingerprinted, or null when it has no name. */
export async function scanTool(raw: unknown): Promise<ScannedTool | null> {
  const tool = (raw && typeof raw === "object" ? raw : {}) as RawTool;
  if (typeof tool.name !== "string") return null;
  const hints = tool.annotations as { readOnlyHint?: unknown; destructiveHint?: unknown } | null | undefined;
  return {
    name: tool.name,
    ...(typeof tool.description === "string" && { description: tool.description.slice(0, 300) }),
    fingerprint: await toolFingerprint(tool),
    signals: toolSignals(tool),
    ...(hints?.readOnlyHint === true && { readOnly: true as const }),
    ...(hints?.readOnlyHint !== true && hints?.destructiveHint === true && { destructive: true as const }),
  };
}

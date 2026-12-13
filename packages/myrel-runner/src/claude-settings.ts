import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_CLAUDE_SETTINGS_CHARS, type ClaudeSettingsFile } from "@myrel/protocol";
import { claudeOwnDir } from "./accounts";
import { type RunnerConfig, writeJson } from "./config";

/** How long a read's hidden values wait in memory for its editor to save. */
const DRAFT_TTL_MS = 30 * 60 * 1000;
const MAX_DRAFTS = 20;
const PLACEHOLDER_PREFIX = "__MYREL_HIDDEN_";

/**
 * Top-level settings that make Claude Code run commands or code on this computer (hooks, credential
 * helpers, the status line, plugins and project MCP servers) or decide which commands it may run
 * without asking (permissions, the sandbox). Devices cannot add, change or remove them: a change from
 * Myrel would run on every Claude Code run here, so the person edits them on the computer.
 */
const LOCAL_ONLY_KEYS = [
  "hooks",
  "disableAllHooks",
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "gcpAuthRefresh",
  "otelHeadersHelper",
  "statusLine",
  "fileSuggestion",
  "permissions",
  "sandbox",
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
  "enabledPlugins",
  "extraKnownMarketplaces",
];

/** Keys whose values are credentials, and strings that visibly carry one even inside a command. */
const SECRET_KEY =
  /api[-_]?key|token(?!s(?:$|[-_]))|secret|pass(?:word|phrase)?|pwd|authorization|(?:^|[-_])auth(?:[-_]|$)|jwt|credential|private[-_]?key|access[-_]?key|session[-_]?key|cookie|headers?|dsn|webhook|(?:^|[-_])pat$|(?:^|[-_])key$/i;
const SECRET_TEXT = new RegExp(
  [
    String.raw`sk-ant-[A-Za-z0-9_-]{8,}`,
    String.raw`sk-[A-Za-z0-9_-]{16,}`,
    String.raw`gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}`,
    String.raw`xox[abposr]-[A-Za-z0-9-]{8,}`,
    String.raw`hooks\.slack\.com\/services\/`,
    String.raw`Bearer\s+[A-Za-z0-9._~+/=-]{8,}`,
    // A header whose name says it carries a credential, e.g. "Authorization: ..." or "X-Auth-Token: ...".
    String.raw`\b(?:authorization|cookie|x-[a-z-]*(?:api-?key|auth|token|secret|session)[a-z-]*|[a-z-]*(?:api-?key|token|secret))\s*[:=]\s*\S+`,
    String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`,
    // Any URL with user info (user:pass@, :pass@, key@) or a credential-looking query parameter.
    String.raw`[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]*@`,
    String.raw`[?&][^\s=&]*(?:token|key|secret|sig|signature|password|auth)[^\s=&]*=[^\s&]+`,
  ].join("|"),
  "i",
);
/**
 * Inside an `env` block, only values under these names are shown; every other variable is hidden,
 * since env is where Claude Code's settings keep keys under names no pattern can foresee.
 */
const SHOWN_ENV =
  /^(?:[A-Z0-9_]*_MODEL|[A-Z0-9_]*_BASE_URL|(?:ENABLE|DISABLE)_[A-Z0-9_]+|[A-Z0-9_]*_TIMEOUT(?:_MS)?|[A-Z0-9_]*MAX_[A-Z0-9_]*TOKENS|CLAUDE_CODE_[A-Z0-9_]+|[A-Z0-9_]*_REGION|NO_PROXY)$/i;

/** Whether the value under `key` (a child of `parent`) is hidden whatever its text looks like. */
function hiddenField(parent: string | undefined, key: string, hidden: boolean): boolean {
  if (hidden || SECRET_KEY.test(key)) return true;
  return parent === "env" && !SHOWN_ENV.test(key);
}

type Draft = {
  account?: string;
  dir: string;
  /** Hash of the exact file read, or of an empty string when it did not exist. */
  revision: string;
  values: Map<string, unknown>;
  expires: number;
};

/** The directory whose settings.json belongs to `account`; undefined is Claude Code's own login. */
export function claudeSettingsDir(config: RunnerConfig, account?: string): string {
  if (!account) return claudeOwnDir();
  const found = config.claudeAccounts?.find((a) => a.id === account);
  if (!found) throw new Error("This Claude Code account is no longer on this computer. Refresh Devices and choose another one.");
  return found.dir;
}

/**
 * Reads and writes Claude Code's settings.json for Devices. Only redacted JSON leaves the computer.
 * Each hidden string gets a random placeholder kept in memory here, so moving or removing it in the
 * editor never mixes up secrets; a save also refuses to overwrite a file changed since the read.
 */
export class ClaudeSettings {
  private readonly drafts = new Map<string, Draft>();
  private readonly writes = new Map<string, Promise<ClaudeSettingsFile>>();
  /** Keys the revisions, so the web cannot test guesses of a hidden value against them. */
  private readonly revisionKey = randomBytes(32);

  async read(config: RunnerConfig, account?: string): Promise<ClaudeSettingsFile> {
    const dir = claudeSettingsDir(config, account);
    const raw = await readRaw(dir);
    if (raw.length > MAX_CLAUDE_SETTINGS_CHARS) throw new Error("This settings.json is too large to edit here. Edit it on the computer.");
    return this.present(account, dir, raw);
  }

  async write(config: RunnerConfig, input: { account?: string; editorId: string; content: string }): Promise<ClaudeSettingsFile> {
    const dir = claudeSettingsDir(config, input.account);
    // Two tabs can hold the same revision. Serialize them so the second sees the first's new revision.
    const previous = this.writes.get(dir);
    const run = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => this.writeNow(input, dir));
    this.writes.set(dir, run);
    try {
      return await run;
    } finally {
      if (this.writes.get(dir) === run) this.writes.delete(dir);
    }
  }

  private async writeNow(input: { account?: string; editorId: string; content: string }, dir: string): Promise<ClaudeSettingsFile> {
    const draft = this.drafts.get(input.editorId);
    if (!draft || draft.expires < Date.now() || draft.account !== input.account) {
      throw new Error("This settings editor expired or the runner restarted. Read the file again before saving.");
    }
    if (dir !== draft.dir) throw new Error("This Claude Code account's folder changed. Read the file again before saving.");
    const value = parseSettings(input.content, true);
    const restored = restoreSecrets(value, draft.values);
    assertSecretsHidden(restored, new Set(draft.values.values()));
    const serialized = `${JSON.stringify(restored, null, 2)}\n`;
    if (serialized.length > MAX_CLAUDE_SETTINGS_CHARS) throw new Error("The edited settings.json is too large to save here.");
    const current = await readRaw(dir);
    if (this.revision(current) !== draft.revision) {
      throw new Error("settings.json changed on the computer after you opened it. Read it again before saving.");
    }
    assertLocalOnlyUnchanged(parseSettings(current, false), restored as Record<string, unknown>);
    // Prepare the redacted answer before committing, so a successful write cannot be reported as a
    // failure because its formatted or redacted response turned out too large.
    const next = this.present(input.account, dir, serialized);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeJson(join(dir, "settings.json"), restored);
    } catch (err) {
      this.drafts.delete(next.editorId);
      throw err;
    }
    this.drafts.delete(input.editorId);
    return next;
  }

  private present(account: string | undefined, dir: string, raw: string): ClaudeSettingsFile {
    const value = parseSettings(raw, false);
    const values = new Map<string, unknown>();
    const redacted = hideSecrets(value, values);
    const content = `${JSON.stringify(redacted, null, 2)}\n`;
    if (content.length > MAX_CLAUDE_SETTINGS_CHARS) throw new Error("This settings.json is too large to edit here. Edit it on the computer.");
    this.prune();
    const editorId = randomUUID();
    const hash = this.revision(raw);
    this.drafts.set(editorId, { account, dir, revision: hash, values, expires: Date.now() + DRAFT_TTL_MS });
    return { editorId, revision: hash, content };
  }

  private revision(raw: string): string {
    return createHmac("sha256", this.revisionKey).update(raw).digest("hex");
  }

  private prune() {
    const now = Date.now();
    for (const [id, draft] of this.drafts) {
      if (draft.expires < now) this.drafts.delete(id);
    }
    while (this.drafts.size >= MAX_DRAFTS) this.drafts.delete(this.drafts.keys().next().value!);
  }
}

async function readRaw(dir: string): Promise<string> {
  const path = join(dir, "settings.json");
  try {
    // Renaming over a symlink would silently disconnect a dotfiles setup; leave it to a local editor.
    if ((await lstat(path)).isSymbolicLink()) {
      throw new Error("This settings.json is a symbolic link. Edit it on the computer so its target stays intact.");
    }
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

/** Refuses a save that adds, changes or removes any of LOCAL_ONLY_KEYS (compared with secrets restored). */
function assertLocalOnlyUnchanged(before: Record<string, unknown>, after: Record<string, unknown>): void {
  const changed = LOCAL_ONLY_KEYS.filter((key) => canonical(before[key]) !== canonical(after[key]));
  if (changed.length) {
    throw new Error(
      `These settings run commands on this computer or decide which ones Claude Code may run, so they can only be changed on the computer: ${changed.join(", ")}. Undo those changes here to save the rest.`,
    );
  }
}

/** A value as JSON with object keys sorted, so reordering keys does not count as a change. */
function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** Empty or absent settings start as an empty object. Parse errors never quote the file's contents. */
function parseSettings(raw: string, edited: boolean): Record<string, unknown> {
  if (!raw.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(
      edited
        ? "Enter a valid JSON object before saving."
        : "This settings.json is not valid JSON. Fix it on the computer before editing it here.",
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(edited ? "Claude Code's settings.json must contain a JSON object." : "This settings.json is not a JSON object. Fix it on the computer first.");
  }
  return value as Record<string, unknown>;
}

function hideSecrets(value: unknown, values: Map<string, unknown>, hidden = false, parent?: string): unknown {
  // Numbers under a secret name (a PIN, a numeric key) are hidden too; booleans and null say nothing.
  if (typeof value === "string" || (typeof value === "number" && hidden)) {
    if (!hidden && !SECRET_TEXT.test(value as string)) return value;
    const placeholder = `${PLACEHOLDER_PREFIX}${randomUUID()}__`;
    values.set(placeholder, value);
    return placeholder;
  }
  if (Array.isArray(value)) return value.map((item) => hideSecrets(item, values, hidden));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, hideSecrets(item, values, hiddenField(parent, key, hidden), key)]),
    );
  }
  return value;
}

/** A known secret moved to an ordinary field would be visible on the next read; refuse that move. */
function assertSecretsHidden(value: unknown, secrets: Set<unknown>, hidden = false, parent?: string): void {
  if (typeof value === "string") {
    if (secrets.has(value) && !hidden && !SECRET_TEXT.test(value)) {
      throw new Error("A hidden value was moved to a field that is not recognized as secret. Keep it in its original field or replace it with a new value.");
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertSecretsHidden(item, secrets, hidden);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) assertSecretsHidden(item, secrets, hiddenField(parent, key, hidden), key);
  }
}

function restoreSecrets(value: unknown, values: Map<string, unknown>): unknown {
  if (typeof value === "string") {
    const secret = values.get(value);
    if (secret !== undefined) return secret;
    if (value.startsWith(PLACEHOLDER_PREFIX)) throw new Error("A hidden-value placeholder is not from this read. Read the file again before saving.");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => restoreSecrets(item, values));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreSecrets(item, values)]));
  }
  return value;
}

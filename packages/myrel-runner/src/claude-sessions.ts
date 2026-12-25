import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type CliSession, MAX_CLI_SESSIONS } from "@myrel/protocol";
import { claudeOwnDir } from "./accounts";
import type { SessionStore } from "./config";

/** How much of a session's start is read for its first message, and how much of its end for its branch. */
const HEAD_BYTES = 512 * 1024;
const TAIL_BYTES = 64 * 1024;
/** A session file past this is not copied: it would not fit in memory comfortably. */
const MAX_COPY_BYTES = 256 * 1024 * 1024;
/** Claude Code shortens longer folder names with a hash of its own, so such folders are left out. */
const MAX_NAME = 200;
const SESSION_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;

/**
 * Where Claude Code keeps the sessions that ran in `cwd` (a real path), in a login's config folder:
 * a folder named after the path with everything but letters and digits as dashes. Null when it cannot tell.
 */
export function sessionsDir(cwd: string, configDir = claudeOwnDir()): string | null {
  const name = cwd.replace(/[^A-Za-z0-9]/g, "-");
  return name.length > MAX_NAME ? null : join(configDir, "projects", name);
}

type Entry = {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  entrypoint?: string;
  gitBranch?: string;
  message?: { content?: unknown };
};

/** The whole lines of a part of a session file, as far as they are JSON. */
function entries(text: string): Entry[] {
  return text.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === "object" ? [value as Entry] : [];
    } catch {
      return [];
    }
  });
}

/** What a person typed in this entry, or null: not a tool's result, a command's output or a note Claude Code added. */
function typed(e: Entry): string | null {
  if (e.type !== "user" || e.isMeta || e.isSidechain || e.isCompactSummary) return null;
  const content = e.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.flatMap((b: { type?: string; text?: string }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join(" ")
        : "";
  const line = text.replace(/\s+/g, " ").trim();
  return !line || /^(<[a-z-]+>|Caveat:|\[Request interrupted)/.test(line) ? null : line;
}

async function part(path: string, size: number, from: "head" | "tail"): Promise<string> {
  const length = Math.min(size, from === "head" ? HEAD_BYTES : TAIL_BYTES);
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, from === "head" ? 0 : size - length);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

/**
 * The person's own latest Claude Code sessions in a shared folder (its real path), newest first: the start of
 * the first message, when it was last used and its git branch. Sessions a program started (Myrel's own turns
 * among them) and those nobody wrote in are left out.
 */
export async function listClaudeSessions(folder: string, store: SessionStore): Promise<CliSession[]> {
  const dir = sessionsDir(folder);
  if (!dir) return [];
  const own = await store.ids();
  const files = await Promise.all(
    (await readdir(dir).catch(() => [])).map(async (name) => {
      const id = SESSION_FILE.exec(name)?.[1];
      if (!id || own.has(id)) return null;
      const path = join(dir, name);
      const s = await stat(path).catch(() => null);
      return s?.isFile() && s.size ? { id, path, size: s.size, at: s.mtimeMs } : null;
    }),
  );
  const newest = files.filter((f) => f !== null).sort((a, b) => b.at - a.at);
  const found: CliSession[] = [];
  for (const f of newest) {
    if (found.length === MAX_CLI_SESSIONS) break;
    const head = entries(await part(f.path, f.size, "head").catch(() => ""));
    if (head.some((e) => e.entrypoint?.startsWith("sdk"))) continue;
    const first = head.map(typed).find((t) => t !== null);
    if (!first) continue;
    const tail = f.size > HEAD_BYTES ? entries(await part(f.path, f.size, "tail").catch(() => "")) : head;
    const branch = tail.findLast((e) => e.gitBranch)?.gitBranch;
    found.push({ id: f.id, title: first.slice(0, 200), at: new Date(f.at).toISOString(), ...(branch && branch !== "HEAD" && { branch: branch.slice(0, 200) }) });
  }
  return found;
}

/**
 * Copies a session of `folder` to the one a turn works in, `cwd` (both real paths), under a new id, so the
 * turn continues from it while the person's own stays as it is. `configDir`: the login's the turn runs with.
 */
export async function copyClaudeSession(input: { id: string; folder: string; cwd: string; configDir?: string }): Promise<string> {
  const from = sessionsDir(input.folder);
  const to = sessionsDir(input.cwd, input.configDir);
  if (!from || !to) throw new Error("its folder's path is too long");
  const path = join(from, `${input.id}.jsonl`);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error("it is no longer on this computer");
  if (info.size > MAX_COPY_BYTES) throw new Error("it is too large");
  const id = randomUUID();
  const text = await readFile(path, "utf8");
  // One open in a terminal may be in the middle of writing its last line.
  const whole = text.slice(0, text.lastIndexOf("\n") + 1);
  await mkdir(to, { recursive: true, mode: 0o700 });
  await writeFile(join(to, `${id}.jsonl`), whole.replaceAll(`"sessionId":"${input.id}"`, `"sessionId":"${id}"`), { mode: 0o600, flag: "wx" });
  return id;
}

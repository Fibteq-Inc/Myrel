import {
  type Attachment,
  type AuthorKind,
  type Instructions,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_TEXT_FILE_SIZE,
  MEMORY_INDEX,
  type MarkMemoryInput,
  type MemoryEntry,
  MemoryName,
  type MemoryStatus,
  isValidFilePath,
  type KnowledgeKind,
  normalizeFilePath,
  type ProjectFile,
  UPLOADS_FOLDER,
} from "@myrel/protocol";
import { z } from "zod";
import { shellQuote } from "@myrel/runner-core";
import { type Tool, tool } from "../llm";

type Value = string | number | boolean | null;
type Sql = <T>(strings: TemplateStringsArray, ...values: Value[]) => T[];

type FileRow = {
  path: string;
  size: number;
  content_type: string;
  updated_at: string;
  updated_by_kind: AuthorKind;
  updated_by: string;
  marked: string | null;
};

type MemoryRow = {
  name: string;
  description: string;
  content: string;
  updated_at: string;
  updated_by_kind: AuthorKind;
  updated_by: string;
  status: MemoryStatus;
  stale_reason: string | null;
  verified_at: string | null;
  previous_content: string | null;
  previous_at: string | null;
};

export type Author = { kind: AuthorKind; id: string };

/** What every agent sees about the project's knowledge at the start of a turn. */
export type KnowledgeSnapshot = {
  instructions: string;
  memoryIndex: string;
  /** When the index was last written, if it exists. */
  memoryIndexAt?: string | null;
  memory: MemoryLine[];
  files: { path: string; size: number }[];
  /** Files beyond the ones listed. */
  moreFiles: number;
};

/** What an agent sees about a note before reading it: enough to tell how old it is and whether it was doubted. */
export type MemoryLine = Pick<MemoryEntry, "name" | "description"> &
  Partial<Pick<MemoryEntry, "updatedAt" | "updatedByKind" | "status" | "staleReason" | "verifiedAt">>;

/** Files listed in an agent's prompt; the rest it finds with list_files. */
const PROMPT_FILE_LIMIT = 60;
/** A read_file call returns at most this much text. */
const READ_CHAR_LIMIT = 60_000;
/** What one search_files call reads and returns at most; what it left out is said in the answer. */
const SEARCH = { files: 500, bytes: 50 * 1024 * 1024, fileBytes: 5 * 1024 * 1024, lines: 60, linesPerFile: 6, excerpt: 240, parallel: 6 };

/** The R2 key of a project file. Artifacts and other features use other prefixes. */
export function fileKey(projectId: string, path: string) {
  return `projects/${projectId}/files/${path}`;
}

/**
 * Project instructions, memory and the file index, kept in the ProjectAgent's
 * SQLite. File bytes live in R2 (FILES); this index is what lists and prompts read.
 */
export class KnowledgeStore {
  constructor(
    private readonly sql: Sql,
    private readonly bucket: R2Bucket | undefined,
    private readonly projectId: () => string,
    private readonly changed: (kind: KnowledgeKind) => void,
  ) {
    sql`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
    sql`CREATE TABLE IF NOT EXISTS memory (
      name TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by_kind TEXT NOT NULL,
      updated_by TEXT NOT NULL
    )`;
    // Columns added after the table first shipped: whether a note was doubted or checked, and the
    // content before its last change (memory_write replaces a note whole).
    const columns = new Set(sql<{ name: string }>`PRAGMA table_info(memory)`.map((c) => c.name));
    if (!columns.has("status")) sql`ALTER TABLE memory ADD COLUMN status TEXT NOT NULL DEFAULT 'ok'`;
    if (!columns.has("stale_reason")) sql`ALTER TABLE memory ADD COLUMN stale_reason TEXT`;
    if (!columns.has("verified_at")) sql`ALTER TABLE memory ADD COLUMN verified_at TEXT`;
    if (!columns.has("previous_content")) sql`ALTER TABLE memory ADD COLUMN previous_content TEXT`;
    if (!columns.has("previous_at")) sql`ALTER TABLE memory ADD COLUMN previous_at TEXT`;
    sql`CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY,
      size INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by_kind TEXT NOT NULL,
      updated_by TEXT NOT NULL
    )`;
    // Which thread wrote a file after it read text from outside the project (see external.ts): later
    // reads give it to agents as outside text too. Cleared when anyone else writes the file again.
    if (!sql<{ name: string }>`PRAGMA table_info(files)`.some((c) => c.name === "marked")) sql`ALTER TABLE files ADD COLUMN marked TEXT`;
  }

  // ---- Instructions ------------------------------------------------------

  getInstructions(): Instructions {
    const get = (key: string) => this.sql<{ value: string }>`SELECT value FROM settings WHERE key = ${key}`[0]?.value ?? null;
    return { text: get("instructions") ?? "", updatedAt: get("instructions_at"), updatedBy: get("instructions_by") };
  }

  setInstructions(text: string, by: Author): Instructions {
    const now = new Date().toISOString();
    for (const [key, value] of [
      ["instructions", text],
      ["instructions_at", now],
      ["instructions_by", by.id],
    ] as const) {
      this.sql`INSERT INTO settings (key, value) VALUES (${key}, ${value})
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
    }
    this.changed("instructions");
    return this.getInstructions();
  }

  /** A project-level value other features keep next to the instructions (memory upkeep's counters). */
  getSetting(key: string): string | null {
    return this.sql<{ value: string }>`SELECT value FROM settings WHERE key = ${key}`[0]?.value ?? null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null) this.sql`DELETE FROM settings WHERE key = ${key}`;
    else this.sql`INSERT INTO settings (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
  }

  // ---- Memory ------------------------------------------------------------

  listMemory(): MemoryEntry[] {
    return this.sql<MemoryRow>`SELECT * FROM memory ORDER BY name = ${MEMORY_INDEX} DESC, name`.map(toMemory);
  }

  getMemory(name: string): MemoryEntry | null {
    const [row] = this.sql<MemoryRow>`SELECT * FROM memory WHERE name = ${name}`;
    return row ? toMemory(row) : null;
  }

  /** Writes a note whole. A rewrite counts as fixed: it clears a stale mark, and the old content is kept once. */
  putMemory(name: string, input: { description: string; content: string }, by: Author): MemoryEntry {
    const now = new Date().toISOString();
    const content = withoutOwnHeading(name, input.description, input.content);
    const before = this.getMemory(name);
    const changed = !!before && before.content !== content;
    const previousContent = changed ? before.content : (before?.previousContent ?? null);
    const previousAt = changed ? before.updatedAt : (before?.previousAt ?? null);
    this.sql`INSERT INTO memory (name, description, content, updated_at, updated_by_kind, updated_by, status, stale_reason,
        verified_at, previous_content, previous_at)
      VALUES (${name}, ${input.description}, ${content}, ${now}, ${by.kind}, ${by.id}, ${"ok"}, ${null},
        ${before?.verifiedAt ?? null}, ${previousContent}, ${previousAt})
      ON CONFLICT(name) DO UPDATE SET description = excluded.description, content = excluded.content,
        updated_at = excluded.updated_at, updated_by_kind = excluded.updated_by_kind, updated_by = excluded.updated_by,
        status = excluded.status, stale_reason = excluded.stale_reason,
        previous_content = excluded.previous_content, previous_at = excluded.previous_at`;
    this.changed("memory");
    return this.getMemory(name)!;
  }

  /** Records that a note was checked and still holds, or that it may no longer be true. Content stays as it is. */
  markMemory(name: string, input: MarkMemoryInput): MemoryEntry | null {
    if (!this.getMemory(name)) return null;
    if (input.status === "ok") {
      this.sql`UPDATE memory SET status = 'ok', stale_reason = NULL, verified_at = ${new Date().toISOString()} WHERE name = ${name}`;
    } else {
      this.sql`UPDATE memory SET status = 'stale', stale_reason = ${input.reason} WHERE name = ${name}`;
    }
    this.changed("memory");
    return this.getMemory(name);
  }

  deleteMemory(name: string): boolean {
    const existed = !!this.getMemory(name);
    this.sql`DELETE FROM memory WHERE name = ${name}`;
    if (existed) this.changed("memory");
    return existed;
  }

  // ---- Files -------------------------------------------------------------

  listFiles(prefix = ""): ProjectFile[] {
    const rows = this.sql<FileRow>`SELECT * FROM files ORDER BY path`;
    return rows.filter((r) => r.path.startsWith(prefix)).map(toFile);
  }

  getFile(path: string): ProjectFile | null {
    const [row] = this.sql<FileRow>`SELECT * FROM files WHERE path = ${path}`;
    return row ? toFile(row) : null;
  }

  /**
   * Records a file whose bytes are already in R2 (uploads go straight from the API Worker to R2).
   * `marked`: the id of the marked thread that wrote it (see fileMarked).
   */
  recordFile(file: { path: string; size: number; contentType: string }, by: Author, marked: string | null = null): ProjectFile {
    const now = new Date().toISOString();
    this.sql`INSERT INTO files (path, size, content_type, updated_at, updated_by_kind, updated_by, marked)
      VALUES (${file.path}, ${file.size}, ${file.contentType}, ${now}, ${by.kind}, ${by.id}, ${marked})
      ON CONFLICT(path) DO UPDATE SET size = excluded.size, content_type = excluded.content_type,
        updated_at = excluded.updated_at, updated_by_kind = excluded.updated_by_kind, updated_by = excluded.updated_by,
        marked = excluded.marked`;
    this.changed("files");
    return this.getFile(file.path)!;
  }

  /** Bytes the project's files take, leaving out `except` (a file about to be replaced). */
  filesBytes(except?: string): number {
    return this.sql<{ n: number | null }>`SELECT SUM(size) AS n FROM files WHERE path != ${except ?? ""}`[0]?.n ?? 0;
  }

  /** The marked thread that last wrote this file, if one did (see recordFile). */
  fileMarked(path: string): string | null {
    return this.sql<{ marked: string | null }>`SELECT marked FROM files WHERE path = ${path}`[0]?.marked ?? null;
  }

  forgetFile(path: string): boolean {
    const existed = !!this.getFile(path);
    this.sql`DELETE FROM files WHERE path = ${path}`;
    if (existed) this.changed("files");
    return existed;
  }

  /**
   * Moves (renames) a file, or a folder with everything in it, keeping who wrote each file and when:
   * the content did not change. R2 has no rename, so the bytes are copied and the old keys deleted.
   * Nothing moves when the new name is taken by a file or a folder.
   */
  async moveFiles(from: string, to: string): Promise<{ moved: ProjectFile[] } | { error: MoveError }> {
    if (from === to) return { error: "same" };
    if (to.startsWith(`${from}/`)) return { error: "into_itself" };
    const file = this.getFile(from);
    const files = file ? [file] : this.listFiles(`${from}/`);
    if (files.length === 0) return { error: "not_found" };
    if (this.getFile(to) || this.listFiles(`${to}/`).length > 0) return { error: "exists" };
    const bucket = this.requireBucket();
    const projectId = this.projectId();
    const moved: string[] = [];
    for (const f of files) {
      const next = to + f.path.slice(from.length);
      const object = await bucket.get(fileKey(projectId, f.path));
      if (object) {
        // Passed through, not read into memory: a file can be most of what this object may use.
        await bucket.put(fileKey(projectId, next), object.body, { httpMetadata: object.httpMetadata });
        await bucket.delete(fileKey(projectId, f.path));
      }
      this.sql`UPDATE files SET path = ${next} WHERE path = ${f.path}`;
      moved.push(next);
    }
    this.changed("files");
    return { moved: moved.map((path) => this.getFile(path)!) };
  }

  /** Deletes a folder and every file in it; returns how many files went. */
  async deleteFolder(folder: string): Promise<number> {
    const files = this.listFiles(`${folder}/`);
    if (files.length === 0) return 0;
    const projectId = this.projectId();
    const keys = files.map((f) => fileKey(projectId, f.path));
    // R2 deletes up to 1000 keys per call.
    for (let i = 0; i < keys.length; i += 1000) await this.requireBucket().delete(keys.slice(i, i + 1000));
    for (const f of files) this.sql`DELETE FROM files WHERE path = ${f.path}`;
    this.changed("files");
    return files.length;
  }

  async writeText(path: string, content: string, by: Author, marked: string | null = null): Promise<ProjectFile> {
    const bytes = new TextEncoder().encode(content);
    if (bytes.byteLength > MAX_TEXT_FILE_SIZE) throw new Error("File is too large.");
    const contentType = contentTypeFor(path);
    await this.requireBucket().put(fileKey(this.projectId(), path), bytes, { httpMetadata: { contentType } });
    return this.recordFile({ path, size: bytes.byteLength, contentType }, by, marked);
  }

  /**
   * The lines containing `query` in the project's text files, newest file first. It reads the files
   * as they are, with no index to keep in step, so it stops at a budget (SEARCH) and says so.
   */
  async searchText(query: string, prefix = ""): Promise<FileSearch> {
    const wanted = foldText(query.trim());
    const result: FileSearch = { hits: [], searched: 0, skipped: 0, stopped: false };
    if (!wanted) return result;
    const texts = this.listFiles(prefix)
      .filter((f) => !isBinaryType(f.contentType))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const picked: ProjectFile[] = [];
    let bytes = 0;
    for (const f of texts) {
      if (picked.length >= SEARCH.files || f.size > SEARCH.fileBytes || bytes + f.size > SEARCH.bytes) {
        result.skipped++;
        continue;
      }
      picked.push(f);
      bytes += f.size;
    }
    let lines = 0;
    for (let i = 0; i < picked.length; i += SEARCH.parallel) {
      if (lines >= SEARCH.lines) {
        result.skipped += picked.length - i;
        result.stopped = true;
        break;
      }
      const batch = picked.slice(i, i + SEARCH.parallel);
      const contents = await Promise.all(batch.map((f) => this.readText(f.path)));
      for (const [j, text] of contents.entries()) {
        if (text === null) continue;
        result.searched++;
        const found = matchingLines(text, wanted);
        if (!found.length) continue;
        const path = batch[j]!.path;
        const room = Math.min(SEARCH.linesPerFile, SEARCH.lines - lines);
        if (room <= 0) {
          result.stopped = true;
          continue;
        }
        result.hits.push({ path, lines: found.slice(0, room), total: found.length, marked: !!this.fileMarked(path) });
        lines += Math.min(room, found.length);
      }
    }
    return result;
  }

  /** Text of a file, or null when it is binary or too large to hold as text. */
  async readText(path: string): Promise<string | null> {
    if ((this.getFile(path)?.size ?? 0) > MAX_TEXT_FILE_SIZE) return null;
    const object = await this.requireBucket().get(fileKey(this.projectId(), path));
    if (!object) return null;
    const bytes = new Uint8Array(await object.arrayBuffer());
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
      return text.includes("\u0000") ? null : text;
    } catch {
      return null;
    }
  }

  /** Message attachments: each path must be a file in the project. */
  attachmentsFor(paths: string[]): Attachment[] {
    return paths.map((path) => {
      const file = this.getFile(path);
      if (!file) throw new Error(`No file at ${path}`);
      return { path, name: path.split("/").at(-1)!, size: file.size, contentType: file.contentType };
    });
  }

  snapshot(): KnowledgeSnapshot {
    const memory = this.listMemory();
    const files = this.listFiles();
    const index = memory.find((m) => m.name === MEMORY_INDEX);
    return {
      instructions: this.getInstructions().text,
      memoryIndex: index?.content ?? "",
      memoryIndexAt: index?.updatedAt ?? null,
      memory: memory
        .filter((m) => m.name !== MEMORY_INDEX)
        .map(({ name, description, updatedAt, updatedByKind, status, staleReason, verifiedAt }) => ({
          name,
          description,
          updatedAt,
          updatedByKind,
          status,
          staleReason,
          verifiedAt,
        })),
      files: files.slice(0, PROMPT_FILE_LIMIT).map(({ path, size }) => ({ path, size })),
      moreFiles: Math.max(0, files.length - PROMPT_FILE_LIMIT),
    };
  }

  private requireBucket(): R2Bucket {
    if (!this.bucket) throw new Error("Project files are not set up on this server (no FILES R2 binding).");
    return this.bucket;
  }
}

/** One file with matching lines (`line` is 1-based); `total` counts all of them, `lines` holds the first few. */
export type FileHit = { path: string; lines: { line: number; text: string }[]; total: number; marked: boolean };
/** `skipped`: text files left unread because of the budget; `stopped`: it ended at the line limit. */
export type FileSearch = { hits: FileHit[]; searched: number; skipped: number; stopped: boolean };

/** Lower case without telling the Turkish i's apart, so "istanbul" finds "İstanbul" and "ISI" finds "ısı". */
export function foldText(text: string): string {
  return text.normalize("NFC").toLowerCase().replaceAll("i\u0307", "i").replaceAll("ı", "i");
}

/** The lines of `text` containing `wanted` (already folded), long ones cut around the match. */
export function matchingLines(text: string, wanted: string): FileHit["lines"] {
  const found: FileHit["lines"] = [];
  for (const [i, line] of text.split("\n").entries()) {
    const at = foldText(line).indexOf(wanted);
    if (at < 0) continue;
    const start = Math.max(0, Math.min(at - 80, line.length - SEARCH.excerpt));
    const cut = line.slice(start, start + SEARCH.excerpt).trim();
    found.push({ line: i + 1, text: `${start > 0 ? "…" : ""}${cut}${start + SEARCH.excerpt < line.length ? "…" : ""}` });
  }
  return found;
}

/** Content types that never read as text, so a search does not fetch them. SVG is text. */
function isBinaryType(contentType: string): boolean {
  return /^(image\/(?!svg)|audio\/|video\/|font\/|application\/(pdf|zip|gzip|vnd\.|msword))/i.test(contentType);
}

/** Why a move did not happen. */
export type MoveError = "not_found" | "exists" | "same" | "into_itself";

/** A fresh path in the uploads folder for a file named `name`. */
export function uploadPath(name: string): string {
  const clean =
    name
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f/\\]/g, "")
      .trim()
      .slice(-120) || "file";
  // Time first so uploads sort by when they arrived; the random part keeps same-name uploads apart.
  const stamp = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
  return `${UPLOADS_FOLDER}/${stamp}-${clean}`;
}

const TYPES: Record<string, string> = {
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/plain",
  tsx: "text/plain",
  py: "text/x-python",
  yaml: "text/yaml",
  yml: "text/yaml",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  // Media, so files an agent uploads with curl play in the preview.
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  vtt: "text/vtt",
  srt: "text/plain",
  zip: "application/zip",
  // Code that browsers upload as octet-stream still opens as text.
  sql: "text/plain",
  sh: "text/plain",
  diff: "text/plain",
  patch: "text/plain",
  toml: "text/plain",
  jsx: "text/plain",
  go: "text/plain",
  rs: "text/plain",
};

/** Content type from a file's extension; text written by agents is UTF-8. */
export function contentTypeFor(path: string, fallback = "text/plain"): string {
  const ext = path.split("/").at(-1)!.split(".").at(-1)!.toLowerCase();
  const type = TYPES[ext] ?? fallback;
  return type.startsWith("text/") && !type.includes("charset") ? `${type}; charset=utf-8` : type;
}

export function renderKnowledge(k: KnowledgeSnapshot): string {
  const parts: string[] = [];
  if (k.instructions.trim()) {
    parts.push(`## Project instructions (set by members; follow them)\n${k.instructions.trim()}`);
  }
  const indexAt = k.memoryIndexAt ? `; updated ${day(k.memoryIndexAt)}` : "";
  const memory = [
    k.memoryIndex.trim() ? `${MEMORY_INDEX} (index, shown in full${indexAt}):\n${k.memoryIndex.trim()}` : "(MEMORY is empty)",
    ...(k.memory.length ? ["", "Notes (when each was last written):"] : []),
    ...k.memory.map(memoryLine),
  ];
  parts.push(`## Project memory (notes kept across threads; read a file with memory_read)\n${memory.join("\n")}`);
  const files = k.files.map((f) => `- ${f.path} (${formatSize(f.size)})`);
  // No count: it changed with every upload anywhere in the project, and with it this whole section
  // (a resumed session got it again, and the provider's prompt cache missed from here on).
  if (k.moreFiles) files.push("- …and more (use list_files)");
  parts.push(`## Project files (shared folder; read_file / write_file)\n${files.join("\n") || "(no files yet)"}`);
  return parts.join("\n\n");
}

/** One note in the prompt: name, age, a stale mark if someone doubted it, and when to read it. */
export function memoryLine(m: MemoryLine): string {
  const stale = m.status === "stale" ? ` [MAY BE STALE: ${m.staleReason || "no reason given"}]` : "";
  // Without the day it was last checked: upkeep marks many notes at once, which changed the list
  // (and so every prompt after it) without changing what a note says. memory_read still shows it.
  return `- ${m.name}${stale}${noteAge(m, { checked: false })}: ${m.description || "(no description)"}`;
}

function noteAge(m: Pick<MemoryLine, "updatedAt" | "updatedByKind" | "verifiedAt">, opts: { checked?: boolean } = {}): string {
  if (!m.updatedAt) return "";
  const by = m.updatedByKind === "user" ? "a member" : "Myrel";
  const checked = opts.checked !== false && m.verifiedAt && m.verifiedAt > m.updatedAt ? `, checked ${day(m.verifiedAt)}` : "";
  return ` (${day(m.updatedAt)}, ${by}${checked})`;
}

const day = (iso: string) => iso.slice(0, 10);

/**
 * Agents often start a note with its own name and description, which memory_read already shows
 * above it, so the note read back showed them twice. Drops that heading (and the description line
 * under it) before the note is stored.
 */
export function withoutOwnHeading(name: string, description: string, content: string): string {
  const lines = content.split("\n");
  let i = 0;
  const skipBlank = () => {
    while (i < lines.length && !lines[i]!.trim()) i++;
  };
  skipBlank();
  if (lines[i]?.trim() !== `# ${name}`) return content;
  i++;
  skipBlank();
  if (description.trim() && lines[i]?.trim() === `(${description.trim()})`) {
    i++;
    skipBlank();
  }
  return lines.slice(i).join("\n");
}

/**
 * Index lines like "- deploy: ..." that name other notes. Every note is listed under the index with
 * its description already, so an index that lists them goes stale the moment a note changes.
 */
export function indexListsNotes(content: string, names: string[]): number {
  const known = new Set(names.filter((n) => n !== MEMORY_INDEX));
  let n = 0;
  for (const line of content.split("\n")) {
    const m = /^\s*[-*]\s+\**`?([^\s:`*]+)`?\**\s*:/.exec(line);
    if (m && known.has(m[1]!)) n++;
  }
  return n;
}

const STATUS_WORDS = /\b(?:merged?|open(?:ed)?|closed|pending|released|deployed|published|live|draft|on npm)\b|açık|yayında|kapandı/i;
const ISSUE_REF = /(?:#|\bPR\s?)\d+/i;
const VERSION = /\bv?\d+\.\d+\.\d+\b/;
/** A note with this many status-looking lines gets a nudge back to decisions. */
export const STATUS_LINES_WARN = 2;

/**
 * Lines that read like a snapshot of the work rather than a decision: a pull request or issue
 * number next to its state ("PR #12 merged", "#40 still open"), or a version number. A hint for
 * memory_write's reply, not a rule: a line can cite a pull request as the reason for a decision.
 */
export function statusLines(content: string): number {
  let n = 0;
  for (const line of content.split("\n")) {
    if ((ISSUE_REF.test(line) && STATUS_WORDS.test(line)) || VERSION.test(line)) n++;
  }
  return n;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** How the knowledge tools reach the store: directly in the ProjectAgent, over RPC from a ThreadAgent. */
export type KnowledgeHost = {
  memoryRead(name: string): Promise<MemoryEntry | null> | MemoryEntry | null;
  memoryWrite(name: string, description: string, content: string): Promise<unknown> | unknown;
  memoryMark(name: string, input: MarkMemoryInput): Promise<MemoryEntry | null> | MemoryEntry | null;
  memoryDelete(name: string): Promise<boolean> | boolean;
  memoryNames(): Promise<string[]> | string[];
  listFiles(prefix: string): Promise<ProjectFile[]> | ProjectFile[];
  readText(path: string): Promise<{ found: boolean; text: string | null; size: number }>;
  writeText(path: string, content: string): Promise<ProjectFile>;
  searchText(query: string, prefix: string): Promise<FileSearch>;
  /** How a file's text reaches the agent: wrapped as outside text when it may be (see the thread agent). */
  quote?(path: string, text: string): Promise<string>;
  /**
   * A short-lived link to download (get) or upload (put) one file with curl. Only harness agents,
   * which have a shell, get it; without it binary files stay out of reach.
   */
  fileLink?(path: string, mode: "get" | "put"): Promise<string | null>;
};

/**
 * The instructions with one passage changed: `find` must be there exactly once; empty, `replace` goes
 * at the end. Checked when the card is posted and again when it is allowed, as people may edit them meanwhile.
 */
export function editInstructions(text: string, { find, replace }: { find: string; replace: string }): string {
  if (!find.trim() && !replace.trim()) throw new Error("Give the passage to change, or the text to add.");
  if (find === replace) throw new Error("The passage and its replacement are the same.");
  let next: string;
  if (!find.trim()) next = text.trim() ? `${text.trimEnd()}\n\n${replace.trim()}` : replace.trim();
  else {
    const parts = text.split(find);
    if (parts.length === 1) throw new Error("The project instructions do not have that passage; they may have changed. Copy it exactly as they have it now.");
    if (parts.length > 2) throw new Error("That passage is in the project instructions more than once; copy more of the text around it.");
    next = parts.join(replace).trim();
  }
  if (next.length > MAX_INSTRUCTIONS_LENGTH) throw new Error(`The instructions would be ${next.length} characters long; at most ${MAX_INSTRUCTIONS_LENGTH} fit.`);
  return next;
}

/** A thread agent's way to change the project instructions; the thread agent puts every call to a person on a card first. */
export function instructionTools(host: { change(edit: { find: string; replace: string }): Promise<void> }): Tool[] {
  return [
    tool({
      name: "change_instructions",
      description:
        "Propose a change to the project instructions, which every agent in the project follows. It always goes to a person on a card that shows the text before and after; Myrel makes it once they allow it. Use it only when a person asks for it or sets a rule all work must follow; what you learned or decided yourself goes in memory.",
      input: z.object({
        find: z.string().max(MAX_INSTRUCTIONS_LENGTH).describe("The passage to change, copied exactly from the project instructions. Empty to add text at the end."),
        replace: z.string().max(MAX_INSTRUCTIONS_LENGTH).describe("What it becomes. Empty to remove the passage."),
      }),
      run: async (edit) => {
        await host.change(edit);
        return "Changed the project instructions.";
      },
    }),
  ];
}

export const KNOWLEDGE_GUIDE = `Project knowledge:
- Project instructions are set by members. Follow them in everything you do.
- Project memory is shared by every agent in this project and outlives this conversation. It keeps what stays true as the project moves on: decisions people made and why, the direction the project is taking, how people want you to work, and facts a later agent would otherwise have to ask again or rediscover (a name, an address, a constraint, something tried and dropped and why). It is not a status board: do not write pull request or issue numbers with their state (open, merged, closed), version numbers, what is released, deployed or live, "open since", "not built yet" or other snapshots of the work, which go out of date within days. That state is kept current elsewhere: pull requests, CI and releases on GitHub and in the thread's PR tab, versions in the repository and the package registry, ongoing work in its thread; look it up there when you need it. A pull request or version goes in a note only as the reason behind a decision, never as its state. Keep one memory file per subject (memory_write replaces the whole file, so read it first and keep what is still true). Every note is listed for every agent with its description and date, so make the description say when to read it and the decision or fact it holds; keep MEMORY short and for project-wide rules, not a list of the other notes. Date each decision ("chosen on 2026-10-22"), never just "now". Do not save what only matters to this conversation, and never save secrets.
- Memory goes stale. When a note disagrees with what you see (the code, a file, a newer decision), fix it in the same turn, and when you rewrite a note, drop any live status lines it still carries. When you cannot tell whether it still holds, or it no longer applies, mark it with memory_mark as stale with the reason instead of deleting it; a person deletes it, or you do once they agreed. When you checked a note and it still holds, memory_mark it ok.
- Project files are the project's shared folder. Files people attach to messages land in uploads/. Read a file before relying on it (read_file hands you a download command for images, PDFs and other binary files); put results others will need in a file under a folder named for the work (write_file for text, file_upload_url for anything else), and mention it in your reply as a link with its path, such as [rapor.md](notes/rapor.md), which opens it for people.`;

export function knowledgeTools(host: KnowledgeHost): Tool[] {
  return [
    tool({
      name: "memory_read",
      description: "Read a project memory file in full.",
      input: z.object({ name: z.string() }),
      run: async ({ name }) => {
        const entry = await host.memoryRead(name.trim());
        if (!entry) throw new Error(`No memory file named ${name}.`);
        const stale = entry.status === "stale" ? `\nMAY BE STALE: ${entry.staleReason || "no reason given"}` : "";
        return `# ${entry.name}\n${entry.description ? `(${entry.description})\n` : ""}Last written${noteAge(entry)}.${stale}\n\n${entry.content}`;
      },
    }),
    tool({
      name: "memory_write",
      description: `Create or replace a project memory file: decisions and their reasons, direction and lasting facts, not live status (pull request or merge state, versions, what is open or released). Use name "${MEMORY_INDEX}" for the short index everyone reads.`,
      input: z.object({
        name: MemoryName,
        description: z.string().max(300).describe("One line saying when to read this file and the decision or fact it holds; every agent sees it."),
        content: z.string().max(16_000),
      }),
      run: async ({ name, description, content }) => {
        await host.memoryWrite(name, description, content);
        const warnings: string[] = [];
        if (name === MEMORY_INDEX) {
          const listed = indexListsNotes(content, await host.memoryNames());
          if (listed >= 3) {
            warnings.push(
              `It lists ${listed} other notes by name, but every note is already shown under the index with its description and date, so these lines only drift out of step. Keep MEMORY for project-wide rules and put each note's key fact in its description.`,
            );
          }
        }
        const status = statusLines(`${description}\n${content}`);
        if (status >= STATUS_LINES_WARN) {
          warnings.push(
            `${status} lines look like live status (a pull request's state or a version number). That state goes out of date within days and is kept current on GitHub and in the PR tab; keep the decision and its reason here and drop the status, unless a line is the reason behind a decision.`,
          );
        }
        return [`Saved memory ${name}.`, ...warnings].join(" ");
      },
    }),
    tool({
      name: "memory_mark",
      description:
        "Mark a project memory file as checked (status ok: you verified it still holds) or stale (it may no longer be true; give the reason). The content stays; people see the mark.",
      input: z.object({
        name: z.string(),
        status: z.enum(["ok", "stale"]),
        reason: z.string().max(300).optional().describe("Why it may be stale, e.g. \"the setting was removed from the code\". Required for stale."),
      }),
      run: async ({ name, status, reason }) => {
        if (status === "stale" && !reason?.trim()) throw new Error("Say why the note may be stale.");
        const entry = await host.memoryMark(name.trim(), status === "ok" ? { status } : { status, reason: reason!.trim() });
        if (!entry) throw new Error(`No memory file named ${name}.`);
        return status === "ok" ? `Marked ${name} as checked.` : `Marked ${name} as stale.`;
      },
    }),
    tool({
      name: "memory_delete",
      description:
        "Delete a project memory file. Only notes marked stale with memory_mark can be deleted, and only once a person agreed or the note is plainly wrong.",
      input: z.object({ name: z.string() }),
      run: async ({ name }) => {
        const entry = await host.memoryRead(name.trim());
        if (!entry) return `No memory file named ${name}.`;
        if (entry.status !== "stale") {
          throw new Error(`${name} is not marked stale. Fix it with memory_write, or mark it stale with memory_mark and the reason; it is deleted once a person agrees.`);
        }
        return (await host.memoryDelete(name.trim())) ? `Deleted ${name}.` : `No memory file named ${name}.`;
      },
    }),
    tool({
      name: "list_files",
      description: "List project files, optionally under a folder.",
      input: z.object({ folder: z.string().optional() }),
      run: async ({ folder }) => {
        const prefix = folder ? `${normalizeFilePath(folder)}/` : "";
        const files = await host.listFiles(prefix === "/" ? "" : prefix);
        if (files.length === 0) return "No files.";
        return files.map((f) => `${f.path} · ${formatSize(f.size)} · ${f.contentType} · ${f.updatedAt}`).join("\n");
      },
    }),
    tool({
      name: "search_files",
      description:
        "Find which project files contain a word or phrase, with the matching lines. Case does not matter; it is matched as written, not as a pattern. Text files only: PDFs, Office files and images are not searched.",
      input: z.object({
        query: z.string().min(2).max(200),
        folder: z.string().optional().describe("Only files under this folder."),
      }),
      run: async ({ query, folder }) => {
        const clean = folder ? normalizeFilePath(folder) : "";
        const { hits, searched, skipped, stopped } = await host.searchText(query, clean ? `${clean}/` : "");
        const parts: string[] = [];
        for (const h of hits) {
          const more = h.total > h.lines.length ? ` (first ${h.lines.length} of ${h.total} matching lines)` : "";
          if (h.marked) {
            // Quoting it would mark this thread for a file it may not even need; read_file does when it is opened.
            parts.push(`${h.path}${more}: lines ${h.lines.map((l) => l.line).join(", ")}. A thread that read outside text wrote it, so its lines are not shown; read_file opens it.`);
            continue;
          }
          const text = h.lines.map((l) => `${l.line}: ${l.text}`).join("\n");
          parts.push(`${h.path}${more}\n${host.quote ? await host.quote(h.path, text) : text}`);
        }
        const notes = [
          `Searched ${searched} text ${searched === 1 ? "file" : "files"}.`,
          ...(skipped ? [`${skipped} more were not searched (too large, or past the limit of one search); pass a folder to narrow it.`] : []),
          ...(stopped ? [`It stopped after ${SEARCH.lines} matching lines and there may be more; use a longer phrase or a folder.`] : []),
        ].join(" ");
        return `${parts.length ? parts.join("\n\n") : `Nothing matches "${query}".`}\n\n${notes}`;
      },
    }),
    tool({
      name: "read_file",
      description: "Read a text file from the project files. Long files come back in pages of lines.",
      input: z.object({
        path: z.string(),
        offset: z.number().int().min(0).optional().describe("First line to return, 0-based."),
        limit: z.number().int().min(1).max(5000).optional().describe("Lines to return (default 1000)."),
      }),
      run: async ({ path, offset = 0, limit = 1000 }) => {
        const clean = checkedPath(path);
        const { found, text, size } = await host.readText(clean);
        if (!found) throw new Error(`No file at ${clean}.`);
        if (text === null) {
          const link = await host.fileLink?.(clean, "get");
          const kind = size > MAX_TEXT_FILE_SIZE ? "too large to read here" : "a binary file";
          // Uploads carry a time stamp prefix; the original name is the useful one locally.
          const base = clean.split("/").at(-1)!;
          // The name is whoever uploaded the file's: quoted for the shell, never run as part of the command.
          const name = (clean.startsWith(`${UPLOADS_FOLDER}/`) ? base.replace(/^[0-9a-z]+-/, "") : base).replace(/[\u0000-\u001f\u007f]/g, "");
          return link
            ? `${clean} is ${kind} (${formatSize(size)}). Download it into your working folder to use it (the link works for ${FILE_LINK_MINUTES} minutes):\ncurl -fsSL -o ${shellQuote(`./${name}`)} ${shellQuote(link)}`
            : `${clean} is ${kind} (${formatSize(size)}); it cannot be read as text.`;
        }
        const lines = text.split("\n");
        let page = lines.slice(offset, offset + limit).join("\n");
        if (page.length > READ_CHAR_LIMIT) page = `${page.slice(0, READ_CHAR_LIMIT)}\n[…cut at ${READ_CHAR_LIMIT} characters]`;
        const end = Math.min(lines.length, offset + limit);
        const more = end < lines.length ? `\n[lines ${offset + 1}-${end} of ${lines.length}; pass offset ${end} for more]` : "";
        return host.quote ? host.quote(clean, page + more) : page + more;
      },
    }),
    tool({
      name: "write_file",
      description: "Create or replace a text file in the project files.",
      input: z.object({ path: z.string().describe("Path inside the project files, e.g. notes/plan.md"), content: z.string() }),
      run: async ({ path, content }) => {
        const file = await host.writeText(checkedPath(path), content);
        return `Wrote ${file.path} (${formatSize(file.size)}).`;
      },
    }),
    ...(host.fileLink
      ? [
          tool({
            name: "file_upload_url",
            description:
              "Get a command that uploads a file from your working folder (an image, a PDF, a build) into the project files. Use write_file for text.",
            input: z.object({ path: z.string().describe("Where it goes in the project files, e.g. reports/chart.png") }),
            run: async ({ path }) => {
              const clean = checkedPath(path);
              const link = await host.fileLink!(clean, "put");
              if (!link) throw new Error("This server cannot hand out file links (it does not know its own address).");
              return `Run this within ${FILE_LINK_MINUTES} minutes, with your file in place of LOCAL_FILE:\ncurl -fsS -X PUT --data-binary @LOCAL_FILE "${link}"`;
            },
          }),
        ]
      : []),
  ];
}

// ---- Signed file links ----------------------------------------------------

export const FILE_LINK_MINUTES = 60;

/** put-folder: any file under the folder `path`, named by the request's `name`; for a visual check's uploads. */
/** get-folder: the list of files under the folder `path`, each with its own get link. */
/** marked: the id of the marked thread a put link is for; what it stores is marked (see recordFile). */
type LinkClaims = { projectId: string; path: string; mode: "get" | "put" | "put-folder" | "get-folder"; by: string; exp: number; marked?: string };

async function linkKey(env: { BETTER_AUTH_SECRET: string }): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`myrel-file-links:${env.BETTER_AUTH_SECRET}`);
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const claimsText = (c: LinkClaims) => [c.projectId, c.path, c.mode, c.by, String(c.exp), ...(c.marked ? [`marked:${c.marked}`] : [])].join("\n");

/** A link that lets whoever holds it get or put one project file until it expires. */
export async function signFileLink(
  env: { BETTER_AUTH_SECRET: string },
  origin: string,
  claims: Omit<LinkClaims, "exp">,
  now = Date.now(),
  minutes = FILE_LINK_MINUTES,
): Promise<string> {
  const full = { ...claims, exp: Math.floor(now / 1000) + minutes * 60 };
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await linkKey(env), new TextEncoder().encode(claimsText(full))));
  const query = new URLSearchParams({ path: full.path, by: full.by, exp: String(full.exp), ...(full.marked && { marked: full.marked }), sig: base64url(sig) });
  return `${origin}/api/file-links/${encodeURIComponent(full.projectId)}?${query}`;
}

export async function verifyFileLink(env: { BETTER_AUTH_SECRET: string }, c: LinkClaims & { sig: string }): Promise<boolean> {
  if (!Number.isFinite(c.exp) || c.exp * 1000 < Date.now() || !c.by) return false;
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = Uint8Array.from(atob(c.sig.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await linkKey(env), sig, new TextEncoder().encode(claimsText(c)));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function checkedPath(input: string): string {
  const path = normalizeFilePath(input);
  if (!isValidFilePath(path)) throw new Error(`Invalid path "${input}". Use a path like notes/plan.md.`);
  return path;
}

function toMemory(r: MemoryRow): MemoryEntry {
  return {
    name: r.name,
    description: r.description,
    content: r.content,
    updatedAt: r.updated_at,
    updatedByKind: r.updated_by_kind,
    updatedBy: r.updated_by,
    status: r.status === "stale" ? "stale" : "ok",
    staleReason: r.stale_reason,
    verifiedAt: r.verified_at,
    previousContent: r.previous_content,
    previousAt: r.previous_at,
  };
}

function toFile(r: FileRow): ProjectFile {
  return {
    path: r.path,
    size: r.size,
    contentType: r.content_type,
    updatedAt: r.updated_at,
    updatedByKind: r.updated_by_kind,
    updatedBy: r.updated_by,
  };
}

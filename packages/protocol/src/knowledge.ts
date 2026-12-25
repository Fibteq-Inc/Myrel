import { z } from "zod";
import { AuthorKind, Timestamp } from "./models";
import { FilePath } from "./paths";

/**
 * Project knowledge: what every agent in a project reads before it works.
 * Instructions are set by members; memory is notes agents (and members) keep;
 * files are the project's shared folder, stored in R2.
 */

export const MAX_INSTRUCTIONS_LENGTH = 16_000;
export const MAX_MEMORY_LENGTH = 16_000;
/**
 * Largest file in the project files. Cloudflare takes request bodies up to 100 MB (100,000,000 bytes)
 * on its Free and Pro plans, and an upload is one request.
 */
export const MAX_FILE_SIZE = 95 * 1024 * 1024;
/** Largest file read or written as text, which holds all of it in memory. */
export const MAX_TEXT_FILE_SIZE = 25 * 1024 * 1024;
/** Most files one folder upload takes. */
export const MAX_FOLDER_UPLOAD = 1000;
/** Most attachments on one message. */
export const MAX_ATTACHMENTS = 10;
/** Folder message uploads land in, inside the project files. */
export const UPLOADS_FOLDER = "uploads";
/** The memory file every agent reads in full; the others it sees by name and description. */
export const MEMORY_INDEX = "MEMORY";

export const ProjectFile = z.object({
  path: FilePath,
  size: z.number().int().nonnegative(),
  contentType: z.string(),
  updatedAt: Timestamp,
  updatedByKind: AuthorKind,
  updatedBy: z.string(),
});
export type ProjectFile = z.infer<typeof ProjectFile>;

/** Moving or renaming a file, or a folder with everything in it. */
export const MoveFileInput = z.object({ from: FilePath, to: FilePath });
export type MoveFileInput = z.infer<typeof MoveFileInput>;

export const MemoryName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u, "Use letters, numbers, spaces, dots, dashes or underscores");

/** `stale`: someone found the note may no longer be true; it stays until a person deletes or fixes it. */
export const MemoryStatus = z.enum(["ok", "stale"]);
export type MemoryStatus = z.infer<typeof MemoryStatus>;

export const MemoryEntry = z.object({
  name: MemoryName,
  /** One line saying when to read it. */
  description: z.string().max(300),
  content: z.string().max(MAX_MEMORY_LENGTH),
  updatedAt: Timestamp,
  updatedByKind: AuthorKind,
  updatedBy: z.string(),
  status: MemoryStatus.default("ok"),
  /** Why it was marked stale. */
  staleReason: z.string().max(300).nullable().default(null),
  /** When someone last checked it still holds, without changing it. */
  verifiedAt: Timestamp.nullable().default(null),
  /** The content before the last change, so a bad rewrite can be undone. */
  previousContent: z.string().nullable().default(null),
  previousAt: Timestamp.nullable().default(null),
});
export type MemoryEntry = z.infer<typeof MemoryEntry>;

export const PutMemoryInput = MemoryEntry.pick({ description: true, content: true });
export type PutMemoryInput = z.infer<typeof PutMemoryInput>;

/** Marks a note checked (still true) or stale (may no longer be true, with why). */
export const MarkMemoryInput = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok") }),
  z.object({ status: z.literal("stale"), reason: z.string().trim().min(1).max(300) }),
]);
export type MarkMemoryInput = z.infer<typeof MarkMemoryInput>;

export const Instructions = z.object({
  text: z.string().max(MAX_INSTRUCTIONS_LENGTH),
  updatedAt: Timestamp.nullable(),
  updatedBy: z.string().nullable(),
});
export type Instructions = z.infer<typeof Instructions>;

export const PutInstructionsInput = Instructions.pick({ text: true });

/** What changed, so clients refetch only that list. */
export const KnowledgeKind = z.enum(["files", "memory", "instructions"]);
export type KnowledgeKind = z.infer<typeof KnowledgeKind>;

/**
 * Memory upkeep: a thread that checks the project's notes against the project now and then, started
 * after enough threads finished. `auto` runs it only where it costs nothing extra: projects with a
 * local folder, whose CLI does the work.
 */
export const MemoryUpkeepMode = z.enum(["auto", "on", "off"]);
export type MemoryUpkeepMode = z.infer<typeof MemoryUpkeepMode>;

export const MemoryUpkeepState = z.object({
  mode: MemoryUpkeepMode,
  /** Whether it runs on its own, given the mode and where the project's tasks run. */
  active: z.boolean(),
  lastRunAt: Timestamp.nullable(),
  /** Threads finished since the last upkeep; it starts at `threadsNeeded`. */
  threadsSince: z.number().int().nonnegative(),
  threadsNeeded: z.number().int().positive(),
  /** The upkeep thread still open, if any. */
  threadId: z.string().nullable(),
});
export type MemoryUpkeepState = z.infer<typeof MemoryUpkeepState>;

export const PutMemoryUpkeepInput = z.object({ mode: MemoryUpkeepMode });

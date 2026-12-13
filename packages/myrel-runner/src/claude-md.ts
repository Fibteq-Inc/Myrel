import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/** The files Claude Code reads as a folder's instructions, in its order. */
const NAMES = ["CLAUDE.md", join(".claude", "CLAUDE.md"), "CLAUDE.local.md"];
/** How deep `@file` imports go, as in Claude Code. */
const MAX_DEPTH = 5;
const MAX_FILE = 100_000;
const MAX_TOTAL = 200_000;

/**
 * The instructions Claude Code would read from a folder and the folders above it (CLAUDE.md,
 * .claude/CLAUDE.md, CLAUDE.local.md, with their `@file` imports), for a turn that runs without the
 * project's own settings (see the claude adapter). An import is read only from inside the folder of the
 * file that names it, so a file in the repository cannot pull in one from elsewhere on the computer.
 * Empty when there are none.
 */
export async function projectInstructions(cwd: string): Promise<string> {
  const home = resolve(homedir());
  const dirs: string[] = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    // The home folder's own CLAUDE.md is the person's user instructions, which Claude Code still reads.
    if (dir !== home) dirs.unshift(dir);
    if (dirname(dir) === dir || existsSync(join(dir, ".git")) || dir === home) break;
  }
  const parts: string[] = [];
  let total = 0;
  for (const dir of dirs) {
    for (const name of NAMES) {
      const path = join(dir, name);
      const text = await expand(path, dir, 0, new Set());
      if (text === null || !text.trim()) continue;
      const part = `Contents of ${path} (project instructions, checked into the codebase):\n\n${text.trim()}`;
      if (total + part.length > MAX_TOTAL) return parts.join("\n\n");
      parts.push(part);
      total += part.length;
    }
  }
  return parts.join("\n\n");
}

/** A file's text with its `@file` imports added after it; null when it cannot be read. */
async function expand(path: string, root: string, depth: number, seen: Set<string>): Promise<string | null> {
  const real = await realpath(path).catch(() => null);
  if (!real || seen.has(real) || !inside(await realpath(root).catch(() => root), real)) return null;
  const info = await stat(real).catch(() => null);
  if (!info?.isFile() || info.size > MAX_FILE) return null;
  seen.add(real);
  const text = await readFile(real, "utf8").catch(() => null);
  if (text === null) return null;
  if (depth >= MAX_DEPTH) return text;
  const imported: string[] = [];
  for (const target of imports(text)) {
    const file = target.startsWith("~/") ? join(homedir(), target.slice(2)) : resolve(dirname(path), target);
    const more = await expand(file, root, depth + 1, seen);
    if (more?.trim()) imported.push(`Contents of ${file}:\n\n${more.trim()}`);
  }
  return [text, ...imported].join("\n\n");
}

/** The `@path` imports of a text, outside code blocks and code spans. */
export function imports(text: string): string[] {
  const found: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w.~/-]*[\w-][\w.~/-]*)/g)) {
      if (!found.includes(m[1]!)) found.push(m[1]!);
    }
  }
  return found;
}

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

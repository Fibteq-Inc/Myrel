import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, parse } from "node:path";
import type { RunnerDirListing } from "@myrel/protocol";

const MAX_DIRS = 1000;

/**
 * The folders inside `path` (the home folder when absent), for the folder
 * picker in the web app. Only folder names are sent, never files or their
 * contents. Hidden folders are left out.
 */
export async function listDirs(path?: string): Promise<RunnerDirListing> {
  const home = homedir();
  const target = await realpath(path ? checkAbsolute(path) : home);
  const entries = await readdir(target, { withFileTypes: true });
  const dirs = entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
    .map((e) => ({ name: e.name, path: join(target, e.name) }));
  // Symlinks only count when they point at a folder.
  const real = await Promise.all(
    dirs.map(async (d) => ((await stat(d.path).catch(() => null))?.isDirectory() ? d : null)),
  );
  const listed = real.filter((d) => d !== null);
  listed.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const parent = dirname(target);
  return { path: target, parent: parent === target ? null : parent, home, dirs: listed.slice(0, MAX_DIRS) };
}

/**
 * Makes a folder named `name` inside `parent`, from the folder picker, and returns its listing so
 * the picker opens it. Only a single name is taken, never a path, and an existing folder is
 * refused rather than reused.
 */
export async function createDir(parent: string, name: string): Promise<RunnerDirListing> {
  const clean = name.trim();
  if (!clean || clean === "." || clean === ".." || /[\\/\0]/.test(clean) || clean.length > 255) {
    throw new Error("Give the new folder a name without / or \\.");
  }
  if (platform() === "win32" && /[<>:"|?*]|[. ]$/.test(clean)) {
    throw new Error('A folder name on Windows cannot contain < > : " | ? * or end with a dot or space.');
  }
  const where = await realpath(checkAbsolute(parent)).catch(() => {
    throw new Error(`${parent} does not exist on this computer.`);
  });
  const path = join(where, clean);
  await mkdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error(`${clean} already exists here.`);
    if (error.code === "EACCES" || error.code === "EPERM") throw new Error(`This computer does not allow making folders in ${where}.`);
    throw error;
  });
  return listDirs(path);
}

/**
 * Checks a folder the web app asked to share and returns its real path. The
 * filesystem root and the home folder itself are refused: a project should
 * get one project's folder, not the whole disk.
 */
export async function shareableFolder(path: string): Promise<string> {
  const real = await realpath(checkAbsolute(path)).catch(() => {
    throw new Error(`${path} does not exist on this computer.`);
  });
  if (!(await stat(real)).isDirectory()) throw new Error(`${path} is not a folder.`);
  if (real === parse(real).root || real === (await realpath(homedir()))) {
    throw new Error("Pick a project folder, not your whole home folder or disk.");
  }
  return real;
}

function checkAbsolute(path: string): string {
  if (!isAbsolute(path)) throw new Error(`${path} is not a full path.`);
  return path;
}

import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import type { RunnerDirListing } from "@myrel/protocol";
import { claudeOwnDir } from "./accounts";
import { cursorConfigDir } from "./clis";
import { runnerHome } from "./config";
import { codexHome } from "./limits";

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
 * Folders under the home folder that hold keys, passwords or sign-ins: SSH and GPG keys, cloud and
 * cluster credentials, and the agent CLIs' own logins and settings.
 */
const SENSITIVE_HOME_DIRS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  join(".config", "gcloud"),
  join(".config", "gh"),
  ".kube",
  ".docker",
  ".password-store",
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  join(".config", "opencode"),
  join(".local", "share", "opencode"),
  join("Library", "Keychains"),
];

/**
 * The folders a project may never get, as real paths where they exist: the ones above, the runner's
 * own folder (its device token), the CLIs' config folders wherever they were moved to, and `extra`
 * (e.g. other Claude Code logins' folders).
 */
async function sensitiveFolders(home: string, extra: string[]): Promise<string[]> {
  const paths = [
    ...SENSITIVE_HOME_DIRS.map((dir) => join(home, dir)),
    runnerHome(),
    claudeOwnDir(),
    codexHome(),
    cursorConfigDir(),
    ...extra,
  ];
  return Promise.all(paths.map(async (path) => realpath(path).catch(() => resolve(path))));
}

/** Whether `path` is `folder` or inside it. */
function within(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Checks a folder the web app asked to share and returns its real path. Refused: the filesystem root,
 * the home folder and the folders above it (a project should get one project's folder, not the whole
 * disk), and folders holding keys or sign-ins, anything inside them or any folder containing one.
 * `extra` adds more folders of that kind.
 */
export async function shareableFolder(path: string, extra: string[] = []): Promise<string> {
  const real = await realpath(checkAbsolute(path)).catch(() => {
    throw new Error(`${path} does not exist on this computer.`);
  });
  if (!(await stat(real)).isDirectory()) throw new Error(`${path} is not a folder.`);
  const home = await realpath(homedir());
  if (real === parse(real).root || within(home, real)) {
    throw new Error("Pick a project folder, not your whole home folder or disk.");
  }
  for (const folder of await sensitiveFolders(home, extra)) {
    if (within(real, folder)) {
      throw new Error(`${real} holds keys or sign-ins (${folder}), so Myrel does not share it. Pick a project folder.`);
    }
    if (within(folder, real)) {
      throw new Error(`${real} contains ${folder}, which holds keys or sign-ins, so Myrel does not share it. Pick a project folder.`);
    }
  }
  return real;
}

function checkAbsolute(path: string): string {
  if (!isAbsolute(path)) throw new Error(`${path} is not a full path.`);
  return path;
}

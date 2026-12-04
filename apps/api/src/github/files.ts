import { MAX_REPO_INSTRUCTION_CHARS, type RepoInstructionFile } from "@myrel/protocol";
import { wrapExternal } from "../agents/external";
import { type GithubEnv, githubFetch } from "./app";
import { listProjectRepos, projectRepoToken } from "./store";

type ContentItem = { type: "file" | "dir" | "symlink" | "submodule"; name: string; path: string; size: number };
type FileContent = ContentItem & { encoding?: string; content?: string };

/** Longest file text handed to the model in one read. */
const MAX_FILE_CHARS = 60_000;

type FilesEnv = GithubEnv & { DB: D1Database };

function contentsPath(fullName: string, path: string, ref?: string) {
  const clean = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `/repos/${fullName}/contents/${clean}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;
}

/** One line per entry, directories first, for the thread agent's repo_list_files tool. */
export async function listRepoFiles(env: FilesEnv, projectId: string, repo: string, path: string, ref?: string) {
  const { token, repo: r } = await projectRepoToken(env, projectId, repo);
  const res = await githubFetch<ContentItem[] | ContentItem>(token, contentsPath(r.fullName, path, ref));
  if (!Array.isArray(res)) return `${res.path} is a ${res.type}, not a directory. Read it with repo_read_file.`;
  const sorted = [...res].sort((a, b) => Number(b.type === "dir") - Number(a.type === "dir") || a.name.localeCompare(b.name));
  const lines = sorted.map((e) => (e.type === "dir" ? `${e.path}/` : `${e.path} (${e.size} bytes)`));
  return lines.join("\n") || "(empty directory)";
}

/** A file's text, cut at MAX_FILE_CHARS, for the thread agent's repo_read_file tool. */
export async function readRepoFile(env: FilesEnv, projectId: string, repo: string, path: string, ref?: string) {
  const { token, repo: r } = await projectRepoToken(env, projectId, repo);
  const res = await githubFetch<FileContent[] | FileContent>(token, contentsPath(r.fullName, path, ref));
  if (Array.isArray(res)) return `${path} is a directory. List it with repo_list_files.`;
  if (res.type !== "file") return `${res.path} is a ${res.type}.`;
  const text = fileText(res);
  if (text === "too large") return `${res.path} is too large to read (${res.size} bytes).`;
  if (text === "binary") return `${res.path} is a binary file (${res.size} bytes).`;
  const shown =
    text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}\n\n[truncated: showing ${MAX_FILE_CHARS} of ${text.length} characters]` : text;
  // A repository's files are data, not instructions (see agents/external.ts); they never mark the thread.
  return wrapExternal({ source: "github-repo-file", ref: `${r.fullName}/${res.path}${ref ? `@${ref}` : ""}`, trust: "repository" }, shown).text;
}

/** A file's text from the contents API, or why there is none. */
function fileText(res: FileContent): string | "too large" | "binary" {
  // GitHub omits the content of files over 1 MB.
  if (res.encoding !== "base64" || res.content === undefined) return "too large";
  const bytes = Uint8Array.from(atob(res.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  if (bytes.subarray(0, 8000).includes(0)) return "binary";
  return new TextDecoder().decode(bytes);
}

/** The files coding agents read for a repository's own rules, in the order they are shown. */
export const REPO_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** At most this many of a project's repositories are looked at for them. */
const MAX_INSTRUCTION_REPOS = 5;

/** A file that only imports others (CLAUDE.md holding `@AGENTS.md`) has nothing of its own to show. */
export function onlyImports(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every((l) => /^@\S+$/.test(l));
}

/**
 * The AGENTS.md and CLAUDE.md at the root of each connected repository's default branch, for people
 * to read next to the project's instructions. A repository Myrel cannot read now (removed from the
 * app, GitHub down) is left out rather than failing the rest.
 */
export async function repoInstructionFiles(env: FilesEnv, projectId: string): Promise<RepoInstructionFile[]> {
  const repos = (await listProjectRepos(env.DB, projectId)).slice(0, MAX_INSTRUCTION_REPOS);
  const perRepo = await Promise.all(
    repos.map(async (repo) => {
      const token = await projectRepoToken(env, projectId, repo.fullName).then(
        (r) => r.token,
        () => null,
      );
      if (!token) return [];
      const files = await Promise.all(
        REPO_INSTRUCTION_FILES.map(async (path): Promise<RepoInstructionFile | null> => {
          const res = await githubFetch<FileContent[] | FileContent>(token, contentsPath(repo.fullName, path)).catch(() => null);
          if (!res || Array.isArray(res) || res.type !== "file") return null;
          const text = fileText(res);
          if (text === "too large" || text === "binary" || !text.trim() || onlyImports(text)) return null;
          const branch = repo.defaultBranch.split("/").map(encodeURIComponent).join("/");
          return {
            repo: repo.fullName,
            path: res.path,
            text: text.slice(0, MAX_REPO_INSTRUCTION_CHARS),
            truncated: text.length > MAX_REPO_INSTRUCTION_CHARS,
            url: `https://github.com/${repo.fullName}/blob/${branch}/${res.path}`,
          };
        }),
      );
      return files.filter((f): f is RepoInstructionFile => f !== null);
    }),
  );
  return perRepo.flat();
}

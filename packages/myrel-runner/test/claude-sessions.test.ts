import { mkdir, mkdtemp, readdir, readFile, realpath, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyClaudeSession, listClaudeSessions, sessionsDir } from "../src/claude-sessions";
import { SessionStore } from "../src/config";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const saved = { config: process.env.CLAUDE_CONFIG_DIR, home: process.env.MYREL_RUNNER_HOME };
let root: string;
let folder: string;
let dir: string;

/** A session file as Claude Code writes it; `at`: seconds, for its last use. */
async function session(n: number, lines: object[], at = n) {
  const path = join(dir, `${ID(n)}.jsonl`);
  await writeFile(path, lines.map((l) => `${JSON.stringify({ ...l, sessionId: ID(n) })}\n`).join(""));
  await utimes(path, at, at);
  return path;
}
const user = (content: unknown, more: object = {}) => ({ type: "user", entrypoint: "cli", gitBranch: "main", message: { role: "user", content }, ...more });

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "myrel-sessions-")));
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  process.env.MYREL_RUNNER_HOME = join(root, "runner");
  folder = join(root, "my.app");
  await mkdir(folder);
  dir = sessionsDir(folder)!;
  await mkdir(dir, { recursive: true });
});
afterEach(() => {
  for (const [key, value] of [["CLAUDE_CONFIG_DIR", saved.config], ["MYREL_RUNNER_HOME", saved.home]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("the person's own Claude Code sessions", () => {
  it("lists them newest first by what they first typed, with the branch they were last on", async () => {
    await session(1, [user("Fix the login\n  page")]);
    await session(2, [
      user("<command-name>/clear</command-name>"),
      user("Caveat: the messages below were generated", { isMeta: true }),
      user([{ type: "tool_result", content: "x" }]),
      user([{ type: "text", text: "Add dark mode" }]),
      user("and tests", { gitBranch: "dark-mode" }),
    ]);
    expect(await listClaudeSessions(folder, new SessionStore())).toEqual([
      { id: ID(2), title: "Add dark mode", at: new Date(2000).toISOString(), branch: "dark-mode" },
      { id: ID(1), title: "Fix the login page", at: new Date(1000).toISOString(), branch: "main" },
    ]);
  });

  it("leaves out Myrel's own, a program's and empty ones, and folders without any", async () => {
    await session(1, [user("Mine")]);
    await session(2, [user("A thread's turn")]);
    await session(3, [user("From a script", { entrypoint: "sdk-cli" })]);
    await session(4, [{ type: "summary" }]);
    await writeFile(join(dir, "notes.jsonl"), `${JSON.stringify(user("not a session"))}\n`);
    const store = new SessionStore();
    await store.set("thr_01JTEST0000000000000000000", "claude", { id: ID(2) });
    expect((await listClaudeSessions(folder, store)).map((s) => s.title)).toEqual(["Mine"]);
    expect(await listClaudeSessions(join(root, "other"), store)).toEqual([]);
  });

  it("copies one to another folder under a new id and leaves it as it was", async () => {
    const path = await session(1, [user(`See ${ID(1)}`), { type: "assistant" }]);
    // The terminal is in the middle of writing a line.
    await writeFile(path, '{"type":"user","mess', { flag: "a" });
    const before = await readFile(path, "utf8");
    const cwd = join(root, "worktree");
    const id = await copyClaudeSession({ id: ID(1), folder, cwd });
    expect(id).not.toBe(ID(1));
    const copy = join(sessionsDir(cwd)!, `${id}.jsonl`);
    const lines = (await readFile(copy, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { sessionId: string; message?: { content: string } });
    expect(lines.map((l) => l.sessionId)).toEqual([id, id]);
    expect(lines[0]!.message!.content).toBe(`See ${ID(1)}`);
    expect((await stat(copy)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(dir)).toEqual([`${ID(1)}.jsonl`]);
    // Another login's turn reads its own config folder.
    const other = join(root, "work-login");
    const there = await copyClaudeSession({ id: ID(1), folder, cwd, configDir: other });
    expect(await readdir(sessionsDir(cwd, other)!)).toEqual([`${there}.jsonl`]);
    await expect(copyClaudeSession({ id: ID(9), folder, cwd })).rejects.toThrow("no longer on this computer");
  });
});

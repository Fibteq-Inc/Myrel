import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ServerToRunner } from "@myrel/protocol";
import { CREDENTIALS_VAR, GitCredentials, gitEnv, threadTrailerEnv } from "../src/github";

const run = promisify(execFile);
const TOKEN = "ghs_sentinelTokenForTheTurn0123456789";
const github = (token = TOKEN) => ({ token, expiresAt: new Date(Date.now() + 3600_000).toISOString(), repos: ["Fibteq-Inc/Myrel"] });

let dir: string;
let cli: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "myrel-git-"));
  cli = join(dir, "cli.mjs");
  await build({ entryPoints: [join(__dirname, "../src/cli.ts")], bundle: true, platform: "node", format: "esm", outfile: cli, logLevel: "silent" });
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

/** What `git credential fill` answers for `url` with these variables, the person's own config being a helper that answers "mine". */
async function fill(env: Record<string, string>, url: string) {
  const global = join(dir, "gitconfig");
  await run("git", ["config", "--file", global, "credential.helper", "!f() { cat >/dev/null; echo username=me; echo password=mine; }; f"]);
  const child = execFile("git", ["credential", "fill"], {
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...env },
  });
  child.stdin!.end(`url=${url}\n\n`);
  let out = "";
  child.stdout!.on("data", (c) => (out += c));
  await new Promise((resolve) => child.on("close", resolve));
  return Object.fromEntries(out.trim().split("\n").map((l) => l.split("=", 2) as [string, string]));
}

describe("the turn's GitHub token for git", () => {
  it("answers only for the project's repositories, never storing it in the person's helpers", async () => {
    const git = new GitCredentials();
    const env = await git.lend("task_1", github());
    // The token itself is not in the environment, only where to fetch it.
    expect(Object.values(env).join(" ")).not.toContain(TOKEN);
    const self = { command: process.execPath, args: [cli] };
    const vars = { ...gitEnv(env[CREDENTIALS_VAR]!, ["Fibteq-Inc/Myrel"], undefined, self) };

    expect(await fill(vars, "https://github.com/Fibteq-Inc/Myrel.git")).toMatchObject({ username: "x-access-token", password: TOKEN });
    expect(await fill(vars, "https://github.com/fibteq-inc/myrel")).toMatchObject({ password: TOKEN });
    // Any other repository, and any other host, keeps the computer's own login.
    expect(await fill(vars, "https://github.com/Fibteq-Inc/Other.git")).toMatchObject({ password: "mine" });
    expect(await fill(vars, "https://gitlab.com/Fibteq-Inc/Myrel.git")).toMatchObject({ password: "mine" });

    // A renewed token reaches the running CLI; after the run the address answers no more.
    git.renew("task_1", github("ghs_renewedTokenForTheTurn0123456789"));
    expect(await fill(vars, "https://github.com/Fibteq-Inc/Myrel.git")).toMatchObject({ password: "ghs_renewedTokenForTheTurn0123456789" });
    git.end("task_1");
    expect((await fill(vars, "https://github.com/Fibteq-Inc/Myrel.git")).password).toBeUndefined();
  }, 30_000);

  it("answers each repository with the token of its installation, in any case, renewed too", async () => {
    const git = new GitCredentials();
    const other = { ...github("ghs_otherInstallationToken0123456789"), repos: ["Zeta/Site"] };
    const env = await git.lend("task_2", { ...github(), more: [other] });
    const vars = gitEnv(env[CREDENTIALS_VAR]!, ["Fibteq-Inc/Myrel", "Zeta/Site"], undefined, { command: process.execPath, args: [cli] });
    expect(await fill(vars, "https://github.com/Fibteq-Inc/Myrel.git")).toMatchObject({ password: TOKEN });
    expect(await fill(vars, "https://github.com/Zeta/Site.git")).toMatchObject({ password: other.token });
    expect(await fill(vars, "https://github.com/zeta/site")).toMatchObject({ password: other.token });

    git.renew("task_2", { ...github("ghs_renewedTokenForTheTurn0123456789"), more: [{ ...other, token: "ghs_otherRenewedToken0123456789" }] });
    expect(await fill(vars, "https://github.com/zeta/site.git")).toMatchObject({ password: "ghs_otherRenewedToken0123456789" });
    git.end("task_2");
  }, 30_000);

  it("sends the project's SSH addresses over HTTPS, and only those", async () => {
    const vars = gitEnv("http://127.0.0.1:1/x", ["Fibteq-Inc/Myrel"], "'core.askpass=foo'", { command: "myrel-runner", args: [] });
    expect(vars.GIT_CONFIG_PARAMETERS!.startsWith("'core.askpass=foo' ")).toBe(true);
    const rewrite = async (url: string) =>
      (await run("git", ["ls-remote", "--get-url", url], { env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", ...vars } })).stdout.trim();
    expect(await rewrite("git@github.com:Fibteq-Inc/Myrel.git")).toBe("https://github.com/Fibteq-Inc/Myrel.git");
    expect(await rewrite("ssh://git@github.com/Fibteq-Inc/Myrel.git")).toBe("https://github.com/Fibteq-Inc/Myrel.git");
    expect(await rewrite("git@github.com:Fibteq-Inc/Other.git")).toBe("git@github.com:Fibteq-Inc/Other.git");
  });
});

describe("task.start with a GitHub token", () => {
  it("takes GitHub's stateless installation tokens (about 520 characters)", () => {
    const long = `ghs_1234567_eyJhbGciOiJSUzI1NiJ9.${"eyJpbnN0YWxsYXRpb24iOjF9".repeat(18)}.${"c2lnbmF0dXJl".repeat(5)}`;
    const frame = {
      type: "task.start",
      taskId: "task_01JTEST0000000000000000000",
      threadId: "thr_01JTEST0000000000000000000",
      folder: "/work",
      cli: "claude",
      prompt: "x",
      github: github(long),
    };
    expect(long.length).toBeGreaterThan(500);
    expect(ServerToRunner.safeParse(frame).success).toBe(true);
  });
});

describe("the thread's link on each commit", () => {
  const THREAD = "https://myrel.example/projects/p_1/threads/thr_1";

  /** A fresh repository, git told about a person and nothing else from the computer. */
  async function repo() {
    const at = await mkdtemp(join(tmpdir(), "myrel-trailer-"));
    const global = join(at, "gitconfig");
    await writeFile(global, "[user]\n\tname = T\n\temail = t@example.com\n");
    const base = { PATH: process.env.PATH, HOME: at, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1" };
    await run("git", ["init", "-q", "-b", "main", join(at, "repo")], { env: base });
    return { at, cwd: join(at, "repo"), base };
  }

  it("adds a Myrel-Thread trailer to every commit, once, also with --no-verify", async () => {
    const { at, cwd, base } = await repo();
    const env = { ...base, ...(await threadTrailerEnv(THREAD, undefined, join(at, "hooks"))) };
    const git = (...args: string[]) => run("git", args, { cwd, env });
    await git("commit", "-q", "--allow-empty", "-m", "First");
    await git("commit", "-q", "--allow-empty", "--no-verify", "-m", "Second\n\nCo-Authored-By: Someone <s@example.com>");
    await git("commit", "-q", "--amend", "--allow-empty", "--no-edit");
    const { stdout } = await git("log", "--format=%B%x00");
    const [second, first] = stdout.split("\0").map((m) => m.trim());
    expect(first).toBe(`First\n\nMyrel-Thread: ${THREAD}`);
    expect(second).toBe(`Second\n\nCo-Authored-By: Someone <s@example.com>\nMyrel-Thread: ${THREAD}`);
    // The repository's settings are as they were.
    await expect(run("git", ["config", "--local", "--get", "core.hooksPath"], { cwd, env: base })).rejects.toThrow();
  });

  it("still runs the repository's own hooks, from .git/hooks or its own hooks path, and their refusals", async () => {
    const { at, cwd, base } = await repo();
    const env = { ...base, ...(await threadTrailerEnv(THREAD, "'user.name=Run'", join(at, "hooks"))) };
    const git = (...args: string[]) => run("git", args, { cwd, env });
    await writeFile(join(cwd, ".git/hooks/commit-msg"), '#!/bin/sh\necho "Checked-By: hook" >> "$1"\n', { mode: 0o755 });
    await git("commit", "-q", "--allow-empty", "-m", "One");
    expect((await git("log", "-1", "--format=%B%an")).stdout.trim()).toBe(`One\n\nMyrel-Thread: ${THREAD}\nChecked-By: hook\nRun`);

    // A hooks path the repository sets for itself (husky's), which refuses the commit.
    await mkdir(join(cwd, ".husky"));
    await writeFile(join(cwd, ".husky/pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    await run("git", ["config", "core.hooksPath", ".husky"], { cwd, env: base });
    await expect(git("commit", "-q", "--allow-empty", "-m", "Two")).rejects.toThrow(/refused/);
  });
});

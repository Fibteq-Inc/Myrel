import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cancelClaudeLogin, completeClaudeLogin, startClaudeLogin } from "../src/claude-login";
import { loadConfig, type RunnerConfig, saveConfig } from "../src/config";

let home: string;
const savedPath = process.env.PATH;
const savedDir = process.env.CLAUDE_CONFIG_DIR;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-claude-login-"));
  process.env.MYREL_RUNNER_HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  const bin = join(home, "bin");
  await mkdir(bin, { recursive: true });
  const script = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const dir = process.env.CLAUDE_CONFIG_DIR;
if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = fs.existsSync(path.join(dir, "signed-in"));
  console.log(JSON.stringify({ loggedIn, subscriptionType: "max" }));
  process.exit(loggedIn ? 0 : 1);
}
if (args[0] === "auth" && args[1] === "login") {
  process.stdout.write("Opening browser\\nhttps://claude.ai/oauth/");
  setTimeout(() => process.stdout.write("authorize?redirect_uri=https://console.anthropic.com/callback&state=test-state_123~\\nPaste code here if prompted > "), 10);
  process.stdin.once("data", (chunk) => {
    if (String(chunk).trim() === "good-code") {
      fs.writeFileSync(path.join(dir, "signed-in"), "yes");
      process.exit(0);
    }
    process.exit(1);
  });
  process.stdin.resume();
}
`;
  await writeFile(join(bin, "claude"), script);
  await chmod(join(bin, "claude"), 0o755);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
});

afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.MYREL_RUNNER_HOME;
  if (savedDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedDir;
});

const config = (): RunnerConfig => ({ folders: [], access: "edit" });

describe("Claude Code sign-in from Devices", () => {
  it("finds a split OAuth URL and saves the account only after Claude verifies the code", async () => {
    const c = config();
    const pending = await startClaudeLogin(c, "Work");
    expect(pending.authorizeUrl).toBe("https://claude.ai/oauth/authorize?redirect_uri=https://console.anthropic.com/callback&state=test-state_123~");
    expect(pending.account).toMatchObject({ id: "work", name: "Work" });
    expect(c.claudeAccounts).toBeUndefined();
    expect((await loadConfig()).claudeAccounts).toBeUndefined();

    // A folder shared while Claude waits must survive the account save.
    await saveConfig({ folders: [{ path: "/tmp/new-folder", name: "new-folder" }], access: "read" });
    const account = await completeClaudeLogin(c, pending, "good-code");
    expect(account).toEqual({ id: "work", name: "Work" });
    expect(c.claudeAccounts).toEqual([pending.account]);
    expect((await loadConfig()).claudeAccounts).toEqual([pending.account]);
    expect((await loadConfig()).folders).toEqual([{ path: "/tmp/new-folder", name: "new-folder" }]);
    expect(c.access).toBe("read");
  });

  it("does not add an account whose code Claude refuses", async () => {
    const c = config();
    const pending = await startClaudeLogin(c, "Work");
    await expect(completeClaudeLogin(c, pending, "bad-code")).rejects.toThrow(/did not accept/);
    expect(c.claudeAccounts).toBeUndefined();
    expect((await loadConfig()).claudeAccounts).toBeUndefined();
  });

  it("aborts a start that has not produced its URL yet", async () => {
    const c = config();
    const abort = new AbortController();
    const starting = startClaudeLogin(c, "Work", abort.signal);
    abort.abort();
    await expect(starting).rejects.toThrow(/cancelled/);
    expect(c.claudeAccounts).toBeUndefined();
    expect((await loadConfig()).claudeAccounts).toBeUndefined();
  });

  it("cancels the process without saving the account", async () => {
    const c = config();
    const pending = await startClaudeLogin(c, "Work");
    cancelClaudeLogin(pending);
    expect(await pending.done).not.toBe(0);
    expect(c.claudeAccounts).toBeUndefined();
    expect((await loadConfig()).claudeAccounts).toBeUndefined();
  });
});

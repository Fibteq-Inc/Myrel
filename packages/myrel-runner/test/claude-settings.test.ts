import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_CLAUDE_SETTINGS_CHARS } from "@myrel/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addAccount } from "../src/accounts";
import { ClaudeSettings } from "../src/claude-settings";
import { loadConfig, type RunnerConfig } from "../src/config";

let home: string;
let own: string;
const savedDir = process.env.CLAUDE_CONFIG_DIR;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-claude-settings-"));
  own = join(home, "own");
  process.env.MYREL_RUNNER_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = own;
  await mkdir(own, { recursive: true });
});

afterEach(() => {
  delete process.env.MYREL_RUNNER_HOME;
  if (savedDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedDir;
});

const config = (): RunnerConfig => ({ folders: [], access: "edit" });
const path = () => join(own, "settings.json");

describe("Claude settings for Devices", () => {
  it("hides secret values and restores exactly those placeholders when saved", async () => {
    const original = {
      env: {
        ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
        ANTHROPIC_API_KEY: "fw_test_secret",
        ANTHROPIC_MODEL: "old-model",
        AUTH: "auth-secret",
        DATABASE_URL: "postgres://user:private-password@host/db",
      },
      jwt: "jwt-secret",
      headers: { Authorization: "Bearer test-bearer-secret" },
      // Split so the secret scanner does not read this fake value as a real credential.
      hooks: { command: "curl -H 'Authorization: " + "Bearer embedded-secret' https://example.test" },
      permissions: { allow: ["Bash(git status)"] },
    };
    await writeFile(path(), JSON.stringify(original));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    expect(file.content).not.toContain("fw_test_secret");
    expect(file.content).not.toContain("test-bearer-secret");
    expect(file.content).not.toContain("embedded-secret");
    expect(file.content).not.toContain("auth-secret");
    expect(file.content).not.toContain("jwt-secret");
    expect(file.content).not.toContain("private-password");
    expect(file.content).toContain("https://api.fireworks.ai/inference");
    expect(file.content).toContain("Bash(git status)");

    const edited = JSON.parse(file.content) as typeof original & { env: { NEW_API_KEY: string } };
    edited.env.ANTHROPIC_MODEL = "new-model";
    edited.env.NEW_API_KEY = "new-secret";
    const saved = await settings.write(config(), { editorId: file.editorId, content: JSON.stringify(edited) });
    expect(saved.content).not.toContain("new-secret");
    const raw = JSON.parse(await readFile(path(), "utf8")) as typeof original & { env: { NEW_API_KEY: string } };
    expect(raw.env.ANTHROPIC_API_KEY).toBe("fw_test_secret");
    expect(raw.env.NEW_API_KEY).toBe("new-secret");
    expect(raw.env.ANTHROPIC_MODEL).toBe("new-model");
    expect(raw.env.AUTH).toBe("auth-secret");
    expect(raw.jwt).toBe("jwt-secret");
    expect(raw.env.DATABASE_URL).toBe("postgres://user:private-password@host/db");
    expect(raw.headers.Authorization).toBe("Bearer test-bearer-secret");
    expect(raw.hooks.command).toContain("embedded-secret");
    expect((await stat(path())).mode & 0o777).toBe(0o600);
  });

  it("hides env values by default and secrets under names or shapes no key list foresees", async () => {
    // Fake values are split so the secret scanner does not read them as real credentials.
    const original = {
      env: {
        ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "some-model",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000",
        ENABLE_TOOL_SEARCH: "true",
        CLAUDE_CODE_OAUTH_TOKEN: "oauth-hidden",
        ANTHROPIC_CUSTOM_HEADERS: "X-Custom-Auth: custom-hidden",
        OTEL_EXPORTER_OTLP_HEADERS: "x-honeycomb-team=otel-hidden",
        GH_PAT: "ghp_" + "pat0hidden0pat0hidden0",
        DB_PWD: "pwd-hidden",
        SENTRY_DSN: "https://dsn-hidden@sentry.example/1",
        REDIS_URL: "redis://:redis-hidden@host:6379",
        SOMETHING_ELSE: "plain-hidden",
      },
      pin: { password: 1234 },
      statusLine: { command: "curl https://example.test/s?access_token=" + "query-hidden" },
      hooks: { command: "curl -H 'X-Auth-Token: " + "hook-hidden' https://example.test" },
      webhookUrl: "https://hooks.slack" + ".com/services/T0/B0/slack-hidden",
      permissions: { allow: ["Bash(git commit --author=me)", "Bash(npm run auth:test)"] },
    };
    await writeFile(path(), JSON.stringify(original));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    expect(file.content).not.toMatch(/hidden/);
    expect(file.content).not.toContain("1234");
    for (const shown of ["https://api.fireworks.ai/inference", "some-model", "32000", "Bash(git commit --author=me)", "Bash(npm run auth:test)"]) {
      expect(file.content).toContain(shown);
    }

    await settings.write(config(), { editorId: file.editorId, content: file.content });
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual(original);
  });

  it("keys the revision so the web cannot check guesses of a hidden value", async () => {
    await writeFile(path(), JSON.stringify({ env: { DB_PWD: "guessable" } }));
    const file = await new ClaudeSettings().read(config());
    const plain = createHash("sha256").update(await readFile(path(), "utf8")).digest("hex");
    expect(file.revision).not.toBe(plain);
  });

  it("keeps secrets with their own placeholders when array entries move, and removes a deleted one", async () => {
    await writeFile(path(), JSON.stringify({ credentials: [{ token: "first-secret" }, { token: "second-secret" }] }));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    const edited = JSON.parse(file.content) as { credentials: [{ token: string }, { token: string }] };
    edited.credentials.reverse();
    await settings.write(config(), { editorId: file.editorId, content: JSON.stringify(edited) });
    const raw = JSON.parse(await readFile(path(), "utf8")) as { credentials: [{ token: string }, { token: string }] };
    expect(raw.credentials.map((c) => c.token)).toEqual(["second-secret", "first-secret"]);

    const second = await settings.read(config());
    const removing = JSON.parse(second.content) as { credentials: [{ token: string }, { token: string }] };
    removing.credentials.pop();
    await settings.write(config(), { editorId: second.editorId, content: JSON.stringify(removing) });
    const removed = JSON.parse(await readFile(path(), "utf8")) as { credentials: { token: string }[] };
    expect(removed.credentials).toEqual([{ token: "second-secret" }]);
  });

  it("refuses adding, changing or removing settings that run commands, and saves other edits", async () => {
    const original = {
      model: "old",
      env: { ANTHROPIC_MODEL: "old-model" },
      // Split so the secret scanner does not read this fake value as a real credential.
      hooks: { Stop: [{ hooks: [{ type: "command", command: "notify --token " + "ghp_hookhidden0hookhidden0" }] }] },
      permissions: { allow: ["Bash(git status)"] },
    };
    await writeFile(path(), JSON.stringify(original));
    const settings = new ClaudeSettings();
    const refused = async (change: (edited: Record<string, unknown>) => void, keys: string) => {
      const file = await settings.read(config());
      const edited = JSON.parse(file.content) as Record<string, unknown>;
      change(edited);
      await expect(settings.write(config(), { editorId: file.editorId, content: JSON.stringify(edited) })).rejects.toThrow(`changed on the computer: ${keys}.`);
      expect(JSON.parse(await readFile(path(), "utf8"))).toEqual(original);
    };
    await refused((e) => void (e.apiKeyHelper = "/tmp/helper.sh"), "apiKeyHelper");
    await refused((e) => void (e.statusLine = { type: "command", command: "echo hi" }), "statusLine");
    await refused((e) => void delete e.hooks, "hooks");
    await refused((e) => {
      (e.permissions as { allow: string[] }).allow.push("Bash(*)");
      e.otelHeadersHelper = "/tmp/h.sh";
    }, "otelHeadersHelper, permissions");

    // Other settings still save, with the command-running ones kept as they were, in any key order.
    const file = await settings.read(config());
    const edited = JSON.parse(file.content) as typeof original;
    edited.model = "new";
    edited.env.ANTHROPIC_MODEL = "new-model";
    const { hooks, ...rest } = edited;
    await settings.write(config(), { editorId: file.editorId, content: JSON.stringify({ hooks, ...rest }) });
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ ...original, model: "new", env: { ANTHROPIC_MODEL: "new-model" } });
  });

  it("refuses to overwrite a file changed after the read", async () => {
    await writeFile(path(), JSON.stringify({ model: "old" }));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    await writeFile(path(), JSON.stringify({ model: "changed-elsewhere" }));
    await expect(settings.write(config(), { editorId: file.editorId, content: '{"model":"mine"}' })).rejects.toThrow(/changed on the computer/);
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ model: "changed-elsewhere" });
  });

  it("starts an absent file as an empty object and validates JSON without quoting secrets", async () => {
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    expect(JSON.parse(file.content)).toEqual({});
    await expect(settings.write(config(), { editorId: file.editorId, content: "{ nope" })).rejects.toThrow("Enter a valid JSON object before saving.");
    await writeFile(path(), '{ "token": "do-not-quote-me", broken }');
    await expect(settings.read(config())).rejects.toThrow("not valid JSON");
    await expect(settings.read(config())).rejects.not.toThrow("do-not-quote-me");
  });

  it("refuses to move a hidden value into a field that would be returned unmasked", async () => {
    await writeFile(path(), JSON.stringify({ token: "move-secret" }));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    const edited = JSON.parse(file.content) as { token: string };
    const moved = { note: edited.token };
    await expect(settings.write(config(), { editorId: file.editorId, content: JSON.stringify(moved) })).rejects.toThrow(/moved to a field/);
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ token: "move-secret" });
  });

  it("refuses a symlinked settings file instead of replacing the link", async () => {
    const target = join(home, "target.json");
    await writeFile(target, "{}");
    await symlink(target, path());
    await expect(new ClaudeSettings().read(config())).rejects.toThrow(/symbolic link/);
    expect((await lstat(path())).isSymbolicLink()).toBe(true);
  });

  it("serializes concurrent editors so the second gets a conflict instead of overwriting the first", async () => {
    await writeFile(path(), JSON.stringify({ model: "old" }));
    const settings = new ClaudeSettings();
    const first = await settings.read(config());
    const second = await settings.read(config());
    const results = await Promise.allSettled([
      settings.write(config(), { editorId: first.editorId, content: '{"model":"first"}' }),
      settings.write(config(), { editorId: second.editorId, content: '{"model":"second"}' }),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    expect(results[1]!.status).toBe("rejected");
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(Error);
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/changed on the computer/);
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ model: "first" });
  });

  it("rejects an expanded document before writing it", async () => {
    const secret = "x".repeat(MAX_CLAUDE_SETTINGS_CHARS - 1000);
    await writeFile(path(), JSON.stringify({ token: secret }));
    const settings = new ClaudeSettings();
    const file = await settings.read(config());
    const edited = JSON.parse(file.content) as { token: string; model?: string };
    edited.model = "m".repeat(2000);
    await expect(settings.write(config(), { editorId: file.editorId, content: JSON.stringify(edited) })).rejects.toThrow(/too large to save/);
    expect(JSON.parse(await readFile(path(), "utf8"))).toEqual({ token: secret });
  });

  it("edits another account's own folder and refuses an unknown account or stale editor", async () => {
    const c = config();
    const work = await addAccount(c, "Work");
    const settings = new ClaudeSettings();
    const file = await settings.read(c, work.id);
    await settings.write(c, { account: work.id, editorId: file.editorId, content: '{"model":"work-model"}' });
    expect(JSON.parse(await readFile(join(work.dir, "settings.json"), "utf8"))).toEqual({ model: "work-model" });
    expect(await readFile(path(), "utf8").catch(() => "")).toBe("");
    await expect(settings.read(c, "gone")).rejects.toThrow(/no longer on this computer/);
    await expect(settings.write(c, { editorId: file.editorId, content: "{}" })).rejects.toThrow(/expired|restarted/);
    expect((await loadConfig()).claudeAccounts).toBeUndefined();
  });
});

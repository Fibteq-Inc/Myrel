import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { imports, projectInstructions } from "../src/claude-md";
import { ADAPTERS, hasOpencodeSettings } from "../src/clis";

async function repo() {
  const root = await mkdtemp(join(tmpdir(), "myrel-claude-md-"));
  const dir = join(root, "repo");
  await mkdir(join(dir, ".git"), { recursive: true });
  await mkdir(join(dir, "docs"));
  await writeFile(join(root, "secret.txt"), "SECRET outside the repository");
  await writeFile(join(dir, "AGENTS.md"), "Run pnpm check:changed before pushing.\nSee @docs/style.md");
  await writeFile(join(dir, "docs", "style.md"), "No em dashes.");
  await writeFile(join(dir, "CLAUDE.md"), "@AGENTS.md\n\n`@not-an-import` and @../secret.txt\n```\n@AGENTS.md in a block\n```");
  await symlink(join(root, "secret.txt"), join(dir, "linked.md"));
  return { root, dir };
}

describe("project instructions for Claude Code without the project's settings", () => {
  it("reads CLAUDE.md with its imports, only from inside its folder", async () => {
    const { dir } = await repo();
    await writeFile(join(dir, "CLAUDE.local.md"), "@linked.md\nMy local note.");
    const text = await projectInstructions(join(dir, "docs"));
    expect(text).toContain(`Contents of ${join(dir, "CLAUDE.md")}`);
    expect(text).toContain("Run pnpm check:changed before pushing.");
    expect(text).toContain("No em dashes.");
    expect(text).toContain("My local note.");
    expect(text).not.toContain("SECRET");
  });

  it("finds imports outside code", () => {
    expect(imports("@AGENTS.md\nsee `@x.md` and @./a/b.md, mail me@example.com\n```\n@c.md\n```")).toEqual(["AGENTS.md", "./a/b.md"]);
  });

  it("loads only the person's own settings below full access and passes the folder's instructions", async () => {
    const { dir } = await repo();
    const tmp = await mkdtemp(join(tmpdir(), "myrel-agent-"));
    const mcp = { url: "https://m.test/mcp", token: "t".repeat(32), dir: tmp, cwd: dir };
    const edit = await ADAPTERS.claude.agent({ ...mcp, access: "edit" });
    expect(edit.args[edit.args.indexOf("--setting-sources") + 1]).toBe("user");
    const file = edit.args[edit.args.indexOf("--append-system-prompt-file") + 1]!;
    expect(await readFile(file, "utf8")).toContain("Run pnpm check:changed before pushing.");
    const full = await ADAPTERS.claude.agent({ ...mcp, access: "full" });
    expect(full.args).not.toContain("--setting-sources");
    expect(full.args).not.toContain("--append-system-prompt-file");
  });

  it("says what an access level cannot hold OpenCode, Hermes and MiniMax Code to", async () => {
    const { dir } = await repo();
    expect(hasOpencodeSettings(join(dir, "docs"))).toBe(false);
    expect(ADAPTERS.opencode.accessNote?.("edit", dir)).toBeUndefined();
    await writeFile(join(dir, "opencode.json"), "{}");
    expect(hasOpencodeSettings(join(dir, "docs"))).toBe(true);
    expect(ADAPTERS.opencode.accessNote?.("edit", join(dir, "docs"))).toContain("opencode.json");
    expect(ADAPTERS.opencode.accessNote?.("full", dir)).toBeUndefined();
    expect(ADAPTERS.hermes.accessNote?.("read", dir)).toContain("read access");
    expect(ADAPTERS.minimax.accessNote?.("read", dir)).toContain("read access");
    expect(ADAPTERS.minimax.accessNote?.("edit", dir)).toBeUndefined();
  });
});

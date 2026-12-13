import { homedir } from "node:os";
import { join } from "node:path";
import { PermissionRule } from "@myrel/protocol";
import { describe, expect, it } from "vitest";
import { AcpTurn } from "../src/acp";
import { ADAPTERS } from "../src/clis";
import { claudePermissions, decide, matchCommand, matchPath, opencodeV1Permission, opencodeV2Rules, rulesNote } from "../src/permissions";

const rule = (action: string, tool: string, pattern: string) => PermissionRule.parse({ action, tool, pattern });
const cwd = "/work/project";

describe("matching a step", () => {
  it("matches a command exactly, or by its start before a *", () => {
    expect(matchCommand("npm test", "npm  test")).toBe(true);
    expect(matchCommand("npm test", "npm test --watch")).toBe(false);
    expect(matchCommand("git push *", "git push origin main")).toBe(true);
    expect(matchCommand("git push *", "git push")).toBe(true);
    expect(matchCommand("git push *", "git pushx")).toBe(false);
    expect(matchCommand("npm*", "npmx install")).toBe(true);
  });

  it("matches files relative to the folder, by name at any depth, or under ~/", () => {
    expect(matchPath("infra/**", "/work/project/infra/a/b.tf", cwd)).toBe(true);
    expect(matchPath("infra/**", "/work/project/src/infra/b.tf", cwd)).toBe(false);
    expect(matchPath("src/*.ts", "src/a.ts", cwd)).toBe(true);
    expect(matchPath("src/*.ts", "src/x/a.ts", cwd)).toBe(false);
    expect(matchPath("src/**/*.ts", "src/a.ts", cwd)).toBe(true);
    expect(matchPath(".env*", "/work/project/apps/api/.env.local", cwd)).toBe(true);
    expect(matchPath("infra/**", "/elsewhere/infra/a", cwd)).toBe(false);
    expect(matchPath("~/.aws/**", join(homedir(), ".aws", "credentials"), cwd)).toBe(true);
  });

  it("lets the last matching rule decide, and the strictest file of a step", () => {
    const rules = [rule("allow", "bash", "git push *"), rule("deny", "bash", "git push --force *"), rule("deny", "edit", "infra/**"), rule("ask", "read", ".env*")];
    expect(decide(rules, { tool: "bash", command: "git push origin" }, cwd)).toBe("allow");
    expect(decide(rules, { tool: "bash", command: "git push --force origin" }, cwd)).toBe("deny");
    expect(decide(rules, { tool: "bash", command: "ls" }, cwd)).toBeUndefined();
    expect(decide(rules, { tool: "edit", paths: ["/work/project/src/a.ts", "/work/project/infra/main.tf"] }, cwd)).toBe("deny");
    expect(decide(rules, { tool: "edit", paths: ["/work/project/src/a.ts"] }, cwd)).toBeUndefined();
    expect(decide(rules, { tool: "read", paths: ["/work/project/.env"] }, cwd)).toBe("ask");
    expect(decide([rule("deny", "mcp", "github.*"), rule("allow", "mcp", "github.get_*")], { tool: "mcp", server: "github", name: "get_issue" }, cwd)).toBe("allow");
    expect(decide([rule("deny", "web", "*.example.com")], { tool: "web", url: "https://api.example.com/x" }, cwd)).toBe("deny");
    expect(decide([rule("deny", "web", "*.example.com")], { tool: "web", url: "https://example.com/x" }, cwd)).toBeUndefined();
  });
});

describe("Claude Code", () => {
  it("puts the rules in its settings.json syntax, the last one for a pattern counting", () => {
    const rules = [
      rule("deny", "bash", "git push *"),
      rule("allow", "bash", "git push *"),
      rule("deny", "edit", "infra/**"),
      rule("ask", "read", "~/.aws/**"),
      rule("deny", "mcp", "github.*"),
      rule("allow", "mcp", "linear.list_issues"),
      rule("deny", "web", "example.com"),
      rule("deny", "web", "*.example.org"),
    ];
    expect(claudePermissions(rules, true)).toEqual({
      allow: ["Bash(git push *)", "mcp__linear__list_issues"],
      ask: ["Read(~/.aws/**)"],
      deny: ["Edit(infra/**)", "mcp__github", "WebFetch(domain:example.com)"],
    });
    // Nobody can answer: an ask rule denies.
    expect(claudePermissions([rule("ask", "bash", "rm *")], false)).toEqual({ allow: [], ask: [], deny: ["Bash(rm *)"] });
  });

  it("keeps Myrel's own denies in front of the project's rules", async () => {
    const { mkdtemp, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "myrel-rules-"));
    const run = await ADAPTERS.claude.agent!({ url: "http://x/mcp", token: "t", dir, asks: true, access: "edit", rules: [rule("allow", "read", "~/.ssh/**"), rule("deny", "bash", "rm *")] });
    const settingsPath = run.args[run.args.indexOf("--settings") + 1]!.replace(/"/g, "");
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { permissions: Record<string, string[]> };
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Read(~/.ssh/**)", "Bash(rm *)"]));
    expect(settings.permissions.allow).toEqual(["Read(~/.ssh/**)"]);
    expect(settings.permissions.ask).toEqual(expect.arrayContaining(["Bash(ssh:*)"]));
  });
});

describe("OpenCode", () => {
  it("adds the rules to opencode 2's ordered permissions, ask declining", () => {
    const rules = [rule("deny", "bash", "rm *"), rule("ask", "edit", "infra/**"), rule("deny", "read", "~/.aws/**"), rule("allow", "mcp", "github.*"), rule("deny", "web", "example.com")];
    expect(opencodeV2Rules(rules, false)).toEqual([
      { action: "shell", resource: "rm *", effect: "deny" },
      { action: "edit", resource: "infra/**", effect: "deny" },
      { action: "read", resource: `${homedir().split("\\").join("/")}/.aws/**`, effect: "deny" },
      { action: "github_*", resource: "*", effect: "allow" },
    ]);
  });

  it("adds them to opencode 1's permission object after the access level's own rule", () => {
    const permission = opencodeV1Permission({ edit: "allow", bash: "deny", myrel_: "allow" }, [rule("allow", "bash", "npm test"), rule("deny", "edit", ".env*"), rule("allow", "bash", "git status")]);
    expect(permission).toEqual({ edit: { "*": "allow", ".env*": "deny" }, bash: { "*": "deny", "npm test": "allow", "git status": "allow" }, myrel_: "allow" });
    expect(Object.keys(permission.bash as object)).toEqual(["*", "npm test", "git status"]);
  });
});

describe("what a turn is told", () => {
  const rules = [rule("deny", "bash", "rm *"), rule("ask", "edit", "infra/**")];

  it("says nothing when the CLI applies every rule", () => {
    expect(rulesNote("claude", "Claude Code", rules)).toBeNull();
  });

  it("names the rules a CLI cannot apply, and how ACP CLIs apply them", () => {
    expect(rulesNote("codex", "Codex", rules)).toBe("Codex cannot apply this project's permission rules.");
    expect(rulesNote("claude", "Claude Code", [...rules, rule("deny", "web", "*.example.com")])).toBe(
      "Claude Code cannot apply these project permission rules: deny web `*.example.com`.",
    );
    const kimi = rulesNote("kimi", "Kimi Code", rules)!;
    expect(kimi).toContain("only to the steps it asks permission for");
    expect(kimi).toContain('"ask" rules decline');
  });
});

describe("an ACP CLI asking permission", () => {
  const options = [
    { optionId: "yes", kind: "allow_once", name: "Allow" },
    { optionId: "no", kind: "reject_once", name: "Reject" },
  ];
  function turn(rules: PermissionRule[], allow: boolean) {
    const sent: Array<Record<string, unknown>> = [];
    const mcpServers = [
      { type: "http" as const, name: "myrel", url: "u", headers: [] },
      { type: "http" as const, name: "github", url: "u", headers: [] },
    ];
    const t = new AcpTurn({ write: (line) => sent.push(JSON.parse(line)), end: () => {} }, { cwd, prompt: "hi", mcpServers, allow, serverTools: (s) => `mcp__${s}__`, rules }, {});
    let id = 0;
    return (toolCall: Record<string, unknown>) => {
      t.receive(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "session/request_permission", params: { sessionId: "s1", options, toolCall } }));
      return ((sent.at(-1)!.result as { outcome: { optionId: string } }).outcome.optionId);
    };
  }

  it("answers by the project's rules first, then the run's access", () => {
    const ask = turn([rule("allow", "bash", "npm test"), rule("deny", "edit", "infra/**"), rule("deny", "mcp", "github.create_*"), rule("ask", "web", "*")], false);
    expect(ask({ kind: "execute", title: "npm test", rawInput: { command: "npm test" } })).toBe("yes");
    expect(ask({ kind: "execute", title: "rm -rf x", rawInput: { command: "rm -rf x" } })).toBe("no");
    expect(ask({ kind: "fetch", rawInput: { url: "https://example.com" } })).toBe("no");
    // The run's own connectors are allowed unless a rule says otherwise; Myrel's own tools always.
    expect(ask({ title: "mcp__github__get_issue" })).toBe("yes");
    expect(ask({ title: "mcp__github__create_issue" })).toBe("no");
    expect(ask({ title: "mcp__myrel__reply" })).toBe("yes");
  });

  it("lets a deny hold at full access", () => {
    const ask = turn([rule("deny", "edit", "infra/**")], true);
    expect(ask({ kind: "edit", locations: [{ path: "/work/project/infra/main.tf" }] })).toBe("no");
    expect(ask({ kind: "edit", locations: [{ path: "/work/project/src/a.ts" }] })).toBe("yes");
  });
});

import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import type { CliId, PermissionAction, PermissionRule } from "@myrel/protocol";

/**
 * The project's permission rules (task.start's `rules`, ProjectSettings.permissionRules) in each CLI's
 * own terms. The last rule that matches a step decides it; a step none matches follows the computer's
 * access level. Myrel's own denies stay in front of them (see clis.ts), so no rule loosens them.
 *
 * What each CLI can apply:
 * - Claude Code: every kind, in its settings.json permissions. It always lets a deny win over an
 *   allow, whatever their order, so an allow can only narrow a broader ask or default.
 * - OpenCode: commands, file edits and reads, and connector tools, in its ordered permission rules.
 * - ACP CLIs (Hermes, Kimi Code, Qwen Code, MiniMax Code): only the steps they ask permission for,
 *   which Myrel answers by the rules; what they do without asking, the rules cannot stop.
 * - Codex, Cursor CLI, Antigravity CLI and Muse Code: none; the turn says so.
 */

/** How far a CLI applies a rule: fully, only to the steps it asks about, or not at all. */
export type RuleSupport = "full" | "asked" | "none";

const ACP_CLIS = new Set<CliId>(["hermes", "kimi", "qwen", "minimax", "dsh"]);

export function ruleSupport(cli: CliId, rule: PermissionRule): RuleSupport {
  if (cli === "claude") {
    // Claude Code names an MCP tool by its server; a rule for any server's tool has no form there.
    if (rule.tool === "mcp" && rule.pattern.startsWith("*.")) return "none";
    // Its WebFetch rules name one domain.
    if (rule.tool === "web" && rule.pattern.startsWith("*.")) return "none";
    return "full";
  }
  if (cli === "opencode") {
    if (rule.tool === "web") return "none";
    if (rule.tool === "mcp" && rule.pattern.startsWith("*.")) return "none";
    return "full";
  }
  if (ACP_CLIS.has(cli)) return "asked";
  return "none";
}

/** The rules a CLI cannot apply (fully), for the line the turn shows; null when it applies them all. */
export function rulesNote(cli: CliId, name: string, rules: PermissionRule[]): string | null {
  const none = rules.filter((r) => ruleSupport(cli, r) === "none");
  const asked = rules.filter((r) => ruleSupport(cli, r) === "asked");
  const parts: string[] = [];
  if (none.length) parts.push(`${name} cannot apply ${none.length === rules.length ? "this project's permission rules" : `these project permission rules: ${none.map(ruleText).join(", ")}`}.`);
  if (asked.length)
    parts.push(
      `${name} applies this project's permission rules only to the steps it asks permission for; what it does without asking (at this computer's access level) they cannot stop.`,
    );
  // Only Claude Code can put a step to the person mid-run (Myrel's approval card).
  if (cli !== "claude" && rules.some((r) => r.action === "ask" && ruleSupport(cli, r) !== "none")) {
    parts.push(`Its "ask" rules decline the step, since ${name} cannot ask anyone mid-run.`);
  }
  return parts.length ? parts.join(" ") : null;
}

function ruleText(rule: PermissionRule): string {
  return `${rule.action} ${rule.tool} \`${rule.pattern}\``;
}

/** Rules a later rule for the same tool and pattern overrides are dropped: only the last one counts. */
export function lastWins(rules: PermissionRule[]): PermissionRule[] {
  return rules.filter((r, i) => !rules.slice(i + 1).some((later) => later.tool === r.tool && later.pattern === r.pattern));
}

// --- Claude Code ---

/** One rule in Claude Code's settings.json permission syntax, or null when it has none. */
export function claudeRule(rule: PermissionRule): string | null {
  switch (rule.tool) {
    case "bash":
      return `Bash(${rule.pattern})`;
    case "edit":
      return `Edit(${rule.pattern})`;
    case "read":
      return `Read(${rule.pattern})`;
    case "mcp": {
      const [server, tool] = splitMcp(rule.pattern);
      if (server === "*") return null;
      return tool === "*" ? `mcp__${server}` : `mcp__${server}__${tool}`;
    }
    case "web":
      if (rule.pattern === "*") return "WebFetch";
      return rule.pattern.startsWith("*.") ? null : `WebFetch(domain:${rule.pattern})`;
  }
}

/**
 * The rules as Claude Code's settings.json permissions. An ask rule goes to Myrel's approval card when
 * the run can ask (`asks`); otherwise nobody could answer, so it denies.
 */
export function claudePermissions(rules: PermissionRule[], asks: boolean): { allow: string[]; ask: string[]; deny: string[] } {
  const out = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  for (const rule of lastWins(rules)) {
    const text = claudeRule(rule);
    if (!text) continue;
    const action: PermissionAction = rule.action === "ask" && !asks ? "deny" : rule.action;
    out[action].push(text);
  }
  return out;
}

// --- OpenCode ---

type OpencodeRule = { action: string; resource: string; effect: string };

/** The project's rules for opencode 2's ordered `permissions` (the last match wins), after the run's own. */
export function opencodeV2Rules(rules: PermissionRule[], canAsk: boolean): OpencodeRule[] {
  return rules.flatMap((rule): OpencodeRule[] => {
    const effect = rule.action === "ask" && !canAsk ? "deny" : rule.action;
    const target = opencodeTarget(rule, "shell");
    return target ? [{ action: target.action, resource: target.resource, effect }] : [];
  });
}

/**
 * The project's rules added to opencode 1's `permission` object: each tool's patterns in order, the
 * last match winning, after the access level's own rule for everything ("*"). Headless, ask declines.
 */
export function opencodeV1Permission(base: Record<string, unknown>, rules: PermissionRule[]): Record<string, unknown> {
  const permission: Record<string, unknown> = { ...base };
  for (const rule of rules) {
    const target = opencodeTarget(rule, "bash");
    if (!target) continue;
    const effect = rule.action === "ask" ? "deny" : rule.action;
    const current = permission[target.action];
    const patterns: Record<string, unknown> = typeof current === "string" ? { "*": current } : { ...((current as Record<string, unknown> | undefined) ?? {}) };
    // A pattern set again moves to the end, so the last rule for it is the one that counts.
    delete patterns[target.resource];
    patterns[target.resource] = effect;
    permission[target.action] = patterns;
  }
  return permission;
}

function opencodeTarget(rule: PermissionRule, shell: string): { action: string; resource: string } | null {
  switch (rule.tool) {
    case "bash":
      return { action: shell, resource: rule.pattern };
    case "edit":
    case "read":
      return { action: rule.tool, resource: expandHome(rule.pattern) };
    case "mcp": {
      const [server, tool] = splitMcp(rule.pattern);
      return server === "*" ? null : { action: `${server}_${tool}`, resource: "*" };
    }
    case "web":
      return null;
  }
}

// --- Steps a CLI asks about (ACP) ---

/** A step a CLI asks permission for, as far as the request says. */
export type AskedStep =
  | { tool: "bash"; command: string }
  | { tool: "edit" | "read"; paths: string[] }
  | { tool: "mcp"; server: string; name: string }
  | { tool: "web"; url: string };

/**
 * What the rules decide about a step (the last matching rule's action), or undefined when none
 * matches. A step on several files takes the strictest of the files' answers.
 */
export function decide(rules: PermissionRule[], step: AskedStep, cwd: string): PermissionAction | undefined {
  if (step.tool === "edit" || step.tool === "read") {
    const answers = step.paths.map((path) => decideOne(rules, (r) => r.tool === step.tool && matchPath(r.pattern, path, cwd)));
    if (answers.includes("deny")) return "deny";
    if (answers.includes("ask")) return "ask";
    return answers.every((a) => a === "allow") && answers.length ? "allow" : undefined;
  }
  return decideOne(rules, (r) => r.tool === step.tool && matchStep(r, step));
}

function decideOne(rules: PermissionRule[], matches: (rule: PermissionRule) => boolean): PermissionAction | undefined {
  return rules.findLast(matches)?.action;
}

function matchStep(rule: PermissionRule, step: AskedStep): boolean {
  switch (step.tool) {
    case "bash":
      return matchCommand(rule.pattern, step.command);
    case "mcp": {
      const [server, tool] = splitMcp(rule.pattern);
      return (server === "*" || server === step.server) && glob(tool).test(step.name);
    }
    case "web": {
      let host: string;
      try {
        host = new URL(step.url).hostname.toLowerCase();
      } catch {
        return false;
      }
      if (rule.pattern === "*") return true;
      return rule.pattern.startsWith("*.") ? host.endsWith(rule.pattern.slice(1)) : host === rule.pattern;
    }
    default:
      return false;
  }
}

/**
 * Whether a command matches a bash pattern: a pattern ending in `*` matches what starts with the rest
 * (`git push *` also matches `git push` alone); any other pattern matches the command exactly.
 * Whitespace runs count as one space.
 */
export function matchCommand(pattern: string, command: string): boolean {
  const c = command.trim().replace(/\s+/g, " ");
  const p = pattern.trim().replace(/\s+/g, " ");
  if (!p.endsWith("*")) return c === p;
  const start = p.slice(0, -1);
  return c.startsWith(start) || (start.endsWith(" ") && c === start.trimEnd());
}

/**
 * Whether a file matches a path pattern: relative to the folder the CLI works in, or under the home
 * folder with `~/`. `*` stays within a folder, `**` crosses them; a pattern with no `/` matches the
 * file's name at any depth.
 */
export function matchPath(pattern: string, path: string, cwd: string): boolean {
  const full = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  if (pattern.startsWith("~/")) {
    const rel = relative(homedir(), full);
    return !rel.startsWith("..") && !isAbsolute(rel) && glob(pattern.slice(2)).test(toSlash(rel));
  }
  const rel = relative(cwd, full);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  const slashed = toSlash(rel);
  if (!pattern.includes("/")) return glob(pattern).test(slashed.split("/").pop() ?? slashed);
  return glob(pattern).test(slashed);
}

/** A glob as a regular expression: `**` any path, `*` anything but `/`, `?` one character. */
function glob(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*" && pattern[i + 1] === "*") {
      // `**/` also matches no folder at all.
      if (pattern[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

function splitMcp(pattern: string): [string, string] {
  const dot = pattern.indexOf(".");
  return [pattern.slice(0, dot), pattern.slice(dot + 1)];
}

function expandHome(pattern: string): string {
  return pattern.startsWith("~/") ? `${toSlash(homedir())}/${pattern.slice(2)}` : pattern;
}

function toSlash(path: string): string {
  return path.split("\\").join("/");
}

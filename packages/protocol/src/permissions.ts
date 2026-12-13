import { z } from "zod";

/**
 * A project's permission rules: one ordered list that Myrel compiles into each local CLI's own
 * permission settings (see myrel-runner's permissions.ts), so owners do not set up every CLI apart.
 * The last rule that matches a step decides it (OpenCode's way); a step no rule matches follows the
 * computer's access level. Myrel's own denies (pull requests and issues through gh, SSH keys) always
 * hold, whatever a rule allows.
 */

export const PERMISSION_ACTIONS = ["allow", "ask", "deny"] as const;
export const PermissionAction = z.enum(PERMISSION_ACTIONS);
export type PermissionAction = z.infer<typeof PermissionAction>;

/**
 * What a rule is about. bash: a shell command. edit and read: the CLI's own file tools (a command
 * such as `cat` is a bash step). mcp: a connector's tool. web: the CLI's own fetch of a web page.
 */
export const PERMISSION_TOOLS = ["bash", "edit", "read", "mcp", "web"] as const;
export const PermissionTool = z.enum(PERMISSION_TOOLS);
export type PermissionTool = z.infer<typeof PermissionTool>;

export const MAX_PERMISSION_RULES = 50;
const MAX_PATTERN = 300;

/** Myrel's own MCP server, which no rule may name: without its tools the agent cannot answer anyone. */
const MYREL_SERVER = "myrel";

// Control characters (newlines too) never fit a pattern.
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const MCP = /^([a-z][a-z0-9_-]{0,40}|\*)\.([A-Za-z0-9_*-]{1,100})$/;

/**
 * Why a pattern does not fit its tool, or null when it does.
 * bash: a command, or its start and `*` (`git push *` is git push with anything or nothing after it,
 * `npm*` anything that starts with npm). edit, read: a path glob relative to the folder the CLI works
 * in, or `~/` and one under the home folder (`*` within a folder, `**` across folders; one with no `/`
 * matches the file's name at any depth). mcp: `server.tool`, `*` for any. web: a host, `*.` and a
 * domain for its subdomains, or `*` for any.
 */
export function permissionPatternError(tool: PermissionTool, pattern: string): string | null {
  if (!pattern) return "Empty pattern";
  if (pattern.length > MAX_PATTERN) return `At most ${MAX_PATTERN} characters`;
  if (CONTROL.test(pattern)) return "One line, no control characters";
  switch (tool) {
    case "bash":
      // Claude Code's rules end at the first closing parenthesis.
      return /[()]/.test(pattern) ? "No parentheses" : null;
    case "edit":
    case "read": {
      if (/[()[\]{}\\]/.test(pattern)) return "No parentheses, brackets, braces or backslashes";
      if (pattern.startsWith("/")) return "Relative to the project folder, or starting with ~/";
      if (pattern.includes("~") && !/^~\/[^~]*$/.test(pattern)) return "~ only as ~/ at the start";
      if (pattern.split("/").includes("..")) return "No .. in the path";
      return null;
    }
    case "mcp": {
      const m = MCP.exec(pattern);
      if (!m) return "server.tool, such as github.create_issue or github.*";
      return m[1] === MYREL_SERVER ? "Myrel's own tools cannot be ruled" : null;
    }
    case "web": {
      if (pattern === "*") return null;
      return HOST.test(pattern.startsWith("*.") ? pattern.slice(2) : pattern) ? null : "A host such as api.example.com or *.example.com";
    }
  }
}

/** How a pattern is kept: trimmed, a path without a leading ./, a host in lower case. */
function normalPattern(tool: PermissionTool, pattern: string): string {
  const p = pattern.trim();
  if (tool === "web") return p.toLowerCase();
  if (tool === "edit" || tool === "read") return p.replace(/^(\.\/)+/, "") || p;
  return p;
}

export const PermissionRule = z
  .object({ action: PermissionAction, tool: PermissionTool, pattern: z.string().max(MAX_PATTERN * 2) })
  .transform((r) => ({ ...r, pattern: normalPattern(r.tool, r.pattern) }))
  .superRefine((r, ctx) => {
    const error = permissionPatternError(r.tool, r.pattern);
    if (error) ctx.addIssue({ code: "custom", path: ["pattern"], message: error });
  });
export type PermissionRule = z.infer<typeof PermissionRule>;

export const PermissionRules = z.array(PermissionRule).max(MAX_PERMISSION_RULES);
export type PermissionRules = z.infer<typeof PermissionRules>;

/** A rule as one line names it, e.g. "deny bash `rm -rf *`". */
export function permissionRuleText(rule: PermissionRule): string {
  return `${rule.action} ${rule.tool} \`${rule.pattern}\``;
}

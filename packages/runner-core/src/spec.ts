import { z } from "zod";

/**
 * The coding harness a task runs. Each one is a CLI agent that edits code and
 * runs commands on its own; Myrel only starts it and reads its output.
 * - opencode: OpenCode, any model (the default, since Myrel is multi-model).
 * - claude-code: Claude Code (`claude -p`), Claude models only.
 * - codex: Codex CLI (`codex exec`), OpenAI-compatible models with the Responses API.
 * - shell: no model; the prompt is a bash script. For running tests or a build.
 */
export const HarnessId = z.enum(["opencode", "claude-code", "codex", "shell"]);
export type HarnessId = z.infer<typeof HarnessId>;

/** How the harness reaches its model. The key itself is a secret and travels separately. */
export const ModelConfig = z.object({
  /** Wire format: OpenAI-compatible chat or Anthropic messages. */
  kind: z.enum(["openai", "anthropic"]),
  /** Myrel's provider id, e.g. "fireworks". */
  provider: z.string().min(1),
  /** The provider's model id, e.g. "accounts/fireworks/models/kimi-k2p6". */
  id: z.string().min(1),
  baseUrl: z.string().url().optional(),
  /** The model reads images, so the harness may show it screenshots and photos. */
  images: z.boolean().optional(),
  /**
   * An OpenAI-compatible model whose provider also speaks Anthropic's Messages API (Fireworks), so
   * Claude Code can run with it through Myrel's proxy.
   */
  messages: z.boolean().optional(),
});
export type ModelConfig = z.infer<typeof ModelConfig>;

export const RepoSpec = z.object({
  /** HTTPS clone URL, e.g. https://github.com/acme/app.git */
  url: z.string().url(),
  /** Branch to start from. Empty = the repository's default branch. */
  baseBranch: z.string().max(200).optional(),
  /** Branch to work on. Empty = a new branch named after the task. Reuse a PR's branch to update it. */
  branch: z.string().max(200).optional(),
});
export type RepoSpec = z.infer<typeof RepoSpec>;

/**
 * Where a task's work is kept between tasks: a git remote the runner pushes
 * every result to, and the next task starts from (a Cloudflare Artifacts repo
 * per thread). Its access token is a secret and travels separately.
 */
export const WorkspaceSpec = z.object({
  /** HTTPS git remote. */
  remote: z.string().url(),
});
export type WorkspaceSpec = z.infer<typeof WorkspaceSpec>;

/**
 * A connector (MCP server) the thread's agent gets besides Myrel's own tools. A remote one is
 * reached through Myrel's gateway with the same token as Myrel's tools (MYREL_MCP_TOKEN). A command
 * starts next to the harness; `env` maps each of its variables to the secret that holds the value.
 */
export const McpConnector = z.discriminatedUnion("transport", [
  z.object({ transport: z.literal("http"), name: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/), url: z.string().url() }),
  z.object({
    transport: z.literal("stdio"),
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/),
    command: z.string().min(1).max(200),
    args: z.array(z.string().max(2000)).max(50).default([]),
    env: z.record(z.string(), z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).default({}),
  }),
]);
export type McpConnector = z.infer<typeof McpConnector>;

/** One unit of work handed to a runner. Stored with the task, so it holds no secrets. */
export const TaskSpec = z.object({
  taskId: z.string().min(1),
  title: z.string().min(1).max(120),
  prompt: z.string().min(1).max(100_000),
  harness: HarnessId.default("opencode"),
  repo: RepoSpec.optional(),
  workspace: WorkspaceSpec.optional(),
  /** The thread's page: each commit of the run carries it as a Myrel-Thread trailer (see @myrel/protocol's git-hooks.ts). */
  threadUrl: z.string().url().max(500).optional(),
  /** Commit, push and open (or update) a pull request when the harness finishes with changes. */
  openPr: z.boolean().default(false),
  model: ModelConfig.optional(),
  /**
   * The thread's MCP endpoint, when the harness runs as the thread's agent and talks to people
   * through Myrel's tools. Its bearer token is a secret (MYREL_MCP_TOKEN).
   */
  mcp: z.object({ url: z.string().url(), connectors: z.array(McpConnector).max(30).optional() }).optional(),
  /**
   * Skills to put in the sandbox before the harness starts: a JSON SkillBundle at this address,
   * read with the MCP token (see MYREL_SKILLS_URL in the task script).
   */
  skills: z.object({ url: z.string().url() }).optional(),
  /**
   * When the harness ends, what it left uncommitted or unpushed in each GitHub repository under
   * `dir` is pushed to `branch` there, so the work outlives the sandbox (see the task script).
   */
  saveRepos: z.object({ dir: z.string().min(1), branch: z.string().min(1).max(200) }).optional(),
  timeoutSec: z
    .number()
    .int()
    .positive()
    .max(4 * 3600)
    .default(1800),
});
export type TaskSpec = z.infer<typeof TaskSpec>;
export type TaskSpecInput = z.input<typeof TaskSpec>;

/** Steps every task goes through, shown as the first lines of the thread's checklist. */
export const Phase = z.enum(["prepare", "clone", "agent", "save", "publish"]);
export type Phase = z.infer<typeof Phase>;

export const TodoStatus = z.enum(["pending", "in_progress", "done"]);
export type TodoStatus = z.infer<typeof TodoStatus>;

/** The subagent an event comes from (see LineAgent in @myrel/protocol); absent for the agent's own. */
export const EventAgent = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(100),
  state: z.enum(["started", "done", "failed"]).optional(),
  model: z.string().max(200).optional(),
  tokens: z.number().int().nonnegative().optional(),
});
export type EventAgent = z.infer<typeof EventAgent>;

/**
 * What a runner reports while a task runs. Every runner (the cloud sandbox,
 * the local `myrel-runner`) speaks this, whatever harness it starts.
 */
export const RunnerEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("phase"),
    phase: Phase,
    state: z.enum(["started", "done", "failed", "skipped"]),
    detail: z.string().max(500).optional(),
  }),
  /** The harness's own plan (OpenCode's todowrite, Claude Code's TodoWrite). Replaces the previous list. */
  z.object({
    type: z.literal("todos"),
    items: z.array(z.object({ text: z.string().max(300), status: TodoStatus })).max(50),
  }),
  /** Terminal output. */
  z.object({
    type: z.literal("log"),
    stream: z.enum(["stdout", "stderr", "system"]),
    text: z.string(),
    /** How long the step this line reports took (opening the sandbox, starting the harness). */
    ms: z.number().nonnegative().optional(),
    agent: EventAgent.optional(),
  }),
  /**
   * The harness used a tool (edited a file, ran a command). `ms` is how long it ran, when the
   * harness reports the tool once it finished; without it the tool ran until the next one started.
   */
  z.object({
    type: z.literal("tool"),
    name: z.string().max(100),
    title: z.string().max(500),
    ms: z.number().nonnegative().optional(),
    agent: EventAgent.optional(),
  }),
  /**
   * The harness compacted its context (summarized the conversation to make room): how (auto or
   * manual) and the context's size in tokens before, when it says.
   */
  z.object({
    type: z.literal("compacted"),
    trigger: z.enum(["auto", "manual"]).optional(),
    tokens: z.number().int().nonnegative().optional(),
  }),
  /** Prose the harness wrote. The last one is the task's summary. */
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("pr"), url: z.string().url() }),
  z.object({
    type: z.literal("usage"),
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
    cachedInputTokens: z.number().nonnegative().optional(),
    /** Time spent in model calls, where it is measured. */
    modelMs: z.number().nonnegative().optional(),
    /** Time the run waited for a person to allow a step. */
    waitMs: z.number().nonnegative().optional(),
    /** The model the harness says it used. */
    model: z.string().max(200).optional(),
  }),
  /** Always the last event of a task. */
  z.object({
    type: z.literal("done"),
    ok: z.boolean(),
    exitCode: z.number().int().optional(),
    error: z.string().max(4000).optional(),
  }),
]);
export type RunnerEvent = z.infer<typeof RunnerEvent>;

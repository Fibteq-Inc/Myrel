import { z } from "zod";
import { CloudEnv, CloudEnvInput, NO_CLOUD_ENV } from "./cloud-env";
import { UsageBudget } from "./budget";
import { ProjectColor, ProjectIcon, ProjectRole } from "./models";
import { PermissionRule, PermissionRules } from "./permissions";
import { CliAccountId, CliId, type CliModel, type RunnerCli, RunnerId } from "./runner";

/** Model providers a server can call. Each has its own key format and default model. */
export const ProviderId = z.enum(["fireworks", "anthropic", "openai"]);
export type ProviderId = z.infer<typeof ProviderId>;

export const ProviderInfo = z.object({
  id: ProviderId,
  name: z.string(),
  defaultModel: z.string(),
  /** Whether the server has its own key for it (a secret or an instance key). */
  serverKey: z.boolean(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

/** A stored model key. The key itself never leaves the server; `hint` is its last characters. */
export const ApiKey = z.object({
  id: z.string(),
  provider: ProviderId,
  label: z.string(),
  hint: z.string(),
  /** "user": the caller's own key. "instance": shared by admins with every project on the server. */
  scope: z.enum(["user", "instance"]),
  createdAt: z.iso.datetime(),
});
export type ApiKey = z.infer<typeof ApiKey>;

export const CreateApiKeyInput = z.object({
  provider: ProviderId,
  label: z.string().trim().min(1).max(80),
  key: z.string().trim().min(8).max(500),
  scope: z.enum(["user", "instance"]).default("user"),
});
export type CreateApiKeyInput = z.input<typeof CreateApiKeyInput>;

/** null fields fall back to the server default. */
/**
 * Where a project's tasks run. auto: on the person's computer when the
 * project has a local folder and that computer is online, otherwise in the
 * cloud sandbox. local / cloud: always there.
 */
export const TaskTarget = z.enum(["auto", "local", "cloud"]);
export type TaskTarget = z.infer<typeof TaskTarget>;

/**
 * The CLI cloud turns run with in the thread's sandbox. Claude Code needs an Anthropic model and
 * Codex an OpenAI-compatible one; with another model the turn runs with OpenCode and says so.
 */
export const CloudCli = z.enum(["opencode", "claude", "codex"]);
export type CloudCli = z.infer<typeof CloudCli>;

/**
 * A project's default model and effort for one CLI; null: the CLI's own default. `account`: the login
 * the project's threads run it with (RunnerCli.accounts' id) on a computer that has it; null or
 * absent: the CLI's own. Absent in an update: the saved one stays.
 */
export const CliModelDefault = z.object({
  model: z.string().trim().min(1).max(200).nullable(),
  effort: z.string().trim().min(1).max(20).nullable(),
  account: CliAccountId.nullable().optional(),
  /**
   * For a CLI in REVIEW_CLIS: the model that judges its commands at auto access; null: the person's own
   * pick (Me.reviewModels), else the thread's model. Absent in an update: the saved one stays.
   */
  reviewModel: z.string().trim().min(1).max(200).nullable().optional(),
});
export type CliModelDefault = z.infer<typeof CliModelDefault>;


/**
 * The CLIs whose commands a model of their own judges at auto access because the CLI has no reviewer
 * (OpenCode 2, see the runner's opencode-review.ts).
 */
export const REVIEW_CLIS = ["opencode"] as const satisfies readonly CliId[];

/** The models a CLI lists on any of these computers, each once. */
export function modelsOf(cli: CliId, computers: { clis: RunnerCli[] }[]): CliModel[] {
  const models = computers.flatMap((r) => r.clis.find((c) => c.id === cli)?.models ?? []);
  return models.filter((m, i) => models.findIndex((o) => o.id === m.id) === i);
}

/** Per CLI in REVIEW_CLIS, the model that judges its commands in this person's projects that pick none. */
export const ReviewModels = z.partialRecord(CliId, z.string().trim().min(1).max(200));
export type ReviewModels = z.infer<typeof ReviewModels>;

/** Defaults per CLI for the project's threads on a computer, keyed by CliId. */
export const CliModelDefaults = z.partialRecord(CliId, CliModelDefault);
export type CliModelDefaults = z.infer<typeof CliModelDefaults>;

/**
 * The CLIs that may judge visual checks (ProjectSettings.visualCheck), each with the model, effort
 * and login to judge with (null parts: the CLI's own). For a round Myrel picks one the computer runs,
 * preferring one other than the CLI that made the change and one not at its usage limit; with none
 * listed, any other CLI. A project's list wins over the person's own (Me.checkModels).
 */
export const CheckModels = CliModelDefaults;
export type CheckModels = CliModelDefaults;

/**
 * The CLIs a project's coordinator can run with (ProjectSettings.coordinator): only ones that can run
 * with none of their built-in tools for one run, since every member's message then starts one on a
 * person's computer. Claude Code can (`--tools ""`); Codex cannot yet, its commands come from many
 * separate features and it loads the person's own MCP servers.
 */
export const COORDINATOR_CLIS = ["claude"] as const satisfies readonly CliId[];
export const CoordinatorCli = z.enum(COORDINATOR_CLIS);
export type CoordinatorCli = z.infer<typeof CoordinatorCli>;

/**
 * How a project's coordinator works. model: with the server's model (ProjectSettings.provider and
 * model), as always. cli: with a CLI on the computer of the person who turned it on, in a session of
 * its own each turn and with only Myrel's coordinator tools; the server's model answers whenever it
 * cannot (the computer offline, the CLI failing or at its limit).
 */
export const CoordinatorSettings = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("model") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    /** The computer's name, for the members who do not own it. */
    computer: z.string(),
    /** Whose computer it is: the person who turned it on, who alone changes it. */
    by: z.string(),
    cli: CliId,
    /** From the CLI's own list (RunnerCli.models); null: the CLI's own default. */
    model: z.string().nullable(),
    effort: z.string().nullable(),
    /**
     * The login it runs the CLI with (RunnerCli.accounts' id); null: the CLI's own. One the computer no
     * longer has runs the CLI's own too. Older servers never send it.
     */
    account: CliAccountId.nullable().catch(null).default(null),
  }),
]);
export type CoordinatorSettings = z.infer<typeof CoordinatorSettings>;

/** Turns the coordinator's CLI on (on one of your own computers with the project's folder) or off. */
export const CoordinatorInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("model") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    cli: CoordinatorCli,
    model: z.string().trim().min(1).max(200).nullable(),
    effort: z.string().trim().min(1).max(20).nullable(),
    /** One of the computer's logins of the CLI; null: its own. Absent: the saved one stays while the computer and CLI do. */
    account: CliAccountId.nullable().optional(),
  }),
]);
export type CoordinatorInput = z.infer<typeof CoordinatorInput>;

/**
 * Where memory upkeep (the thread that checks the project's notes now and then) runs and with what.
 * default: like the project's threads, working for the default folder's computer owner, so the folder's
 * CLI with the project's default model, or the cloud when no computer of theirs fits. cli: with a CLI
 * on the computer of the person who picked it (only they change it; the thread works for them there).
 * cloud: in the cloud with that cloud CLI and the cloud's model; picking it counts as agreeing to spend
 * plan usage, so upkeep in mode "auto" starts even when the project has no computer.
 */
export const UpkeepSettings = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    /** The computer's name, for the members who do not own it. */
    computer: z.string(),
    /** Whose computer it is: the person who picked it, who alone changes it. */
    by: z.string(),
    cli: CliId,
    /** From the CLI's own list (RunnerCli.models); null: the project's default for the CLI, else the CLI's own. */
    model: z.string().nullable(),
    effort: z.string().nullable(),
    /** The login it runs the CLI with (RunnerCli.accounts' id); null: the project's default for the CLI, else its own. */
    account: CliAccountId.nullable().catch(null).default(null),
  }),
  z.object({ mode: z.literal("cloud"), cli: CloudCli }),
]);
export type UpkeepSettings = z.infer<typeof UpkeepSettings>;

/** Sets where memory upkeep runs: back to the default, a CLI on one of your own computers with the project's folder, or the cloud. */
export const UpkeepInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    cli: CliId,
    model: z.string().trim().min(1).max(200).nullable(),
    effort: z.string().trim().min(1).max(20).nullable(),
    account: CliAccountId.nullable().default(null),
  }),
  z.object({ mode: z.literal("cloud"), cli: CloudCli }),
]);
export type UpkeepInput = z.infer<typeof UpkeepInput>;

/**
 * A host the cloud sandbox may reach in limited network mode: a host name, or `*.` and a domain for
 * its subdomains. Lower case, no scheme, port or path.
 */
export const CloudHost = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "A host name such as api.example.com or *.example.com");

/**
 * What a cloud turn's sandbox may reach on the Internet. open: anything, as always. limited: only
 * HTTP and HTTPS to the hosts coding needs (GitHub, the package registries, this Myrel server; see
 * DEFAULT_CLOUD_HOSTS) and `hosts`; everything else is refused and shows in the turn's terminal.
 */
export const CloudNetwork = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("open") }),
  z.object({ mode: z.literal("limited"), hosts: z.array(CloudHost).max(100) }),
]);
export type CloudNetwork = z.infer<typeof CloudNetwork>;

/** The hosts a limited cloud sandbox can always reach, besides the Myrel server itself. */
export const DEFAULT_CLOUD_HOSTS: readonly string[] = [
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "*.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "models.dev",
];

/** Whether `host` is one of `allowed` (exact, or under a `*.` entry's domain). */
export function cloudHostAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowed.some((a) => (a.startsWith("*.") ? h.endsWith(a.slice(1)) : h === a));
}

/** Hosts typed one per line (or separated by spaces or commas): the hosts, or the entries that are not one. */
export function parseCloudHosts(text: string): { hosts: string[] } | { invalid: string[] } {
  const entries = text
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const invalid = entries.filter((l) => !CloudHost.safeParse(l).success);
  if (invalid.length) return { invalid };
  return { hosts: [...new Set(entries.map((l) => CloudHost.parse(l)))] };
}

export const ProjectSettings = z.object({
  name: z.string(),
  provider: ProviderId.nullable(),
  model: z.string().nullable(),
  keyId: z.string().nullable(),
  taskTarget: TaskTarget,
  /** Older servers never send them; null = first letter / accent color. */
  icon: ProjectIcon.nullable().default(null),
  color: ProjectColor.nullable().default(null),
  /** Older servers never send it. */
  cloudCli: CloudCli.default("opencode"),
  /** What the cloud sandbox may reach on the Internet. Older servers never send it. */
  cloudNetwork: CloudNetwork.catch({ mode: "open" }).default({ mode: "open" }),
  /** The cloud sandbox's setup script and variables, secret ones by name only. Older servers never send it. */
  cloudEnv: CloudEnv.catch(NO_CLOUD_ENV).default(NO_CLOUD_ENV),
  /**
   * The project's permission rules for the CLIs on members' computers, in order: the last that matches
   * a step decides it (see permissions.ts). Older servers never send it.
   */
  permissionRules: z.array(PermissionRule).catch([]).default([]),
  /** Older servers never send it. */
  cliModels: CliModelDefaults.default({}),
  /**
   * Work that changes what people see gets a visual check before its pull request: a separate
   * evaluator thread takes screenshots and judges them (see apps/api/skills/visual-check). Off by default.
   * Older servers never send it.
   */
  visualCheck: z.boolean().default(false),
  /** The CLIs that may judge its visual checks; empty: the person's own list, else any other CLI. Older servers never send it. */
  checkModels: CheckModels.default({}),
  /**
   * Each new commit of a thread's pull request, once its CI is green, is read by a separate reviewer
   * thread on another CLI than the one that wrote it (the evaluator list in checkModels picks it), at
   * most two rounds; findings go back to the thread and stay in Myrel. Off by default. Older servers
   * never send it.
   */
  codeReview: z.boolean().default(false),
  /**
   * In a git repository, each thread works on the person's computer in its own worktree and branch, so
   * threads never change each other's files. Off: threads work in the project's folder itself (a game whose
   * editor watches it, say), one turn at a time on each computer while the others wait (folderQueue). On by
   * default; a computer whose own setting is off (RunnerSettings.worktrees) shares the folder either way,
   * without the queue. Cloud turns always work in their own sandbox. Older servers never send it.
   */
  worktrees: z.boolean().default(true),
  /**
   * With worktrees off: one turn of the project at a time on each computer, the others waiting for it (on by
   * default). Off: the turns work in the folder side by side, kept apart only by the agents' rules. Older
   * servers never send it.
   */
  folderQueue: z.boolean().default(true),
  /** How the coordinator works; older servers never send it. One the app cannot read counts as the server's model. */
  coordinator: CoordinatorSettings.catch({ mode: "model" }).default({ mode: "model" }),
  /** Where memory upkeep runs and with what; older servers never send it. One the app cannot read counts as the default. */
  upkeep: UpkeepSettings.catch({ mode: "default" }).default({ mode: "default" }),
  /**
   * What each thread may use before its turn stops and the person it works for is asked whether to go on
   * (UsageBudget; a thread's own Thread.budget wins). Null: off, the default. Older servers never send it.
   */
  threadBudget: UsageBudget.nullable().catch(null).default(null),
  /**
   * What a standing goal may use in all (the coordinator and the threads it opens for the goal) unless the
   * person who set it named another; the goal ends once it is used up. Null: off, the default.
   */
  goalBudget: UsageBudget.nullable().catch(null).default(null),
  /**
   * A thread whose CLI stops at its subscription's usage limit continues on its own once the limit resets.
   * On by default. Older servers never send it.
   */
  resumeAfterLimit: z.boolean().default(true),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

export const UpdateProjectSettingsInput = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  provider: ProviderId.nullable().optional(),
  model: z.string().trim().max(200).nullable().optional(),
  keyId: z.string().nullable().optional(),
  taskTarget: TaskTarget.optional(),
  icon: ProjectIcon.nullable().optional(),
  color: ProjectColor.nullable().optional(),
  cloudCli: CloudCli.optional(),
  cloudNetwork: CloudNetwork.optional(),
  cloudEnv: CloudEnvInput.optional(),
  /** Replaces the whole list. */
  permissionRules: PermissionRules.optional(),
  /** Replaces the defaults of the CLIs it names; a CLI with both null goes back to its own default. */
  cliModels: CliModelDefaults.optional(),
  visualCheck: z.boolean().optional(),
  codeReview: z.boolean().optional(),
  /** Replaces the whole list. */
  checkModels: CheckModels.optional(),
  worktrees: z.boolean().optional(),
  folderQueue: z.boolean().optional(),
  coordinator: CoordinatorInput.optional(),
  upkeep: UpkeepInput.optional(),
  /** Null turns it off; a budget with neither part set counts as off too. */
  threadBudget: UsageBudget.nullable().optional(),
  goalBudget: UsageBudget.nullable().optional(),
  resumeAfterLimit: z.boolean().optional(),
});
export type UpdateProjectSettingsInput = z.infer<typeof UpdateProjectSettingsInput>;

export const InviteRole = z.enum(["admin", "member"]);
export type InviteRole = z.infer<typeof InviteRole>;

export const Invite = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  email: z.string(),
  role: InviteRole,
  invitedBy: z.string(),
  createdAt: z.iso.datetime(),
});
export type Invite = z.infer<typeof Invite>;

export const CreateInviteInput = z.object({
  email: z.email().trim().toLowerCase(),
  role: InviteRole.default("member"),
});
export type CreateInviteInput = z.input<typeof CreateInviteInput>;

export const UpdateMemberInput = z.object({ role: ProjectRole });
export type UpdateMemberInput = z.infer<typeof UpdateMemberInput>;

export const InstanceRole = z.enum(["admin", "user"]);
export type InstanceRole = z.infer<typeof InstanceRole>;

/**
 * One-time tips in the apps, each shown once per account: `computer` offers pairing a computer after
 * the first finished thread, `decision` explains the first decision card.
 */
export const TipId = z.enum(["computer", "decision"]);
export type TipId = z.infer<typeof TipId>;

/** `GET /api/me`. */
export const Me = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: InstanceRole,
  /** Whether the person finished or hid the "Get started" list; older servers do not send it (the apps then never show the list). */
  onboarded: z.boolean().optional(),
  /** The one-time tips the person has seen or closed; older servers do not send it (the apps then show no tips). */
  tips: z.array(z.string()).optional(),
  /** The CLIs that may judge the visual checks of the person's projects that list none (see CheckModels); older servers do not send it. */
  checkModels: CheckModels.optional(),
  /** The models that judge CLIs' commands in the person's projects that pick none (see ReviewModels); older servers do not send it. */
  reviewModels: ReviewModels.optional(),
});
export type Me = z.infer<typeof Me>;

export const SetCheckModelsInput = z.object({ checkModels: CheckModels });
export type SetCheckModelsInput = z.infer<typeof SetCheckModelsInput>;

export const SetReviewModelsInput = z.object({ reviewModels: ReviewModels });
export type SetReviewModelsInput = z.infer<typeof SetReviewModelsInput>;

/** Server settings admins change at runtime. */
export const AdminSettings = z.object({ signUpEnabled: z.boolean() });
export type AdminSettings = z.infer<typeof AdminSettings>;

/** What ran into a failure: the server (a request, an agent, the cron) or one of the apps. */
export const ErrorSource = z.enum(["api", "agent", "cron", "web", "desktop", "mobile"]);
export type ErrorSource = z.infer<typeof ErrorSource>;

/** An app's own failure (`POST /api/account/client-errors`); no message, file or token contents. */
export const ClientErrorInput = z.object({
  platform: z.enum(["web", "desktop", "mobile"]),
  /** The screen's route pattern, e.g. "/projects/$projectId". */
  where: z.string().trim().min(1).max(200),
  name: z.string().max(100).default("Error"),
  message: z.string().max(500),
  stack: z.string().max(4000).optional(),
  version: z.string().max(40).optional(),
});
export type ClientErrorInput = z.input<typeof ClientErrorInput>;

/** A kind of failure the server ran into, counted each time it comes back (`GET /api/admin/errors`). */
export const AdminErrorGroup = z.object({
  id: z.string(),
  source: ErrorSource,
  where: z.string(),
  name: z.string(),
  message: z.string(),
  stack: z.string().nullable(),
  count: z.number().int(),
  firstSeenAt: z.number(),
  lastSeenAt: z.number(),
});
export type AdminErrorGroup = z.infer<typeof AdminErrorGroup>;

/** The first steps of the people who signed up in the last `days` days (`GET /api/admin/funnel`). */
export const AdminFunnel = z.object({
  days: z.number().int(),
  signedUp: z.number().int(),
  verified: z.number().int(),
  inProject: z.number().int(),
  /** Gave a task: the coordinator answered a message of theirs. */
  asked: z.number().int(),
  /** A thread worked for them. */
  threadRan: z.number().int(),
  pairedComputer: z.number().int(),
});
export type AdminFunnel = z.infer<typeof AdminFunnel>;

export const UpdateAdminSettingsInput = AdminSettings.partial();
export type UpdateAdminSettingsInput = z.infer<typeof UpdateAdminSettingsInput>;

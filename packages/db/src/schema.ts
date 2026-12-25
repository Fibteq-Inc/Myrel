import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`)
    .$onUpdate(() => new Date()),
};

// --- Better Auth core tables (property names must match Better Auth field names) ---

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  /** Instance role: admins manage server settings and shared model keys. */
  role: text("role", { enum: ["admin", "user"] }).notNull().default("user"),
  /** When the person accepted the server's terms and privacy policy at sign-up (null: none asked). */
  termsAcceptedAt: integer("terms_accepted_at", { mode: "timestamp_ms" }),
  /** The version of those documents (ServerInfo.legal.version); a newer one can ask again. */
  termsVersion: text("terms_version"),
  /** When the person finished or hid the "Get started" list in the apps (null: still shown). */
  onboardedAt: integer("onboarded_at", { mode: "timestamp_ms" }),
  /** The one-time tips (TipId in @myrel/protocol) the person has seen, as a JSON array; null: none yet. */
  tipsSeen: text("tips_seen", { mode: "json" }).$type<string[]>(),
  /** The CLIs that may judge the visual checks of this person's projects that list none, JSON CheckModels in @myrel/protocol; null: none. */
  checkModels: text("check_models"),
  /** The models that judge CLIs' commands at auto access in this person's projects that pick none, JSON ReviewModels in @myrel/protocol; null: none. */
  reviewModels: text("review_models"),
  /** Which model the person's home coordinator works with, JSON in apps/api src/home/settings.ts; null: the server's model. */
  homeAgent: text("home_agent"),
  /** The home coordinator's morning summary, JSON HomeSummarySettings in @myrel/protocol; null: off. */
  homeSummary: text("home_summary"),
  /** Sign-in asks for a code from an authenticator app (or a recovery code) after the password. */
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).notNull().default(false),
  ...timestamps,
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Kept by the organization plugin; Myrel passes the organization explicitly and does not rely on it. */
    activeOrganizationId: text("active_organization_id"),
    ...timestamps,
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    ...timestamps,
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ...timestamps,
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

/**
 * Better Auth two-factor plugin: the person's authenticator app secret (sealed with the server's
 * secret by the plugin) and recovery codes (kept only as keyed hashes, see apps/api/src/two-factor.ts).
 * `verified` is false between turning it on and entering the first code.
 */
export const twoFactor = sqliteTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: integer("verified", { mode: "boolean" }).notNull().default(true),
    /** Wrong codes in a row; reaching the limit locks code sign-in until `lockedUntil`. */
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("two_factor_user_id_idx").on(t.userId)],
);

/** Better Auth passkey plugin: WebAuthn credentials a person signs in with instead of a password. */
export const passkey = sqliteTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull(),
    transports: text("transports"),
    aaguid: text("aaguid"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).default(sql`(unixepoch('subsec') * 1000)`),
  },
  (t) => [index("passkey_user_id_idx").on(t.userId), uniqueIndex("passkey_credential_id_idx").on(t.credentialID)],
);

// --- Better Auth organization plugin (see apps/api/src/orgs) ---

/** An organization: projects can belong to one instead of a person; its members reach all of them. */
export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: timestamps.createdAt,
});

/** A person in an organization. `role` is owner, admin or member (Better Auth may store several, comma separated). */
export const member = sqliteTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: timestamps.createdAt,
  },
  (t) => [uniqueIndex("member_org_user_idx").on(t.organizationId, t.userId), index("member_user_id_idx").on(t.userId)],
);

/** An invitation to an organization, accepted by the address's verified owner. */
export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** As Better Auth stores it (lowercased). */
    email: text("email").notNull(),
    role: text("role"),
    /** pending, accepted, rejected or canceled. */
    status: text("status").notNull().default("pending"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [index("invitation_org_idx").on(t.organizationId), index("invitation_email_idx").on(t.email)],
);

// --- Myrel ---

/**
 * Bring-your-own model keys. `ownerId` is a user id, or null for instance keys that admins
 * share with every project on the server. `secret` is AES-GCM ciphertext (see apps/api/src/crypto.ts);
 * `hint` is the last few characters, the only part ever shown again.
 */
export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    secret: text("secret").notNull(),
    hint: text("hint").notNull(),
    ...timestamps,
  },
  (t) => [index("api_keys_owner_id_idx").on(t.ownerId)],
);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdBy: text("created_by")
    .notNull()
    .references(() => user.id),
  /**
   * The organization the project belongs to; null = a person's own project. Every member of the
   * organization is a member of the project (project_members rows with via_org, see apps/api/src/orgs).
   */
  organizationId: text("organization_id").references(() => organization.id),
  /** Model settings; null = the server default (LLM_PROVIDER / LLM_MODEL). */
  llmProvider: text("llm_provider"),
  llmModel: text("llm_model"),
  /** When it was archived: out of the lists, read-only, nothing runs in it. Null = in use. */
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  /** How the project is marked in lists (ProjectIcon / ProjectColor in @myrel/protocol); null = first letter / accent. */
  icon: text("icon"),
  color: text("color"),
  /** Key the project's agents call the model with; null = an instance key for the provider. */
  llmKeyId: text("llm_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
  /** Default model and effort per CLI for threads on a computer, JSON (CliModelDefaults in @myrel/protocol); null = none. */
  cliModels: text("cli_models"),
  /** Where tasks run: auto, local or cloud (see TaskTarget in @myrel/protocol). */
  taskTarget: text("task_target").notNull().default("auto"),
  /** The CLI cloud turns run with (CloudCli in @myrel/protocol); null = OpenCode. */
  cloudCli: text("cloud_cli"),
  /**
   * What the cloud sandbox may reach on the Internet: JSON { hosts } (CloudNetwork "limited" in
   * @myrel/protocol: only the default hosts and these); null = everything, as always.
   */
  cloudNetwork: text("cloud_network"),
  /** The cloud sandbox's setup script, variables and the names of its secret ones: JSON CloudEnv in @myrel/protocol; null = none. */
  cloudEnv: text("cloud_env"),
  /** The secret variables' values, JSON by name, encrypted (apps/api sandbox/cloud-env.ts). Never leaves the server but into a cloud sandbox. */
  cloudSecrets: text("cloud_secrets"),
  /**
   * The project's permission rules for the CLIs on members' computers: JSON PermissionRule[] in
   * @myrel/protocol, in order (the last that matches decides); null = none.
   */
  permissionRules: text("permission_rules"),
  /** Interface work gets a visual check by a separate evaluator thread before its pull request (off by default). */
  visualCheck: integer("visual_check", { mode: "boolean" }).notNull().default(false),
  /** The CLIs that may judge its visual checks, JSON CheckModels in @myrel/protocol; null: the person's own list, else any other CLI. */
  checkModels: text("check_models"),
  /**
   * Each new commit of a thread's pull request, once its CI is green, is read by a reviewer thread on
   * another CLI, at most two rounds (off by default; see apps/api/src/checks/review.ts).
   */
  codeReview: integer("code_review", { mode: "boolean" }).notNull().default(false),
  /**
   * In a git repository, each thread works on the person's computer in its own worktree and branch (on by
   * default). Off: threads work in the project's folder itself, one turn at a time per computer unless
   * folderQueue is off.
   */
  worktrees: integer("worktrees", { mode: "boolean" }).notNull().default(true),
  /**
   * With worktrees off: one turn of the project at a time per computer, the others queued (on by default).
   * Off: its threads' turns work in the folder side by side.
   */
  folderQueue: integer("folder_queue", { mode: "boolean" }).notNull().default(true),
  /** The turns that ended before turn_stats existed have been copied into it (see projects/turn-history.ts). */
  turnHistory: integer("turn_history", { mode: "boolean" }).notNull().default(false),
  /**
   * The coordinator works with a CLI on a member's computer: JSON { mode: "cli", runnerId, cli, model,
   * effort, account, by } (CoordinatorSettings in @myrel/protocol, without the computer's name). null: with the
   * server's model, as always.
   */
  coordinator: text("coordinator"),
  /**
   * Where memory upkeep runs and with what: JSON { mode: "cli", runnerId, cli, model, effort, account, by } or
   * { mode: "cloud", cli } (UpkeepSettings in @myrel/protocol, without the computer's name). null: like the
   * project's threads, as always.
   */
  upkeep: text("upkeep"),
  /** What each thread may use before it stops and asks, JSON UsageBudget in @myrel/protocol; null = off (the default). */
  threadBudget: text("thread_budget"),
  /** What a standing goal may use in all unless its setter named another, JSON UsageBudget; null = off (the default). */
  goalBudget: text("goal_budget"),
  /** A thread stopped at its CLI's usage limit continues on its own once the limit resets (on by default). */
  resumeAfterLimit: integer("resume_after_limit", { mode: "boolean" }).notNull().default(true),
  /** Agents working right now (coordinator + threads), kept by ProjectAgent for the project list. */
  activeCount: integer("active_count").notNull().default(0),
  /** Open threads waiting on a person (a decision, approval or blocker), kept by ProjectAgent. */
  waitingCount: integer("waiting_count").notNull().default(0),
  /** When an agent last started or stopped working here, kept by ProjectAgent; null = nothing since the project was made. */
  lastActivityAt: integer("last_activity_at", { mode: "timestamp_ms" }),
  /** Threads at work or waiting on a person, JSON LiveThread[] in @myrel/protocol, kept by ProjectAgent; null until it first syncs. */
  liveThreads: text("live_threads"),
  /** The questions waiting on cards in its open threads and chat, JSON OpenCardRef[], kept by ProjectAgent; null until it first syncs. */
  openCards: text("open_cards"),
  ...timestamps,
});

/**
 * The headings a person groups their project list under, each for one scope: their own projects or one
 * organization's. Personal, like pins.
 */
export const projectCategories = sqliteTable(
  "project_categories",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The organization whose projects it groups; null = the person's own projects. */
    organizationId: text("organization_id").references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Its place in the person's list, lowest first. */
    position: integer("position").notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [index("project_categories_user_id_idx").on(t.userId)],
);

export const projectMembers = sqliteTable(
  "project_members",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["owner", "admin", "member"] }).notNull(),
    /** When this member pinned the project to the top of their own project lists; null = not pinned. */
    pinnedAt: integer("pinned_at", { mode: "timestamp_ms" }),
    /** The category this member keeps the project in; null = none. Deleting the category keeps the project. */
    categoryId: text("category_id").references(() => projectCategories.id, { onDelete: "set null" }),
    /** What this member is notified about here (ProjectNotify). */
    notify: text("notify", { enum: ["all", "mine", "off"] }).notNull().default("all"),
    /**
     * The row mirrors the person's membership of the project's organization: it is added, changed and
     * removed with that membership (syncOrgAccess), never on its own.
     */
    viaOrg: integer("via_org", { mode: "boolean" }).notNull().default(false),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index("project_members_user_id_idx").on(t.userId)],
);

/**
 * One row per model call. Written at call time with the price that applied then, so the
 * table doubles as the metering ledger for billing. No foreign keys on purpose: usage
 * records must outlive the projects, threads and users they mention.
 */
export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    projectId: text("project_id").notNull(),
    /** null = the coordinator's call. */
    threadId: text("thread_id"),
    /** The person whose message started the turn, when there was one. */
    userId: text("user_id"),
    agent: text("agent", { enum: ["coordinator", "thread", "home"] }).notNull(),
    /** Groups the model calls of one agent turn. */
    turnId: text("turn_id").notNull(),
    provider: text("provider").notNull(),
    /** The model that was asked for, e.g. "auto". */
    model: text("model").notNull(),
    /** The model the provider says answered, when it differs (routers). */
    servedModel: text("served_model"),
    /** All input tokens, cached ones included. */
    inputTokens: integer("input_tokens").notNull(),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull(),
    /** Estimated cost in millionths of a US dollar; null when the model has no known price. */
    costMicros: integer("cost_micros"),
    latencyMs: integer("latency_ms").notNull(),
    /**
     * Whose plan the call counts against: the project's owner when it was made. Written with the
     * row, so deleting the project, or changing its key or its owner later, does not take the spend
     * off anyone's limits.
     */
    billedTo: text("billed_to"),
    /** Whether the call ran on the service's key (no key of the project's own). Set with billedTo. */
    serviceKey: integer("service_key", { mode: "boolean" }),
  },
  (t) => [
    index("usage_events_project_created_idx").on(t.projectId, t.createdAt),
    index("usage_events_user_created_idx").on(t.userId, t.createdAt),
    index("usage_events_billed_created_idx").on(t.billedTo, t.createdAt),
  ],
);

/**
 * One row per finished agent turn that ran in a cloud sandbox: how long the task ran. The
 * hosted service's plans limit sandbox time with it, and the Usage page shows it. Like
 * usage_events it has no foreign keys, so the record outlives the project and thread.
 */
export const sandboxRuns = sqliteTable(
  "sandbox_runs",
  {
    /** The task's id. */
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    threadId: text("thread_id").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }).notNull(),
    seconds: integer("seconds").notNull(),
    /** Whose plan the run counts against: the project's owner when it ran (see usageEvents.billedTo). */
    billedTo: text("billed_to"),
  },
  (t) => [index("sandbox_runs_project_ended_idx").on(t.projectId, t.endedAt), index("sandbox_runs_billed_ended_idx").on(t.billedTo, t.endedAt)],
);

/**
 * One row per agent turn, for statistics: threads' turns on people's computers and in the cloud, and
 * the coordinator's turns with a CLI. Apart from usage_events on purpose: that is the billing ledger,
 * where a row without a price is charged a flat amount, and a person's own CLI costs the service
 * nothing. Figures only, never contents. No foreign keys, like usage_events.
 */
export const turnStats = sqliteTable(
  "turn_stats",
  {
    /** The task's id, which usage_events calls the turn's id. */
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    /** null = the coordinator's turn. */
    threadId: text("thread_id"),
    /** The person the turn worked for, when there was one. */
    userId: text("user_id"),
    runtime: text("runtime", { enum: ["local", "cloud"] }).notNull(),
    /** The CLI that did the work (CliId, or a cloud harness). */
    harness: text("harness").notNull(),
    /** Cloud turns: the provider whose model ran. */
    provider: text("provider"),
    /** Empty when the CLI did not say. */
    model: text("model").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }).notNull(),
    outcome: text("outcome", { enum: ["done", "failed", "cancelled"] }).notNull(),
    inputTokens: integer("input_tokens").notNull(),
    /** null: the CLI does not say. */
    cachedInputTokens: integer("cached_input_tokens"),
    outputTokens: integer("output_tokens").notNull(),
    /** Time in model calls; null when it was not measured. */
    modelMs: integer("model_ms"),
    /** Time waiting for a person to allow a step. */
    waitMs: integer("wait_ms").notNull().default(0),
    /** Cloud turns: what the model calls cost, as in usage_events; 0 for a person's own CLI. */
    costMicros: integer("cost_micros").notNull().default(0),
    unpricedCalls: integer("unpriced_calls").notNull().default(0),
  },
  (t) => [index("turn_stats_project_ended_idx").on(t.projectId, t.endedAt), index("turn_stats_user_idx").on(t.userId)],
);

/**
 * One row per agent turn running in a cloud sandbox right now, removed when it ends (it then has a
 * sandbox_runs row). Written before the sandbox starts, so it holds the turn's place while it does.
 * The hosted plans limit how many run at once with it, and count what the running turns spent so
 * far. A row whose turn was lost without ending is ignored once older than the longest a turn may run.
 */
export const sandboxActive = sqliteTable(
  "sandbox_active",
  {
    /** The task's id. */
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    /** Whose plan the run counts against (see sandboxRuns.billedTo). */
    billedTo: text("billed_to"),
    /** What the turn's model calls cost so far (millionths of a dollar), not yet in usage_events. */
    modelMicros: integer("model_micros").notNull().default(0),
    /** The turn's model calls so far that could not be priced. */
    unpricedCalls: integer("unpriced_calls").notNull().default(0),
  },
  (t) => [index("sandbox_active_billed_idx").on(t.billedTo, t.startedAt)],
);

/** Pending invitations to a project. The invitee accepts after signing in with `email`. */
export const projectInvites = sqliteTable(
  "project_invites",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Stored lowercased. */
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "member"] }).notNull(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    uniqueIndex("project_invites_project_email_idx").on(t.projectId, t.email),
    index("project_invites_email_idx").on(t.email),
  ],
);

/**
 * Read-only thread links: which thread a link's token opens. The ProjectAgent holds the shared copy and
 * the token that counts now, so a row left behind opens nothing.
 */
export const threadShares = sqliteTable(
  "thread_shares",
  {
    token: text("token").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [index("thread_shares_project_idx").on(t.projectId, t.threadId)],
);

/** Server-wide settings that admins change at runtime; they override the matching wrangler vars. */
export const instanceSettings = sqliteTable("instance_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamps.updatedAt,
});

// --- GitHub (a GitHub App; see apps/api/src/github) ---

/** A GitHub App installation on a user or organization account. `id` is GitHub's installation id. */
export const githubInstallations = sqliteTable("github_installations", {
  id: integer("id").primaryKey(),
  accountLogin: text("account_login").notNull(),
  accountType: text("account_type", { enum: ["User", "Organization"] }).notNull(),
  accountAvatarUrl: text("account_avatar_url"),
  ...timestamps,
});

/** Myrel users GitHub confirmed can reach an installation (checked with their GitHub sign-in). */
export const githubInstallationUsers = sqliteTable(
  "github_installation_users",
  {
    installationId: integer("installation_id")
      .notNull()
      .references(() => githubInstallations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.installationId, t.userId] }), index("github_installation_users_user_id_idx").on(t.userId)],
);

/**
 * Repositories of an installation that GitHub said the user can push to themselves, at their last
 * GitHub sign-in. An installation can cover more repositories than one of its members may see or
 * change, so connecting a repository to a project checks this, not only the installation, and so
 * does every write token for it (see repoWritable): Myrel's agents never write where the person who
 * connected the repository could not.
 */
export const githubUserRepos = sqliteTable(
  "github_user_repos",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    installationId: integer("installation_id")
      .notNull()
      .references(() => githubInstallations.id, { onDelete: "cascade" }),
    repoId: integer("repo_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.installationId, t.repoId] })],
);

/**
 * When githubUserRepos was last written for a person from what GitHub reported. Tells a person whose
 * push rights were never recorded (connections from before Myrel kept them) apart from one GitHub
 * last reported with no repositories at all, who must not be trusted with write tokens (see repoWritable).
 */
export const githubUserRepoChecks = sqliteTable("github_user_repo_checks", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
});

/** The GitHub account a Myrel user signed in with when connecting GitHub, so pull requests can credit and assign them. */
export const githubAccounts = sqliteTable("github_accounts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  githubId: integer("github_id").notNull(),
  login: text("login").notNull(),
  updatedAt: timestamps.updatedAt,
});

/**
 * The refresh token of a person's last GitHub sign-in, sealed (bound to the user), so Myrel can read
 * their installations and repositories again without asking them to sign in (see github/grant.ts).
 * Their access tokens are never kept.
 */
export const githubUserTokens = sqliteTable("github_user_tokens", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  /** When GitHub said the refresh token stops working; null when it did not say. */
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  /** Until when one caller holds the renewal: GitHub honours a refresh token once. */
  renewingUntil: integer("renewing_until", { mode: "timestamp_ms" }),
  updatedAt: timestamps.updatedAt,
});

/** A repository connected to a project. `repoId` is GitHub's repository id, stable across renames. */
export const projectRepos = sqliteTable(
  "project_repos",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repoId: integer("repo_id").notNull(),
    installationId: integer("installation_id")
      .notNull()
      .references(() => githubInstallations.id, { onDelete: "cascade" }),
    fullName: text("full_name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    private: integer("private", { mode: "boolean" }).notNull(),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.repoId] }), index("project_repos_installation_id_idx").on(t.installationId)],
);

/**
 * Pull requests a thread's tasks opened, kept current by the GitHub webhook so
 * the thread shows their live state and its agent hears about CI and reviews.
 */
export const pullRequests = sqliteTable(
  "pull_requests",
  {
    repoId: integer("repo_id").notNull(),
    number: integer("number").notNull(),
    fullName: text("full_name").notNull(),
    installationId: integer("installation_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    threadId: text("thread_id").notNull(),
    /**
     * The thread that opened it through Myrel, which may close it. Set only when it was opened
     * (open_pull_request, or credited as just opened), never by following someone else's.
     */
    openedByThread: text("opened_by_thread"),
    url: text("url").notNull(),
    title: text("title").notNull(),
    state: text("state", { enum: ["open", "closed", "merged"] }).notNull(),
    draft: integer("draft", { mode: "boolean" }).notNull().default(false),
    headSha: text("head_sha").notNull(),
    headRef: text("head_ref").notNull(),
    /**
     * Its branch is in another repository (a fork, or one GitHub no longer shows), not the connected
     * one. Null for pull requests followed before Myrel kept this, until GitHub next reports on them.
     */
    headFork: integer("head_fork", { mode: "boolean" }),
    checks: text("checks", { enum: ["pending", "success", "failure"] }),
    review: text("review", { enum: ["approved", "changes_requested"] }),
    /** The branch no longer merges cleanly into its base. */
    conflict: integer("conflict", { mode: "boolean" }).notNull().default(false),
    /** Lines added and removed and files changed, as GitHub last reported them; null until it did. */
    additions: integer("additions"),
    deletions: integer("deletions"),
    changedFiles: integer("changed_files"),
    /** A person's "merge when CI passes" at the commit they saw (apps/api github/auto-merge.ts); null: none waits. */
    autoMerge: text("auto_merge", { mode: "json" }).$type<{
      userId: string;
      name: string;
      method: "merge" | "squash" | "rebase";
      sha: string;
      deleteBranch: boolean;
      at: string;
    }>(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] }), index("pull_requests_project_id_idx").on(t.projectId, t.threadId)],
);

// --- Local runners (myrel-runner on the user's computer) ---

export const runners = sqliteTable(
  "runners",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** SHA-256 of the runner's secret token, hex. The token itself is only on the computer. */
    tokenHash: text("token_hash").notNull().unique(),
    /** JSON RunnerInfo from the runner's last hello (folders, CLIs, version), or null. */
    info: text("info"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [index("runners_user_id_idx").on(t.userId)],
);

/** Short-lived codes shown in the web app and typed into `myrel-runner pair`. */
export const runnerPairings = sqliteTable("runner_pairings", {
  /** SHA-256 of the normalized code, hex. */
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: timestamps.createdAt,
});

/**
 * The local folders a project works in, at most one per computer (runner). The default one takes the
 * project's local work unless a thread was set to another; without a default, the oldest does.
 */
export const projectWorkspaces = sqliteTable(
  "project_workspaces",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runnerId: text("runner_id")
      .notNull()
      .references(() => runners.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    /** JSON array of other folders on the same runner the agent may work in too. */
    folders: text("folders").notNull().default("[]"),
    /** A CLI Myrel dropped since (e.g. "gemini") may still be stored; such a folder must pick a CLI again. */
    cli: text("cli", { enum: ["claude", "codex", "antigravity", "opencode", "hermes", "cursor", "muse", "kimi", "qwen", "minimax", "dsh"] }).notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.runnerId] }), index("project_workspaces_runner_id_idx").on(t.runnerId)],
);

/**
 * A server a project's agents may reach over SSH, through the runner of the computer that holds its key
 * (`runnerId`). No secret is kept here: the private key (and its passphrase) stay on that computer,
 * under ~/.myrel-runner/ssh. `hostKey` is the server's own public key the person confirmed by its
 * fingerprint; until then the server cannot be used. rule ask: every command waits for the owner's
 * OK on a card; off: registered, but agents cannot use it.
 */
export const projectSshHosts = sqliteTable(
  "project_ssh_hosts",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull().default(22),
    user: text("user").notNull(),
    runnerId: text("runner_id")
      .notNull()
      .references(() => runners.id, { onDelete: "cascade" }),
    /** new: a key Myrel made on the computer for this server; existing: one of the computer's own keys. */
    keySource: text("key_source", { enum: ["new", "existing"] }).notNull().default("new"),
    publicKey: text("public_key"),
    keyFingerprint: text("key_fingerprint"),
    hostKey: text("host_key"),
    hostFingerprint: text("host_fingerprint"),
    rule: text("rule", { enum: ["ask", "off"] }).notNull().default("ask"),
    /** When the last connection test passed. */
    testedAt: integer("tested_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("project_ssh_hosts_alias_idx").on(t.projectId, t.alias), index("project_ssh_hosts_runner_id_idx").on(t.runnerId)],
);

/**
 * Every SSH command an agent asked for, run or not: who answered, how it ended, and the start of its
 * output (2 KB). Shown in the project's SSH settings.
 */
export const sshAudit = sqliteTable(
  "ssh_audit",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    hostId: text("host_id").references(() => projectSshHosts.id, { onDelete: "set null" }),
    alias: text("alias").notNull(),
    threadId: text("thread_id"),
    command: text("command").notNull(),
    reason: text("reason"),
    /** once: this command; turn: allowed on this server for the turn; deny / timeout: it did not run. */
    decision: text("decision", { enum: ["once", "turn", "deny", "timeout", "failed"] }).notNull(),
    approvedBy: text("approved_by").references(() => user.id, { onDelete: "set null" }),
    exitCode: integer("exit_code"),
    ms: integer("ms"),
    output: text("output"),
    at: integer("at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (t) => [index("ssh_audit_project_at_idx").on(t.projectId, t.at)],
);

// --- Notifications ---

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    threadId: text("thread_id"),
    kind: text("kind", { enum: ["done", "ready", "decision", "blocked", "failed"] }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url").notNull(),
    readAt: integer("read_at", { mode: "timestamp_ms" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [index("notifications_user_created_idx").on(t.userId, t.createdAt)],
);

/** Devices that receive push: browsers (Web Push) and native apps (Expo push tokens). */
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["webpush", "expo"] }).notNull(),
    /** Web Push endpoint URL, or the Expo push token. */
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh"),
    auth: text("auth"),
    createdAt: timestamps.createdAt,
  },
  (t) => [index("push_subscriptions_user_id_idx").on(t.userId)],
);

/** Per-user delivery channels. No row = defaults (both on). */
export const notificationSettings = sqliteTable("notification_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  email: integer("email", { mode: "boolean" }).notNull().default(true),
  push: integer("push", { mode: "boolean" }).notNull().default(true),
  updatedAt: timestamps.updatedAt,
});

// ---- Hosted billing ---------------------------------------------------------
// Written only by the hosted service's billing extension (ee/billing). They stay empty on a
// self-hosted server, which has no plans or limits.

/** A person's Stripe customer. One per person; a Team plan is bought by its owner. */
export const billingCustomers = sqliteTable("billing_customers", {
  userId: text("user_id").primaryKey(),
  stripeCustomerId: text("stripe_customer_id").notNull().unique(),
  /** Set once the person started a trial, so they get only one. */
  trialUsed: integer("trial_used", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Addresses that had a trial, as a hash of the normalized address, so deleting the account and
 * signing up again with the same address does not bring another one. Outlives the account on purpose.
 */
export const billingTrials = sqliteTable("billing_trials", {
  emailHash: text("email_hash").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * A paid subscription: a Stripe one as its webhooks last described it, or an App Store / Google Play
 * one as RevenueCat last described it.
 */
export const billingSubscriptions = sqliteTable(
  "billing_subscriptions",
  {
    /** Stripe's subscription id, or `rc:<store>:<product>:<user>` for a store subscription. */
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    plan: text("plan", { enum: ["pro", "team"] }).notNull(),
    interval: text("interval", { enum: ["month", "year"] }).notNull(),
    /** Stripe's status: trialing, active, past_due, canceled, unpaid, incomplete, ... */
    status: text("status").notNull(),
    seats: integer("seats").notNull().default(1),
    currentPeriodEnd: integer("current_period_end", { mode: "timestamp_ms" }),
    trialEnd: integer("trial_end", { mode: "timestamp_ms" }),
    cancelAtPeriodEnd: integer("cancel_at_period_end", { mode: "boolean" }).notNull().default(false),
    /** When the subscription last became past_due; the plan holds for a grace period from then. */
    pastDueSince: integer("past_due_since", { mode: "timestamp_ms" }),
    /** Who bills it: Stripe (web), or Apple or Google (bought in the mobile app, through RevenueCat). */
    source: text("source", { enum: ["stripe", "app_store", "play_store"] }).notNull().default("stripe"),
    /** The store's product id, for a store subscription. */
    storeProductId: text("store_product_id"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("billing_subscriptions_user_idx").on(t.userId)],
);

/** The people a Team plan covers besides its owner. */
export const billingTeamMembers = sqliteTable(
  "billing_team_members",
  {
    ownerId: text("owner_id").notNull(),
    userId: text("user_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.userId] }), uniqueIndex("billing_team_members_user_idx").on(t.userId)],
);

/**
 * Gift links an admin made: each gives one person Pro free for `months`, through a Checkout with a
 * 100% coupon and no card. The link's token is shown once; only its SHA-256 is kept, as the id.
 */
export const billingGifts = sqliteTable("billing_gifts", {
  id: text("id").primaryKey(),
  /** Who it is for, as the admin wrote it. */
  note: text("note").notNull().default(""),
  months: integer("months").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  /** Unused after this, the link stops working. */
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  /** The person who opened a Checkout with it; nobody else can use it from then on. */
  claimedBy: text("claimed_by"),
  /** When the subscription it paid for started. */
  redeemedAt: integer("redeemed_at", { mode: "timestamp_ms" }),
  subscriptionId: text("subscription_id"),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
});

/** Stripe webhook events already handled, so a redelivery is ignored. */
export const stripeEvents = sqliteTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
/** Why a connector's tool waits for approval (see connectors.held_tools). */
export type HeldToolRow = {
  name: string;
  /** Its description, cut to 300 characters, for people to read. */
  description?: string;
  fingerprint: string;
  reason: "new" | "changed" | "suspicious";
  /** What looked like prompt injection in it (connectors/tool-scan.ts), by name. */
  signals: string[];
  seenAt: number;
};

/** A tool's picked mode and the fingerprint of the version it was picked for (see connectors.tool_modes). */
export type ToolModeRow = { mode: "auto" | "ask" | "off"; fingerprint: string };

/** An official connector's tool change, approved by itself (see connectors.tool_warnings). */
export type ToolWarningRow = { name: string; reason: "new" | "changed" | "suspicious"; signals: string[]; at: number };

/**
 * Connectors: MCP servers the thread's agent may use (see @myrel/protocol connectors.ts). A row
 * belongs to a person (owner_id) or to a project (project_id), never both. `secret` is AES-GCM
 * ciphertext of a JSON object (headers for http, environment variables for stdio), bound to the
 * row id; `secret_names` lists its keys, the only part ever shown again.
 */
export const connectors = sqliteTable(
  "connectors",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    transport: text("transport", { enum: ["http", "stdio"] }).notNull(),
    url: text("url"),
    /** How a remote server is signed in to; "oauth" keeps the client, tokens and a pending sign-in in `secret`. */
    auth: text("auth", { enum: ["none", "headers", "oauth"] }).notNull().default("headers"),
    command: text("command"),
    args: text("args", { mode: "json" }).$type<string[]>().notNull().default([]),
    runsOn: text("runs_on", { enum: ["cloud", "local", "both"] }).notNull().default("both"),
    secret: text("secret"),
    secretNames: text("secret_names", { mode: "json" }).$type<string[]>().notNull().default([]),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    status: text("status", { enum: ["unknown", "ok", "error", "needs_auth"] }).notNull().default("unknown"),
    lastError: text("last_error"),
    /**
     * The tools its last check listed. readOnly: the fingerprint of the version whose annotations
     * said it changes nothing; the gateway trusts that only while it is the approved one (toolPins).
     * destructive: likewise, of a version annotated as one that may delete or overwrite.
     */
    tools: text("tools", { mode: "json" }).$type<{ name: string; description?: string; readOnly?: string; destructive?: string }[]>().notNull().default([]),
    /**
     * A remote connector's approved tools: name → sha-256 fingerprint of its name, description,
     * input schema and annotations (apps/api/src/connectors/tool-scan.ts). Null until its first
     * complete listing, which approves every tool that does not look like prompt injection.
     */
    toolPins: text("tool_pins", { mode: "json" }).$type<Record<string, string>>(),
    /** Tools new, changed or suspicious since approval: hidden from agents until someone who may edit the connector approves them. */
    heldTools: text("held_tools", { mode: "json" }).$type<HeldToolRow[]>().notNull().default([]),
    /** An official server's tool changes, approved by themselves but shown until dismissed. */
    toolWarnings: text("tool_warnings", { mode: "json" }).$type<ToolWarningRow[]>().notNull().default([]),
    /**
     * Tools whose mode someone picked (auto, ask, off), each bound to the fingerprint it was picked
     * for: once the tool changes, its pick no longer holds and it is back to its kind's default.
     */
    toolModes: text("tool_modes", { mode: "json" }).$type<Record<string, ToolModeRow>>().notNull().default({}),
    /** An OAuth sign-in's access token expiry (copied out of `secret`), so the hourly cron finds the ones to renew. */
    tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
    /** Until when one caller holds the OAuth renewal: refresh tokens are honoured once, so only one may renew at a time. */
    renewingUntil: integer("renewing_until", { mode: "timestamp_ms" }),
    /** A command's own sign-in commands (login, finish, status), run on the computer of whoever set the command. */
    signIn: text("sign_in", { mode: "json" }).$type<{ login: string; finish?: string; status?: string }>(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("connectors_owner_slug_idx").on(t.ownerId, t.slug),
    uniqueIndex("connectors_project_slug_idx").on(t.projectId, t.slug),
  ],
);

/**
 * The connector catalog: remote MCP servers listed in the official MCP Registry
 * (registry.modelcontextprotocol.io), copied here by an hourly cron (see apps/api/src/connectors/catalog.ts)
 * so the settings can search it without calling the registry. One row per server, its latest version;
 * `id` is the registry name (e.g. "com.notion/mcp").
 */
export const connectorCatalog = sqliteTable(
  "connector_catalog",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    websiteUrl: text("website_url"),
    iconUrl: text("icon_url"),
    /** The streamable HTTP address the connector is added with. */
    url: text("url").notNull(),
    /** "headers": the server asks for a secret header (an API key); otherwise it signs in or needs nothing. */
    auth: text("auth", { enum: ["oauth", "headers"] }).notNull(),
    headerName: text("header_name"),
    headerPlaceholder: text("header_placeholder"),
    /** What it is for (CATALOG_CATEGORIES in @myrel/protocol), guessed from its name and description. */
    category: text("category").notNull().default("other"),
    version: text("version").notNull(),
    /** When the registry last changed this entry. */
    registryUpdatedAt: text("registry_updated_at").notNull(),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("connector_catalog_title_idx").on(t.title), index("connector_catalog_category_idx").on(t.category)],
);

/** Where the catalog sync stands: one row ("registry"). */
export const connectorCatalogSync = sqliteTable("connector_catalog_sync", {
  id: text("id").primaryKey(),
  /** Start of the last sync that finished; the next one asks the registry for changes since then. */
  since: text("since"),
  /** A sync that ran out of time continues from this page. */
  cursor: text("cursor"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Skills (Agent Skills: a SKILL.md and its files) the thread's agent may use (see @myrel/protocol
 * skills.ts). A row belongs to a person (owner_id) or to a project (project_id), never both. The
 * files live in R2 (FILES bucket) as one bundle at `skills/<id>.json`; `files` lists them.
 */
export const skills = sqliteTable(
  "skills",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    source: text("source", { mode: "json" })
      .$type<
        { kind: "write" } | { kind: "upload" } | { kind: "github"; repo: string; path: string; ref?: string; commit: string }
      >()
      .notNull(),
    files: text("files", { mode: "json" }).$type<{ path: string; size: number }[]>().notNull().default([]),
    size: integer("size").notNull().default(0),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("skills_owner_name_idx").on(t.ownerId, t.name), uniqueIndex("skills_project_name_idx").on(t.projectId, t.name)],
);

/**
 * A person's own skill or connector turned on in one project. Personal ones work only in the
 * projects listed here (and only in threads that work for that person); new ones start off.
 */
export const projectSkills = sqliteTable(
  "project_skills",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    skillId: text("skill_id")
      .notNull()
      .references(() => skills.id, { onDelete: "cascade" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.skillId] }), index("project_skills_skill_idx").on(t.skillId)],
);

export const projectConnectors = sqliteTable(
  "project_connectors",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    connectorId: text("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.connectorId] }), index("project_connectors_connector_idx").on(t.connectorId)],
);

/**
 * Errors the server ran into, grouped: one row per kind of failure (where it happened, its name and
 * its message with numbers and ids taken out), counted each time it comes back. Admins see the list
 * in Settings › Server. Holds no message, file or token contents; the stack is the server's own code.
 */
export const errorGroups = sqliteTable(
  "error_groups",
  {
    /** SHA-256 of source, where, name and the normalized message, hex. */
    id: text("id").primaryKey(),
    /** What ran into it: "api" (a request), "agent" (a project or thread agent), "cron", or an app ("web", "desktop", "mobile"). */
    source: text("source").notNull(),
    /** Where in it, e.g. "POST /api/projects/:id/threads" or "coordinator turn". */
    where: text("where").notNull(),
    name: text("name").notNull(),
    /** The latest message, cut to 500 characters. */
    message: text("message").notNull(),
    /** The latest stack, cut to 4000 characters. */
    stack: text("stack"),
    count: integer("count").notNull().default(1),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("error_groups_last_seen_idx").on(t.lastSeenAt)],
);

/**
 * Content a person reported from the apps (a message or an artifact), for the server's admins to
 * review; each report is also emailed to them. `excerpt` is a copy of what was reported, taken when
 * it was reported, so a later edit or delete cannot hide it. No foreign keys on the project or the
 * content: a report outlives them. One report per person and target.
 */
export const contentReports = sqliteTable(
  "content_reports",
  {
    /** rep_… */
    id: text("id").primaryKey(),
    /** Who reported it; null once their account is gone. */
    reporterId: text("reporter_id").references(() => user.id, { onDelete: "set null" }),
    projectId: text("project_id").notNull(),
    threadId: text("thread_id"),
    kind: text("kind", { enum: ["message", "artifact"] }).notNull(),
    /** The message or artifact id. */
    targetId: text("target_id").notNull(),
    /** Artifacts: the version reported. */
    version: integer("version"),
    /** Messages: "user" (a person, `authorId` their user id), "agent" or "system". Artifacts: "agent". */
    authorKind: text("author_kind").notNull(),
    authorId: text("author_id").notNull(),
    /** ReportReason in @myrel/protocol. */
    reason: text("reason").notNull(),
    note: text("note"),
    /** The reported text, or the artifact's title, cut to 4000 characters. */
    excerpt: text("excerpt").notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    index("content_reports_created_idx").on(t.createdAt),
    uniqueIndex("content_reports_once_idx").on(t.reporterId, t.kind, t.targetId),
  ],
);

/**
 * People a person blocked. The apps hide a blocked person's messages from the one who blocked them,
 * in every project they share; `projectId` is where it was done, whose owners were told.
 */
export const userBlocks = sqliteTable(
  "user_blocks",
  {
    blockerId: text("blocker_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id"),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] })],
);

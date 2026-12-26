import { z } from "zod";
import { UsageBudget } from "./budget";
import { DecisionPick } from "./decision";
import { idPattern } from "./ids";
import { FilePath } from "./paths";

export const MessageId = z.string().regex(idPattern("message"));
export const ThreadId = z.string().regex(idPattern("thread"));
export const ProjectId = z.string().regex(idPattern("project"));
export const TaskId = z.string().regex(idPattern("task"));
export const ArtifactId = z.string().regex(idPattern("artifact"));

/** ISO-8601 timestamp string. */
export const Timestamp = z.iso.datetime();

export const AuthorKind = z.enum(["user", "agent", "system"]);
export type AuthorKind = z.infer<typeof AuthorKind>;

/** A file attached to a message. It lives in the project files, so agents read it like any other. */
export const Attachment = z.object({
  path: FilePath,
  name: z.string(),
  size: z.number().int().nonnegative(),
  contentType: z.string(),
});
export type Attachment = z.infer<typeof Attachment>;

/** An artifact an agent delivered with a message, shown as a card under it. */
export const ArtifactRef = z.object({
  artifactId: ArtifactId,
  /** The version this message delivered; the card can still open the latest. */
  version: z.number().int().positive(),
  title: z.string(),
});
export type ArtifactRef = z.infer<typeof ArtifactRef>;

/** Where a reply's work ran: Myrel's cloud (the Worker or a sandbox) or the person's computer (myrel-runner). */
export const Runtime = z.enum(["cloud", "local"]);
export type Runtime = z.infer<typeof Runtime>;

const Count = z.number().int().nonnegative();

/** The coding task a reply reports on (`run_task`), summed. */
export const TaskStats = z.object({
  title: z.string(),
  /** The harness or the person's CLI, e.g. "opencode", "claude". */
  harness: z.string(),
  runtime: Runtime,
  /** The task's model, when Myrel chose it; a person's own CLI picks its own. */
  model: z.string().nullable(),
  durationMs: Count,
  inputTokens: Count,
  outputTokens: Count,
  /** Millionths of a US dollar; null when unknown. */
  costMicros: Count.nullable(),
});
export type TaskStats = z.infer<typeof TaskStats>;

/**
 * What Myrel put in a thread agent's prompt for the turn, in characters: the part each kind of
 * context took, and what a long thread left out to stay within `limit` (see fitPrompt).
 */
export const PromptSize = z.object({
  chars: Count,
  /** The most the prompt may take. */
  limit: Count,
  parts: z.object({
    /** Myrel's own instructions and the connectors guide. */
    instructions: Count,
    /** The list of skills people added. */
    skills: Count,
    /** Project instructions, memory and the files list. */
    knowledge: Count,
    brief: Count,
    /** The thread's messages. */
    conversation: Count,
    /** Coordinator notes, GitHub events and routine runs. */
    notes: Count,
    /** Everything else: repositories, pull requests, artifacts, the plan. */
    other: Count,
  }),
  /** The oldest messages and coordinator notes left out to fit. */
  droppedMessages: Count,
  droppedNotes: Count,
  /** One message was too long even alone, so its middle was cut. */
  cut: z.boolean(),
});
export type PromptSize = z.infer<typeof PromptSize>;

/** What it took to write an agent's message: the model calls since its previous message, and any task it reports. */
/**
 * Why a coordinator turn the project set to run on a computer's CLI ran with the server's model:
 * offline, outdated (myrel-runner too old), cli_missing (the CLI is gone from the computer), setting
 * (the computer is no longer the project's or its owner's), not_started (the computer refused the
 * task), timeout (the CLI did not finish in time), no_answer (it ended without answering), failed
 * (it stopped with an error). A plain string, so apps that predate a new reason still read the message.
 */
export const COORDINATOR_FALLBACK_REASONS = ["offline", "outdated", "cli_missing", "setting", "not_started", "timeout", "no_answer", "failed"] as const;
export type CoordinatorFallbackReason = (typeof COORDINATOR_FALLBACK_REASONS)[number];
export const CoordinatorFallback = z.object({
  /** The CLI the coordinator was set to run with. */
  cli: z.string().max(40),
  /** The computer it was set to run on, when known. */
  computer: z.string().max(200).optional(),
  reason: z.string().max(40),
  /** What the computer or the CLI itself said (its error, or its last words), first line only, when it said anything. */
  detail: z.string().max(300).optional(),
});
export type CoordinatorFallback = z.infer<typeof CoordinatorFallback>;

export const MessageStats = z.object({
  /** The model that answered (the one a router picked, when it says). */
  model: z.string(),
  durationMs: Count,
  calls: Count,
  inputTokens: Count,
  cachedInputTokens: Count,
  outputTokens: Count,
  /** Millionths of a US dollar; null when the model has no known price. */
  costMicros: Count.nullable(),
  /** Where the work behind the message ran. */
  runtime: Runtime,
  /** The name of the person's computer it ran on, for local work. */
  computer: z.string().optional(),
  /**
   * The harness that wrote the message, for a thread's agent ("opencode", or the person's CLI such as
   * "claude"). Its model is empty when the CLI did not say which one it used.
   */
  harness: z.string().optional(),
  task: TaskStats.optional(),
  /** A thread agent's turn: what its prompt held. */
  prompt: PromptSize.optional(),
  /** The agent turn (its run's id) the message was written in: model time is known per turn, not per message. */
  turn: z.string().max(60).optional(),
  /** Time spent in model calls, where it was measured; absent when the CLI does not report it. */
  modelMs: Count.optional(),
  /** Time the run waited for a person to allow a step. */
  waitMs: Count.optional(),
  /** Coordinator messages only: the server's model answered instead of the CLI the project set, and why. */
  fallback: CoordinatorFallback.optional(),
});
export type MessageStats = z.infer<typeof MessageStats>;

/**
 * brief: the coordinator opened a thread with this brief. follow_up: it forwarded a person's
 * follow-up. reply: it answered a thread's request. relay: it passed news from another thread.
 */
export const RelayKind = z.enum(["brief", "follow_up", "reply", "relay", "answer"]);
export type RelayKind = z.infer<typeof RelayKind>;

/** What the coordinator sent a thread's agent, carried by the one-line message that says so. */
export const MessageRelay = z.object({
  kind: RelayKind,
  /** The thread the note went to. */
  threadId: ThreadId,
  /** relay only: the thread the news came from. */
  fromThreadId: ThreadId.optional(),
  note: z.string(),
});
export type MessageRelay = z.infer<typeof MessageRelay>;

/** How many CLIs a person can offer for one ask. */
export const MAX_THREAD_CLIS = 8;

/**
 * A tap on a CLI in the ask's CLI picker: off when it was on, else on, unless MAX_THREAD_CLIS are on
 * already (the server would refuse the whole message or goal for one more).
 */
export function toggleCli<T extends string>(value: readonly T[], id: T): T[] {
  if (value.includes(id)) return value.filter((c) => c !== id);
  return value.length >= MAX_THREAD_CLIS ? [...value] : [...value, id];
}

export const Message = z.object({
  id: MessageId,
  projectId: ProjectId,
  /** null = project chat; otherwise the thread the message belongs to. */
  threadId: ThreadId.nullable(),
  authorKind: AuthorKind,
  authorId: z.string().min(1),
  body: z.string(),
  /** Files attached to the message, stored in the project files. Absent = none. */
  attachments: z.array(Attachment).optional(),
  /** Artifacts delivered with the message. Absent = none (and from servers older than artifacts). */
  artifacts: z.array(ArtifactRef).optional(),
  /** Agent messages only: model, time, tokens and where it ran. Absent on older messages. */
  stats: MessageStats.optional(),
  /** Coordinator messages only: the note it sent a thread, which people can open under the line. */
  relay: MessageRelay.optional(),
  /**
   * A person's project-chat ask only: the CLIs on their computer the thread for it may run with
   * (CliId values). One: the thread runs with it. Several: the coordinator picks one. Absent: the
   * project folder's CLI.
   */
  clis: z.array(z.string().max(40)).max(MAX_THREAD_CLIS).optional(),
  /**
   * A person's message that picks an option on a decision card: which card it answers. Absent on
   * typed replies and on picks from clients older than this (decisionState matches those by text).
   */
  pick: DecisionPick.optional(),
  /**
   * home: a person's project-chat message they sent from the home page, from a forward card of their
   * home coordinator (HomeForward). Absent: written in the project itself.
   */
  via: z.enum(["home"]).optional(),
  /** Per-project monotonically increasing sequence number, used for sync. */
  seq: z.number().int().positive(),
  createdAt: Timestamp,
  /** When its author last changed the text (`message.edit`). Absent: never edited. */
  editedAt: Timestamp.optional(),
});
export type Message = z.infer<typeof Message>;

/**
 * working: the thread agent is running a turn. blocked: it waits on the coordinator.
 * review_ready: its turn ended and it waits on a person. done: resolved. failed: the turn errored.
 */
export const ThreadStatus = z.enum(["working", "blocked", "review_ready", "done", "failed"]);
export type ThreadStatus = z.infer<typeof ThreadStatus>;

/** What a thread that finished its turn asks of a person: a decision, unblocking it, or a look at what it showed. */
export const ThreadNeeds = z.enum(["decision", "blocked", "review"]);
export type ThreadNeeds = z.infer<typeof ThreadNeeds>;

/**
 * Why a resolved thread was closed without its work being done: it repeated another thread's ask,
 * it was opened for something another thread covers, or the ask was dropped. Null when it was
 * resolved the usual way, and again once it is reopened.
 */
/**
 * The CLI a thread runs with on the person's computer, instead of the project folder's. `id` is a
 * CliId, kept a plain string here so a CLI Myrel drops later does not break the thread (the server
 * then asks for another one). by: "person" (they picked it, from the composer or the thread) or
 * "coordinator" (it picked among `options`, the CLIs the person offered, for `reason`).
 */
export const ThreadCli = z.object({
  id: z.string().max(40),
  options: z.array(z.string().max(40)).max(MAX_THREAD_CLIS),
  by: z.enum(["person", "coordinator"]),
  reason: z.string().max(300).nullable(),
  /**
   * Which of the CLI's logins on the computer runs it (RunnerCli.accounts' id, or OWN_ACCOUNT for the
   * CLI's own); null: the project's default for the CLI, else the CLI's own login (and from older
   * servers, which leave it out). One the computer no longer has falls back to the CLI's own.
   */
  account: z.string().max(40).nullable().optional(),
});
export type ThreadCli = z.infer<typeof ThreadCli>;

/**
 * The model and effort a person picked for a thread, for the CLI `cli`. When the thread runs with
 * another CLI, it does not apply (models belong to one CLI) and the project's default for that CLI does.
 * null model or effort: the project's default for that part.
 */
export const ThreadModel = z.object({
  cli: z.string().max(40),
  model: z.string().max(200).nullable(),
  effort: z.string().max(20).nullable(),
});
export type ThreadModel = z.infer<typeof ThreadModel>;

/** ThreadRunner's id for a thread set to work in the cloud, whoever asks in it. */
export const CLOUD_RUNNER = "cloud";

/**
 * Where a thread works: one of the project's computers, or the cloud (id CLOUD_RUNNER). by: "person"
 * (picked in the thread: a computer by its owner, the thread waiting for it; the cloud by any member),
 * "auto" (the thread's first local turn ran on that computer, so its CLI session and uncommitted work
 * are there: it stays unless the computer leaves the project) or "coordinator" (it opened the thread
 * in the cloud, for `reason`).
 */
export const ThreadRunner = z.object({
  id: z.string().max(60),
  by: z.enum(["person", "auto", "coordinator"]),
  reason: z.string().max(300).nullable().default(null),
});
export type ThreadRunner = z.infer<typeof ThreadRunner>;

export const ThreadCloseReason = z.enum(["duplicate", "misrouted", "cancelled"]);
export type ThreadCloseReason = z.infer<typeof ThreadCloseReason>;

/** What a thread's messages add up to, kept by the server so clients need not hold every message. */
export const ThreadSummary = z.object({
  /** Messages in the thread, not counting the agent's plan cards and plan update notes. */
  replies: Count,
  /** The stats lines of its messages, summed: null when none carries stats. Cost is null when any part has no price. */
  usage: z.object({ tokens: Count, durationMs: Count, costMicros: Count.nullable() }).nullable(),
  /** The newest plan card, the one the agent is moving along. */
  planMessageId: MessageId.nullable(),
  /** Messages whose card still waits for people (waitingMessages): an agent's question, a permission, a sign-in… 0 from older servers. */
  waiting: Count.default(0),
});
export type ThreadSummary = z.infer<typeof ThreadSummary>;

/** A thread open to read by link: who shared it, when, and the moment the link shows it as of. */
export const ThreadShare = z.object({
  by: z.string(),
  byName: z.string(),
  at: Timestamp,
  updatedAt: Timestamp,
});
export type ThreadShare = z.infer<typeof ThreadShare>;

export const Thread = z.object({
  id: ThreadId,
  projectId: ProjectId,
  /** The project-chat message the thread hangs under. */
  rootMessageId: MessageId,
  /**
   * The coordinator's one-line acknowledgement in the project chat ("On it"), posted right under the
   * person's message. Clients show the thread card under this line when it is set.
   */
  ackMessageId: MessageId.nullable().default(null),
  title: z.string(),
  status: ThreadStatus,
  /** The thread agent's progress checklist (`update_status`), shown while it works. */
  statusText: z.string().nullable(),
  /** What it waits on a person for; null while it works, and when its turn only delivered something. */
  needs: ThreadNeeds.nullable().default(null),
  resolved: z.boolean(),
  closeReason: ThreadCloseReason.nullable().default(null),
  /** For a duplicate: the thread that carries the work. */
  duplicateOf: ThreadId.nullable().default(null),
  label: z.string().nullable(),
  /** The CLI it runs with on the person's computer; null: the project folder's (and from older servers). */
  cli: ThreadCli.nullable().default(null),
  /** The computer it works on; null: the project's default one (and from older servers). */
  runner: ThreadRunner.nullable().default(null),
  /** The model and effort picked for this thread; null: the project's defaults (and from older servers). */
  model: ThreadModel.nullable().default(null),
  /**
   * The thread this one works for, when Myrel opened it to check another thread's work (a visual
   * check's evaluator): clients show it under that thread instead of as a thread of its own in the
   * project chat. Null for every other thread (and from older servers).
   */
  parentId: ThreadId.nullable().default(null),
  /**
   * The last message the thread's agent has taken in. A person's message after it, while the thread
   * is working, waits for the agent: clients show it as queued. Null: not known (older servers).
   */
  seenSeq: z.number().int().nonnegative().nullable().default(null),
  /**
   * Its own budget, set from its statistics or raised from the card at a full budget; null: the project's
   * (ProjectSettings.threadBudget, see threadBudget). Older servers never send it.
   */
  budget: UsageBudget.nullable().default(null),
  /**
   * Its turn stopped at the CLI's usage limit, and Myrel continues it at this time, once the limit has
   * reset (ProjectSettings.resumeAfterLimit); its status stays "working" meanwhile. Null: it waits for no
   * limit (and from older servers).
   */
  resumesAt: Timestamp.nullable().default(null),
  /**
   * The person it works for: who asked for it, else the first person a turn of it worked for. Null:
   * nobody yet (and from older servers).
   */
  ownerId: z.string().nullable().default(null),
  /** Its read-only link, seen by every member; null: not shared. Older servers have no links and leave it out. */
  share: ThreadShare.nullable().optional(),
  /** Null from older servers: clients add it up from the messages they have. */
  summary: ThreadSummary.nullable().default(null),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Thread = z.infer<typeof Thread>;

/** Whether a person has to act for an open thread to go on. The project list counts the same threads. */
export function threadWaitsOnPerson(thread: Pick<Thread, "status" | "needs" | "resolved"> & { waiting?: number }): boolean {
  if (thread.resolved) return false;
  // A card left open waits for them even while the agent carries on with other work.
  if (thread.waiting) return true;
  return thread.status === "blocked" || thread.status === "failed" || (thread.status === "review_ready" && thread.needs !== null);
}

/** running: the runner is working. The other states are final. */
export const TaskStatus = z.enum(["running", "done", "failed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** A piece of work a thread agent handed to a runner (`run_task`): code edits, commands, a pull request. */
export const Task = z.object({
  id: TaskId,
  threadId: ThreadId,
  title: z.string(),
  /** The coding harness, e.g. "opencode". */
  harness: z.string(),
  /** Where it runs: "sandbox" (cloud) or "local" (the person's machine). */
  backend: z.string(),
  status: TaskStatus,
  prUrl: z.string().nullable(),
  /** The harness's closing words, or why the task failed. */
  summary: z.string().nullable(),
  createdAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  /**
   * A turn on a person's computer whose thread worktree was saved before it started (runner feature
   * "checkpoints"): its owner (`ownerId`, the computer's) can put the files back to how they were.
   * restoredAt: when they last did, from this turn; undo: that restore can still be undone (no turn
   * started since, which clients also check against the other tasks). Absent on other tasks.
   */
  checkpoint: z.object({ ownerId: z.string(), restoredAt: Timestamp.nullable(), undo: z.boolean() }).optional(),
});
export type Task = z.infer<typeof Task>;

/** What a thread's cloud tasks saved (its workspace): recent history and one folder or file. */
export const ThreadFiles = z.object({
  ref: z.string(),
  commits: z.array(z.object({ hash: z.string(), message: z.string(), at: z.string() })),
  entries: z.array(z.object({ name: z.string(), path: z.string(), type: z.enum(["file", "folder"]) })).nullable(),
  file: z.object({ path: z.string(), text: z.string().nullable(), size: z.number(), truncated: z.boolean() }).nullable(),
});
export type ThreadFiles = z.infer<typeof ThreadFiles>;

/**
 * The subagent a terminal line comes from, when the thread's agent started one (Claude Code's Agent
 * tool, Codex's spawned agents). Lines without it are the agent's own. `state` marks the line that
 * reports the subagent starting (its text is its purpose) or ending (its text is its answer).
 */
export const LineAgent = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(100),
  state: z.enum(["started", "done", "failed"]).optional(),
  /** On the ending line: the model the subagent ran on and the tokens it used, when the CLI says. */
  model: z.string().max(200).optional(),
  tokens: z.number().int().nonnegative().optional(),
});
export type LineAgent = z.infer<typeof LineAgent>;

/**
 * The CLI compacted its context: it summarized the conversation so far to make room, which may
 * leave out what only the session's first prompt held (Myrel's instructions, memory, the brief).
 * `trigger`: whether the CLI did it by itself (auto) or was asked to (manual); `tokens`: the
 * context's size before, both when the CLI says.
 */
export const LineCompaction = z.object({
  trigger: z.enum(["auto", "manual"]).optional(),
  tokens: z.number().int().nonnegative().optional(),
});
export type LineCompaction = z.infer<typeof LineCompaction>;

export const TerminalLine = z.object({
  stream: z.enum(["stdout", "stderr", "system"]),
  text: z.string(),
  /** When the line arrived (epoch ms). Absent on lines from before it was recorded. */
  at: z.number().optional(),
  /** How long the step on this line took (a tool call, opening the sandbox), when known. */
  ms: z.number().nonnegative().optional(),
  /** The line is a tool call (a command, a file edit). */
  tool: z.boolean().optional(),
  agent: LineAgent.optional(),
  /**
   * The line reports the CLI compacting its context: clients show it in their own words, and older
   * ones `text`, which says the same in English.
   */
  compacted: LineCompaction.optional(),
});
export type TerminalLine = z.infer<typeof TerminalLine>;

export const Reaction = z.object({
  messageId: MessageId,
  emoji: z.string().min(1).max(32),
  authorKind: AuthorKind,
  authorId: z.string().min(1),
});
export type Reaction = z.infer<typeof Reaction>;

/** owner: everything, incl. ownership. admin: manages members, invites and settings. member: works in the project. */
export const ProjectRole = z.enum(["owner", "admin", "member"]);
export type ProjectRole = z.infer<typeof ProjectRole>;

/** A question on a card still waiting for a person's answer: where it is asked, and which card of the message it is. */
export const OpenCardRef = z.object({
  /** null: in the project chat. */
  threadId: ThreadId.nullable(),
  messageId: MessageId,
  card: z.number().int().nonnegative(),
});
export type OpenCardRef = z.infer<typeof OpenCardRef>;

/** What is going on in a project right now, for the project list. */
export const ProjectActivity = z.object({
  /** Agents working now: the coordinator and threads mid-turn. */
  working: z.number().int().nonnegative(),
  /** Open threads waiting on a person: a decision, an approval or a blocker. */
  waiting: z.number().int().nonnegative(),
  /**
   * The questions waiting on cards in its open threads and its chat. The home page counts and
   * lists cards by these, so an answered one leaves both at once. Missing from older servers and until the
   * project next syncs.
   */
  cards: z.array(OpenCardRef).optional(),
});
export type ProjectActivity = z.infer<typeof ProjectActivity>;

/**
 * How long a thread that answered and was not closed stays in the home page's ongoing list after its
 * last change. Older ones are taken as set aside; they are still open in their project.
 */
export const REPLIED_LIVE_DAYS = 7;

/** An open thread that answered, asks nothing and has nothing open is resolved after this many quiet days. */
export const IDLE_RESOLVE_DAYS = 7;

/** An open thread as the project list shows it. */
export const LiveThread = z.object({
  id: ThreadId,
  title: z.string(),
  /**
   * working: mid-turn. queued: marked working with no turn running yet. waiting, failed: a person has to act.
   * replied: it answered, asks nothing and is not closed yet (only in Project.replied).
   */
  state: z.enum(["working", "queued", "waiting", "failed", "replied"]),
  needs: ThreadNeeds.nullable(),
  /** Messages whose card still waits for people (ThreadSummary.waiting); 0 from older servers. */
  cards: Count.default(0),
  /** The step its plan is on, and how far the plan is ("2/5"). */
  step: z.string().nullable(),
  progress: z.string().nullable(),
  updatedAt: Timestamp,
});
export type LiveThread = z.infer<typeof LiveThread>;

/** What a project's model calls have cost, for the project list. Priced calls only. */
export const ProjectCost = z.object({
  /** Since the start of this calendar month (UTC), the period plan limits count. */
  monthMicros: z.number().int().nonnegative(),
  totalMicros: z.number().int().nonnegative(),
});
export type ProjectCost = z.infer<typeof ProjectCost>;

/** Colors a project can be marked with. Each app draws them from its theme's own tokens (light and dark), never from a hex here. */
export const ProjectColor = z.enum(["indigo", "blue", "teal", "green", "amber", "orange", "red", "pink", "purple", "gray"]);
export type ProjectColor = z.infer<typeof ProjectColor>;

/** Icons a project can show instead of its first letter; each app maps them to its own icon set. */
export const ProjectIcon = z.enum([
  "folder",
  "rocket",
  "code",
  "terminal",
  "globe",
  "smartphone",
  "server",
  "database",
  "cpu",
  "bot",
  "book",
  "pen",
  "palette",
  "camera",
  "music",
  "gamepad",
  "briefcase",
  "cart",
  "chart",
  "shield",
  "flask",
  "leaf",
  "heart",
  "star",
  "zap",
  "home",
]);
export type ProjectIcon = z.infer<typeof ProjectIcon>;

/**
 * What a member hears about in one project. all: every thread. mine: the threads they started, wrote in
 * or that work for them. off: nothing. What is left out still lands in their list, already read.
 */
export const ProjectNotify = z.enum(["all", "mine", "off"]);
export type ProjectNotify = z.infer<typeof ProjectNotify>;

export const Project = z.object({
  id: ProjectId,
  name: z.string().min(1).max(120),
  role: ProjectRole,
  /** Shared by every member; null = the first letter of the name. Missing from older servers. */
  icon: ProjectIcon.nullable().optional(),
  /** Shared by every member; null = the accent color. Missing from older servers. */
  color: ProjectColor.nullable().optional(),
  createdAt: Timestamp,
  /** Missing from servers older than this field. */
  activity: ProjectActivity.optional(),
  /**
   * Its threads waiting on a person, then those at work, each oldest first, without the coordinator. A project
   * with a great many lists only the first of each. Missing from older servers and until the project next syncs.
   */
  live: z.array(LiveThread).optional(),
  /**
   * Its open threads that answered and ask nothing, changed in the last REPLIED_LIVE_DAYS, newest first. Kept
   * apart from `live` so apps older than this field, which do not know the state, list them nowhere rather
   * than as at work. Missing from older servers and until the project next syncs.
   */
  replied: z.array(LiveThread).optional(),
  /** When an agent last started or stopped working in the project, else when it was made. Missing from older servers. */
  lastActivityAt: Timestamp.optional(),
  /** Missing from servers older than this field. */
  cost: ProjectCost.optional(),
  /** Pinned to the top of this user's own project lists; every member pins for themselves. Missing from older servers. */
  pinned: z.boolean().optional(),
  /**
   * The category (ProjectCategory) this user keeps the project in; null = none. Every member has their own.
   * Missing from older servers.
   */
  categoryId: z.string().nullable().optional(),
  /** What this user is notified about in the project (ProjectNotify); every member picks for themselves. Missing from older servers. */
  notify: ProjectNotify.optional(),
  /**
   * The organization the project belongs to; null = a person's own. Its members are the organization's
   * members and are managed there. Missing from older servers.
   */
  organizationId: z.string().nullable().optional(),
  /** When it was archived: out of the lists, read-only, nothing runs in it. Null = in use. Missing from older servers. */
  archivedAt: Timestamp.nullable().optional(),
});
export type Project = z.infer<typeof Project>;

export const ArchiveProjectInput = z.object({ archived: z.boolean() });
export type ArchiveProjectInput = z.infer<typeof ArchiveProjectInput>;

export const PinProjectInput = z.object({ pinned: z.boolean() });
export type PinProjectInput = z.infer<typeof PinProjectInput>;

export const SetProjectNotifyInput = z.object({ notify: ProjectNotify });
export type SetProjectNotifyInput = z.infer<typeof SetProjectNotifyInput>;

/**
 * A heading one person groups their project list under. Personal, like pins: nobody else sees it. It belongs
 * to one scope, the person's own projects or one organization's, and holds only projects of that scope.
 */
export const ProjectCategory = z.object({
  id: z.string(),
  name: z.string(),
  /** The organization whose projects it groups; null = the person's own projects. */
  organizationId: z.string().nullable(),
});
export type ProjectCategory = z.infer<typeof ProjectCategory>;

/** The most categories a person can have in one scope. */
export const MAX_PROJECT_CATEGORIES = 50;

const CategoryName = z.string().trim().min(1).max(60);

export const CreateProjectCategoryInput = z.object({
  name: CategoryName,
  /** Missing = a category for the person's own projects. */
  organizationId: z.string().min(1).max(100).nullable().optional(),
});
export type CreateProjectCategoryInput = z.infer<typeof CreateProjectCategoryInput>;

export const RenameProjectCategoryInput = z.object({ name: CategoryName });
export type RenameProjectCategoryInput = z.infer<typeof RenameProjectCategoryInput>;

/** One scope's categories in their new order. Any left out keep their order after the ones named. */
export const OrderProjectCategoriesInput = z.object({
  organizationId: z.string().min(1).max(100).nullable().optional(),
  ids: z.array(z.string().min(1).max(100)).max(MAX_PROJECT_CATEGORIES),
});
export type OrderProjectCategoriesInput = z.infer<typeof OrderProjectCategoriesInput>;

export const SetProjectCategoryInput = z.object({ categoryId: z.string().min(1).max(100).nullable() });
export type SetProjectCategoryInput = z.infer<typeof SetProjectCategoryInput>;

export const CreateProjectInput = z.object({
  name: z.string().trim().min(1).max(120),
  /** Make it in this organization (the person must be in it); missing = the person's own project. */
  organizationId: z.string().min(1).max(100).optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const Member = z.object({
  id: z.string(),
  name: z.string(),
  role: ProjectRole,
  /** Shown to project owners and admins only. */
  email: z.string().optional(),
  /** The person asking blocked this member: the apps hide their messages. Missing from older servers. */
  blocked: z.boolean().optional(),
});
export type Member = z.infer<typeof Member>;

export const MAX_MESSAGE_LENGTH = 32_000;

// --- GitHub ---

/** A GitHub App installation (a user or organization account) the current user can use. */
export const GithubInstallation = z.object({
  id: z.number().int(),
  accountLogin: z.string(),
  accountType: z.enum(["User", "Organization"]),
  accountAvatarUrl: z.string().nullable(),
});
export type GithubInstallation = z.infer<typeof GithubInstallation>;

/** `GET /api/github`: whether this server has a GitHub App, and the user's installations. */
export const GithubStatus = z.object({
  configured: z.boolean(),
  /** Page on GitHub where the app is installed on more accounts or given more repositories. */
  installUrl: z.string().nullable(),
  installations: z.array(GithubInstallation),
});
export type GithubStatus = z.infer<typeof GithubStatus>;

/** A repository the GitHub App can reach. */
export const GithubRepo = z.object({
  id: z.number().int(),
  installationId: z.number().int(),
  fullName: z.string(),
  defaultBranch: z.string(),
  private: z.boolean(),
  description: z.string().nullable(),
});
export type GithubRepo = z.infer<typeof GithubRepo>;

/** A repository connected to a project. Thread agents work in these. */
export const ProjectRepo = z.object({
  repoId: z.number().int(),
  installationId: z.number().int(),
  fullName: z.string(),
  defaultBranch: z.string(),
  private: z.boolean(),
  createdAt: Timestamp,
});
export type ProjectRepo = z.infer<typeof ProjectRepo>;

/**
 * A connected repository's own instructions for coding agents (AGENTS.md, CLAUDE.md at its root, on
 * its default branch), shown read-only next to the project's instructions. CLIs read them from the
 * checkout themselves; Myrel only shows them.
 */
export const RepoInstructionFile = z.object({
  repo: z.string(),
  path: z.string(),
  text: z.string(),
  /** The text was cut at MAX_REPO_INSTRUCTION_CHARS. */
  truncated: z.boolean(),
  /** The file on github.com. */
  url: z.string(),
});
export type RepoInstructionFile = z.infer<typeof RepoInstructionFile>;

/** Longest repository instruction file shown in full. */
export const MAX_REPO_INSTRUCTION_CHARS = 60_000;

/** An issue of a connected repository, as the project's Issues tab lists it. The list carries no text (ProjectIssueDetail does). */
export const ProjectIssue = z.object({
  /** owner/name. */
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  url: z.string(),
  author: z.string(),
  /** Whether its author has a hand in the repository (owner, member or collaborator). */
  member: z.boolean(),
  labels: z.array(z.string()),
  comments: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectIssue = z.infer<typeof ProjectIssue>;

/** One connected repository's issues; `error` when GitHub would not list them. */
export const ProjectRepoIssues = z.object({
  repo: z.string(),
  issues: z.array(ProjectIssue),
  error: z.enum(["no_access", "failed"]).optional(),
});
export type ProjectRepoIssues = z.infer<typeof ProjectRepoIssues>;

/** One comment on an issue, for people to read. */
export const ProjectIssueComment = z.object({
  author: z.string(),
  member: z.boolean(),
  body: z.string(),
  createdAt: z.string(),
});
export type ProjectIssueComment = z.infer<typeof ProjectIssueComment>;

/**
 * One issue for people to read in the Issues tab, with a page of its comments. It never reaches an
 * agent's prompt this way: agents read issues with repo_read_issue, as data.
 */
export const ProjectIssueDetail = ProjectIssue.extend({
  body: z.string(),
  commentList: z.array(ProjectIssueComment),
  /** Whether a later page of comments exists. */
  moreComments: z.boolean(),
});
export type ProjectIssueDetail = z.infer<typeof ProjectIssueDetail>;

/** A pull request a thread's task opened, with its live state from GitHub. */
export const PullRequest = z.object({
  /** owner/name. */
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  threadId: ThreadId,
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  /** Combined CI result on the head commit; null when the repository runs no checks. */
  checks: z.enum(["pending", "success", "failure"]).nullable(),
  /** The latest decisive review; null when nobody approved or asked for changes. */
  review: z.enum(["approved", "changes_requested"]).nullable(),
  /** The branch conflicts with its base and cannot be merged until that is resolved. */
  conflict: z.boolean().default(false),
  /** The pull request's branch. */
  branch: z.string().default(""),
  /** Lines added and removed and files changed; null until GitHub reported them. */
  additions: z.number().int().nullable().default(null),
  deletions: z.number().int().nullable().default(null),
  changedFiles: z.number().int().nullable().default(null),
  /** Someone chose "merge when CI passes" for the commit `sha`; null when nothing waits. */
  autoMerge: z.object({ by: z.string(), method: z.enum(["merge", "squash", "rebase"]), sha: z.string() }).nullable().default(null),
  /** When Myrel started following it; null from servers that did not send it yet. Lists show the newest first. */
  createdAt: Timestamp.nullable().default(null),
  updatedAt: Timestamp,
});
export type PullRequest = z.infer<typeof PullRequest>;

/** One file a pull request changes, with its diff hunk as GitHub gives it. */
export const PullFile = z.object({
  path: z.string(),
  /** The old path of a renamed file. */
  previousPath: z.string().nullable(),
  status: z.enum(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** The unified diff; null for binary files and ones too large to show (GitHub's link has them). */
  patch: z.string().nullable(),
});
export type PullFile = z.infer<typeof PullFile>;

/** The files of a pull request at its latest commit; `truncated` when there were more than are listed. */
export const PullFiles = z.object({
  files: z.array(PullFile),
  /** More files exist than GitHub lets Myrel list; the rest are only on GitHub. */
  truncated: z.boolean(),
  /** The page to ask for next when the files were asked for in pages (?page=); null on the last one. */
  nextPage: z.number().int().nullable().default(null),
});
export type PullFiles = z.infer<typeof PullFiles>;

export const MergeMethod = z.enum(["merge", "squash", "rebase"]);
export type MergeMethod = z.infer<typeof MergeMethod>;

/**
 * Whether the signed-in person may merge a thread's pull request from Myrel. `permitted`: their
 * own GitHub account can write to the repository (the button shows only then). `blocked`: why it
 * cannot be merged right now, or null when it can. `sha`: the head commit the dialog shows; the
 * merge is refused if the branch moved past it.
 */
export const PullMergeState = z.object({
  permitted: z.boolean(),
  blocked: z
    .enum(["closed", "draft", "conflict", "checks_failed", "checks_pending", "changes_requested", "protected", "checking"])
    .nullable(),
  methods: z.array(MergeMethod),
  sha: z.string(),
  /** Only CI is in the way, so the person may choose "merge when CI passes"; false from servers without it. */
  whenGreen: z.boolean().default(false),
});
export type PullMergeState = z.infer<typeof PullMergeState>;

export const MergePullInput = z.object({
  method: MergeMethod,
  /** The head commit the person saw. */
  sha: z.string().min(1),
  deleteBranch: z.boolean().default(false),
});
export type MergePullInput = z.infer<typeof MergePullInput>;

/** What merging did: the branch is deleted only when asked and allowed (see BranchBlock kinds). */
export const MergePullResult = z.object({
  merged: z.literal(true),
  branchDeleted: z.boolean(),
  branchKept: z.enum(["fork", "default", "protected", "gone", "in_use", "reopened", "failed"]).nullable(),
});
export type MergePullResult = z.infer<typeof MergePullResult>;

export const AddProjectRepoInput = z.object({
  installationId: z.number().int().positive(),
  repoId: z.number().int().positive(),
});
export type AddProjectRepoInput = z.infer<typeof AddProjectRepoInput>;

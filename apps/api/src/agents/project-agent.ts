import { reportError } from "../errors";
import { createDb, schema } from "@myrel/db";
import {
  CLI_NAMES,
  budgetOrNull,
  messageUsage,
  type UsageBudget,
  type CliUsage,
  MAX_TASK_TEXT,
  type Attachment,
  type Artifact,
  type ArtifactVersion,
  type AuthorKind,
  type CliId,
  CloudCli,
  ResearchSummary,
  TaskTarget,
  ClientEvent,
  type CoordinatorFallback,
  type CoordinatorFallbackReason,
  type CreateRoutineInput,
  type GoalCheck,
  type GoalCheckReason,
  type GoalCriterion,
  goalMaxWakes,
  createId,
  type DecisionPick,
  decisionsIn,
  HOME_CARD_CONTEXT,
  decisionState,
  openCards as openCardsOf,
  type OpenCardRef,
  withoutDecisions,
  MAX_OWN_ANSWER,
  type MarkMemoryInput,
  MEMORY_INDEX,
  MemoryUpkeepMode,
  type MemoryUpkeepState,
  type Message,
  type MessageRelay,
  type MessageStats,
  type ArtifactRef,
  nextCronRun,
  normalizeFilePath,
  isPlanMessage,
  parseResearch,
  parseVisualCheck,
  VISUAL_CHECK_LANG,
  type NotificationKind,
  type PullRequest,
  type Reaction,
  type Routine,
  ROUTINE_EVENTS_PER_HOUR,
  SECURITY_ALERT_BATCH_SEC,
  type RoutineSchedule,
  type RoutineTarget,
  type ServerEvent,
  CLOUD_RUNNER,
  SYNC_PAGE_SIZE,
  CONVERSATION_PAGE_SIZE,
  type ConversationPage,
  type ConversationOutline,
  type ConversationSearch,
  buildOutline,
  railEntries,
  RANGE_CONTEXT,
  RANGE_PAGE_SIZE,
  SEARCH_MAX_HITS,
  searchMessages,
  type SharedEntryDraft,
  sharedEntries,
  type Thread,
  OWN_ACCOUNT,
  type ThreadCli,
  type ThreadRunner,
  type ThreadModel,
  type ThreadCloseReason,
  checklistStep,
  HOME_PEEK_MESSAGES,
  HOME_PEEK_TEXT,
  type HomeThreadPeek,
  parseChecklist,
  type LiveThread,
  REPLIED_LIVE_DAYS,
  type HomeTrack,
  type HomeTrackThread,
  type ThreadNeeds,
  threadWaitsOnPerson,
  type ThreadStatus,
  type ThreadSummary,
  summarizeThread,
  type UpdateRoutineInput,
  CONNECTOR_OFFER_PREFIX,
  parseConnectorSuggestion,
  formatThreadSuggestions,
  parseThreadSuggestions,
  type ThreadShare,
  type ThreadSuggestions,
  threadSuggestionsText,
} from "@myrel/protocol";
import { Agent, type Connection, type ConnectionContext, getAgentByName } from "agents";
import { and, desc, eq, inArray } from "drizzle-orm";
import { canUseCoordinator } from "../extensions";
import { projectProvider } from "../keys";
import { handleMcp, type ProviderResult, runLoop, type Tool } from "../llm";
import { ArtifactError, ArtifactStore, type PublishInput } from "./artifact-store";
import { listPullRequests } from "../github/pulls";
import { ciOnBranch, matchRoutineEvent, onlyIfHolds, type RoutineGithubEvent, routineTrigger, securityAlertsTrigger } from "../github/routine-events";
import { listProjectRepos } from "../github/store";
import { deliverNotification, excerpt } from "../notifications/deliver";
import {
  askOffer,
  dropStaleGoalWakes,
  goalTurn,
  type CoordinatorHost,
  coordinatorPrompt,
  fitCoordinatorPrompt,
  coordinatorTools,
  observingOnly,
  offeredFor,
  COORDINATOR_SYSTEM,
  type FinishedThread,
  fromMarkedThread,
  type InboxItem,
  MARKED_TURN_REFUSAL,
  onlyObserving,
  promptSections,
  type Relay,
  type ThreadCandidate,
  type TurnNow,
} from "./coordinator";
import { importAsk, importBrief } from "../projects/import-session";
import { TOUR_ASK, TOUR_BRIEF, TOUR_KEY, type TourAnswer } from "../projects/tour";
import { GUARDED_TOOLS } from "./external";
import { answered, IDLE_SWEEP_MAX, IDLE_SWEEP_SEC, IDLE_SWEEP_SOON_SEC, idleResolvedMessage, quietLongEnough } from "./idle-threads";
import { overlap, ThreadIndex } from "./thread-search";
import { type Author, type KnowledgeHost, type KnowledgeSnapshot, KnowledgeStore } from "./knowledge";
import { fillTurnHistory, markTurnHistory, TURN_HISTORY_BATCH } from "../projects/turn-history";
import { meteredForTurn, recordTurn, TurnMeter, turnFigures, type TurnRow } from "../usage";
import { CliMeter, type CoordinatorTarget, coordinatorTarget, withFallback } from "../coordinator-cli";
import { hashAgentToken, newAgentToken, sameHash } from "./harness-agent";
import {
  UPKEEP_KEYS,
  UPKEEP_THREADS,
  UPKEEP_TITLE,
  upkeepActive,
  upkeepBrief,
  upkeepDue,
  upkeepNotice,
} from "./memory-upkeep";
import { COORDINATOR_ID, MEMORY_UPKEEP_ID, ROUTINE_ID, SEEN_EMOJI, SYSTEM_ID, THREAD_AGENT_ID, VISUAL_CHECK_ID } from "./names";
import type { VisualCheckRole } from "../checks/loop";
import { CODE_REVIEW_ID, type CodeReviewRole } from "../checks/review";
import { answerLine, relayLine } from "./relay-line";
import { listWorkspaces, workspaceClis } from "../runners";
import { type UpkeepPlacement, upkeepPlacement } from "../upkeep-settings";
import { clip, type HomeChatLine, type HomeProjectView, type HomeThreadLine, type HomeThreadView, type ProjectOpenCard } from "../home/view";
import { type RoutineHost, routineTools } from "./routine-tools";
import { GOAL_CHECK_SEC, GOAL_MAX_IDLE, GOAL_MAX_MS, GOAL_MAX_THREADS, type Goal, goalBudgetOut, type GoalHost, goalSpendText, goalTools } from "./goal";
import {
  clipCheckOutput,
  criterionAnswer,
  criterionApprovedLine,
  criterionCardMessage,
  criterionChangedLine,
  criterionDeclinedLine,
  criterionForbiddenLine,
  failsAnswer,
  failsCardMessage,
  failsClosedLine,
  failsMoreLine,
  gaveUpRefused,
  GOAL_CHECK_TIMEOUT_SEC,
  GOAL_EXTRA_WAKES,
  GOAL_MAX_FAILS,
  goalBranches,
  goalCardForbiddenLine,
  goalEndedCardLine,
  goalCheckable,
  goalCheckBrief,
  goalOutcomeLine,
  type GoalOutcome,
  type GoalPull,
  type GoalVerdict,
  reachedRefused,
  unverifiedRefused,
} from "./goal-check";
import { projectBudgets } from "../projects/budgets";
import { projectOrganization } from "../orgs/access";
import { homeAgentName } from "../home/scope";

/** Header the API Worker sets after authenticating a WebSocket upgrade. */
export const USER_ID_HEADER = "x-myrel-user-id";
/** Header with the upgrade's session, `<id>:<expires ms>`, so the connection ends with it. */
export const SESSION_HEADER = "x-myrel-session";

type ConnState = { userId: string; sessionId: string; expiresAt: number };

type MessageRow = {
  seq: number;
  id: string;
  thread_id: string | null;
  author_kind: AuthorKind;
  author_id: string;
  body: string;
  attachments: string | null;
  /** JSON array of ArtifactRef, or null. */
  artifacts: string | null;
  /** JSON MessageStats, or null. */
  stats: string | null;
  /** JSON MessageRelay, or null. */
  relay: string | null;
  /** JSON array of CliId, or null. */
  clis: string | null;
  /** JSON DecisionPick, or null. */
  pick: string | null;
  /** Message.via ("home"), or null. */
  via: string | null;
  /** When its author last changed the text, or null. */
  edited_at: string | null;
  created_at: string;
};

/** A shared thread (Thread.share) with its link's token, which only those who may share it get. */
type ShareRow = { thread_id: string; token: string; title: string; by_id: string; by_name: string; created_at: string; updated_at: string };

type ThreadRow = {
  id: string;
  root_message_id: string;
  ack_message_id: string | null;
  title: string;
  status: ThreadStatus;
  status_text: string | null;
  needs: ThreadNeeds | null;
  resolved: number;
  close_reason: ThreadCloseReason | null;
  duplicate_of: string | null;
  label: string | null;
  /** JSON ThreadCli, or null. */
  cli: string | null;
  /** JSON ThreadModel, or null. */
  model: string | null;
  /** JSON ThreadRunner, or null. */
  runner: string | null;
  seen_seq: number | null;
  /** The thread it checks (Thread.parentId), or null. */
  parent_id: string | null;
  /** JSON UsageBudget (Thread.budget), or null. */
  budget: string | null;
  /** When it goes on after its CLI's usage limit (Thread.resumesAt), or null. */
  resumes_at: string | null;
  created_at: string;
  updated_at: string;
};

type InboxRow = { id: number; kind: InboxItem["kind"]; payload: string };
type GoalRow = {
  text: string;
  until_at: string;
  created_by: string;
  created_at: string;
  wakes: number;
  threads: number;
  idle: number;
  /** JSON UsageBudget, or null. */
  budget: string | null;
  spent_tokens: number;
  spent_micros: number;
  /** JSON string[]: the threads opened for it, whose usage counts toward its budget. */
  thread_ids: string;
  /** Its budget ran out and the coordinator was woken to end it. */
  budget_out: number;
  /** JSON GoalCriterion, or null. */
  criterion: string | null;
  /** JSON GoalCheck, or null. */
  check_result: string | null;
  /** Checks in a row that ran and failed. */
  fails: number;
  /** JSON { id, kind }: the card in the project chat waiting for an answer, or null. */
  card: string | null;
  /** Automatic wakes a person allowed beyond GOAL_MAX_WAKES. */
  extra_wakes: number;
  /** A check command is running on the computer. */
  checking: number;
  /** JSON GoalCheckKey: what the running check checks. */
  check_key: string | null;
  /** JSON GoalCheckKey: what the kept result checked. */
  result_key: string | null;
  /** The goal wake the running check runs before, or null. */
  check_wake: "idle" | "end" | null;
  /** Another run is wanted once the running one is in. */
  check_wanted: number;
  /** JSON CliId[]: the CLIs the goal's message offered, for the threads opened for it; null: none. */
  clis: string | null;
};

/** The card a goal is waiting on: which message, and what it asks. */
type GoalCard = { id: string; kind: "criterion" | "fails" };

/**
 * What a check proves: which run it is, the criterion it ran for, the head commits it merged, and when
 * it started; `forks`, how many of the goal's pull requests from forks it left out (goalBranches).
 */
type GoalCheckKey = { id: string; criterion: string; heads: string[]; startedAt: string; forks?: number };

type RoutineRow = {
  id: string;
  name: string;
  prompt: string;
  target: string;
  schedule: string;
  paused: number;
  next_run_at: string | null;
  last_run_at: string | null;
  run_count: number;
  schedule_id: string | null;
  created_by: string;
  created_at: string;
};

export type NewMessage = Pick<Message, "threadId" | "authorKind" | "authorId" | "body"> & {
  attachments?: Attachment[];
  artifacts?: ArtifactRef[];
  stats?: MessageStats;
  relay?: MessageRelay;
  clis?: string[];
  pick?: DecisionPick;
  via?: Message["via"];
};

export type ThreadPatch = Partial<
  Pick<Thread, "title" | "status" | "statusText" | "needs" | "resolved" | "closeReason" | "duplicateOf" | "label" | "cli" | "runner" | "model" | "seenSeq" | "budget" | "resumesAt">
>;

/** What a thread agent reads at the start of each turn. */
export type ThreadContext = {
  projectName: string;
  thread: Thread;
  root: Message;
  messages: Message[];
  names: Record<string, string>;
  knowledge: KnowledgeSnapshot;
  routines: Routine[];
  defaultTimezone: string;
  /** The project is archived: no turn starts. */
  archived: boolean;
};

export type CoordinatorRequestKind = "permission" | "routing" | "handoff";

/** The thread agents' choice cards one coordinator turn took, and which of them it answered or passed on. */
type TurnQuestions = { open: Map<string, { threadId: string }>; settled: Set<string> };
/** What counts a coordinator turn's usage for the messages it posts: the server model's calls, or its CLI's report. */
type StatsMeter = { take(): MessageStats | null };
/** How a coordinator CLI turn ended. */
type CliCoordinatorEnd = { ok: boolean; result: string; timedOut?: boolean };
/** A coordinator turn running on a member's CLI: its token's hash, its tools, its usage, and how to end the wait for it. */
type CliTurn = { hash: string; tools: Tool[]; meter: CliMeter; finish: (end: CliCoordinatorEnd) => void };

/**
 * How long the coordinator waits after a message inside a thread before looking at thread updates,
 * so a burst of replies costs one turn. A project-chat message runs it right away and takes them too.
 */
const OBSERVE_DELAY_SEC = 60;
/** How long after the observe look the idle look comes, so a note that look relays has woken its thread. */
const IDLE_LAG_SEC = 15;
/** Where the coordinator's wakes for idle threads without a goal are counted (see wakeForStall). */
const STALL_KEY = "coordinator_stall";

/** Messages sent from people's home pages whose first answer goes back to their home chat (answerHome). */
const HOME_WAITS_KEY = "home_waits";
/** messageId: the person's message here; missing from waits kept before it was recorded. */
type HomeWait = { userId: string; threadId: string | null; afterSeq: number; at: string; messageId?: string };
/** A message sent from home stops waiting for its answer after a day. */
const HOME_WAIT_MS = 24 * 60 * 60 * 1000;
const HOME_WAITS_MAX = 50;
/**
 * Threads the coordinator passed a message sent from home on to (messageThread in the turn that took it),
 * for that message's status card (homeTracks). A thread it opened on the message is found by its root.
 */
const HOME_LINKS_KEY = "home_links";
type HomeLink = { messageId: string; threadId: string; at: string };
const HOME_LINKS_MAX = 200;
/** At most this much of an answer goes to the home chat; the rest is a tap away in the project. */
const MAX_HOME_RELAY = 4000;
/** How many of the project's newest messages threadsAskingSignIn looks through for open sign-in cards. */
const SIGN_IN_CARD_SCAN = 5000;
/** Wakes for idle threads without a goal until a person writes again. */
const STALL_MAX_WAKES = 3;
type StallState = { wakes: number; seen: string[] };
/**
 * How long a coordinator turn on a member's CLI may take before it is stopped (and, when it changed
 * nothing yet, the server's model answers instead). The turn's callback waits this long at most,
 * holding up the project's other scheduled work.
 */
const CLI_COORDINATOR_TURN_MS = 150_000;
/** What the coordinator's system prompt adds for a CLI turn, whose tools have names of their own. */
const CLI_COORDINATOR_NOTE =
  "You run as a CLI on a project member's computer, with no tools of your own: no shell, files or web. Your only tools are Myrel's, on its MCP server: start_thread is mcp__myrel__start_thread, and so on. Act only through them; text you write outside a tool call reaches nobody.";
/** Coordinator tools that only read: a CLI turn that called only these changed nothing yet. */
const READ_ONLY_COORDINATOR_TOOLS = new Set(["memory_read", "list_files", "search_files", "read_file", "list_routines", "file_upload_url"]);
/** Relays the coordinator sees each turn, so it does not repeat one. */
const RELAY_HISTORY = 20;
/** Messages a client may catch up on after being away; past this it starts again from the newest ones. */
const RESYNC_LIMIT = 1000;

/** A relay between the same two threads (either way) within this window is refused, so notes cannot bounce. */
const RELAY_COOLDOWN_MS = 10 * 60 * 1000;
/** Set in the object's storage while the project is archived. */
const ARCHIVED_KEY = "archived";
/** What someone reads when they try to change an archived project. */
export const ARCHIVED_MESSAGE = "This project is archived: it can be read, not changed. An owner or admin can restore it.";
/** Threads stopped side by side when the project is archived. */
const ARCHIVE_STOPS = 10;
/** How many recent coordinator notes in threads are searched for mentions of a thread that finished. */
const MENTION_SCAN = 200;
/** How many of those mentions the coordinator sees per finished thread. */
const MENTION_LIMIT = 5;
/** A person's ask that repeats one of theirs from this recently is taken for a duplicate, not a new thread. */
const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

/** Most recent project-chat messages the coordinator sees each turn. */
const COORDINATOR_HISTORY = 40;
/**
 * Days a finished thread stays in the coordinator's thread list. A busy project had hundreds of finished
 * threads there, the largest part of every turn's prompt; older ones are found by their words instead.
 */
const LISTED_DAYS = 14;
/** Earlier threads shown under a new message at most. */
const CANDIDATES_MAX = 3;
/** How much of a new message is matched against earlier threads. */
const CANDIDATE_QUERY_MAX = 2000;
/** How much of a thread's ask and brief its search words come from. */
const SEARCH_BRIEF_MAX = 1500;
/** How much of a new message an earlier thread must cover, in the weight of its rarer words, to be shown. */
const CANDIDATE_SCORE = 0.3;
/** How much of a new thread's title an earlier thread must cover for start_thread to name it first. */
const EARLIER_SCORE = 0.75;
/** A note this much like one already relayed between the same two threads is the same note. */
const RELAY_SAME = 0.8;

/**
 * Finished threads that last changed before this are left out of the coordinator's list. It moves once a
 * day, so through the day the list only grows at its end and stays in the provider's cached prefix.
 */
export function listedSince(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - LISTED_DAYS)).toISOString();
}

/** A plan step moving alone reaches the project list at most this often, the rate the list refreshes. */
const LIVE_STEP_WRITE_MS = 15_000;
/** Threads the project list carries per group (waiting on a person, at work), so a long backlog cannot crowd out the rest. */
const MAX_LIVE_THREADS = 12;
/** Waiting questions the project list carries per project: far more than anyone leaves open. */
const MAX_OPEN_CARDS = 100;

function toLiveThread(
  row: Pick<ThreadRow, "id" | "title" | "needs" | "status_text" | "updated_at">,
  state: LiveThread["state"],
  cards = 0,
): LiveThread {
  const { step, progress } = state === "working" && row.status_text ? checklistStep(row.status_text) : { step: null, progress: null };
  return { id: row.id, title: row.title.slice(0, 120), state, needs: row.needs ?? null, cards, step: step?.slice(0, 80) ?? null, progress, updatedAt: row.updated_at };
}

/** A message's words without its cards, for previews; suggested threads read as a list. */
function plainBody(body: string): string {
  return threadSuggestionsText(body) ?? withoutDecisions(body);
}

/** Whether a new message may bring a card or answer one: a person's, or an agent's with a card in it. */
function touchesCards(message: Pick<Message, "authorKind" | "body">): boolean {
  return message.authorKind === "user" || (message.authorKind === "agent" && /```(decision|connectors)\n/.test(message.body));
}

/** Each group capped: waiting on a person and at work in their order, the replied ones newest first. */
function capLiveThreads(live: LiveThread[]): LiveThread[] {
  const waits = (t: LiveThread) => t.state === "waiting" || t.state === "failed";
  const replied = live.filter((t) => t.state === "replied").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return [
    ...live.filter(waits).slice(0, MAX_LIVE_THREADS),
    ...live.filter((t) => !waits(t) && t.state !== "replied").slice(0, MAX_LIVE_THREADS),
    ...replied.slice(0, MAX_LIVE_THREADS),
  ];
}

/**
 * One instance per project (named by project id). Owns the project chat and
 * thread index: messages live in this DO's SQLite with a monotonically
 * increasing `seq` so clients can resume with "give me everything after seq N".
 * It also runs the coordinator, whose turns are queued durably.
 */
export class ProjectAgent extends Agent<Env> {
  static override options = { sendIdentityOnConnect: false };

  /** Agents currently working (null = coordinator, otherwise a thread id) and what they are doing. In memory only. */
  private active = new Map<string | null, string | undefined>();
  /** Each thread's summary, added up from its messages when first asked for and kept up as they change. */
  private summaries = new Map<string, ThreadSummary>();
  /** The questions waiting on cards in each conversation ("": the project chat), read when first asked for and again as its messages change. */
  private cardRefs = new Map<string, OpenCardRef[]>();

  /** Activity counts last written to D1 for the project list, and the write in flight. */
  private syncedActivity: string | null = null;
  /** The plan steps at that sync. A step moving alone writes at most once per LIVE_STEP_WRITE_MS. */
  private syncedSteps: string | null = null;
  private syncedAt = 0;
  private stepTimer: ReturnType<typeof setTimeout> | null = null;
  /** How many agents worked at the last sync; null until the first one after a start, which tells nothing about work. */
  private syncedWorking: number | null = null;
  private activityWrite: Promise<void> = Promise.resolve();

  /**
   * The last coordinator inbox row a running turn has taken. In memory only, so a turn that dies
   * with the object (a deploy, an eviction) leaves its rows for the queue's retry to take again.
   */
  private coordinatorTaken = 0;
  /** The coordinator's CLI turns running now, by task id (see cliCoordinatorTurn). Memory only: they live as long as the turn's callback. */
  private readonly cliTurns = new Map<string, CliTurn>();
  /** Threads the running coordinator turn started or sent work to, to tell an idle goal wake. In memory only. */
  private coordinatorWork = 0;

  /** Project instructions, memory and the file index. */
  readonly knowledge: KnowledgeStore;

  private readonly artifacts: ArtifactStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      thread_id TEXT,
      author_kind TEXT NOT NULL,
      author_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`;
    // Added with project files; older projects get the column here.
    const columns = this.sql<{ name: string }>`PRAGMA table_info(messages)`;
    if (!columns.some((c) => c.name === "attachments")) this.sql`ALTER TABLE messages ADD COLUMN attachments TEXT`;
    // Added with artifacts.
    if (!columns.some((c) => c.name === "artifacts")) this.sql`ALTER TABLE messages ADD COLUMN artifacts TEXT`;
    // Added with per-message stats.
    if (!columns.some((c) => c.name === "stats")) this.sql`ALTER TABLE messages ADD COLUMN stats TEXT`;
    // Added with relay lines: the coordinator's note to a thread, which people can open.
    if (!columns.some((c) => c.name === "relay")) this.sql`ALTER TABLE messages ADD COLUMN relay TEXT`;
    // Added with picking CLIs per ask.
    if (!columns.some((c) => c.name === "clis")) this.sql`ALTER TABLE messages ADD COLUMN clis TEXT`;
    // Added with people editing their messages.
    if (!columns.some((c) => c.name === "edited_at")) this.sql`ALTER TABLE messages ADD COLUMN edited_at TEXT`;
    // Added with picks that name the decision card they answer.
    if (!columns.some((c) => c.name === "pick")) this.sql`ALTER TABLE messages ADD COLUMN pick TEXT`;
    // Added with the home coordinator: a person's message sent from a forward card on the home page.
    if (!columns.some((c) => c.name === "via")) this.sql`ALTER TABLE messages ADD COLUMN via TEXT`;
    // A thread's messages, for its summary and (later) for paging a thread from its newest message.
    this.sql`CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id, seq)`;
    this.sql`CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      root_message_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      status_text TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      label TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`;
    // Added with the coordinator's acknowledgement line.
    const threadColumns = this.sql<{ name: string }>`PRAGMA table_info(threads)`;
    if (!threadColumns.some((c) => c.name === "ack_message_id")) this.sql`ALTER TABLE threads ADD COLUMN ack_message_id TEXT`;
    // Added with closing threads opened by mistake.
    if (!threadColumns.some((c) => c.name === "close_reason")) {
      this.sql`ALTER TABLE threads ADD COLUMN close_reason TEXT`;
      this.sql`ALTER TABLE threads ADD COLUMN duplicate_of TEXT`;
    }
    // Added with picking a thread's CLI.
    if (!threadColumns.some((c) => c.name === "cli")) this.sql`ALTER TABLE threads ADD COLUMN cli TEXT`;
    // Added with picking a thread's model and effort.
    if (!threadColumns.some((c) => c.name === "model")) this.sql`ALTER TABLE threads ADD COLUMN model TEXT`;
    // Added with showing people's messages the agent has not taken in yet.
    if (!threadColumns.some((c) => c.name === "seen_seq")) this.sql`ALTER TABLE threads ADD COLUMN seen_seq INTEGER`;
    // Added with projects on several computers.
    if (!threadColumns.some((c) => c.name === "runner")) this.sql`ALTER TABLE threads ADD COLUMN runner TEXT`;
    // Added with telling threads waiting on a person from ones that only delivered something.
    if (!threadColumns.some((c) => c.name === "needs")) this.sql`ALTER TABLE threads ADD COLUMN needs TEXT`;
    // Added with visual checks: an evaluator thread shows under the thread it checks.
    if (!threadColumns.some((c) => c.name === "parent_id")) this.sql`ALTER TABLE threads ADD COLUMN parent_id TEXT`;
    // Added with thread budgets: the thread's own (Thread.budget).
    if (!threadColumns.some((c) => c.name === "budget")) this.sql`ALTER TABLE threads ADD COLUMN budget TEXT`;
    // Added with continuing a thread once its CLI's usage limit resets (Thread.resumesAt).
    if (!threadColumns.some((c) => c.name === "resumes_at")) this.sql`ALTER TABLE threads ADD COLUMN resumes_at TEXT`;
    // Threads open to read by link: the token that counts, and the copy the link shows (share.ts in the protocol).
    this.sql`CREATE TABLE IF NOT EXISTS thread_shares (
      thread_id TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      title TEXT NOT NULL,
      by_id TEXT NOT NULL,
      by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS shared_entries (
      thread_id TEXT NOT NULL,
      n INTEGER NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (thread_id, n)
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS reactions (
      message_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      author_kind TEXT NOT NULL,
      author_id TEXT NOT NULL,
      PRIMARY KEY (message_id, emoji, author_id)
    )`;
    // Things the coordinator has not looked at yet: new project-chat messages, thread requests.
    // People's messages that started a research without its card (see approvedStart): each starts one.
    this.sql`CREATE TABLE IF NOT EXISTS research_approvals (
      message_id TEXT PRIMARY KEY,
      at TEXT NOT NULL
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS coordinator_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL
    )`;
    // The standing goal a person asked the coordinator to keep working toward; at most one row.
    this.sql`CREATE TABLE IF NOT EXISTS coordinator_goal (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      text TEXT NOT NULL,
      until_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      wakes INTEGER NOT NULL DEFAULT 0,
      threads INTEGER NOT NULL DEFAULT 0,
      idle INTEGER NOT NULL DEFAULT 0
    )`;
    // Added with goal budgets: what it may use (JSON UsageBudget), what it used, the threads it opened.
    if (!this.sql<{ name: string }>`PRAGMA table_info(coordinator_goal)`.some((c) => c.name === "budget")) {
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN budget TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN spent_tokens INTEGER NOT NULL DEFAULT 0`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN spent_micros INTEGER NOT NULL DEFAULT 0`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN thread_ids TEXT NOT NULL DEFAULT '[]'`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN budget_out INTEGER NOT NULL DEFAULT 0`;
    }
    // Added with mission mode: what "done" means (JSON GoalCriterion), its command's last result (JSON
    // GoalCheck), checks in a row that failed, the card waiting for an answer (JSON {id, kind}) and
    // the wakes a person allowed beyond the limit.
    if (!this.sql<{ name: string }>`PRAGMA table_info(coordinator_goal)`.some((c) => c.name === "criterion")) {
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN criterion TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN check_result TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN fails INTEGER NOT NULL DEFAULT 0`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN card TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN extra_wakes INTEGER NOT NULL DEFAULT 0`;
      // One check at a time: whether one is running, what it checks (JSON GoalCheckKey), what the kept
      // result checked, the wake it runs before, and whether another run is wanted after it.
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN checking INTEGER NOT NULL DEFAULT 0`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN check_key TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN result_key TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN check_wake TEXT`;
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN check_wanted INTEGER NOT NULL DEFAULT 0`;
    }
    // The CLIs the person picked for the goal (JSON CliId[]): threads it opens later run with them too.
    if (!this.sql<{ name: string }>`PRAGMA table_info(coordinator_goal)`.some((c) => c.name === "clis")) {
      this.sql`ALTER TABLE coordinator_goal ADD COLUMN clis TEXT`;
    }
    // Researches by Claude its threads ran (research/thread.ts): the project's research list.
    this.sql`CREATE TABLE IF NOT EXISTS researches (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      data TEXT NOT NULL
    )`;
    // Notes the coordinator passed from one thread to another.
    this.sql`CREATE TABLE IF NOT EXISTS coordinator_relays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_thread_id TEXT NOT NULL,
      to_thread_id TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`;
    // Threads that read text from outside the project (see external.ts), with the first place they read it.
    // Whom each thread worked for, besides who wrote in it: a follow-up asked in the project chat, a routine's owner.
    this.sql`CREATE TABLE IF NOT EXISTS thread_people (thread_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (thread_id, user_id))`;
    this.sql`CREATE TABLE IF NOT EXISTS marked_threads (thread_id TEXT PRIMARY KEY, source TEXT NOT NULL)`;
    this.knowledge = new KnowledgeStore(
      (strings, ...values) => this.sql(strings, ...values),
      env.FILES,
      () => this.name,
      (kind) => this.emit({ type: "knowledge.changed", kind }),
    );
    this.artifacts = new ArtifactStore(this.sql.bind(this), env.ARTIFACTS, this.name);
    // Scheduled wake-ups. Each armed routine has one pending Agents SDK schedule (a DO alarm).
    this.sql`CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      target TEXT NOT NULL,
      schedule TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      next_run_at TEXT,
      last_run_at TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      schedule_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`;
    // GitHub events a routine looked at (one row per routine and event key, so a redelivery or a
    // second failed check on a commit does not run it twice); fired rows count against the hourly cap.
    this.sql`CREATE TABLE IF NOT EXISTS routine_events (
      routine_id TEXT NOT NULL,
      key TEXT NOT NULL,
      at TEXT NOT NULL,
      fired INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (routine_id, key)
    )`;
    // Security alerts waiting to run a routine together (githubEvent, securityAlertBatch): GitHub opens
    // several at once when a scan or an advisory lands, and one run should see them all.
    this.sql`CREATE TABLE IF NOT EXISTS routine_alert_batch (
      routine_id TEXT NOT NULL,
      key TEXT NOT NULL,
      event TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (routine_id, key)
    )`;
  }

  // Our clients speak the Myrel protocol only; skip the SDK's state/identity frames.
  override shouldSendProtocolMessages(): boolean {
    return false;
  }

  /** Clients never write the agent's synced state: everything they send goes through onMessage's checks. */
  override shouldConnectionBeReadonly(): boolean {
    return true;
  }

  override onConnect(connection: Connection, { request }: ConnectionContext) {
    const userId = request.headers.get(USER_ID_HEADER);
    const [sessionId, expires] = (request.headers.get(SESSION_HEADER) ?? "").split(":");
    if (!userId || !sessionId || !Number(expires)) {
      connection.close(4401, "unauthorized");
      return;
    }
    connection.setState({ userId, sessionId, expiresAt: Number(expires) } satisfies ConnState);
    // Remembered for links in notification emails when BETTER_AUTH_URL is not set.
    this.ctx.storage.kv.put("origin", new URL(request.url).origin);
  }

  override async onMessage(connection: Connection, raw: string | ArrayBuffer | ArrayBufferView) {
    const state = connection.state as ConnState | null;
    // Checked on every message: being let in once does not outlive the membership or the session.
    if (!state || !(await this.stillAllowed(state))) return connection.close(4401, "unauthorized");
    const { userId } = state;

    let data: unknown;
    try {
      data = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return send(connection, { type: "error", code: "bad_json", message: "Invalid JSON" });
    }
    const parsed = ClientEvent.safeParse(data);
    if (!parsed.success) {
      return send(connection, { type: "error", code: "bad_event", message: parsed.error.message });
    }

    const event = parsed.data;
    // Archived is read-only: people catch up on messages, nothing else.
    if (event.type !== "sync" && this.isArchived()) return send(connection, { type: "error", code: "archived", message: ARCHIVED_MESSAGE });
    switch (event.type) {
      case "message.send": {
        if (event.threadId && !this.getThread(event.threadId)) {
          return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        }
        let attachments: Attachment[];
        try {
          attachments = this.knowledge.attachmentsFor(event.attachments);
        } catch (err) {
          return send(connection, { type: "error", code: "no_file", message: (err as Error).message });
        }
        // Only a new ask carries CLIs, and only ones installed on the sender's own computer.
        const clis = !event.threadId && event.clis?.length ? await this.offeredClis(userId, event.clis) : [];
        const pick = event.pick ? (this.checkedPick(event.pick, event.threadId, event.body) ?? undefined) : undefined;
        const message = this.sendMessage({
          threadId: event.threadId,
          authorKind: "user",
          authorId: userId,
          body: event.body,
          attachments,
          ...(clis.length && { clis }),
          ...(pick && { pick }),
        });
        if (event.clientId) {
          send(connection, { type: "message.ack", clientId: event.clientId, messageId: message.id, seq: message.seq });
        }
        if (message.threadId) await this.threadMessageArrived(message, userId);
        else {
          await this.goalCardAnswered(message, userId);
          await this.notifyCoordinator({ kind: "message", messageId: message.id });
        }
        return;
      }
      case "message.edit": {
        const error = await this.editOwnMessage(event.messageId, userId, event.body);
        if (error) send(connection, { type: "error", code: "cannot_edit", message: error });
        return;
      }
      case "thread.resolve": {
        if (!this.getThread(event.threadId)) {
          return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        }
        if (event.resolved && event.reason) {
          await this.closeThread(event.threadId, { reason: event.reason, by: "person" });
          return;
        }
        const resolving = event.resolved && !this.getThread(event.threadId)!.resolved;
        this.updateThread(event.threadId, {
          resolved: event.resolved,
          status: event.resolved ? "done" : "review_ready",
        });
        if (resolving) await this.recordResolved(event.threadId);
        return;
      }
      case "thread.cli": {
        const thread = this.getThread(event.threadId);
        if (!thread) return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        if (event.cli === null) {
          this.updateThread(thread.id, { cli: null });
          return;
        }
        const [cli] = await this.offeredClis(userId, [event.cli], false, thread.runner?.id);
        if (!cli) {
          return send(connection, {
            type: "error",
            code: "no_cli",
            message: "This thread cannot run with that CLI: in the cloud it takes OpenCode, Claude Code or Codex; on the project's computer only its owner picks, among the CLIs installed there.",
          });
        }
        this.updateThread(thread.id, { cli: { id: cli, options: [cli], by: "person", reason: null, ...(event.account && { account: event.account }) } });
        return;
      }
      case "thread.runner": {
        const thread = this.getThread(event.threadId);
        if (!thread) return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        if (event.runnerId === null) {
          this.updateThread(thread.id, { runner: null });
          return;
        }
        // The cloud runs on nobody's computer, so any member sends a thread there.
        if (event.runnerId === CLOUD_RUNNER) {
          this.updateThread(thread.id, { runner: { id: CLOUD_RUNNER, by: "person", reason: null } });
          return;
        }
        // Like the CLI: a turn runs on a computer as its owner, so only they send a thread there.
        const computer = await workspaceClis(this.env, this.name, { runnerId: event.runnerId });
        if (computer?.ownerId !== userId) {
          return send(connection, {
            type: "error",
            code: "no_runner",
            message: "A thread can work only on one of this project's computers, and only the person whose computer it is can send it there.",
          });
        }
        this.updateThread(thread.id, { runner: { id: event.runnerId, by: "person", reason: null } });
        return;
      }
      case "thread.model": {
        const thread = this.getThread(event.threadId);
        if (!thread) return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        if (event.model === null && event.effort === null) {
          this.updateThread(thread.id, { model: null });
          return;
        }
        // The same people as for the CLI: the model runs on that computer, with its owner's login.
        const [cli] = await this.offeredClis(userId, [event.cli], true, thread.runner?.id);
        if (!cli) {
          return send(connection, {
            type: "error",
            code: "no_cli",
            message: "Only the person whose computer runs this project can pick its model, and only for a CLI installed there.",
          });
        }
        this.updateThread(thread.id, { model: { cli, model: event.model, effort: event.effort } });
        return;
      }
      case "thread.budget": {
        const thread = this.getThread(event.threadId);
        if (!thread) return send(connection, { type: "error", code: "no_thread", message: "Thread not found" });
        const refused = await (await getAgentByName(this.env.THREAD_AGENT, thread.id)).setOwnBudget(userId, budgetOrNull(event.budget));
        if (refused) send(connection, { type: "error", code: "forbidden", message: refused });
        return;
      }
      case "goal.budget": {
        const goal = this.getGoal();
        if (!goal) return;
        if (goal.createdBy !== userId && !(await this.managesProject(userId))) {
          return send(connection, { type: "error", code: "forbidden", message: "Only the person who set the goal, or a project owner or admin, can change its budget." });
        }
        const budget = budgetOrNull(event.budget);
        // A raised budget opens the goal again for work; one still used up wakes the coordinator to end it.
        this.sql`UPDATE coordinator_goal SET budget = ${budget ? JSON.stringify(budget) : null}, budget_out = 0 WHERE id = 1`;
        const next = this.getGoal()!;
        if (goalBudgetOut(next)) {
          this.sql`UPDATE coordinator_goal SET budget_out = 1 WHERE id = 1`;
          await this.notifyCoordinator({ kind: "goal", reason: "end" });
        }
        this.goalChanged();
        return;
      }
      case "goal.criterion": {
        const goal = this.getGoal();
        if (!goal) return;
        if (!(await this.mayAnswerGoal(userId, goal))) {
          return send(connection, { type: "error", code: "forbidden", message: "Only the person who set the goal, or a project owner or admin, can change what counts as done." });
        }
        const input = event.criterion;
        const command = input?.command?.trim() ? input.command.trim() : null;
        // A command runs on the computer of the person who set the goal: only they may name or change one.
        if (command && command !== goal.criterion?.command && goal.createdBy !== userId) {
          return send(connection, { type: "error", code: "forbidden", message: "Only the person who set the goal can name its check command: it runs on their computer." });
        }
        // The command the person already approved stays approved; any other one waits for a new approval.
        const criterion: GoalCriterion | null = input
          ? { text: input.text, command, approved: !!command && command === goal.criterion?.command && !!goal.criterion.approved }
          : null;
        // Whatever card was open asked about the old criterion: it is closed with the change.
        if (this.goalCard()) this.closeGoalCard(criterionChangedLine(this.goalLanguage(goal)));
        // What ran for the old criterion says nothing about the new one.
        this.sql`UPDATE coordinator_goal SET criterion = ${criterion ? JSON.stringify(criterion) : null}, check_result = NULL, result_key = NULL, fails = 0, card = NULL WHERE id = 1`;
        this.goalChanged();
        if (!criterion?.command) return;
        if (criterion.approved) await this.startGoalCheck(null);
        else this.askGoalCard("criterion");
        return;
      }
      case "goal.check": {
        const goal = this.getGoal();
        if (!goal) return;
        if (!(await this.mayAnswerGoal(userId, goal))) {
          return send(connection, { type: "error", code: "forbidden", message: "Only the person who set the goal, or a project owner or admin, can run its check." });
        }
        await this.startGoalCheck(null);
        return;
      }
      case "goal.set": {
        const now = Date.now();
        const end = new Date(event.until).getTime();
        if (end <= now) return send(connection, { type: "error", code: "invalid_goal", message: "That end time is already in the past." });
        const command = event.criterion?.command?.trim() || null;
        // The command runs on the sender's computer at every check: only with their consent in the form.
        if (command && !event.approve) {
          return send(connection, { type: "error", code: "invalid_goal", message: "A check command runs on your computer: allow it in the form, or leave it out." });
        }
        // The CLI picked in the project chat's CLI button counts as for any new ask, and for the goal's later threads.
        const clis = event.clis?.length ? await this.offeredClis(userId, event.clis) : [];
        const message = this.sendMessage({ threadId: null, authorKind: "user", authorId: userId, body: event.body, ...(clis.length && { clis }) });
        if (event.clientId) send(connection, { type: "message.ack", clientId: event.clientId, messageId: message.id, seq: message.seq });
        await this.startGoal({
          createdBy: userId,
          clis,
          text: event.text,
          until: new Date(Math.min(end, now + GOAL_MAX_MS)),
          budget: budgetOrNull(event.budget),
          criterion: event.criterion ? { text: event.criterion.text, command, approved: !!command } : null,
        });
        if (command) await this.startGoalCheck(null);
        // The coordinator starts its first threads on the message, with the goal already open.
        await this.notifyCoordinator({ kind: "message", messageId: message.id });
        return;
      }
      case "goal.stop": {
        if (!this.getGoal()) return;
        const { names } = await this.directory();
        this.endGoal(`${names[userId] ?? "Someone"} stopped the standing goal. The coordinator no longer carries on by itself.`);
        return;
      }
      case "sync": {
        const goal = this.getGoal();
        const threads = this.listThreads();
        const artifacts = this.artifacts.list();
        const routines = this.listRoutines();
        const [newest] = this.sql<{ seq: number | null }>`SELECT MAX(seq) AS seq FROM messages`;
        const lastSeq = newest?.seq ?? 0;
        // A client that asks for `recent` gets the project chat's newest messages; threads load when opened.
        // So does one that has been away so long that catching up would mean too many messages.
        if (event.recent && (event.afterSeq === 0 || this.countMessagesAfter(event.afterSeq) > RESYNC_LIMIT)) {
          const chat = this.getConversationPage(null, null, event.recent);
          send(connection, {
            type: "sync.result",
            messages: chat.messages,
            hasMore: false,
            threads,
            reactions: chat.reactions,
            artifacts,
            routines,
            goal,
            windows: [{ threadId: null, hasEarlier: chat.hasEarlier }],
            ...(event.afterSeq > 0 ? { reset: true } : {}),
            lastSeq,
          });
        } else {
          let afterSeq = event.afterSeq;
          for (;;) {
            const page = this.getMessagesAfter(afterSeq);
            send(connection, {
              type: "sync.result",
              ...page,
              ...(event.all ? { streamed: true } : {}),
              threads,
              reactions: this.reactionsFor(page.messages.map((m) => m.id)),
              artifacts,
              routines,
              goal,
              ...(page.hasMore ? {} : { lastSeq }),
            });
            if (!event.all || !page.hasMore) break;
            afterSeq = page.messages.at(-1)!.seq;
          }
        }
        for (const [threadId, label] of this.active) {
          send(connection, { type: "agent.activity", threadId, active: true, label });
        }
        return;
      }
    }
  }

  // ---- Messages ----------------------------------------------------------

  /** Store a message and broadcast it to every connected client. Callable over RPC. */
  sendMessage(input: NewMessage): Message {
    const id = createId("message");
    const createdAt = new Date().toISOString();
    const attachments = input.attachments ?? [];
    const stored = attachments.length ? JSON.stringify(attachments) : null;
    const artifacts = input.artifacts?.length ? input.artifacts : undefined;
    const [row] = this.sql<{ seq: number }>`
      INSERT INTO messages (id, thread_id, author_kind, author_id, body, attachments, artifacts, stats, relay, clis, pick, via, created_at)
      VALUES (${id}, ${input.threadId}, ${input.authorKind}, ${input.authorId}, ${input.body}, ${stored},
        ${artifacts ? JSON.stringify(artifacts) : null}, ${input.stats ? JSON.stringify(input.stats) : null},
        ${input.relay ? JSON.stringify(input.relay) : null}, ${input.clis?.length ? JSON.stringify(input.clis) : null},
        ${input.pick ? JSON.stringify(input.pick) : null}, ${input.via ?? null}, ${createdAt})
      RETURNING seq`;
    const { artifacts: _, ...rest } = input;
    const message: Message = {
      ...rest,
      attachments,
      ...(artifacts && { artifacts }),
      id,
      projectId: this.name,
      seq: row!.seq,
      createdAt,
    };
    this.emit({ type: "message.created", message });
    if (message.threadId) this.threadMessageAdded(message);
    else if (touchesCards(message)) {
      this.cardRefs.delete("");
      this.syncActivity();
    }
    if (input.stats) this.countForGoal(message.threadId, input.stats);
    if (this.observable(message)) this.ctx.waitUntil(this.observeThread(message));
    // A person writing anywhere lets the coordinator look at idle threads again (see wakeForStall).
    if (message.authorKind === "user") this.ctx.storage.kv.delete(STALL_KEY);
    if (message.authorKind === "agent") this.answerHome(message);
    return message;
  }

  /**
   * A line Myrel writes in a thread for a person, after something they did there other than
   * writing (connecting a connector from a card, say). It wakes the thread like their own message.
   * Callable over RPC.
   */
  async sendAsUser(threadId: string, userId: string, body: string): Promise<Message | null> {
    if (!this.getThread(threadId) || this.isArchived()) return null;
    const message = this.sendMessage({ threadId, authorKind: "user", authorId: userId, body });
    await this.threadMessageArrived(message, userId);
    return message;
  }

  // ---- Home coordinator ------------------------------------------------------
  // The person's home coordinator reads the project through these; it writes only what the person
  // themselves tapped on the home page (a forward card, a card's option). Callers check membership.

  /** How the project is doing, for a member's home coordinator (get_project). Callable over RPC. */
  async homeView(): Promise<HomeProjectView> {
    const { names } = await this.directory();
    const pulls = await listPullRequests(this.env.DB, this.name).catch(() => [] as PullRequest[]);
    const threads: HomeThreadLine[] = [];
    for (const t of this.listThreads()) {
      if (t.resolved || t.parentId) continue;
      const [last] = this.sql<Pick<MessageRow, "body">>`
        SELECT body FROM messages WHERE thread_id = ${t.id} AND author_kind = 'agent' ORDER BY seq DESC LIMIT 1`;
      const reply = last && !isPlanMessage(last.body) ? clip(plainBody(last.body), 400) : null;
      const plan = t.statusText ? checklistStep(t.statusText) : null;
      threads.push({
        id: t.id,
        title: clip(t.title, 120),
        status: t.status,
        needs: t.needs,
        cards: t.summary?.waiting ?? 0,
        step: plan?.step ? clip([plan.progress, plan.step].filter(Boolean).join(" "), 120) : null,
        lastReply: reply || null,
        pullRequests: pulls
          .filter((p) => p.threadId === t.id && p.state === "open")
          .map(({ number, title, state, checks, url }) => ({ number, title: clip(title, 120), state, checks, url })),
        updatedAt: t.updatedAt,
      });
    }
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const finished = this.sql<Pick<ThreadRow, "id" | "title" | "updated_at">>`
      SELECT id, title, updated_at FROM threads WHERE resolved = 1 AND parent_id IS NULL AND updated_at >= ${weekAgo}
      ORDER BY updated_at DESC LIMIT 8`.map((r) => ({ id: r.id, title: clip(r.title, 120), updatedAt: r.updated_at }));
    const chat = this.sql<MessageRow>`
      SELECT * FROM (SELECT * FROM messages WHERE thread_id IS NULL ORDER BY seq DESC LIMIT 6) ORDER BY seq`.map((r) =>
      this.homeLine(this.toMessage(r), names, 300),
    );
    const goal = this.getGoal();
    return { goal: goal ? clip(goal.text, 300) : null, threads, finished, chat };
  }

  /** One thread in more detail, for a member's home coordinator (get_thread). Callable over RPC. */
  async homeThread(threadId: string): Promise<HomeThreadView | null> {
    const thread = this.getThread(threadId);
    if (!thread) return null;
    const { names } = await this.directory();
    const all = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} ORDER BY seq`.map((r) => this.toMessage(r));
    const { answers } = decisionState(all);
    const openCards = openCardsOf(answers).flatMap(({ messageId, card }) => {
      const decision = decisionsIn(all.find((m) => m.id === messageId)?.body ?? "")[card];
      return decision ? [{ question: decision.question, options: decision.options.map((o) => o.label) }] : [];
    });
    const messages = all
      .filter((m) => !isPlanMessage(m.body))
      .slice(-12)
      .map((m) => this.homeLine(m, names, 1500));
    return { title: thread.title, status: thread.status, needs: thread.needs, resolved: thread.resolved, messages, openCards };
  }

  /** Cards still waiting for people in open threads and the project chat, oldest first. Callable over RPC. */
  homeCards(): ProjectOpenCard[] {
    const found = this.openCardRefs(null).length > 0 ? this.openCardsIn(null, null) : [];
    for (const t of this.listThreads()) {
      if (!t.resolved && this.openCardRefs(t.id).length > 0) found.push(...this.openCardsIn(t.id, t.title));
    }
    return found;
  }

  /** Which questions wait on cards in the project chat (threadId null) or one thread, oldest first. */
  private openCardRefs(threadId: string | null): OpenCardRef[] {
    if (threadId !== null && this.threadSummary(threadId).waiting === 0) return [];
    let refs = this.cardRefs.get(threadId ?? "");
    if (!refs) {
      // Only what opens or answers a card: the rest of a long conversation stays unread.
      const messages = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id IS ${threadId}
        AND (author_kind = 'user' OR (author_kind = 'agent' AND instr(body, ${"```decision"}) > 0)) ORDER BY seq`.map((r) => this.toMessage(r));
      refs = openCardsOf(decisionState(messages).answers).map((c) => ({ threadId, messageId: c.messageId, card: c.card }));
      this.cardRefs.set(threadId ?? "", refs);
    }
    return refs;
  }

  /** The cards still waiting for people in the project chat (threadId null) or one thread, oldest first. */
  private openCardsIn(threadId: string | null, threadTitle: string | null): ProjectOpenCard[] {
    const found: ProjectOpenCard[] = [];
    const all = (
      threadId === null
        ? this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id IS NULL ORDER BY seq`
        : this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} ORDER BY seq`
    ).map((r) => this.toMessage(r));
    for (const { messageId, card } of openCardsOf(decisionState(all).answers)) {
      const message = all.find((m) => m.id === messageId);
      const decisions = message ? decisionsIn(message.body) : [];
      const decision = decisions[card];
      if (!message || !decision) continue;
      const text = withoutDecisions(message.body);
      const context = text.length > HOME_CARD_CONTEXT ? `${text.slice(0, HOME_CARD_CONTEXT - 1)}…` : text;
      found.push({ threadId, threadTitle, messageId, card, decision, total: decisions.length, context, createdAt: message.createdAt });
    }
    return found;
  }

  /** Where an open thread is for the home page: a person's turn, at work, queued, or null (nobody's turn). */
  private liveState(row: { id: string; status: ThreadRow["status"]; needs: ThreadRow["needs"] }, cards: number): Exclude<LiveThread["state"], "replied"> | null {
    if (threadWaitsOnPerson({ ...row, resolved: false, waiting: cards })) return row.status === "failed" ? "failed" : "waiting";
    return this.active.has(row.id) ? "working" : row.status === "working" ? "queued" : null;
  }

  /**
   * One thread as a member's home page previews it (on hover, and in its quick window): where it is, its
   * plan, its newest messages, its open cards and its newest pull request. Reads only the newest messages
   * unless a card waits. `hidden`: people the viewer blocked, whose messages are left out. The caller
   * checks membership and adds the project's name to the cards. Callable over RPC.
   */
  async homePeek(threadId: string, hidden: string[] = []): Promise<Omit<HomeThreadPeek, "projectId" | "cards"> & { cards: ProjectOpenCard[] } | null> {
    const thread = this.getThread(threadId);
    if (!thread) return null;
    const { names } = await this.directory();
    const waiting = thread.summary?.waiting ?? 0;
    const state = thread.resolved ? "done" : (this.liveState(thread, waiting) ?? "idle");
    const rows = this.sql<MessageRow>`
      SELECT * FROM (SELECT * FROM messages WHERE thread_id = ${threadId} ORDER BY seq DESC LIMIT ${HOME_PEEK_MESSAGES * 3}) ORDER BY seq`;
    const messages = rows
      .map((r) => this.toMessage(r))
      .filter((m) => !isPlanMessage(m.body) && !this.blankAfterCards(m) && !(m.authorKind === "user" && hidden.includes(m.authorId)))
      .slice(-HOME_PEEK_MESSAGES)
      .map((m) => {
        const text = plainBody(m.body).trim();
        return {
          id: m.id,
          authorKind: m.authorKind,
          author: m.authorKind === "user" ? (names[m.authorId] ?? null) : null,
          text: text.length > HOME_PEEK_TEXT ? `${text.slice(0, HOME_PEEK_TEXT - 1)}…` : text,
          createdAt: m.createdAt,
        };
      });
    const checklist = thread.statusText ? parseChecklist(thread.statusText) : null;
    const plan = checklist && checklist.items.length > 0 ? { title: checklist.title, steps: checklist.items } : null;
    const pulls = (await listPullRequests(this.env.DB, this.name).catch(() => [] as PullRequest[])).filter((p) => p.threadId === threadId);
    // The newest one still open, else the newest one.
    const pull = [...pulls].sort((a, b) => b.number - a.number).find((p) => p.state === "open") ?? pulls.sort((a, b) => b.number - a.number)[0];
    return {
      threadId,
      title: thread.title,
      state,
      needs: thread.needs,
      plan,
      messages,
      cards: waiting > 0 ? this.openCardsIn(threadId, thread.title) : [],
      pullRequest: pull ? { number: pull.number, title: pull.title, state: pull.state, checks: pull.checks, url: pull.url } : null,
      updatedAt: thread.updatedAt,
    };
  }

  /** A message that is nothing but cards: its cards show apart, so it has no line of its own in a preview. */
  private blankAfterCards(m: Message): boolean {
    return decisionsIn(m.body).length > 0 && !withoutDecisions(m.body).trim();
  }

  /**
   * A member tapped one of a card's options on the home page: their pick, as if tapped in the project.
   * Only an option's label, never their own words (those are written in the thread). Callable over RPC.
   */
  async pickFromHome(userId: string, input: { messageId: string; card: number; label: string }): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.isArchived()) return { ok: false, error: ARCHIVED_MESSAGE };
    const target = this.getMessage(input.messageId);
    if (!target || target.authorKind !== "agent") return { ok: false, error: "That card is gone." };
    if (target.threadId && !this.getThread(target.threadId)) return { ok: false, error: "That card is gone." };
    const decision = decisionsIn(target.body)[input.card];
    const option = decision?.options.find((o) => o.label.trim().toLocaleLowerCase() === input.label.trim().toLocaleLowerCase());
    if (!decision || !option) return { ok: false, error: "That is not one of the card's options." };
    const after = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id IS ${target.threadId} AND seq > ${target.seq} ORDER BY seq`.map((r) =>
      this.toMessage(r),
    );
    // A card Myrel acts on itself cannot be answered twice; an agent's own question can change its answer.
    const answered = decisionState([target, ...after]).answers.get(target.id)?.[input.card] !== undefined;
    if (answered && !decision.fromAgent) return { ok: false, error: "That card was answered already." };
    const pick = this.checkedPick({ messageId: target.id, card: input.card }, target.threadId, option.label);
    if (!pick) return { ok: false, error: "That card cannot be answered from here." };
    const message = this.sendMessage({ threadId: target.threadId, authorKind: "user", authorId: userId, body: option.label, pick });
    if (message.threadId) await this.threadMessageArrived(message, userId);
    else {
      await this.goalCardAnswered(message, userId);
      await this.notifyCoordinator({ kind: "message", messageId: message.id });
    }
    return { ok: true };
  }

  /**
   * A member sent their home coordinator's forward card to this project: their own message in the
   * project chat, marked as sent from home, which the coordinator takes like any other. Callable over RPC.
   */
  async forwardFromHome(userId: string, body: string): Promise<Message> {
    const sent = await this.postFromHome(userId, body, null);
    if ("error" in sent) throw new Error(sent.error);
    return sent.message;
  }

  /**
   * A member's message from their home page, tagged with this project (threadId null: the project chat)
   * or one of its threads: theirs, marked as sent from home, taken like any other there. A finished
   * thread picks up again. `paths` are files already in the project, sent with it. The first answer to
   * it goes back to their home chat (answerHome), unless `relay` is false (written from a thread's quick
   * window, which is not in the home chat). An error when the thread or a file is gone. Callable over RPC.
   */
  async postFromHome(
    userId: string,
    body: string,
    threadId: string | null,
    paths: string[] = [],
    relay = true,
  ): Promise<{ message: Message; threadTitle: string | null } | { error: string }> {
    if (this.isArchived()) return { error: ARCHIVED_MESSAGE };
    const thread = threadId ? this.getThread(threadId) : null;
    if (threadId && !thread) return { error: "That thread is gone." };
    let attachments: Attachment[];
    try {
      attachments = this.knowledge.attachmentsFor(paths);
    } catch (err) {
      return { error: (err as Error).message };
    }
    const message = this.sendMessage({ threadId, authorKind: "user", authorId: userId, body, attachments, via: "home" });
    // Kept before the agent wakes, so its answer cannot come first.
    if (relay) {
      const waits = this.homeWaits().filter((w) => !(w.userId === userId && w.threadId === threadId));
      waits.push({ userId, threadId, afterSeq: message.seq, at: message.createdAt, messageId: message.id });
      this.ctx.storage.kv.put(HOME_WAITS_KEY, waits.slice(-HOME_WAITS_MAX));
    }
    if (threadId) await this.threadMessageArrived(message, userId);
    else {
      await this.goalCardAnswered(message, userId);
      await this.notifyCoordinator({ kind: "message", messageId: message.id });
    }
    return { message, threadTitle: thread?.title ?? null };
  }

  /** The messages in a coordinator turn's inbox that people sent from their home pages. */
  private homeAsks(inbox: InboxItem[]): string[] {
    return inbox.flatMap((i) => (i.kind === "message" && this.getMessage(i.messageId)?.via === "home" ? [i.messageId] : []));
  }

  private homeLinks(): HomeLink[] {
    const cutoff = Date.now() - HOME_WAIT_MS;
    return (this.ctx.storage.kv.get<HomeLink[]>(HOME_LINKS_KEY) ?? []).filter((l) => Date.parse(l.at) > cutoff);
  }

  private linkHomeAsks(messageIds: string[], threadId: string) {
    if (messageIds.length === 0) return;
    const at = new Date().toISOString();
    const links = this.homeLinks().filter((l) => !(l.threadId === threadId && messageIds.includes(l.messageId)));
    links.push(...messageIds.map((messageId) => ({ messageId, threadId, at })));
    this.ctx.storage.kv.put(HOME_LINKS_KEY, links.slice(-HOME_LINKS_MAX));
  }

  /**
   * Where messages a person sent from home are here, for their status cards: whether the coordinator
   * has taken one yet, and the threads it led to (the one they tagged, one the coordinator opened on it,
   * ones it passed it on to) with how each is doing. Only that person's own messages. Callable over RPC.
   */
  async homeTracks(userId: string, messageIds: string[]): Promise<Record<string, HomeTrack>> {
    const out: Record<string, HomeTrack> = {};
    const links = this.homeLinks();
    const waits = this.homeWaits();
    const found: { messageId: string; message: Message; threads: { thread: Thread; how: HomeTrackThread["how"] }[] }[] = [];
    for (const messageId of messageIds.slice(0, 50)) {
      const message = this.getMessage(messageId);
      if (!message || message.authorKind !== "user" || message.authorId !== userId) continue;
      const threads: { thread: Thread; how: HomeTrackThread["how"] }[] = [];
      const add = (thread: Thread | null, how: HomeTrackThread["how"]) => {
        if (thread && !threads.some((t) => t.thread.id === thread.id)) threads.push({ thread, how });
      };
      if (message.threadId) add(this.getThread(message.threadId), "tagged");
      else {
        for (const t of this.listThreads()) if (t.rootMessageId === messageId) add(t, "started");
        for (const l of links) if (l.messageId === messageId) add(this.getThread(l.threadId), "forwarded");
      }
      found.push({ messageId, message, threads });
    }
    const threadIds = [...new Set(found.flatMap((f) => f.threads.map((t) => t.thread.id)))];
    const prs = new Map<string, number>();
    if (threadIds.length > 0) {
      const rows = await createDb(this.env.DB)
        .select({ threadId: schema.pullRequests.threadId, number: schema.pullRequests.number })
        .from(schema.pullRequests)
        .where(and(eq(schema.pullRequests.projectId, this.name), inArray(schema.pullRequests.threadId, threadIds)))
        .orderBy(desc(schema.pullRequests.number));
      for (const r of rows) if (!prs.has(r.threadId)) prs.set(r.threadId, r.number);
    }
    const now = Date.now();
    for (const { messageId, message, threads } of found) {
      const coordinator = message.threadId ? "done" : this.inboxState(messageId);
      const tracked = threads.map(({ thread, how }) => this.trackThread(thread, how, prs.get(thread.id) ?? null));
      // Answered: its wait for an answer is gone (answerHome took it), or never was (an older message).
      const answered = !waits.some((w) => w.userId === userId && w.afterSeq === message.seq);
      const settled = coordinator === "done" && (tracked.length > 0 ? tracked.every((t) => t.state === "done") : answered);
      out[messageId] = { coordinator, threads: tracked, final: settled || now - Date.parse(message.createdAt) > HOME_WAIT_MS };
    }
    return out;
  }

  /** Whether the coordinator is still to take a project-chat message, is at it, or is done with it. */
  private inboxState(messageId: string): HomeTrack["coordinator"] {
    const [row] = this.sql<{ id: number }>`
      SELECT id FROM coordinator_inbox WHERE kind = 'message' AND json_extract(payload, '$.messageId') = ${messageId} ORDER BY id LIMIT 1`;
    if (!row) return "done";
    return row.id <= this.coordinatorTaken ? "working" : "queued";
  }

  private trackThread(thread: Thread, how: HomeTrackThread["how"], pullRequest: number | null): HomeTrackThread {
    const cards = this.threadSummary(thread.id).waiting;
    const waits = !thread.resolved && threadWaitsOnPerson({ status: thread.status, needs: thread.needs, resolved: false, waiting: cards });
    const state: HomeTrackThread["state"] = thread.resolved
      ? "done"
      : waits
        ? thread.status === "failed"
          ? "failed"
          : "waiting"
        : this.active.has(thread.id)
          ? "working"
          : thread.status === "working"
            ? "queued"
            : "done";
    const { step, progress } = state === "working" && thread.statusText ? checklistStep(thread.statusText) : { step: null, progress: null };
    return {
      id: thread.id,
      title: thread.title.slice(0, 120),
      how,
      state,
      needs: thread.needs ?? null,
      cards,
      step: step?.slice(0, 80) ?? null,
      progress,
      pullRequest,
    };
  }

  private homeWaits(): HomeWait[] {
    const cutoff = Date.now() - HOME_WAIT_MS;
    return (this.ctx.storage.kv.get<HomeWait[]>(HOME_WAITS_KEY) ?? []).filter((w) => Date.parse(w.at) > cutoff);
  }

  /**
   * An agent wrote: when it is the coordinator in the project chat, or the thread's agent in a thread,
   * after a message someone sent from home there, its text goes to their home chat. Once per message
   * sent; plan updates and lines copied between chat and threads do not count.
   */
  private answerHome(message: Message) {
    const stored = this.ctx.storage.kv.get<HomeWait[]>(HOME_WAITS_KEY);
    if (!stored?.length) return;
    const answerer = message.threadId ? THREAD_AGENT_ID : COORDINATOR_ID;
    if (message.authorId !== answerer || message.relay || isPlanMessage(message.body)) return;
    const text = clip(plainBody(message.body), MAX_HOME_RELAY) || decisionsIn(message.body).map((d) => d.question).join("\n");
    if (!text.trim()) return;
    const waits = this.homeWaits();
    const due = waits.filter((w) => w.threadId === message.threadId && message.seq > w.afterSeq);
    if (due.length === 0) return;
    this.ctx.storage.kv.put(HOME_WAITS_KEY, waits.filter((w) => !due.includes(w)));
    const threadTitle = message.threadId ? (this.getThread(message.threadId)?.title ?? null) : null;
    // The home coordinator of the project's scope: the person's own, or the one of its organization.
    const organization = projectOrganization(this.env, this.name);
    for (const w of due) {
      this.ctx.waitUntil(
        organization
          .then((org) => getAgentByName(this.env.HOME_AGENT, homeAgentName(w.userId, org)))
          .then((home) =>
            home.relayFromProject({ projectId: this.name, threadId: message.threadId, threadTitle, messageId: message.id, text, ...(w.messageId && { sentId: w.messageId }) }),
          )
          .catch((err) => reportError(this.env, "agent", "home relay", err)),
      );
    }
  }

  private homeLine(m: Message, names: Record<string, string>, max: number): HomeChatLine {
    const author =
      m.authorKind === "user" ? (names[m.authorId] ?? "A member") : m.authorKind === "system" ? "Myrel" : m.threadId ? "Thread agent" : "Coordinator";
    const text = clip(plainBody(m.body), max) || (decisionsIn(m.body).length ? "(asked people on a card)" : "");
    return { author, kind: m.authorKind, text, createdAt: m.createdAt };
  }

  /** A person's message in a thread: a finished thread picks up again, and its agent wakes. */
  private async threadMessageArrived(message: Message, userId: string) {
    const threadId = message.threadId!;
    const reopened = !!this.getThread(threadId)?.resolved;
    if (reopened) this.updateThread(threadId, { resolved: false, status: "working" });
    await this.wakeThread(threadId, {
      kind: "message",
      messageId: message.id,
      body: message.body,
      authorId: userId,
      seq: message.seq,
      reopened,
      ...(message.pick && { pick: message.pick }),
    });
  }

  /** Messages with seq > afterSeq, oldest first. Callable over RPC. */
  getMessagesAfter(afterSeq: number, limit = SYNC_PAGE_SIZE): { messages: Message[]; hasMore: boolean } {
    const rows = this.sql<MessageRow>`
      SELECT * FROM messages WHERE seq > ${afterSeq} ORDER BY seq LIMIT ${limit + 1}`;
    return { messages: rows.slice(0, limit).map((r) => this.toMessage(r)), hasMore: rows.length > limit };
  }

  /**
   * One page of a conversation (null: the project chat), oldest first, ending just before `beforeSeq`
   * (null: at its newest message). A thread's oldest page also carries the message it opened from.
   * Callable over RPC.
   */
  getConversationPage(threadId: string | null, beforeSeq: number | null, limit = CONVERSATION_PAGE_SIZE, sinceSeq?: number): ConversationPage {
    const before = beforeSeq ?? Number.MAX_SAFE_INTEGER;
    // `since`: every message from that seq on (up to RANGE_PAGE_SIZE), for a jump to an older message,
    // with a few before it so the message jumped to does not open at the very top.
    if (sinceSeq !== undefined) {
      const [above] =
        threadId === null
          ? this.sql<{ seq: number }>`SELECT seq FROM messages WHERE thread_id IS NULL AND seq < ${sinceSeq} ORDER BY seq DESC LIMIT 1 OFFSET ${RANGE_CONTEXT - 1}`
          : this.sql<{ seq: number }>`SELECT seq FROM messages WHERE thread_id = ${threadId} AND seq < ${sinceSeq} ORDER BY seq DESC LIMIT 1 OFFSET ${RANGE_CONTEXT - 1}`;
      sinceSeq = above?.seq ?? 1;
      const [row] =
        threadId === null
          ? this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages WHERE thread_id IS NULL AND seq >= ${sinceSeq} AND seq < ${before}`
          : this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages WHERE thread_id = ${threadId} AND seq >= ${sinceSeq} AND seq < ${before}`;
      limit = Math.min(RANGE_PAGE_SIZE, Math.max(limit, row?.n ?? 0));
    }
    const rows =
      threadId === null
        ? this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id IS NULL AND seq < ${before} ORDER BY seq DESC LIMIT ${limit + 1}`
        : this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} AND seq < ${before} ORDER BY seq DESC LIMIT ${limit + 1}`;
    const hasEarlier = rows.length > limit;
    const messages = rows.slice(0, limit).reverse().map((r) => this.toMessage(r));
    const rootId = threadId && !hasEarlier ? this.getThread(threadId)?.rootMessageId : undefined;
    const root = rootId ? this.getMessage(rootId) : null;
    return { messages, hasEarlier, reactions: this.reactionsFor(messages.map((m) => m.id)), ...(root && { root }) };
  }

  /** A conversation's messages as the strip and search read them, oldest first; bodies cut at `cut` characters. */
  private findable(threadId: string | null, cut?: number) {
    type Row = { id: string; seq: number; author_kind: string; author_id: string; body: string; length: number; created_at: string; pick: string | null };
    const rows = cut
      ? threadId === null
        ? this.sql<Row>`SELECT id, seq, author_kind, author_id, substr(body, 1, ${cut}) AS body, length(body) AS length, created_at, pick FROM messages WHERE thread_id IS NULL ORDER BY seq`
        : this.sql<Row>`SELECT id, seq, author_kind, author_id, substr(body, 1, ${cut}) AS body, length(body) AS length, created_at, pick FROM messages WHERE thread_id = ${threadId} ORDER BY seq`
      : threadId === null
        ? this.sql<Row>`SELECT id, seq, author_kind, author_id, body, length(body) AS length, created_at, pick FROM messages WHERE thread_id IS NULL ORDER BY seq`
        : this.sql<Row>`SELECT id, seq, author_kind, author_id, body, length(body) AS length, created_at, pick FROM messages WHERE thread_id = ${threadId} ORDER BY seq`;
    return rows.map((r) => ({
      id: r.id,
      seq: r.seq,
      authorKind: r.author_kind,
      authorId: r.author_id,
      body: r.body,
      length: r.length,
      createdAt: r.created_at,
      pick: r.pick ?? undefined,
    }));
  }

  /** The strip beside a conversation (null: the project chat): its people's messages. Callable over RPC. */
  conversationOutline(threadId: string | null): ConversationOutline {
    // The start of each message is all the strip shows; a long code block first still leaves enough.
    const messages = this.findable(threadId, 1200);
    // Only the part the strip draws goes out: a long conversation would send thousands of points.
    const { entries, older } = railEntries(buildOutline(messages, new Map(messages.map((m) => [m.id, m.length]))));
    return { entries, lastSeq: messages.at(-1)?.seq ?? 0, older };
  }

  /** The messages of a conversation (null: the project chat) where `query` occurs. Callable over RPC. */
  searchConversation(threadId: string | null, query: string): ConversationSearch {
    const messages = this.findable(threadId);
    const hits = searchMessages(messages, query);
    return {
      hits: hits.slice(-SEARCH_MAX_HITS),
      truncated: hits.length > SEARCH_MAX_HITS,
      lastSeq: messages.at(-1)?.seq ?? 0,
    };
  }

  /** A thread's messages that carry a stats line, for its usage breakdown. Callable over RPC. */
  threadStatsMessages(threadId: string): Message[] {
    return this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} AND stats IS NOT NULL ORDER BY seq`.map((r) =>
      this.toMessage(r),
    );
  }

  private countMessagesAfter(seq: number): number {
    const [row] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages WHERE seq > ${seq}`;
    return row?.n ?? 0;
  }

  /** The id of a thread's newest message, or null when it has none. Callable over RPC. */
  lastThreadMessageId(threadId: string): string | null {
    const [row] = this.sql<{ id: string }>`SELECT id FROM messages WHERE thread_id = ${threadId} ORDER BY seq DESC LIMIT 1`;
    return row?.id ?? null;
  }

  /** The id of a person's newest message in a thread, or null when they wrote none there. Callable over RPC. */
  lastMessageBy(threadId: string, authorId: string): string | null {
    const [row] = this.sql<{ id: string }>`SELECT id FROM messages WHERE thread_id = ${threadId} AND author_kind = 'user' AND author_id = ${authorId} ORDER BY seq DESC LIMIT 1`;
    return row?.id ?? null;
  }

  /** Records that a message started a research; false when one did already. Callable over RPC. */
  claimResearchApproval(messageId: string): boolean {
    if (this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM research_approvals WHERE message_id = ${messageId}`[0]!.n) return false;
    this.sql`INSERT INTO research_approvals (message_id, at) VALUES (${messageId}, ${new Date().toISOString()})`;
    return true;
  }

  getMessage(id: string): Message | null {
    const [row] = this.sql<MessageRow>`SELECT * FROM messages WHERE id = ${id}`;
    return row ? this.toMessage(row) : null;
  }

  /**
   * The pick a person's tap names, checked and filled in (its question; whether the reply is their own
   * words; the answer it replaces), when it is a card of an agent message in the same conversation
   * and `reply` is one of its options. An agent's own question (Decision.fromAgent) also takes the
   * person's own words, and a new answer after an earlier one. Otherwise null, and the tap is sent
   * as a plain message.
   */
  private checkedPick(pick: DecisionPick, threadId: string | null, reply: string): DecisionPick | null {
    const target = this.getMessage(pick.messageId);
    if (!target || target.authorKind !== "agent" || target.threadId !== threadId) return null;
    const card = decisionsIn(target.body)[pick.card];
    if (!card) return null;
    const key = reply.trim().toLocaleLowerCase();
    const own = !card.options.some((o) => o.label.trim().toLocaleLowerCase() === key);
    if (own && (!card.fromAgent || !reply.trim() || reply.length > MAX_OWN_ANSWER)) return null;
    const checked: DecisionPick = { messageId: pick.messageId, card: pick.card, question: card.question, ...(own && { own: true }) };
    if (!card.fromAgent) return checked;
    const after = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id IS ${threadId} AND seq > ${target.seq} ORDER BY seq`.map((r) => this.toMessage(r));
    const was = decisionState([target, ...after]).answers.get(target.id)?.[pick.card];
    return was === undefined ? checked : { ...checked, was: (was ?? "").slice(0, MAX_OWN_ANSWER) };
  }

  /**
   * The threads whose sign-in card still asks for this connector (see closeSignInCards), among the
   * project's newest SIGN_IN_CARD_SCAN messages: an older card closes when its thread next works
   * (ThreadAgent.settleSignedIn at turn start). Callable over RPC.
   */
  threadsAskingSignIn(connectorId: string): string[] {
    const offer = JSON.stringify(`${CONNECTOR_OFFER_PREFIX}${connectorId}`);
    const rows = this.sql<{ thread_id: string; body: string }>`SELECT thread_id, body FROM messages
      WHERE seq > (SELECT COALESCE(MAX(seq), 0) FROM messages) - ${SIGN_IN_CARD_SCAN}
        AND thread_id IS NOT NULL AND author_kind = 'agent' AND instr(body, ${offer}) > 0`;
    const asking = rows.filter((r) => {
      const card = parseConnectorSuggestion(r.body);
      return card?.signIn && card.state === "open";
    });
    return [...new Set(asking.map((r) => r.thread_id))];
  }

  /** Replaces a message's body and tells every client. Callable over RPC. */
  editMessage(id: string, body: string): Message | null {
    this.sql`UPDATE messages SET body = ${body} WHERE id = ${id}`;
    const message = this.getMessage(id);
    if (message) this.emit({ type: "message.updated", message });
    this.threadMessageChanged(message?.threadId ?? null);
    return message;
  }

  /**
   * A person changes the text of their own message. In the project chat the coordinator looks at it
   * (and marks it seen); in a thread the thread's agent wakes to it. Returns why it was refused, or null.
   */
  private async editOwnMessage(id: string, userId: string, body: string): Promise<string | null> {
    const current = this.getMessage(id);
    if (!current || current.authorKind !== "user" || current.authorId !== userId) return "You can only edit your own messages.";
    if (!body && !current.attachments?.length) return "Write something, or keep the old text.";
    if (body === current.body) return null;
    const editedAt = new Date().toISOString();
    this.sql`UPDATE messages SET body = ${body}, edited_at = ${editedAt} WHERE id = ${id}`;
    const message = this.getMessage(id)!;
    this.emit({ type: "message.updated", message });
    this.threadMessageChanged(message.threadId);
    if (message.threadId) {
      // A finished thread is not woken for a changed word; its agent sees the edit when it works again.
      const thread = this.getThread(message.threadId);
      if (!thread || thread.resolved) return null;
      await this.wakeThread(message.threadId, { kind: "message", messageId: id, edited: true });
    } else {
      await this.notifyCoordinator({ kind: "edited", messageId: id });
    }
    return null;
  }

  /** Replaces what an agent message's stats line says, e.g. with usage reported after it was sent. Callable over RPC. */
  setMessageStats(id: string, stats: MessageStats): Message | null {
    const before = this.getMessage(id);
    this.sql`UPDATE messages SET stats = ${JSON.stringify(stats)} WHERE id = ${id}`;
    const message = this.getMessage(id);
    if (message) this.countForGoal(message.threadId, stats, before?.stats);
    if (message) this.emit({ type: "message.updated", message });
    this.threadMessageChanged(message?.threadId ?? null);
    return message;
  }

  // ---- Thread summaries ----------------------------------------------------

  /** What a thread's messages add up to (replies, usage, its plan card), so clients need not hold them all. */
  private threadSummary(threadId: string): ThreadSummary {
    let summary = this.summaries.get(threadId);
    if (!summary) {
      const rows = this.sql<Pick<MessageRow, "id" | "author_kind" | "body" | "stats" | "attachments" | "pick">>`
        SELECT id, author_kind, body, stats, attachments, pick FROM messages WHERE thread_id = ${threadId} ORDER BY seq`;
      summary = summarizeThread(
        rows.map((r) => ({
          id: r.id,
          threadId,
          authorKind: r.author_kind,
          body: r.body,
          stats: r.stats ? (JSON.parse(r.stats) as MessageStats) : undefined,
          attachments: r.attachments ? (JSON.parse(r.attachments) as Attachment[]) : undefined,
          pick: r.pick ? (JSON.parse(r.pick) as DecisionPick) : undefined,
        })),
      );
      this.summaries.set(threadId, summary);
    }
    return summary;
  }

  /** A new message in a thread adds to its summary, and clients get the thread with it. */
  private threadMessageAdded(message: Message) {
    const threadId = message.threadId!;
    // A person's message may answer a card, and an agent's may bring one: the cards are counted again.
    const cards = touchesCards(message);
    if (cards) {
      this.summaries.delete(threadId);
      this.cardRefs.delete(threadId);
    }
    const current = this.summaries.get(threadId);
    if (current) {
      const added = summarizeThread([message]);
      const usage =
        current.usage && added.usage
          ? {
              tokens: current.usage.tokens + added.usage.tokens,
              durationMs: current.usage.durationMs + added.usage.durationMs,
              costMicros:
                current.usage.costMicros === null || added.usage.costMicros === null ? null : current.usage.costMicros + added.usage.costMicros,
            }
          : (current.usage ?? added.usage);
      this.summaries.set(threadId, {
        replies: current.replies + added.replies,
        usage,
        planMessageId: added.planMessageId ?? current.planMessageId,
        waiting: current.waiting,
      });
    }
    const thread = this.getThread(threadId);
    if (thread) this.emit({ type: "thread.updated", thread });
    // Also when as many cards wait as before: one question of several answered, or one card in another's place.
    if (cards) this.syncActivity();
  }

  /** A message in a thread changed (its text or stats): the summary is added up again, and clients hear when it moved. */
  private threadMessageChanged(threadId: string | null) {
    const asked = JSON.stringify(this.cardRefs.get(threadId ?? ""));
    this.cardRefs.delete(threadId ?? "");
    if (!threadId) {
      // A card of the project chat closed on the server's side (a goal's).
      if (JSON.stringify(this.openCardRefs(null)) !== asked) this.syncActivity();
      return;
    }
    const before = this.summaries.get(threadId);
    this.summaries.delete(threadId);
    const thread = this.getThread(threadId);
    if (thread && JSON.stringify(thread.summary) !== JSON.stringify(before)) this.emit({ type: "thread.updated", thread });
    // A card answered on the server's side (a permission, a connector) stops waiting.
    if (thread && (thread.summary?.waiting !== before?.waiting || JSON.stringify(this.openCardRefs(threadId)) !== (asked ?? "[]"))) this.syncActivity();
  }

  addReaction(reaction: Reaction): void {
    this.sql`INSERT OR IGNORE INTO reactions (message_id, emoji, author_kind, author_id)
      VALUES (${reaction.messageId}, ${reaction.emoji}, ${reaction.authorKind}, ${reaction.authorId})`;
    this.emit({ type: "reaction.added", reaction });
  }

  private reactionsFor(messageIds: string[]): Reaction[] {
    if (messageIds.length === 0) return [];
    const ids = new Set(messageIds);
    // Reactions are rare; filtering in memory avoids building a dynamic IN list.
    return this.sql<{ message_id: string; emoji: string; author_kind: AuthorKind; author_id: string }>`
      SELECT * FROM reactions`
      .filter((r) => ids.has(r.message_id))
      .map((r) => ({ messageId: r.message_id, emoji: r.emoji, authorKind: r.author_kind, authorId: r.author_id }));
  }

  /**
   * Of the CLIs a person offered, in their order and once each, those installed on the project
   * folder's computer, and none unless that computer is theirs: a turn only runs there for its owner.
   */
  /**
   * The CLIs `userId` may pick for a thread out of `wanted`. A thread they start runs in the cloud
   * when the project always works there, has no local folder, or works on someone else's computer:
   * then any member picks among the cloud CLIs (CloudCli), which run in the thread's sandbox with
   * the project's model. Otherwise only the computer's owner picks, among the CLIs installed there.
   * `localOnly`: a pick that only means something on the computer (its model and effort).
   * `runnerId`: the computer the thread was set to (CLOUD_RUNNER: the cloud); else the person's own
   * among the project's, if any.
   */
  private async offeredClis(userId: string, wanted: CliId[], localOnly = false, runnerId?: string): Promise<CliId[]> {
    if (runnerId === CLOUD_RUNNER) return localOnly ? [] : [...new Set(wanted)].filter((c) => CloudCli.safeParse(c).success);
    const computer = await workspaceClis(this.env, this.name, runnerId ? { runnerId } : { ownerId: userId });
    if (!localOnly) {
      const [row] = await createDb(this.env.DB).select({ taskTarget: schema.projects.taskTarget }).from(schema.projects).where(eq(schema.projects.id, this.name));
      const target = TaskTarget.catch("auto").parse(row?.taskTarget);
      if (target === "cloud" || !computer || (target === "auto" && computer.ownerId !== userId)) {
        return [...new Set(wanted)].filter((c) => CloudCli.safeParse(c).success);
      }
    }
    if (!computer || computer.ownerId !== userId) return [];
    const installed = new Set(computer.clis.map((c) => c.id));
    return [...new Set(wanted)].filter((c) => installed.has(c));
  }

  // ---- Threads -----------------------------------------------------------

  /** Opens a thread under a project-chat message. Callable over RPC. */
  createThread(
    rootMessageId: string,
    title: string,
    ackMessageId: string | null = null,
    id = createId("thread"),
    cli: ThreadCli | null = null,
    runner: ThreadRunner | null = null,
    parentId: string | null = null,
  ): Thread {
    const now = new Date().toISOString();
    this.sql`INSERT INTO threads (id, root_message_id, ack_message_id, title, status, status_text, resolved, label, cli, runner, parent_id, created_at, updated_at)
      VALUES (${id}, ${rootMessageId}, ${ackMessageId}, ${title}, ${"working"}, ${null}, 0, ${null}, ${cli ? JSON.stringify(cli) : null}, ${runner ? JSON.stringify(runner) : null}, ${parentId}, ${now}, ${now})`;
    const thread = this.getThread(id)!;
    this.emit({ type: "thread.updated", thread });
    this.syncActivity();
    return thread;
  }

  /** A card of suggested threads that still takes answers, or null. Only cards an agent posted count. */
  private suggestedCard(messageId: string): { message: Message; card: ThreadSuggestions } | null {
    const message = this.getMessage(messageId);
    const card = message?.authorKind === "agent" ? parseThreadSuggestions(message.body) : null;
    return message && card?.state === "open" ? { message, card } : null;
  }

  /** Marks one thread of a card as started, so nobody starts it twice. */
  private suggestionStarted(messageId: string, index: number, threadId: string) {
    const found = this.suggestedCard(messageId);
    if (!found) return;
    const threads = found.card.threads.map((s, i) => (i === index ? { ...s, threadId } : s));
    this.editMessage(messageId, formatThreadSuggestions({ ...found.card, threads }));
  }

  /**
   * A person starts threads from a card of suggested ones: each becomes their own message in the project
   * chat with its thread under it, working for them. One already started keeps its thread, so a second
   * tap starts nothing. Returns the threads in the order asked, or null when the card takes no answers.
   * Callable over RPC.
   */
  async startSuggested(messageId: string, userId: string, picks: number[]): Promise<string[] | null> {
    const found = this.suggestedCard(messageId);
    if (!found || picks.some((i) => !found.card.threads[i])) return null;
    const source = found.message.threadId ? this.markedThreads().get(found.message.threadId) : undefined;
    const started: { id: string; brief: string }[] = [];
    // Created and written on the card before anything is awaited: another tap meanwhile finds them started.
    const threadIds = [...new Set(picks)].map((i) => {
      const { title, brief, threadId } = found.card.threads[i]!;
      if (threadId) return threadId;
      const root = this.sendMessage({ threadId: null, authorKind: "user", authorId: userId, body: `${title}\n\n${brief}` });
      const thread = this.createThread(root.id, title);
      this.suggestionStarted(messageId, i, thread.id);
      started.push({ id: thread.id, brief });
      return thread.id;
    });
    await Promise.all(
      started.map(async ({ id, brief }) => {
        const agent = await getAgentByName(this.env.THREAD_AGENT, id);
        await agent.start({ projectId: this.name, threadId: id, brief, actor: userId });
        // A thread that read outside text wrote this brief, so the new one is as careful as it is.
        if (source) await agent.markExternal(source);
      }),
    );
    return threadIds;
  }

  /** A person says not now to what a card still suggests. False when it takes no answers. Callable over RPC. */
  dismissSuggested(messageId: string): boolean {
    const found = this.suggestedCard(messageId);
    if (!found) return false;
    this.editMessage(messageId, formatThreadSuggestions({ ...found.card, state: "dismissed" }));
    return true;
  }

  /**
   * Opens a thread that continues one of the person's own Claude Code sessions, as their ask: on that
   * computer, with Claude Code and its own login, whose session it is. Callable over RPC.
   */
  async importSession(
    userId: string,
    input: { runnerId: string; sessionId: string; folder: string; title?: string; note?: string; language: "en" | "tr" },
  ): Promise<string> {
    const { title, body } = importAsk(input);
    const root = this.sendMessage({ threadId: null, authorKind: "user", authorId: userId, body });
    const cli: ThreadCli = { id: "claude", options: ["claude"], by: "person", reason: null, account: OWN_ACCOUNT };
    const thread = this.createThread(root.id, title, null, createId("thread"), cli, { id: input.runnerId, by: "person", reason: null });
    const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
    await agent.start({
      projectId: this.name,
      threadId: thread.id,
      brief: importBrief(input.folder),
      actor: userId,
      session: { id: input.sessionId, runnerId: input.runnerId },
    });
    return thread.id;
  }

  // ---- Getting to know the project (protocol tour.ts) ---------------------

  /** Whether the offer still stands: nobody answered it, and there are no instructions or notes yet. Callable over RPC. */
  tourOpen(): boolean {
    return !this.ctx.storage.kv.get<TourAnswer>(TOUR_KEY) && !this.getInstructions().text.trim() && !this.listMemory().length;
  }

  /**
   * Opens the thread that reads the project, as the person's own ask. Another tap gets the same thread;
   * null once someone said not now. Callable over RPC.
   */
  async startTour(userId: string, language: "en" | "tr"): Promise<string | null> {
    const answered = this.ctx.storage.kv.get<TourAnswer>(TOUR_KEY);
    if (answered) return answered.state === "started" ? answered.threadId : null;
    const { title, body } = TOUR_ASK[language];
    // Created and kept before anything is awaited: another tap meanwhile finds it started.
    const root = this.sendMessage({ threadId: null, authorKind: "user", authorId: userId, body });
    const thread = this.createThread(root.id, title);
    this.ctx.storage.kv.put(TOUR_KEY, { state: "started", threadId: thread.id } satisfies TourAnswer);
    const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
    await agent.start({ projectId: this.name, threadId: thread.id, brief: TOUR_BRIEF, actor: userId, tour: true });
    return thread.id;
  }

  /** Not now: the project is not offered it again. Callable over RPC. */
  dismissTour(): void {
    if (!this.ctx.storage.kv.get<TourAnswer>(TOUR_KEY)) this.ctx.storage.kv.put(TOUR_KEY, { state: "dismissed" } satisfies TourAnswer);
  }

  getThread(id: string): Thread | null {
    const [row] = this.sql<ThreadRow>`SELECT * FROM threads WHERE id = ${id}`;
    return row ? this.toThread(row) : null;
  }

  /** A thread's research as it stands now, kept for the project's list. Callable over RPC. */
  recordResearch(research: Omit<ResearchSummary, "threadTitle">): void {
    this.sql`INSERT INTO researches (id, thread_id, started_at, data)
      VALUES (${research.id}, ${research.threadId}, ${research.startedAt}, ${JSON.stringify(research)})
      ON CONFLICT(id) DO UPDATE SET data = excluded.data`;
  }

  /** One research of the list, or null. */
  getResearch(id: string): ResearchSummary | null {
    return this.listResearch().find((r) => r.id === id) ?? null;
  }

  /** The project's researches, newest first, each with its thread's title. */
  listResearch(): ResearchSummary[] {
    const titles = new Map(this.sql<{ id: string; title: string }>`SELECT id, title FROM threads`.map((t) => [t.id, t.title]));
    return this.sql<{ data: string }>`SELECT data FROM researches ORDER BY started_at DESC LIMIT 200`.flatMap((row) => {
      const parsed = ResearchSummary.safeParse({ threadTitle: "", ...(JSON.parse(row.data) as object) });
      if (!parsed.success) return [];
      return [{ ...parsed.data, threadTitle: titles.get(parsed.data.threadId) ?? "" }];
    });
  }

  /**
   * What each open thread's turn really does now, asked from the thread itself: its "working" status
   * also stays on between turns while it waits on the coordinator, and the activity map is lost when
   * this object is evicted. A thread that does not answer is left out (not known).
   */
  private async threadTurns(threads: Thread[]): Promise<Record<string, TurnNow>> {
    const open = threads.filter((t) => !t.resolved && !t.closeReason);
    const turns = await Promise.all(
      open.map(async (t): Promise<[string, TurnNow] | null> => {
        try {
          const state = await (await getAgentByName(this.env.THREAD_AGENT, t.id)).turnState();
          // The activity line says what a turn due to start waits for (the shared folder, a computer).
          const label = state === "queued" ? this.active.get(t.id) : undefined;
          return [t.id, label ? { state, label } : { state }];
        } catch (err) {
          console.warn("thread turn state", t.id, err);
          return null;
        }
      }),
    );
    return Object.fromEntries(turns.filter((e) => e !== null));
  }

  listThreads(): Thread[] {
    return this.sql<ThreadRow>`SELECT * FROM threads ORDER BY created_at`.map((r) => this.toThread(r));
  }

  /**
   * `quiet`: housekeeping, not news. The thread keeps its last activity time, so it stays where it was
   * in the lists, and neither the coordinator nor memory upkeep hears of it finishing.
   */
  updateThread(id: string, patch: ThreadPatch, { quiet = false }: { quiet?: boolean } = {}): Thread | null {
    const current = this.getThread(id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: quiet ? current.updatedAt : new Date().toISOString() };
    // A close reason only describes a closed thread: reopening it, or resolving it the usual way, clears it.
    if (!next.resolved || (patch.resolved && patch.closeReason === undefined)) {
      next.closeReason = null;
      next.duplicateOf = null;
    }
    // Back at work or finished, the thread no longer waits on anyone.
    if (next.status === "working" || next.resolved) next.needs = null;
    // A new state (a turn starting, a stop, a resolve) ends the wait for a usage limit unless it says otherwise.
    if (next.resolved || (patch.status !== undefined && patch.resumesAt === undefined)) next.resumesAt = null;
    this.sql`UPDATE threads SET title = ${next.title}, status = ${next.status}, status_text = ${next.statusText}, needs = ${next.needs},
      resolved = ${next.resolved ? 1 : 0}, close_reason = ${next.closeReason}, duplicate_of = ${next.duplicateOf},
      label = ${next.label}, cli = ${next.cli ? JSON.stringify(next.cli) : null}, runner = ${next.runner ? JSON.stringify(next.runner) : null},
      model = ${next.model ? JSON.stringify(next.model) : null}, seen_seq = ${next.seenSeq},
      budget = ${next.budget ? JSON.stringify(next.budget) : null}, resumes_at = ${next.resumesAt}, updated_at = ${next.updatedAt} WHERE id = ${id}`;
    this.emit({ type: "thread.updated", thread: next });
    this.syncActivity();
    // Every way a thread finishes passes here (its agent, a person, its pull requests merging), and
    // some post nothing the coordinator watches; threads waiting on it only hear of it from the coordinator.
    if (!quiet && !current.resolved && next.resolved && !next.closeReason) {
      this.ctx.waitUntil(this.observeFinished(id));
      this.ctx.waitUntil(this.countForUpkeep(id).catch((err) => console.error("memory upkeep check failed", err)));
    }
    if (answered(next)) this.ctx.waitUntil(this.schedule(IDLE_SWEEP_SEC, "resolveIdleThreads", null, { idempotent: true }));
    return next;
  }

  /**
   * Schedule callback: resolves the threads that answered, ask nothing and have been quiet for
   * IDLE_RESOLVE_DAYS, with a line in each that says so. One with an open pull request or a routine still
   * to run stays open. Nobody is notified; writing in the thread opens it again.
   */
  async resolveIdleThreads(): Promise<void> {
    const now = Date.now();
    // An archived project stays as it was left; the looks go on for when it is brought back.
    const quiet = this.isArchived() ? [] : this.listThreads().filter((t) => answered(t) && quietLongEnough(t.updatedAt, this.lastMessageAt(t.id), now));
    let left = false;
    if (quiet.length > 0) {
      const open = new Set((await listPullRequests(this.env.DB, this.name)).filter((pr) => pr.state === "open").map((pr) => pr.threadId as string));
      for (const r of this.listRoutines()) if (r.target.kind === "thread" && !r.paused && r.nextRunAt) open.add(r.target.threadId);
      const due = quiet.filter((t) => !open.has(t.id));
      left = due.length > IDLE_SWEEP_MAX;
      for (const { id } of due.slice(0, IDLE_SWEEP_MAX)) {
        try {
          const language = await (await getAgentByName(this.env.THREAD_AGENT, id)).idleLanguage();
          // Someone may have written while the thread was asked.
          const thread = this.getThread(id);
          if (!language || !thread || !answered(thread) || !quietLongEnough(thread.updatedAt, this.lastMessageAt(id), now)) continue;
          this.updateThread(id, { status: "done", resolved: true }, { quiet: true });
          this.sendMessage({ threadId: id, authorKind: "system", authorId: SYSTEM_ID, body: idleResolvedMessage(language) });
        } catch (err) {
          console.warn("resolving an idle thread failed", id, err);
        }
      }
    }
    if (this.listThreads().some(answered)) {
      await this.schedule(left ? IDLE_SWEEP_SOON_SEC : IDLE_SWEEP_SEC, "resolveIdleThreads", null, { idempotent: false });
    }
  }

  private lastMessageAt(threadId: string): string | null {
    return this.sql<{ at: string | null }>`SELECT MAX(created_at) AS at FROM messages WHERE thread_id = ${threadId}`[0]?.at ?? null;
  }

  /**
   * Closes a thread that should not have been opened, without deleting anything: its running turn
   * stops, its routines pause, and the card reads closed with the reason. Writing in it reopens it.
   * The coordinator may only close a thread that has produced nothing a person could miss; anything
   * else is the person's call.
   */
  async closeThread(
    threadId: string,
    input: { reason: ThreadCloseReason; duplicateOf?: string; note?: string; by: "coordinator" | "person" },
  ): Promise<Thread> {
    const thread = this.getThread(threadId);
    if (!thread) throw new Error(`No thread ${threadId}.`);
    const original = input.duplicateOf ? this.getThread(input.duplicateOf) : null;
    if (input.duplicateOf && (!original || original.id === thread.id)) throw new Error(`No other thread ${input.duplicateOf}.`);
    if (input.by === "coordinator") {
      if (thread.resolved) throw new Error(`"${thread.title}" is already resolved; leave it.`);
      const kept = await this.closeBlockers(thread);
      if (kept.length) {
        throw new Error(
          `"${thread.title}" already has ${kept.join(", ")}, so only a person can close it. Leave it open; if it looks like a mistake, ask through message_thread so the thread puts it to the person.`,
        );
      }
    }
    for (const r of this.listRoutines()) {
      if (r.target.kind === "thread" && r.target.threadId === thread.id && !r.paused) this.updateRoutine(r.id, { paused: true });
    }
    const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
    await agent.close();
    const closed = this.updateThread(thread.id, {
      status: "done",
      resolved: true,
      closeReason: input.reason,
      duplicateOf: original?.id ?? null,
    })!;
    this.setActivity(thread.id, false);
    if (input.note) this.sendMessage({ threadId: thread.id, authorKind: "system", authorId: SYSTEM_ID, body: input.note });
    // A thread the coordinator stops mid-work had nothing to report, so it stays out of people's recent news.
    if (!thread.resolved && (input.by === "person" || thread.status !== "working")) await this.recordResolved(thread.id);
    return closed;
  }

  /**
   * A thread closed by hand has no closing turn, so its last notification would keep saying it replied,
   * and home's recent updates read the latest one. Nobody needs telling, so this adds only a quiet record.
   */
  private recordResolved(threadId: string): Promise<void> {
    return this.notifyThread(threadId, "done", "", { quiet: true });
  }

  /** What a thread made that closing it could hide from people: pull requests, artifacts, routines, their own messages. */
  private async closeBlockers(thread: Thread): Promise<string[]> {
    const kept: string[] = [];
    if ((await listPullRequests(this.env.DB, this.name, thread.id)).length) kept.push("a pull request");
    if (this.artifacts.list().some((a) => a.threadId === thread.id)) kept.push("an artifact");
    if (this.listRoutines().some((r) => r.target.kind === "thread" && r.target.threadId === thread.id)) kept.push("a routine");
    const [people] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages WHERE thread_id = ${thread.id} AND author_kind = 'user'`;
    if (people!.n > 0) kept.push("messages from people");
    return kept;
  }

  /**
   * A recent thread whose ask is the same as this message's: same person, same words, within
   * DUPLICATE_WINDOW_MS, not itself closed. Catches an ask sent again before its card showed up.
   */
  findDuplicateThread(messageId: string): Thread | null {
    const message = this.getMessage(messageId);
    if (!message || message.authorKind !== "user") return null;
    const words = sameAsk(message.body);
    if (!words) return null;
    const since = Date.parse(message.createdAt) - DUPLICATE_WINDOW_MS;
    return (
      this.listThreads().findLast((t) => {
        if (t.closeReason || t.rootMessageId === messageId || Date.parse(t.createdAt) < since) return false;
        const root = this.getMessage(t.rootMessageId);
        return root?.authorKind === "user" && root.authorId === message.authorId && sameAsk(root.body) === words;
      }) ?? null
    );
  }

  /** Everything a thread agent needs for one turn. Callable over RPC. */
  async getThreadContext(threadId: string): Promise<ThreadContext | null> {
    const thread = this.getThread(threadId);
    const root = thread && this.getMessage(thread.rootMessageId);
    if (!thread || !root) return null;
    const messages = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} ORDER BY seq`.map((r) =>
      this.toMessage(r),
    );
    const { projectName, names } = await this.directory();
    return {
      projectName,
      thread,
      root,
      messages,
      names,
      knowledge: this.knowledge.snapshot(),
      routines: this.listRoutines(),
      defaultTimezone: this.defaultTimezone(),
      archived: this.isArchived(),
    };
  }

  /**
   * A thread's messages after `seq`, and the earlier ones people edited after `editedAfter`, with the
   * members' names, for a running turn to take in. Callable over RPC.
   */
  async threadMessagesAfter(
    threadId: string,
    seq: number,
    editedAfter?: string,
  ): Promise<{ messages: Message[]; edited: Message[]; names: Record<string, string> }> {
    const messages = this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} AND seq > ${seq} ORDER BY seq`.map((r) =>
      this.toMessage(r),
    );
    const edited = editedAfter
      ? this.sql<MessageRow>`SELECT * FROM messages WHERE thread_id = ${threadId} AND seq <= ${seq} AND edited_at > ${editedAfter} ORDER BY seq`.map(
          (r) => this.toMessage(r),
        )
      : [];
    return { messages, edited, names: messages.length || edited.length ? (await this.directory()).names : {} };
  }

  /** This server's public address (for links and for the sandbox to call back), or null before anyone connected. Callable over RPC. */
  publicOrigin(): string | null {
    return this.env.BETTER_AUTH_URL?.replace(/\/$/, "") || (this.ctx.storage.kv.get<string>("origin") ?? null);
  }

  /** A thread's turn ended in a way people should hear about. Callable over RPC. */
  async notifyThread(threadId: string, kind: NotificationKind, text: string, options?: { quiet?: boolean }): Promise<void> {
    const thread = this.getThread(threadId);
    if (!thread) return;
    try {
      const { projectName } = await this.directory();
      const origin = this.publicOrigin();
      await deliverNotification(this.env, {
        projectId: this.name,
        projectName,
        threadId,
        kind,
        title: thread.title,
        body: excerpt(text),
        path: `/projects/${this.name}/threads/${threadId}`,
        origin,
        quiet: options?.quiet,
        involved: this.threadPeople(thread),
      });
    } catch (err) {
      this.ctx.waitUntil(reportError(this.env, "agent", "notification", err));
    }
  }

  /** A turn of the thread works for this person. Callable over RPC. */
  threadWorksFor(threadId: string, userId: string): void {
    this.sql`INSERT OR IGNORE INTO thread_people (thread_id, user_id) VALUES (${threadId}, ${userId})`;
  }

  /** The people a thread is about: who started it, wrote in it, or had a turn of it work for them. */
  private threadPeople(thread: Thread): string[] {
    return this.sql<{ id: string }>`
      SELECT author_id AS id FROM messages WHERE author_kind = 'user' AND (thread_id = ${thread.id} OR id = ${thread.rootMessageId})
      UNION SELECT user_id AS id FROM thread_people WHERE thread_id = ${thread.id}`.map((r) => r.id);
  }

  /**
   * A thread read text from outside the project (ThreadAgent.markExternal): what it passes on to the
   * coordinator shows as such, and the coordinator's turns with it change no memory or routines.
   * Callable over RPC.
   */
  markThread(threadId: string, source: string): void {
    this.sql`INSERT OR IGNORE INTO marked_threads (thread_id, source) VALUES (${threadId}, ${source})`;
  }

  /** The marked threads, with where each first read outside text. */
  private markedThreads(): Map<string, string> {
    return new Map(this.sql<{ thread_id: string; source: string }>`SELECT thread_id, source FROM marked_threads`.map((r) => [r.thread_id, r.source]));
  }

  /** A thread agent asks the coordinator for permission or direction. Callable over RPC. */
  async requestCoordinator(threadId: string, kind: CoordinatorRequestKind, reason: string, actor: string | null = null): Promise<void> {
    await this.notifyCoordinator({ kind: "request", threadId, request: kind, reason, actor });
  }

  /**
   * A thread agent's choice card goes to the coordinator before people: it answers what the project
   * already settles and passes the rest on. Callable over RPC.
   */
  async askCoordinator(threadId: string, input: { questionId: string; question: string }): Promise<void> {
    await this.notifyCoordinator({ kind: "question", threadId, ...input });
  }

  override onStart(): void {
    // Activity lives in memory, so a restart (an eviction or a crash mid-turn) clears whatever was left in D1.
    // The threads marked working say which of them really run: their answers rebuild the map before the counts go out again.
    this.ctx.waitUntil(this.restoreActivity());
    // Threads that answered before this look existed have none planned yet.
    if (this.listThreads().some(answered)) {
      this.ctx.waitUntil(this.schedule(IDLE_SWEEP_SOON_SEC, "resolveIdleThreads", null, { idempotent: true }));
    }
  }

  /**
   * Asks each open thread marked working whether a turn runs now, and puts the running ones back in the
   * activity map. Runs when this object starts; callable over RPC, which is how a test stands in for a restart.
   */
  async restoreActivity(): Promise<void> {
    const rows = this.sql<{ id: string }>`SELECT id FROM threads WHERE resolved = 0 AND status = 'working'`;
    const running = await Promise.all(
      rows.map(async ({ id }) => {
        try {
          return (await (await getAgentByName(this.env.THREAD_AGENT, id)).turnState()) === "running" ? id : null;
        } catch (err) {
          console.warn("thread turn state", id, err);
          return null;
        }
      }),
    );
    // One count write for all of them; each still tells the clients watching the project.
    for (const id of running) {
      if (!id || this.active.has(id)) continue;
      this.active.set(id, undefined);
      this.emit({ type: "agent.activity", threadId: id, active: true });
    }
    this.syncActivity();
  }

  /** Agents report when they start and stop working, and optionally what they are doing. Callable over RPC. */
  setActivity(threadId: string | null, active: boolean, label?: string): void {
    // A stop always goes out: the map lives in memory and is empty again after the object was evicted
    // mid-turn, and skipping the stop then left clients showing "Thinking" for good.
    if (active && this.active.has(threadId) && label === this.active.get(threadId)) return;
    if (active) this.active.set(threadId, label);
    else this.active.delete(threadId);
    this.emit({ type: "agent.activity", threadId, active, label });
    this.syncActivity();
  }

  /**
   * Copies how many agents are working and how many threads wait on a person into the project's D1 row,
   * so the project list can show it without waking every project. Only writes when the counts change.
   * An agent starting or stopping also marks the project's latest activity, which orders the list.
   */
  private syncActivity(): void {
    const working = new Set<string>();
    for (const threadId of this.active.keys()) working.add(threadId ?? "coordinator");
    let waiting = 0;
    const live: LiveThread[] = [];
    const openCards = [...this.openCardRefs(null)];
    const repliedSince = new Date(Date.now() - REPLIED_LIVE_DAYS * 24 * 60 * 60 * 1000).toISOString();
    for (const row of this.sql<Pick<ThreadRow, "id" | "title" | "status" | "needs" | "status_text" | "updated_at" | "parent_id">>`
      SELECT id, title, status, needs, status_text, updated_at, parent_id FROM threads WHERE resolved = 0 ORDER BY created_at`) {
      if (row.status === "working") working.add(row.id);
      const cards = this.threadSummary(row.id).waiting;
      openCards.push(...this.openCardRefs(row.id));
      // One that answered and asks nothing is not done until it is closed, so it stays listed for a while.
      const state = this.liveState(row, cards) ?? (row.status === "review_ready" && row.updated_at >= repliedSince ? "replied" : null);
      if (state === "waiting" || state === "failed") waiting++;
      // A visual check's evaluator shows under the thread it checks, not as work of its own on the home page.
      if (state && !row.parent_id) live.push(toLiveThread(row, state, cards));
    }
    const activeCount = working.size;
    const counts = { activeCount, waitingCount: waiting };
    const rows = capLiveThreads(live);
    const key = `${activeCount}/${waiting}/${JSON.stringify(rows.map((r) => [r.id, r.title, r.state, r.needs, r.cards]))}/${JSON.stringify(openCards)}`;
    const steps = JSON.stringify(rows.map((r) => [r.step, r.progress]));
    if (key === this.syncedActivity) {
      if (steps === this.syncedSteps) return;
      const wait = this.syncedAt + LIVE_STEP_WRITE_MS - Date.now();
      if (wait > 0) {
        this.stepTimer ??= setTimeout(() => {
          this.stepTimer = null;
          this.syncActivity();
        }, wait);
        return;
      }
    }
    this.syncedActivity = key;
    this.syncedSteps = steps;
    this.syncedAt = Date.now();
    const changed = this.syncedWorking !== null && this.syncedWorking !== activeCount;
    this.syncedWorking = activeCount;
    const values = { ...counts, liveThreads: JSON.stringify(rows), openCards: JSON.stringify(openCards.slice(0, MAX_OPEN_CARDS)), ...(changed && { lastActivityAt: new Date() }) };
    // Chained so an older count never lands after a newer one.
    this.activityWrite = this.activityWrite.then(async () => {
      try {
        await createDb(this.env.DB).update(schema.projects).set(values).where(eq(schema.projects.id, this.name));
      } catch (err) {
        console.error("project activity sync failed", err);
        if (this.syncedActivity === key) this.syncedActivity = null;
      }
    });
    this.ctx.waitUntil(this.activityWrite);
  }

  /** The project's local folder changed or its computer connected/disconnected. Callable over RPC. */
  workspaceChanged(): void {
    this.emit({ type: "workspace.changed" });
  }

  /** A thread's task changed or printed output; relay it to clients. Callable over RPC. */
  broadcastTask(event: Extract<ServerEvent, { type: "task.updated" | "task.output" }>): void {
    this.emit(event);
  }

  /** A pull request a thread opened changed on GitHub; relay it to clients. Callable over RPC. */
  broadcastPullRequest(pullRequest: PullRequest): void {
    this.emit({ type: "pr.updated", pullRequest });
  }

  // ---- Routines ----------------------------------------------------------

  listRoutines(): Routine[] {
    return this.sql<RoutineRow>`SELECT * FROM routines ORDER BY created_at`.map((r) => this.toRoutine(r));
  }

  getRoutine(id: string): Routine | null {
    const [row] = this.sql<RoutineRow>`SELECT * FROM routines WHERE id = ${id}`;
    return row ? this.toRoutine(row) : null;
  }

  /** Creates and arms a routine. Callable over RPC. Throws on a bad target or a time in the past. */
  async createRoutine(input: CreateRoutineInput, createdBy: string): Promise<Routine> {
    this.checkTarget(input.target);
    const schedule = await this.checkSchedule(input.schedule);
    const id = createId("routine");
    const now = new Date().toISOString();
    // Its next run goes in with the row: arm() awaits the alarm before it writes, and a list read in
    // between must not show a new routine as unscheduled.
    const nextRunAt = nextRun(schedule, null)?.toISOString() ?? null;
    this.sql`INSERT INTO routines (id, name, prompt, target, schedule, paused, next_run_at, run_count, created_by, created_at)
      VALUES (${id}, ${input.name}, ${input.prompt}, ${JSON.stringify(input.target)}, ${JSON.stringify(schedule)},
        0, ${nextRunAt}, 0, ${createdBy}, ${now})`;
    return this.arm(id);
  }

  /**
   * Edits a routine: renames it, changes its prompt or target, reschedules it (a new schedule may
   * switch between cron and once), pauses or resumes it. Callable over RPC. Throws on a bad target or
   * a new time in the past; an unchanged schedule is kept even if its one-off time has passed. Whoever
   * changes its prompt or target (`editedBy`) answers for it from then on: its runs work as them (see
   * fireRoutine). Re-arming computes the next run from the resulting schedule.
   */
  async updateRoutine(id: string, input: UpdateRoutineInput, editedBy?: string): Promise<Routine | null> {
    let patch = input;
    const current = this.getRoutine(id);
    if (!current) return null;
    const changed = <K extends keyof UpdateRoutineInput>(key: K) =>
      patch[key] !== undefined && JSON.stringify(patch[key]) !== JSON.stringify(current[key]);
    if (changed("target")) this.checkTarget(patch.target!);
    if (changed("schedule")) patch = { ...patch, schedule: await this.checkSchedule(patch.schedule!) };
    const next = { ...current, ...patch };
    const by = editedBy && (changed("prompt") || changed("target")) ? editedBy : current.createdBy;
    this.sql`UPDATE routines SET name = ${next.name}, prompt = ${next.prompt}, target = ${JSON.stringify(next.target)},
      schedule = ${JSON.stringify(next.schedule)}, paused = ${next.paused ? 1 : 0}, created_by = ${by} WHERE id = ${id}`;
    return this.arm(id);
  }

  async deleteRoutine(id: string): Promise<boolean> {
    const [row] = this.sql<RoutineRow>`SELECT * FROM routines WHERE id = ${id}`;
    if (!row) return false;
    if (row.schedule_id) await this.cancelSchedule(row.schedule_id);
    this.sql`DELETE FROM routines WHERE id = ${id}`;
    this.emit({ type: "routine.deleted", routineId: id });
    return true;
  }

  /** Runs a routine right away without touching its schedule. Callable over RPC. */
  async runRoutineNow(id: string): Promise<Routine | null> {
    const routine = this.getRoutine(id);
    if (!routine) return null;
    await this.fireRoutine(routine);
    return this.getRoutine(id);
  }

  /** Schedule callback (a DO alarm via the Agents SDK): run the routine, then arm its next run. */
  async runRoutine(payload: { routineId: string }): Promise<void> {
    const routine = this.getRoutine(payload.routineId);
    if (!routine || routine.paused) return;
    this.sql`UPDATE routines SET schedule_id = NULL WHERE id = ${routine.id}`;
    await this.fireRoutine(routine);
    if (routine.schedule.kind === "cron") {
      await this.arm(routine.id);
      return;
    }
    // A one-off routine is finished once its alarm has fired.
    this.sql`UPDATE routines SET next_run_at = NULL WHERE id = ${routine.id}`;
    this.emit({ type: "routine.updated", routine: this.getRoutine(routine.id)! });
  }

  /**
   * trigger: what set off a routine that runs on GitHub events. A thread reads all of it, what people
   * wrote included as outside text (`external` marks the thread); the project chat, which people
   * read too, gets only the line on what happened, and the coordinator routes from there.
   */
  /**
   * A GitHub event in one of the project's repositories (github/routine-events.ts): runs each active
   * routine set up for it, once per event, after its "only if" check. Past ROUTINE_EVENTS_PER_HOUR
   * runs in an hour a routine pauses and the project chat says why. Callable over RPC.
   */
  async githubEvent(event: RoutineGithubEvent): Promise<void> {
    if (this.isArchived()) return;
    const now = Date.now();
    this.sql`DELETE FROM routine_events WHERE at < ${new Date(now - 7 * 24 * 3600_000).toISOString()}`;
    let onBranch: Map<string, Promise<boolean>> | null = null;
    for (const routine of this.listRoutines()) {
      const s = routine.schedule;
      if (routine.paused || s.kind !== "event" || !matchRoutineEvent(s, event)) continue;
      const fresh = this.sql<{ key: string }>`INSERT INTO routine_events (routine_id, key, at) VALUES (${routine.id}, ${event.key}, ${new Date().toISOString()})
        ON CONFLICT DO NOTHING RETURNING key`;
      if (!fresh.length) continue;
      if (s.event === "ci_failed") {
        const branch = s.branch ?? event.defaultBranch ?? event.branch!;
        onBranch ??= new Map();
        if (!onBranch.has(branch)) onBranch.set(branch, ciOnBranch(this.env, event, branch));
        if (!(await onBranch.get(branch))) continue;
      }
      let unsure = false;
      if (s.onlyIf) {
        const llm = await projectProvider(this.env, this.name);
        const holds = llm.ok
          ? await onlyIfHolds(
              meteredForTurn(llm.provider, this.env, {
                projectId: this.name,
                threadId: routine.target.kind === "thread" ? routine.target.threadId : null,
                userId: routine.createdBy === "agent" ? null : routine.createdBy,
                agent: routine.target.kind === "thread" ? "thread" : "coordinator",
              }),
              s.onlyIf,
              event,
            )
          : null;
        if (holds === false) continue;
        // No clear answer: better a run too many (the hourly cap holds) than a missed one.
        unsure = holds === null;
      }
      // The routine may have been paused or deleted while the checks above waited.
      const current = this.getRoutine(routine.id);
      if (!current || current.paused) continue;
      if (s.event === "security_alert") {
        this.sql`INSERT INTO routine_alert_batch (routine_id, key, event, at) VALUES (${routine.id}, ${event.key}, ${JSON.stringify(event)}, ${new Date().toISOString()})
          ON CONFLICT DO NOTHING`;
        await this.schedule(SECURITY_ALERT_BATCH_SEC, "securityAlertBatch", { routineId: routine.id }, { idempotent: true });
        continue;
      }
      if (await this.eventCapReached(current)) continue;
      this.sql`UPDATE routine_events SET fired = 1 WHERE routine_id = ${routine.id} AND key = ${event.key}`;
      const trigger = routineTrigger(event);
      const note = unsure ? `\n(The "only if" check (${s.onlyIf}) got no clear answer from the model, so the routine ran anyway.)` : "";
      await this.fireRoutine(current, { summary: event.summary, text: trigger.text + note, external: trigger.external });
      this.emit({ type: "routine.updated", routine: this.getRoutine(routine.id)! });
    }
  }

  /**
   * Schedule callback: runs a security alert routine once for the alerts gathered since the first one
   * arrived (SECURITY_ALERT_BATCH_SEC ago). One run counts once against the hourly cap.
   */
  async securityAlertBatch(payload: { routineId: string }): Promise<void> {
    const rows = this.sql<{ key: string; event: string }>`SELECT key, event FROM routine_alert_batch WHERE routine_id = ${payload.routineId} ORDER BY at`;
    this.sql`DELETE FROM routine_alert_batch WHERE routine_id = ${payload.routineId}`;
    const routine = this.getRoutine(payload.routineId);
    if (!rows.length || !routine || routine.paused || routine.schedule.kind !== "event") return;
    if (await this.eventCapReached(routine)) return;
    this.sql`INSERT INTO routine_events (routine_id, key, at, fired) VALUES (${routine.id}, ${`batch:${crypto.randomUUID()}`}, ${new Date().toISOString()}, 1)`;
    const events = rows.map((r) => JSON.parse(r.event) as RoutineGithubEvent);
    await this.fireRoutine(routine, securityAlertsTrigger(routine.schedule.repo, events));
    this.emit({ type: "routine.updated", routine: this.getRoutine(routine.id)! });
  }

  /** Past ROUTINE_EVENTS_PER_HOUR runs in the last hour: pauses the routine, says so in the project chat and returns true. */
  private async eventCapReached(routine: Routine): Promise<boolean> {
    const n = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM routine_events
        WHERE routine_id = ${routine.id} AND fired = 1 AND at >= ${new Date(Date.now() - 3600_000).toISOString()}`[0]?.n ?? 0;
    if (n < ROUTINE_EVENTS_PER_HOUR) return false;
    await this.updateRoutine(routine.id, { paused: true });
    this.sendMessage({
      threadId: null,
      authorKind: "system",
      authorId: ROUTINE_ID,
      body: `⏸ ${routine.name} paused: GitHub events ran it ${n} times in the last hour, the most a routine may. Resume it from Routines once that is sorted out.`,
    });
    return true;
  }

  private async fireRoutine(routine: Routine, trigger?: { summary: string; text: string; external?: string }) {
    if (this.isArchived()) return;
    const now = new Date().toISOString();
    this.sql`UPDATE routines SET last_run_at = ${now}, run_count = run_count + 1 WHERE id = ${routine.id}`;
    if (routine.target.kind === "thread") {
      const thread = this.getThread(routine.target.threadId);
      if (thread) {
        const reopened = thread.resolved;
        if (reopened) this.updateThread(thread.id, { resolved: false });
        // The run works for the routine's author, not for whoever wrote in the thread last: a member's
        // routine must not reach another member's own connectors or computer.
        const actor = routine.createdBy === "agent" ? undefined : routine.createdBy;
        const prompt = trigger ? `${routine.prompt}\n\nWhat set it off on GitHub:\n${trigger.text}` : routine.prompt;
        await this.wakeThread(thread.id, { kind: "routine", name: routine.name, prompt, actor, reopened, external: trigger?.external });
        return;
      }
      // The thread is gone: hand the run to the coordinator instead of dropping it.
    }
    const post = this.sendMessage({
      threadId: null,
      authorKind: "system",
      authorId: ROUTINE_ID,
      body: `⏰ ${routine.name}\n\n${routine.prompt}${trigger ? `\n\nGitHub: ${trigger.summary}` : ""}`,
    });
    await this.notifyCoordinator({ kind: "routine", messageId: post.id, routineId: routine.id, name: routine.name });
  }

  /** Cancels the pending alarm, computes the next run and schedules it. Emits the new state. */
  private async arm(id: string): Promise<Routine> {
    const [row] = this.sql<RoutineRow>`SELECT * FROM routines WHERE id = ${id}`;
    if (row!.schedule_id) await this.cancelSchedule(row!.schedule_id);
    const routine = this.toRoutine(row!);
    const next = routine.paused || this.isArchived() ? null : nextRun(routine.schedule, routine.lastRunAt);
    let scheduleId: string | null = null;
    if (next) {
      const s = await this.schedule(next, "runRoutine", { routineId: id }, { idempotent: false });
      scheduleId = s.id;
    }
    const nextRunAt = next?.toISOString() ?? null;
    this.sql`UPDATE routines SET next_run_at = ${nextRunAt}, schedule_id = ${scheduleId} WHERE id = ${id}`;
    const armed = { ...routine, nextRunAt };
    this.emit({ type: "routine.updated", routine: armed });
    return armed;
  }

  private checkTarget(target: RoutineTarget) {
    if (target.kind === "thread" && !this.getThread(target.threadId)) throw new Error("That thread does not exist.");
  }

  /**
   * Throws on a schedule that can never run. An event routine's repository must be connected to the
   * project; it is stored under the name the project knows it by.
   */
  private async checkSchedule(schedule: RoutineSchedule): Promise<RoutineSchedule> {
    if (schedule.kind === "event") {
      const repo = (await listProjectRepos(this.env.DB, this.name)).find((r) => r.fullName.toLowerCase() === schedule.repo.toLowerCase());
      if (!repo) throw new Error(`${schedule.repo} is not connected to this project. Connect it first, then set up the routine.`);
      return { ...schedule, repo: repo.fullName };
    }
    if (schedule.kind === "once" && Date.parse(schedule.at) <= Date.now()) {
      throw new Error("That time is already in the past.");
    }
    if (schedule.kind === "cron" && !nextCronRun(schedule.cron, schedule.timezone, new Date())) {
      throw new Error("That cron expression never matches.");
    }
    return schedule;
  }

  private defaultTimezone() {
    return this.env.DEFAULT_TIMEZONE || "UTC";
  }

  /**
   * The coordinator's routine tools. Routines agents create are credited to "agent"; those of a
   * coordinator turn run by a person's CLI to that person (`by`), since they decided what it says.
   */
  private routineHost(threadId: string | null, by = "agent"): RoutineHost {
    return {
      listRoutines: () => this.listRoutines(),
      createRoutine: (input) => this.createRoutine(input, by),
      // A prompt or target the coordinator rewrites is its author's from then on, not a member's.
      updateRoutine: (id, patch) => this.updateRoutine(id, patch, by),
      setPaused: (id, paused) => this.updateRoutine(id, { paused }),
      deleteRoutine: (id) => this.deleteRoutine(id),
      defaultTimezone: this.defaultTimezone(),
      threadId,
    };
  }

  private async wakeThread(threadId: string, reason: ThreadWake) {
    const agent = await getAgentByName(this.env.THREAD_AGENT, threadId);
    await agent.wake(reason);
  }

  // ---- Artifacts ---------------------------------------------------------

  /**
   * Publish a new artifact, or a new version of one. Callable over RPC. Bad input comes
   * back as `error` (a message for the model) rather than an exception across RPC.
   */
  async publishArtifact(input: PublishInput): Promise<{ artifact: Artifact } | { error: string }> {
    try {
      const artifact = await this.artifacts.publish(input);
      this.emit({ type: "artifact.updated", artifact });
      return { artifact };
    } catch (err) {
      if (err instanceof ArtifactError) return { error: err.message };
      throw err;
    }
  }

  /** Newest first. Callable over RPC. */
  listArtifacts(): Artifact[] {
    return this.artifacts.list();
  }

  getArtifact(id: string): { artifact: Artifact; versions: ArtifactVersion[] } | null {
    const artifact = this.artifacts.get(id);
    return artifact ? { artifact, versions: this.artifacts.versions(id) } : null;
  }

  hasArtifactVersion(id: string, version: number): boolean {
    return this.artifacts.hasVersion(id, version);
  }

  // ---- Archiving --------------------------------------------------------

  /** Archived: the project can be read and nothing in it runs (see projects/archive.ts). */
  isArchived(): boolean {
    return this.ctx.storage.kv.get<boolean>(ARCHIVED_KEY) === true;
  }

  /**
   * Archives the project or restores it. Archiving ends the standing goal, takes the routines off the
   * clock and stops every thread's work; a stopped thread goes on when someone writes there after the
   * project is restored. Restoring puts the routines back on their schedules, without the runs that
   * were due meanwhile. Callable over RPC; the caller checks who may.
   */
  async setArchived(archived: boolean, by: string): Promise<void> {
    const before = this.isArchived();
    if (archived) this.ctx.storage.kv.put(ARCHIVED_KEY, true);
    else this.ctx.storage.kv.delete(ARCHIVED_KEY);
    if (before !== archived) {
      if (archived && this.getGoal()) this.endGoal();
      this.sendMessage({
        threadId: null,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body: archived
          ? `${by} archived the project. Its work was stopped and its routines wait until it is restored.`
          : `${by} restored the project. Its routines run again; a thread goes on when someone writes there.`,
      });
      this.emit({ type: "project.archived", archived });
    }
    // Done again on a repeated call, so one that failed halfway is finished by trying again.
    for (const routine of this.listRoutines()) await this.arm(routine.id);
    if (!archived) {
      if (this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM coordinator_inbox`[0]!.n > 0) await this.queue("coordinatorTurn", null);
      return;
    }
    // Links to its threads end for good; a restored project shares them anew.
    for (const { id } of this.sql<{ id: string }>`SELECT thread_id AS id FROM thread_shares`) await this.unshareThread(id);
    const working = new Set([...this.active.keys()].filter((id) => id !== null));
    const threads = this.listThreads().filter((t) => !t.resolved || working.has(t.id));
    for (let i = 0; i < threads.length; i += ARCHIVE_STOPS) {
      await Promise.all(
        threads.slice(i, i + ARCHIVE_STOPS).map(async (t) => {
          const agent = await getAgentByName(this.env.THREAD_AGENT, t.id);
          const stopped = await agent.stop().catch((err: unknown) => ({ ok: false as const, error: String(err) }));
          if (!stopped.ok) console.error("archiving: stopping a thread failed", t.id, stopped.error);
        }),
      );
    }
  }

  // ---- Threads shared by link ---------------------------------------------

  /** The person a thread works for (Thread.ownerId). */
  private threadOwner(threadId: string, rootMessageId: string): string | null {
    const [root] = this.sql<{ id: string }>`SELECT author_id AS id FROM messages WHERE id = ${rootMessageId} AND author_kind = 'user'`;
    if (root) return root.id;
    const [first] = this.sql<{ id: string }>`SELECT user_id AS id FROM thread_people WHERE thread_id = ${threadId} ORDER BY rowid LIMIT 1`;
    return first?.id ?? null;
  }

  private threadShare(threadId: string): ThreadShare | null {
    const [r] = this.sql<ShareRow>`SELECT * FROM thread_shares WHERE thread_id = ${threadId}`;
    return r ? { by: r.by_id, byName: r.by_name, at: r.created_at, updatedAt: r.updated_at } : null;
  }

  /** What a link to the thread would show now, up to message `upTo` (default: the newest). Callable over RPC. */
  sharePreview(threadId: string, upTo = Number.MAX_SAFE_INTEGER): { title: string; entries: SharedEntryDraft[]; upTo: number } | null {
    const thread = this.getThread(threadId);
    if (!thread) return null;
    const messages = this.sql<MessageRow>`SELECT * FROM messages
      WHERE (thread_id = ${threadId} OR id = ${thread.rootMessageId}) AND seq <= ${upTo} ORDER BY seq`.map((r) => this.toMessage(r));
    return { title: thread.title, entries: sharedEntries(messages), upTo: messages.at(-1)?.seq ?? 0 };
  }

  /**
   * Opens the thread to read by link, or brings a shared one's copy up to message `upTo`; the link stays
   * the same until the sharing ends. Null: no such thread, or the project is archived. Callable over RPC;
   * the caller checks who may.
   */
  async shareThread(threadId: string, by: { id: string; name: string }, upTo: number): Promise<{ token: string } | null> {
    const copy = this.isArchived() ? null : this.sharePreview(threadId, upTo);
    if (!copy) return null;
    const now = new Date().toISOString();
    const [held] = this.sql<ShareRow>`SELECT * FROM thread_shares WHERE thread_id = ${threadId}`;
    const token = held?.token ?? shareToken();
    this.sql`DELETE FROM shared_entries WHERE thread_id = ${threadId}`;
    copy.entries.forEach((e, n) => void this.sql`INSERT INTO shared_entries (thread_id, n, data) VALUES (${threadId}, ${n}, ${JSON.stringify(e)})`);
    this.sql`INSERT INTO thread_shares (thread_id, token, title, by_id, by_name, created_at, updated_at)
      VALUES (${threadId}, ${token}, ${copy.title}, ${by.id}, ${by.name}, ${now}, ${now})
      ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`;
    this.emit({ type: "thread.updated", thread: this.getThread(threadId)! });
    // Written again on every update, so a link whose row failed to save works after another try.
    await createDb(this.env.DB).insert(schema.threadShares).values({ token, projectId: this.name, threadId }).onConflictDoNothing();
    return { token };
  }

  /** The link's token, or null when the thread is not shared. Callable over RPC; the caller checks who may. */
  shareLink(threadId: string): { token: string } | null {
    const [r] = this.sql<ShareRow>`SELECT * FROM thread_shares WHERE thread_id = ${threadId}`;
    return r ? { token: r.token } : null;
  }

  /** What the link with this token shows; null once it ended. Callable over RPC. */
  sharedThread(threadId: string, token: string): { title: string; updatedAt: string; entries: SharedEntryDraft[] } | null {
    const [r] = this.sql<ShareRow>`SELECT * FROM thread_shares WHERE thread_id = ${threadId} AND token = ${token}`;
    if (!r || this.isArchived()) return null;
    const entries = this.sql<{ data: string }>`SELECT data FROM shared_entries WHERE thread_id = ${threadId} ORDER BY n`;
    return { title: r.title, updatedAt: r.updated_at, entries: entries.map((e) => JSON.parse(e.data) as SharedEntryDraft) };
  }

  /** Ends the thread's link at once and drops its copy; sharing again makes a new link. Callable over RPC. */
  async unshareThread(threadId: string): Promise<void> {
    const [r] = this.sql<ShareRow>`SELECT * FROM thread_shares WHERE thread_id = ${threadId}`;
    if (!r) return;
    this.sql`DELETE FROM thread_shares WHERE thread_id = ${threadId}`;
    this.sql`DELETE FROM shared_entries WHERE thread_id = ${threadId}`;
    const thread = this.getThread(threadId);
    if (thread) this.emit({ type: "thread.updated", thread });
    // The link is dead without this; the row would only be left over.
    await createDb(this.env.DB)
      .delete(schema.threadShares)
      .where(eq(schema.threadShares.token, r.token))
      .catch((err: unknown) => console.error("thread share: row not deleted", threadId, err));
  }

  // ---- Deletion ---------------------------------------------------------

  /**
   * Called when the project is deleted (see src/projects/delete.ts): disconnects every client
   * and returns what lives outside this object, so the caller can clean it up.
   */
  prepareDelete(): { threadIds: string[]; artifactIds: string[] } {
    for (const connection of this.getConnections()) connection.close(4404, "project deleted");
    return { threadIds: this.listThreads().map((t) => t.id), artifactIds: this.artifacts.list().map((a) => a.id) };
  }

  /**
   * Copies the turns that ended before turn_stats existed into it, a batch of threads at a time (the
   * hourly cron starts it, see projects/turn-history.ts). Callable over RPC; a second start while one
   * runs is the same one.
   */
  async fillTurnHistory(payload: { after?: string } | null): Promise<void> {
    const threads = this.listThreads()
      .map((t) => t.id)
      .sort();
    const left = payload?.after ? threads.filter((id) => id > payload.after!) : threads;
    const batch = left.slice(0, TURN_HISTORY_BATCH);
    await fillTurnHistory(this.env, this.name, batch);
    if (left.length > batch.length) await this.schedule(1, "fillTurnHistory", { after: batch.at(-1)! }, { idempotent: true });
    else await markTurnHistory(this.env.DB, this.name);
  }

  /** Erases this project's storage and pending alarms. */
  async wipe(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  // ---- Coordinator -------------------------------------------------------

  /**
   * Whether the coordinator should see a thread message: what a person writes there and the thread
   * agent's replies, while another thread is open that it could matter to. Plan cards, plan update
   * notes and attachment-only messages carry nothing to relay.
   */
  private observable(m: Message): m is Message & { threadId: string } {
    // A visual check's card is Myrel's bookkeeping; the round's evaluator thread is what others may care about.
    if (!m.threadId || !m.body.trim() || isPlanMessage(m.body) || parseVisualCheck(m.body) || parseResearch(m.body)) return false;
    if (m.authorKind !== "user" && !(m.authorKind === "agent" && m.authorId === THREAD_AGENT_ID)) return false;
    return this.listThreads().some((t) => !t.resolved && t.id !== m.threadId);
  }

  private async observeThread(m: Message & { threadId: string }) {
    const item: InboxItem = { kind: "thread", threadId: m.threadId, messageId: m.id };
    this.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES (${item.kind}, ${JSON.stringify(item)})`;
    // One pending look at a time; any coordinator turn before it takes these items too.
    await this.schedule(OBSERVE_DELAY_SEC, "coordinatorTurn", "observe", { idempotent: true });
  }

  private async observeFinished(threadId: string) {
    const othersOpen = this.listThreads().some((t) => !t.resolved && t.id !== threadId);
    const goal = this.openGoal();
    if (!othersOpen && !goal) return;
    const item: InboxItem = { kind: "finished", threadId };
    this.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES (${item.kind}, ${JSON.stringify(item)})`;
    // The last open thread finishing is an open goal's cue: the coordinator wakes with its full tools to start what is next.
    if (goal && !othersOpen) await this.wakeGoal("idle");
    // Threads still open may all sit idle, waiting on the coordinator: a look after this one tells.
    if (goal && othersOpen) await this.lookForIdle();
    // With the observe delay, its last reply (sent just before it resolved) comes in the same look.
    await this.schedule(OBSERVE_DELAY_SEC, "coordinatorTurn", "observe", { idempotent: true });
  }

  /**
   * The threads the inbox says finished, if still resolved, with their last word and the briefs and
   * notes in open threads that name them (by link or title), so a thread told to wait is not forgotten.
   */
  private finishedThreads(inbox: InboxItem[]): FinishedThread[] {
    const ids = [...new Set(inbox.flatMap((i) => (i.kind === "finished" ? [i.threadId] : [])))];
    const done = ids.map((id) => this.getThread(id)).filter((t): t is Thread => !!t?.resolved && !t.closeReason);
    if (done.length === 0) return [];
    const open = new Set(this.listThreads().filter((t) => !t.resolved).map((t) => t.id));
    const notes = this.sql<MessageRow>`
      SELECT * FROM (SELECT * FROM messages WHERE relay IS NOT NULL AND thread_id IS NOT NULL ORDER BY seq DESC LIMIT ${MENTION_SCAN})
      ORDER BY seq`
      .map((r) => this.toMessage(r))
      .filter((m) => m.relay && open.has(m.threadId!));
    return done.map((thread) => {
      const [last] = this.sql<MessageRow>`
        SELECT * FROM messages WHERE thread_id = ${thread.id} AND author_kind != 'user' AND body != ''
        ORDER BY seq DESC LIMIT 10`
        .map((r) => this.toMessage(r))
        .filter((m) => !isPlanMessage(m.body) && !m.relay);
      const named = (m: Message) =>
        m.relay!.fromThreadId === thread.id || m.relay!.note.includes(`#${thread.id})`) || m.relay!.note.includes(thread.title);
      const mentions = notes
        .filter((m) => m.threadId !== thread.id && named(m))
        .slice(-MENTION_LIMIT)
        .map((m) => ({ threadId: m.threadId!, note: m.relay!.note, createdAt: m.createdAt }));
      // Its last visual check round's card, so the coordinator knows whether the look was verified.
      const [card] = this.sql<{ body: string }>`
        SELECT body FROM messages WHERE thread_id = ${thread.id} AND body LIKE ${`\`\`\`${VISUAL_CHECK_LANG}%`}
        ORDER BY seq DESC LIMIT 1`;
      return { thread, last: last ?? null, mentions, check: card ? parseVisualCheck(card.body) : null };
    });
  }

  // ---- Standing goal ----------------------------------------------------

  /** The standing goal, if one is set; it may be past its end until its last turn closes it. Callable over RPC. */
  getGoal(): Goal | null {
    const [r] = this.sql<GoalRow>`SELECT * FROM coordinator_goal WHERE id = 1`;
    return r
      ? {
          text: r.text,
          until: r.until_at,
          createdBy: r.created_by,
          createdAt: r.created_at,
          wakes: r.wakes,
          threads: r.threads,
          idle: r.idle,
          budget: r.budget ? (JSON.parse(r.budget) as UsageBudget) : null,
          spent: { tokens: r.spent_tokens ?? 0, costMicros: r.spent_micros ?? 0 },
          criterion: r.criterion ? (JSON.parse(r.criterion) as GoalCriterion) : null,
          check: r.check_result ? (JSON.parse(r.check_result) as GoalCheck) : null,
          fails: r.fails ?? 0,
          extraWakes: r.extra_wakes ?? 0,
          checking: !!r.checking,
        }
      : null;
  }

  /** The CLIs the open goal's message offered, for threads the coordinator opens for it later. */
  private goalClis(): string[] {
    const [r] = this.sql<Pick<GoalRow, "clis">>`SELECT clis FROM coordinator_goal WHERE id = 1`;
    return r?.clis ? (JSON.parse(r.clis) as string[]) : [];
  }

  /**
   * Adds what a message's stats line counts (less what it counted before, for a line that changed) to an
   * open goal with a budget: the coordinator's own lines and those of the threads it opened for the goal
   * (and of the threads checking their work).
   * Once the budget is used up, the coordinator is woken to end the goal, as at its end time.
   */
  private countForGoal(threadId: string | null, stats: MessageStats, before?: MessageStats) {
    const [row] = this.sql<Pick<GoalRow, "budget" | "thread_ids" | "budget_out" | "until_at">>`
      SELECT budget, thread_ids, budget_out, until_at FROM coordinator_goal WHERE id = 1`;
    if (!row?.budget || Date.parse(row.until_at) <= Date.now()) return;
    // A thread Myrel opened to check one of them (a visual check, a code review) counts with it.
    const ids = JSON.parse(row.thread_ids) as string[];
    if (threadId && !ids.includes(threadId)) {
      const [parent] = this.sql<{ parent_id: string | null }>`SELECT parent_id FROM threads WHERE id = ${threadId}`;
      if (!parent?.parent_id || !ids.includes(parent.parent_id)) return;
    }
    const now = messageUsage(stats);
    const was = before ? messageUsage(before) : null;
    const tokens = Math.max(0, now.inputTokens + now.outputTokens - (was ? was.inputTokens + was.outputTokens : 0));
    const micros = Math.max(0, (now.costMicros ?? 0) - (was?.costMicros ?? 0));
    if (!tokens && !micros) return;
    this.sql`UPDATE coordinator_goal SET spent_tokens = spent_tokens + ${tokens}, spent_micros = spent_micros + ${micros} WHERE id = 1`;
    const goal = this.getGoal();
    if (goal && !row.budget_out && goalBudgetOut(goal)) {
      this.sql`UPDATE coordinator_goal SET budget_out = 1 WHERE id = 1`;
      this.ctx.waitUntil(this.notifyCoordinator({ kind: "goal", reason: "end" }).catch((err) => console.error("goal budget wake", err)));
    }
    this.goalChanged();
  }

  /** The standing goal while it still runs: set and not past its end. */
  private openGoal(): Goal | null {
    const goal = this.getGoal();
    return goal && Date.parse(goal.until) > Date.now() ? goal : null;
  }

  /** Tells clients the goal changed: set, moved along or ended. */
  private goalChanged() {
    this.emit({ type: "goal.updated", goal: this.getGoal() });
  }

  private endGoal(notice?: string) {
    // A card nobody answered must not stay open in the chat once the goal is gone.
    const goal = this.getGoal();
    if (goal && this.goalCard()) this.closeGoalCard(goalEndedCardLine(this.goalLanguage(goal)));
    this.sql`DELETE FROM coordinator_goal WHERE id = 1`;
    this.goalChanged();
    if (notice) this.sendMessage({ threadId: null, authorKind: "system", authorId: SYSTEM_ID, body: notice });
  }

  /**
   * Opens the goal, replacing any open one, and arms its checks: from set_goal on a person's ask, or
   * from the person's own goal form.
   */
  private async startGoal(input: {
    createdBy: string;
    text: string;
    until: Date;
    budget: UsageBudget | null;
    criterion: GoalCriterion | null;
    /** The CLIs the goal's message offered (Message.clis). */
    clis?: string[];
  }): Promise<Goal> {
    const { createdBy, text, until, budget, criterion, clis } = input;
    const createdAt = new Date().toISOString();
    // The goal this replaces may still have a card open: it asked about the old goal.
    const before = this.getGoal();
    if (before && this.goalCard()) this.closeGoalCard(goalEndedCardLine(this.goalLanguage(before)));
    this.sql`INSERT OR REPLACE INTO coordinator_goal (id, text, until_at, created_by, created_at, wakes, threads, idle, budget, spent_tokens, spent_micros, thread_ids, budget_out, criterion, check_result, fails, card, extra_wakes, checking, check_key, result_key, check_wake, check_wanted, clis)
      VALUES (1, ${text}, ${until.toISOString()}, ${createdBy}, ${createdAt}, 0, 0, 0, ${budget ? JSON.stringify(budget) : null}, 0, 0, '[]', 0, ${criterion ? JSON.stringify(criterion) : null}, NULL, 0, NULL, 0, 0, NULL, NULL, NULL, 0, ${clis?.length ? JSON.stringify(clis) : null})`;
    this.goalChanged();
    // A look at its end time, and every half hour in case a wake was missed; a replaced goal's checks find nothing to do.
    await this.schedule(until, "goalCheck", { createdAt, repeat: false }, { idempotent: false });
    await this.schedule(GOAL_CHECK_SEC, "goalCheck", { createdAt, repeat: true }, { idempotent: false });
    return this.getGoal()!;
  }

  /**
   * shown: the goal the coordinator's turn was shown (its createdAt), updated when the turn opens one
   * with set_goal. finish_goal ends only that goal: one a person opened meanwhile is left to its own turn.
   */
  private goalHost(post: (body: string) => Message, shown: { at: string | undefined }): GoalHost {
    return {
      setGoal: async ({ messageId, text, until, line, budget, criterion }) => {
        const asked = this.getMessage(messageId);
        if (!asked || asked.threadId || asked.authorKind !== "user") {
          throw new Error(`${messageId} is not a person's project-chat message; set a goal only on a person's ask.`);
        }
        // Without one the person named, the project's goal budget (off by default).
        const limit = budget === undefined ? (await projectBudgets(this.env, this.name)).goal : budgetOrNull(budget);
        // A command the person named is never run before they approve it on a card, and only one they
        // wrote themselves: the coordinator may not put a command of its own into their goal.
        if (criterion?.command && !asked.body.includes(criterion.command)) {
          throw new Error("The check command must be in the person's own message, word for word. Without one, set the criterion without a command.");
        }
        const done: GoalCriterion | null = criterion ? { text: criterion.text, command: criterion.command, approved: false } : null;
        const goal = await this.startGoal({ createdBy: asked.authorId, text, until, budget: limit, criterion: done, ...(asked.clis?.length && { clis: asked.clis }) });
        shown.at = goal.createdAt;
        post(line);
        if (done?.command) this.askGoalCard("criterion");
        return goal;
      },
      finishGoal: async (summary, outcome = "reached") => {
        const goal = this.getGoal();
        if (!goal) throw new Error("No goal is open.");
        if (goal.createdAt !== shown.at) {
          throw new Error("The standing goal changed during this turn: a new one was opened. Leave it open; it wakes you itself.");
        }
        // What the coordinator claims is checked against the last check: reached only when it passed
        // for the goal as it is now, unverified only when nothing ran, gave_up only when one failed.
        if (goal.criterion?.command) {
          if (outcome === "reached") {
            const verdict = await this.goalCheckVerdict(goal);
            if (verdict !== "passed") {
              // A check starts and wakes the coordinator with its result, so this turn was not idle.
              // Any other refusal leaves nothing to wait for: the turn counts as idle as usual.
              if (verdict === "stale" || verdict === "none") {
                this.coordinatorWork++;
                await this.startGoalCheck("idle");
              }
              throw new Error(reachedRefused(verdict));
            }
          } else if (outcome === "unverified" && goal.check?.ran) {
            throw new Error(unverifiedRefused);
          } else if (outcome === "gave_up" && !(goal.check?.ran && !goal.check.passed)) {
            throw new Error(gaveUpRefused);
          }
        }
        // The goal may be gone or replaced while the verdict was read: then nothing is ended here.
        if (this.getGoal()?.createdAt !== goal.createdAt) throw new Error("The goal changed while it was being finished. Look at it again before ending it.");
        this.endGoal();
        post(`${goalOutcomeLine(outcome, goal, this.goalLanguage(goal))}\n\n${summary}`);
      },
      defaultTimezone: this.defaultTimezone(),
    };
  }

  // ---- Mission mode: a done criterion and its check command ----------------------

  /** Who may answer the goal's fails card, change its criterion's words and run its check: who set it, or an owner or admin. */
  private async mayAnswerGoal(userId: string, goal: Goal): Promise<boolean> {
    return goal.createdBy === userId || (await this.managesProject(userId));
  }

  /** The goal's card waiting for an answer in the project chat, if any. */
  private goalCard(): GoalCard | null {
    const [row] = this.sql<Pick<GoalRow, "card">>`SELECT card FROM coordinator_goal WHERE id = 1`;
    if (!row?.card) return null;
    try {
      return JSON.parse(row.card) as GoalCard;
    } catch {
      return null;
    }
  }

  /** The language of the goal's cards: the person's own words decide, as for a thread's first folder question. */
  private goalLanguage(goal: Goal): string {
    return /[çğıöşüÇĞİÖŞÜ]/.test(goal.text) ? "tr" : "en";
  }

  /** Posts the goal's card in the project chat and remembers it as the one waiting for an answer. */
  private askGoalCard(kind: GoalCard["kind"]) {
    const goal = this.getGoal();
    if (!goal) return;
    const language = this.goalLanguage(goal);
    const body = kind === "criterion" ? criterionCardMessage(goal.criterion!, language) : failsCardMessage(goal.check!, language);
    const message = this.sendMessage({ threadId: null, authorKind: "agent", authorId: COORDINATOR_ID, body });
    this.sql`UPDATE coordinator_goal SET card = ${JSON.stringify({ id: message.id, kind } satisfies GoalCard)} WHERE id = 1`;
  }

  /** Closes the goal's open card: its message becomes a plain line, so nobody can answer it any more. */
  private closeGoalCard(text: string) {
    const card = this.goalCard();
    if (!card) return;
    this.editMessage(card.id, text);
    this.sql`UPDATE coordinator_goal SET card = NULL WHERE id = 1`;
  }

  /** The goal's open pull requests: the branch and the head commit each one is at. */
  private async goalPulls(): Promise<GoalPull[]> {
    const rows = await createDb(this.env.DB)
      .select({
        threadId: schema.pullRequests.threadId,
        branch: schema.pullRequests.headRef,
        sha: schema.pullRequests.headSha,
        number: schema.pullRequests.number,
        fork: schema.pullRequests.headFork,
        state: schema.pullRequests.state,
      })
      .from(schema.pullRequests)
      .where(eq(schema.pullRequests.projectId, this.name))
      .catch(() => []);
    return rows.filter((r) => r.state === "open");
  }

  /** What a check of this goal merges (goalBranches): its threads' open pull requests, those from forks left out. */
  private async goalHeads(goal: Goal): Promise<{ branches: { name: string; sha: string; pull: number }[]; heads: string[]; forks: number }> {
    const [row] = this.sql<Pick<GoalRow, "thread_ids">>`SELECT thread_ids FROM coordinator_goal WHERE id = 1`;
    return goalBranches(await this.goalPulls(), new Set(JSON.parse(row?.thread_ids ?? "[]") as string[]));
  }

  /**
   * Starts the goal's check command on the computer of the person who set the goal: in a throwaway
   * worktree of the default branch with the goal's open pull requests merged in, so "done" does not
   * wait for anyone to merge. It returns at once; the result comes back as goalCheckDone, so no
   * scheduled job waits for a command that may run for minutes. One check at a time for the goal:
   * a request while one runs only notes that another is wanted.
   */
  private async startGoalCheck(wake: "idle" | "end" | null): Promise<void> {
    const goal = this.getGoal();
    if (!goal || !goalCheckable(goal)) return;
    const [row] = this.sql<Pick<GoalRow, "checking" | "check_wake" | "check_key">>`SELECT checking, check_wake, check_key FROM coordinator_goal WHERE id = 1`;
    // A check whose answer never came (the computer's runner restarted with it) must not block every later one.
    const startedAt = row?.check_key ? Date.parse((JSON.parse(row.check_key) as GoalCheckKey).startedAt) : NaN;
    if (row?.checking && Date.now() - startedAt < (GOAL_CHECK_TIMEOUT_SEC + 120) * 1000) {
      this.sql`UPDATE coordinator_goal SET check_wanted = 1, check_wake = ${wake ?? row.check_wake} WHERE id = 1`;
      return;
    }
    // Claim the one check of this goal before anything is awaited: a second request arriving meanwhile
    // must not start a second command. The heads are filled in below, when they are read.
    const claimed: GoalCheckKey = { id: crypto.randomUUID(), criterion: JSON.stringify(goal.criterion), heads: [], startedAt: new Date().toISOString() };
    this.sql`UPDATE coordinator_goal SET checking = 1, check_key = ${JSON.stringify(claimed)}, check_wake = ${wake}, check_wanted = 0 WHERE id = 1`;
    this.goalChanged();
    const { branches, heads, forks } = await this.goalHeads(goal);
    const key: GoalCheckKey = { ...claimed, heads, forks };
    this.sql`UPDATE coordinator_goal SET check_key = ${JSON.stringify(key)} WHERE id = 1`;
    const fail = (output: string, reason: GoalCheckReason | null = null) =>
      this.goalCheckDone({ checkId: claimed.id, ran: false, passed: false, code: null, output, base: "", branches: branches.length, reason });
    // Only the computer of the person who set the goal runs it: nobody else's.
    const [workspace] = await listWorkspaces(this.env, this.name, goal.createdBy);
    if (!workspace) return void (await fail("The person who set this goal has no computer connected to this project.", "no-computer"));
    try {
      const started = await (await getAgentByName(this.env.RUNNER_AGENT, workspace.runnerId)).startGoalCheck({
        projectId: this.name,
        checkId: key.id,
        folder: workspace.path,
        branches,
        command: goal.criterion!.command!,
        timeoutSec: GOAL_CHECK_TIMEOUT_SEC,
      });
      if (!started.ok) await fail(started.reason, started.code);
    } catch (err) {
      await fail(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * The computer finished a goal's check, or it could not be started (RunnerAgent.startGoalCheck).
   * Keeps the result for the criterion it ran for, counts the failures, and lets the loop go on:
   * another run if one was wanted, else the wake the check ran before. Callable over RPC.
   */
  async goalCheckDone(answer: {
    checkId: string;
    ran: boolean;
    passed: boolean;
    code: number | null;
    output: string;
    base: string;
    branches: number;
    reason?: GoalCheckReason | null;
  }): Promise<void> {
    const goal = this.getGoal();
    if (!goal) return;
    const [row] = this.sql<Pick<GoalRow, "check_key" | "check_wake" | "check_wanted" | "criterion" | "fails">>`
      SELECT check_key, check_wake, check_wanted, criterion, fails FROM coordinator_goal WHERE id = 1`;
    if (!row) return;
    const key = row.check_key ? (JSON.parse(row.check_key) as GoalCheckKey) : null;
    // Only the check that is running now may write a result: an answer for a run that was replaced
    // (the goal was set again, the flag expired) or for no run at all is dropped.
    if (!key || key.id !== answer.checkId) return;
    // A result for a criterion that changed while it ran belongs to the old one: it is dropped.
    const mine = key.criterion === (row.criterion ?? "");
    const check: GoalCheck = {
      at: new Date().toISOString(),
      ran: answer.ran,
      passed: answer.passed,
      code: answer.code,
      output: clipCheckOutput(answer.output),
      base: answer.base,
      branches: answer.branches,
      ...(key.forks ? { forks: key.forks } : {}),
      reason: answer.reason ?? null,
    };
    if (mine) {
      // A command that could not run is not a failed check: nothing was learned, and the person is not asked about it.
      const fails = !check.ran || check.passed ? 0 : (row.fails ?? 0) + 1;
      this.sql`UPDATE coordinator_goal SET check_result = ${JSON.stringify(check)}, result_key = ${key ? JSON.stringify(key) : null}, fails = ${fails}, checking = 0, check_key = NULL, check_wake = NULL, check_wanted = 0 WHERE id = 1`;
      if (check.passed && this.goalCard()?.kind === "fails") this.closeGoalCard(failsClosedLine(this.goalLanguage(goal)));
      // Checks that keep failing are the person's call: the loop stops until they answer.
      else if (check.ran && !check.passed && fails >= GOAL_MAX_FAILS && !this.goalCard()) this.askGoalCard("fails");
      this.goalChanged();
    } else {
      // The criterion changed while it ran. What was asked for stays: the wake the check ran before,
      // and a new run for the criterion as it is now (the words may be all that changed).
      this.sql`UPDATE coordinator_goal SET checking = 0, check_key = NULL WHERE id = 1`;
      this.goalChanged();
      const now = this.getGoal();
      if (now && goalCheckable(now)) await this.startGoalCheck(row.check_wake);
      else if (row.check_wake) await this.notifyCoordinator({ kind: "goal", reason: row.check_wake });
      return;
    }
    if (this.goalCard()?.kind === "fails") return;
    // Another run was asked for while this one ran: it runs now, before the wake it was to run before.
    if (row.check_wanted) return void (await this.startGoalCheck(row.check_wake));
    if (row.check_wake) await this.notifyCoordinator({ kind: "goal", reason: row.check_wake });
  }

  /**
   * Whether the goal's last check proves it is done as things are: it passed for this criterion and
   * for the branches as they are now. Anything else is why finish_goal(reached) is refused.
   */
  private async goalCheckVerdict(goal: Goal): Promise<GoalVerdict> {
    const criterion = goal.criterion;
    if (!criterion?.command) return "passed";
    if (!criterion.approved) return "unapproved";
    const check = goal.check;
    if (!check) return "none";
    if (!check.ran) return "not-run";
    if (!check.passed) return "failed";
    const [row] = this.sql<Pick<GoalRow, "result_key">>`SELECT result_key FROM coordinator_goal WHERE id = 1`;
    const key = row?.result_key ? (JSON.parse(row.result_key) as GoalCheckKey) : null;
    if (!key || key.criterion !== JSON.stringify(criterion)) return "stale";
    const { heads } = await this.goalHeads(goal);
    return key.heads.length === heads.length && key.heads.every((h, i) => h === heads[i]) ? "passed" : "stale";
  }

  /**
   * A goal wake. With an approved check command the command runs first and the coordinator wakes with
   * its result. A fails card waits for the person: nothing goes on by itself.
   */
  private async wakeGoal(reason: "idle" | "end") {
    const goal = this.getGoal();
    if (!goal) return;
    if (this.goalCard()?.kind === "fails") return;
    if (reason === "idle" && goalCheckable(goal)) {
      await this.startGoalCheck("idle");
      return;
    }
    await this.notifyCoordinator({ kind: "goal", reason });
  }

  /**
   * A person's tap on the goal's open card answers it. Only a tap does: a message that merely says one
   * of the labels is not an answer, since a tap on an older card (whose own card is closed by now)
   * arrives as such a message, and it must never approve a command the person never saw. The answer
   * is acted on here, not by the coordinator: approving a command is what lets it run on the computer
   * of the person who set the goal, and only they may.
   */
  private async goalCardAnswered(message: Message, userId: string) {
    if (message.threadId !== null || message.authorKind !== "user") return;
    const goal = this.getGoal();
    const card = this.goalCard();
    if (!goal || !card) return;
    const cardMessage = this.getMessage(card.id);
    if (!cardMessage || cardMessage.threadId !== null) return;
    // The tap names the card it was made on: it answers that card only.
    if (message.pick?.messageId !== card.id) return;
    const language = this.goalLanguage(goal);
    const say = (body: string) => this.sendMessage({ threadId: null, authorKind: "system", authorId: SYSTEM_ID, body });
    if (card.kind === "criterion") {
      const answer = criterionAnswer(message.body);
      const criterion = goal.criterion;
      if (!answer || !criterion?.command) return;
      if (userId !== goal.createdBy) {
        say(criterionForbiddenLine(language));
        return;
      }
      if (answer === "approve") {
        this.sql`UPDATE coordinator_goal SET criterion = ${JSON.stringify({ ...criterion, approved: true } satisfies GoalCriterion)} WHERE id = 1`;
        this.closeGoalCard(criterionApprovedLine(criterion.command, language));
        this.goalChanged();
        await this.startGoalCheck(null);
      } else {
        this.sql`UPDATE coordinator_goal SET criterion = ${JSON.stringify({ ...criterion, command: null, approved: false } satisfies GoalCriterion)}, check_result = NULL, result_key = NULL, fails = 0 WHERE id = 1`;
        this.closeGoalCard(criterionDeclinedLine(language));
        this.goalChanged();
      }
      return;
    }
    const answer = failsAnswer(message.body);
    if (!answer) return;
    if (!(await this.mayAnswerGoal(userId, goal))) {
      say(goalCardForbiddenLine(language));
      return;
    }
    if (answer === "stop") {
      const { names } = await this.directory();
      this.endGoal(`${names[userId] ?? "Someone"} stopped the standing goal. The coordinator no longer carries on by itself.`);
      return;
    }
    // More wakes: the count of failed checks starts again, and the loop goes on where it stopped.
    this.sql`UPDATE coordinator_goal SET extra_wakes = extra_wakes + ${GOAL_EXTRA_WAKES}, fails = 0 WHERE id = 1`;
    this.closeGoalCard(failsMoreLine(language));
    this.goalChanged();
    await this.wakeGoal("idle");
  }

  /** Schedule callback: the goal's end time came, or its fallback look while no thread is open. */
  async goalCheck(payload: { createdAt: string; repeat: boolean }): Promise<void> {
    const goal = this.getGoal();
    if (!goal || goal.createdAt !== payload.createdAt) return;
    if (Date.parse(goal.until) <= Date.now()) {
      await this.notifyCoordinator({ kind: "goal", reason: "end" });
      return;
    }
    if (!payload.repeat) return;
    if (await this.goalStalled()) await this.wakeGoal("idle");
    await this.schedule(GOAL_CHECK_SEC, "goalCheck", payload, { idempotent: false });
  }

  /**
   * A thread's turn ended and left it open (a reply, a question, a request). Callable over RPC by the
   * ThreadAgent. A look shortly after checks whether every open thread now sits idle.
   */
  async threadTurnEnded(): Promise<void> {
    await this.lookForIdle();
  }

  /** One look for idle threads after the observe delay, so the coordinator's own look at the replies comes first. */
  private async lookForIdle() {
    await this.schedule(OBSERVE_DELAY_SEC + IDLE_LAG_SEC, "idleCheck", null, { idempotent: true });
  }

  /**
   * Schedule callback: when no thread runs a turn or has one due, wakes the coordinator. With a goal
   * open, a goal wake (also when threads are still open but sit idle: counting open threads as work
   * kept a goal asleep for good once every open thread waited on a coordinator note). Without one, a
   * relay-only look at the idle threads' last words, so a thread waiting on a note from the
   * coordinator gets it (İsmail, 2026-11-28).
   */
  async idleCheck(): Promise<void> {
    // A coordinator turn still running may start or wake threads: look again once it is over.
    if (this.active.has(null)) {
      await this.schedule(OBSERVE_DELAY_SEC, "idleCheck", null, { idempotent: false });
      return;
    }
    const pending = this.sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM coordinator_inbox WHERE kind IN ('goal', 'stalled') AND id > ${this.coordinatorTaken}`[0]!.n;
    if (pending > 0) return;
    const idle = await this.idleThreads();
    if (!idle) return;
    const waiting = idle.filter((t) => !threadWaitsOnPerson(t));
    if (this.openGoal()) {
      if (idle.length === 0 || waiting.length > 0) await this.wakeGoal("idle");
      return;
    }
    await this.wakeForStall(waiting);
  }

  /**
   * The open threads when every one of them sits idle (no turn running or due); null while one works.
   * A thread that does not say what its turn does counts as working.
   */
  private async idleThreads(): Promise<Thread[] | null> {
    const open = this.listThreads().filter((t) => !t.resolved && !t.closeReason);
    if (open.length === 0) return open;
    const turns = await this.threadTurns(open);
    return open.every((t) => turns[t.id]?.state === "idle") ? open : null;
  }

  /**
   * Whether nothing moves the goal forward but the coordinator: every open thread idle, and none open
   * or one of them waiting on something other than a person (often a note from the coordinator).
   * Open threads that all wait on a person are left to them, as before.
   */
  private async goalStalled(): Promise<boolean> {
    const idle = await this.idleThreads();
    return !!idle && (idle.length === 0 || idle.some((t) => !threadWaitsOnPerson(t)));
  }

  /**
   * With no goal open, every thread idle and some not waiting on a person: a relay-only coordinator
   * turn with their last words. Only once for the same last words, and at most STALL_MAX_WAKES times
   * until a person writes, so two agents cannot keep each other going.
   */
  private async wakeForStall(waiting: Thread[]) {
    const last = waiting.flatMap((t) => {
      const [m] = this.sql<MessageRow>`
        SELECT * FROM messages WHERE thread_id = ${t.id} AND author_kind = 'agent' AND author_id = ${THREAD_AGENT_ID} AND body != ''
        ORDER BY seq DESC LIMIT 5`
        .map((r) => this.toMessage(r))
        .filter((m) => !isPlanMessage(m.body) && !parseVisualCheck(m.body) && !parseResearch(m.body));
      return m ? [{ threadId: t.id, messageId: m.id }] : [];
    });
    if (last.length === 0) return;
    const seen = last.map((l) => l.messageId).sort();
    const stall = this.ctx.storage.kv.get<StallState>(STALL_KEY) ?? { wakes: 0, seen: [] };
    if (stall.wakes >= STALL_MAX_WAKES || JSON.stringify(stall.seen) === JSON.stringify(seen)) return;
    this.ctx.storage.kv.put(STALL_KEY, { wakes: stall.wakes + 1, seen } satisfies StallState);
    for (const { threadId, messageId } of last) {
      const item: InboxItem = { kind: "thread", threadId, messageId };
      this.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES (${item.kind}, ${JSON.stringify(item)})`;
    }
    await this.notifyCoordinator({ kind: "stalled" });
  }

  /**
   * Counts an automatic goal wake before its turn: how the coordinator is to treat it, "end" once the
   * goal ran out of time or wakes. Null when the turn was not a goal wake or the goal is gone.
   */
  private takeGoalWake(inbox: InboxItem[]): "idle" | "end" | null {
    const wakes = inbox.flatMap((i) => (i.kind === "goal" ? [i.reason] : []));
    const goal = this.getGoal();
    if (wakes.length === 0 || !goal) return null;
    this.sql`UPDATE coordinator_goal SET wakes = wakes + 1 WHERE id = 1`;
    this.goalChanged();
    const over = wakes.includes("end") || Date.parse(goal.until) <= Date.now() || goal.wakes + 1 >= goalMaxWakes(goal) || goalBudgetOut(goal);
    return over ? "end" : "idle";
  }

  /** After a goal wake: a goal its last turn left open past its end is closed; idle wakes in a row end it too. */
  private settleGoal(wake: "idle" | "end" | null, wokenAt?: string) {
    const goal = this.getGoal();
    // A goal opened while the turn ran is not the one that woke it: its own turn settles it.
    if (!wake || !goal || goal.createdAt !== wokenAt) return;
    if (wake === "end") {
      const brief = goalCheckBrief(goal, "en");
      this.endGoal(
        (goalBudgetOut(goal)
          ? `The standing goal ended: its budget ran out (${goalSpendText(goal)}). Write in the chat to carry on.`
          : "The standing goal ended: its time or its limit of automatic turns ran out. Write in the chat to carry on.") + brief,
      );
      return;
    }
    if (this.coordinatorWork > 0) {
      this.sql`UPDATE coordinator_goal SET idle = 0 WHERE id = 1`;
      this.goalChanged();
      return;
    }
    if (goal.idle + 1 >= GOAL_MAX_IDLE) {
      this.endGoal("The standing goal ended: the coordinator found no further work for it. Write in the chat to carry on.");
      return;
    }
    this.sql`UPDATE coordinator_goal SET idle = idle + 1 WHERE id = 1`;
    this.goalChanged();
  }

  private recentRelays(): Relay[] {
    return this.sql<{ from_thread_id: string; to_thread_id: string; note: string; created_at: string }>`
      SELECT * FROM (SELECT * FROM coordinator_relays ORDER BY id DESC LIMIT ${RELAY_HISTORY}) ORDER BY id`.map((r) => ({
      fromThreadId: r.from_thread_id,
      toThreadId: r.to_thread_id,
      note: r.note,
      createdAt: r.created_at,
    }));
  }

  private async notifyCoordinator(item: InboxItem) {
    // A goal wake names the goal it is for, so a goal opened before the turn takes it is not woken by it.
    if (item.kind === "goal" && !item.goal) {
      const goal = this.getGoal();
      if (!goal) return;
      item = { ...item, goal: goal.createdAt };
    }
    this.sql`INSERT INTO coordinator_inbox (kind, payload) VALUES (${item.kind}, ${JSON.stringify(item)})`;
    await this.queue("coordinatorTurn", null);
  }

  /** Queue callback: one coordinator turn over everything in the inbox. */
  async coordinatorTurn(): Promise<void> {
    // What came in stays in the inbox; restoring the project queues a turn for it.
    if (this.isArchived()) return;
    const rows = this.sql<InboxRow>`SELECT * FROM coordinator_inbox WHERE id > ${this.coordinatorTaken} ORDER BY id`;
    if (rows.length === 0) return; // an earlier turn already took these
    const first = rows[0]!.id;
    const last = rows.at(-1)!.id;
    this.coordinatorTaken = last;
    const inbox = rows.map((r) => JSON.parse(r.payload) as InboxItem);
    const questions: TurnQuestions = {
      open: new Map(inbox.flatMap((i) => (i.kind === "question" ? [[i.questionId, { threadId: i.threadId }] as const] : []))),
      settled: new Set(),
    };
    // The rows stay until the turn is over: deleting them first lost a person's message whenever
    // the turn threw or the object restarted, since the queue's retry then found an empty inbox.
    try {
      await this.runCoordinatorTurn(inbox, questions);
    } catch (err) {
      if (this.coordinatorTaken === last) this.coordinatorTaken = first - 1;
      throw err;
    }
    // A question the turn left alone (the model skipped it, its call failed, or the coordinator could
    // not run at all) goes to the person rather than waiting for the timeout.
    for (const [id, { threadId }] of questions.open) {
      if (questions.settled.has(id)) continue;
      const agent = await getAgentByName(this.env.THREAD_AGENT, threadId);
      await agent.escalateQuestion(id).catch((err) => console.error("passing a question on failed", err));
    }
    this.sql`DELETE FROM coordinator_inbox WHERE id BETWEEN ${first} AND ${last}`;
  }

  private async runCoordinatorTurn(queued: InboxItem[], questions: TurnQuestions): Promise<void> {
    const allowed = await canUseCoordinator(this.env, this.name);
    if (!allowed.ok) {
      this.sendMessage({ threadId: null, authorKind: "system", authorId: SYSTEM_ID, body: allowed.reason });
      return;
    }
    // On a member's computer when the project says so and it can run now; else the server's model.
    const cli = await coordinatorTarget(this.env, this.name).catch((err: unknown) => ({
      ok: false as const,
      reason: String(err),
      fallback: { cli: "", reason: "failed" } satisfies CoordinatorFallback,
    }));
    if (cli && !cli.ok) console.warn("coordinator works with the server's model this turn:", cli.reason);
    let llm: ProviderResult | null = null;
    if (!cli?.ok) {
      llm = await projectProvider(this.env, this.name);
      if (!llm.ok) {
        this.sendMessage({ threadId: null, authorKind: "system", authorId: SYSTEM_ID, body: llm.reason });
        return;
      }
    }

    // The goal as this turn reads it, all at once before anything is awaited: the wakes it takes, the
    // prompt's text, the CLIs and the person a thread for it works for, and the goal its wake settles.
    // A wake queued for a goal that was replaced since is dropped; another goal opened during the turn
    // is left to its own turn.
    const shownGoal = this.getGoal();
    const inbox = dropStaleGoalWakes(queued, shownGoal?.createdAt);
    if (inbox.length === 0) return;
    const goalWake = this.takeGoalWake(inbox);
    const shownGoalClis = shownGoal ? this.goalClis() : [];
    // The goal finish_goal may end: the one shown, or one this turn opens with set_goal.
    const finishable = { at: shownGoal?.createdAt };
    this.coordinatorWork = 0;
    this.setActivity(null, true);
    try {
      const { projectName, names } = await this.directory();
      const chat = this.sql<MessageRow>`
        SELECT * FROM (SELECT * FROM messages WHERE thread_id IS NULL ORDER BY seq DESC LIMIT ${COORDINATOR_HISTORY})
        ORDER BY seq`.map((r) => this.toMessage(r));
      const reacted = new Set<string>();
      const threadUpdates = inbox.flatMap((item) => {
        if (item.kind !== "thread") return [];
        const thread = this.getThread(item.threadId);
        const message = this.getMessage(item.messageId);
        return thread && message ? [{ thread, message }] : [];
      });
      const onlyThreadUpdates = onlyObserving(inbox);
      const stalled = inbox.some((i) => i.kind === "stalled");
      // Picking among the CLIs an ask offers goes by how much of their limits the computer reports used.
      const fresh = new Set(inbox.flatMap((i) => (i.kind === "message" ? [i.messageId] : [])));
      // The offer a thread on the coordinator's own post inherits: the newest new ask's, else in a turn only
      // the goal woke, the goal's. Picking among the goal's goes by its setter's computer.
      const openGoal = shownGoal && Date.parse(shownGoal.until) > Date.now() ? shownGoal : null;
      const goalClis = openGoal ? shownGoalClis : [];
      const onlyGoal = goalTurn(inbox);
      const askClis = askOffer(chat, fresh, goalClis, onlyGoal);
      // Each offer's limits come from the computer it runs on: a new ask's from its author's own, the
      // goal's from its setter's own (none when that person has no computer in the project).
      const ownClis = async (userId: string) => {
        const computer = await workspaceClis(this.env, this.name, { ownerId: userId });
        return computer?.ownerId === userId ? computer.clis : [];
      };
      const askers = [...new Set(chat.filter((m) => fresh.has(m.id) && m.authorKind === "user" && (m.clis?.length ?? 0) > 1).map((m) => m.authorId))];
      const askerClis = Object.fromEntries(await Promise.all(askers.map(async (id) => [id, await ownClis(id)] as const)));
      const goalComputerClis = openGoal && goalClis.length > 1 ? await ownClis(openGoal.createdBy) : undefined;
      // The goal this turn shows the coordinator: a thread for it starts only while that same goal is open.
      const turnGoal = openGoal ? { createdAt: openGoal.createdAt, createdBy: openGoal.createdBy, clis: goalClis, auto: onlyGoal && askClis === goalClis } : null;
      const threads = this.listThreads();
      const since = listedSince(new Date());
      // Words from a thread that read outside text show as such, and the turn changes no memory or routines.
      const marked = this.markedThreads();
      const fromMarked = fromMarkedThread(inbox, marked);
      const promptInput: Parameters<typeof coordinatorPrompt>[0] = {
        projectName,
        names,
        chat,
        threads,
        turns: await this.threadTurns(threads),
        routines: this.listRoutines(),
        goal: shownGoal,
        goalWake,
        inbox,
        threadUpdates,
        finished: this.finishedThreads(inbox),
        relays: this.recentRelays(),
        knowledge: this.knowledge.snapshot(),
        now: new Date(),
        defaultTimezone: this.defaultTimezone(),
        askerClis,
        goalClis,
        goalComputerClis,
        listedSince: since,
        candidates: this.threadCandidates(inbox, threads, since),
        marked,
      };
      const prompt = coordinatorPrompt(promptInput);
      // Which part of the prompt grows, turn by turn; the cached share of each call is in usage_events.
      console.log("coordinator prompt", JSON.stringify({ project: this.name, total: prompt.length, sections: promptSections(prompt) }));
      // The same tools either way; each way of working counts its own usage for the messages it posts.
      // `operator`: the person whose computer runs the turn's CLI (see coordinatorHost).
      const tools = (meter: StatsMeter, operator: string | null = null) =>
        [
          ...coordinatorTools(
            this.coordinatorHost(meter, this.followUpFor(inbox), questions, reacted, this.startedFor(inbox), askClis, this.homeAsks(inbox), turnGoal, operator),
            this.knowledgeHost({ kind: "agent", id: COORDINATOR_ID }),
            { onlyThreadUpdates, stalled },
          ),
          // Listed in every turn for the prompt cache (see coordinatorTools), refused when only observing.
          ...[...routineTools(this.routineHost(null, operator ?? "agent")), ...goalTools(this.goalHost((body) => this.coordinatorPost(body, meter), finishable))].map(
            (t) => (onlyThreadUpdates ? observingOnly(t) : t),
          ),
        ].map((t): Tool => (fromMarked && GUARDED_TOOLS.has(t.name) ? { ...t, run: async () => MARKED_TURN_REFUSAL } : t));
      // Something to answer, which a turn that called no tool at all has surely missed (its CLI never reached Myrel).
      const expectsTools = !onlyThreadUpdates;
      // The project set its CLI and the server's model answers after all: its messages say why.
      const handled = cli?.ok ? await this.cliCoordinatorTurn(cli.target, fitCoordinatorPrompt(promptInput, MAX_TASK_TEXT), tools, expectsTools, this.turnRequester(inbox)) : (cli?.fallback ?? null);
      if (handled !== true) {
        llm ??= await projectProvider(this.env, this.name);
        if (!llm.ok) throw new Error(llm.reason);
        const meter = new TurnMeter(llm.provider.model);
        await runLoop({
          provider: meteredForTurn(
            llm.provider,
            this.env,
            { projectId: this.name, threadId: null, userId: this.turnRequester(inbox), agent: "coordinator" },
            meter,
          ),
          system: COORDINATOR_SYSTEM,
          prompt,
          tools: tools(withFallback(meter, handled)),
          maxSteps: 8,
          // One key per project: its turns share the system prompt, tools and most of the prompt.
          cacheKey: this.name,
        });
      }
      // People always see that an edit was seen, even when the model skipped the reaction.
      for (const item of inbox) {
        if (item.kind === "edited" && !reacted.has(item.messageId) && this.getMessage(item.messageId)) {
          this.addReaction({ messageId: item.messageId, emoji: SEEN_EMOJI, authorKind: "agent", authorId: COORDINATOR_ID });
          reacted.add(item.messageId);
        }
      }
    } catch (err) {
      this.ctx.waitUntil(reportError(this.env, "agent", "coordinator turn", err));
      this.sendMessage({
        threadId: null,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body: `The coordinator could not answer: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      this.settleGoal(goalWake, shownGoal?.createdAt);
      this.setActivity(null, false);
    }
  }

  /**
   * One coordinator turn with the CLI on a member's computer (ProjectSettings.coordinator): the runner
   * starts it without its own tools, with only these tools on the coordinator's MCP endpoint, and this
   * waits for it to end. True when the CLI handled the turn; why not when it could not start or stopped
   * before it changed anything, so the server's model handles the same turn instead. A CLI that changed
   * something (posted, started a thread) and then failed is not repeated: people hear that it stopped.
   *
   * It waits inside the queue's callback on purpose: the turn's tools keep what it did in memory (the
   * questions it settled, the posts it made), and the callback keeps the object in memory until it ends.
   */
  private async cliCoordinatorTurn(
    target: CoordinatorTarget,
    prompt: string,
    tools: (meter: StatsMeter, operator: string | null) => Tool[],
    expectsTools: boolean,
    requester: string | null,
  ): Promise<true | CoordinatorFallback> {
    const startedAt = new Date();
    let outcome: TurnRow["outcome"] = "failed";
    let ran = false;
    const meter = new CliMeter(target.cli, target.workspace.runnerName);
    // What the computer or CLI said goes along, first line only: a bare "failed" tells nobody what to fix.
    const fallback = (reason: CoordinatorFallbackReason, said?: string): CoordinatorFallback => {
      const detail = said?.trim().split("\n")[0]?.trim().slice(0, 300);
      return { cli: target.cli, computer: target.workspace.runnerName, reason, ...(detail && { detail }) };
    };
    const { token, hash } = await newAgentToken();
    const taskId = createId("task");
    let calls = 0;
    let acted = false;
    // Whoever runs the CLI decides what its tools do, so what they start or send works for that person.
    const wrapped = tools(meter, target.by).map(
      (t): Tool => ({
        ...t,
        run: async (input) => {
          calls++;
          const out = await t.run(input);
          if (!READ_ONLY_COORDINATOR_TOOLS.has(t.name)) acted = true;
          return out;
        },
      }),
    );
    let finish: (end: CliCoordinatorEnd) => void = () => {};
    const ended = new Promise<CliCoordinatorEnd>((resolve) => (finish = resolve));
    this.cliTurns.set(taskId, { hash, tools: wrapped, meter, finish });
    const runner = await getAgentByName(this.env.RUNNER_AGENT, target.workspace.runnerId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const started = await runner.startTask({
        taskId,
        projectId: this.name,
        // Required by the protocol; the runner keeps no worktree or session for a coordinator turn.
        threadId: createId("thread"),
        folder: target.workspace.path,
        cli: target.cli,
        prompt,
        agent: { mcpPath: `/api/coordinator-mcp/${this.name}`, token },
        coordinator: { system: `${COORDINATOR_SYSTEM}\n\n${CLI_COORDINATOR_NOTE}` },
        ...(target.model && { model: target.model }),
        ...(target.account && { account: target.account }),
      });
      if (!started.ok) {
        console.warn("the coordinator's CLI could not start:", started.reason);
        return fallback("not_started", started.reason);
      }
      ran = true;
      const timeout = new Promise<CliCoordinatorEnd>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, result: "It took too long.", timedOut: true }), CLI_COORDINATOR_TURN_MS);
      });
      const end = await Promise.race([ended, timeout]);
      if (end.timedOut) await runner.cancelTask(taskId).catch(() => {});
      if (end.ok) outcome = "done";
      if (end.ok && (calls > 0 || !expectsTools)) return true;
      if (!acted) {
        console.warn("the coordinator's CLI ended without handling the turn:", end.result.slice(0, 300));
        return end.timedOut ? fallback("timeout") : fallback(end.ok ? "no_answer" : "failed", end.result);
      }
      const name = CLI_NAMES[target.cli];
      const reason = end.result.trim().split("\n")[0]?.slice(0, 300) || "no reason given";
      this.sendMessage({
        threadId: null,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body: `The coordinator's ${name} on ${target.workspace.runnerName} stopped before it finished: ${reason}`,
      });
      return true;
    } finally {
      clearTimeout(timer);
      this.cliTurns.delete(taskId);
      if (ran) {
        const { model, usage } = meter.total();
        await recordTurn(this.env.DB, {
          id: taskId,
          projectId: this.name,
          threadId: null,
          userId: requester,
          runtime: "local",
          harness: target.cli,
          model,
          startedAt,
          endedAt: new Date(),
          outcome,
          ...turnFigures(usage),
        }).catch((err) => console.error("turn stats", err));
      }
    }
  }

  /**
   * One MCP message from the coordinator's CLI (POST /api/coordinator-mcp/:projectId). Only a running
   * CLI turn's token opens it, and only for that turn's tools. Callable over RPC.
   */
  async coordinatorMcp(token: string, body: unknown): Promise<{ ok: false } | { ok: true; answer: object | null }> {
    const hash = await hashAgentToken(token);
    for (const turn of this.cliTurns.values()) {
      if (sameHash(turn.hash, hash)) return { ok: true, answer: await handleMcp(turn.tools, { name: "myrel", version: "1" }, body) };
    }
    return { ok: false };
  }

  /** The usage a coordinator CLI turn reported so far, from its runner. Callable over RPC. */
  coordinatorCliUsage(taskId: string, usage: CliUsage): void {
    this.cliTurns.get(taskId)?.meter.update(usage);
  }

  /** A coordinator CLI turn ended on its computer (or its runner restarted). Callable over RPC. */
  coordinatorTaskDone(taskId: string, end: { ok: boolean; result: string }): void {
    this.cliTurns.get(taskId)?.finish(end);
  }

  /** The person whose message this coordinator turn answers, for usage attribution. */
  private turnRequester(inbox: InboxItem[]): string | null {
    for (const item of inbox) {
      const m = item.kind === "message" || item.kind === "edited" ? this.getMessage(item.messageId) : null;
      if (m?.authorKind === "user") return m.authorId;
    }
    // A goal wake works for the person who set the goal.
    if (inbox.some((i) => i.kind === "goal")) return this.getGoal()?.createdBy ?? null;
    return null;
  }

  /**
   * Who a follow-up this coordinator turn forwards to a thread is for: the one person whose project
   * chat messages (or routine) it answers. Null when that is not one person (several wrote, or no
   * one did), so the thread then works without anyone's own computer or connectors rather than
   * with those of whoever wrote in it before. Decided here from the inbox, never by the model.
   */
  private forwardedFor(inbox: InboxItem[]): string | null {
    const people = new Set<string>();
    for (const item of inbox) {
      if (item.kind === "message" || item.kind === "edited") {
        const m = this.getMessage(item.messageId);
        if (m?.authorKind === "user") people.add(m.authorId);
      } else if (item.kind === "routine") {
        // One Myrel made for itself is nobody's ask (see personalAsk): it leaves the others' person as is.
        if (!this.personalAsk(item)) continue;
        const routine = this.getRoutine(item.routineId);
        people.add(routine?.createdBy ?? "");
      } else if (item.kind === "goal") {
        people.add(this.getGoal()?.createdBy ?? "");
      }
    }
    const [only] = people;
    return people.size === 1 && only ? only : null;
  }

  /**
   * Who a follow-up this turn forwards to a thread is for, as forwardedFor. Undefined when no person
   * or routine asked anything this turn (the coordinator passes on what another thread reported or
   * decided): the note is then not someone's ask, and the thread keeps working for the person it
   * already works for, on their computer and with its CLI, rather than for nobody in the cloud.
   */
  private followUpFor(inbox: InboxItem[]): string | null | undefined {
    const asked = inbox.some((item) => {
      if (item.kind === "goal") return true;
      if (item.kind === "routine") return this.personalAsk(item);
      if (item.kind !== "message" && item.kind !== "edited") return false;
      return this.getMessage(item.messageId)?.authorKind === "user";
    });
    return asked ? this.forwardedFor(inbox) : undefined;
  }

  /**
   * A routine run is someone's ask unless Myrel made the routine itself (createdBy "agent": the
   * coordinator's own check-ins, say). Such a run is like the coordinator passing on news: the
   * threads it follows up keep working for their person, on their computer with their CLI, instead
   * of for nobody in the cloud. A routine whose author is gone still counts, as nobody's.
   */
  private personalAsk(item: Extract<InboxItem, { kind: "routine" }>): boolean {
    return this.getRoutine(item.routineId)?.createdBy !== "agent";
  }

  /**
   * Who a thread this coordinator turn opens on its own message works for: as forwardedFor, but a
   * thread's request counts for the person that thread works for. So a thread the coordinator opens
   * because another thread reported something runs where that one did (their computer), not in the
   * cloud as a thread nobody asked for. A thread opened on a person's message works for its author.
   */
  private startedFor(inbox: InboxItem[]): string | null {
    const requests = inbox.filter((i) => i.kind === "request");
    if (requests.length === 0) return this.forwardedFor(inbox);
    const asked = inbox.filter(
      (i) => i.kind === "message" || i.kind === "edited" || (i.kind === "routine" && this.personalAsk(i)) || i.kind === "goal",
    );
    const people = new Set(requests.map((r) => r.actor ?? ""));
    if (asked.length > 0) people.add(this.forwardedFor(asked) ?? "");
    const [only] = people;
    return people.size === 1 && only ? only : null;
  }

  /** A coordinator message in the project chat, carrying the turn's usage so far. */
  private coordinatorPost(body: string, meter?: StatsMeter, relay?: MessageRelay): Message {
    return this.sendMessage({
      threadId: null,
      authorKind: "agent",
      authorId: COORDINATOR_ID,
      body,
      ...(relay && { relay }),
      ...(meter && { stats: meter.take() ?? undefined }),
    });
  }

  /**
   * Every thread with the words it can be found by (title, the ask it started on, its brief), for the
   * coordinator's search, the candidates under new messages and start_thread's look at earlier work.
   */
  private threadSearch(): { index: ThreadIndex; byId: Map<string, Thread>; pick: (found: { id: string }[]) => ThreadCandidate[] } {
    const byId = new Map(this.listThreads().map((t) => [t.id, t]));
    const roots = new Map(
      this.sql<{ id: string; body: string | null; author_kind: string | null }>`
        SELECT t.id AS id, m.body AS body, m.author_kind AS author_kind FROM threads t LEFT JOIN messages m ON m.id = t.root_message_id`.map((r) => [
        r.id,
        { body: r.body ?? "", person: r.author_kind === "user" },
      ]),
    );
    const briefs = new Map<string, string>();
    for (const r of this.sql<{ thread_id: string; note: string | null }>`SELECT thread_id, json_extract(relay, '$.note') AS note FROM messages
      WHERE thread_id IS NOT NULL AND relay IS NOT NULL AND json_extract(relay, '$.kind') = 'brief' ORDER BY seq`) {
      if (r.note && !briefs.has(r.thread_id)) briefs.set(r.thread_id, r.note.slice(0, SEARCH_BRIEF_MAX));
    }
    const index = new ThreadIndex(
      [...byId.values()].map((t) => ({ id: t.id, title: t.title, text: `${roots.get(t.id)?.body.slice(0, SEARCH_BRIEF_MAX) ?? ""}\n${briefs.get(t.id) ?? ""}` })),
    );
    // What a thread was asked: the person's own words, or the brief when it started on a post of Myrel's.
    const ask = (id: string) => {
      const root = roots.get(id);
      return (root?.person ? root.body : briefs.get(id) || root?.body) ?? "";
    };
    const pick = (found: { id: string }[]) => found.flatMap((f) => (byId.has(f.id) ? [{ thread: byId.get(f.id)!, ask: ask(f.id) }] : []));
    return { index, byId, pick };
  }

  /** Earlier threads, left out of the coordinator's list, whose words match each new message of the turn. */
  private threadCandidates(inbox: InboxItem[], threads: Thread[], since: string): Record<string, ThreadCandidate[]> {
    const earlier = new Set(threads.filter((t) => t.resolved && t.updatedAt < since).map((t) => t.id));
    const asks = inbox.flatMap((i) => (i.kind === "message" || i.kind === "routine" || i.kind === "edited" ? [i.messageId] : []));
    if (earlier.size === 0 || asks.length === 0) return {};
    const search = this.threadSearch();
    const out: Record<string, ThreadCandidate[]> = {};
    for (const id of new Set(asks)) {
      const message = this.getMessage(id);
      if (!message || message.threadId) continue;
      const found = search.index.search(message.body.slice(0, CANDIDATE_QUERY_MAX), { limit: CANDIDATES_MAX, minScore: CANDIDATE_SCORE, minShared: 2, among: earlier });
      if (found.length) out[id] = search.pick(found);
    }
    return out;
  }

  private coordinatorHost(
    meter?: StatsMeter,
    /** Who a follow-up this turn forwards is for (see followUpFor); undefined when nobody asked for it. */
    forwardedFor?: string | null,
    questions: TurnQuestions = { open: new Map(), settled: new Set() },
    /** Collects the messages the coordinator reacted to this turn. */
    reacted?: Set<string>,
    startedFor: string | null = null,
    /** The CLIs the turn's new ask offered, for threads split off it onto the coordinator's own posts. */
    askClis: string[] = [],
    /** Messages sent from people's home pages this turn takes: a thread it passes them on to joins their status cards. */
    homeAsks: string[] = [],
    /**
     * The open goal as this turn showed it: who set it, when, and the CLIs it was set with, for a thread
     * that carries it on (start_thread's for_goal; `auto`: the turn's own offer is the goal's, as only
     * the goal woke it). A thread for it starts only while that same goal is still the open one.
     */
    turnGoal: { createdAt: string; createdBy: string; clis: string[]; auto: boolean } | null = null,
    /**
     * The person whose computer runs this turn's CLI (ProjectSettings.coordinator), null with the
     * server's model. They control what its tools say, so every thread it starts works for them and
     * every note it sends a thread goes as their ask (forwarded, see ThreadWake): a thread working for
     * someone else holds it for a turn of its own, which then works for this person.
     */
    operator: string | null = null,
  ): CoordinatorHost {
    const byOperator = operator ? ({ forwardedFor: operator } as const) : {};
    // Built on the first search of the turn: most turns never search.
    let search: ReturnType<ProjectAgent["threadSearch"]> | null = null;
    const threadSearch = () => (search ??= this.threadSearch());
    // The posts made this turn: a thread on one of them splits off the ask this turn routes.
    const posted = new Set<string>();
    const post = (body: string, relay?: MessageRelay) => {
      const m = this.coordinatorPost(body, meter, relay);
      posted.add(m.id);
      return m;
    };
    // The line in the thread where a note arrived, so people can open what the coordinator said.
    const relayInThread = (relay: MessageRelay, body: string) =>
      this.sendMessage({ threadId: relay.threadId, authorKind: "agent", authorId: COORDINATOR_ID, body, relay });
    // A question is settled once per turn, whichever way; the thread agent knows if it already went to people.
    const openQuestion = async (questionId: string) => {
      const q = questions.open.get(questionId);
      if (!q) throw new Error(`No question ${questionId} in this turn.`);
      if (questions.settled.has(questionId)) throw new Error(`Question ${questionId} is already handled.`);
      questions.settled.add(questionId);
      return { threadId: q.threadId, agent: await getAgentByName(this.env.THREAD_AGENT, q.threadId) };
    };
    return {
      getMessage: (id) => this.getMessage(id),
      checkGoalThread: (root, forGoal) => {
        const own = root.authorKind === "agent" && root.authorId === COORDINATOR_ID && posted.has(root.id);
        // A thread carrying the goal on works for its setter: only on a post of this turn made for it.
        if (forGoal && !own) throw new Error("for_goal goes only with a post of yours from this turn (post_message first); leave it out on anyone else's message.");
        if (!(forGoal || (turnGoal?.auto && own))) return;
        if (!turnGoal) throw new Error("No standing goal is open: leave for_goal out.");
        // Someone opened another goal meanwhile: the CLIs and the person this turn read belong to the old one.
        if (this.openGoal()?.createdAt !== turnGoal.createdAt) throw new Error("The standing goal changed during this turn. Start no thread for the old one; the new goal wakes you itself.");
      },
      offeredClis: (root, forGoal) => offeredFor(root, posted, askClis, forGoal ? (turnGoal?.clis ?? []) : undefined),
      getThread: (id) => this.getThread(id),
      threadForRoot: (messageId) => this.listThreads().find((t) => t.rootMessageId === messageId) ?? null,
      post,
      react: (messageId, emoji) => {
        reacted?.add(messageId);
        this.addReaction({ messageId, emoji, authorKind: "agent", authorId: COORDINATOR_ID });
      },
      startThread: async ({ rootMessageId, title, brief, ack, projectAck, cli, runner, forGoal, suggestion }) => {
        if (suggestion) {
          const suggested = this.suggestedCard(suggestion.messageId)?.card.threads[suggestion.index];
          if (!suggested) throw new Error("No open card of suggested threads has that number; leave suggestion out.");
          if (suggested.threadId) throw new Error(`That suggestion already started thread ${suggested.threadId}; use message_thread.`);
        }
        const goal = this.openGoal();
        if (goal && (goal.threads >= GOAL_MAX_THREADS || goal.wakes >= goalMaxWakes(goal) || goalBudgetOut(goal))) {
          throw new Error("The standing goal reached its limit. Start no more threads for it; call finish_goal with a summary for the person.");
        }
        const threadId = createId("thread");
        if (goal) {
          // Its usage counts toward the goal's budget from now on.
          this.sql`UPDATE coordinator_goal SET threads = threads + 1, thread_ids = json_insert(thread_ids, '$[#]', ${threadId}) WHERE id = 1`;
          this.goalChanged();
        }
        this.coordinatorWork++;
        // The id comes first so the "on it" line can carry the brief before the thread exists.
        const relay: MessageRelay = { kind: "brief", threadId, note: brief };
        // The project-chat line goes first so the card can sit under it: ask, "on it", card.
        const ackMessage = projectAck ? post(projectAck, relay) : null;
        const thread = this.createThread(rootMessageId, title, ackMessage?.id ?? null, relay.threadId, cli ?? null, runner ?? null);
        if (suggestion) this.suggestionStarted(suggestion.messageId, suggestion.index, thread.id);
        relayInThread(relay, ack || relayLine("brief", brief));
        const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
        // A thread carrying the goal on works for the person who set it, whoever else asked this turn.
        await agent.start({ projectId: this.name, threadId: thread.id, brief, actor: operator ?? (forGoal && turnGoal ? turnGoal.createdBy : startedFor) });
        return thread;
      },
      findDuplicate: (messageId) => this.findDuplicateThread(messageId),
      searchThreads: (query, limit) => {
        const search = threadSearch();
        return search.pick(search.index.search(query, { limit, minShared: 1 }));
      },
      similarEarlier: (rootMessageId, title) => {
        const search = threadSearch();
        const since = listedSince(new Date());
        const earlier = new Set([...search.byId.values()].filter((t) => t.resolved && t.updatedAt < since && t.rootMessageId !== rootMessageId).map((t) => t.id));
        return search.pick(search.index.search(title, { limit: CANDIDATES_MAX, minScore: EARLIER_SCORE, minShared: 2, among: earlier }));
      },
      closeThread: (threadId, input) => this.closeThread(threadId, { ...input, by: "coordinator" }),
      messageThread: async (threadId, note, kind, interrupt) => {
        const thread = this.getThread(threadId);
        this.coordinatorWork++;
        // Reopened right away, so the card stops reading "Resolved" before the thread's turn starts.
        const reopened = !!thread?.resolved;
        if (reopened) this.updateThread(threadId, { resolved: false, status: "working" });
        relayInThread({ kind, threadId, note }, relayLine(kind, note));
        if (kind === "follow_up") this.linkHomeAsks(homeAsks, threadId);
        // A forwarded ask works for whoever asked it; an answer to the thread's own request changes nothing.
        const wake = {
          kind: "coordinator",
          note,
          reopened,
          ...(kind === "follow_up" && forwardedFor !== undefined && { forwardedFor }),
          ...byOperator,
        } as const;
        if (interrupt) return (await getAgentByName(this.env.THREAD_AGENT, threadId)).coordinatorInterrupt(wake);
        await this.wakeThread(threadId, wake);
      },
      answerQuestion: async (questionId, answer, source) => {
        const { threadId, agent } = await openQuestion(questionId);
        const taken = await agent.answeredQuestion(questionId);
        if (!taken) throw new Error("That question already went to the person (it waited too long). Leave it.");
        const line = answerLine(answer, source, taken.question);
        relayInThread({ kind: "answer", threadId, note: `${taken.question}\n\n→ **${answer}** · ${source}` }, line);
        await this.wakeThread(threadId, {
          kind: "coordinator",
          note: `The coordinator answered your question "${taken.question}" from what the project already settles: ${answer} (source: ${source}). Carry on with it; people see the answer in the thread and can still change it there.`,
          answered: questionId,
          ...byOperator,
        });
      },
      askPerson: async (questionId, note) => {
        const { agent } = await openQuestion(questionId);
        if (!(await agent.escalateQuestion(questionId, note))) throw new Error("That question already went to the person.");
      },
      relay: async (fromThreadId, toThreadId, note, interrupt) => {
        const from = this.getThread(fromThreadId);
        const to = this.getThread(toThreadId);
        if (!from) throw new Error(`No thread ${fromThreadId}.`);
        if (!to) throw new Error(`No thread ${toThreadId}.`);
        if (from.id === to.id) throw new Error("A thread already knows its own work; relay only to another thread.");
        // A finished thread is not woken for news; redoing its work is a new ask from a person.
        if (to.resolved) throw new Error(`"${to.title}" is resolved; do not relay to it.`);
        const since = new Date(Date.now() - RELAY_COOLDOWN_MS).toISOString();
        const [recent] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM coordinator_relays WHERE created_at > ${since}
          AND ((from_thread_id = ${from.id} AND to_thread_id = ${to.id}) OR (from_thread_id = ${to.id} AND to_thread_id = ${from.id}))`;
        // Telling a thread that the work it waits on is finished is new, even right after the last note.
        const [lastNote] = this.sql<{ at: string }>`SELECT MAX(created_at) AS at FROM coordinator_relays
          WHERE (from_thread_id = ${from.id} AND to_thread_id = ${to.id}) OR (from_thread_id = ${to.id} AND to_thread_id = ${from.id})`;
        const finishedSince = from.resolved && !!lastNote?.at && from.updatedAt > lastNote.at;
        if (recent!.n > 0 && !finishedSince) {
          throw new Error(`You already relayed between "${from.title}" and "${to.title}" in the last few minutes; do not relay again.`);
        }
        // The prompt shows older notes only in part, so the same note is caught here rather than by the model.
        const sent = this.sql<{ note: string; created_at: string }>`SELECT note, created_at FROM coordinator_relays
          WHERE from_thread_id = ${from.id} AND to_thread_id = ${to.id}`.find((r) => overlap(r.note, note) >= RELAY_SAME);
        if (sent) {
          throw new Error(`You already sent "${to.title}" this note about "${from.title}" on ${sent.created_at.slice(0, 10)}; do not send it again.`);
        }
        this.sql`INSERT INTO coordinator_relays (from_thread_id, to_thread_id, note, created_at)
          VALUES (${from.id}, ${to.id}, ${note}, ${new Date().toISOString()})`;
        // Waking a thread that waited on a note moves a standing goal along as much as starting one.
        this.coordinatorWork++;
        relayInThread({ kind: "relay", threadId: to.id, fromThreadId: from.id, note }, relayLine("relay", note, from.title));
        const wake = { kind: "coordinator", note: `From the "${from.title}" thread: ${note}`, ...byOperator } as const;
        if (interrupt) return (await getAgentByName(this.env.THREAD_AGENT, to.id)).coordinatorInterrupt(wake);
        await this.wakeThread(to.id, wake);
      },
    };
  }

  // ---- Knowledge (instructions, memory, files) ---------------------------
  // Thin RPC surface over KnowledgeStore for the API routes and thread agents.

  getInstructions() {
    return this.knowledge.getInstructions();
  }

  setInstructions(text: string, by: Author) {
    return this.knowledge.setInstructions(text, by);
  }

  listMemory() {
    return this.knowledge.listMemory();
  }

  getMemory(name: string) {
    return this.knowledge.getMemory(name);
  }

  putMemory(name: string, input: { description: string; content: string }, by: Author) {
    return this.knowledge.putMemory(name, input, by);
  }

  markMemory(name: string, input: MarkMemoryInput) {
    return this.knowledge.markMemory(name, input);
  }

  deleteMemory(name: string) {
    return this.knowledge.deleteMemory(name);
  }

  listFiles(prefix = "") {
    return this.knowledge.listFiles(prefix);
  }

  getFile(path: string) {
    return this.knowledge.getFile(path);
  }

  recordFile(file: { path: string; size: number; contentType: string }, by: Author, marked: string | null = null) {
    return this.knowledge.recordFile(file, by, marked);
  }

  /** The marked thread that last wrote this file, if one did. Callable over RPC. */
  fileMarked(path: string): string | null {
    return this.knowledge.fileMarked(path);
  }

  /** Bytes the project's files take, leaving out `except`. Callable over RPC. */
  filesBytes(except?: string) {
    return this.knowledge.filesBytes(except);
  }

  forgetFile(path: string) {
    return this.knowledge.forgetFile(path);
  }

  moveFiles(from: string, to: string) {
    return this.knowledge.moveFiles(from, to);
  }

  deleteFolder(folder: string) {
    return this.knowledge.deleteFolder(folder);
  }

  /** Attachments for a message, from project file paths; throws on a path with no file. */
  attachmentsFor(paths: string[]) {
    return this.knowledge.attachmentsFor(paths.map(normalizeFilePath));
  }

  async readFileText(path: string): Promise<{ found: boolean; text: string | null; size: number }> {
    const file = this.knowledge.getFile(path);
    if (!file) return { found: false, text: null, size: 0 };
    return { found: true, text: await this.knowledge.readText(path), size: file.size };
  }

  /** Callable over RPC, like readFileText. */
  searchFileText(query: string, prefix: string) {
    return this.knowledge.searchText(query, prefix);
  }

  writeFileText(path: string, content: string, by: Author, marked: string | null = null) {
    return this.knowledge.writeText(path, content, by, marked);
  }

  // ---- Memory upkeep -----------------------------------------------------
  // After enough threads finish, a thread checks the notes against the project (memory-upkeep.ts).

  private upkeepMode(): MemoryUpkeepMode {
    return MemoryUpkeepMode.catch("auto").parse(this.knowledge.getSetting(UPKEEP_KEYS.mode));
  }

  /** The upkeep thread, while it is still open. */
  private openUpkeepThread(): Thread | null {
    const id = this.knowledge.getSetting(UPKEEP_KEYS.threadId);
    const thread = id ? this.getThread(id) : null;
    return thread && !thread.resolved ? thread : null;
  }

  /** Tasks run on a local folder's CLI (not forced to the cloud): upkeep then costs no plan usage. */
  private async runsLocally(): Promise<boolean> {
    // Upkeep set to the cloud in the Models tab: someone agreed to spend plan usage on it.
    if ((await upkeepPlacement(this.env, this.name))?.runner.id === CLOUD_RUNNER) return true;
    const [row] = await createDb(this.env.DB)
      .select({ taskTarget: schema.projects.taskTarget })
      .from(schema.projects)
      .where(eq(schema.projects.id, this.name));
    if (row?.taskTarget === "cloud") return false;
    return !!(await workspaceClis(this.env, this.name));
  }

  async memoryUpkeep(): Promise<MemoryUpkeepState> {
    const mode = this.upkeepMode();
    return {
      mode,
      active: upkeepActive(mode, await this.runsLocally()),
      lastRunAt: this.knowledge.getSetting(UPKEEP_KEYS.lastRunAt),
      threadsSince: Number(this.knowledge.getSetting(UPKEEP_KEYS.threadsSince) ?? 0),
      threadsNeeded: UPKEEP_THREADS,
      threadId: this.openUpkeepThread()?.id ?? null,
    };
  }

  async setMemoryUpkeepMode(mode: MemoryUpkeepMode): Promise<MemoryUpkeepState> {
    this.knowledge.setSetting(UPKEEP_KEYS.mode, mode);
    this.emit({ type: "knowledge.changed", kind: "memory" });
    return this.memoryUpkeep();
  }

  /** A thread finished: count it, and start upkeep once it is due. The upkeep thread itself does not count. */
  private async countForUpkeep(threadId: string) {
    if (this.isArchived() || threadId === this.knowledge.getSetting(UPKEEP_KEYS.threadId)) return;
    const threadsSince = Number(this.knowledge.getSetting(UPKEEP_KEYS.threadsSince) ?? 0) + 1;
    this.knowledge.setSetting(UPKEEP_KEYS.threadsSince, String(threadsSince));
    const lastRunAt = this.knowledge.getSetting(UPKEEP_KEYS.lastRunAt);
    if (!upkeepDue({ threadsSince, lastRunAt, now: new Date() })) return;
    if (this.openUpkeepThread() || !this.hasNotes()) return;
    if (!upkeepActive(this.upkeepMode(), await this.runsLocally())) return;
    const placement = await upkeepPlacement(this.env, this.name);
    // Its computer is offline: the next finished thread tries again, rather than a thread that cannot start.
    if (placement && !placement.online) return;
    // A local folder's owner runs it on their own CLI; otherwise it works for the project's owner.
    const actor = placement?.actor ?? (await workspaceClis(this.env, this.name))?.ownerId ?? (await this.projectOwner());
    await this.startUpkeep(actor, false, placement);
  }

  /**
   * "Check now" from the Memory tab: works for whoever asked, or for the owner of the computer upkeep is
   * set to run on (their pick is what lets it run there).
   */
  async runMemoryUpkeep(userId: string): Promise<{ thread: Thread } | { error: "running" | "no_notes" }> {
    const open = this.openUpkeepThread();
    if (open) return { error: "running" };
    if (!this.hasNotes()) return { error: "no_notes" };
    const placement = await upkeepPlacement(this.env, this.name);
    return { thread: await this.startUpkeep(placement?.actor ?? userId, true, placement) };
  }

  private hasNotes(): boolean {
    return this.knowledge.listMemory().some((m) => m.name !== MEMORY_INDEX);
  }

  /** Whether the person is one of the project's owners or admins. */
  private async managesProject(userId: string): Promise<boolean> {
    const [row] = await createDb(this.env.DB)
      .select({ role: schema.projectMembers.role })
      .from(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, this.name), eq(schema.projectMembers.userId, userId)))
      .limit(1);
    return row?.role === "owner" || row?.role === "admin";
  }

  private async projectOwner(): Promise<string | null> {
    const [row] = await createDb(this.env.DB)
      .select({ userId: schema.projectMembers.userId })
      .from(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, this.name), eq(schema.projectMembers.role, "owner")))
      .limit(1);
    return row?.userId ?? null;
  }

  /**
   * Opens a visual check's evaluator thread (see checks/loop.ts) the way memory upkeep opens its
   * thread: a line in the project chat, the thread under it with its CLI and computer, the brief,
   * and its first turn, working for the person the checked thread works for. Callable over RPC.
   */
  async startVisualCheck(input: {
    notice: string;
    title: string;
    brief: string;
    cli: ThreadCli | null;
    runner: ThreadRunner | null;
    /** The model and effort the evaluator runs with (from the evaluator setting); null: the CLI's own. */
    model: ThreadModel | null;
    actor: string | null;
    check: VisualCheckRole;
  }): Promise<Thread> {
    return this.startCheckThread(VISUAL_CHECK_ID, input.check.coderThreadId, input, { check: input.check });
  }

  /** Opens a code review's reviewer thread under the thread whose pull request it reads (see checks/review.ts). */
  async startCodeReview(input: {
    notice: string;
    title: string;
    brief: string;
    cli: ThreadCli | null;
    runner: ThreadRunner | null;
    model: ThreadModel | null;
    actor: string | null;
    review: CodeReviewRole;
  }): Promise<Thread> {
    return this.startCheckThread(CODE_REVIEW_ID, input.review.coderThreadId, input, { review: input.review });
  }

  /** A thread Myrel opens to check another thread's work, shown under it (Thread.parentId). */
  private async startCheckThread(
    authorId: string,
    parentId: string,
    input: { notice: string; title: string; brief: string; cli: ThreadCli | null; runner: ThreadRunner | null; model: ThreadModel | null; actor: string | null },
    role: { check?: VisualCheckRole; review?: CodeReviewRole },
  ): Promise<Thread> {
    const root = this.sendMessage({ threadId: null, authorKind: "system", authorId, body: input.notice });
    const created = this.createThread(root.id, input.title, null, createId("thread"), input.cli, input.runner, parentId);
    const thread = input.model ? (this.updateThread(created.id, { model: input.model }) ?? created) : created;
    const relay: MessageRelay = { kind: "brief", threadId: thread.id, note: input.brief };
    this.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: COORDINATOR_ID, body: relayLine("brief", input.brief), relay });
    const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
    await agent.start({ projectId: this.name, threadId: thread.id, brief: input.brief, actor: input.actor, ...role });
    return thread;
  }

  /**
   * Opens the upkeep thread under a project-chat line, the way the coordinator opens one for an ask. With a
   * placement (the Models tab's upkeep setting) it gets that CLI, computer or the cloud, and model; without
   * one, none of its own, so it runs like the project's threads.
   */
  private async startUpkeep(actor: string | null, manual: boolean, placement: UpkeepPlacement | null): Promise<Thread> {
    const threadsSince = Number(this.knowledge.getSetting(UPKEEP_KEYS.threadsSince) ?? 0);
    const notes = this.knowledge.listMemory().filter((m) => m.name !== MEMORY_INDEX).length;
    const root = this.sendMessage({ threadId: null, authorKind: "system", authorId: MEMORY_UPKEEP_ID, body: upkeepNotice(threadsSince, manual) });
    const brief = upkeepBrief(notes);
    const created = this.createThread(root.id, UPKEEP_TITLE, null, createId("thread"), placement?.cli ?? null, placement?.runner ?? null);
    const thread = placement?.model ? (this.updateThread(created.id, { model: placement.model }) ?? created) : created;
    this.knowledge.setSetting(UPKEEP_KEYS.threadId, thread.id);
    this.knowledge.setSetting(UPKEEP_KEYS.lastRunAt, new Date().toISOString());
    this.knowledge.setSetting(UPKEEP_KEYS.threadsSince, "0");
    const relay: MessageRelay = { kind: "brief", threadId: thread.id, note: brief };
    this.sendMessage({ threadId: thread.id, authorKind: "agent", authorId: COORDINATOR_ID, body: relayLine("brief", brief), relay });
    const agent = await getAgentByName(this.env.THREAD_AGENT, thread.id);
    await agent.start({ projectId: this.name, threadId: thread.id, brief, actor });
    this.emit({ type: "knowledge.changed", kind: "memory" });
    return thread;
  }

  private knowledgeHost(by: Author): KnowledgeHost {
    return {
      memoryRead: (name) => this.getMemory(name),
      memoryWrite: (name, description, content) => this.putMemory(name, { description, content }, by),
      memoryMark: (name, input) => this.markMemory(name, input),
      memoryDelete: (name) => this.deleteMemory(name),
      memoryNames: () => this.listMemory().map((m) => m.name),
      listFiles: (prefix) => this.listFiles(prefix),
      readText: (path) => this.readFileText(path),
      searchText: (query, prefix) => this.searchFileText(query, prefix),
      writeText: (path, content) => this.writeFileText(path, content, by),
    };
  }

  /** Project name and member display names, for prompts. */
  private async directory(): Promise<{ projectName: string; names: Record<string, string> }> {
    const db = createDb(this.env.DB);
    const [project] = await db
      .select({ name: schema.projects.name })
      .from(schema.projects)
      .where(eq(schema.projects.id, this.name));
    const members = await db
      .select({ id: schema.user.id, name: schema.user.name })
      .from(schema.projectMembers)
      .innerJoin(schema.user, eq(schema.user.id, schema.projectMembers.userId))
      .where(eq(schema.projectMembers.projectId, this.name));
    return { projectName: project?.name ?? "Project", names: Object.fromEntries(members.map((m) => [m.id, m.name])) };
  }

  // ---- Helpers -----------------------------------------------------------

  /** When open connections last had their session and membership checked (see recheckConnections). */
  private connectionsCheckedAt = Date.now();

  /**
   * Closes connections whose session was signed out or revoked, or whose person left, since they
   * connected: a connection that only listens is never checked by onMessage. At most once a minute.
   */
  private recheckConnections() {
    if (Date.now() - this.connectionsCheckedAt < 60_000) return;
    this.connectionsCheckedAt = Date.now();
    const open = [...this.getConnections<ConnState>()].filter((c) => c.state);
    this.ctx.waitUntil(
      Promise.all(
        open.map(async (c) => {
          if (!(await this.stillAllowed(c.state!))) c.close(4401, "unauthorized");
        }),
      ).catch((err) => console.warn("checking connections failed", err)),
    );
  }

  private emit(event: ServerEvent) {
    this.recheckConnections();
    const now = Date.now();
    const expired: string[] = [];
    for (const c of this.getConnections<ConnState>()) {
      if (!c.state || c.state.expiresAt <= now) {
        c.close(4401, "session expired");
        expired.push(c.id);
      }
    }
    this.broadcast(JSON.stringify(event), expired);
  }

  /** Whether a connection's person is still a member, signed in with the session they connected with. */
  private async stillAllowed(state: ConnState): Promise<boolean> {
    if (state.expiresAt <= Date.now()) return false;
    const row = await this.env.DB.prepare(
      `SELECT 1 AS ok FROM session s JOIN project_members m ON m.user_id = s.user_id
       WHERE s.id = ?1 AND s.user_id = ?2 AND s.expires_at > ?3 AND m.project_id = ?4`,
    )
      .bind(state.sessionId, state.userId, Date.now(), this.name)
      .first<{ ok: number }>();
    return Boolean(row);
  }

  /** Closes a person's connections: they left the project or were removed from it. Callable over RPC. */
  disconnectUser(userId: string): void {
    for (const c of this.getConnections<ConnState>()) {
      if (c.state?.userId === userId) c.close(4403, "no longer a member");
    }
  }

  private toMessage(r: MessageRow): Message {
    return {
      id: r.id,
      projectId: this.name,
      threadId: r.thread_id,
      authorKind: r.author_kind,
      authorId: r.author_id,
      body: r.body,
      attachments: r.attachments ? (JSON.parse(r.attachments) as Attachment[]) : [],
      ...(r.artifacts && { artifacts: JSON.parse(r.artifacts) as ArtifactRef[] }),
      ...(r.stats && { stats: JSON.parse(r.stats) as MessageStats }),
      ...(r.relay && { relay: JSON.parse(r.relay) as MessageRelay }),
      ...(r.clis && { clis: JSON.parse(r.clis) as string[] }),
      ...(r.pick && { pick: JSON.parse(r.pick) as DecisionPick }),
      ...(r.via === "home" && { via: "home" as const }),
      seq: r.seq,
      createdAt: r.created_at,
      ...(r.edited_at && { editedAt: r.edited_at }),
    };
  }

  private toThread(r: ThreadRow): Thread {
    return {
      id: r.id,
      projectId: this.name,
      rootMessageId: r.root_message_id,
      ackMessageId: r.ack_message_id ?? null,
      title: r.title,
      status: r.status,
      statusText: r.status_text,
      needs: r.needs ?? null,
      resolved: r.resolved === 1,
      closeReason: r.close_reason ?? null,
      duplicateOf: r.duplicate_of ?? null,
      label: r.label,
      cli: r.cli ? (JSON.parse(r.cli) as ThreadCli) : null,
      runner: r.runner ? (JSON.parse(r.runner) as ThreadRunner) : null,
      model: r.model ? (JSON.parse(r.model) as ThreadModel) : null,
      seenSeq: r.seen_seq ?? null,
      parentId: r.parent_id ?? null,
      budget: r.budget ? (JSON.parse(r.budget) as UsageBudget) : null,
      resumesAt: r.resumes_at ?? null,
      ownerId: this.threadOwner(r.id, r.root_message_id),
      share: this.threadShare(r.id),
      summary: this.threadSummary(r.id),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private toRoutine(r: RoutineRow): Routine {
    return {
      id: r.id,
      projectId: this.name,
      name: r.name,
      prompt: r.prompt,
      target: JSON.parse(r.target) as Routine["target"],
      schedule: JSON.parse(r.schedule) as Routine["schedule"],
      paused: r.paused === 1,
      nextRunAt: r.next_run_at,
      lastRunAt: r.last_run_at,
      runCount: r.run_count,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  }
}

/** The secret part of a thread's link: 32 random bytes, in letters a URL takes as they are. */
function shareToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** An ask reduced to its words, so a resend with other casing, spacing or punctuation still matches. */
function sameAsk(body: string): string {
  return body
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * When a routine runs next: the next cron match, or a one-off time that has not run yet and is still
 * ahead (one whose time passed while it was paused is finished, not fired late on resume or edit).
 */
function nextRun(schedule: RoutineSchedule, lastRunAt: string | null): Date | null {
  // An event routine has no time of its own: GitHub's webhook runs it (githubEvent).
  if (schedule.kind === "event") return null;
  if (schedule.kind === "cron") return nextCronRun(schedule.cron, schedule.timezone, new Date());
  const at = new Date(schedule.at);
  if (at.getTime() <= Date.now()) return null;
  return lastRunAt && Date.parse(lastRunAt) >= at.getTime() - 1000 ? null : at;
}

/** Why a thread agent is woken. */
/** reopened: the thread was resolved and this wake opens it again, so its work starts a new round with its own plan card. */
export type ThreadWake =
  /** body, authorId, seq: a person's message, which may answer a question the running turn waits on. */
  /** edited: a person changed an earlier message's text; it shows as new in the agent's next turn. */
  | {
      kind: "message";
      messageId: string;
      body?: string;
      authorId?: string;
      seq?: number;
      reopened?: boolean;
      edited?: boolean;
      /** The decision card the message is a tap on, if it is one. */
      pick?: DecisionPick;
    }
  /**
   * forwardedFor: set when the note forwards a person's ask from the project chat: who asked (see
   * ProjectAgent.forwardedFor), or null when that is not one known person. A coordinator turn run by
   * a person's CLI sets it to that person on every note it sends (see coordinatorHost's operator).
   */
  /** answered: the note answers the agent's question with this id (answer_question). */
  | { kind: "coordinator"; note: string; reopened?: boolean; forwardedFor?: string | null; answered?: string }
  /** actor: the person the routine works for (its author); none for one an agent made for its thread. */
  /** external: the run quotes text from GitHub that marks the thread (see external.ts), named by where it came from. */
  | { kind: "routine"; name: string; prompt: string; actor?: string; reopened?: boolean; external?: string }
  /**
   * Something happened on a pull request the thread opened (github/pulls.ts). settled: it was merged
   * or closed, which needs no turn of its own unless the thread's plan still has work.
   */
  /** external: the event quotes text that marks the thread (see external.ts), named by where it came from. */
  | { kind: "github"; event: string; settled?: { pr: string; merged: boolean }; external?: string };

function send(connection: Connection, event: ServerEvent) {
  connection.send(JSON.stringify(event));
}

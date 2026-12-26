import { reportError } from "../errors";
import {
  type AgentConnector,
  MAX_TASK_TEXT,
  type Attachment,
  type ArtifactRef,
  CLI_NAMES,
  CLOUD_RUNNER,
  cliLogins,
  resolveAccount,
  CloudCli,
  type CliUsage,
  type ConnectorOffer,
  type ConnectorSuggestion,
  createId,
  decisionsIn,
  decisionState,
  formatConnectorSuggestion,
  formatThreadSuggestions,
  formatDecision,
  formatVisualCheck,
  parseVisualCheck,
  VISUAL_CHECK_BASELINE,
  VISUAL_CHECK_DEPS_COMMAND,
  VISUAL_CHECK_ROUNDS,
  type VisualCheckAction,
  type VisualCheckCard,
  formatPlan,
  formatPlanUpdate,
  type PlanUpdate,
  type ProjectWorkspace,
  type PullRequest,
  type RunnerFeature,
  type LineAgent,
  type LineCompaction,
  type MarkMemoryInput,
  type Message,
  type MessageStats,
  type PromptSize,
  type Task,
  type TaskStatus,
  type TerminalLine,
  type ThreadModel,
  destructiveCommand,
  type ThreadRunner,
  checkInputContent,
  type ConnectorInputAnswer,
  formatConnectorInput,
  type InputField,
  type InputValue,
  parseConnectorInput,
  UPLOADS_FOLDER,
} from "@myrel/protocol";
import {
  emptyProgress,
  reduceTask,
  renderChecklist,
  type RunnerBackend,
  type McpConnector,
  type RunnerEvent,
  type TaskProgress,
  TaskSpec,
  workingBranch,
} from "@myrel/runner-core";
import { createDb, schema } from "@myrel/db";
import { Agent, getAgentByName } from "agents";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { BUDGET_WARN, type BudgetSpend, budgetShare, threadBudget, threadPageUrl, type UsageBudget, UsageBudget as UsageBudgetSchema } from "@myrel/protocol";
import { type Refusal, signedOutMessage } from "../connectors/gateway";
import { type InputResult, inputCard, inputNotice } from "../connectors/input";
import {
  type ConnectorRow,
  readSecrets,
  refreshStaleTools,
  refusedCredentials,
  type RemoteTarget,
  remoteTarget,
  type TurnConnector,
  turnConnectors,
} from "../connectors/store";
import { findOffers, knownConnectors, offerConnectorId, searchOffers, signedInAgain, signInOffer } from "../connectors/suggest";
import { type GivenSkill, type TurnSkill, turnSkills } from "../skills/store";
import { BUILTIN_ID_PREFIX, type BuiltinSkillName } from "../skills/builtin";
import { checkModels, visualCheckOn } from "../checks/visual";
import {
  checkFolder,
  checkNotice,
  checkTitle,
  type EvaluatorChoice,
  type EvaluatorRequest,
  evaluatorBrief,
  judgedCard,
  resolveEvaluator,
  resultNote,
  roundsDone,
  VISUAL_CHECK_TIMEOUT_SEC,
  type VisualCheckRole,
  type VisualCheckState,
  visualCheckTools,
} from "../checks/loop";
import { type ChangeRisk, changeRisk, uncheckedNote } from "../checks/risk";
import {
  CODE_REVIEW_ROUNDS,
  CODE_REVIEW_TIMEOUT_SEC,
  type CodeReviewCard,
  type CodeReviewRole,
  type CodeReviewState,
  cloudReviewerCli,
  codeReviewOn,
  codeReviewTools,
  formatReviewCard,
  type ReviewFinding,
  reviewerBrief,
  reviewNote,
  reviewNotice,
  reviewRoundsDone,
  reviewStatus,
  reviewTitle,
} from "../checks/review";
import { CheckReport, CheckVerdict, judgeCheck } from "../checks/verdict";
import { canUseSandbox, type RunningTurn } from "../extensions";
import { revokeInstallationToken } from "../github/app";
import { listRepoFiles, readRepoFile } from "../github/files";
import {
  type IssueComment,
  type IssueUpdate,
  type NewIssue,
  type PullLink,
  checkIssueWrite,
  checkNewIssues,
  isConnectedRepo,
  UnconnectedRepoError,
  commentOnIssue,
  linkPullRequest,
  listRepoIssues,
  openRepoIssues,
  readRepoIssue,
  updateIssue,
} from "../github/issues";
import { readSecurityAlerts } from "../github/security-alerts";
import type { PullCredit } from "../github/attribution";
import {
  AUTO_MERGE_CHECK_SEC,
  AUTO_MERGE_SETTLE_SEC,
  type AutoMergeCheck,
  type AutoMergeStop,
  autoMergeCancelledMessage,
  autoMergeDoneMessage,
  autoMergeSetMessage,
  autoMergeStep,
  autoMergeStoppedMessage,
  runAutoMerge,
  stopAutoMerge,
} from "../github/auto-merge";
import {
  CI_START_GRACE_SEC,
  type CiPassed,
  CONFLICT_RETRY_SEC,
  type ConflictCheck,
  checkConflict,
  ciHoldNote,
  ciHolds,
  closePullRequest,
  deletePullBranch,
  listPullRequests,
  openPullRequest,
  pullFiles,
  trackPullRequest,
} from "../github/pulls";
import { connectRepoByName, findUserRepo, githubLogin, listProjectRepos } from "../github/store";
import { memberHasKey, projectTaskModel } from "../keys";
import { type ResearchState, researchTools } from "../research/research";
import { answerResearch, pollResearch, type ResearchHost, readResearch, requestResearch, stopResearch } from "../research/thread";
import { handleMcp, type ModelCallReport, type Tool, tool } from "../llm";
import { getWorkspace, projectFolderMode, runnerBrowser, runnerHasFeature, setWorkspaceFolder, workspaceClis } from "../runners";
import { projectCloudEnv } from "../sandbox/cloud-env";
import { projectCloudNetwork } from "../sandbox/egress";
import { projectPermissionRules, RULES_OUTDATED } from "../permission-rules";
import { cloudHarness, localBackend, localCanceller, localGithubToken, ownsComputer, projectCloudCli, projectGithubSecrets, sandboxBackend, type TaskPlace, taskGithubTokens, taskPlace } from "../sandbox/backend";
import { readWorkspace, threadWorkspace, type WorkspaceView } from "../sandbox/workspace";
import {
  markSandboxActive,
  recordLateModelCall,
  recordSandboxRun,
  recordTaskUsage,
  recordTurn,
  releaseSandboxActive,
  taskCostMicros,
  taskRuntime,
  turnFigures,
  type TurnRow,
  updateSandboxSpend,
} from "../usage";
import { personReviewModels, projectCliModels, resolveReviewModel, resolveTaskModel } from "../task-model";
import { UNVERIFIED_MESSAGE, userVerified } from "../verification";
import {
  type AgentPlace,
  agentPrompt,
  hashAgentToken,
  newAgentToken,
  pullRequestUrls,
  SANDBOX_REPOS,
  sameHash,
  UNCHANGED_NOTE,
  unchangedSections,
} from "./harness-agent";
import {
  ACCESS_LEVEL_DENIED,
  ACCESS_WAIT_MS,
  type AccessAnswer,
  accessAnswer,
  accessMessage,
  type AccessRequest,
  accessTargets,
  allowAnswer,
  answeredAccessMessage,
  expiredAccessMessage,
  commandAnswer,
  commandMessage,
  denyAnswer,
  describeCommand,
  describeRequest,
  insideAny,
  opensIssue,
  opensPullRequest,
  USE_OPEN_ISSUES,
  USE_OPEN_PULL_REQUEST,
} from "./folder-access";
import { answeredSshMessage, sshAnswer, sshMessage, sshToolOutput } from "./ssh-access";
import { matchSshHost, projectSshHostRows, recordSshAudit, type SshHostRow, sshTarget } from "../ssh/store";
import { type Author, editInstructions, fileKey, instructionTools, knowledgeTools, signFileLink } from "./knowledge";
import { suggestionTools } from "./connector-suggestions";
import { suggestThreadsTool } from "./thread-suggestions";
import { composeStatus, hasChanges, mergePlanUpdates, type Plan, planChanges } from "./plan";
import {
  decideResume,
  gaveUpMessage,
  interruptedReason,
  limitResetsAt,
  limitResumeNote,
  type LimitWait,
  limitWaitMessage,
  MAX_LIMIT_WAITS,
  type ResumeState,
  type ResumeWhere,
  resumeNote,
  resumingMessage,
} from "./auto-resume";
import { SEEN_EMOJI, THREAD_AGENT_ID, SYSTEM_ID } from "./names";
import {
  budgetAnswer,
  budgetCardMessage,
  budgetForbiddenMessage,
  budgetRaisedMessage,
  budgetResumeNote,
  budgetWarnMessage,
  raisedBudget,
} from "./thread-budget";
import { projectBudgets, resumesAfterLimit } from "../projects/budgets";
import { TOUR_ASKS, TOUR_CARDS, TOUR_WITHHELD } from "../projects/tour";
import type { NewMessage, ThreadWake } from "./project-agent";
import {
  answeredConnectorApprovalMessage,
  approvalAnswer,
  approvalMessage,
  approvalResultMessage,
  type ConnectorApproval,
  connectorApprovalAnswer,
  connectorApprovalMessage,
  connectorApprovalNotice,
  connectorCallPreview,
  connectorRefusedResult,
  expiredConnectorApprovalMessage,
  type ExternalApproval,
  GUARDED_TOOLS,
  ISSUE_WRITE_TOOLS,
  type IssueCardReason,
  cardClosedMessage,
  cardOccupiedResult,
  MAX_EXTERNAL_CARDS,
  cardStillOpen,
  cardWaitsResult,
  issueCardReason,
  unconnectedRepoFailure,
  MAX_THREAD_ISSUES,
  markedMessage,
  wrapExternal,
} from "./external";
import { type BranchRequest, branchAnswer, branchBlockText, branchRequestMessage, branchResultMessage } from "./branch-request";
import { type RepoRequest, repoAnswer, repoConnectedMessage, repoFailureMessage, repoRequestMessage } from "./repo-request";
import { routineTools } from "./routine-tools";
import type { TaskWithLog } from "./thread-tasks";
import {
  type CoordinatorNote,
  decisionCard,
  editedSince,
  newsNote,
  type ReplyNeeds,
  type RoutineRun,
  renderQuestion,
  threadPrompt,
  type ThreadPromptSize,
  threadTools,
} from "./thread-worker";

const BY: Author = { kind: "agent", id: THREAD_AGENT_ID };

/** What a code review round came back with (see checks/review.ts). */
type ReviewResult = { status: "passed" | "changes" | "not_reviewed"; findings: ReviewFinding[]; summary?: string; note?: string };

export type ThreadStart = {
  projectId: string;
  threadId: string;
  brief: string;
  /**
   * Who a thread nobody asked for in the chat works for until someone writes in it: memory upkeep's
   * author, or the person behind the coordinator turn that opened it on its own message.
   */
  actor?: string | null;
  /** Set for a visual check's evaluator thread: what it checks for which thread (see checks/loop.ts). */
  check?: VisualCheckRole;
  /** Set for a code review's reviewer thread: which pull request it reads for which thread (see checks/review.ts). */
  review?: CodeReviewRole;
  /** Set for a thread made from the person's own Claude Code session on that computer: its session there starts as a copy of it. */
  session?: { id: string; runnerId: string };
  /** Set for the thread that gets to know the project: it proposes on cards and saves nothing itself (see projects/tour.ts). */
  tour?: boolean;
};

/** A connector card the agent posted, and the message that shows it. */
type StoredSuggestion = ConnectorSuggestion & { messageId: string };

/** A connector tool a person allowed for the rest of the thread from its card ("always"), for the version it was then. */
type AlwaysAllowed = { connector: string; tool: string; fingerprint?: string };

type NoteRow = { id: number; body: string; created_at: string; seen: number };

type TaskRow = {
  id: string;
  spec: string;
  backend: string;
  status: TaskStatus;
  progress: string;
  summary: string | null;
  pr_url: string | null;
  language: string;
  created_at: string;
  finished_at: string | null;
  reported: number;
  /** The runner's checkpoint of the worktree before this turn (feature "checkpoints"), and the computer owner who may restore it. */
  checkpoint: string | null;
  checkpoint_owner: string | null;
  /** When its owner last put the files back to `checkpoint`, and the checkpoint that undoes that. */
  restored_at: string | null;
  restore_undo: string | null;
};

/**
 * A run's spec as stored. Runs on the person's computer name their CLI (claude, codex…) as the harness.
 * agent: the run was one turn of the thread's agent. Older runs were tasks Myrel's own loop handed out.
 */
/** What a running turn has not seen of its person, before it is claimed (see ThreadAgent.pendingNews). */
type PendingNews = {
  text: string;
  /** last_seen_seq when read, and what it becomes once taken. */
  seen: number;
  last: number;
  /** Nobody else's message comes after them. */
  whole: boolean;
  hasNew: boolean;
  edited: Message[];
  /** The edits taken are every edit not yet taken (none by anyone else). */
  allEdits: boolean;
  /** edits_taken when read. */
  editsTaken: string;
  readAt: string;
  /** The coordinator's notes taken, by id: unseen ones up to the first that waits for a turn of its own. */
  noteIds: number[];
};
/** shared: the CLI worked in the project's folder itself, which it held on its computer (RunnerAgent.claimFolder). */
type StoredSpec = Omit<TaskSpec, "harness"> & { harness: string; runnerId?: string; computer?: string; folder?: string; agent?: boolean; promptSize?: PromptSize; shared?: boolean; account?: string };

/** A finished run as a statistics row; whom it worked for and its cost are the caller's to add. */
function turnRow(row: TaskRow, ids: { projectId: string; threadId: string }, progress: TaskProgress): TurnRow {
  const spec = JSON.parse(row.spec) as StoredSpec;
  return {
    id: row.id,
    ...ids,
    runtime: taskRuntime(row.backend),
    harness: spec.harness,
    provider: spec.model?.provider ?? null,
    model: spec.model?.id ?? progress.model ?? "",
    startedAt: new Date(row.created_at),
    endedAt: new Date(row.finished_at ?? row.created_at),
    outcome: row.status === "done" ? "done" : row.status === "cancelled" ? "cancelled" : "failed",
    ...turnFigures(progress.usage),
  };
}

/** How far into the turn's run a message's stats line counted: when, and the run's usage by then. */
type StatsMark = { at: number } & TaskProgress["usage"];

/** What the thread's agent did through Myrel's tools during its turn, kept until the turn ends. */
type AgentTurn = {
  pending: ArtifactRef[];
  replied: boolean;
  /** Its latest reply, for the notification. */
  lastReply?: string;
  needs: ReplyNeeds | null;
  asked: boolean;
  /** It put a choice card to the coordinator first (see PendingQuestion). */
  questioned?: boolean;
  resolved: boolean;
  timezone: string;
  /** The language of the person's latest message, for cards Myrel posts on the agent's behalf. */
  language?: string;
  /** Where the last stats line stopped counting; the next message's line starts here. Absent on older turns. */
  mark?: StatsMark;
  /** Its latest reply and where that reply's line started, so the usage after it can join it when the turn ends. */
  lastReplyStats?: { id: string; from: StatsMark };
  /** Every step of the plan it set this turn is settled (none to do or active). */
  planDone?: boolean;
  /** When it replied with its plan done; the turn ends a minute later unless it moves on. */
  doneReplyAt?: number;
  /** It published an artifact this turn, which people have not answered yet. */
  published?: boolean;
};

/** The louder of what two replies wait on: a decision or a block outranks a review. */
function louder(a: ReplyNeeds | null | undefined, b: ReplyNeeds | null | undefined): ReplyNeeds | null {
  if (!a || !b) return a ?? b ?? null;
  return a === "review" ? b : a;
}

/** The GitHub branch where a cloud turn leaves the unpushed work of the repositories it cloned. */
function saveBranch(threadId: string): string {
  return `myrel/saved/${threadId}`;
}

/** Room left under the runner protocol's prompt limit for what the runner adds (the skills folder line). */
const PROMPT_SLACK = 1000;
/**
 * How long one cloud turn may run. A turn on a person's computer has no such limit: its runner stops
 * only a CLI that wrote nothing for LOCAL_IDLE_SEC (İsmail, 2026-11-16).
 */
const AGENT_TURN_SEC = 3600;
/** How long a CLI on a person's computer may write nothing before its runner stops it as stuck (the runner's IDLE_MS). */
const LOCAL_IDLE_SEC = 3600;
/** How often the watchdog of a long turn on a person's computer looks again. */
const LOCAL_WATCHDOG_SEC = 10 * 60;
/**
 * A turn on a connected computer that shows nothing for this long is given up even so: its runner
 * stops a quiet CLI well before, so the task was lost without word.
 */
const LOCAL_LOST_SEC = 3 * 3600;
/** A turn on a person's computer gets a new GitHub token this often; each lasts an hour. */
const GITHUB_RENEW_SEC = 45 * 60;
/**
 * After the agent replied with its plan done, how long its harness may keep going before the turn
 * is ended for it (some models keep calling tools after their last reply).
 */
const FINISH_AFTER_REPLY_SEC = 60;
/** The runner feature that hands new messages to a running turn of each CLI that takes them. */
const STEER_FEATURES: Record<string, RunnerFeature> = { codex: "steer", claude: "steer-claude" };
/** How long a choice card waits on the coordinator before it goes to the person anyway. */
const QUESTION_TIMEOUT_SEC = 120;
/** The coordinator stops a thread's running turn at most once in this long, so its notes cannot keep the thread from working. */
const COORDINATOR_STOP_COOLDOWN_MS = 2 * 60 * 1000;

/** A choice card the agent asked that waits on the coordinator: answered there, or passed on to people. */
type PendingQuestion = {
  id: string;
  /** Its decision block. Saved before questions could be asked together: the whole card message, with its context. */
  card: string;
  question: string;
  /** Absent: still with the coordinator. person: passed on (note: the coordinator's line for the person). */
  to?: "person" | "answered";
  note?: string;
};

/**
 * The questions the agent asked in one ask_decision call. The coordinator settles each on its own;
 * once it settled every one, the ones it passed on reach the person together in one card.
 */
type QuestionSet = { context?: string; questions: PendingQuestion[] };

type LogRow = { stream: TerminalLine["stream"]; text: string; at: number | null; ms: number | null; tool: number | null; agent: string | null; compacted: string | null };

/** Terminal lines kept per task; older ones are dropped. */
const MAX_LOG_LINES = 2000;
/** A run on the person's computer has no sandbox, clone or pull request steps; its CLI just works. */
const LOCAL_PHASES: RunnerEvent[] = [
  { type: "phase", phase: "prepare", state: "skipped" },
  { type: "phase", phase: "clone", state: "skipped" },
  { type: "phase", phase: "publish", state: "skipped" },
  { type: "phase", phase: "agent", state: "started" },
];
/** Attached files a cloud turn downloads before the agent starts; older ones it fetches with read_file. */
const PREFETCH_MAX_FILES = 20;
const PREFETCH_MAX_BYTES = 200 * 1024 * 1024;
/** Extra time after a run's own timeout before it is declared lost (its runner went away). */
const WATCHDOG_GRACE_SEC = 300;
/** How often a running cloud turn checks that its sandbox is still on it (a deploy restarts sandboxes). */
const SANDBOX_CHECK_SEC = 60;
/** How often a turn waiting for the person's computer to reconnect looks again (see waitForComputer). */
const RECONNECT_RETRY_SEC = 5;
/**
 * How often a turn waiting for another thread's turn in the project's shared folder looks again, should
 * the wake when that turn ends not come (RunnerAgent.releaseFolder).
 */
const FOLDER_RETRY_SEC = 60;
/** Why a cloud turn ended when its sandbox lost it. */
const SANDBOX_LOST = "The sandbox stopped while working, most likely because a new version of Myrel was deployed. Send your message again to continue.";

/**
 * One instance per thread (named by thread id). Each wake queues a turn of the
 * thread's agent: a coding harness (see harness-agent.ts) that gets the thread
 * as its prompt and acts through Myrel's tools over MCP (agentMcp). Messages
 * themselves live in the ProjectAgent; this DO keeps the brief, coordinator
 * notes, a read cursor, and each turn's run (on the person's computer or in
 * the sandbox) with its progress and terminal output.
 */
export class ThreadAgent extends Agent<Env> {
  /**
   * The GitHub tokens each running local turn was handed, to revoke when it ends. Only in memory:
   * after a restart a token is not revoked early, and it still expires within the hour.
   */
  private readonly githubTokens = new Map<string, string[]>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0
    )`;
    this.migrateLocalTasks();
    this.sql`CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      spec TEXT NOT NULL,
      backend TEXT NOT NULL,
      status TEXT NOT NULL,
      progress TEXT NOT NULL,
      summary TEXT,
      pr_url TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL,
      finished_at TEXT,
      reported INTEGER NOT NULL DEFAULT 0
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS task_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      stream TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER,
      ms INTEGER,
      tool INTEGER,
      agent TEXT,
      compacted TEXT
    )`;
    this.migrateLogTimes();
    // Turn checkpoints came later; older threads gain the columns.
    if (!this.sql<{ name: string }>`PRAGMA table_info(tasks)`.some((c) => c.name === "checkpoint")) {
      this.sql`ALTER TABLE tasks ADD COLUMN checkpoint TEXT`;
      this.sql`ALTER TABLE tasks ADD COLUMN checkpoint_owner TEXT`;
      this.sql`ALTER TABLE tasks ADD COLUMN restored_at TEXT`;
      this.sql`ALTER TABLE tasks ADD COLUMN restore_undo TEXT`;
    }
    this.sql`CREATE TABLE IF NOT EXISTS github_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0
    )`;
    this.sql`CREATE TABLE IF NOT EXISTS routine_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0
    )`;
    // Who a run works for came later; older threads gain the column.
    if (!this.sql<{ name: string }>`PRAGMA table_info(routine_runs)`.some((c) => c.name === "actor")) {
      this.sql`ALTER TABLE routine_runs ADD COLUMN actor TEXT`;
    }
    // Likewise who a forwarded ask is for (forwarded = 1; actor null when not one known person).
    if (!this.sql<{ name: string }>`PRAGMA table_info(notes)`.some((c) => c.name === "forwarded")) {
      this.sql`ALTER TABLE notes ADD COLUMN forwarded INTEGER NOT NULL DEFAULT 0`;
      this.sql`ALTER TABLE notes ADD COLUMN actor TEXT`;
    }
  }

  /** Called by the ProjectAgent when the coordinator opens this thread. */
  async start(input: ThreadStart): Promise<void> {
    this.setMeta("project_id", input.projectId);
    this.setMeta("thread_id", input.threadId);
    this.setMeta("brief", input.brief);
    if (input.actor) this.setMeta("start_actor", input.actor);
    if (input.check) this.setMeta("visual_check_role", JSON.stringify(input.check));
    if (input.review) this.setMeta("code_review_role", JSON.stringify(input.review));
    if (input.session) this.setMeta("from_session", JSON.stringify(input.session));
    if (input.tour) this.setMeta("tour", "1");
    await this.markDirty();
  }

  /**
   * A person wrote in the thread, the coordinator sent a note, a routine ran, or one of the
   * thread's pull requests changed on GitHub. Task results come through taskEvents.
   */
  async wake(reason: ThreadWake): Promise<void> {
    // Someone writing in a closed thread, the coordinator sending it work or a routine resumed for it opens it again.
    if (reason.kind !== "github") this.deleteMeta("closed");
    if (reason.kind !== "github" && reason.reopened) this.startPlanRound();
    // An answer to a folder card the running turn waits on goes to that turn, not to a new one.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerAccess(reason))) return;
    // So does an answer to a connector call's card.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerConnectorApproval(reason))) return;
    // A tap on the repository card connects it first, so the turn it starts has it.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerRepoRequest(reason))) return;
    // A tap on the branch card deletes it (or keeps it) without a turn.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerBranchRequest(reason))) return;
    // A tap on a research card starts it, raises its budget or finishes it, without a turn.
    if (reason.kind === "message" && reason.body !== undefined && (await answerResearch(this.researchHost(), reason))) return;
    // A tap on a card for a guarded call (memory, routine, new issues) makes the change (or not) without a turn.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerExternalApproval(reason))) return;
    // A tap on the card at a full budget raises it (and the work goes on) or leaves the thread stopped.
    if (reason.kind === "message" && reason.body !== undefined && (await this.answerBudget(reason))) return;
    // One answer of several the person gives in turn waits for the others.
    if (reason.kind === "message" && reason.pick && !reason.edited && (await this.cardsStillOpen(reason.pick.messageId))) return;
    if ((reason.kind === "github" || reason.kind === "routine") && reason.external) await this.markExternal(reason.external);
    if (reason.kind === "coordinator") {
      const forwarded = reason.forwardedFor !== undefined;
      this.sql`INSERT INTO notes (body, created_at, forwarded, actor)
        VALUES (${reason.note}, ${new Date().toISOString()}, ${forwarded ? 1 : 0}, ${reason.forwardedFor ?? null})`;
      // The coordinator's answer to one of several questions: the agent reads it with the rest, once
      // every one is settled (and the person answered the ones passed on to them).
      if (reason.answered && (await this.settleQuestions()) !== "answered") return;
    }
    if (reason.kind === "github" && reason.settled && this.getMeta("thread_id") && !this.runningTask() && !this.planHasWork()) {
      // A merge or close with nothing left to do: said here and settled without starting the agent.
      this.sql`INSERT INTO github_events (body, created_at, seen) VALUES (${reason.event}, ${new Date().toISOString()}, 1)`;
      return this.pullRequestSettled(reason.settled);
    }
    if (reason.kind === "github") {
      this.sql`INSERT INTO github_events (body, created_at) VALUES (${reason.event}, ${new Date().toISOString()})`;
    }
    if (reason.kind === "routine") {
      this.sql`INSERT INTO routine_runs (name, prompt, created_at, actor)
        VALUES (${reason.name}, ${reason.prompt}, ${new Date().toISOString()}, ${reason.actor ?? null})`;
    }
    // What the next turn is for: a running turn that takes in the new messages (takeNews) needs no
    // next turn for them, but still does for anything else.
    if (reason.kind === "message" && !reason.edited && reason.seq !== undefined) {
      this.setMeta("wake_seq", String(Math.max(reason.seq, Number(this.getMeta("wake_seq") ?? 0))));
    } else if (reason.kind === "message" && reason.edited) this.setMeta("wake_edit", new Date().toISOString());
    else if (reason.kind === "coordinator") {
      // Like a message: a running turn that takes the note in needs no next turn for it.
      const id = this.sql<{ id: number }>`SELECT MAX(id) AS id FROM notes`[0]!.id;
      this.setMeta("wake_note", String(id));
    } else this.setMeta("wake_other", "1");
    await this.markDirty();
    // Into the running turn right away where its CLI takes it, without holding up the sender.
    if ((reason.kind === "message" || reason.kind === "coordinator") && this.runningTask()) await this.queue("steerNews", null);
  }

  /**
   * A resolved thread got new work: the next plan opens a new card at the end of the conversation,
   * under the message that asked for it, instead of growing the finished card further up. The old
   * card keeps its last state, and the thread shows the old plan until the agent sets a new one.
   */
  private startPlanRound() {
    for (const key of ["plan", "plan_card_id", "plan_card_text", "plan_update_id", "plan_update"]) this.deleteMeta(key);
    this.setMeta("plan_finished", "1");
  }

  /** The plan the agent set has steps still to do. */
  private planHasWork(): boolean {
    const plan = this.getMeta("plan");
    return plan ? (JSON.parse(plan) as Plan).steps.some((s) => s.state === "todo" || s.state === "active") : false;
  }

  /**
   * One of the thread's pull requests was merged or closed while nothing is left to do: one line in
   * the thread, and the thread is resolved once none of its pull requests is open. No agent turn,
   * so no sandbox starts for it.
   */
  private async pullRequestSettled(settled: { pr: string; merged: boolean }) {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const tr = this.getMeta("language") === "tr";
    const body = settled.merged
      ? tr ? `${settled.pr} birleştirildi.` : `${settled.pr} was merged.`
      : tr ? `${settled.pr} birleştirilmeden kapatıldı.` : `${settled.pr} was closed without merging.`;
    const m = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    const open = (await listPullRequests(this.env.DB, projectId, threadId)).some((pr) => pr.state === "open");
    if (open) return;
    await project.updateThread(threadId, { status: "done", resolved: true });
    await project.notifyThread(threadId, "done", body);
  }

  /** The questions waiting on the coordinator (see QuestionSet), or null when none do. */
  private questionSet(): QuestionSet | null {
    const raw = this.getMeta("pending_question");
    if (!raw) return null;
    const saved = JSON.parse(raw) as QuestionSet | PendingQuestion;
    // Saved before questions could be asked together: one question, its card holding the context.
    return "questions" in saved ? saved : { questions: [saved] };
  }

  /** Settles one question still with the coordinator; null when its id is not one, or it is settled already. */
  private takeQuestion(id: string, to: "person" | "answered", note?: string): PendingQuestion | null {
    const set = this.questionSet();
    const q = set?.questions.find((x) => x.id === id);
    if (!set || !q || q.to) return null;
    q.to = to;
    if (note?.trim()) q.note = note.trim();
    // Answered by the coordinator, every one: nothing waits any more (the notes wake the agent).
    if (set.questions.every((x) => x.to === "answered")) this.deleteMeta("pending_question");
    else this.setMeta("pending_question", JSON.stringify(set));
    return q;
  }

  /**
   * Once the coordinator settled every question asked together, the ones it passed on go to the
   * person in one card (its lines above them). "waiting": some are still with the coordinator.
   * "person": the card is in the thread, and the person's answers wake the agent. "answered": the
   * coordinator answered every one, so its notes wake the agent.
   */
  private async settleQuestions(): Promise<"waiting" | "person" | "answered"> {
    const set = this.questionSet();
    if (!set) return "answered";
    if (set.questions.some((q) => !q.to)) return "waiting";
    this.deleteMeta("pending_question");
    const passed = set.questions.filter((q) => q.to === "person");
    if (!passed.length) return "answered";
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const notes = [...new Set(passed.flatMap((q) => (q.note ? [q.note] : [])))];
    const body = [...notes, set.context, ...passed.map((q) => q.card)].filter(Boolean).join("\n\n");
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    const question = passed[0]!.question;
    const turn = JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null;
    if (this.runningTask() && turn) {
      // A turn still running says it when it ends, so the thread does not read "working" over the card.
      this.setMeta("agent_turn", JSON.stringify({ ...turn, needs: louder("decision", turn.needs), lastReply: question }));
    } else {
      await project.updateThread(threadId, { status: "review_ready", needs: "decision" });
      await project.notifyThread(threadId, "decision", question);
    }
    return "person";
  }

  /**
   * The coordinator answered one of the agent's choice cards itself, so it never reaches people.
   * Returns the question, or null when it was already answered or passed on. Its note (wake with
   * `answered`) wakes the agent once every question asked with it is settled. Callable over RPC.
   */
  async answeredQuestion(id: string): Promise<{ question: string } | null> {
    const q = this.takeQuestion(id, "answered");
    return q && { question: q.question };
  }

  /**
   * The choice card goes to people after all: the coordinator passed it on (with an optional line of
   * what it knows), its turn failed, or it took too long. It reaches them with the other questions
   * asked together, once the coordinator settled those too. Returns false when it was already
   * answered or passed on. Callable over RPC.
   */
  async escalateQuestion(id: string, note?: string): Promise<boolean> {
    if (!this.takeQuestion(id, "person", note)) return false;
    await this.settleQuestions();
    return true;
  }

  /** Schedule callback: the questions asked with this one that still wait on the coordinator go to the person. */
  async questionTimeout(payload: { id: string }): Promise<void> {
    if (this.getMeta("closed")) return;
    const set = this.questionSet();
    if (!set?.questions.some((q) => q.id === payload.id)) return;
    for (const q of set.questions) if (!q.to) this.takeQuestion(q.id, "person");
    await this.settleQuestions();
  }

  /**
   * Questions asked together are answered one by one: a tap on one of a message's cards waits while
   * others in it are still open, so the agent hears every answer in one turn.
   */
  private async cardsStillOpen(messageId: string): Promise<boolean> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const card = await project.getMessage(messageId);
    if (!card || card.threadId !== threadId || decisionsIn(card.body).length < 2) return false;
    const { messages } = await project.threadMessagesAfter(threadId, card.seq);
    return !!decisionState([card, ...messages]).answers.get(card.id)?.some((a) => a === undefined);
  }

  /**
   * The thread was closed as opened by mistake (ProjectAgent.closeThread). Its running turn stops
   * and what that turn would still have said or set is dropped. Callable over RPC.
   */
  async close(): Promise<void> {
    this.setMeta("closed", "1");
    this.deleteMeta("pending_question");
    this.deleteMeta("branch_request");
    // A research nobody started yet goes with it; one that runs still reports where it ends.
    if (this.research()?.status === "asking") this.deleteMeta("research");
    this.setMeta("dirty", "0");
    await this.cancelRunningTask();
  }

  private async markDirty() {
    this.setMeta("dirty", "1");
    await this.queue("threadTurn", null);
  }

  /** Queue callback. Turns run one at a time; wakes during a turn get their own turn after it. */
  async threadTurn(): Promise<void> {
    if (this.getMeta("dirty") !== "1" || this.getMeta("closed") === "1") return;
    // The agent is mid-turn; this wake waits for it (finishAgentTurn queues the next turn).
    if (this.runningTask()) return;
    this.setMeta("dirty", "0");
    this.deleteMeta("resolve_after_cards");
    this.deleteMeta("wake_other");
    this.deleteMeta("wake_edit");
    this.deleteMeta("wake_note");
    const projectId = this.getMeta("project_id");
    const threadId = this.getMeta("thread_id");
    if (!projectId || !threadId) return;

    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const ctx = await project.getThreadContext(threadId);
    if (!ctx) return;
    // What woke it waits for the first wake after the project is restored.
    if (ctx.archived) return this.setMeta("dirty", "1");
    await this.tellMarked().catch((err) => console.warn("marking the thread for the project failed", err));

    // The person the thread works for: their own connectors are on for it, and only their own computer.
    // A routine's run works for the routine's author instead, unless someone wrote since the last turn.
    const lastSeen = Number(this.getMeta("last_seen_seq") ?? 0);
    const wroteSince = ctx.messages.some((m) => m.authorKind === "user" && m.seq > lastSeen);
    // The CLI is at its usage limit: a note, an event or a routine waits for the reset with the work it
    // stopped. Someone writing starts a turn at once, perhaps with another CLI or login.
    const limited = this.limitWait();
    if (limited && Date.parse(limited.at) > Date.now() && !wroteSince) return this.setMeta("dirty", "1");
    const [routineActor] = this.sql<{ actor: string }>`SELECT actor FROM routine_runs WHERE seen = 0 AND actor IS NOT NULL ORDER BY id DESC LIMIT 1`;
    // An ask the coordinator forwarded from the project chat works for whoever asked it there, not
    // for whoever wrote in this thread before (null: not one known person, so nobody's own).
    // Notes that arrive while this turn is put together wait for the next one, so the turn never
    // takes an ask it did not decide who works for.
    const noteCut = this.sql<{ id: number | null }>`SELECT MAX(id) AS id FROM notes`[0]?.id ?? 0;
    const forwarded = this.sql<{ actor: string | null }>`SELECT actor FROM notes WHERE seen = 0 AND forwarded = 1 AND id <= ${noteCut} ORDER BY id`;
    const lastWriter = [ctx.root, ...ctx.messages].reverse().find((m) => m.authorKind === "user")?.authorId ?? null;
    const forwardedActors = new Set(forwarded.map((n) => n.actor));
    const forwardedFor = forwardedActors.size === 1 ? [...forwardedActors][0]! : null;
    const member = async (id: string | null) => (id && (await isMember(this.env, projectId, id)) ? id : null);
    const requester = forwarded.length
      ? // Someone also wrote here since: only when it is the same person does the turn work for them.
        !wroteSince || lastWriter === forwardedFor
        ? await member(forwardedFor)
        : null
      : !wroteSince && routineActor
        ? await member(routineActor.actor)
        : // Someone who has left the project since writing here gets no more turns.
          await member(lastWriter ?? (this.getMeta("start_actor") || null));
    this.setMeta("requester", requester ?? "");
    if (requester) await project.threadWorksFor(threadId, requester);
    // A thread at its full budget starts no turn: the person it works for decides on the card.
    const budget = await this.refreshBudget(ctx.thread.budget);
    const lastAsk = ctx.messages.findLast((m) => m.authorKind === "user")?.seq ?? 0;
    if (budget && (budgetShare(budget, this.threadSpend()) ?? 0) >= 1) return this.overBudget(budget, lastAsk);
    const place = await taskPlace(this.env, projectId, requester, ctx.thread.cli?.id, ctx.thread.runner);
    if (place.kind === "error") return this.cannotWork(place.message);
    if (place.kind === "wait") return this.waitForComputer(place.runnerName);
    // The container takes the longest to be ready, so it starts while the turn is put together.
    if (place.kind === "cloud" && this.env.SANDBOX && (await canUseSandbox(this.env, projectId)).ok) {
      const sandbox = this.env.SANDBOX.getByName(threadId);
      this.ctx.waitUntil(projectCloudNetwork(this.env, projectId).then((network) => sandbox.warm(threadId, network)).catch((err) => console.warn("sandbox warm-up failed", err)));
    }
    // Runners before 0.5.0 can host only Claude Code as the agent.
    const needs = place.kind === "local" && place.workspace.cli !== "claude" ? "agent-clis" : "agent";
    if (place.kind === "local" && !(await runnerHasFeature(this.env, place.workspace.runnerId, needs))) {
      return this.cannotWork(
        `myrel-runner on "${place.workspace.runnerName}" is too old to work this thread. Update it with \`npx myrel-runner@latest update\`, then write here again.`,
      );
    }
    // A project whose threads work in its folder itself (its setting): one turn at a time on the computer,
    // the others wait for it, unless the project lets them work side by side (folderQueue off). A thread
    // checking another's work (a visual check's evaluator) keeps a worktree.
    const folderMode = place.kind === "local" && !ctx.thread.parentId ? await projectFolderMode(this.env, projectId) : null;
    const shared = !!folderMode && !folderMode.worktrees;
    const parallel = !!folderMode && !folderMode.worktrees && !folderMode.queue;
    if (place.kind === "local" && shared) {
      if (!(await runnerHasFeature(this.env, place.workspace.runnerId, "shared-folder"))) {
        return this.cannotWork(
          `This project's threads work in its folder itself, which myrel-runner on "${place.workspace.runnerName}" cannot do yet. Update it with \`npx myrel-runner@latest update\`, then write here again.`,
        );
      }
      const claim = parallel ? ({ ok: true } as const) : await (await getAgentByName(this.env.RUNNER_AGENT, place.workspace.runnerId)).claimFolder(projectId, threadId);
      if (!claim.ok) {
        const lastBody = [ctx.root, ...ctx.messages].reverse().find((m) => m.authorKind === "user")?.body ?? "";
        return this.waitForFolder(claim.busy, (this.getMeta("language") ?? "").startsWith("tr") || /[çğıöşüÇĞİÖŞÜ]/.test(lastBody));
      }
    }

    const noteRows = this.sql<NoteRow>`SELECT * FROM notes WHERE id <= ${noteCut} ORDER BY id`;
    const notes: CoordinatorNote[] = noteRows.map((n) => ({ body: n.body, createdAt: n.created_at, isNew: n.seen === 0 }));
    const lastSeenSeq = Number(this.getMeta("last_seen_seq") ?? 0);
    const lastSeenAt = this.getMeta("last_seen_at") ?? undefined;
    // Edits the last turn took in while it ran are not new to this one.
    const editsTaken = JSON.parse(this.getMeta("edits_taken") ?? "{}") as Record<string, string>;
    this.deleteMeta("edits_taken");
    // Only the last few runs matter; older ones are history the thread already acted on.
    const runRows = this.sql<NoteRow & { name: string; prompt: string }>`
      SELECT * FROM (SELECT * FROM routine_runs ORDER BY id DESC LIMIT 5) ORDER BY id`;
    const routineRuns: RoutineRun[] = runRows.map((r) => ({
      name: r.name,
      prompt: r.prompt,
      createdAt: r.created_at,
      isNew: r.seen === 0,
    }));
    // Only the last few events matter; the pull requests' current state is listed separately.
    const githubRows = this.sql<NoteRow>`SELECT * FROM (SELECT * FROM github_events ORDER BY id DESC LIMIT 10) ORDER BY id`;
    const githubEvents: CoordinatorNote[] = githubRows.map((g) => ({ body: g.body, createdAt: g.created_at, isNew: g.seen === 0 }));
    this.sql`UPDATE notes SET seen = 1 WHERE id <= ${noteCut}`;
    this.sql`UPDATE routine_runs SET seen = 1`;
    this.sql`UPDATE github_events SET seen = 1`;
    this.setMeta("last_seen_seq", String(ctx.messages.at(-1)?.seq ?? lastSeenSeq));
    this.setMeta("last_seen_at", new Date().toISOString());
    // People see that the agent took in the message they changed.
    for (const m of ctx.messages) {
      if (m.authorKind === "user" && editedSince(m, lastSeenAt) && editsTaken[m.id] !== m.editedAt) {
        await project.addReaction({ messageId: m.id, emoji: SEEN_EMOJI, authorKind: "agent", authorId: THREAD_AGENT_ID });
      }
    }
    const promptInput = {
      ...ctx,
      brief: this.getMeta("brief") ?? "",
      lastSeenSeq,
      lastSeenAt,
      editsTaken,
      notes,
      artifacts: await project.listArtifacts(),
      repos: await listProjectRepos(this.env.DB, projectId),
      routineRuns,
      githubEvents,
      pullRequests: await listPullRequests(this.env.DB, projectId, threadId),
      now: new Date(),
    };
    const lastHuman = [...ctx.messages].reverse().find((m) => m.authorKind === "user") ?? ctx.root;
    // This turn continues one a runner restart cut off, whether its wait ran out or a message came first.
    const pending = JSON.parse(this.getMeta("resume_pending") ?? "null") as LimitWait | { limit?: undefined; resumes: number; lastStep: string | null; where?: ResumeWhere } | null;
    this.deleteMeta("resume_pending");
    // Or one stopped at the thread's budget, which the person has raised.
    const raised = this.getMeta("budget_resume");
    this.deleteMeta("budget_resume");
    const notes2 = [pending ? (pending.limit ? limitResumeNote(pending) : resumeNote(pending)) : "", raised ? budgetResumeNote(JSON.parse(raised) as UsageBudget) : ""].filter(Boolean);
    const note = { ...(notes2.length ? { resumeNote: notes2.join("\n\n") } : {}), planFinished: this.getMeta("plan_finished") === "1" };
    // What a resumed CLI session got on its last turn: it holds those sections already.
    const seen = JSON.parse(this.getMeta("agent_prompt_seen") ?? "null") as { task: string; hashes: string[] } | null;
    const unchanged = unchangedSections(seen && seen.task === this.getMeta("agent_last_task") ? seen.hashes : []);
    // Unless the CLI compacted that session since: its summary may have lost them (see taskEvents).
    const compacted = this.getMeta("cli_compacted") === "1";
    await this.startAgentTurn({
      prompt: (budget, measure) => threadPrompt({ ...promptInput, ...note, budget, measure }),
      followUp: { prompt: (budget) => threadPrompt({ ...promptInput, followUp: true, ...note, lasting: unchanged.lasting, budget }), unchanged, compacted },
      requester,
      place,
      timezone: ctx.defaultTimezone,
      language: /[çğıöşüÇĞİÖŞÜ]/.test(lastHuman.body) ? "tr" : "en",
      attachments: [ctx.root, ...ctx.messages].flatMap((m) => m.attachments ?? []),
      threadModel: ctx.thread.model,
      threadCli: ctx.thread.cli?.id ?? null,
      threadAccount: ctx.thread.cli?.account ?? null,
      threadRunner: ctx.thread.runner?.id ?? null,
      shared,
      parallel,
    });
  }

  /** Nothing can work this thread right now: say why, and wait for the person. */
  private async cannotWork(reason: string) {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    // It may have been waiting for the computer to come back (waitForComputer).
    await project.setActivity(threadId, false);
    await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: reason });
    await project.updateThread(threadId, { status: "blocked" });
    await project.notifyThread(threadId, "blocked", reason);
  }

  /**
   * The person's computer dropped off moments ago (a runner restarting for an update, say): the turn
   * tries again shortly rather than moving to the cloud, where another CLI would pick the work up
   * without the session it had. Once the computer has been gone too long, taskPlace decides as usual.
   */
  private async waitForComputer(runnerName: string) {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const tr = (this.getMeta("language") ?? "").startsWith("tr");
    await project.setActivity(threadId, true, tr ? `${runnerName} yeniden bağlanıyor, bekleniyor` : `Waiting for ${runnerName} to reconnect`);
    this.setMeta("dirty", "1");
    // One look at a time, however many messages arrive meanwhile.
    if (this.getMeta("reconnect_wait") === "1") return;
    this.setMeta("reconnect_wait", "1");
    await this.schedule(RECONNECT_RETRY_SEC, "reconnectRetry");
  }

  /** Schedule callback: another try at the turn that waits for the person's computer. */
  async reconnectRetry(): Promise<void> {
    this.deleteMeta("reconnect_wait");
    await this.queue("threadTurn", null);
  }

  /**
   * Another thread's turn works in the project's shared folder on the computer: this turn waits for it,
   * with a line saying so, and starts when that turn ends (folderFree), or at the next look.
   */
  private async waitForFolder(busyThreadId: string, tr: boolean) {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const title = (await project.getThread(busyThreadId))?.title;
    const label = tr
      ? title ? `Sırada: "${title}" bu klasörde çalışıyor` : "Sırada: başka bir thread bu klasörde çalışıyor"
      : title ? `Queued: "${title}" is working in this folder` : "Queued: another thread is working in this folder";
    await project.setActivity(threadId, true, label.slice(0, 200));
    this.setMeta("dirty", "1");
    if (this.getMeta("folder_wait") === "1") return;
    this.setMeta("folder_wait", "1");
    await this.schedule(FOLDER_RETRY_SEC, "folderRetry");
  }

  /** Schedule callback: another look at the shared folder this thread's turn waits for. */
  async folderRetry(): Promise<void> {
    if (this.getMeta("folder_wait") !== "1") return;
    this.deleteMeta("folder_wait");
    await this.queue("threadTurn", null);
  }

  /**
   * The shared folder this thread's turn waited for is free (RunnerAgent.releaseFolder): true when the
   * turn still wants it and starts now; false when it no longer waits (stopped, closed, already working).
   * Callable over RPC by the RunnerAgent.
   */
  async folderFree(): Promise<boolean> {
    if (this.getMeta("folder_wait") !== "1" || this.getMeta("dirty") !== "1" || this.getMeta("closed") === "1" || this.runningTask()) return false;
    this.deleteMeta("folder_wait");
    await this.queue("threadTurn", null);
    return true;
  }

  /**
   * Whether a turn really runs now (running), one is due and waits to start (for the shared folder,
   * a computer reconnecting, the turn before it) (queued), or nothing does (idle). The thread's
   * "working" status also stays on between turns while it waits on the coordinator, so the coordinator
   * asks here instead of reading that status as work going on. Callable over RPC by the ProjectAgent.
   */
  turnState(): "running" | "queued" | "idle" {
    if (this.getMeta("closed") === "1") return "idle";
    if (this.runningTask()) return "running";
    return this.getMeta("dirty") === "1" || this.limitWait() ? "queued" : "idle";
  }

  /**
   * The language to tell people in that this thread is resolved for being quiet, or null while something
   * here still moves: a turn, a question with the coordinator, a research that waits or runs. Callable
   * over RPC by the ProjectAgent.
   */
  idleLanguage(): string | null {
    if (this.turnState() !== "idle" || this.getMeta("pending_question")) return null;
    const research = this.research()?.status;
    if (research === "asking" || research === "budget" || research === "running") return null;
    return this.language();
  }

  /** Whether `taskId` is this thread's running task, for a RunnerAgent that thinks it still runs. Callable over RPC. */
  runsTask(taskId: string): boolean {
    return this.runningTask()?.id === taskId;
  }

  /** This turn no longer holds the project's shared folder on `runnerId`: the next waiting thread may start. */
  private async releaseFolder(runnerId: string): Promise<void> {
    const { projectId, threadId } = this.ids();
    await (await getAgentByName(this.env.RUNNER_AGENT, runnerId)).releaseFolder(projectId, threadId).catch((err) => console.warn("releasing the shared folder failed", err));
  }

  /**
   * Hands this turn to the thread's agent, connected to this thread's MCP endpoint with a token that
   * lives as long as the turn: the person's CLI on their computer, or OpenCode in the thread's sandbox.
   */
  private async startAgentTurn(input: {
    /** The thread's part of the prompt, within `budget` characters (see threadPrompt); `measure` hears how it came out. */
    prompt: (budget: number, measure?: (size: ThreadPromptSize) => void) => string;
    /**
     * The same, with only what is new since the last turn, for a CLI session that continues it:
     * sections it holds unchanged from then are left out (see unchangedSections). Called once.
     */
    followUp: {
      prompt: (budget: number) => string;
      unchanged: ReturnType<typeof unchangedSections>;
      /**
       * The CLI compacted the session since its last turn, so the session may no longer hold what
       * only a full prompt carries (instructions, memory, brief, the thread so far): it gets the full one.
       */
      compacted?: boolean;
    };
    place: Exclude<TaskPlace, { kind: "error" | "wait" }>;
    timezone: string;
    language: string;
    /** Files attached to the thread's messages, oldest first: a cloud turn finds them already downloaded. */
    attachments: Attachment[];
    /** Who the thread works for, whose own connectors it may use. */
    requester: string | null;
    /** The model and effort picked for the thread, if any (see resolveTaskModel). */
    threadModel: ThreadModel | null;
    /** The computer the thread was set to or first ran on, if any. */
    threadRunner?: string | null;
    /** The CLI picked for the thread, if any: in the cloud, one of CloudCli replaces the project's. */
    threadCli: string | null;
    /** The login picked for the thread's CLI, if any (see resolveAccount). */
    threadAccount?: string | null;
    /** The CLI works in the project's folder itself, which this turn holds on the computer (see waitForFolder). */
    shared?: boolean;
    /** With `shared`: side by side with the project's other turns there, without holding it (folderQueue off). */
    parallel?: boolean;
  }) {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const { place, language } = input;
    const { token, hash } = await newAgentToken();
    // Git on the person's computer clones and pushes the project's repositories with a token of the turn's own.
    const github = place.kind === "local" ? await localGithubToken(this.env, projectId, place.workspace.runnerId, input.requester) : null;
    const agentPlace: AgentPlace =
      place.kind === "local"
        ? {
            kind: "local",
            cli: place.workspace.cli,
            folder: place.workspace.path,
            folders: place.workspace.folders,
            computer: place.workspace.runnerName,
            asks: place.workspace.cli === "claude" && (await runnerHasFeature(this.env, place.workspace.runnerId, "project-folders")),
            github: !!github,
            ...(input.shared && { shared: true }),
            ...(input.shared && input.parallel && { parallel: true }),
          }
        : { kind: "cloud", images: false, saveBranch: saveBranch(threadId) };
    const taskId = createId("task");
    if (github) this.githubTokens.set(taskId, taskGithubTokens(github));
    // The turn a resumed CLI session last saw; the runner resumes with the short prompt only after it.
    const previousTask = this.getMeta("agent_last_task");
    this.setMeta("agent_last_task", taskId);
    const turn: AgentTurn = {
      pending: [],
      replied: false,
      needs: null,
      asked: false,
      resolved: false,
      timezone: input.timezone,
      language,
      mark: { at: Date.now(), inputTokens: 0, outputTokens: 0, costUsd: 0 },
    };
    // Cards a turn that broke off left waiting say so, before the new turn's language replaces theirs.
    await this.expireOpenAccess();
    this.setMeta("agent_turn", JSON.stringify(turn));
    // Lines Myrel writes in the thread between turns follow the person's language.
    this.setMeta("language", language);
    this.clearAccess();
    // Until the runner says where the CLI really works (a worktree, say), the project's folders.
    if (place.kind === "local") this.setMeta("access_folders", JSON.stringify([place.workspace.path, ...place.workspace.folders]));
    this.setMeta("agent_token", hash);
    this.deleteMeta("task_checklist");
    // People's messages up to here are this turn's; any after it show as waiting for the agent.
    await project.updateThread(threadId, { status: "working", seenSeq: Number(this.getMeta("last_seen_seq") ?? 0) });
    await project.setActivity(threadId, true);
    // Whether a cloud turn holds its place in sandbox_active (see markSandboxActive).
    let reserved = false;
    try {
      const mcpPath = `/api/agent-mcp/${threadId}`;
      const connectors = await this.turnConnectors(place, input.requester);
      const infos = connectors.map((c) => ({ name: c.name, title: c.title }));
      const skills = await this.turnSkills(place, input.requester);
      // A long thread leaves its oldest messages out so the whole prompt, instructions too, fits.
      const budget = (p: AgentPlace) => MAX_TASK_TEXT - PROMPT_SLACK - agentPrompt(p, "", infos, skills).length;
      // What the full prompt held, for the context gauge people see (a resumed session gets the short one, but holds the rest).
      let promptSize: PromptSize | undefined;
      const fullPrompt = (p: AgentPlace) => {
        let thread: ThreadPromptSize | undefined;
        const prompt = agentPrompt(p, input.prompt(budget(p), (size) => (thread = size)), infos, skills);
        const instructions = agentPrompt(p, "", infos, []).length;
        if (thread) {
          const { droppedMessages, droppedNotes, cut, ...parts } = thread;
          promptSize = {
            chars: prompt.length,
            limit: MAX_TASK_TEXT - PROMPT_SLACK,
            parts: { instructions, skills: agentPrompt(p, "", infos, skills).length - instructions, ...parts },
            droppedMessages,
            droppedNotes,
            cut,
          };
        }
        return prompt;
      };
      const publicOrigin = await project.publicOrigin();
      const spec = TaskSpec.parse({
        taskId,
        title: "OpenCode",
        prompt: fullPrompt(agentPlace),
        timeoutSec: AGENT_TURN_SEC,
        // Each commit of the turn names the thread that made it (a Myrel-Thread trailer).
        ...(publicOrigin && { threadUrl: threadPageUrl(publicOrigin, projectId, threadId) }),
      });
      // The stored spec keeps only the start of the prompt; the runner gets all of it.
      const stored = (s: TaskSpec, extra: Partial<StoredSpec> = {}): StoredSpec => ({
        ...s,
        prompt: s.prompt.slice(0, 4000),
        agent: true,
        ...(promptSize && { promptSize }),
        ...extra,
      });
      if (place.kind === "local") {
        const { workspace } = place;
        const local: AgentConnector[] = await Promise.all(
          connectors.map(async (c): Promise<AgentConnector> =>
            c.transport === "http"
              ? { transport: "http", name: c.name, path: `${mcpPath}/c/${c.name}` }
              : {
                  transport: "stdio",
                  name: c.name,
                  command: c.command!,
                  args: c.args ?? [],
                  env: await readSecrets(this.env, { id: c.id, secret: c.secret }),
                  ...(c.signInStatus && { signInStatus: c.signInStatus, title: c.title.slice(0, 60) }),
                },
          ),
        );
        const { unchanged, compacted } = input.followUp;
        // Budgeted as if the instructions were sent again, which they are when they changed.
        const short = agentPrompt(agentPlace, input.followUp.prompt(budget(agentPlace) - UNCHANGED_NOTE.length - 2), infos, skills, unchanged.lasting);
        // A session that resumes holds this turn's sections from now on: fitting leaves out only messages and notes.
        this.setMeta("agent_prompt_seen", JSON.stringify({ task: taskId, hashes: unchanged.hashes }));
        // A session that compacted since gets the full prompt, as one that does not continue the last
        // turn does: without `resume` the runner sends `prompt` (still resuming the CLI's session).
        this.deleteMeta("cli_compacted");
        const resume = previousTask && !compacted ? { after: previousTask, prompt: unchanged.left() ? `${UNCHANGED_NOTE}\n\n${short}` : short } : undefined;
        const agent = {
          mcpPath,
          token,
          ...(local.length && { connectors: local }),
          ...(skills.length && { skills: { path: `${mcpPath}/skills` } }),
          ...(resume && { resume }),
        };
        const installed = (await workspaceClis(this.env, projectId, { runnerId: workspace.runnerId }))?.clis.find((c) => c.id === workspace.cli);
        const defaults = await projectCliModels(this.env, projectId);
        const model = resolveTaskModel(workspace.cli, input.threadModel, defaults, installed);
        // The thread's login for the CLI, else the project's; one the computer lost runs the CLI's own.
        const login = resolveAccount({ thread: input.threadAccount, project: defaults[workspace.cli]?.account }, installed);
        const reviewModel = resolveReviewModel(workspace.cli, defaults, await personReviewModels(this.env, input.requester), installed);
        // The project's permission rules go only to a runner that applies them; an older one runs without, and the turn says so.
        const projectRules = await projectPermissionRules(this.env, projectId);
        const rulesApply = projectRules.length > 0 && (await runnerHasFeature(this.env, workspace.runnerId, "permission-rules"));
        const rules = rulesApply ? projectRules : undefined;
        // A thread made from a session of this computer: the runner copies it while the thread has none of its own there.
        const from = JSON.parse(this.getMeta("from_session") ?? "null") as ThreadStart["session"] | null;
        const session = from && from.runnerId === workspace.runnerId && workspace.cli === "claude" ? { id: from.id } : undefined;
        const backend = localBackend(this.env, { projectId, threadId, workspace, agent, model, github, account: login.account, reviewModel, shared: input.shared, parallel: input.parallel, rules, session });
        const unavailable = backend.unavailable(spec);
        if (unavailable) throw new Error(unavailable);
        // The person's own CLI does the work, so the run shows that CLI.
        const run = { ...spec, title: CLI_NAMES[workspace.cli] };
        await this.launch(
          stored(run, { harness: workspace.cli, runnerId: workspace.runnerId, computer: workspace.runnerName, folder: workspace.path, ...(input.shared && { shared: true }), ...(login.account && { account: login.account }) }),
          backend.id,
          () => backend.start(run, {}),
          language,
        );
        await this.taskEvents(taskId, LOCAL_PHASES);
        if (projectRules.length && !rulesApply) await this.taskEvents(taskId, [{ type: "log", stream: "system", text: RULES_OUTDATED }]);
        if (login.missing) {
          const text = `${CLI_NAMES[workspace.cli]} has no account "${login.missing}" on ${workspace.runnerName} anymore, so this turn runs with its own login there. Pick another account for this thread from its message box if you like.`;
          await this.taskEvents(taskId, [{ type: "log", stream: "system", text }]);
        }
        // Its CLI session and uncommitted work are on this computer now: later turns stay here.
        if (input.threadRunner !== workspace.runnerId) await project.updateThread(threadId, { runner: { id: workspace.runnerId, by: "auto", reason: null } });
        if (github && this.runningTask()?.id === taskId) await this.schedule(GITHUB_RENEW_SEC, "renewGithub", { taskId, requester: input.requester });
      } else {
        // The sandbox costs the service and holds the project's tokens: not for an address nobody has shown is theirs.
        if (input.requester && !(await userVerified(this.env, input.requester))) throw new Error(UNVERIFIED_MESSAGE);
        // Its place among the turns running at once is taken before the check, so turns starting
        // together see each other; every way out before the turn is recorded gives it back.
        await markSandboxActive(this.env.DB, { taskId, projectId, startedAt: new Date() });
        reserved = true;
        const allowed = await canUseSandbox(this.env, projectId, undefined, taskId);
        if (!allowed.ok) throw new Error(allowed.reason);
        const origin = publicOrigin;
        if (!origin) throw new Error("This server does not know its own address yet, so the sandbox cannot reach it. Its admin needs to set BETTER_AUTH_URL.");
        const model = await projectTaskModel(this.env, projectId, { check: !!this.visualCheckRole() });
        if (!model.ok) throw new Error(model.reason);
        // The model is reached through Myrel (see modelCaller), so no key, the server's or a member's
        // own, ever enters the sandbox, and an OpenAI-compatible call's cost is counted.
        spec.model = { ...model.model, baseUrl: `${origin}${mcpPath}/model` };
        const picked = CloudCli.safeParse(input.threadCli);
        const harness = cloudHarness(picked.success ? picked.data : await projectCloudCli(this.env, projectId), model.model);
        spec.harness = harness.id;
        spec.title = harness.title;
        const projectEnv = await projectCloudEnv(this.env, projectId);
        spec.prompt = fullPrompt({
          kind: "cloud",
          images: model.model.images ?? false,
          saveBranch: saveBranch(threadId),
          harness: harness.id,
          ...(projectEnv && { env: { setup: !!projectEnv.setup, vars: Object.keys(projectEnv.vars), secrets: Object.keys(projectEnv.secrets) } }),
        });
        spec.saveRepos = { dir: SANDBOX_REPOS, branch: saveBranch(threadId) };
        if (skills.length) spec.skills = { url: `${origin}${mcpPath}/skills` };
        const secrets: Record<string, string> = { MYREL_MODEL_API_KEY: token, MYREL_MCP_TOKEN: token };
        // A command's variables travel as secrets, so the stored spec only names them.
        const cloud: McpConnector[] = await Promise.all(
          connectors.map(async (c, i): Promise<McpConnector> => {
            if (c.transport === "http") return { transport: "http", name: c.name, url: `${origin}${mcpPath}/c/${c.name}` };
            const vars = Object.entries(await readSecrets(this.env, { id: c.id, secret: c.secret }));
            const env: Record<string, string> = {};
            vars.forEach(([name, value], j) => {
              env[name] = `MYREL_CONNECTOR_${i}_${j}`;
              secrets[`MYREL_CONNECTOR_${i}_${j}`] = value;
            });
            return { transport: "stdio", name: c.name, command: c.command!, args: c.args ?? [], env };
          }),
        );
        spec.mcp = { url: `${origin}${mcpPath}`, connectors: cloud };
        // The sandbox's disk does not outlive it; the thread's workspace keeps the work outside the
        // repositories between turns (the repositories' own work goes to GitHub, see saveRepos).
        const [github, files, workspace] = await Promise.all([
          projectGithubSecrets(this.env, projectId),
          this.attachmentLinks(origin, input.attachments),
          threadWorkspace(this.env, threadId, spec.timeoutSec + WATCHDOG_GRACE_SEC),
        ]);
        Object.assign(secrets, github.secrets);
        // Revoked when the turn ends or is cancelled (revokeGithub), not left valid for the hour.
        if (github.tokens.length) this.githubTokens.set(taskId, github.tokens);
        if (files.length) secrets.MYREL_FILES = JSON.stringify(files);
        const backend = sandboxBackend(this.env, threadId, input.requester ?? "", await projectCloudNetwork(this.env, projectId), projectEnv);
        const unavailable = backend.unavailable(spec);
        if (unavailable) throw new Error(unavailable);
        if (workspace) {
          spec.workspace = { remote: workspace.remote };
          secrets.MYREL_WORKSPACE_TOKEN = workspace.token;
        }
        await this.launch(stored(spec), backend.id, () => backend.start(spec, secrets), language);
        if (harness.note) await this.taskEvents(taskId, [{ type: "log", stream: "system", text: harness.note }]);
        if (!workspace && (this.env as Partial<Env>).WORKSPACES) {
          await this.taskEvents(taskId, [
            { type: "log", stream: "system", text: "This thread's workspace could not be opened, so this turn's work will not be saved for the next one." },
          ]);
        }
      }
      await this.schedule(spec.timeoutSec + WATCHDOG_GRACE_SEC, "taskWatchdog", { taskId });
      if (this.runningTask()?.backend === "sandbox") await this.schedule(SANDBOX_CHECK_SEC, "sandboxCheck", { taskId });
    } catch (err) {
      // Once recorded, launch() finished the run as failed and finishAgentTurn reported it.
      if (!this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`[0]) {
        if (reserved) await releaseSandboxActive(this.env.DB, taskId).catch((err) => console.error("sandbox active", err));
        await this.revokeGithub(taskId);
        if (place.kind === "local" && input.shared) await this.releaseFolder(place.workspace.runnerId);
        this.deleteMeta("agent_token");
        this.deleteMeta("agent_turn");
        this.deleteMeta("agent_connectors");
        this.clearAccess();
        this.deleteMeta("agent_skills");
        const message = err instanceof Error ? err.message : String(err);
        this.ctx.waitUntil(reportError(this.env, "agent", "thread agent start", err));
        await project.sendMessage({
          threadId,
          authorKind: "system",
          authorId: SYSTEM_ID,
          body: `This thread's agent could not start: ${message}`,
        });
        await project.updateThread(threadId, { status: "failed" });
        await project.notifyThread(threadId, "failed", message);
        await project.setActivity(threadId, false);
      }
    }
  }

  /**
   * Download links for the files attached in the thread, for the sandbox to fetch before the agent
   * starts (see MYREL_FILES in runner-core's task script). Newest first, within a count and size budget.
   */
  private async attachmentLinks(origin: string, attachments: Attachment[]): Promise<{ path: string; url: string }[]> {
    const { projectId } = this.ids();
    const picked: Attachment[] = [];
    let bytes = 0;
    for (const a of [...attachments].reverse()) {
      if (picked.some((p) => p.path === a.path)) continue;
      if (picked.length >= PREFETCH_MAX_FILES || bytes + a.size > PREFETCH_MAX_BYTES) break;
      picked.push(a);
      bytes += a.size;
    }
    return Promise.all(
      picked.map(async (a) => ({ path: a.path, url: await signFileLink(this.env, origin, { projectId, path: a.path, mode: "get", by: THREAD_AGENT_ID }) })),
    );
  }

  /** The agent's run ended: deliver what it left unsaid, settle the thread's state, and take any wakes that waited. */
  private async finishAgentTurn(taskId: string) {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (!row) return;
    this.sql`UPDATE tasks SET reported = 1 WHERE id = ${taskId}`;
    await this.revokeGithub(taskId);
    const ran = JSON.parse(row.spec) as StoredSpec;
    if (ran.shared && ran.runnerId) await this.releaseFolder(ran.runnerId);
    const turn = JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null;
    this.deleteMeta("agent_token");
    this.deleteMeta("agent_turn");
    this.deleteMeta("agent_connectors");
    await this.expireOpenAccess();
    this.clearAccess();
    this.deleteMeta("agent_skills");
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    // Closed while it ran: the card already reads closed, and the cancelled run has nothing to tell anyone.
    if (this.getMeta("closed") === "1") return void (await project.setActivity(threadId, false));
    let pending = turn?.pending ?? [];
    const replied = turn?.replied ?? false;
    const interrupted = this.getMeta("interrupted_task") === taskId;
    const interruptedBy = this.getMeta("interrupted_by");
    this.deleteMeta("interrupted_task");
    this.deleteMeta("interrupted_by");
    const stopped = this.getMeta("stopped_task") === taskId;
    this.deleteMeta("stopped_task");
    const budgetStopped = this.getMeta("budget_stop_task") === taskId;
    this.deleteMeta("budget_stop_task");
    if (budgetStopped && !stopped) {
      // Stopped at the thread's budget: the card asks the person it works for whether to go on.
      const budget = this.budget();
      if (budget) await this.postBudgetCard(budget, { artifacts: pending, stats: this.runStats(row, turn?.mark).stats });
      await project.setActivity(threadId, false);
      await project.threadTurnEnded();
      return;
    }
    if (stopped) {
      // Stopped from the chat: one line, and the thread waits for whoever writes next.
      const tr = (this.getMeta("language") ?? row.language).startsWith("tr");
      await project.sendMessage({
        threadId,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body: tr ? "Durduruldu. Devam etmesi için buraya yazın." : "Stopped. Write here to continue.",
        artifacts: pending,
        stats: this.runStats(row, turn?.mark).stats,
      });
      await project.updateThread(threadId, { status: "review_ready" });
      await project.setActivity(threadId, false);
      if (this.getMeta("dirty") === "1") await this.queue("threadTurn", null);
      return;
    }
    if (interrupted) {
      // Stopped for a message that waits: one line, and that message's turn starts now.
      const tr = (this.getMeta("language") ?? row.language).startsWith("tr");
      await project.sendMessage({
        threadId,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body:
          interruptedBy === "coordinator"
            ? tr
              ? "Myrel durdurdu; koordinatörün notuyla devam ediyor."
              : "Stopped by Myrel; continuing with the coordinator's note."
            : tr
              ? "Durduruldu; yeni mesajla devam ediyor."
              : "Stopped; continuing with the new message.",
        artifacts: pending,
        stats: this.runStats(row, turn?.mark).stats,
      });
      await project.setActivity(threadId, false);
      this.setMeta("dirty", "1");
      await this.queue("threadTurn", null);
      return;
    }
    if (await this.waitForLimit(row, ran, turn, pending)) return;
    const resuming = JSON.parse(this.getMeta("resume_pending") ?? "null") as { resumes: number; delaySec: number; where?: ResumeWhere } | null;
    // A turn that ended on its own ends the chain of automatic continues.
    if (!resuming) this.deleteMeta("auto_resume");
    let lastText: string | null = null;
    // The usage since its last message goes on the message that ends the turn, if there is one.
    const tail = this.runStats(row, turn?.mark).stats;
    let sentTail = false;
    if (!replied && row.status === "done" && row.summary) {
      // It answered in its final message instead of through reply: that answer is still the person's.
      lastText = row.summary;
      await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: row.summary, artifacts: pending, stats: tail });
      pending = [];
      sentTail = true;
    } else if (resuming) {
      // Cut off by the runner going away: one line instead of a failure report; the turn continues.
      const tr = (this.getMeta("language") ?? row.language).startsWith("tr");
      await project.sendMessage({
        threadId,
        authorKind: "system",
        authorId: SYSTEM_ID,
        body: resumingMessage(tr, resuming.resumes, resuming.delaySec, resuming.where),
        artifacts: pending,
        stats: tail,
      });
      pending = [];
      sentTail = true;
      await project.updateThread(threadId, { status: "working" });
      await project.setActivity(threadId, false);
      // Someone wrote meanwhile: their turn continues the work now (it gets the same note).
      if (this.getMeta("dirty") === "1") await this.queue("threadTurn", null);
      return;
    } else if (row.status !== "done") {
      if (row.status === "failed") {
        const failure = Object.assign(new Error(row.summary || row.progress || "failed"), { name: "TaskFailed" });
        this.ctx.waitUntil(reportError(this.env, "agent", `thread turn (${row.backend})`, failure));
      }
      await project.sendMessage({
        threadId,
        authorKind: "agent",
        authorId: THREAD_AGENT_ID,
        body: taskReport(this.toTask(row).title, row, this.taskLog(taskId, 15)),
        artifacts: pending,
        stats: tail,
      });
      pending = [];
      sentTail = true;
    }
    if (pending.length) {
      await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: "", artifacts: pending, stats: tail });
      sentTail = true;
    }
    // Otherwise what it used after its last reply (often the rest of that reply's own model call) joins that reply.
    const last = turn?.lastReplyStats;
    if (!sentTail && last && (tail.inputTokens + tail.outputTokens > 0 || tail.modelMs)) {
      await project.setMessageStats(last.id, this.runStats(row, last.from).stats);
    }
    // Also when only its cards held it open (see resolve) and they were answered before the turn ended.
    const resolved = (turn?.resolved ?? false) || (!!this.getMeta("resolve_after_cards") && !this.externalApprovals().length && this.getMeta("dirty") !== "1");
    if (resolved) this.deleteMeta("resolve_after_cards");
    // An evaluator that finishes without handing in its check would leave the thread that asked waiting.
    const role = this.visualCheckRole();
    if (resolved && role && !role.submitted) {
      await this.handInVisualCheck(role, this.notCheckedCard(role, "The evaluator thread finished without handing in a result.")).catch((err) =>
        console.error("visual check hand-in", err),
      );
    }
    const reviewRole = this.codeReviewRole();
    if (resolved && reviewRole && !reviewRole.submitted) {
      await this.handInCodeReview(reviewRole, { status: "not_reviewed", findings: [], note: "The reviewer thread finished without handing in a review." }).catch((err) =>
        console.error("code review hand-in", err),
      );
    }
    // Read right before the update: a choice card the coordinator passed on meanwhile is the person's now.
    const asked = (turn?.asked ?? false) || (!!turn?.questioned && !!this.getMeta("pending_question"));
    const failed = row.status === "failed" && !replied;
    await project.updateThread(threadId, {
      // A question to the coordinator is answered by the coordinator, so the thread is not waiting on a
      // person, unless something it asked or showed people this turn is.
      status: resolved ? "done" : asked && !turn?.needs ? "working" : failed ? "failed" : "review_ready",
      // An artifact or a repository card waits on people even when the reply did not say so.
      needs: failed ? null : (turn?.needs ?? (this.getMeta("repo_request") ? "blocked" : turn?.published ? "review" : null)),
      resolved,
    });
    const kind = failed ? "failed" : resolved ? "done" : ((turn?.needs === "review" ? "ready" : turn?.needs) ?? ((replied || lastText) && !asked ? "ready" : null));
    if (kind) await project.notifyThread(threadId, kind, lastText ?? turn?.lastReply ?? row.summary ?? "");
    await project.setActivity(threadId, false);
    if (this.getMeta("dirty") === "1") await this.queue("threadTurn", null);
    // Left open and idle, perhaps waiting on a coordinator note: an open standing goal looks whether anything still works.
    if (!resolved) await project.threadTurnEnded();
  }

  /**
   * One MCP message from the thread's agent (POST /api/agent-mcp/:threadId). Only the token of the
   * running turn is accepted. Callable over RPC.
   */
  async agentMcp(token: string, body: unknown): Promise<{ ok: false } | { ok: true; answer: object | null }> {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return { ok: false };
    // Built only for a message that needs the tools: connecting (initialize) must stay quick.
    const answer = await handleMcp(() => this.agentToolset(), { name: "myrel", version: "1" }, body);
    return { ok: true, answer };
  }

  /**
   * Who a model call from the running turn bills (/api/agent-mcp/:threadId/model/*): the project
   * whose key the call uses and the turn's task. Only the running turn's token opens it, and only for
   * a cloud turn: a turn on someone's computer runs their own CLI with their own login, and its token
   * (which that person can read) must not spend the project's or the server's key, unchecked by the
   * plan limits that only a cloud turn passes. Callable over RPC.
   */
  async modelCaller(token: string): Promise<{ projectId: string; taskId: string } | null> {
    const hash = this.getMeta("agent_token");
    const task = this.runningTask();
    if (!hash || !task || task.backend !== "sandbox" || !sameHash(hash, await hashAgentToken(token))) return null;
    return { projectId: this.ids().projectId, taskId: task.id };
  }

  /**
   * What one model call through Myrel took, added to its turn's usage: its time, and its cost (null for
   * a call that used tokens but has no price, counted so plan limits charge each such call). Callable over RPC.
   */
  async modelCall(taskId: string, call: ModelCallReport): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (row?.status !== "running") {
      // The turn's usage is recorded already (a stream that ended after it, say): this call gets its own row.
      const model = row ? (JSON.parse(row.spec) as StoredSpec).model : undefined;
      const { projectId, threadId } = this.ids();
      const ctx = { projectId, threadId, taskId, provider: model?.provider ?? "unknown", model: model?.id ?? "unknown" };
      const cost = call.costUsd === null ? null : Math.round(call.costUsd * 1_000_000);
      await recordLateModelCall(this.env.DB, ctx, cost, call.ms).catch((err) => console.error("late model call", err));
      return;
    }
    if (call.costUsd === null) this.setMeta(`unpriced_calls:${taskId}`, String(this.unpricedCalls(taskId) + 1));
    await this.taskEvents(taskId, [{ type: "usage", inputTokens: 0, outputTokens: 0, modelMs: call.ms, ...(call.costUsd !== null && { costUsd: call.costUsd }) }]);
    // The account's other cloud turns count what this one spent so far (see canUseSandbox).
    const running = this.runningTaskById(taskId);
    if (running?.backend === "sandbox") {
      await updateSandboxSpend(this.env.DB, taskId, this.turnUse(running)).catch((err) => console.error("sandbox spend", err));
    }
  }

  /** Model calls of a cloud turn that could not be priced (see modelCall). */
  private unpricedCalls(taskId: string): number {
    return Number(this.getMeta(`unpriced_calls:${taskId}`) ?? 0);
  }

  /**
   * The connectors this turn's agent gets (see turnConnectors), remembered so the gateway knows
   * which remote ones the turn's token opens. None from a runner too old to pass them on.
   */
  private async turnConnectors(place: Exclude<TaskPlace, { kind: "error" | "wait" }>, requester: string | null): Promise<TurnConnector[]> {
    const { projectId } = this.ids();
    if (place.kind === "local" && !(await runnerHasFeature(this.env, place.workspace.runnerId, "connectors"))) return [];
    const runnerId = place.kind === "local" ? place.workspace.runnerId : undefined;
    const signedOut: ConnectorRow[] = [];
    const connectors = await turnConnectors(this.env, { projectId, userId: requester, place: place.kind, runnerId }, signedOut).catch((err) => {
      console.error("connectors", err);
      return [];
    });
    // A card from an earlier turn whose connectors were signed in to again elsewhere closes first.
    await this.settleSignedIn().catch((err) => console.error("sign-in card", err));
    if (signedOut.length) await this.askToSignIn(signedOut).catch((err) => console.error("sign-in card", err));
    this.setMeta("agent_connectors", JSON.stringify(connectors.map((c) => ({ id: c.id, name: c.name, transport: c.transport }))));
    // Servers gain tools over time; keep the list settings show current without holding up the turn.
    const remote = connectors.filter((c) => c.transport === "http").map((c) => c.id);
    this.ctx.waitUntil(refreshStaleTools(this.env, remote).catch((err) => console.error("connector tools", err)));
    return connectors;
  }

  /**
   * The skills this turn's agent gets (see turnSkills), remembered so the running turn's token
   * opens their files. None from a runner too old to put them next to its CLI.
   */
  private async turnSkills(place: Exclude<TaskPlace, { kind: "error" | "wait" }>, requester: string | null): Promise<TurnSkill[]> {
    const { projectId } = this.ids();
    if (place.kind === "local" && !(await runnerHasFeature(this.env, place.workspace.runnerId, "skills"))) return [];
    const builtins: BuiltinSkillName[] = (await visualCheckOn(this.env, projectId).catch(() => false)) ? ["visual-check"] : [];
    // On a computer a skill its owner may not have written comes tamed (see turnSkills, tameSkillMd).
    const runnerId = place.kind === "local" ? place.workspace.runnerId : undefined;
    const skills = await turnSkills(this.env, { projectId, userId: requester, builtins, place: place.kind, runnerId }).catch((err) => {
      console.error("skills", err);
      return [];
    });
    this.setMeta(
      "agent_skills",
      JSON.stringify(skills.map((s) => ({ id: s.id, name: s.name, tame: s.tame && !s.id.startsWith(BUILTIN_ID_PREFIX) }))),
    );
    return skills;
  }

  /**
   * The skills the running turn was given (GET /api/agent-mcp/:threadId/skills), whose files the
   * route streams to the sandbox or the runner (see streamSkillBundle). Only the running turn's
   * token opens them. Callable over RPC.
   */
  async givenSkills(token: string): Promise<GivenSkill[] | null> {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return null;
    return JSON.parse(this.getMeta("agent_skills") ?? "[]") as GivenSkill[];
  }

  /**
   * Where a remote connector's call from the running turn goes (GET/POST/DELETE
   * /api/agent-mcp/:threadId/c/:name), with its credentials. Only the running turn's token opens
   * it, and only for a connector that turn was given. Callable over RPC.
   */
  async connectorTarget(
    token: string,
    name: string,
  ): Promise<
    | ({ ok: true; title: string } & RemoteTarget)
    | { ok: false; error: "unauthorized" | "not_found" }
    | { ok: false; error: "signed_out"; title: string }
  > {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return { ok: false, error: "unauthorized" };
    const given = JSON.parse(this.getMeta("agent_connectors") ?? "[]") as { id: string; name: string; transport: string }[];
    const connector = given.find((c) => c.name === name && c.transport === "http");
    const target = connector ? await remoteTarget(this.env, connector.id) : null;
    if (target) return { ok: true, ...target, title: name };
    // Its sign-in ended during the turn: the person gets a card to sign in again, the agent a reason.
    const [row] = connector ? await createDb(this.env.DB).select().from(schema.connectors).where(eq(schema.connectors.id, connector.id)) : [];
    if (row?.enabled && row.auth === "oauth" && row.status === "needs_auth") {
      this.ctx.waitUntil(this.askToSignIn([row]).catch((err) => console.error("sign-in card", err)));
      return { ok: false, error: "signed_out", title: row.name };
    }
    return { ok: false, error: "not_found" };
  }

  /**
   * A remote connector answered 401 to the running turn's call (see proxyMcp's onRefused): new
   * credentials to send it again with, or the reason the agent carries on without it. A sign-in
   * that ended puts the card to sign in again in the thread. Callable over RPC.
   */
  async connectorRefused(token: string, name: string, sent: Record<string, string>, again: boolean): Promise<Refusal> {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return { error: "This turn has ended." };
    const given = JSON.parse(this.getMeta("agent_connectors") ?? "[]") as { id: string; name: string; transport: string }[];
    const connector = given.find((c) => c.name === name && c.transport === "http");
    if (!connector) return { error: "This connector is not part of this turn." };
    const answer = await refusedCredentials(this.env, connector.id, sent, again);
    if (!("signedOut" in answer)) return answer;
    this.ctx.waitUntil(this.askToSignIn([answer.signedOut]).catch((err) => console.error("sign-in card", err)));
    return { error: signedOutMessage(answer.signedOut.name) };
  }

  /**
   * The folders the running turn's CLI works in, as its runner reports them when the run starts
   * (feature "project-folders"). Callable over RPC by the RunnerAgent.
   */
  agentFolders(taskId: string, folders: string[]): void {
    if (this.runningTask()?.id === taskId) this.setMeta("access_folders", JSON.stringify(folders));
  }

  /**
   * Claude Code's permission prompt tool (`--permission-prompt-tool mcp__myrel__approve_access`).
   * A path inside the project's folders that still needs permission is about the runner's access
   * level, which Myrel does not widen. A path outside them is put to the person as a card, and the
   * run waits for the answer.
   */
  private approveAccessTool(): Tool {
    return tool({
      name: "approve_access",
      description:
        "Claude Code (and myrel-runner, for Codex's app server) calls this when a step needs permission; it asks the person when the step reaches outside the project's folders. Do not call it yourself.",
      input: z.object({ tool_name: z.string().max(200), input: z.record(z.string(), z.unknown()).default({}), tool_use_id: z.string().optional() }),
      run: async ({ tool_name, input }) => {
        const started = JSON.parse(this.getMeta("access_folders") ?? "[]") as string[];
        const targets = accessTargets(input, started[0]);
        const outside = targets.filter((t) => !insideAny(t.path, started));
        // A file inside the folders asks only when the runner is read-only, which stays as it is.
        if (!outside.length && targets.length) return denyAnswer(ACCESS_LEVEL_DENIED);
        // A command the runner's access level does not run on its own: the person decides here,
        // instead of restarting the runner with --access full.
        if (!outside.length) {
          // Pull requests go through Myrel's GitHub App, which credits the person and follows them.
          if (opensPullRequest(input)) return denyAnswer(USE_OPEN_PULL_REQUEST);
          // Issues too, or the person's own gh would go around the tool's card.
          if (opensIssue(input)) return denyAnswer(USE_OPEN_ISSUES);
          if (this.getMeta("access_commands")) return allowAnswer(input);
          const command = describeCommand(tool_name, input);
          const answer = await this.askAccess(command, command, "command");
          if (answer === null) return denyAnswer("The person did not answer in time about running this. Carry on without it, and say in your reply what you could not do.");
          if (answer === "deny") return denyAnswer("The person did not allow running this. Carry on without it; if the work cannot be done without it, say so in a reply.");
          return allowAnswer(input);
        }
        // Folders the person allowed this turn, or added to the project since it started.
        const workspace = await this.runningWorkspace();
        const allowed = () => [
          ...(JSON.parse(this.getMeta("access_grants") ?? "[]") as string[]),
          ...(workspace ? [workspace.path, ...workspace.folders] : []),
        ];
        for (const target of outside) {
          if (insideAny(target.path, allowed())) continue;
          const answer = await this.askAccess(target.folder, describeRequest(tool_name, target));
          if (answer === null) return denyAnswer(`The person did not answer about ${target.folder} in time. Carry on without it, and say in your reply what you could not reach.`);
          if (answer === "deny") return denyAnswer(`The person did not allow ${target.folder}. Carry on without it; if the work cannot be done without it, say so in a reply.`);
        }
        return allowAnswer(input);
      },
    });
  }

  /**
   * Puts one folder to the person as a card (or joins a card already asking about it) and waits for
   * the answer: null when none came in time or the turn ended.
   */
  private async askAccess(folder: string, what: string, kind?: "command" | "ssh", ssh?: { request: NonNullable<AccessRequest["ssh"]>; body: string }): Promise<AccessAnswer | null> {
    return this.whileWaiting(() => this.waitForAccess(folder, what, kind, ssh));
  }

  /** Runs `wait`, counting its time as the turn waiting on a person (cards waiting side by side count once). */
  private async whileWaiting<T>(wait: () => Promise<T>): Promise<T> {
    const taskId = this.runningTask()?.id;
    if (this.accessWaits++ === 0) this.accessWaitFrom = Date.now();
    try {
      return await wait();
    } finally {
      if (--this.accessWaits === 0 && taskId) {
        const waitMs = Date.now() - this.accessWaitFrom;
        await this.taskEvents(taskId, [{ type: "usage", inputTokens: 0, outputTokens: 0, waitMs }]).catch((err) => console.warn("wait time", err));
      }
    }
  }

  /** How many permission cards the run waits on now, and since when (see askAccess). */
  private accessWaits = 0;
  private accessWaitFrom = 0;

  private async waitForAccess(folder: string, what: string, kind?: "command" | "ssh", ssh?: { request: NonNullable<AccessRequest["ssh"]>; body: string }): Promise<AccessAnswer | null> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const until = Date.now() + ACCESS_WAIT_MS;
    // Only while the turn that asked runs: the next one (queued behind it, say) does not wait for it.
    const taskId = this.runningTask()?.id;
    const running = () => !!taskId && this.runningTask()?.id === taskId;
    // One card at a time: a card's answer is only its label, so with two open it could not tell
    // which folder it was about. A second folder waits for the first card to be answered.
    while (Date.now() < until && running() && this.accessRequests().some((r) => r.folder !== folder && !r.answer)) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!running() || Date.now() >= until) return null;
    let request = this.accessRequests().find((r) => r.folder === folder && r.kind === kind && !r.answer);
    if (!request) {
      request = { id: crypto.randomUUID(), folder, ...(kind && { kind }), ...(ssh && { ssh: ssh.request }) };
      this.setMeta("access_requests", JSON.stringify([...this.accessRequests(), request]));
      const turn = JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null;
      const language = turn?.language ?? "en";
      const body = ssh ? ssh.body : kind === "command" ? commandMessage(folder, language) : accessMessage(folder, what, language);
      const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body });
      // Not news for the next turn, unless someone wrote in between.
      if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
      const id = request.id;
      this.setMeta("access_requests", JSON.stringify(this.accessRequests().map((r) => (r.id === id ? { ...r, messageId: m.id } : r))));
      await project.updateThread(threadId, { status: "blocked" });
      await project.notifyThread(threadId, "decision", body.split("\n")[0]!);
    }
    const id = request.id;
    while (Date.now() < until && running()) {
      const answer = this.accessRequests().find((r) => r.id === id)?.answer;
      if (answer) {
        await project.updateThread(threadId, { status: "working" });
        return answer;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await this.expireAccess(id).catch((err) => console.warn("access card not closed", err));
    return null;
  }

  /**
   * A card nobody answered in time, or whose turn ended first: it closes, so it no longer reads as
   * waiting for the person (nor holds up the next card), and a late tap is an ordinary message.
   */
  private async expireAccess(id: string): Promise<void> {
    const request = this.accessRequests().find((r) => r.id === id);
    if (!request || request.answer) return;
    this.setMeta("access_requests", JSON.stringify(this.accessRequests().map((r) => (r.id === id ? { ...r, answer: "deny", expired: true } : r))));
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    if (request.messageId) await project.editMessage(request.messageId, expiredAccessMessage(request, this.getMeta("language") ?? "en"));
    if (this.runningTask()) await project.updateThread(threadId, { status: "working" });
  }

  /** The cards of a turn that ended while they waited (see expireAccess), connectors' questions too. */
  private async expireOpenAccess(): Promise<void> {
    for (const r of this.accessRequests()) {
      if (!r.answer) await this.expireAccess(r.id).catch((err) => console.warn("access card not closed", err));
    }
    for (const r of this.connectorInputs()) {
      if (!r.answer) await this.expireConnectorInput(r.id).catch((err) => console.warn("connector question not closed", err));
    }
    for (const r of this.connectorApprovals()) {
      if (!r.answer) await this.expireConnectorApproval(r.id).catch((err) => console.warn("connector call card not closed", err));
    }
  }

  // ---- Connectors' questions (MCP 2026-07-28 elicitation, connectors/input.ts) ----


  private connectorInputs(): ConnectorInputRequest[] {
    return JSON.parse(this.getMeta("connector_inputs") ?? "[]") as ConnectorInputRequest[];
  }

  private saveConnectorInput(id: string, patch: Partial<ConnectorInputRequest>) {
    this.setMeta("connector_inputs", JSON.stringify(this.connectorInputs().map((r) => (r.id === id ? { ...r, ...patch } : r))));
  }

  /**
   * A remote connector of the running turn asks the person something in the middle of a tool call
   * (the gateway holds the call, see proxyMcp's onInput): it goes in the thread as a card (a form, or
   * a link to open), and the call waits up to ACCESS_WAIT_MS for the answer, like a folder card. No
   * answer in time, or the turn ending, cancels it; a question Myrel cannot show is declined.
   * Callable over RPC.
   */
  async connectorInput(token: string, name: string, params: unknown): Promise<InputResult> {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return { action: "cancel" };
    return this.askConnectorInput(name, params);
  }

  /**
   * The connector_question tool: myrel-runner calls it when an MCP server of the run's CLI asks the
   * person something the 2025-06-18 way (Codex's app server hands such elicitations to the runner),
   * so it takes the same card as a question through the gateway.
   */
  private connectorQuestionTool(): Tool {
    return tool({
      name: "connector_question",
      description:
        "myrel-runner calls this when an MCP server of the run asks the person something (a form, or a page to open); Myrel puts it on a card and returns the answer. Do not call it yourself.",
      input: z.object({ server: z.string().max(200), request: z.record(z.string(), z.unknown()) }),
      run: async ({ server, request }) => JSON.stringify(await this.askConnectorInput(server || "MCP server", request)),
    });
  }

  private async askConnectorInput(name: string, params: unknown): Promise<InputResult> {
    if (!this.runningTask()) return { action: "cancel" };
    const id = `in_${crypto.randomUUID()}`;
    const card = inputCard(id, name, params);
    if (!card) return { action: "decline" };
    const taskId = this.runningTask()?.id;
    const running = () => !!taskId && this.runningTask()?.id === taskId;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const fields = card.mode === "form" ? (card.fields ?? []) : [];
    this.setMeta("connector_inputs", JSON.stringify([...this.connectorInputs(), { id, fields, mode: card.mode }]));
    return this.whileWaiting(async () => {
      const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatConnectorInput(card) });
      // Not news for the next turn, unless someone wrote in between.
      if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
      this.saveConnectorInput(id, { messageId: m.id });
      const language = (JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null)?.language ?? "en";
      await project.updateThread(threadId, { status: "blocked" });
      await project.notifyThread(threadId, "decision", inputNotice(name, language));
      const until = Date.now() + ACCESS_WAIT_MS;
      while (Date.now() < until && running()) {
        const answer = this.connectorInputs().find((r) => r.id === id)?.answer;
        if (answer) {
          await project.updateThread(threadId, { status: "working" });
          return answer;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await this.expireConnectorInput(id).catch((err) => console.warn("connector question not closed", err));
      return { action: "cancel" };
    });
  }

  /** A connector's question nobody answered in time, or whose turn ended: its card says so, and the connector gets "cancel". */
  private async expireConnectorInput(id: string): Promise<void> {
    const request = this.connectorInputs().find((r) => r.id === id);
    if (!request || request.answer) return;
    this.saveConnectorInput(id, { answer: { action: "cancel" } });
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const message = request.messageId ? await project.getMessage(request.messageId) : null;
    const card = message ? parseConnectorInput(message.body) : null;
    if (card && request.messageId) await project.editMessage(request.messageId, formatConnectorInput({ ...card, answer: { action: "cancel", expired: true } }));
    if (this.runningTask()) await project.updateThread(threadId, { status: "working" });
  }

  /**
   * A person's answer to a connector's question from its card: the person the thread works for, or a
   * project owner or admin, since what they answer the connector acts on. A form's values are checked
   * against its fields. Returns why it cannot be taken, or null. Callable over RPC.
   */
  async connectorInputAnswer(input: { cardId: string; answer: ConnectorInputAnswer; by: { id: string; name: string } }): Promise<string | null> {
    const request = this.connectorInputs().find((r) => r.id === input.cardId);
    if (!request || !request.messageId) return "This question is no longer waiting.";
    if (request.answer) return "This question was answered already.";
    if (!this.runningTask()) return "The turn that asked has ended.";
    const requester = this.getMeta("requester") || this.getMeta("start_actor") || null;
    if (!(await this.mayAnswerFor(input.by.id, requester))) return "Only the person the thread works for, or a project owner or admin, can answer a connector's question.";
    let content: Record<string, InputValue> | undefined;
    if (input.answer.action === "accept" && request.mode === "form") {
      const checked = checkInputContent(request.fields, input.answer.content);
      if (!checked.ok) return checked.error;
      content = checked.content;
    }
    const answer: InputResult = { action: input.answer.action, ...(content && { content }) };
    this.saveConnectorInput(request.id, { answer });
    const project = await getAgentByName(this.env.PROJECT_AGENT, this.ids().projectId);
    const message = await project.getMessage(request.messageId);
    const card = message ? parseConnectorInput(message.body) : null;
    if (card) await project.editMessage(request.messageId, formatConnectorInput({ ...card, answer: { ...answer, by: input.by.name } }));
    return null;
  }

  // ---- Connector calls that need a person's OK (a marked thread, a tool not annotated read-only) ----

  private connectorApprovals(): ConnectorApproval[] {
    return JSON.parse(this.getMeta("connector_approvals") ?? "[]") as ConnectorApproval[];
  }

  private saveConnectorApproval(id: string, patch: Partial<ConnectorApproval>) {
    this.setMeta("connector_approvals", JSON.stringify(this.connectorApprovals().map((r) => (r.id === id ? { ...r, ...patch } : r))));
  }

  /** Connector tools a person allowed for the rest of this thread, each for the version it was then. */
  private alwaysAllowed(): AlwaysAllowed[] {
    return JSON.parse(this.getMeta("connector_always") ?? "[]") as AlwaysAllowed[];
  }

  private allowAlways(request: ConnectorApproval) {
    const kept = this.alwaysAllowed().filter((a) => a.connector !== request.connector || a.tool !== request.tool);
    const next = [...kept, { connector: request.connector, tool: request.tool, ...(request.fingerprint && { fingerprint: request.fingerprint }) }];
    this.setMeta("connector_always", JSON.stringify(next.slice(-200)));
  }

  /**
   * A remote connector's tool that is not annotated read-only, called by the running turn (see
   * proxyMcp's onAct). In a thread that read outside text, the call may come from that text rather
   * than the person, so it goes in the thread as a card and the gateway holds it up to ACCESS_WAIT_MS
   * for the person the thread works for, or an owner or admin. Null when it may go; else what the
   * agent is told. An unmarked thread's calls go directly, and so do the calls of a tool someone
   * allowed for the rest of this thread while it is the version it was then (`fingerprint`, the
   * tool's approved version now). Callable over RPC.
   */
  async connectorApproval(token: string, name: string, tool: string, args: unknown, fingerprint?: string): Promise<string | null> {
    const hash = this.getMeta("agent_token");
    if (!hash || !this.runningTask() || !sameHash(hash, await hashAgentToken(token))) return "This turn has ended.";
    const sources = this.externalSources();
    if (!sources.length) return null;
    if (this.alwaysAllowed().some((a) => a.connector === name && a.tool === tool && a.fingerprint === fingerprint)) return null;
    const taskId = this.runningTask()?.id;
    const running = () => !!taskId && this.runningTask()?.id === taskId;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.language();
    const request: ConnectorApproval = {
      id: `ca_${crypto.randomUUID()}`,
      connector: name,
      tool,
      preview: connectorCallPreview(args),
      requester: this.getMeta("requester") || this.getMeta("start_actor") || null,
      ...(fingerprint && { fingerprint }),
    };
    const id = request.id;
    this.setMeta("connector_approvals", JSON.stringify([...this.connectorApprovals(), request]));
    return this.whileWaiting(async () => {
      const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: connectorApprovalMessage(request, sources, language) });
      // Not news for the next turn, unless someone wrote in between.
      if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
      this.saveConnectorApproval(id, { messageId: m.id });
      await project.updateThread(threadId, { status: "blocked" });
      await project.notifyThread(threadId, "decision", connectorApprovalNotice(request, language));
      const until = Date.now() + ACCESS_WAIT_MS;
      while (Date.now() < until && running()) {
        const answer = this.connectorApprovals().find((r) => r.id === id)?.answer;
        if (answer) {
          await project.updateThread(threadId, { status: "working" });
          return answer === "deny" ? connectorRefusedResult(request, false) : null;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await this.expireConnectorApproval(id).catch((err) => console.warn("connector call card not closed", err));
      return connectorRefusedResult(request, true);
    });
  }

  /** A connector call's card nobody answered in time, or whose turn ended: it says so, and the call does not run. */
  private async expireConnectorApproval(id: string): Promise<void> {
    const request = this.connectorApprovals().find((r) => r.id === id);
    if (!request || request.answer) return;
    this.saveConnectorApproval(id, { answer: "deny", expired: true });
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    if (request.messageId) await project.editMessage(request.messageId, expiredConnectorApprovalMessage(request, this.language()));
    if (this.runningTask()) await project.updateThread(threadId, { status: "working" });
  }

  /**
   * A person answered a connector call's card: the person the thread works for, or a project owner or
   * admin. Anyone else's tap is an ordinary message. Returns false when the message is not such an answer.
   */
  private async answerConnectorApproval(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    const answer = connectorApprovalAnswer(reason.body ?? "");
    const open = this.connectorApprovals().filter((r) => !r.answer && r.messageId);
    if (!answer || !open.length || !this.runningTask()) return false;
    // A tap answers its own card; words typed in answer the oldest one.
    const request = reason.pick ? open.find((r) => r.messageId === reason.pick!.messageId) : open[0];
    if (!request || !(await this.mayAnswerFor(reason.authorId, request.requester))) return false;
    if (answer === "always") this.allowAlways(request);
    this.saveConnectorApproval(request.id, { answer });
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.editMessage(request.messageId!, answeredConnectorApprovalMessage(request, this.language())).catch((err) => console.warn("connector call card not shortened", err));
    // The answer was for this turn: it is not news for the next one.
    if (reason.seq !== undefined && reason.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) {
      this.setMeta("last_seen_seq", String(reason.seq));
      await project.updateThread(threadId, { seenSeq: reason.seq });
    }
    return true;
  }

  /**
   * ssh_run, on a local turn whose computer runs SSH for Myrel (feature "ssh") and holds the key of
   * at least one of the project's servers. Each command is put to the computer's owner as a card
   * (ssh-access.ts) unless they allowed that server for this turn; destructive ones always ask. The
   * computer's runner runs it with Myrel's key and the server key the person confirmed, and every
   * request goes in the project's SSH history.
   */
  private async sshRunTool(): Promise<Tool | null> {
    const workspace = await this.runningWorkspace();
    if (!workspace || !(await runnerHasFeature(this.env, workspace.runnerId, "ssh"))) return null;
    const { projectId, threadId } = this.ids();
    const hosts = await projectSshHostRows(this.env, projectId, workspace.runnerId);
    if (!hosts.length) return null;
    const usable = hosts.filter((h) => h.rule === "ask" && h.hostKey);
    const list = hosts.map((h) => `${h.alias} (${h.user}@${h.host}${h.port === 22 ? "" : `:${h.port}`}${h.rule === "off" ? ", turned off" : !h.hostKey ? ", not set up yet" : ""})`).join(", ");
    return tool({
      name: "ssh_run",
      description:
        `Runs one shell command on one of the project's SSH servers, from ${workspace.runnerName}, after its owner allows it on a card in the thread (they may also allow the server for the rest of this turn). ` +
        `Servers: ${list}. Only these; \`ssh <server> <command>\` in your shell goes through this tool too. One command per call, no interactive sessions, no file copies; at most 5 minutes and 200 KB of output. ` +
        "Give the reason the person sees on the card. Before a destructive command (rm, reboot, systemctl stop, DROP…) explain in a reply why it is needed. " +
        "Returns JSON with exit_code, stdout and stderr.",
      input: z.object({
        host: z.string().min(1).max(300).describe("The server's name in the project's SSH settings, e.g. prod-web."),
        command: z.string().min(1).max(20_000).describe("The command, run by the server user's shell."),
        reason: z.string().max(1000).default("").describe("Why, in a sentence, for the person deciding."),
      }),
      run: async ({ host, command, reason }) => {
        const row = matchSshHost(await projectSshHostRows(this.env, projectId, workspace.runnerId), host);
        if (!row) {
          const others = matchSshHost(await projectSshHostRows(this.env, projectId), host);
          throw new Error(
            others
              ? `${host} is set up on another computer of the project, and this turn runs on ${workspace.runnerName}. Say so in a reply.`
              : `${host} is not one of the project's SSH servers${usable.length ? ` (${usable.map((h) => h.alias).join(", ")})` : ""}. Agents can only reach servers in the project's SSH settings; if this one is needed, ask the person to add it there.`,
          );
        }
        const target = sshTarget(row);
        if (row.rule === "off") throw new Error(`${row.alias} is turned off in the project's SSH settings. Carry on without it, or ask the person to turn it on.`);
        if (!target) throw new Error(`${row.alias} is not set up yet: the person has to confirm its server key in the project's SSH settings first.`);
        const danger = destructiveCommand(command);
        const audit = { projectId, hostId: row.id, alias: row.alias, threadId, command, reason: reason || null };
        const grants = JSON.parse(this.getMeta("ssh_grants") ?? "{}") as Record<string, string>;
        let decision: "once" | "turn" = "turn";
        let approvedBy: string | null = grants[row.id] ?? null;
        if (danger || !approvedBy) {
          const card = { alias: row.alias, user: row.user, host: row.host, port: row.port, computer: workspace.runnerName, hostFingerprint: row.hostFingerprint, command, reason, danger };
          const language = (JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null)?.language ?? "en";
          const key = `ssh:${row.id}:${crypto.randomUUID()}`;
          const answer = await this.askAccess(key, command, "ssh", { request: { hostId: row.id, alias: row.alias, command, danger }, body: sshMessage(card, language) });
          const asked = this.accessRequests().find((r) => r.folder === key);
          approvedBy = asked?.by ?? null;
          if (answer === null || answer === "deny") {
            await recordSshAudit(this.env, { ...audit, decision: answer ?? "timeout", approvedBy: answer ? approvedBy : null });
            throw new Error(
              answer === null
                ? "The person did not answer in time, so the command did not run. Carry on without it, and say in your reply what you could not do."
                : "The person did not allow this command. Carry on without it; if the work cannot be done without it, say so in a reply.",
            );
          }
          decision = answer === "always" ? "turn" : "once";
          if (answer === "always" && approvedBy) this.setMeta("ssh_grants", JSON.stringify({ ...grants, [row.id]: approvedBy }));
        }
        const runner = await getAgentByName(this.env.RUNNER_AGENT, row.runnerId);
        const ran = await runner.ssh(target, command);
        const taskId = this.runningTask()?.id;
        if (!ran.ok) {
          await recordSshAudit(this.env, { ...audit, decision: "failed", approvedBy, output: ran.reason });
          throw new Error(`The computer could not run it: ${ran.reason}`);
        }
        const { result } = ran;
        await recordSshAudit(this.env, { ...audit, decision, approvedBy, exitCode: result.exitCode, ms: result.ms, output: result.stdout || result.stderr });
        if (taskId) {
          const status = result.error ? result.error : `exit ${result.exitCode}`;
          await this.taskEvents(taskId, [{ type: "tool", name: "ssh", title: `SSH ${row.alias}: ${command.split("\n")[0]!.slice(0, 300)} (${status}, ${(result.ms / 1000).toFixed(1)} s)` }]);
        }
        return sshToolOutput(result);
      },
    });
  }

  /** A person answered the running turn's folder cards. Returns false when the message is not such an answer. */
  private async answerAccess(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    // Only one card is open at a time (see askAccess); the answer is for that one alone.
    const open = this.accessRequests().filter((r) => !r.answer).slice(0, 1);
    const first = open[0];
    const body = reason.body ?? "";
    const answer = first?.kind === "ssh" ? sshAnswer(body, !!first.ssh?.danger) : first?.kind === "command" ? commandAnswer(body) : accessAnswer(body);
    if (!answer || !open.length || !this.runningTask()) return false;
    // A tap on another card with the same label is that card's answer.
    if (reason.pick && reason.pick.messageId !== first?.messageId) return false;
    const { projectId } = this.ids();
    // The folders are on someone's own computer: only they answer for it. Anyone else's
    // "yes" is an ordinary message.
    const workspace = await this.runningWorkspace();
    if (!workspace || !reason.authorId || !(await ownsComputer(this.env, workspace.runnerId, reason.authorId))) return false;
    const given = answer;
    const grants = JSON.parse(this.getMeta("access_grants") ?? "[]") as string[];
    for (const r of open) {
      r.by = reason.authorId;
      // A server for the rest of the turn (never for a destructive command: its card has no such option).
      if (r.kind === "ssh") {
        r.answer = given;
        continue;
      }
      if (r.kind === "command") {
        if (given === "always") this.setMeta("access_commands", "1");
        r.answer = given;
        continue;
      }
      let mine = given;
      if (mine === "always" && !(await this.addProjectFolder(projectId, r.folder))) mine = "once";
      if (mine !== "deny") grants.push(r.folder);
      r.answer = mine;
    }
    this.setMeta("access_grants", JSON.stringify(grants));
    this.setMeta("access_requests", JSON.stringify(this.accessRequests().map((r) => open.find((o) => o.id === r.id) ?? r)));
    // The answered card shrinks to one line; the explanation was for while it waited.
    const turn = JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    for (const r of open) {
      if (!r.messageId) continue;
      const short = r.kind === "ssh" && r.ssh ? answeredSshMessage(r.ssh, turn?.language ?? "en") : answeredAccessMessage(r, turn?.language ?? "en");
      await project.editMessage(r.messageId, short).catch((err) => console.warn("access card not shortened", err));
    }
    // The answer was for this turn: it is not news for the next one.
    if (reason.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) {
      this.setMeta("last_seen_seq", String(reason.seq));
      await project.updateThread(this.ids().threadId, { seenSeq: reason.seq });
    }
    return true;
  }

  private repoRequest(): RepoRequest | null {
    return JSON.parse(this.getMeta("repo_request") ?? "null") as RepoRequest | null;
  }

  // ---- Visual check (see checks/loop.ts) ----------------------------------

  /** The round this thread asked for last, if any. */
  private visualCheck(): VisualCheckState | null {
    return JSON.parse(this.getMeta("visual_check") ?? "null") as VisualCheckState | null;
  }

  /** What this thread checks, when it is a visual check's evaluator. */
  private visualCheckRole(): VisualCheckRole | null {
    return JSON.parse(this.getMeta("visual_check_role") ?? "null") as VisualCheckRole | null;
  }

  private notCheckedCard(role: VisualCheckRole, note: string): VisualCheckCard {
    return {
      id: role.checkId,
      round: role.round,
      status: "not_checked",
      evaluatorThreadId: this.ids().threadId,
      folder: role.folder,
      branch: role.branch,
      blocking: [],
      acceptance: [],
      sheets: [],
      diffs: [],
      note,
    };
  }

  /**
   * request_visual_check: starts the next round. The evaluator runs on the computer this thread runs
   * on (its branch and the browser are there), with another CLI when the computer has one.
   */
  private async requestVisualCheck(input: { branch: string; repo?: string; what: string; evaluator?: EvaluatorRequest }): Promise<string> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const current = this.visualCheck();
    if (current?.status === "running") return `Round ${current.round} of the visual check is still running; its result will wake you. End your turn.`;
    const done = roundsDone(current);
    if (current && done >= VISUAL_CHECK_ROUNDS && !(await this.personWroteSince(current.resultSeq ?? 0))) {
      return `${VISUAL_CHECK_ROUNDS} rounds are done. Ask the person with ask_decision whether to accept the work as it is, run one more round, or change the brief; another round can start once they have answered.`;
    }
    const row = this.runningTask();
    const spec = row ? (JSON.parse(row.spec) as StoredSpec) : null;
    // The evaluator works where this thread does: on its computer, or in the cloud.
    const cloud = row?.backend === "sandbox";
    if (!row || !spec || (!cloud && !spec.runnerId)) {
      return "Not started: ask for a visual check while you work (in a turn), on the computer or in the cloud where the change is.";
    }
    const thread = await project.getThread(threadId);
    if (!thread) throw new Error("This thread is gone.");
    const tr = (JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null)?.language === "tr";
    const id = current?.id ?? createId("check");
    const round = done + 1;
    const folder = checkFolder(id, round);
    const card: VisualCheckCard = { id, round, status: "running", evaluatorThreadId: null, folder, branch: input.branch, blocking: [], acceptance: [], sheets: [], diffs: [] };
    const post = async (body: VisualCheckCard) => {
      const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatVisualCheck(body) });
      if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
      return m;
    };
    // A computer whose runner said its browser cannot start is told now, not after an evaluator's
    // turn, and on a card, so people see the command wherever they read the thread.
    const browser = cloud ? undefined : await runnerBrowser(this.env, spec.runnerId!).catch(() => undefined);
    if (browser?.status === "missing-libs") {
      const missing = (browser.missing ?? []).slice(0, 5).join(", ");
      const note = tr
        ? `Başlamadı: bu bilgisayarda kontrolün tarayıcısının ihtiyaç duyduğu sistem kütüphaneleri eksik (${missing}). Bilgisayarın sahibi aşağıdaki komutu bir kez çalıştırsın; runner yeniden başlayınca kontrol yeniden istenebilir.`
        : `Not started: this computer lacks the system libraries the check's browser needs (${missing}). The computer's owner runs the command below once; once the runner restarts the check can be asked for again.`;
      const m = await post({ ...card, status: "not_checked", note, command: VISUAL_CHECK_DEPS_COMMAND });
      this.setMeta("visual_check", JSON.stringify({ id, round, status: "not_checked", evaluatorThreadId: null, messageId: m.id, folder, branch: input.branch, unstarted: true } satisfies VisualCheckState));
      return `Not started: this computer lacks the system libraries the check's browser needs (${missing}); a card in this thread shows the person the command to run (${VISUAL_CHECK_DEPS_COMMAND}). Tell them in one line, carry on without the check, and ask for it again once they have run it.`;
    }
    const requester = this.getMeta("requester") || null;
    let choice: EvaluatorChoice;
    let runner: ThreadRunner;
    if (cloud) {
      // In the cloud every CLI reaches the same model through Myrel (CHECK_MODEL when the server
      // sets one): the CLI asked for, else this thread's, else the project's cloud CLI.
      const asked = CloudCli.safeParse(input.evaluator?.cli);
      const own = CloudCli.safeParse(thread.cli?.id);
      const cli = asked.success ? asked.data : own.success ? own.data : await projectCloudCli(this.env, projectId);
      choice = { cli, model: null, account: null, source: asked.success ? "request" : "cloud" };
      runner = { id: CLOUD_RUNNER, by: "auto", reason: null };
    } else {
      const workspace = await workspaceClis(this.env, projectId, { runnerId: spec.runnerId! });
      const othersAllowed = await runnerHasFeature(this.env, spec.runnerId!, "agent-clis");
      // The one asked for this check, else the project's choice, else the person's own, else another
      // CLI than this one (see resolveEvaluator).
      choice = resolveEvaluator({
        ...(input.evaluator && { once: input.evaluator }),
        ...(await checkModels(this.env, projectId, requester)),
        clis: workspace?.clis ?? [],
        coderCli: spec.harness,
        othersAllowed,
      });
      runner = { id: spec.runnerId!, by: "auto", reason: null };
    }
    const cli = choice.cli;
    // The branch's pull request, so the evaluator knows its CI result.
    const open = (await listPullRequests(this.env.DB, projectId, threadId).catch(() => [])).find((p) => p.branch === input.branch && p.state !== "closed");
    const pr = open ? { url: open.url, checks: open.checks } : null;
    const m = await post(card);
    const reason =
      choice.source === "cloud"
        ? tr
          ? "Görsel kontrol: iş gibi bulutta"
          : "Visual check: in the cloud, like the work"
        : choice.source === "request"
        ? tr
          ? "Görsel kontrol: bu kontrol için istenen"
          : "Visual check: asked for this check"
        : choice.source === "project"
          ? tr
            ? "Görsel kontrol: projenin değerlendirici ayarı"
            : "Visual check: the project's evaluator setting"
          : choice.source === "account"
            ? tr
              ? "Görsel kontrol: kişinin değerlendirici ayarı"
              : "Visual check: the person's evaluator setting"
            : cli === spec.harness
              ? tr
                ? "Görsel kontrol: bu bilgisayarda başka bir CLI yok"
                : "Visual check: no other CLI on this computer"
              : tr
                ? "Görsel kontrol: işi yapandan farklı bir CLI"
                : "Visual check: another CLI than the one that made the change";
    const cliLabel = CLI_NAMES[cli as keyof typeof CLI_NAMES] ?? cli;
    const runsAs = cloud
      ? `${cliLabel} in the cloud`
      : choice.model
        ? `${cliLabel} (${[choice.model.model && `model ${choice.model.model}`, choice.model.effort && `effort ${choice.model.effort}`].filter(Boolean).join(", ")})`
        : `${cliLabel} with its default model`;
    const state: VisualCheckState = { id, round, status: "running", evaluatorThreadId: null, messageId: m.id, folder, branch: input.branch };
    this.setMeta("visual_check", JSON.stringify(state));
    try {
      const evaluator = await project.startVisualCheck({
        notice: checkNotice(thread.title, round),
        title: checkTitle(thread.title, round),
        brief: evaluatorBrief({ checkId: id, round, coderTitle: thread.title, repo: input.repo ?? null, branch: input.branch, what: input.what, folder, runsAs, pr }),
        cli: { id: cli, options: [cli], by: "coordinator", reason, ...(choice.account && { account: choice.account }) },
        runner,
        model: choice.model,
        actor: requester,
        check: { checkId: id, round, coderThreadId: threadId, folder, branch: input.branch },
      });
      this.setMeta("visual_check", JSON.stringify({ ...state, evaluatorThreadId: evaluator.id }));
      await project.editMessage(m.id, formatVisualCheck({ ...card, evaluatorThreadId: evaluator.id }));
    } catch (err) {
      const note = `The evaluator thread could not start: ${err instanceof Error ? err.message : String(err)}`.slice(0, 600);
      this.setMeta("visual_check", JSON.stringify({ ...state, status: "not_checked", unstarted: true } satisfies VisualCheckState));
      await project.editMessage(m.id, formatVisualCheck({ ...card, status: "not_checked", note }));
      return `Not started. ${note}`;
    }
    await this.schedule(VISUAL_CHECK_TIMEOUT_SEC, "visualCheckTimeout", { id, round });
    const skipped = choice.skipped ? ` (Not as set: ${choice.skipped}.)` : "";
    return `Round ${round} started: an evaluator thread with ${runsAs} checks branch ${input.branch}, and its card is in this thread.${skipped} Its result wakes you. The pull request does not have to wait for it: open it now if you would anyway, then end your turn.`;
  }

  /**
   * What resolve says when this thread's open or merged pull requests change what people see and
   * no visual check ran on the work (see checks/risk.ts); null when they do not, or when the agent
   * was already told about these pull requests and resolves anyway.
   */
  private async uncheckedChange(): Promise<string | null> {
    const { projectId, threadId } = this.ids();
    const prs = (await listPullRequests(this.env.DB, projectId, threadId)).filter((p) => p.state !== "closed").slice(0, 5);
    if (!prs.length) return null;
    const key = prs.map((p) => `${p.repo}#${p.number}`).sort().join(" ");
    if (this.getMeta("check_reminded") === key) return null;
    const read: { pr: string; risk: ChangeRisk }[] = [];
    for (const pr of prs) {
      const files = await pullFiles(this.env, projectId, threadId, pr.repo, pr.number);
      if (files) read.push({ pr: `${pr.repo}#${pr.number}`, risk: changeRisk(files.files.map((f) => f.path)) });
    }
    const note = uncheckedNote(read);
    if (note) this.setMeta("check_reminded", key);
    return note;
  }

  /** A person wrote in this thread after the given message. */
  private async personWroteSince(seq: number): Promise<boolean> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const ctx = await project.getThreadContext(threadId);
    return !!ctx?.messages.some((m) => m.authorKind === "user" && m.seq > seq);
  }

  /** submit_visual_check: judges the evaluator's verdict with the rules, then hands the round back. */
  private async submitVisualCheck(role: VisualCheckRole, input: { checkId: string; couldNotCheck?: string }): Promise<string> {
    if (input.checkId !== role.checkId) return `That is not this thread's check: its id is ${role.checkId}.`;
    if (role.submitted) return "This round is already handed in. Tell people the verdict and resolve this thread.";
    if (input.couldNotCheck) {
      const delivered = await this.handInVisualCheck(role, this.notCheckedCard(role, input.couldNotCheck));
      return delivered
        ? "Handed in as not checked. Tell people why in one or two sentences (with any command they need to run) and resolve this thread."
        : "The thread that asked no longer waits for this round. Tell people and resolve this thread.";
    }
    const project = await getAgentByName(this.env.PROJECT_AGENT, this.ids().projectId);
    const files = await project.listFiles(`${role.folder}/`);
    const names = new Set(files.map((f) => f.path.slice(role.folder.length + 1)));
    const readJson = async (name: string): Promise<unknown | string> => {
      if (!names.has(name)) return `${name} is not in ${role.folder}/: upload it there (file_upload_url) and call submit_visual_check again.`;
      const { text } = await project.readFileText(`${role.folder}/${name}`);
      try {
        return JSON.parse(text ?? "");
      } catch {
        return `${name} in ${role.folder}/ is not valid JSON.`;
      }
    };
    const rawReport = await readJson("report.json");
    if (typeof rawReport === "string") return rawReport;
    const rawVerdict = await readJson("verdict.json");
    if (typeof rawVerdict === "string") return rawVerdict;
    const report = CheckReport.safeParse(rawReport);
    if (!report.success) return `report.json is not the one capture.mjs writes: ${report.error.issues[0]?.message ?? "invalid"}. Upload the file capture.mjs wrote.`;
    const verdict = CheckVerdict.safeParse(rawVerdict);
    if (!verdict.success) {
      const issue = verdict.error.issues[0];
      return `verdict.json does not match the format in rubric.md: ${issue?.path.join(".") || "(top)"}: ${issue?.message ?? "invalid"}. Fix it, upload it again and resubmit.`;
    }
    const judged = await judgeCheck(report.data, verdict.data, async (path) => names.has(path));
    if (!judged.ok) return `Not handed in yet. Fix these, upload again and resubmit:\n${judged.problems.map((p) => `- ${p}`).join("\n")}`;
    const sheets = [...names].filter((n) => n.endsWith(".sheet.png")).map((n) => `${role.folder}/${n}`);
    const diffs = [...names].filter((n) => n.endsWith(".diff.png")).map((n) => `${role.folder}/${n}`);
    const card = judgedCard(this.notCheckedCard(role, ""), judged.check, { folder: role.folder, sheets, diffs, has: (n) => names.has(n) });
    delete card.note;
    if (judged.check.notes.length) card.note = judged.check.notes.join(" ").slice(0, 600);
    const delivered = await this.handInVisualCheck(role, card);
    if (!delivered) return "The thread that asked no longer waits for this round (it timed out or moved on). Tell people the verdict and resolve this thread.";
    return `Handed in: ${card.status}${judged.check.notes.length ? ` (${judged.check.notes.join(" ")})` : ""}. Myrel showed it in the thread that asked and woke it. Tell people the verdict in one or two sentences and resolve this thread.`;
  }

  /** Gives a round's result to the thread that asked, once. */
  private async handInVisualCheck(role: VisualCheckRole, card: VisualCheckCard): Promise<boolean> {
    this.setMeta("visual_check_role", JSON.stringify({ ...role, submitted: true }));
    // Its row under the checked thread shows the verdict.
    const { projectId, threadId } = this.ids();
    await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).updateThread(threadId, { label: `check:${card.status}` });
    const coder = await getAgentByName(this.env.THREAD_AGENT, role.coderThreadId);
    return coder.visualCheckResult({ checkId: role.checkId, card });
  }

  /** visual_check_links: an upload link for the round's folder and a link to the approved screenshots. */
  private async visualCheckLinks(role: VisualCheckRole, checkId: string): Promise<string> {
    if (checkId !== role.checkId) return `That is not this thread's check: its id is ${role.checkId}.`;
    const { projectId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const origin = await project.publicOrigin();
    if (!origin) return "Myrel does not know its own address yet, so it cannot make links. Upload the files one by one with file_upload_url.";
    const minutes = VISUAL_CHECK_TIMEOUT_SEC / 60 + 30;
    const upload = await signFileLink(this.env, origin, { projectId, path: role.folder, mode: "put-folder", by: THREAD_AGENT_ID }, Date.now(), minutes);
    const baseline = `${await signFileLink(this.env, origin, { projectId, path: VISUAL_CHECK_BASELINE, mode: "get-folder", by: THREAD_AGENT_ID }, Date.now(), minutes)}&list=1`;
    const approved = (await project.listFiles(`${VISUAL_CHECK_BASELINE}/`)).filter((f) => f.path.startsWith(`${VISUAL_CHECK_BASELINE}/`)).length;
    return [
      approved
        ? `Approved screenshots (${approved}): node <skill>/scripts/baseline.mjs "${baseline}" <out>-baseline, then capture with --baseline <out>-baseline. Unchanged screens need no new look; judge the changed and new ones.`
        : "No screenshots are approved yet: every screen counts as new, so capture without --baseline.",
      `Upload the results once verdict.mjs has run: node <skill>/scripts/upload.mjs <out> "${upload}"`,
      "Keep these links out of your replies.",
    ].join("\n");
  }

  /**
   * A person's answer to a round's card: accept it as it is (the thread carries on without fixing its
   * findings), or make its screenshots the approved ones later checks compare against. Returns why it
   * cannot be done, or null. Callable over RPC.
   */
  async visualCheckAction(input: { checkId: string; action: VisualCheckAction; by: { id: string; name: string } }): Promise<string | null> {
    const state = this.visualCheck();
    if (!state || state.id !== input.checkId) return "This check is no longer this thread's latest.";
    if (state.status === "running") return "The round is still running.";
    const { projectId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const message = await project.getMessage(state.messageId);
    const card = message ? parseVisualCheck(message.body) : null;
    if (!card) return "The card is gone.";
    if (input.action === "accept") {
      if (state.status === "passed") return "The round passed; there is nothing to accept.";
      if (card.acceptedBy) return null;
      await project.editMessage(state.messageId, formatVisualCheck({ ...card, acceptedBy: input.by.name }));
      await this.wake({
        kind: "coordinator",
        note: `${input.by.name} accepted visual check round ${state.round} as it is: its findings need no fixing. Carry on with the work (open or keep the pull request) and do not ask for another round for them.`,
      });
      return null;
    }
    if (!this.env.FILES) return "Files are not set up on this server.";
    // The round's own screenshots, not its contact sheets, marked copies or diffs.
    const shots = (await project.listFiles(`${state.folder}/`)).filter(
      (f) => /^[^/]+\.png$/.test(f.path.slice(state.folder.length + 1)) && !/\.(sheet|diff)\.png$/.test(f.path),
    );
    if (!shots.length) return "This round has no screenshots to approve.";
    for (const f of shots) {
      const object = await this.env.FILES.get(fileKey(projectId, f.path));
      if (!object) continue;
      const path = `${VISUAL_CHECK_BASELINE}/${f.path.slice(state.folder.length + 1)}`;
      await this.env.FILES.put(fileKey(projectId, path), await object.arrayBuffer(), { httpMetadata: { contentType: "image/png" } });
      await project.recordFile({ path, size: object.size, contentType: "image/png" }, { kind: "user", id: input.by.id });
    }
    await project.editMessage(state.messageId, formatVisualCheck({ ...card, baselineBy: input.by.name }));
    return null;
  }

  /**
   * A round's result, from its evaluator (or the timeout): the card shows it, and the thread wakes
   * with what to do. False when this thread no longer waits for that round. Callable over RPC.
   */
  async visualCheckResult(input: { checkId: string; card: VisualCheckCard }): Promise<boolean> {
    const state = this.visualCheck();
    if (!state || state.id !== input.checkId || state.round !== input.card.round || state.status !== "running") return false;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const card: VisualCheckCard = { ...input.card, evaluatorThreadId: input.card.evaluatorThreadId ?? state.evaluatorThreadId };
    await project.editMessage(state.messageId, formatVisualCheck(card));
    const ctx = await project.getThreadContext(threadId);
    const lastSeq = ctx?.messages.at(-1)?.seq ?? 0;
    this.setMeta("visual_check", JSON.stringify({ ...state, status: card.status, resultSeq: lastSeq } satisfies VisualCheckState));
    await this.wake({ kind: "coordinator", note: resultNote(card) });
    return true;
  }

  /** A round that never came back is reported as not checked, so the thread is not held up for good. */
  async visualCheckTimeout(payload: { id: string; round: number }): Promise<void> {
    const state = this.visualCheck();
    if (!state || state.id !== payload.id || state.round !== payload.round || state.status !== "running") return;
    await this.visualCheckResult({
      checkId: state.id,
      card: {
        id: state.id,
        round: state.round,
        status: "not_checked",
        evaluatorThreadId: state.evaluatorThreadId,
        folder: state.folder,
        branch: state.branch,
        blocking: [],
        acceptance: [],
        sheets: [],
        diffs: [],
        note: `The evaluator did not hand in a result within ${VISUAL_CHECK_TIMEOUT_SEC / 60} minutes.`,
      },
    });
  }

  // ---- CI gate and code review (see github/pulls.ts ciHolds, checks/review.ts) ----

  /** The pull requests whose CI this thread waits on to finish, set when resolve was held for them. */
  private ciWait(): string[] {
    return JSON.parse(this.getMeta("ci_wait") ?? "[]") as string[];
  }

  /**
   * What resolve answers while one of the thread's open pull requests has CI running or red, or
   * null. Remembers which ones it waits on, so CI turning green wakes the thread (ciPassed); a commit
   * whose CI has not shown up yet is looked at again once it had time to (ciRecheck).
   */
  private async ciHeld(): Promise<string | null> {
    const { projectId, threadId } = this.ids();
    const holds = await ciHolds(this.env, projectId, threadId).catch((err) => {
      console.warn("CI gate", err);
      return [];
    });
    if (!holds.length) {
      this.deleteMeta("ci_wait");
      return null;
    }
    this.setMeta("ci_wait", JSON.stringify(holds.map((h) => h.pr)));
    if (holds.some((h) => h.notStarted)) await this.schedule(CI_START_GRACE_SEC + 30, "ciRecheck", {});
    return ciHoldNote(holds);
  }

  /**
   * CI turned green on the latest commit of one of this thread's pull requests (from the webhook).
   * With the project's code review on, a reviewer reads the commit and its result wakes the thread;
   * otherwise the thread wakes once if it was waiting on that CI to finish. Callable over RPC.
   */
  async ciPassed(input: CiPassed): Promise<void> {
    if (!this.getMeta("thread_id")) return;
    const waiting = this.ciWait();
    const wasWaiting = waiting.includes(input.pr);
    if (wasWaiting) this.setMeta("ci_wait", JSON.stringify(waiting.filter((pr) => pr !== input.pr)));
    const reviewing = await this.startCodeReview(input).catch((err) => {
      console.error("code review start", err);
      return false;
    });
    if (reviewing || !wasWaiting) return;
    await this.wake({ kind: "github", event: `${input.event} Nothing else holds the work: finish it (resolve) if nothing is left.` });
  }

  /** A commit whose CI had not started when resolve was held: wakes the thread when nothing holds it any more. */
  async ciRecheck(): Promise<void> {
    const waiting = this.ciWait();
    // A running turn looks again itself when it resolves.
    if (!waiting.length || this.runningTask()) return;
    const { projectId, threadId } = this.ids();
    const holds = await ciHolds(this.env, projectId, threadId).catch(() => null);
    if (!holds) return;
    const held = new Set(holds.map((h) => h.pr));
    const cleared = waiting.filter((pr) => !held.has(pr));
    if (!cleared.length) return;
    this.setMeta("ci_wait", JSON.stringify(waiting.filter((pr) => held.has(pr))));
    await this.wake({
      kind: "github",
      event: `CI has nothing running or failing on the latest commit of ${cleared.join(", ")} (no check run started within ${CI_START_GRACE_SEC / 60} minutes of the push, or they passed). Nothing holds the work on CI any more: finish it (resolve) if nothing is left.`,
    });
  }

  /** The code review round this thread's pull request got last, if any. */
  private codeReview(): CodeReviewState | null {
    return JSON.parse(this.getMeta("code_review") ?? "null") as CodeReviewState | null;
  }

  /** What this thread reads, when it is a code review's reviewer. */
  private codeReviewRole(): CodeReviewRole | null {
    return JSON.parse(this.getMeta("code_review_role") ?? "null") as CodeReviewRole | null;
  }

  /**
   * Starts the next code review round for a commit whose CI just passed, when the project has the
   * review on. The reviewer works where this thread last worked (its computer, with another CLI when
   * there is one, or the cloud). True when a round is running for the thread now. One round per
   * commit, CODE_REVIEW_ROUNDS before a person writes in the thread; a commit pushed while a round
   * runs waits for that round's result (its fixes are reviewed in the next round).
   */
  private async startCodeReview(input: CiPassed): Promise<boolean> {
    if (this.visualCheckRole() || this.codeReviewRole() || this.getMeta("closed") === "1") return false;
    const { projectId, threadId } = this.ids();
    if (!(await codeReviewOn(this.env, projectId))) return false;
    const current = this.codeReview();
    if (current?.status === "running") return true;
    if (current && current.sha === input.sha && !current.unstarted) return false;
    const done = reviewRoundsDone(current);
    if (current && done >= CODE_REVIEW_ROUNDS && !(await this.personWroteSince(current.resultSeq ?? 0))) return false;
    const [last] = this.sql<TaskRow>`SELECT * FROM tasks ORDER BY created_at DESC LIMIT 1`;
    if (!last) return false;
    const spec = JSON.parse(last.spec) as StoredSpec;
    const cloud = last.backend === "sandbox";
    if (!cloud && !spec.runnerId) return false;
    const coderCli = spec.harness === "claude-code" ? "claude" : spec.harness;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const thread = await project.getThread(threadId);
    if (!thread) return false;
    const requester = this.getMeta("requester") || null;
    let choice: EvaluatorChoice;
    let runner: ThreadRunner;
    if (cloud) {
      choice = { cli: cloudReviewerCli(coderCli, await projectCloudCli(this.env, projectId)), model: null, account: null, source: "cloud" };
      runner = { id: CLOUD_RUNNER, by: "auto", reason: null };
    } else {
      const workspace = await workspaceClis(this.env, projectId, { runnerId: spec.runnerId! });
      const othersAllowed = await runnerHasFeature(this.env, spec.runnerId!, "agent-clis");
      // The project's evaluator list, else the person's own, else another CLI than the coder's.
      choice = resolveEvaluator({ ...(await checkModels(this.env, projectId, requester)), clis: workspace?.clis ?? [], coderCli, othersAllowed });
      runner = { id: spec.runnerId!, by: "auto", reason: null };
    }
    const tr = this.getMeta("language") === "tr";
    const cli = choice.cli;
    const cliLabel = CLI_NAMES[cli as keyof typeof CLI_NAMES] ?? cli;
    const reviewer = cloud
      ? `${cliLabel} (cloud)`
      : choice.model
        ? `${cliLabel} (${[choice.model.model, choice.model.effort].filter(Boolean).join(", ")})`
        : cliLabel;
    const reason =
      cli === coderCli
        ? tr
          ? "Kod incelemesi: burada başka bir CLI yok"
          : "Code review: no other CLI here"
        : choice.source === "project" || choice.source === "account"
          ? tr
            ? "Kod incelemesi: değerlendirici ayarı"
            : "Code review: the evaluator setting"
          : tr
            ? "Kod incelemesi: işi yapandan farklı bir CLI"
            : "Code review: another CLI than the one that wrote the change";
    const id = current?.id ?? createId("check");
    const round = done + 1;
    const card: CodeReviewCard = { round, status: "running", pr: input.pr, url: input.url, sha: input.sha, reviewer, findings: [] };
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatReviewCard(card, tr) });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    const state: CodeReviewState = { id, round, status: "running", pr: input.pr, url: input.url, sha: input.sha, reviewer, reviewerThreadId: null, messageId: m.id };
    this.setMeta("code_review", JSON.stringify(state));
    try {
      const reviewerThread = await project.startCodeReview({
        notice: reviewNotice(thread.title, round, input.pr),
        title: reviewTitle(thread.title, round),
        brief: reviewerBrief({ reviewId: id, round, coderTitle: thread.title, pr: input.pr, url: input.url, branch: input.branch, sha: input.sha, reviewer }),
        cli: { id: cli, options: [cli], by: "coordinator", reason, ...(choice.account && { account: choice.account }) },
        runner,
        model: choice.model,
        actor: requester,
        review: { reviewId: id, round, coderThreadId: threadId, pr: input.pr, url: input.url, sha: input.sha, reviewer },
      });
      this.setMeta("code_review", JSON.stringify({ ...state, reviewerThreadId: reviewerThread.id } satisfies CodeReviewState));
    } catch (err) {
      const note = `The reviewer thread could not start: ${err instanceof Error ? err.message : String(err)}`.slice(0, 600);
      this.setMeta("code_review", JSON.stringify({ ...state, status: "not_reviewed", unstarted: true } satisfies CodeReviewState));
      await project.editMessage(m.id, formatReviewCard({ ...card, status: "not_reviewed", note }, tr));
      return false;
    }
    await this.schedule(CODE_REVIEW_TIMEOUT_SEC, "codeReviewTimeout", { id, round });
    return true;
  }

  /** submit_code_review: hands the reviewer's findings to the thread that wrote the change. */
  private async submitCodeReview(role: CodeReviewRole, input: { reviewId: string; findings: ReviewFinding[]; summary?: string; couldNotReview?: string }): Promise<string> {
    if (input.reviewId !== role.reviewId) return `That is not this thread's review: its id is ${role.reviewId}.`;
    if (role.submitted) return "This review is already handed in. Tell people the verdict and resolve this thread.";
    const result: ReviewResult = input.couldNotReview
      ? { status: "not_reviewed", findings: [], note: input.couldNotReview }
      : { status: reviewStatus(input.findings), findings: input.findings, ...(input.summary && { summary: input.summary }) };
    const delivered = await this.handInCodeReview(role, result);
    if (!delivered) return "The thread that wrote the change no longer waits for this round (it timed out). Tell people the verdict and resolve this thread.";
    const verdict = result.status === "changes" ? "changes needed" : result.status === "passed" ? "passed" : "not reviewed";
    return `Handed in: ${verdict}. Myrel showed it on a card in the thread that wrote the change and woke it. Tell people the verdict in one or two sentences and resolve this thread.`;
  }

  /** Gives a round's result to the thread that wrote the change, once. */
  private async handInCodeReview(role: CodeReviewRole, result: ReviewResult): Promise<boolean> {
    this.setMeta("code_review_role", JSON.stringify({ ...role, submitted: true } satisfies CodeReviewRole));
    // Its row under the reviewed thread shows the verdict, in the check labels both apps know.
    const label = result.status === "passed" ? "passed" : result.status === "changes" ? "failed" : "not_checked";
    const { projectId, threadId } = this.ids();
    await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).updateThread(threadId, { label: `check:${label}` });
    const coder = await getAgentByName(this.env.THREAD_AGENT, role.coderThreadId);
    return coder.codeReviewResult({ reviewId: role.reviewId, round: role.round, ...result });
  }

  /**
   * A round's result, from its reviewer (or the timeout): the card shows it, and the thread wakes with
   * what to do. False when this thread no longer waits for that round. Callable over RPC.
   */
  async codeReviewResult(input: { reviewId: string; round: number } & ReviewResult): Promise<boolean> {
    const state = this.codeReview();
    if (!state || state.id !== input.reviewId || state.round !== input.round || state.status !== "running") return false;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const card: CodeReviewCard = {
      round: state.round,
      status: input.status,
      pr: state.pr,
      url: state.url,
      sha: state.sha,
      reviewer: state.reviewer,
      findings: input.findings,
      ...(input.summary && { summary: input.summary }),
      ...(input.note && { note: input.note }),
    };
    await project.editMessage(state.messageId, formatReviewCard(card, this.getMeta("language") === "tr"));
    const ctx = await project.getThreadContext(threadId);
    const resultSeq = ctx?.messages.at(-1)?.seq ?? 0;
    this.setMeta("code_review", JSON.stringify({ ...state, status: input.status, resultSeq } satisfies CodeReviewState));
    await this.wake({ kind: "coordinator", note: reviewNote(card) });
    return true;
  }

  /** A round that never came back is reported as not reviewed, so the thread is not held up for good. */
  async codeReviewTimeout(payload: { id: string; round: number }): Promise<void> {
    const state = this.codeReview();
    if (!state || state.id !== payload.id || state.round !== payload.round || state.status !== "running") return;
    await this.codeReviewResult({
      reviewId: state.id,
      round: state.round,
      status: "not_reviewed",
      findings: [],
      note: `the reviewer did not hand in a review within ${CODE_REVIEW_TIMEOUT_SEC / 60} minutes`,
    });
  }

  /** The thread's research (start_research), from the card asking for it until it ends. */
  private research(): ResearchState | null {
    return readResearch(this.researchHost());
  }

  /** What research/thread.ts needs of this thread. */
  private researchHost(): ResearchHost {
    return {
      env: this.env,
      getMeta: (key) => this.getMeta(key),
      setMeta: (key, value) => this.setMeta(key, value),
      deleteMeta: (key) => this.deleteMeta(key),
      ids: () => this.ids(),
      language: () => this.language(),
      schedule: async (sec, payload) => {
        await this.schedule(sec, "researchPoll", payload);
      },
      wake: (note) => this.wake({ kind: "coordinator", note }),
      markExternal: (source) => this.markExternal(source),
    };
  }

  /** Scheduled while a research runs: its card, and its end. */
  async researchPoll(payload: { id: string }): Promise<void> {
    await pollResearch(this.researchHost(), payload);
  }

  /** Stop on a research's card (see stopResearch). Returns why not, or null. Callable over RPC. */
  async researchStop(input: { researchId: string; by: { id: string; name: string; admin: boolean } }): Promise<string | null> {
    return stopResearch(this.researchHost(), input);
  }

  /**
   * A person answered the repository card. "Connect" connects it as them (owner or admin, with
   * GitHub access to it): on success the turn their answer starts has it; otherwise a new card says
   * what to do first and no turn starts. Returns true when the answer needs no turn.
   */
  private async answerRepoRequest(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    const request = this.repoRequest();
    const answer = request ? repoAnswer(reason.body ?? "") : null;
    if (!request || !answer) return false;
    if (answer === "skip" || !reason.authorId) {
      this.deleteMeta("repo_request");
      return false;
    }
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.getMeta("language") ?? "en";
    const result = await connectRepoByName(this.env, projectId, reason.authorId, request.repo);
    if (result.ok) {
      this.deleteMeta("repo_request");
      await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: repoConnectedMessage(result.repo.fullName, language) });
      return false;
    }
    const origin = await project.publicOrigin();
    const back = `/projects/${projectId}/threads/${threadId}`;
    // Without a known address the links stay relative, which the web app still opens.
    const links = {
      connectUrl: `${origin ?? ""}/api/github/connect?returnTo=${encodeURIComponent(back)}`,
      settingsUrl: `${origin ?? ""}/settings/projects/${projectId}`,
    };
    const body = repoFailureMessage(request.repo, result.reason, links, language);
    if (result.reason === "not_configured") {
      this.deleteMeta("repo_request");
      await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
      return false;
    }
    // A fresh card to try again from once they did what it says; the agent has nothing to do yet.
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body });
    this.setMeta("repo_request", JSON.stringify({ repo: request.repo, messageId: m.id } satisfies RepoRequest));
    // Neither the answer nor the new card is news for the next turn, unless someone wrote in between.
    const seen = Number(this.getMeta("last_seen_seq") ?? 0);
    if (reason.seq === seen + 1 && m.seq === reason.seq + 1) this.setMeta("last_seen_seq", String(m.seq));
    return true;
  }

  /**
   * A person answered the branch card of a pull request the agent closed. "Delete" deletes the
   * branch when they are the person the thread worked for, or a project owner or admin. Either way
   * the answer and the line saying what happened need no turn. Returns true when it was an answer.
   */
  private async answerBranchRequest(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    const request = JSON.parse(this.getMeta("branch_request") ?? "null") as BranchRequest | null;
    const answer = request ? branchAnswer(reason.body ?? "") : null;
    if (!request || !answer) return false;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.getMeta("language") ?? "en";
    let body: string | null = null;
    if (answer === "delete") {
      const role = reason.authorId
        ? (
            await createDb(this.env.DB)
              .select({ role: schema.projectMembers.role })
              .from(schema.projectMembers)
              .where(and(eq(schema.projectMembers.projectId, projectId), eq(schema.projectMembers.userId, reason.authorId)))
              .limit(1)
          )[0]?.role
        : undefined;
      const allowed = !!reason.authorId && (reason.authorId === request.requester || role === "owner" || role === "admin");
      if (!allowed) {
        // The card stays for someone who may answer it.
        body = branchResultMessage({ branch: request.branch, forbidden: true }, language);
      } else {
        this.deleteMeta("branch_request");
        try {
          body = branchResultMessage(await deletePullBranch(this.env, projectId, request), language);
        } catch (err) {
          console.warn("deleting the branch failed", request, err);
          body = language === "tr" ? `\`${request.branch}\` dalı silinemedi: GitHub isteği reddetti.` : `\`${request.branch}\` could not be deleted: GitHub refused.`;
        }
      }
    } else {
      this.deleteMeta("branch_request");
    }
    const line = body ? await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body }) : null;
    const seen = line?.seq ?? reason.seq;
    // Neither the answer nor the line after it is news for the next turn, unless someone wrote in between.
    if (reason.seq !== undefined && seen !== undefined && reason.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1 && seen <= reason.seq + 1) {
      this.setMeta("last_seen_seq", String(seen));
      await project.updateThread(threadId, { seenSeq: seen });
    }
    return true;
  }

  /** Shares the folder on the computer the run is on and adds it to the project's folders there. */
  private async addProjectFolder(projectId: string, folder: string): Promise<boolean> {
    const workspace = await this.runningWorkspace();
    if (!workspace) return false;
    const runner = await getAgentByName(this.env.RUNNER_AGENT, workspace.runnerId);
    const shared = await runner.setShared(folder, true);
    if (!shared.ok) {
      console.warn("folder not shared", folder, shared.reason);
      return false;
    }
    // The runner keeps the folder's real path; that is the one it accepts later.
    const path = shared.folders.find((f) => f.path === folder)?.path ?? shared.folders.at(-1)?.path ?? folder;
    return setWorkspaceFolder(this.env, projectId, path, true, workspace.runnerId);
  }

  private accessRequests(): AccessRequest[] {
    return JSON.parse(this.getMeta("access_requests") ?? "[]") as AccessRequest[];
  }

  private clearAccess() {
    this.deleteMeta("access_folders");
    this.deleteMeta("access_grants");
    this.deleteMeta("access_requests");
    this.deleteMeta("connector_inputs");
    this.deleteMeta("connector_approvals");
    this.deleteMeta("access_commands");
    this.deleteMeta("ssh_grants");
  }

  // ---- Connector suggestions -------------------------------------------------

  /** The connector cards this thread's agent posted, newest last. */
  private suggestions(): StoredSuggestion[] {
    return JSON.parse(this.getMeta("connector_suggestions") ?? "[]") as StoredSuggestion[];
  }

  /** Posts a connector card for the person; false while another one waits for an answer. */
  private async postSuggestion(reason: string, offers: ConnectorOffer[], signIn = false): Promise<boolean> {
    const all = this.suggestions();
    if (all.some((s) => s.state === "open")) return false;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const suggestion: ConnectorSuggestion = { id: createId("suggestion"), reason, offers, state: "open", ...(signIn && { signIn }) };
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatConnectorSuggestion(suggestion) });
    // Not news for the next turn, unless someone wrote in between.
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    // Older answered cards are kept only as far as the card's message needs them.
    this.setMeta("connector_suggestions", JSON.stringify([...all.slice(-19), { ...suggestion, messageId: m.id }]));
    return true;
  }

  /**
   * A card asking to sign in again to connectors whose sign-in ended, unless one already waits or
   * the person said not now to them in this thread.
   */
  private async askToSignIn(rows: Pick<ConnectorRow, "id" | "name" | "url">[]): Promise<void> {
    // A turn's calls to a signed-out connector come many at once: one card for them.
    if (this.askingToSignIn) return this.askingToSignIn;
    this.askingToSignIn = this.postSignInCard(rows).finally(() => {
      this.askingToSignIn = null;
    });
    return this.askingToSignIn;
  }

  private askingToSignIn: Promise<void> | null = null;

  private async postSignInCard(rows: Pick<ConnectorRow, "id" | "name" | "url">[]): Promise<void> {
    const declined = new Set(JSON.parse(this.getMeta("declined_connectors") ?? "[]") as string[]);
    const offers = rows.map(signInOffer).filter((o) => !declined.has(o.id)).slice(0, 3);
    if (!offers.length) return;
    const tr = (this.getMeta("language") ?? "").startsWith("tr");
    const names = offers.map((o) => o.name).join(", ");
    const reason = tr
      ? `${names} oturumu sona erdi. Tekrar giriş yapınca ajan onu yeniden kullanabilir.`
      : `The sign-in to ${names} ended. Sign in again and the agent can use it again.`;
    await this.postSuggestion(reason, offers, true);
  }

  /** One offer of a card still waiting for an answer, for the person to connect. Callable over RPC. */
  openOffer(suggestionId: string, offerId: string): ConnectorOffer | null {
    const s = this.suggestions().find((x) => x.id === suggestionId);
    return s?.state === "open" ? (s.offers.find((o) => o.id === offerId) ?? null) : null;
  }

  /**
   * A card's offer was connected (at once, or after signing in): the card says so, and a line from
   * the person wakes the agent, whose next turn has the connector. Callable over RPC.
   */
  async suggestionConnected(suggestionId: string, offerId: string, userId: string): Promise<void> {
    const s = this.suggestions().find((x) => x.id === suggestionId);
    const offer = s?.offers.find((o) => o.id === offerId);
    if (!s || !offer || s.state !== "open") return;
    await this.settleSuggestion(s, { state: "connected", connected: offerId });
    const tr = this.getMeta("language") === "tr";
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const line = s.signIn
      ? tr
        ? `${offer.name} için tekrar giriş yaptım, devam edebilirsin.`
        : `I signed in to ${offer.name} again. Carry on.`
      : tr
        ? `${offer.name} bağlandı, devam edebilirsin.`
        : `I connected ${offer.name}. Carry on.`;
    await project.sendAsUser(threadId, userId, line);
  }

  /**
   * Closes this thread's sign-in cards whose connectors were signed in to again some other way (their
   * settings, or another thread's card), as connected. The agent is not woken: its next turn has
   * them anyway. Callable over RPC (see closeSignInCards), and run at each turn's start.
   */
  async settleSignedIn(): Promise<void> {
    const open = this.suggestions().filter((s) => s.signIn && s.state === "open");
    const ids = [...new Set(open.flatMap((s) => s.offers.map(offerConnectorId)).filter((id): id is string => !!id))];
    if (!ids.length) return;
    const rows = await createDb(this.env.DB)
      .select({ id: schema.connectors.id, enabled: schema.connectors.enabled, status: schema.connectors.status })
      .from(schema.connectors)
      .where(inArray(schema.connectors.id, ids));
    for (const s of open) {
      const connected = signedInAgain(s.offers, rows);
      // Its own button may have answered it meanwhile.
      const now = this.suggestions().find((x) => x.id === s.id);
      if (connected && now?.state === "open") await this.settleSuggestion(now, { state: "connected", connected });
    }
  }

  /** Not now: the card closes, its offers are not made again in this thread, and the agent carries on without them. Callable over RPC. */
  async dismissSuggestion(suggestionId: string, userId: string): Promise<boolean> {
    const s = this.suggestions().find((x) => x.id === suggestionId);
    if (!s || s.state !== "open") return false;
    await this.settleSuggestion(s, { state: "dismissed" });
    const declined = new Set(JSON.parse(this.getMeta("declined_connectors") ?? "[]") as string[]);
    for (const o of s.offers) {
      declined.add(o.id);
      declined.add(o.url);
    }
    this.setMeta("declined_connectors", JSON.stringify([...declined].slice(-100)));
    const tr = this.getMeta("language") === "tr";
    const names = s.offers.map((o) => o.name).join(", ");
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.sendAsUser(threadId, userId, tr ? `${names} şimdilik bağlamıyorum, onsuz devam et.` : `Not connecting ${names} for now. Carry on without it.`);
    return true;
  }

  private async settleSuggestion(s: StoredSuggestion, patch: Pick<ConnectorSuggestion, "state" | "connected">) {
    const next = { ...s, ...patch };
    this.setMeta("connector_suggestions", JSON.stringify(this.suggestions().map((x) => (x.id === s.id ? next : x))));
    const { projectId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const { messageId: _, ...card } = next;
    await project.editMessage(s.messageId, formatConnectorSuggestion(card));
  }

  /** Who this thread's pull requests credit: the person it works for, and a link back to the thread. */
  private async pullCredit(): Promise<PullCredit> {
    const { projectId, threadId } = this.ids();
    const requester = this.getMeta("requester") || null;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const [origin, person, login] = await Promise.all([
      project.publicOrigin(),
      requester
        ? createDb(this.env.DB).select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, requester)).then((r) => r[0])
        : undefined,
      requester ? githubLogin(this.env.DB, requester) : null,
    ]);
    return { name: person?.name ?? null, login, threadUrl: origin ? `${origin}/projects/${projectId}/threads/${threadId}` : null };
  }

  /** Myrel's thread tools for the agent, acting on this thread and recording what the turn did. */
  /** Where the thread read untrusted or suspicious text, oldest first; empty for a thread that did not. */
  private externalSources(): string[] {
    return JSON.parse(this.getMeta("external_seen") ?? "[]") as string[];
  }

  /**
   * Marks the thread as having read text from outside the project (see external.ts): from then on
   * memory and routine changes go to a person on a card. Said once in the thread. Callable over RPC.
   */
  async markExternal(source: string): Promise<void> {
    const seen = this.externalSources();
    if (seen.includes(source)) return;
    this.setMeta("external_seen", JSON.stringify([...seen, source].slice(-20)));
    if (seen.length || !this.getMeta("thread_id")) return;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await this.tellMarked();
    const m = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: markedMessage(source, this.language()) });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
  }

  /**
   * Tells the project once that this thread is marked (ProjectAgent.markThread), so what it passes on
   * to the coordinator shows as outside text. Also for threads marked before the project kept track.
   */
  private async tellMarked(): Promise<void> {
    const [first] = this.externalSources();
    if (!first || this.getMeta("marked_told") === "1" || !this.getMeta("thread_id")) return;
    const { projectId, threadId } = this.ids();
    await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).markThread(threadId, first);
    this.setMeta("marked_told", "1");
  }

  /** The issues this thread opened, by repository and title (see openRepoIssues). */
  private openedIssues(): Record<string, string> {
    return JSON.parse(this.getMeta("opened_issues") ?? "{}") as Record<string, string>;
  }

  private language(): string {
    return (JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null)?.language ?? this.getMeta("language") ?? "en";
  }

  /** The guarded calls waiting on their cards, oldest first. */
  private externalApprovals(): ExternalApproval[] {
    // Threads from before several could wait at once hold the one that did here.
    const one = JSON.parse(this.getMeta("external_approval") ?? "null") as ExternalApproval | null;
    const list = JSON.parse(this.getMeta("external_approvals") ?? "[]") as ExternalApproval[];
    return one ? [one, ...list] : list;
  }

  private saveExternalApprovals(list: ExternalApproval[]) {
    this.deleteMeta("external_approval");
    if (list.length) this.setMeta("external_approvals", JSON.stringify(list));
    else this.deleteMeta("external_approvals");
  }

  /**
   * A guarded tool's call in a marked thread: put to a person on a card instead of run. Myrel runs it
   * once they allow it (answerExternalApproval), so the agent does not call it again.
   */
  private async askExternalApproval(name: string, input: Record<string, unknown>, reason: IssueCardReason | null = null): Promise<string> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    // Only cards people can still answer count: one nobody can tap anymore (a person wrote after it,
    // in a way that did not reach answerExternalApproval) is closed here.
    for (const card of this.externalApprovals()) {
      const shown = await project.getMessage(card.messageId);
      const later = shown ? (await project.threadMessagesAfter(threadId, shown.seq)).messages : [];
      if (!cardStillOpen(shown, later)) await this.closeExternalCard(card);
    }
    const open = this.externalApprovals();
    const same = open.find((c) => c.tool === name && JSON.stringify(c.input) === JSON.stringify(input));
    const limit = this.getMeta("tour") ? TOUR_CARDS : MAX_EXTERNAL_CARDS;
    if (same || open.length >= limit) return cardOccupiedResult(same ?? open[0]!, name, input, limit);
    const body = approvalMessage(name, input, this.externalSources(), this.language(), reason === "not_connected");
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    this.saveExternalApprovals([...this.externalApprovals(), { tool: name, input, requester: this.getMeta("requester") || null, messageId: m.id }]);
    await project.notifyThread(threadId, "decision", body.split("\n")[0]!);
    return cardWaitsResult(reason ?? (this.externalSources().length ? "marked" : null));
  }

  /** Takes a card off the record that people can no longer answer, and says so in the thread. */
  private async closeExternalCard(request: ExternalApproval): Promise<void> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    this.saveExternalApprovals(this.externalApprovals().filter((c) => c.messageId !== request.messageId));
    await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: cardClosedMessage(request.tool, request.input, this.language()) });
  }

  /**
   * A person answered the card for a guarded call. "Allow" from the person the thread
   * works for, or a project owner or admin, runs the call as the agent made it; anyone else's tap is
   * refused. Neither needs a turn. Returns true when it was an answer.
   */
  private async answerExternalApproval(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    const open = this.externalApprovals();
    // A tap answers its card alone, the others stay open on screen. A label without a tap (an older app's)
    // answers the oldest, as clients show it (decisionState).
    const request = reason.pick ? open.find((c) => c.messageId === reason.pick!.messageId) : open[0];
    if (!request) return false;
    const answer = approvalAnswer(reason.body ?? "");
    // Clients show every card as answered from a message in the person's own words after them, so nobody
    // can tap them from here on. Keeping them on record would hold up later cards with none on
    // screen. The message itself carries on to the agent as usual.
    if (!answer) {
      for (const card of open) await this.closeExternalCard(card);
      return false;
    }
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.language();
    let body: string;
    let settled = false;
    this.saveExternalApprovals(open.filter((c) => c !== request));
    if (!(await this.mayAnswerFor(reason.authorId, request.requester))) {
      body = approvalResultMessage({ forbidden: true }, language);
    } else {
      // Clients compact the decision itself after an answer. Keep the original message so the
      // reason and exact change remain available after either answer.
      if (answer === "deny") {
        settled = true;
        body = language === "tr" ? "Değişiklik yapılmadı." : "Nothing was changed.";
      } else {
        const t = (await this.agentToolset({ guarded: false, approver: reason.authorId })).find((x) => x.name === request.tool);
        try {
          if (!t) throw new Error("the tool is not available any more");
          const out = await t.run(t.input.parse(request.input));
          body = approvalResultMessage({ tool: request.tool, input: request.input, done: true, output: typeof out === "string" ? out : out.output }, language);
          settled = true;
        } catch (err) {
          let failed = err instanceof Error ? err.message : String(err);
          if (err instanceof UnconnectedRepoError) {
            const back = `/projects/${projectId}/threads/${threadId}`;
            failed = unconnectedRepoFailure(err.repo, err.reason, `${(await project.publicOrigin()) ?? ""}/api/github/connect?returnTo=${encodeURIComponent(back)}`, language);
          }
          body = approvalResultMessage({ tool: request.tool, input: request.input, failed }, language);
        }
      }
    }
    const line = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
    // Neither the answer nor the line after it is news for the next turn, unless someone wrote in between.
    if (reason.seq !== undefined && reason.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1 && line.seq <= reason.seq + 1) {
      this.setMeta("last_seen_seq", String(line.seq));
      await project.updateThread(threadId, { seenSeq: line.seq });
    }
    // The agent was done and only its cards held the thread open (see resolve): closed with the last one,
    // unless a change did not go through, which someone has to see.
    if (!settled) this.deleteMeta("resolve_after_cards");
    else if (this.getMeta("resolve_after_cards") && !this.externalApprovals().length && !this.runningTask() && this.getMeta("dirty") !== "1") {
      this.deleteMeta("resolve_after_cards");
      await project.updateThread(threadId, { status: "done", needs: null, resolved: true });
      await project.notifyThread(threadId, "done", body);
    }
    return true;
  }

  /** Whether `userId` may answer for this thread: the person it works for, or a project owner or admin. */
  private async mayAnswerFor(userId: string | undefined, requester: string | null): Promise<boolean> {
    if (!userId) return false;
    if (userId === requester) return true;
    const [row] = await createDb(this.env.DB)
      .select({ role: schema.projectMembers.role })
      .from(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, this.ids().projectId), eq(schema.projectMembers.userId, userId)))
      .limit(1);
    return row?.role === "owner" || row?.role === "admin";
  }

  private async agentToolset(opts: { guarded?: boolean; approver?: string } = {}): Promise<Tool[]> {
    const guarded = opts.guarded ?? true;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const turn = () => JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn;
    const save = (patch: Partial<AgentTurn>) => this.setMeta("agent_turn", JSON.stringify({ ...turn(), ...patch }));
    // A pull request a reply only mentions is credited only when it was opened during this turn,
    // which makes it this agent's (opened with gh, say); an older one may not be this thread's.
    const track = (url: string, credit?: PullCredit) => trackPullRequest(this.env, projectId, threadId, url, credit);
    const local = this.runningTask()?.backend === "local";
    // An evaluator thread hands in its check; any other thread of a project with the check on asks for one.
    const role = this.visualCheckRole();
    // A code review's reviewer only hands in its findings.
    const reviewRole = this.codeReviewRole();
    const checker = !!role || !!reviewRole;
    // Side by side: each is a query, and every tools/list and call waits for them.
    const [checksOn, ssh, researchOn] = await Promise.all([
      !checker && visualCheckOn(this.env, projectId).catch(() => false),
      local ? this.sshRunTool() : null,
      // Research is paid from a member's own Anthropic key, so it is offered only when one has one.
      !checker && memberHasKey(this.env, projectId, "anthropic").catch(() => false),
    ]);
    const reply = async (text: string, needs?: ReplyNeeds, files?: string[]): Promise<Message> => {
      // Checked before anything is sent, so a wrong path fails the call and the agent can fix it.
      const attachments = files?.length ? await project.attachmentsFor(files) : [];
      const t = turn();
      const row = this.runningTask();
      const counted = row ? this.runStats(row, t.mark) : null;
      save({ pending: [], replied: true, lastReply: text, needs: louder(needs, t.needs), ...(counted && { mark: counted.mark }) });
      const m = await project.sendMessage({
        threadId,
        authorKind: "agent",
        authorId: THREAD_AGENT_ID,
        body: text,
        attachments,
        artifacts: t.pending,
        ...(counted && { stats: counted.stats }),
      });
      if (counted) save({ lastReplyStats: { id: m.id, from: counted.from } });
      if (t.planDone && row?.backend === "sandbox") {
        const at = Date.now();
        save({ doneReplyAt: at });
        await this.schedule(FINISH_AFTER_REPLY_SEC, "finishAfterReply", { taskId: row.id, at });
      }
      // Its own reply is not news next turn, unless someone wrote in between (then that stays NEW).
      if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
      // A pull request it links to is followed even when it forgot track_pull_request.
      const urls = pullRequestUrls(text);
      const started = this.runningTask()?.created_at;
      const credit = urls.length && started ? { ...(await this.pullCredit()), since: new Date(Date.parse(started) - 60_000).toISOString() } : undefined;
      for (const url of urls) await track(url, credit).catch((err) => console.warn("tracking pull request failed", url, err));
      return m;
    };
    // What the thread wrote on GitHub's issues: it spots a repeat after a restart and counts towards the limit.
    const issueWrites = {
      get: (key: string) => this.openedIssues()[key],
      add: (key: string, url: string) => this.setMeta("opened_issues", JSON.stringify({ ...this.openedIssues(), [key]: url })),
    };
    const tools: Tool[] = [
      ...threadTools({
        reply,
        askDecision: async ({ decisions, context, askPerson }) => {
          // One ask waits on the coordinator at a time; another one goes straight to the person.
          if (askPerson || this.getMeta("pending_question")) {
            await reply(decisionCard(decisions, context), "decision");
            return "person";
          }
          // Each question is the coordinator's to settle on its own; the person gets the rest together.
          const questions = decisions.map((d) => ({ id: createId("question"), card: formatDecision(d), question: d.question }));
          this.setMeta("pending_question", JSON.stringify({ context, questions } satisfies QuestionSet));
          save({ questioned: true });
          // Whatever happens to the coordinator's turn, the cards reach the person in the end.
          await this.schedule(QUESTION_TIMEOUT_SEC, "questionTimeout", { id: questions[0]!.id });
          for (const [i, q] of questions.entries()) {
            const together = questions.length > 1 ? `\n  (Question ${i + 1} of ${questions.length} the agent asked together; settle each on its own.)` : "";
            try {
              await project.askCoordinator(threadId, { questionId: q.id, question: renderQuestion(decisions[i]!, context) + together });
            } catch (err) {
              console.warn("asking the coordinator failed; asking the person", err);
              await this.escalateQuestion(q.id);
            }
          }
          return "coordinator";
        },
        publishArtifact: async (input) => {
          const result = await project.publishArtifact({ ...input, threadId });
          if ("error" in result) throw new Error(result.error);
          const { artifact } = result;
          const ref = { artifactId: artifact.id, version: artifact.version, title: artifact.title };
          save({ pending: [...turn().pending.filter((p) => p.artifactId !== artifact.id), ref], published: true });
          return artifact;
        },
        setPlan: async (plan) => {
          this.setMeta("plan", JSON.stringify(plan));
          this.deleteMeta("plan_finished");
          // A plan with work left (again) keeps the turn going after a reply.
          save({ planDone: plan.steps.every((s) => s.state !== "todo" && s.state !== "active"), doneReplyAt: undefined });
          await this.showStatus();
        },
        planned: () => turn().planDone !== undefined,
        requestCoordinator: async (kind, reason) => {
          save({ asked: true });
          await project.requestCoordinator(threadId, kind, reason, this.getMeta("requester") || null);
          // People see what the thread waits on, instead of a thread that went quiet.
          const body = `${turn()?.language === "tr" ? "Koordinatörün yanıtı bekleniyor" : "Waiting for the coordinator"}: ${reason.length > 300 ? `${reason.slice(0, 300)}…` : reason}`;
          const m = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
          if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
        },
        // What it showed or asked this turn waits on the person: the thread stays "waiting for you",
        // and their answer wakes it, instead of reading as finished.
        resolve: async () => {
          const t = turn();
          if (this.visualCheck()?.status === "running") {
            return "Not resolved: a visual check of this work is running, and its result will wake you. End your turn without resolving.";
          }
          const review = this.codeReview();
          if (review?.status === "running") {
            return `Not resolved: a code review of ${review.pr} is running, and its result will wake you. End your turn without resolving.`;
          }
          const research = this.research();
          if (research) {
            return `Not resolved: the research "${research.title}" ${research.status === "asking" ? "waits for people to start it" : "is running"}, and its end will wake you. End your turn without resolving.`;
          }
          // Work whose pull requests change what people see, with no check run on it: asked once.
          if (checksOn && !this.visualCheck()) {
            const unchecked = await this.uncheckedChange().catch((err) => {
              console.warn("visual check reminder", err);
              return null;
            });
            if (unchecked) return unchecked;
          }
          if (t.needs || t.published || t.questioned) {
            return "Not resolved: this turn asked the person something or presented work for their feedback, so the thread waits on their answer. End your turn without resolving; it shows as waiting for them.";
          }
          // The work is not finished while its pull request's CI runs or is red; green wakes the thread.
          if (!checker) {
            const held = await this.ciHeld();
            if (held) return held;
          }
          // A closed thread's cards are listed and counted nowhere, so it stays open until they are answered.
          if (this.externalApprovals().length) {
            this.setMeta("resolve_after_cards", "1");
            return "Not resolved yet: a change you asked for still waits for a person's OK on its card. Myrel closes the thread itself once they answer, unless something else wakes you first. End your turn without resolving.";
          }
          save({ resolved: true });
          return null;
        },
        listRepoFiles: (repo, path, ref) => listRepoFiles(this.env, projectId, repo, path, ref),
        readRepoFile: (repo, path, ref) => readRepoFile(this.env, projectId, repo, path, ref),
        // Issue text from outside the repository's people marks the thread before it reaches the agent.
        listRepoIssues: async (repo, opts) => {
          const read = await listRepoIssues(this.env, projectId, repo, opts);
          if (read.external) await this.markExternal(read.external);
          return read.text;
        },
        readRepoIssue: async (repo, number, page) => {
          const read = await readRepoIssue(this.env, projectId, repo, number, page);
          if (read.external) await this.markExternal(read.external);
          return read.text;
        },
        readSecurityAlerts: async (repo, opts) => {
          const read = await readSecurityAlerts(this.env, projectId, repo, opts);
          if (read.external) await this.markExternal(read.external);
          return read.text;
        },
        openIssues: async (repo, issues) => openRepoIssues(this.env, projectId, repo, issues, await this.pullCredit(), issueWrites, opts.approver ?? null),
        commentOnIssue: async (input) => commentOnIssue(this.env, projectId, input, await this.pullCredit(), issueWrites),
        updateIssue: async (input) => {
          const out = await updateIssue(this.env, projectId, input, await this.pullCredit());
          issueWrites.add(`update\n${input.repo}#${input.number}\n${Date.now()}`, out);
          return out;
        },
        linkPullRequest: (input) => linkPullRequest(this.env, projectId, input),
        trackPullRequest: async (url) => {
          const pr = await track(url, await this.pullCredit());
          if (!pr) throw new Error("That is not a pull request on a repository connected to this project.");
          return `Following ${pr.repo}#${pr.number}: its state shows in the thread, and CI failures, reviews and the merge will wake you.`;
        },
        requestRepo: async (repo, reason) => {
          if ((await listProjectRepos(this.env.DB, projectId)).some((r) => r.fullName.toLowerCase() === repo.toLowerCase())) {
            return `${repo} is already connected to this project.`;
          }
          const open = this.repoRequest();
          if (open) return `A card asking for ${open.repo} is already waiting for the person. End your turn.`;
          const m = await project.sendMessage({
            threadId,
            authorKind: "agent",
            authorId: THREAD_AGENT_ID,
            body: repoRequestMessage(repo, reason, turn()?.language ?? "en"),
          });
          if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
          this.setMeta("repo_request", JSON.stringify({ repo, messageId: m.id } satisfies RepoRequest));
          await project.updateThread(threadId, { status: "blocked" });
          return `The card is in the thread. End your turn now: once ${repo} is connected you are woken with it connected, and carry on from there.`;
        },
        openPullRequest: async (input) => {
          const { pr, created } = await openPullRequest(this.env, projectId, threadId, input, await this.pullCredit());
          return `${created ? "Opened" : "An open pull request already exists for that branch:"} ${pr.url} (${pr.repo}#${pr.number}). Myrel follows it: CI failures, reviews and the merge will wake you.`;
        },
        closePullRequest: async ({ url, reason, deleteBranch }) => {
          const { pr, already, branch } = await closePullRequest(this.env, projectId, threadId, url, reason);
          const done = `${pr.repo}#${pr.number} ${already ? "was already closed" : "is closed without merging; your reason is on it as a comment"}.`;
          if (!deleteBranch) return `${done} Its branch ${branch.branch} stays, so it can be reopened.`;
          if (branch.blocked) return `${done} Its branch ${branch.branch} cannot be deleted: ${branchBlockText(branch.blocked, "en")}.`;
          const m = await reply(branchRequestMessage(branch, reason, turn()?.language ?? "en"), "decision");
          const request: BranchRequest = { ...branch, requester: this.getMeta("requester") || null, messageId: m.id };
          this.setMeta("branch_request", JSON.stringify(request));
          return `${done} A card asks the person whether to delete its branch ${branch.branch}; Myrel deletes it if they say so, without you. Do not ask again.`;
        },
      }),
      ...(researchOn ? researchTools({ start: (input) => requestResearch(this.researchHost(), input, reply) }) : []),
      ...codeReviewTools({ submit: reviewRole ? (input) => this.submitCodeReview(reviewRole, input) : undefined }),
      ...visualCheckTools({
        request: checker ? undefined : checksOn ? (input) => this.requestVisualCheck(input) : undefined,
        submit: role ? (input) => this.submitVisualCheck(role, input) : undefined,
        links: role ? (id) => this.visualCheckLinks(role, id) : undefined,
      }),
      ...suggestionTools({
        search: (q) => searchOffers(this.env, q),
        find: (ids) => findOffers(this.env, ids),
        known: () => knownConnectors(this.env, projectId, this.getMeta("requester") || null),
        declined: () => new Set(JSON.parse(this.getMeta("declined_connectors") ?? "[]") as string[]),
        post: (reason, offers) => this.postSuggestion(reason, offers),
      }),
      suggestThreadsTool(async (intro, threads) => {
        const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatThreadSuggestions({ intro, threads }) });
        // Not news for the next turn, unless someone wrote in between.
        if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
        return m.id;
      }),
      ...knowledgeTools({
        memoryRead: (name: string) => project.getMemory(name),
        memoryWrite: (name: string, description: string, content: string) => project.putMemory(name, { description, content }, BY),
        memoryMark: (name: string, input: MarkMemoryInput) => project.markMemory(name, input),
        memoryDelete: (name: string) => project.deleteMemory(name),
        memoryNames: async () => (await project.listMemory()).map((m) => m.name),
        listFiles: (prefix?: string) => project.listFiles(prefix),
        readText: (path: string) => project.readFileText(path),
        searchText: (query: string, prefix: string) => project.searchFileText(query, prefix),
        // Files people uploaded (often from outside) and files a marked thread wrote come back as data.
        quote: async (path: string, text: string) => {
          // What a marked thread wrote may carry what that thread read: outside text, and it marks this one.
          if (await project.fileMarked(path)) {
            await this.markExternal(`marked-thread-file:${path}`);
            return wrapExternal({ source: "marked-thread-file", ref: path, trust: "untrusted" }, text).text;
          }
          if (!path.startsWith(`${UPLOADS_FOLDER}/`)) return text;
          const wrapped = wrapExternal({ source: "project-upload", ref: path, trust: "member" }, text);
          if (wrapped.taints) await this.markExternal(`project-upload:${path}`);
          return wrapped.text;
        },
        // What a marked thread writes is marked too, so other agents read it as outside text (quote above).
        writeText: (path: string, content: string) => project.writeFileText(path, content, BY, this.externalSources().length ? threadId : null),
        // The harness has a shell: binary files move with curl over a signed link.
        fileLink: async (path: string, mode: "get" | "put") => {
          const origin = await project.publicOrigin();
          const marked = mode === "put" && this.externalSources().length ? { marked: threadId } : {};
          return origin ? signFileLink(this.env, origin, { projectId, path, mode, by: THREAD_AGENT_ID, ...marked }) : null;
        },
      }),
      ...instructionTools({
        // Only runs once a person allowed the card (see below), so the change is theirs.
        change: async (edit) => {
          if (!opts.approver) throw new Error("A person allows a change to the project instructions first.");
          await project.setInstructions(editInstructions((await project.getInstructions()).text, edit), { kind: "user", id: opts.approver });
        },
      }),
      ...routineTools({
        listRoutines: () => project.listRoutines(),
        // A routine the agent sets up works for the person this turn works for.
        createRoutine: (input: Parameters<typeof project.createRoutine>[0]) => project.createRoutine(input, this.getMeta("requester") || "agent"),
        // A prompt or target the agent rewrites works for the person this turn works for, like a new routine.
        updateRoutine: (id: string, patch: Parameters<typeof project.updateRoutine>[1]) =>
          project.updateRoutine(id, patch, this.getMeta("requester") || "agent"),
        setPaused: (id: string, paused: boolean) => project.updateRoutine(id, { paused }),
        deleteRoutine: (id: string) => project.deleteRoutine(id),
        defaultTimezone: turn()?.timezone ?? "UTC",
        threadId,
      }),
    ];
    // A call a person allowed runs as made, without delivering news to a turn (there may be none).
    if (!guarded) return tools;
    const tour = !!this.getMeta("tour");
    // In a thread that read outside text, memory and routine changes wait for a person's card; in the one
    // that gets to know the project, always.
    const checked = tools.filter((t) => !tour || !TOUR_WITHHELD.has(t.name)).map((t): Tool => {
      // A connected repository, a turn that works for a person, nothing read from outside: opened
      // like a pull request. Otherwise a card; see issueCardReason.
      if (t.name === "open_issues") {
        return {
          ...t,
          run: async (input) => {
            const { repo, issues } = input as { repo: string; issues: NewIssue[] };
            checkNewIssues(issues);
            const requester = this.getMeta("requester") || null;
            const connected = await isConnectedRepo(this.env, projectId, repo);
            // No card for what could not be done after all. A stale sign-in cannot tell yet: the card's answer does.
            if (!connected && requester) {
              const found = await findUserRepo(this.env, requester, repo);
              if (!found.ok && found.reason === "not_installed") throw new UnconnectedRepoError(repo, found.reason);
            }
            const card = issueCardReason({
              connected,
              marked: this.externalSources().length > 0,
              requester,
              overLimit: Object.keys(this.openedIssues()).length + issues.length > MAX_THREAD_ISSUES,
            });
            return card ? this.askExternalApproval(t.name, input as Record<string, unknown>, card) : t.run(input);
          },
        };
      }
      // The same for the writes on existing issues, and a card too when it changes what an outsider wrote.
      if (ISSUE_WRITE_TOOLS.has(t.name)) {
        return {
          ...t,
          run: async (input) => {
            const outsider = await checkIssueWrite(this.env, projectId, t.name as "comment_on_issue" | "update_issue" | "link_pull_request", input as IssueComment | IssueUpdate | PullLink);
            const card = issueCardReason({
              connected: true, // checkIssueWrite refused any other.
              marked: this.externalSources().length > 0,
              requester: this.getMeta("requester") || null,
              overLimit: Object.keys(this.openedIssues()).length >= MAX_THREAD_ISSUES,
              outsider,
            });
            return card ? this.askExternalApproval(t.name, input as Record<string, unknown>, card) : t.run(input);
          },
        };
      }
      // Every agent follows the project instructions, so a person sees each change first, in any thread.
      if (t.name === "change_instructions") {
        return {
          ...t,
          run: async (input) => {
            editInstructions((await project.getInstructions()).text, input as { find: string; replace: string });
            return this.askExternalApproval(t.name, input as Record<string, unknown>);
          },
        };
      }
      if (GUARDED_TOOLS.has(t.name)) {
        return { ...t, run: async (input) => (this.externalSources().length || (tour && TOUR_ASKS.has(t.name)) ? this.askExternalApproval(t.name, input as Record<string, unknown>) : t.run(input)) };
      }
      return t;
    });
    // What people wrote since the turn started reaches it with its next call to Myrel, without stopping it.
    // The folder-approval tool is left out: the CLI reads its answer as JSON.
    const delivering = checked.map(
      (t): Tool => ({
        ...t,
        run: async (input) => {
          const out = await t.run(input);
          const news = await this.takeNews().catch((err) => (console.warn("delivering new messages failed", err), null));
          if (!news) return out;
          const outcome = typeof out === "string" ? { output: out } : out;
          return { ...outcome, output: `${outcome.output}\n\n${news}` };
        },
      }),
    );
    return [...(local ? [this.approveAccessTool(), this.connectorQuestionTool()] : []), ...(ssh ? [ssh] : []), ...delivering];
  }

  /**
   * People's messages the running turn has not seen, and their earlier messages they edited since it
   * started, as a note to add to a tool's result, and from then on seen. Only the messages of the
   * person the turn works for: anyone else's ask may need another person's computer or connectors,
   * so it waits for a turn of its own (or Interrupt).
   */
  private async takeNews(): Promise<string | null> {
    const news = await this.pendingNews();
    if (!news || !this.claimNews(news)) return null;
    await this.newsDelivered(news);
    return news.text;
  }

  /**
   * Queue callback after a person wrote or edited a message while a turn runs on a computer: what
   * takeNews would take goes to the CLI at once when it takes input mid-turn (Codex's app server,
   * runner feature "steer"), instead of with the agent's next call to Myrel. Claimed first, so a tool
   * call meanwhile cannot deliver it twice; given back when the CLI did not take it.
   */
  async steerNews(): Promise<void> {
    const row = this.runningTask();
    const spec = row?.backend === "local" ? (JSON.parse(row.spec) as StoredSpec) : null;
    // Only Codex's app server and Claude Code's streaming input take them; asking any other CLI would
    // only hold them up meanwhile.
    const feature = STEER_FEATURES[spec?.harness ?? ""];
    if (!row || !spec?.runnerId || !spec.agent || !feature) return;
    if (!(await runnerHasFeature(this.env, spec.runnerId, feature))) return;
    const news = await this.pendingNews();
    if (!news) return;
    const before = { dirty: this.getMeta("dirty"), wakeEdit: this.getMeta("wake_edit"), wakeNote: this.getMeta("wake_note") };
    if (!this.claimNews(news)) return;
    const claimed = this.getMeta("edits_taken") ?? "{}";
    const runner = await getAgentByName(this.env.RUNNER_AGENT, spec.runnerId);
    const taken = await runner.steerTask(row.id, news.text, feature).catch((err) => (console.warn("steering the running turn failed", err), false));
    if (taken) return this.newsDelivered(news);
    // Not taken: they wait for the agent's next call to Myrel (or the next turn), as before.
    if (Number(this.getMeta("last_seen_seq") ?? 0) !== news.last || (this.getMeta("edits_taken") ?? "{}") !== claimed) return;
    this.setMeta("last_seen_seq", String(news.seen));
    this.setMeta("edits_taken", news.editsTaken);
    for (const id of news.noteIds) this.sql`UPDATE notes SET seen = 0 WHERE id = ${id}`;
    if (before.wakeEdit !== null) this.setMeta("wake_edit", before.wakeEdit);
    if (before.wakeNote !== null) this.setMeta("wake_note", before.wakeNote);
    if (before.dirty !== null) this.setMeta("dirty", before.dirty);
  }

  /**
   * What the running turn has not seen of its person: new messages up to the first one from someone
   * else, and their messages edited since, as the note to give the agent. Not yet claimed (claimNews).
   */
  private async pendingNews(): Promise<PendingNews | null> {
    const requester = this.getMeta("requester");
    // A turn being stopped leaves what waits for the turn that follows, where it shows as NEW.
    if (!this.runningTask() || this.getMeta("interrupted_task") || this.getMeta("stopped_task")) return null;
    // The coordinator's notes, up to the first one forwarding someone else's ask (that one may need
    // their computer or connectors, so it waits for a turn of its own, like their messages).
    const unseen = this.sql<NoteRow & { forwarded: number; actor: string | null }>`SELECT * FROM notes WHERE seen = 0 ORDER BY id`;
    const waits = unseen.findIndex((n) => n.forwarded === 1 && (!requester || n.actor !== requester));
    const notes = waits === -1 ? unseen : unseen.slice(0, waits);
    const seen = Number(this.getMeta("last_seen_seq") ?? 0);
    const editsTaken = this.getMeta("edits_taken") ?? "{}";
    const taken0 = JSON.parse(editsTaken) as Record<string, string>;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const readAt = new Date().toISOString();
    const read = await project.threadMessagesAfter(threadId, seen, this.getMeta("last_seen_at") ?? undefined);
    const { messages, names } = read;
    // Without a person the turn works for, every message waits for a turn of its own.
    const other = messages.findIndex((m) => m.authorKind === "user" && (!requester || m.authorId !== requester));
    const taken = other === -1 ? messages : messages.slice(0, other);
    const news = taken.filter((m) => m.authorKind === "user");
    const edits = read.edited.filter((m) => m.authorKind === "user" && taken0[m.id] !== m.editedAt);
    const edited = edits.filter((m) => m.authorId === requester);
    if (!news.length && !edited.length && !notes.length) return null;
    return {
      text: newsNote(news, names, edited, notes.map((n) => ({ body: n.body, createdAt: n.created_at }))),
      seen,
      last: news.length ? taken.at(-1)!.seq : seen,
      whole: other === -1 && waits === -1,
      hasNew: news.length > 0,
      edited,
      allEdits: edited.length === edits.length,
      editsTaken,
      readAt,
      noteIds: notes.map((n) => n.id),
    };
  }

  /** Marks pending news seen; false when another call took them meanwhile. */
  private claimNews(news: PendingNews): boolean {
    // Read again: another call may have taken them meanwhile.
    if (Number(this.getMeta("last_seen_seq") ?? 0) !== news.seen || (this.getMeta("edits_taken") ?? "{}") !== news.editsTaken) return false;
    if (news.noteIds.some((id) => this.sql<{ seen: number }>`SELECT seen FROM notes WHERE id = ${id}`[0]?.seen !== 0)) return false;
    this.setMeta("last_seen_seq", String(news.last));
    for (const id of news.noteIds) this.sql`UPDATE notes SET seen = 1 WHERE id = ${id}`;
    // Every note the wake was for is taken in: no turn after this one for it.
    const wakeNote = Number(this.getMeta("wake_note") ?? 0);
    if (wakeNote && news.noteIds.length && Math.max(...news.noteIds) >= wakeNote) this.deleteMeta("wake_note");
    if (news.edited.length) {
      const editsTaken = JSON.parse(news.editsTaken) as Record<string, string>;
      for (const m of news.edited) editsTaken[m.id] = m.editedAt!;
      this.setMeta("edits_taken", JSON.stringify(editsTaken));
      // Every edit the wake was for is taken in (none by anyone else waits): no turn after this one for it.
      const wakeEdit = this.getMeta("wake_edit");
      if (wakeEdit && wakeEdit <= news.readAt && news.allEdits) this.deleteMeta("wake_edit");
    }
    // Taken in whole, with nothing else waiting: no turn after this one just for them.
    if (
      news.whole &&
      !this.getMeta("wake_other") &&
      !this.getMeta("wake_edit") &&
      !this.getMeta("wake_note") &&
      Number(this.getMeta("wake_seq") ?? 0) <= news.last
    ) {
      this.setMeta("dirty", "0");
    }
    return true;
  }

  /** People see claimed news as taken in: new messages as seen, edited ones with the agent's 👀. */
  private async newsDelivered(news: PendingNews): Promise<void> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    if (news.hasNew) await project.updateThread(threadId, { seenSeq: news.last });
    for (const m of news.edited) {
      await project.addReaction({ messageId: m.id, emoji: SEEN_EMOJI, authorKind: "agent", authorId: THREAD_AGENT_ID });
    }
  }

  /**
   * The line under an agent message: what the turn's run used since `from` (the turn's start, or the
   * previous message's line), where it ran, the harness and its model. Returns the new mark too.
   */
  private runStats(row: TaskRow, from?: StatsMark): { stats: MessageStats; from: StatsMark; mark: StatsMark } {
    const spec = JSON.parse(row.spec) as StoredSpec;
    const progress = JSON.parse(row.progress) as TaskProgress;
    const start = from ?? { at: Date.parse(row.created_at), inputTokens: 0, outputTokens: 0, costUsd: 0 };
    const mark: StatsMark = { at: Date.now(), ...progress.usage };
    const inputTokens = Math.max(0, mark.inputTokens - start.inputTokens);
    const outputTokens = Math.max(0, mark.outputTokens - start.outputTokens);
    const costUsd = Math.max(0, mark.costUsd - start.costUsd);
    const since = (key: "cachedInputTokens" | "modelMs" | "waitMs") => Math.round(Math.max(0, (mark[key] ?? 0) - (start[key] ?? 0)));
    const modelMs = since("modelMs");
    const waitMs = since("waitMs");
    const runtime = taskRuntime(row.backend);
    const model = spec.model?.id ?? progress.model ?? "";
    const stats: MessageStats = {
      model,
      durationMs: Math.max(0, mark.at - start.at),
      calls: 0,
      inputTokens,
      cachedInputTokens: since("cachedInputTokens"),
      outputTokens,
      // A person's own CLI runs on their own account, so Myrel puts no price on it.
      costMicros: runtime === "local" ? null : taskCostMicros(this.env, model || null, { inputTokens, outputTokens, costUsd }),
      runtime,
      ...(runtime === "local" && spec.computer && { computer: spec.computer }),
      harness: spec.harness,
      ...(spec.promptSize && { prompt: spec.promptSize }),
      turn: row.id,
      ...(modelMs && { modelMs }),
      ...(waitMs && { waitMs }),
    };
    return { stats, from: start, mark };
  }

  /**
   * What a person's CLI reported using so far in a run, summed from its start (myrel-runner sends
   * totals). Added to the run's progress as the difference. Callable over RPC.
   */
  async cliUsage(taskId: string, usage: CliUsage): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (!row || row.status !== "running") return;
    const progress = JSON.parse(row.progress) as TaskProgress;
    const inputTokens = Math.max(0, usage.inputTokens - progress.usage.inputTokens);
    const outputTokens = Math.max(0, usage.outputTokens - progress.usage.outputTokens);
    const newModel = usage.model && usage.model !== progress.model ? usage.model : undefined;
    const more = (key: "cachedInputTokens" | "modelMs") => (usage[key] === undefined ? {} : { [key]: Math.max(0, usage[key] - (progress.usage[key] ?? 0)) });
    const extra = { ...more("cachedInputTokens"), ...more("modelMs") };
    if (inputTokens === 0 && outputTokens === 0 && !newModel && !Object.values(extra).some((v) => v > 0)) return;
    await this.taskEvents(taskId, [{ type: "usage", inputTokens, outputTokens, ...extra, ...(newModel && { model: newModel }) }]);
  }

  /**
   * The statistics rows of this thread's finished turns, for the ones that ended before turn_stats
   * existed, each with the computer it ran on (whose owner it worked for). Callable over RPC.
   */
  turnHistory(): { row: TurnRow; runnerId: string | null }[] {
    const projectId = this.getMeta("project_id");
    const threadId = this.getMeta("thread_id");
    if (!projectId || !threadId) return [];
    const rows = this.sql<TaskRow>`SELECT * FROM tasks WHERE status != 'running' AND finished_at IS NOT NULL ORDER BY created_at`;
    return rows.map((row) => ({
      row: turnRow(row, { projectId, threadId }, JSON.parse(row.progress) as TaskProgress),
      runnerId: (JSON.parse(row.spec) as StoredSpec).runnerId ?? null,
    }));
  }

  // ---- Runs -----------------------------------------------------------------
  /** Records a task, starts it on its backend and shows it. */
  private async launch(spec: StoredSpec, backend: string, start: () => Promise<void>, language?: string) {
    // Recorded before starting: a fast task can report back before start() returns.
    this.sql`INSERT INTO tasks (id, spec, backend, status, progress, language, created_at)
      VALUES (${spec.taskId}, ${JSON.stringify(spec)}, ${backend}, ${"running"}, ${JSON.stringify(emptyProgress())},
        ${language || "en"}, ${new Date().toISOString()})`;
    await this.publishTask(spec.taskId);
    try {
      await start();
    } catch (err) {
      await this.taskEvents(spec.taskId, [
        { type: "done", ok: false, error: `Could not start: ${err instanceof Error ? err.message : String(err)}` },
      ]);
      throw err;
    }
  }

  /**
   * Progress from a runner (the sandbox, or a person's myrel-runner). Callable
   * over RPC. Events after the task finished are ignored.
   */
  async taskEvents(taskId: string, events: RunnerEvent[]): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (!row || row.status !== "running") return;
    const spec = JSON.parse(row.spec) as StoredSpec;

    const lines: TerminalLine[] = [];
    let progress = JSON.parse(row.progress) as TaskProgress;
    // Runners send events in batches, so a line's time is when its batch arrived (within a second).
    const at = Date.now();
    const ms = (v: number | undefined) => (v === undefined ? {} : { ms: Math.round(v) });
    for (const e of events) {
      progress = reduceTask(progress, e);
      const agent = (e.type === "log" || e.type === "tool") && e.agent ? { agent: e.agent } : {};
      if (e.type === "log") lines.push({ stream: e.stream, text: e.text, at, ...ms(e.ms), ...agent });
      // A subagent starting or ending: its purpose or answer, shown with its state.
      else if (e.type === "tool" && e.agent?.state) lines.push({ stream: "system", text: e.title, at, ...ms(e.ms), ...agent });
      else if (e.type === "tool") lines.push({ stream: "system", text: `→ ${e.title}`, at, tool: true, ...ms(e.ms), ...agent });
      else if (e.type === "phase" && e.state === "failed") lines.push({ stream: "stderr", text: e.detail ?? `${e.phase} failed`, at });
      else if (e.type === "pr") lines.push({ stream: "system", text: `Pull request: ${e.url}`, at });
      else if (e.type === "compacted") {
        const { type: _t, ...compacted } = e;
        lines.push({ stream: "system", text: compactionText(compacted), at, compacted });
        // Its summary may have dropped what only the session's first prompt held: the next turn sends it all again.
        if (spec.agent) this.setMeta("cli_compacted", "1");
      }
    }
    for (const l of lines) {
      this.sql`INSERT INTO task_log (task_id, stream, text, at, ms, tool, agent, compacted)
        VALUES (${taskId}, ${l.stream}, ${l.text}, ${l.at ?? null}, ${l.ms ?? null}, ${l.tool ? 1 : null}, ${l.agent ? JSON.stringify(l.agent) : null}, ${l.compacted ? JSON.stringify(l.compacted) : null})`;
    }
    if (lines.length) {
      this.sql`DELETE FROM task_log WHERE task_id = ${taskId} AND id <= (
        SELECT id FROM task_log WHERE task_id = ${taskId} ORDER BY id DESC LIMIT 1 OFFSET ${MAX_LOG_LINES})`;
    }

    const finished = progress.finished;
    const status: TaskStatus = !finished
      ? "running"
      : finished.ok
        ? "done"
        : finished.error === "Cancelled."
          ? "cancelled"
          : "failed";
    const summary = finished
      ? finished.ok
        ? progress.lastText
        : [finished.error, progress.lastText].filter(Boolean).join("\n\n") || null
      : null;
    this.sql`UPDATE tasks SET progress = ${JSON.stringify(progress)}, status = ${status}, summary = ${summary},
      pr_url = ${progress.prUrl}, finished_at = ${finished ? new Date().toISOString() : null} WHERE id = ${taskId}`;

    const projectId = this.getMeta("project_id");
    const threadId = this.getMeta("thread_id");
    if (!projectId || !threadId) return;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    if (lines.length) await project.broadcastTask({ type: "task.output", taskId, threadId, lines });
    // An older loop's task nested its steps under the plan; an agent turn's plan is the agent's own,
    // and its latest step shows as the thread's activity (the runner sets it for the person's computer).
    if (!spec.agent) {
      this.setMeta("task_checklist", renderChecklist(spec.title, progress, row.language));
      await this.showStatus();
    } else if (!finished && row.backend !== "local") {
      const step = events.findLast((e) => e.type === "tool");
      if (step?.type === "tool") await project.setActivity(threadId, true, step.title.slice(0, 200));
    }
    if (!finished && spec.agent && events.some((e) => e.type === "usage")) await this.checkBudget(taskId);
    if (finished) {
      let cost = { costMicros: 0, unpricedCalls: 0 };
      if (spec.model) {
        const ctx = { projectId, threadId, taskId, provider: spec.model.provider, model: spec.model.id };
        const ms = Date.now() - Date.parse(row.created_at);
        cost = await recordTaskUsage(this.env, ctx, progress.usage, ms, this.unpricedCalls(taskId)).catch((err) => {
          console.error("task usage", err);
          return cost;
        });
        this.deleteMeta(`unpriced_calls:${taskId}`);
      }
      await recordTurn(this.env.DB, {
        ...turnRow({ ...row, status, finished_at: new Date().toISOString() }, { projectId, threadId }, progress),
        userId: this.getMeta("requester") || null,
        ...cost,
      }).catch((err) => console.error("turn stats", err));
      if (row.backend === "sandbox") {
        const run = { taskId, projectId, threadId, startedAt: new Date(row.created_at), endedAt: new Date() };
        await recordSandboxRun(this.env.DB, run).catch((err) => console.error("sandbox run", err));
      }
      await this.publishTask(taskId);
      // From now on the webhook keeps the pull request's state current and wakes this thread on CI and reviews.
      if (progress.prUrl) {
        await trackPullRequest(this.env, projectId, threadId, progress.prUrl, await this.pullCredit()).catch((err) =>
          console.error("tracking pull request failed", progress.prUrl, err),
        );
      }
      // A turn's run was the agent itself; an older loop's task result wakes the thread.
      if (spec.agent) await this.finishAgentTurn(taskId);
      else await this.markDirty();
    }
  }

  /** Stops the running turn, if any. */
  private async cancelRunningTask(): Promise<void> {
    const row = this.runningTask();
    if (row) await this.backendOf(row).cancel(row.id).catch((err) => console.warn("cancel failed", err));
  }

  /** Every task in this thread with its recent terminal output. Callable over RPC. */
  getTasks(): TaskWithLog[] {
    return this.taskRows().map((row) => ({ ...this.toTask(row), log: this.taskLog(row.id, 500) }));
  }

  /**
   * Every task in this thread, with terminal output only for the ones a terminal shows open: the
   * running ones and the newest. A long thread has hundreds of turns, and sending every turn's lines
   * at once (tens of MB) froze the phone opening it or failed outright; the rest load when opened
   * (getTaskLog). Callable over RPC.
   */
  getTaskList(): (Task & { log?: TerminalLine[] })[] {
    const rows = this.taskRows();
    const newest = rows.at(-1)?.id;
    return rows.map((row) => {
      const task = this.toTask(row);
      return task.status === "running" || row.id === newest ? { ...task, log: this.taskLog(row.id, 500) } : task;
    });
  }

  /**
   * The checkpoint the runner on `runnerId` saved of the thread's worktree before turn `taskId` started
   * (runner feature "checkpoints"). Only that computer's owner may put the files back to it. Callable over RPC.
   */
  async taskCheckpoint(taskId: string, commit: string, runnerId: string): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (!row) return;
    const spec = JSON.parse(row.spec) as StoredSpec;
    // Only the computer that runs the turn speaks for it.
    if (spec.runnerId !== runnerId) return;
    const [owner] = await createDb(this.env.DB).select({ userId: schema.runners.userId }).from(schema.runners).where(eq(schema.runners.id, runnerId));
    if (!owner) return;
    this.sql`UPDATE tasks SET checkpoint = ${commit}, checkpoint_owner = ${owner.userId} WHERE id = ${taskId}`;
    await this.publishTask(taskId);
  }

  /**
   * Puts the files of the thread's worktree on the person's computer back to how they were before
   * turn `taskId`, or with `undo` back to how they were just before that turn's last restore. Only the
   * computer's owner, never while a turn runs, and an undo only while no turn started since the
   * restore (it would throw that turn's work away). The commits stay: what changed shows as
   * uncommitted changes. One line in the thread tells people and, on its next turn, the agent.
   * Callable over RPC.
   */
  async restoreTurn(
    taskId: string,
    person: { id: string; name: string },
    undo = false,
  ): Promise<{ ok: true; files: number } | { ok: false; error: string; code: "not_found" | "forbidden" | "conflict" }> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    const spec = row ? (JSON.parse(row.spec) as StoredSpec) : null;
    if (!row?.checkpoint || !spec?.runnerId || !spec.folder) return { ok: false, error: "This turn has no saved files to go back to.", code: "not_found" };
    if (row.checkpoint_owner !== person.id || !(await ownsComputer(this.env, spec.runnerId, person.id))) {
      return { ok: false, error: "Only the person whose computer this turn ran on can put its files back.", code: "forbidden" };
    }
    if (this.runningTask()) return { ok: false, error: "The thread is working right now. Stop it, or wait for its turn to end.", code: "conflict" };
    if (undo) {
      if (!row.restore_undo || !row.restored_at) return { ok: false, error: "There is no restore to undo.", code: "conflict" };
      if (this.sql<{ id: string }>`SELECT id FROM tasks WHERE created_at > ${row.restored_at} LIMIT 1`.length) {
        return { ok: false, error: "A turn ran since the restore, so undoing it would throw that turn's work away.", code: "conflict" };
      }
    }
    const { projectId, threadId } = this.ids();
    const runner = await getAgentByName(this.env.RUNNER_AGENT, spec.runnerId);
    const done = await runner.restoreCheckpoint({ threadId, folder: spec.folder, commit: undo ? row.restore_undo! : row.checkpoint });
    if (!done.ok) return { ok: false, error: done.reason, code: "conflict" };
    // One restore at a time can be undone: the latest.
    const touched = this.sql<{ id: string }>`SELECT id FROM tasks WHERE restore_undo IS NOT NULL OR id = ${taskId}`.map((r) => r.id);
    this.sql`UPDATE tasks SET restored_at = NULL, restore_undo = NULL WHERE restore_undo IS NOT NULL`;
    if (!undo) this.sql`UPDATE tasks SET restored_at = ${new Date().toISOString()}, restore_undo = ${done.undo} WHERE id = ${taskId}`;
    for (const id of touched) await this.publishTask(id);
    const tr = this.getMeta("language") === "tr";
    const when = `${row.created_at.slice(0, 16).replace("T", " ")} UTC`;
    const body = undo
      ? tr
        ? `${person.name}, dosyaları geri döndürmeyi geri aldı: worktree'deki dosyalar geri dönmeden hemen önceki halinde.`
        : `${person.name} undid putting the files back: the worktree's files are as they were just before.`
      : tr
        ? `${person.name}, bu thread'in worktree'sindeki dosyaları ${when} tarihinde başlayan turdan önceki haline döndürdü (${done.files} dosya). Commit'ler duruyor; aradaki fark commit'lenmemiş değişiklik olarak görünüyor.`
        : `${person.name} put the files of this thread's worktree back to how they were before the turn that started ${when} (${done.files} file(s)). The commits stay; the difference shows as uncommitted changes.`;
    await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
    return { ok: true, files: done.files };
  }

  /** One task's recent terminal output, or null when the thread has no such task. Callable over RPC. */
  getTaskLog(taskId: string): TerminalLine[] | null {
    if (!this.sql<{ id: string }>`SELECT id FROM tasks WHERE id = ${taskId}`.length) return null;
    return this.taskLog(taskId, 500);
  }

  /** Cancels a task on a person's request. Callable over RPC. */
  async cancelTask(taskId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const row = this.runningTaskById(taskId);
    if (!row) return { ok: false, error: "This task is not running." };
    try {
      if (row.backend === "sandbox") {
        // The turn ends here at once, as the person asked, whatever the container does next: a run
        // that is slow to stop (or one the sandbox lost track of) cannot keep the thread working.
        await this.taskEvents(taskId, [{ type: "done", ok: false, error: "Cancelled." }]);
        await this.env.SANDBOX.getByName(this.getMeta("thread_id")!)
          .cancel(taskId)
          .catch((err) => console.warn("stopping a cancelled sandbox run failed", err));
        return { ok: true };
      }
      await this.backendOf(row).cancel(taskId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * A person asked to stop the running turn so the messages waiting for it go now ("Interrupt and
   * send"). The turn ends with one line instead of a failure report, and the next turn starts at once
   * with what is waiting; a local CLI continues the same session. A cloud turn's harness is ended so
   * its task still saves the work. Nothing running: the waiting messages get their turn. Callable over RPC.
   */
  async interrupt(by?: "coordinator"): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.getMeta("closed") === "1") return { ok: false, error: "This thread is closed." };
    const row = this.runningTask();
    this.setMeta("dirty", "1");
    if (!row) {
      await this.queue("threadTurn", null);
      return { ok: true };
    }
    this.setMeta("interrupted_task", row.id);
    if (by) this.setMeta("interrupted_by", by);
    else this.deleteMeta("interrupted_by");
    if (row.backend === "sandbox") {
      const ended = await this.env.SANDBOX.getByName(this.getMeta("thread_id")!)
        .finish(row.id)
        .catch((err) => (console.warn("ending an interrupted turn failed", err), false));
      if (ended) return { ok: true };
    }
    const cancelled = await this.cancelTask(row.id);
    if (!cancelled.ok) {
      this.deleteMeta("interrupted_task");
      this.deleteMeta("interrupted_by");
    }
    return cancelled;
  }

  /**
   * The coordinator's note changes the work the running turn is doing (message_thread or
   * relay_to_thread with interrupt): the turn stops with one line and the next one starts at once,
   * with the note as NEW. Marked stopping before the note is added, so the running turn cannot take
   * it in on its way out. At most once per COORDINATOR_STOP_COOLDOWN_MS; otherwise, or when nothing
   * runs, the note goes as usual. Callable over RPC.
   */
  async coordinatorInterrupt(reason: Extract<ThreadWake, { kind: "coordinator" }>): Promise<"stopped" | "not_running" | "too_soon" | "failed"> {
    const row = this.getMeta("closed") === "1" ? undefined : this.runningTask();
    const last = Number(this.getMeta("coordinator_stop_at") ?? 0);
    const outcome = !row ? "not_running" : Date.now() - last < COORDINATOR_STOP_COOLDOWN_MS ? "too_soon" : null;
    if (outcome || !row) {
      await this.wake(reason);
      return outcome ?? "not_running";
    }
    this.setMeta("interrupted_task", row.id);
    this.setMeta("coordinator_stop_at", String(Date.now()));
    await this.wake(reason);
    const stopped = await this.interrupt("coordinator");
    // Not stopped: the note reaches the running turn the usual way, now that it is not marked stopping.
    if (!stopped.ok) {
      if (this.runningTask()) await this.queue("steerNews", null);
      return "failed";
    }
    return "stopped";
  }

  /**
   * A person asked to stop the thread's work from its chat ("Stop"): the running turn ends with one
   * line instead of a failure report, nothing continues it on its own (no automatic continue, no
   * wait for the computer), and the next turn starts when someone writes. Callable over RPC.
   */
  async stop(): Promise<{ ok: true } | { ok: false; error: string }> {
    this.setMeta("dirty", "0");
    if (this.limitWait() && !this.runningTask()) {
      await this.endLimitWait();
      return { ok: true };
    }
    this.deleteMeta("resume_pending");
    this.deleteMeta("auto_resume");
    this.deleteMeta("reconnect_wait");
    this.deleteMeta("folder_wait");
    const row = this.runningTask();
    if (!row) {
      const { projectId, threadId } = this.ids();
      await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).setActivity(threadId, false);
      return { ok: true };
    }
    this.setMeta("stopped_task", row.id);
    const cancelled = await this.cancelTask(row.id);
    if (!cancelled.ok) this.deleteMeta("stopped_task");
    return cancelled;
  }

  /**
   * For project deletion: stops a running task and erases this thread's storage and schedules.
   * Returns whether the thread ever used a cloud sandbox, which then needs wiping too.
   */
  async wipe(): Promise<{ usedSandbox: boolean }> {
    const usedSandbox = this.sql<{ n: number }>`SELECT count(*) AS n FROM tasks WHERE backend = 'sandbox'`[0]!.n > 0;
    if (this.runningTask()) await this.cancelRunningTask();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return { usedSandbox };
  }

  /** Schedule callback: a task its runner never finished (the container went away). */
  /**
   * A minute after the agent replied with its plan done: if its run is still going and it has not
   * replied or changed its plan since, the turn is over, so its harness is ended (as finished).
   */
  async finishAfterReply(payload: { taskId: string; at: number }): Promise<void> {
    const row = this.runningTask();
    if (!row || row.id !== payload.taskId || row.backend !== "sandbox") return;
    const turn = JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null;
    if (!turn?.planDone || turn.doneReplyAt !== payload.at) return;
    const ended = await this.env.SANDBOX.getByName(this.getMeta("thread_id")!)
      .finish(row.id)
      .catch((err) => (console.warn("ending a finished turn failed", err), false));
    if (!ended) console.warn("ending a finished turn: its harness was not running", row.id);
  }

  /** While a cloud turn runs: ends it when its sandbox no longer has it, else checks again later. */
  async sandboxCheck(payload: { taskId: string }): Promise<void> {
    const row = this.runningTaskById(payload.taskId);
    if (!row || row.backend !== "sandbox") return;
    const sandbox = this.env.SANDBOX.getByName(this.getMeta("thread_id")!);
    if (await sandbox.running(row.id)) {
      // The plan's limits are checked as the turn goes, counting what it used so far, so one long turn
      // (or several at once) cannot run far past them; an over-limit turn ends with the reason.
      const over = await this.overLimit(row);
      if (over) {
        await this.taskEvents(row.id, [{ type: "done", ok: false, error: over }]);
        await sandbox.cancel(row.id).catch(() => false);
        return;
      }
      await this.schedule(SANDBOX_CHECK_SEC, "sandboxCheck", payload);
      return;
    }
    // The run is gone (the container stopped too): stops whatever it left there, and continues the
    // turn on its own like one a runner restart cut off.
    await sandbox.cancel(row.id).catch(() => false);
    await this.interrupted(row, { where: "sandbox", reason: SANDBOX_LOST, flapping: false });
  }

  /** GitHub is still working out whether one of the thread's pull requests merges cleanly: asks again shortly. */
  async scheduleConflictCheck(payload: ConflictCheck): Promise<void> {
    await this.schedule(CONFLICT_RETRY_SEC, "conflictCheck", payload);
  }

  async conflictCheck(payload: ConflictCheck): Promise<void> {
    await checkConflict(this.env, payload.repoId, payload.number, payload.attempt);
  }

  // ---- Merge when CI passes (see github/auto-merge.ts) ----

  /** A person chose it for one of this thread's pull requests: says so and starts looking. Callable over RPC. */
  async autoMergeStarted(check: Required<AutoMergeCheck>, pr: PullRequest): Promise<void> {
    await this.schedule(AUTO_MERGE_CHECK_SEC, "autoMergeCheck", check);
    // CI may have passed while they chose.
    await this.autoMergeSoon({ repoId: check.repoId, number: check.number }, AUTO_MERGE_SETTLE_SEC);
    const auto = pr.autoMerge;
    if (auto) await this.systemLine(autoMergeSetMessage({ fullName: pr.repo, number: pr.number }, auto.by, auto.sha, this.language() === "tr"));
  }

  /** Callable over RPC. */
  async autoMergeCancelled(pr: PullRequest, by: string): Promise<void> {
    await this.systemLine(autoMergeCancelledMessage({ fullName: pr.repo, number: pr.number }, by, this.language() === "tr"));
  }

  /** GitHub reported something about a pull request waiting to merge; a burst of events is one look. Callable over RPC. */
  async autoMergeSoon(check: AutoMergeCheck, delaySec: number): Promise<void> {
    if (!this.getMeta("thread_id")) return;
    await this.schedule(delaySec, "autoMergeCheck", { repoId: check.repoId, number: check.number }, { idempotent: true });
  }

  /** Merges a waiting pull request once its CI is done and green, or ends the wait. The one with `set` repeats while it waits. */
  async autoMergeCheck(check: AutoMergeCheck): Promise<void> {
    const waits = await this.autoMergeLook(check).catch((err) => {
      console.warn("auto merge check", check, err);
      return true;
    });
    if (waits && check.set !== undefined) await this.schedule(AUTO_MERGE_CHECK_SEC, "autoMergeCheck", check, { idempotent: false });
  }

  /** One look; true while it still waits. */
  private async autoMergeLook(check: AutoMergeCheck): Promise<boolean> {
    const step = await autoMergeStep(this.env, check);
    if (step.do === "nothing") return false;
    if (step.do === "wait") return true;
    const by = step.row.autoMerge!.name;
    const tr = this.language() === "tr";
    if (step.do === "stop") {
      if (await stopAutoMerge(this.env, step.row)) await this.autoMergeStopped(step.row, step.reason);
      return false;
    }
    // The project's code review reads the commit first; it starts here when no event told of the green CI.
    if (this.codeReview()?.status === "running" || (await this.startCodeReview(step.ci))) return true;
    const review = this.codeReview();
    if (review?.status === "changes" && review.pr === step.ci.pr && review.sha === step.ci.sha) {
      if (await stopAutoMerge(this.env, step.row)) await this.autoMergeStopped(step.row, "review_changes");
      return false;
    }
    const result = await runAutoMerge(this.env, step.row);
    // Null: another look took it, or GitHub could not be reached; the next one finds out which.
    if (!result) return true;
    if (result.merged) await this.systemLine(autoMergeDoneMessage(step.row, by, tr));
    else await this.autoMergeStopped(step.row, result.reason, result.message);
    return false;
  }

  /** People hear that it will not merge by itself after all: someone has to look at it again. */
  private async autoMergeStopped(pr: { fullName: string; number: number }, reason: AutoMergeStop, detail?: string): Promise<void> {
    const { projectId, threadId } = this.ids();
    const body = autoMergeStoppedMessage(pr, reason, this.language() === "tr", detail);
    await this.systemLine(body);
    // Whoever archived the project meant its work to stop, so nobody has to come and look.
    if (reason === "archived") return;
    await (await getAgentByName(this.env.PROJECT_AGENT, projectId)).notifyThread(threadId, "blocked", body);
  }

  /**
   * The runner lost this task: it restarted (an update) or the computer disconnected, and its CLI
   * stopped with it. An agent turn continues on its own, within the limits in auto-resume.ts;
   * anything else fails as before. Callable over RPC by the runner's RunnerAgent.
   */
  async taskInterrupted(taskId: string, input: { restarted: boolean; flapping: boolean }): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    if (!row || row.status !== "running") return;
    await this.interrupted(row, { where: "runner", reason: interruptedReason(input.restarted), flapping: input.flapping });
  }

  /**
   * Ends a run its runner or sandbox lost, and continues an agent turn on its own (auto-resume.ts).
   */
  private async interrupted(row: TaskRow, input: { where: ResumeWhere; reason: string; flapping: boolean }): Promise<void> {
    const taskId = row.id;
    const spec = JSON.parse(row.spec) as StoredSpec;
    const [last] = this.sql<{ text: string }>`SELECT text FROM task_log WHERE task_id = ${taskId} AND tool = 1 ORDER BY id DESC LIMIT 1`;
    const decision = decideResume({
      state: JSON.parse(this.getMeta("auto_resume") ?? "null") as ResumeState | null,
      // A run cut off before its first step may be what brings the runner down: it counts twice.
      progressed: !!last,
      flapping: input.flapping,
      // A turn that already resolved the thread has nothing left to continue.
      agent: !!spec.agent && !(JSON.parse(this.getMeta("agent_turn") ?? "null") as AgentTurn | null)?.resolved,
    });
    if (decision.resume) {
      this.setMeta("auto_resume", JSON.stringify(decision.state));
      const lastStep = last ? last.text.replace(/^→ /, "").split("\n")[0]!.slice(0, 300) : null;
      this.setMeta("resume_pending", JSON.stringify({ resumes: decision.state.resumes, delaySec: decision.delaySec, lastStep, where: input.where }));
      await this.schedule(decision.delaySec, "resumeInterrupted", { taskId });
    } else {
      this.deleteMeta("auto_resume");
    }
    const reason = input.reason;
    await this.taskEvents(taskId, [
      { type: "phase", phase: "agent", state: "failed", detail: reason },
      { type: "done", ok: false, error: reason },
    ]);
    if (!decision.resume && decision.reason !== "not-agent") {
      const { projectId, threadId } = this.ids();
      const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
      await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: gaveUpMessage(this.getMeta("language") === "tr", decision.reason) });
    }
  }

  /** The usage limit the thread's work waits for, if its last turn stopped at one and none started since. */
  private limitWait(): LimitWait | null {
    const pending = JSON.parse(this.getMeta("resume_pending") ?? "null") as LimitWait | { limit?: undefined } | null;
    return pending?.limit ? pending : null;
  }

  /**
   * A turn on the person's computer failed while its CLI's login is at its usage limit: one line instead
   * of a failure report, and the thread continues once the limit resets. False when that is not why it
   * failed, the project turned this off, or there is nothing to continue.
   */
  private async waitForLimit(row: TaskRow, spec: StoredSpec, turn: AgentTurn | null, artifacts: ArtifactRef[]): Promise<boolean> {
    if (row.status !== "failed" || row.backend !== "local" || !spec.runnerId || this.getMeta("resume_pending")) return false;
    // A turn that ended its thread, or left a question with a person, has nothing to go on with by itself.
    if (turn?.resolved || turn?.needs) return false;
    const { projectId, threadId } = this.ids();
    const cli = (await workspaceClis(this.env, projectId, { runnerId: spec.runnerId }))?.clis.find((c) => c.id === spec.harness);
    const at = limitResetsAt(cli && cliLogins(cli).find((l) => l.account === (spec.account ?? null))?.limits, Date.now());
    if (!cli || !at || !(await resumesAfterLimit(this.env, projectId))) return false;
    const [last] = this.sql<{ text: string }>`SELECT text FROM task_log WHERE task_id = ${row.id} AND tool = 1 ORDER BY id DESC LIMIT 1`;
    const waits = last ? 1 : Number(this.getMeta("limit_waits") ?? 0) + 1;
    if (waits > MAX_LIMIT_WAITS) {
      this.deleteMeta("limit_waits");
      return false;
    }
    this.setMeta("limit_waits", String(waits));
    this.deleteMeta("auto_resume");
    const lastStep = last ? last.text.replace(/^→ /, "").split("\n")[0]!.slice(0, 300) : null;
    this.setMeta("resume_pending", JSON.stringify({ limit: true, taskId: row.id, cli: cli.id, at, lastStep } satisfies LimitWait));
    await this.schedule(new Date(at), "resumeAfterLimit", { taskId: row.id });
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.sendMessage({
      threadId,
      authorKind: "system",
      authorId: SYSTEM_ID,
      body: limitWaitMessage((this.getMeta("language") ?? row.language).startsWith("tr"), CLI_NAMES[cli.id], at, turn?.timezone ?? "UTC"),
      artifacts,
      stats: this.runStats(row, turn?.mark).stats,
    });
    await project.updateThread(threadId, { status: "working", resumesAt: at });
    await project.setActivity(threadId, false);
    // Someone wrote meanwhile: threadTurn starts their turn now, and leaves anything else for the reset.
    if (this.getMeta("dirty") === "1") await this.queue("threadTurn", null);
    return true;
  }

  /** The usage limit has reset: continue the turn it stopped, unless a message did or the thread was resolved. */
  async resumeAfterLimit(payload: { taskId: string }): Promise<void> {
    if (this.limitWait()?.taskId !== payload.taskId) return;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    if ((await project.getThread(threadId))?.resolved) {
      this.deleteMeta("resume_pending");
      // Only what arrived meanwhile (a note, a routine) still wants a turn.
      if (this.getMeta("dirty") === "1") await this.queue("threadTurn", null);
      return;
    }
    // Turned off while it waited: the thread stays where it is until someone writes.
    if (!(await resumesAfterLimit(this.env, projectId))) return this.endLimitWait();
    await this.markDirty();
  }

  /** Nothing continues the thread at the reset any more: it waits for whoever writes next. */
  private async endLimitWait(): Promise<void> {
    this.deleteMeta("resume_pending");
    this.deleteMeta("limit_waits");
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await this.systemLine(this.getMeta("language") === "tr" ? "Durduruldu. Devam etmesi için buraya yazın." : "Stopped. Write here to continue.");
    await project.updateThread(threadId, { status: "review_ready" });
  }

  /** The wait after an interrupted turn is over: continue it, unless a message already did. */
  async resumeInterrupted(_payload: { taskId: string }): Promise<void> {
    if (!this.getMeta("resume_pending")) return;
    await this.markDirty();
  }

  /** While a turn runs on a person's computer: hands its runner a new GitHub token before the last one expires. */
  async renewGithub(payload: { taskId: string; requester: string | null }): Promise<void> {
    const row = this.runningTask();
    if (!row || row.id !== payload.taskId || row.backend !== "local") return;
    const { runnerId } = JSON.parse(row.spec) as StoredSpec;
    if (!runnerId) return;
    // Null when the repositories were disconnected meanwhile: the last token then runs out by itself.
    const github = await localGithubToken(this.env, this.ids().projectId, runnerId, payload.requester);
    if (!github) return;
    const runner = await getAgentByName(this.env.RUNNER_AGENT, runnerId);
    const sent = await runner.renewGithub(row.id, github);
    if (!sent.ok) return void (await Promise.all(taskGithubTokens(github).map((t) => revokeInstallationToken(t).catch(() => {}))));
    // The last one stays valid until the turn ends or it expires, so a push already under way finishes.
    this.githubTokens.set(row.id, [...(this.githubTokens.get(row.id) ?? []), ...taskGithubTokens(github)]);
    await this.schedule(GITHUB_RENEW_SEC, "renewGithub", payload);
  }

  /** The turn ended: its GitHub tokens stop working now rather than within the hour. */
  private async revokeGithub(taskId: string) {
    const tokens = this.githubTokens.get(taskId) ?? [];
    this.githubTokens.delete(taskId);
    await Promise.all(tokens.map((t) => revokeInstallationToken(t).catch((err) => console.warn("revoking a turn's GitHub token failed", err))));
  }

  async taskWatchdog(payload: { taskId: string }): Promise<void> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${payload.taskId}`;
    if (!row || row.status !== "running") return;
    if (row.backend === "local") {
      // No time limit on a person's computer: the turn goes on while its runner is there to stop it
      // (it stops a CLI quiet for an hour) or while the CLI still shows work.
      const [last] = this.sql<{ at: number | null }>`SELECT MAX(at) AS at FROM task_log WHERE task_id = ${row.id}`;
      const quietSec = (Date.now() - (last?.at ?? Date.parse(row.created_at))) / 1000;
      const runnerId = (JSON.parse(row.spec) as StoredSpec).runnerId;
      const online = runnerId ? await (await getAgentByName(this.env.RUNNER_AGENT, runnerId)).isOnline().catch(() => false) : false;
      if (quietSec < (online ? LOCAL_LOST_SEC : LOCAL_IDLE_SEC + WATCHDOG_GRACE_SEC)) {
        await this.schedule(LOCAL_WATCHDOG_SEC, "taskWatchdog", payload);
        return;
      }
    }
    await this.taskEvents(payload.taskId, [
      { type: "done", ok: false, error: "The runner stopped answering, so the task was given up." },
    ]);
  }

  /** The backend a recorded task runs on, for cancelling it. */
  private backendOf(row: TaskRow): Pick<RunnerBackend, "cancel"> {
    if (row.backend === "local") return localCanceller(this.env, (JSON.parse(row.spec) as StoredSpec).runnerId);
    return sandboxBackend(this.env, this.getMeta("thread_id")!);
  }

  /** Status updates in order, so two at once cannot both open a plan card. */
  private statusQueue: Promise<void> = Promise.resolve();

  /**
   * Shows the agent's plan, with the current task's steps nested in it: as the
   * thread's checklist (the progress line on top) and as the plan card in the
   * conversation. A plan with a new title opens a new card; the old one keeps
   * its last state.
   */
  private showStatus(): Promise<void> {
    const run = this.statusQueue.then(() => this.writeStatus());
    this.statusQueue = run.catch((err) => console.error("plan status", err));
    return run;
  }

  private async writeStatus() {
    const projectId = this.getMeta("project_id");
    const threadId = this.getMeta("thread_id");
    if (!projectId || !threadId) return;
    const plan = this.getMeta("plan");
    const statusText = composeStatus(plan ? (JSON.parse(plan) as Plan) : null, this.getMeta("task_checklist"));
    if (statusText === null) return;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.updateThread(threadId, { statusText });

    const cardId = this.getMeta("plan_card_id");
    const shown = this.getMeta("plan_card_text");
    if (shown === statusText) return;
    const titleOf = (text: string) => text.split("\n", 1)[0];
    if (cardId && shown !== null && titleOf(shown) === titleOf(statusText)) {
      await project.editMessage(cardId, formatPlan(statusText));
      await this.notePlanChanges(projectId, threadId, cardId, planChanges(shown, statusText));
    } else {
      const card = await project.sendMessage({
        threadId,
        authorKind: "agent",
        authorId: THREAD_AGENT_ID,
        body: formatPlan(statusText),
      });
      this.setMeta("plan_card_id", card.id);
      // A new plan has its own card at the end; notes about the old one are done.
      this.deleteMeta("plan_update_id");
      this.deleteMeta("plan_update");
    }
    this.setMeta("plan_card_text", statusText);
  }

  /**
   * Steps added, dropped or failed while the plan card sits further up the
   * conversation get a note at the end, so nobody has to scroll up to see the
   * plan changed. Changes in a row land in the same note; ticks never make one.
   */
  private async notePlanChanges(projectId: string, threadId: string, cardId: string, changes: PlanUpdate) {
    if (!hasChanges(changes)) return;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const last = await project.lastThreadMessageId(threadId);
    // The card is the last thing in the conversation, so the change is in view already.
    if (last === cardId) return;
    const noteId = this.getMeta("plan_update_id");
    const shown = this.getMeta("plan_update");
    if (noteId && last === noteId && shown) {
      const merged = mergePlanUpdates(JSON.parse(shown) as PlanUpdate, changes);
      this.setMeta("plan_update", JSON.stringify(merged));
      // Changes that cancel out leave the note as it was rather than empty.
      if (hasChanges(merged)) await project.editMessage(noteId, formatPlanUpdate(merged));
      return;
    }
    const note = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body: formatPlanUpdate(changes) });
    this.setMeta("plan_update_id", note.id);
    this.setMeta("plan_update", JSON.stringify(changes));
  }

  private ids() {
    const projectId = this.getMeta("project_id");
    const threadId = this.getMeta("thread_id");
    if (!projectId || !threadId) throw new Error("This thread is not set up yet.");
    return { projectId, threadId };
  }

  private async publishTask(taskId: string) {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId}`;
    const projectId = this.getMeta("project_id");
    if (!row || !projectId) return;
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.broadcastTask({ type: "task.updated", task: this.toTask(row) });
  }

  // ---- Budget ---------------------------------------------------------------

  /** The budget the thread works within, as of its last turn or change; null: none. */
  private budget(): UsageBudget | null {
    const raw = this.getMeta("budget");
    const parsed = raw ? UsageBudgetSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : null;
  }

  /** Reads the project's thread budget again and keeps the one this thread works within (its own wins). */
  private async refreshBudget(own: UsageBudget | null): Promise<UsageBudget | null> {
    const budget = threadBudget((await projectBudgets(this.env, this.ids().projectId)).thread, own);
    if (budget) this.setMeta("budget", JSON.stringify(budget));
    else this.deleteMeta("budget");
    return budget;
  }

  /** The finished turns' part of threadSpend, kept while their number stays the same. In memory only. */
  private spendBase: { tasks: number; spend: BudgetSpend } | null = null;

  /**
   * What the thread's turns used so far, the running one included: every turn's tokens, and the cost of
   * the turns Myrel prices (a person's own CLI is never priced, as on the stats line).
   */
  private threadSpend(): BudgetSpend {
    const rows = this.sql<Pick<TaskRow, "backend" | "spec" | "progress" | "status">>`SELECT backend, spec, progress, status FROM tasks`;
    const done = rows.filter((r) => r.status !== "running");
    if (this.spendBase?.tasks !== done.length) this.spendBase = { tasks: done.length, spend: this.spendOf(done) };
    const live = this.spendOf(rows.filter((r) => r.status === "running"));
    return { tokens: this.spendBase.spend.tokens + live.tokens, costMicros: this.spendBase.spend.costMicros + live.costMicros };
  }

  private spendOf(rows: Pick<TaskRow, "backend" | "spec" | "progress">[]): BudgetSpend {
    const spend = { tokens: 0, costMicros: 0 };
    for (const r of rows) {
      const progress = JSON.parse(r.progress) as TaskProgress;
      spend.tokens += progress.usage.inputTokens + progress.usage.outputTokens;
      if (r.backend === "local") continue;
      const model = (JSON.parse(r.spec) as StoredSpec).model?.id ?? progress.model ?? null;
      spend.costMicros += taskCostMicros(this.env, model || null, progress.usage) ?? 0;
    }
    return spend;
  }

  /**
   * As a turn reports usage: past BUDGET_WARN of the budget one line says so (once per budget); at the
   * full budget the turn stops the way Stop does, and its end puts the card to the person.
   */
  private async checkBudget(taskId: string): Promise<void> {
    const budget = this.budget();
    if (!budget || this.getMeta("budget_stop_task") === taskId || this.getMeta("stopped_task") === taskId) return;
    const spend = this.threadSpend();
    const share = budgetShare(budget, spend) ?? 0;
    if (share >= 1) {
      this.setMeta("budget_stop_task", taskId);
      // Nothing continues it on its own: the card decides.
      this.deleteMeta("resume_pending");
      this.deleteMeta("auto_resume");
      const cancelled = await this.cancelTask(taskId);
      if (!cancelled.ok) this.deleteMeta("budget_stop_task");
      return;
    }
    const key = JSON.stringify(budget);
    if (share >= BUDGET_WARN && this.getMeta("budget_warned") !== key) {
      this.setMeta("budget_warned", key);
      await this.systemLine(budgetWarnMessage(budget, spend, share, this.language()));
    }
  }

  /** A line from Myrel in the thread that is no news for the agent. */
  private async systemLine(body: string): Promise<Message> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const m = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    return m;
  }

  /** The card at a full budget, to the person the thread works for; the thread waits on it. */
  private async postBudgetCard(budget: UsageBudget, extra: Pick<NewMessage, "artifacts" | "stats"> = {}): Promise<void> {
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.language();
    const body = budgetCardMessage(budget, this.threadSpend(), language);
    const m = await project.sendMessage({ threadId, authorKind: "agent", authorId: THREAD_AGENT_ID, body, ...extra });
    if (m.seq === Number(this.getMeta("last_seen_seq") ?? 0) + 1) this.setMeta("last_seen_seq", String(m.seq));
    this.setMeta("budget_card", m.id);
    await project.updateThread(threadId, { status: "review_ready", needs: "decision" });
    await project.notifyThread(threadId, "decision", body.split("\n")[0]!);
  }

  /**
   * A turn was due while the thread is at its full budget: the card again, unless one is open, or the
   * person chose to leave it stopped and nobody wrote since (a CI event or a note asks nobody).
   */
  private async overBudget(budget: UsageBudget, lastAsk: number): Promise<void> {
    if (this.getMeta("budget_card")) return;
    if (this.getMeta("budget_declined") && lastAsk <= Number(this.getMeta("budget_asked_seq") ?? 0)) return;
    this.deleteMeta("budget_declined");
    this.setMeta("budget_asked_seq", String(lastAsk));
    await this.postBudgetCard(budget);
  }

  /**
   * A tap on the budget card: +50% or +100% raises the thread's own budget and the work goes on where it
   * stopped; Stop leaves it stopped. Only the person it works for, or a project owner or admin, answers
   * it. A message in their own words closes the card (as clients show it) and goes on to the next turn,
   * which puts a new card while the budget is still full.
   */
  private async answerBudget(reason: Extract<ThreadWake, { kind: "message" }>): Promise<boolean> {
    const cardId = this.getMeta("budget_card");
    if (!cardId || reason.edited) return false;
    if (reason.pick && reason.pick.messageId !== cardId) return false;
    const answer = reason.pick?.own ? null : budgetAnswer(reason.body ?? "");
    this.deleteMeta("budget_card");
    if (!answer) return false;
    const { projectId, threadId } = this.ids();
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    const language = this.language();
    const thread = await project.getThread(threadId);
    const budget = await this.refreshBudget(thread?.budget ?? null);
    if (!(await this.mayAnswerFor(reason.authorId, this.getMeta("requester") || null))) {
      await this.systemLine(budgetForbiddenMessage(language));
      // The tap shows the card answered: a fresh one for someone who may answer it.
      if (budget) await this.postBudgetCard(budget);
      return true;
    }
    // Neither the tap nor Myrel's line after it is news for the next turn, unless someone wrote in between.
    const seen = async (upTo: number) => {
      if (reason.seq === undefined || reason.seq !== Number(this.getMeta("last_seen_seq") ?? 0) + 1) return;
      this.setMeta("last_seen_seq", String(upTo));
      await project.updateThread(threadId, { seenSeq: upTo });
    };
    if (answer === "stop" || !budget) {
      if (answer === "stop") {
        this.setMeta("budget_declined", "1");
        this.setMeta("budget_asked_seq", String(reason.seq ?? 0));
        await project.updateThread(threadId, { needs: null });
        await seen(reason.seq ?? 0);
        return true;
      }
      // Budgets were turned off meanwhile: nothing holds the work back.
      this.setMeta("wake_other", "1");
      await this.markDirty();
      return true;
    }
    const raised = raisedBudget(budget, this.threadSpend(), answer);
    this.setMeta("budget", JSON.stringify(raised));
    this.deleteMeta("budget_declined");
    this.setMeta("budget_resume", JSON.stringify(raised));
    await project.updateThread(threadId, { budget: raised, status: "working", needs: null });
    const line = await project.sendMessage({ threadId, authorKind: "system", authorId: SYSTEM_ID, body: budgetRaisedMessage(raised, language) });
    if (line.seq === (reason.seq ?? 0) + 1) await seen(line.seq);
    this.setMeta("wake_other", "1");
    await this.markDirty();
    return true;
  }

  /**
   * Sets the thread's own budget from its statistics (null: the project's again), for the person it
   * works for or a project owner or admin. Returns why it could not, or null. Callable over RPC.
   */
  async setOwnBudget(userId: string, budget: UsageBudget | null): Promise<string | null> {
    const { projectId, threadId } = this.ids();
    if (!(await projectBudgets(this.env, projectId)).thread) return "This project has thread budgets off.";
    const requester = this.getMeta("requester") || this.getMeta("start_actor") || null;
    if (!(await this.mayAnswerFor(userId, requester))) return "Only the person the thread works for, or a project owner or admin, can change its budget.";
    const project = await getAgentByName(this.env.PROJECT_AGENT, projectId);
    await project.updateThread(threadId, { budget });
    await this.refreshBudget(budget);
    return null;
  }

  /** Why a running cloud turn must stop now (its plan's limits, counting the turn so far), or null. */
  private async overLimit(row: TaskRow): Promise<string | null> {
    const check = await canUseSandbox(this.env, this.ids().projectId, this.turnUse(row), row.id).catch((err) => {
      console.error("sandbox limit check", err);
      return { ok: true } as const;
    });
    return check.ok ? null : check.reason;
  }

  /** What a running cloud turn used so far (see RunningTurn). */
  private turnUse(row: TaskRow): RunningTurn {
    const spec = JSON.parse(row.spec) as StoredSpec;
    const progress = JSON.parse(row.progress) as TaskProgress;
    return {
      modelMicros: (spec.model && taskCostMicros(this.env, spec.model.id, progress.usage)) || 0,
      seconds: Math.max(0, Math.round((Date.now() - Date.parse(row.created_at)) / 1000)),
      unpricedCalls: this.unpricedCalls(row.id),
    };
  }

  private runningTask(): TaskRow | null {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE status = 'running' LIMIT 1`;
    return row ?? null;
  }

  /**
   * The given task, while it runs. Stop and the sandbox check name their task: looked up by id, they
   * act on that one even when another run is (still) marked running, rather than on whichever row
   * `runningTask` happens to return first.
   */
  private runningTaskById(taskId: string): TaskRow | null {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE id = ${taskId} AND status = 'running'`;
    return row ?? null;
  }

  /** The project's local folder on the computer the running task is on (the default one for a task from before). */
  private async runningWorkspace(): Promise<ProjectWorkspace | null> {
    const row = this.runningTask();
    const runnerId = row?.backend === "local" ? (JSON.parse(row.spec) as StoredSpec).runnerId : undefined;
    return getWorkspace(this.env, this.ids().projectId, { runnerId });
  }

  /**
   * The work this thread's cloud tasks saved: history and one folder or file, on the branch of
   * the latest sandbox task unless `ref` is given. Null when nothing was saved. Callable over RPC.
   */
  async readWorkspace(path = "", ref?: string): Promise<WorkspaceView | null> {
    const [row] = this.sql<TaskRow>`SELECT * FROM tasks WHERE backend = 'sandbox' ORDER BY created_at DESC LIMIT 1`;
    if (!row) return null;
    const branch = ref || workingBranch(JSON.parse(row.spec) as StoredSpec);
    return readWorkspace(this.env, this.ids().threadId, branch, path);
  }

  private taskRows(): TaskRow[] {
    return this.sql<TaskRow>`SELECT * FROM tasks ORDER BY created_at`;
  }

  private taskLog(taskId: string, limit = MAX_LOG_LINES): TerminalLine[] {
    return this.sql<LogRow>`SELECT stream, text, at, ms, tool, agent, compacted FROM task_log WHERE task_id = ${taskId} ORDER BY id DESC LIMIT ${limit}`
      .reverse()
      .map((r) => ({
        stream: r.stream,
        text: r.text,
        ...(r.at !== null && { at: r.at }),
        ...(r.ms !== null && { ms: r.ms }),
        ...(r.tool && { tool: true }),
        ...(r.agent && { agent: JSON.parse(r.agent) as LineAgent }),
        ...(r.compacted && { compacted: JSON.parse(r.compacted) as LineCompaction }),
      }));
  }

  private toTask(row: TaskRow): Task {
    const spec = JSON.parse(row.spec) as StoredSpec;
    return {
      id: row.id,
      threadId: this.getMeta("thread_id") ?? "",
      title: spec.title,
      harness: spec.harness,
      backend: row.backend,
      status: row.status,
      prUrl: row.pr_url,
      summary: row.summary,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      ...(row.checkpoint && row.checkpoint_owner && {
        checkpoint: { ownerId: row.checkpoint_owner, restoredAt: row.restored_at, undo: !!row.restore_undo },
      }),
    };
  }

  /**
   * Threads that ran tasks on a person's computer before tasks were unified
   * kept them in an older `tasks` table. Moves them into the current one.
   */
  /** Terminal lines got their time, duration, tool flag, subagent and compaction later; older threads gain the columns. */
  private migrateLogTimes() {
    const columns = new Set(this.sql<{ name: string }>`PRAGMA table_info(task_log)`.map((c) => c.name));
    if (!columns.has("at")) this.sql`ALTER TABLE task_log ADD COLUMN at INTEGER`;
    if (!columns.has("ms")) this.sql`ALTER TABLE task_log ADD COLUMN ms INTEGER`;
    if (!columns.has("tool")) this.sql`ALTER TABLE task_log ADD COLUMN tool INTEGER`;
    if (!columns.has("agent")) this.sql`ALTER TABLE task_log ADD COLUMN agent TEXT`;
    if (!columns.has("compacted")) this.sql`ALTER TABLE task_log ADD COLUMN compacted TEXT`;
  }

  private migrateLocalTasks() {
    const columns = this.sql<{ name: string }>`PRAGMA table_info(tasks)`;
    if (!columns.some((c) => c.name === "runner_id")) return;
    type OldRow = { id: string; runner_id: string; prompt: string; status: TaskStatus; result: string | null; created_at: string; seen: number };
    const old = this.sql<OldRow>`SELECT * FROM tasks`;
    this.sql`DROP TABLE tasks`;
    this.sql`CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      spec TEXT NOT NULL,
      backend TEXT NOT NULL,
      status TEXT NOT NULL,
      progress TEXT NOT NULL,
      summary TEXT,
      pr_url TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL,
      finished_at TEXT,
      reported INTEGER NOT NULL DEFAULT 0
    )`;
    for (const t of old) {
      const title = t.prompt.split("\n")[0]!.slice(0, 80) || "Task";
      const spec = { taskId: t.id, title, prompt: t.prompt, harness: "cli", runnerId: t.runner_id, openPr: false, timeoutSec: 1800 };
      const finished = t.status === "running" ? null : { ok: t.status === "done" };
      const progress = [...LOCAL_PHASES, ...(finished ? [{ type: "done" as const, ...finished }] : [])].reduce(reduceTask, {
        ...emptyProgress(),
        lastText: t.result,
      });
      this.sql`INSERT INTO tasks (id, spec, backend, status, progress, summary, created_at, reported)
        VALUES (${t.id}, ${JSON.stringify(spec)}, ${"local"}, ${t.status}, ${JSON.stringify(progress)}, ${t.result},
          ${t.created_at}, ${t.seen})`;
    }
  }

  private getMeta(key: string): string | null {
    const [row] = this.sql<{ value: string }>`SELECT value FROM meta WHERE key = ${key}`;
    return row?.value ?? null;
  }

  private deleteMeta(key: string) {
    this.sql`DELETE FROM meta WHERE key = ${key}`;
  }

  private setMeta(key: string, value: string) {
    this.sql`INSERT INTO meta (key, value) VALUES (${key}, ${value})
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
  }
}

/**
 * A compaction line's text in English, for clients that do not know `compacted` and show the text
 * (newer ones word it in the person's language).
 */
export function compactionText(c: LineCompaction): string {
  if (!c.tokens) return "Context compacted";
  const size = c.tokens >= 1000 ? `${Math.round(c.tokens / 1000)}k` : String(c.tokens);
  return `Context compacted from ${size} tokens`;
}

/** A short result message for a task the agent did not report on itself, in the task's language. */
function taskReport(title: string, row: TaskRow, log: TerminalLine[]): string {
  const tr = row.language.toLowerCase().startsWith("tr");
  const outcome =
    row.status === "done"
      ? tr ? "tamamlandı" : "finished"
      : row.status === "cancelled"
        ? tr ? "durduruldu" : "was cancelled"
        : tr ? "başarısız oldu" : "failed";
  const parts = [tr ? `"${title}" görevi ${outcome}.` : `The task "${title}" ${outcome}.`];
  if (row.summary) parts.push(row.summary);
  if (row.pr_url) parts.push(row.pr_url);
  const tail = log.map((l) => l.text).join("\n").trim();
  if (tail) parts.push(`${tr ? "Son çıktı" : "Last output"}:\n\n\`\`\`\n${tail.slice(-3000)}\n\`\`\``);
  return parts.join("\n\n");
}

/** Whether the person is (still) a member of the project. */
async function isMember(env: Env, projectId: string, userId: string): Promise<boolean> {
  return Boolean(
    await env.DB.prepare("SELECT 1 AS y FROM project_members WHERE project_id = ? AND user_id = ?").bind(projectId, userId).first(),
  );
}


/** A connector's question waiting on (or answered from) its card in the running turn (thread meta connector_inputs). */
type ConnectorInputRequest = {
  id: string;
  messageId?: string;
  mode: "form" | "url";
  fields: InputField[];
  answer?: InputResult;
};

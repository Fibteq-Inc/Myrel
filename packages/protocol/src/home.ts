import { z } from "zod";
import { Decision } from "./decision";
import { MAX_ATTACHMENTS } from "./knowledge";
import { Attachment, MessageId, MessageStats, ProjectId, PullRequest, ThreadId, ThreadNeeds, Timestamp } from "./models";
import { FilePath } from "./paths";
import { CliAccountId, RunnerId } from "./runner";
import { CoordinatorCli } from "./settings";

/**
 * The home coordinator: one per person, on the home page, over every project they are a member of.
 * It reads how the projects are doing and answers; work it hands to a project goes there only as the
 * person's own message, after they tap Send on its forward card. It never opens threads or answers
 * cards itself. A message the person tags with @project (or @project › thread) skips it: it goes straight
 * to that project's chat or thread as theirs, and the first answer there comes back to the home chat.
 * Such a message (and a sent forward card) carries a status card, HomeTrack, that follows it there.
 */

/** At most this long, a person's message to the home coordinator. */
export const MAX_HOME_MESSAGE = 4000;
/** At most this long, the text of a forward card (what goes to the project's chat). */
export const MAX_FORWARD_TEXT = 8000;
/** The author of the person's own messages on the home chat's strip (a home chat has one person). */
export const HOME_ME = "me";

/**
 * A thread a message sent from home led to, as its status card shows it. how: tagged (the person picked
 * it), started (the project's coordinator opened it on the message), forwarded (the coordinator passed
 * the message on to it). state: as a LiveThread's, plus done (finished, or resolved).
 */
export const HomeTrackThread = z.object({
  id: ThreadId,
  title: z.string(),
  how: z.enum(["tagged", "started", "forwarded"]),
  state: z.enum(["working", "queued", "waiting", "failed", "done"]),
  needs: ThreadNeeds.nullable(),
  /** Its cards still waiting for people. */
  cards: z.number().int().nonnegative(),
  /** The step its plan is on, and how far the plan is ("2/5"), while it works. */
  step: z.string().nullable(),
  progress: z.string().nullable(),
  /** The newest pull request it has, if any. */
  pullRequest: z.number().int().positive().nullable(),
});
export type HomeTrackThread = z.infer<typeof HomeTrackThread>;

/**
 * Where a message sent from home is in its project, read from the project each time the home chat is
 * asked for while it can still change. coordinator: for a message to the project chat, whether its
 * coordinator is still to take it (queued), at it (working) or done; a message to a thread is done.
 * final: nothing more is followed (its threads finished, it was answered, or a day went by).
 */
export const HomeTrack = z.object({
  coordinator: z.enum(["queued", "working", "done"]),
  threads: z.array(HomeTrackThread),
  final: z.boolean(),
});
export type HomeTrack = z.infer<typeof HomeTrack>;

/**
 * A forward card: work the home coordinator suggests sending to one project's chat. proposed: waiting
 * for the person. sent: their message is in the project chat (messageId). dismissed: they let it go.
 */
export const HomeForward = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  text: z.string().min(1).max(MAX_FORWARD_TEXT),
  status: z.enum(["proposed", "sent", "dismissed"]),
  /** sent: the person's message it became in the project chat. */
  messageId: MessageId.optional(),
  /** sent: where that message is in the project. */
  track: HomeTrack.optional(),
});
export type HomeForward = z.infer<typeof HomeForward>;

/**
 * Where a person's tagged message went: a project's chat, or one of its threads. messageId: their
 * message there, once it is written.
 */
export const HomeMention = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  threadId: ThreadId.nullable(),
  threadTitle: z.string().nullable(),
  messageId: MessageId.optional(),
  /** Where that message is in the project. */
  track: HomeTrack.optional(),
});
export type HomeMention = z.infer<typeof HomeMention>;

/**
 * An answer in a project to a message sent from home (a tagged message or a forward card), copied into
 * the home chat: the coordinator's in the project chat, or the thread agent's in a thread.
 */
export const HomeRelay = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  threadId: ThreadId.nullable(),
  threadTitle: z.string().nullable(),
  messageId: MessageId,
  /** The person's message in the project it answers (HomeMention/HomeForward messageId), whose status card then shows it. */
  sentId: MessageId.optional(),
});
export type HomeRelay = z.infer<typeof HomeRelay>;

/**
 * A person's message to the home chat; with `mention`, to that project's chat or thread instead of the
 * home coordinator. `attachments` are paths of files already uploaded to the tagged project; only a
 * tagged message carries them, and with them the text may be empty.
 */
export const HomePost = z
  .object({
    body: z.string().trim().max(MAX_HOME_MESSAGE),
    mention: z.object({ projectId: ProjectId, threadId: ThreadId.optional() }).optional(),
    attachments: z.array(FilePath).max(MAX_ATTACHMENTS).default([]),
  })
  .refine((p) => p.attachments.length === 0 || p.mention, "Files go to a project: tag one")
  .refine((p) => p.body.length > 0 || p.attachments.length > 0, "Write something or attach a file");
export type HomePost = z.infer<typeof HomePost>;

/** A thread named in a morning summary. */
export const HomeSummaryThread = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  threadId: ThreadId.nullable(),
  title: z.string(),
});
export type HomeSummaryThread = z.infer<typeof HomeSummaryThread>;

/**
 * A morning summary (HomeSettings.summary), put together from the projects and notifications without a
 * model, so the apps word it in the person's language: what waits for them, what finished or failed in
 * the last day, and how many threads are at work.
 */
export const HomeSummary = z.object({
  waiting: z.array(HomeSummaryThread),
  finished: z.array(HomeSummaryThread),
  failed: z.array(HomeSummaryThread),
  working: z.number().int().nonnegative(),
});
export type HomeSummary = z.infer<typeof HomeSummary>;

export const HomeMessage = z.object({
  id: MessageId,
  /** Its place in the home chat (for the strip and search, which page to it). Absent from older servers. */
  seq: z.number().int().positive().optional(),
  authorKind: z.enum(["user", "agent", "system"]),
  body: z.string(),
  createdAt: Timestamp,
  /** Agent messages only: a forward card under the text. */
  forward: HomeForward.optional(),
  /** Agent messages only: model, time and tokens, as in a project. */
  stats: MessageStats.optional(),
  /** A morning summary instead of text (the body is then empty). */
  summary: HomeSummary.optional(),
  /** The person's messages only: tagged, so it went to this project's chat or thread rather than to the home coordinator. */
  mention: HomeMention.optional(),
  /** Tagged messages only: the files that went with it, in the tagged project's files. */
  attachments: z.array(Attachment).optional(),
  /** Agent messages only: an answer in a project, copied here (the body is its text). */
  relay: HomeRelay.optional(),
});
export type HomeMessage = z.infer<typeof HomeMessage>;

/**
 * Where the home coordinator's turn is. idle: nothing to answer. working: a turn runs. waiting: its
 * CLI's computer is offline and the person's question waits for it (no automatic switch to the
 * server's model). failed: the computer was there but the turn did not happen; `reason` says why.
 */
export const HomeTurnState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.literal("working") }),
  z.object({ state: z.literal("waiting"), computer: z.string(), since: Timestamp }),
  z.object({ state: z.literal("failed"), reason: z.string() }),
]);
export type HomeTurnState = z.infer<typeof HomeTurnState>;

/** The home chat as the apps get it: its newest messages, oldest first, and where its turn is. */
export const HomeChat = z.object({
  messages: z.array(HomeMessage),
  /** Older messages exist before the first one here. */
  hasEarlier: z.boolean(),
  turn: HomeTurnState,
});
export type HomeChat = z.infer<typeof HomeChat>;

/**
 * Which model the home coordinator works with. model: the server's open model. cli: a CLI on one of
 * the person's own computers, a fresh session each turn, without its own tools. While that computer is
 * offline the person's question waits for it.
 */
export const HomeAgentSettings = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("model") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    /** The computer's name; "" when the computer is gone. */
    computer: z.string(),
    cli: CoordinatorCli,
    model: z.string().nullable(),
    effort: z.string().nullable(),
    account: CliAccountId.nullable(),
  }),
]);
export type HomeAgentSettings = z.infer<typeof HomeAgentSettings>;

export const HomeAgentInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("model") }),
  z.object({
    mode: z.literal("cli"),
    runnerId: RunnerId,
    cli: CoordinatorCli,
    model: z.string().trim().min(1).max(200).nullable(),
    effort: z.string().trim().min(1).max(20).nullable(),
    account: CliAccountId.nullable(),
  }),
]);
export type HomeAgentInput = z.infer<typeof HomeAgentInput>;

/** The morning summary: off by default; when on, written at `hour` in `timezone` from a template, no model. */
export const HomeSummarySettings = z.object({
  enabled: z.boolean(),
  hour: z.number().int().min(0).max(23),
  timezone: z.string().min(1).max(64),
});
export type HomeSummarySettings = z.infer<typeof HomeSummarySettings>;

export const HomeSettings = z.object({
  agent: HomeAgentSettings,
  summary: HomeSummarySettings,
});
export type HomeSettings = z.infer<typeof HomeSettings>;

/** A card still waiting for an answer in one of the person's projects, for the home page. */
export const HomeCard = z.object({
  projectId: ProjectId,
  projectName: z.string(),
  /** null: a card in the project chat (the coordinator asking people). */
  threadId: ThreadId.nullable(),
  threadTitle: z.string().nullable(),
  messageId: MessageId,
  /** Which card in the message (DecisionPick.card). */
  card: z.number().int().nonnegative(),
  decision: Decision,
  /** How many questions the message asks, answered in turn (its decision blocks). */
  total: z.number().int().positive().default(1),
  /** The message's text without its cards: why the agent asks, commands included; cut at HOME_CARD_CONTEXT. */
  context: z.string().default(""),
  createdAt: Timestamp,
});
export type HomeCard = z.infer<typeof HomeCard>;

/** At most this many characters of a card's message text travel with it to the home page. */
export const HOME_CARD_CONTEXT = 1200;

/** A tap on a card from the home page: one of its options, sent as the person's pick in its project. */
export const HomeCardPick = z.object({
  projectId: ProjectId,
  messageId: MessageId,
  card: z.number().int().nonnegative().max(20),
  label: z.string().min(1).max(40),
});
export type HomeCardPick = z.infer<typeof HomeCardPick>;

/** Sending a forward card, perhaps to another of the person's projects and with the text changed. */
export const HomeForwardSend = z.object({
  projectId: ProjectId.optional(),
  text: z.string().trim().min(1).max(MAX_FORWARD_TEXT).optional(),
});
export type HomeForwardSend = z.infer<typeof HomeForwardSend>;

/** How many of a thread's newest messages its home preview carries. */
export const HOME_PEEK_MESSAGES = 6;
/** At most this many characters of each of those messages. */
export const HOME_PEEK_TEXT = 800;

/** One of a thread's newest messages, as its home preview shows it (cards and plan notes left out). */
export const HomePeekMessage = z.object({
  id: MessageId,
  authorKind: z.enum(["user", "agent", "system"]),
  /** A person's name; null for Myrel (agents and system lines). */
  author: z.string().nullable(),
  /** Markdown, cut at HOME_PEEK_TEXT. */
  text: z.string(),
  createdAt: Timestamp,
});
export type HomePeekMessage = z.infer<typeof HomePeekMessage>;

/**
 * One thread as the home page previews it, read from its project when the person rests on its row or
 * opens its quick window. state: as a LiveThread's, plus idle (open, nobody's turn) and done (resolved).
 */
export const HomeThreadPeek = z.object({
  projectId: ProjectId,
  threadId: ThreadId,
  title: z.string(),
  state: z.enum(["working", "queued", "waiting", "failed", "idle", "done"]),
  needs: ThreadNeeds.nullable(),
  /** The agent's plan: its steps, top-level and nested. */
  plan: z
    .object({
      title: z.string(),
      steps: z.array(z.object({ state: z.enum(["done", "active", "todo", "skipped", "failed"]), text: z.string(), depth: z.number().int() })),
    })
    .nullable(),
  /** Its newest messages, oldest first. */
  messages: z.array(HomePeekMessage),
  /** Its cards still waiting for people, oldest first. */
  cards: z.array(HomeCard),
  /** Its newest pull request, if any. */
  pullRequest: PullRequest.pick({ number: true, title: true, state: true, checks: true, url: true }).nullable(),
  updatedAt: Timestamp,
});
export type HomeThreadPeek = z.infer<typeof HomeThreadPeek>;

/** The person's message to one thread, written from its quick window on the home page. */
export const HomeThreadPost = z.object({ body: z.string().trim().min(1).max(MAX_HOME_MESSAGE) });
export type HomeThreadPost = z.infer<typeof HomeThreadPost>;

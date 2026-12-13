import { createDb, schema } from "@myrel/db";
import {
  type Attachment,
  CLI_NAMES,
  type CliUsage,
  buildOutline,
  railEntries,
  HOME_ME,
  type ConversationOutline,
  type ConversationSearch,
  createId,
  type HomeChat,
  type HomeForward,
  type HomeForwardSend,
  type HomeMention,
  type HomeMessage,
  type HomePost,
  type HomeRelay,
  type HomeSummary,
  type HomeTrack,
  type HomeTurnState,
  MAX_TASK_TEXT,
  type MessageStats,
  type Project,
  RANGE_CONTEXT,
  RANGE_PAGE_SIZE,
  SEARCH_MAX_HITS,
  searchMessages,
} from "@myrel/protocol";
import { Agent, getAgentByName } from "agents";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { reportError } from "../errors";
import { canUseHome } from "../extensions";
import { instanceKey } from "../keys";
import { createProvider, handleMcp, runLoop, serverProviderId, type Tool } from "../llm";
import { CliMeter } from "../coordinator-cli";
import { homeSummarySettings, homeTarget, type HomeCliTarget } from "../home/settings";
import { HOME_CLI_NOTE, HOME_HISTORY, HOME_NOTIFICATIONS, HOME_SYSTEM, type HomeNotification, homePrompt } from "../home/prompt";
import { HOME_ANSWER_TOOLS, type HomeHost, homeTools } from "../home/tools";
import { morningSummary } from "../home/summary";
import { memberProjects, findMembership } from "../routes/projects";
import { homeAgentName, inHomeScope, parseHomeAgentName } from "../home/scope";
import { homeUsageId, meteredForTurn, TurnMeter } from "../usage";
import { hashAgentToken, newAgentToken, sameHash } from "./harness-agent";

/** What a home coordinator says to a project outside its scope (or one the person is not in). */
const OUT_OF_SCOPE = "That project is not among the projects this home chat covers.";

/** How long a CLI turn of the home coordinator may take before it counts as failed (as the project coordinator's). */
const HOME_CLI_TURN_MS = 150_000;
/** How often a question waiting for the person's computer looks whether it is back. */
const COMPUTER_CHECK_SEC = 60;
/** A question waits this long for an offline computer, then the turn shows as failed (with Retry). */
const COMPUTER_WAIT_MS = 24 * 60 * 60 * 1000;
/** Home chat messages the apps get at once. */
const HOME_PAGE = 40;
/** A sent message's status card is followed in its project this long at most (the project keeps its links a day). */
const TRACK_MS = 26 * 60 * 60 * 1000;

type MessageRow = {
  seq: number;
  id: string;
  author_kind: HomeMessage["authorKind"];
  body: string;
  forward: string | null;
  stats: string | null;
  /** JSON HomeSummary, or null. */
  summary: string | null;
  /** JSON HomeMention, or null: the person's message went to a project rather than to the home coordinator. */
  mention: string | null;
  /** JSON HomeRelay, or null: an answer in a project, copied here. */
  relay: string | null;
  /** JSON Attachment[], or null: files that went with a tagged message. */
  attachments: string | null;
  created_at: string;
};

type CliEnd = { ok: boolean; result: string; timedOut?: boolean };
type CliTurn = { hash: string; tools: Tool[]; meter: CliMeter; finish: (end: CliEnd) => void };

/** Keys in the object's own storage. */
const TURN_KEY = "turn";
/** The newest person's message a turn answered. */
const ANSWERED_KEY = "answered";
/** The next turn uses the server's model once, because the person asked for it while their computer was away. */
const SERVER_ONCE_KEY = "server_once";
/** The local date the last morning summary was written for. */
const SUMMARY_DAY_KEY = "summary_day";

/**
 * One instance per person and org switcher scope (named by home/scope.ts homeAgentName): their home
 * coordinator over their own projects, or over one organization's. It keeps the home chat in its
 * own SQLite and runs one turn at a time, through the agents SDK's queue. A turn reads the person's
 * projects from D1 and, on the model's request, from each project's own object; it writes only to the
 * home chat. What reaches a project is what the person tapped: a forward card or a card's option, both
 * checked here against their membership.
 */
export class HomeAgent extends Agent<Env> {
  static override options = { sendIdentityOnConnect: false };

  private readonly cliTurns = new Map<string, CliTurn>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      author_kind TEXT NOT NULL,
      body TEXT NOT NULL,
      forward TEXT,
      stats TEXT,
      summary TEXT,
      created_at TEXT NOT NULL
    )`;
    // Columns added after the first version; a table made by it gets them here.
    const columns = new Set(this.sql<{ name: string }>`PRAGMA table_info(messages)`.map((c) => c.name));
    if (!columns.has("mention")) this.sql`ALTER TABLE messages ADD COLUMN mention TEXT`;
    if (!columns.has("relay")) this.sql`ALTER TABLE messages ADD COLUMN relay TEXT`;
    if (!columns.has("attachments")) this.sql`ALTER TABLE messages ADD COLUMN attachments TEXT`;
  }

  /** Nobody connects over WebSocket: the apps use the HTTP routes (routes/home.ts). */
  override shouldSendProtocolMessages(): boolean {
    return false;
  }

  private get userId(): string {
    return parseHomeAgentName(this.name).userId;
  }

  /** The organization whose projects this one covers; null for the person's own projects. */
  private get organizationId(): string | null {
    return parseHomeAgentName(this.name).organizationId;
  }

  /** The person's projects in this one's scope. */
  private async scopedProjects(): Promise<Project[]> {
    return (await memberProjects(this.env, this.userId)).filter((p) => inHomeScope(p, this.organizationId));
  }

  /** The person's project, when it is in this one's scope. */
  private async scopedProject(projectId: string): Promise<Project | null> {
    const project = await findMembership(this.env, projectId, this.userId);
    return project && inHomeScope(project, this.organizationId) ? project : null;
  }

  // ---- The chat --------------------------------------------------------------

  /** The newest messages (before `beforeSeq` when paging back), oldest first, and where the turn is. Callable over RPC. */
  chat(beforeSeq?: number, sinceSeq?: number): HomeChat & { firstSeq: number | null } {
    let limit = HOME_PAGE;
    // `since`: everything from that message on (a few before it too), for a jump to an older message.
    if (sinceSeq !== undefined) {
      const before = beforeSeq ?? Number.MAX_SAFE_INTEGER;
      const [above] = this.sql<{ seq: number }>`SELECT seq FROM messages WHERE seq < ${sinceSeq} ORDER BY seq DESC LIMIT 1 OFFSET ${RANGE_CONTEXT - 1}`;
      const [row] = this.sql<{ n: number }>`SELECT COUNT(*) AS n FROM messages WHERE seq >= ${above?.seq ?? 1} AND seq < ${before}`;
      limit = Math.min(RANGE_PAGE_SIZE, Math.max(limit, row?.n ?? 0));
    }
    const rows =
      beforeSeq === undefined
        ? this.sql<MessageRow>`SELECT * FROM messages ORDER BY seq DESC LIMIT ${limit + 1}`
        : this.sql<MessageRow>`SELECT * FROM messages WHERE seq < ${beforeSeq} ORDER BY seq DESC LIMIT ${limit + 1}`;
    const hasEarlier = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    return { messages: page.map(toMessage), hasEarlier, turn: this.turnState(), firstSeq: page[0]?.seq ?? null };
  }

  /**
   * As chat, with the status cards of the person's messages sent to projects (tagged ones and sent
   * forward cards) brought up to date from those projects while they can still change. The last status
   * is kept, so a final one, or one past TRACK_MS, is not asked for again. Callable over RPC.
   */
  async chatTracked(beforeSeq?: number, sinceSeq?: number): Promise<HomeChat & { firstSeq: number | null }> {
    const chat = this.chat(beforeSeq, sinceSeq);
    const now = Date.now();
    const due = new Map<string, { message: HomeMessage; sentId: string }[]>();
    for (const message of chat.messages) {
      const sent = message.mention ?? (message.forward?.status === "sent" ? message.forward : null);
      if (!sent?.messageId || sent.track?.final || now - Date.parse(message.createdAt) > TRACK_MS) continue;
      const list = due.get(sent.projectId) ?? [];
      list.push({ message, sentId: sent.messageId });
      due.set(sent.projectId, list);
    }
    await Promise.all(
      [...due].map(async ([projectId, list]) => {
        let tracks: Record<string, HomeTrack>;
        try {
          const agent = await getAgentByName(this.env.PROJECT_AGENT, projectId);
          tracks = await agent.homeTracks(this.userId, list.map((l) => l.sentId));
        } catch (err) {
          // A project that cannot answer leaves its cards as they were.
          reportError(this.env, "agent", "home track", err);
          return;
        }
        for (const { message, sentId } of list) {
          const track = tracks[sentId];
          // Unchanged since the last ask: nothing to write.
          if (!track || JSON.stringify(track) === JSON.stringify((message.mention ?? message.forward)?.track)) continue;
          if (message.mention) {
            message.mention = { ...message.mention, track };
            this.sql`UPDATE messages SET mention = ${JSON.stringify(message.mention)} WHERE id = ${message.id}`;
          } else if (message.forward) {
            message.forward = { ...message.forward, track };
            this.setForward(message.id, message.forward);
          }
        }
      }),
    );
    return chat;
  }

  /** The home chat's messages as the strip and search read them, oldest first; bodies cut at `cut` characters. */
  private findable(cut?: number) {
    type Row = { id: string; seq: number; author_kind: string; body: string; length: number; created_at: string; relay: string | null };
    const rows = cut
      ? this.sql<Row>`SELECT id, seq, author_kind, substr(body, 1, ${cut}) AS body, length(body) AS length, created_at, relay FROM messages ORDER BY seq`
      : this.sql<Row>`SELECT id, seq, author_kind, body, length(body) AS length, created_at, relay FROM messages ORDER BY seq`;
    return rows.map((r) => ({
      id: r.id,
      seq: r.seq,
      authorKind: r.author_kind,
      authorId: r.author_kind === "user" ? HOME_ME : "home",
      body: r.body,
      length: r.length,
      createdAt: r.created_at,
      relay: r.relay !== null,
    }));
  }

  /** The strip beside the home chat: the person's messages. Callable over RPC. */
  outline(): ConversationOutline {
    const messages = this.findable(1200);
    // Only the part the strip draws goes out: a long chat would send thousands of points.
    const { entries, older } = railEntries(buildOutline(messages, new Map(messages.map((m) => [m.id, m.length]))));
    return { entries, lastSeq: messages.at(-1)?.seq ?? 0, older };
  }

  /**
   * The home chat's messages where `query` occurs. A project's answer copied here shows inside the
   * status card of the message it answers, not on its own, so it is left out. Callable over RPC.
   */
  search(query: string): ConversationSearch {
    const messages = this.findable();
    const hits = searchMessages(
      messages.filter((m) => !m.relay),
      query,
    );
    return { hits: hits.slice(-SEARCH_MAX_HITS), truncated: hits.length > SEARCH_MAX_HITS, lastSeq: messages.at(-1)?.seq ?? 0 };
  }

  /**
   * A person's message to their home coordinator; a turn answers it. Tagged with a project (and maybe a
   * thread), it goes there instead, as theirs, after a membership check; no turn. Callable over RPC.
   */
  async post(input: HomePost): Promise<{ ok: true; chat: HomeChat } | { ok: false; error: string }> {
    const { body, mention, attachments } = input;
    if (mention) {
      const project = await this.scopedProject(mention.projectId);
      if (!project) return { ok: false, error: OUT_OF_SCOPE };
      const agent = await getAgentByName(this.env.PROJECT_AGENT, mention.projectId);
      const sent = await agent.postFromHome(this.userId, body, mention.threadId ?? null, attachments);
      if ("error" in sent) return { ok: false, error: sent.error };
      this.insert({
        authorKind: "user",
        body,
        mention: { projectId: project.id, projectName: project.name, threadId: mention.threadId ?? null, threadTitle: sent.threadTitle, messageId: sent.message.id },
        attachments: sent.message.attachments,
      });
      return { ok: true, chat: this.chat() };
    }
    const state = this.turnState();
    this.insert({ authorKind: "user", body });
    // A failed turn is not repeated by itself; a new message is a new try. A waiting one keeps waiting.
    if (state.state === "failed" || state.state === "idle") this.setTurn({ state: "working" });
    await this.queue("homeTurn", null);
    return { ok: true, chat: this.chat() };
  }

  /**
   * An answer in one of the person's projects to a message they sent from home: copied into the home
   * chat, while they are still a member. No turn answers it. Callable over RPC (ProjectAgent.answerHome).
   */
  async relayFromProject(input: Omit<HomeRelay, "projectName"> & { text: string }): Promise<void> {
    const project = await this.scopedProject(input.projectId);
    if (!project) return;
    const { text, ...relay } = input;
    this.insert({ authorKind: "agent", body: text, relay: { ...relay, projectName: project.name } });
  }

  /** Tries the failed or waiting turn again. Callable over RPC. */
  async retryTurn(): Promise<HomeChat> {
    if (this.pending().length > 0) {
      this.setTurn({ state: "working" });
      await this.queue("homeTurn", null);
    }
    return this.chat();
  }

  /** The person asked, while their computer is away, that the server's model answer this once. Callable over RPC. */
  async askServer(): Promise<HomeChat> {
    if (this.pending().length > 0) {
      this.ctx.storage.kv.put(SERVER_ONCE_KEY, true);
      this.setTurn({ state: "working" });
      await this.queue("homeTurn", null);
    }
    return this.chat();
  }

  /**
   * Sends a forward card's text to the project, as the person's message there, maybe to another of
   * their projects and with the text changed. Callable over RPC.
   */
  async sendForward(messageId: string, input: HomeForwardSend): Promise<{ ok: true; chat: HomeChat } | { ok: false; error: string }> {
    const [row] = this.sql<MessageRow>`SELECT * FROM messages WHERE id = ${messageId}`;
    const forward = row?.forward ? (JSON.parse(row.forward) as HomeForward) : null;
    if (!forward) return { ok: false, error: "That card is gone." };
    if (forward.status !== "proposed") return { ok: false, error: forward.status === "sent" ? "It was sent already." : "It was dismissed." };
    const projectId = input.projectId ?? forward.projectId;
    const project = await this.scopedProject(projectId);
    if (!project) return { ok: false, error: OUT_OF_SCOPE };
    const text = input.text ?? forward.text;
    // Marked first, so a second tap while the project writes cannot send it twice.
    this.setForward(messageId, { ...forward, projectId, projectName: project.name, text, status: "sent" });
    try {
      const agent = await getAgentByName(this.env.PROJECT_AGENT, projectId);
      const sent = await agent.forwardFromHome(this.userId, text);
      this.setForward(messageId, { ...forward, projectId, projectName: project.name, text, status: "sent", messageId: sent.id });
    } catch (err) {
      this.setForward(messageId, forward);
      throw err;
    }
    return { ok: true, chat: this.chat() };
  }

  /** The person let a forward card go. Callable over RPC. */
  dismissForward(messageId: string): HomeChat {
    const [row] = this.sql<MessageRow>`SELECT * FROM messages WHERE id = ${messageId}`;
    const forward = row?.forward ? (JSON.parse(row.forward) as HomeForward) : null;
    if (forward?.status === "proposed") this.setForward(messageId, { ...forward, status: "dismissed" });
    return this.chat();
  }

  private setForward(messageId: string, forward: HomeForward) {
    this.sql`UPDATE messages SET forward = ${JSON.stringify(forward)} WHERE id = ${messageId}`;
  }

  private insert(input: {
    authorKind: HomeMessage["authorKind"];
    body: string;
    forward?: HomeForward;
    stats?: MessageStats;
    summary?: HomeSummary;
    mention?: HomeMention;
    relay?: HomeRelay;
    attachments?: Attachment[];
  }): void {
    const id = createId("message");
    const createdAt = new Date().toISOString();
    const json = (value: object | undefined) => (value ? JSON.stringify(value) : null);
    this.sql`INSERT INTO messages (id, author_kind, body, forward, stats, summary, mention, relay, attachments, created_at)
      VALUES (${id}, ${input.authorKind}, ${input.body}, ${json(input.forward)}, ${json(input.stats)}, ${json(input.summary)},
        ${json(input.mention)}, ${json(input.relay)}, ${input.attachments?.length ? JSON.stringify(input.attachments) : null}, ${createdAt})`;
  }

  private turnState(): HomeTurnState {
    return (this.ctx.storage.kv.get<HomeTurnState>(TURN_KEY) as HomeTurnState | undefined) ?? { state: "idle" };
  }

  private setTurn(state: HomeTurnState) {
    this.ctx.storage.kv.put(TURN_KEY, state);
  }

  /** The person's messages to the home coordinator no turn has answered yet (not those sent to a project). */
  private pending(): MessageRow[] {
    const answered = (this.ctx.storage.kv.get<number>(ANSWERED_KEY) as number | undefined) ?? 0;
    return this.sql<MessageRow>`SELECT * FROM messages WHERE author_kind = 'user' AND mention IS NULL AND seq > ${answered} ORDER BY seq`;
  }

  // ---- Turns -----------------------------------------------------------------

  /** Queue callback: one turn over the person's unanswered messages. */
  async homeTurn(): Promise<void> {
    const pending = this.pending();
    if (pending.length === 0) {
      if (this.turnState().state === "working") this.setTurn({ state: "idle" });
      return;
    }
    const last = pending.at(-1)!.seq;
    const serverOnce = this.ctx.storage.kv.get<boolean>(SERVER_ONCE_KEY) === true;
    this.ctx.storage.kv.delete(SERVER_ONCE_KEY);
    const target = serverOnce ? ({ kind: "model" } as const) : await homeTarget(this.env, this.userId);
    if (target.kind === "offline") return this.waitForComputer(target.computer);
    if (target.kind === "unavailable") return this.setTurn({ state: "failed", reason: target.reason });

    this.setTurn({ state: "working" });
    try {
      const fresh = new Set(pending.map((m) => m.id));
      const done = target.kind === "cli" ? await this.cliTurn(target.target, fresh) : await this.serverTurn(fresh);
      if (done !== true) return this.setTurn({ state: "failed", reason: done });
      this.ctx.storage.kv.put(ANSWERED_KEY, last);
      this.setTurn({ state: "idle" });
    } catch (err) {
      this.ctx.waitUntil(reportError(this.env, "agent", "home coordinator turn", err));
      this.setTurn({ state: "failed", reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    // Messages written while it worked get their own turn.
    if (this.pending().length > 0) {
      this.setTurn({ state: "working" });
      await this.queue("homeTurn", null);
    }
  }

  /**
   * The person's computer is offline: their question waits for it rather than going to the server's
   * model (İsmail's choice). A check every minute looks whether it is back; after a day it gives up.
   */
  private async waitForComputer(computer: string) {
    const now = this.turnState();
    const since = now.state === "waiting" ? now.since : new Date().toISOString();
    if (Date.now() - Date.parse(since) > COMPUTER_WAIT_MS) {
      this.setTurn({ state: "failed", reason: `${computer} stayed offline for a day. Start myrel-runner on it, then try again.` });
      return;
    }
    this.setTurn({ state: "waiting", computer, since });
    await this.schedule(COMPUTER_CHECK_SEC, "computerCheck", null, { idempotent: true });
  }

  /** Scheduled while a question waits for the person's computer. */
  async computerCheck(): Promise<void> {
    if (this.turnState().state !== "waiting") return;
    await this.queue("homeTurn", null);
  }

  /** The turn's prompt input: the person's projects, latest notifications and the home chat. */
  private async turnContext(fresh: Set<string>) {
    const db = createDb(this.env.DB);
    const [person] = await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, this.userId));
    const projects = await this.scopedProjects();
    const notifications = await this.notifications(projects, null);
    const organization = this.organizationId
      ? await this.env.DB.prepare("SELECT name FROM organization WHERE id = ?").bind(this.organizationId).first<{ name: string }>()
      : null;
    const chat = this.sql<MessageRow>`SELECT * FROM (SELECT * FROM messages ORDER BY seq DESC LIMIT ${HOME_HISTORY}) ORDER BY seq`.map(toMessage);
    const prompt = homePrompt({ personName: person?.name ?? "The person", now: new Date(), projects, notifications, chat, fresh, organization: organization?.name ?? null });
    return { projects, prompt: prompt.length > MAX_TASK_TEXT ? prompt.slice(prompt.length - MAX_TASK_TEXT) : prompt };
  }

  private async notifications(projects: Project[], since: string | null): Promise<HomeNotification[]> {
    const ids = projects.map((p) => p.id);
    if (ids.length === 0) return [];
    const { notifications: n } = schema;
    const rows = await createDb(this.env.DB)
      .select()
      .from(n)
      .where(and(eq(n.userId, this.userId), inArray(n.projectId, ids.slice(0, 90)), ...(since ? [gte(n.createdAt, new Date(since))] : [])))
      .orderBy(desc(n.createdAt))
      .limit(HOME_NOTIFICATIONS);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    return rows.map((r) => ({
      projectId: r.projectId,
      projectName: names.get(r.projectId) ?? "",
      threadId: r.threadId,
      kind: r.kind,
      title: r.title,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      read: r.readAt !== null,
    }));
  }

  /** The tools for one turn; `meter` hands each answer its usage so far. */
  private host(projects: Project[], meter: { take(): MessageStats | null }, answered: { n: number }): HomeHost {
    const member = new Set(projects.map((p) => p.id));
    return {
      projects: () => projects,
      view: async (projectId) => {
        if (!member.has(projectId)) return null;
        return (await getAgentByName(this.env.PROJECT_AGENT, projectId)).homeView();
      },
      thread: async (projectId, threadId) => {
        if (!member.has(projectId)) return null;
        return (await getAgentByName(this.env.PROJECT_AGENT, projectId)).homeThread(threadId);
      },
      notifications: (since) => this.notifications(projects, since),
      reply: (text) => {
        answered.n++;
        this.insert({ authorKind: "agent", body: text, stats: meter.take() ?? undefined });
      },
      forward: (project, text) => {
        answered.n++;
        this.insert({
          authorKind: "agent",
          body: "",
          forward: { projectId: project.id, projectName: project.name, text, status: "proposed" },
          stats: meter.take() ?? undefined,
        });
      },
    };
  }

  /** A turn with the server's open model. True when it answered; otherwise why not. */
  private async serverTurn(fresh: Set<string>): Promise<true | string> {
    const allowed = await canUseHome(this.env, this.userId);
    if (!allowed.ok) return allowed.reason;
    const provider = createProvider(this.env, undefined, { apiKey: (await instanceKey(this.env, serverProviderId(this.env))) ?? undefined });
    if (!provider.ok) return provider.reason;
    const { projects, prompt } = await this.turnContext(fresh);
    const meter = new TurnMeter(provider.provider.model);
    const answered = { n: 0 };
    const result = await runLoop({
      provider: meteredForTurn(provider.provider, this.env, { projectId: homeUsageId(this.name), threadId: null, userId: this.userId, agent: "home" }, meter),
      system: HOME_SYSTEM,
      prompt,
      tools: homeTools(this.host(projects, meter, answered)),
      maxSteps: 8,
      cacheKey: homeUsageId(this.name),
    });
    // A model that wrote its answer as plain text instead of calling reply still answered.
    if (answered.n === 0 && result.finalText.trim()) {
      this.insert({ authorKind: "agent", body: result.finalText.trim(), stats: meter.take() ?? undefined });
      answered.n++;
    }
    return answered.n > 0 ? true : "The model ended its turn without answering. Try again.";
  }

  /**
   * A turn with the person's CLI on their computer, without its own tools: the runner starts it and this
   * waits for it to end, as the project coordinator's CLI turn does. No switch to the server's model when
   * it fails: the turn shows as failed, with Retry.
   */
  private async cliTurn(target: HomeCliTarget, fresh: Set<string>): Promise<true | string> {
    const { projects, prompt } = await this.turnContext(fresh);
    const meter = new CliMeter(target.cli, target.computer);
    const answered = { n: 0 };
    const tools = homeTools(this.host(projects, meter, answered));
    const { token, hash } = await newAgentToken();
    const taskId = createId("task");
    let finish: (end: CliEnd) => void = () => {};
    const ended = new Promise<CliEnd>((resolve) => (finish = resolve));
    this.cliTurns.set(taskId, { hash, tools, meter, finish });
    const runner = await getAgentByName(this.env.RUNNER_AGENT, target.runnerId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const name = CLI_NAMES[target.cli];
    try {
      const started = await runner.startTask({
        taskId,
        projectId: homeUsageId(this.name),
        // Required by the protocol; the runner keeps no worktree or session for a coordinator turn.
        threadId: createId("thread"),
        folder: target.folder,
        cli: target.cli,
        prompt,
        // The runner takes only letters, digits, - and / in the path (RunnerTaskStart's mcpPath).
        agent: { mcpPath: `/api/home-mcp/${this.userId}${this.organizationId ? `/${this.organizationId}` : ""}`, token },
        coordinator: { system: `${HOME_SYSTEM}\n\n${HOME_CLI_NOTE}` },
        ...(target.model && { model: target.model }),
        ...(target.account && { account: target.account }),
      });
      if (!started.ok) return `${name} on ${target.computer} could not start: ${started.reason}`;
      const timeout = new Promise<CliEnd>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, result: "It took too long.", timedOut: true }), HOME_CLI_TURN_MS);
      });
      const end = await Promise.race([ended, timeout]);
      if (end.timedOut) await runner.cancelTask(taskId).catch(() => {});
      if (answered.n > 0) return true;
      const said = end.result.trim().split("\n")[0]?.slice(0, 300);
      if (end.timedOut) return `${name} on ${target.computer} took too long to answer.`;
      return `${name} on ${target.computer} ended without answering${said ? `: ${said}` : "."}`;
    } finally {
      clearTimeout(timer);
      this.cliTurns.delete(taskId);
    }
  }

  /** One MCP message from the home coordinator's CLI (POST /api/home-mcp/:userId[/:orgId]), for a running turn's token only. Callable over RPC. */
  async homeMcp(token: string, body: unknown): Promise<{ ok: false } | { ok: true; answer: object | null }> {
    const hash = await hashAgentToken(token);
    for (const turn of this.cliTurns.values()) {
      if (sameHash(turn.hash, hash)) return { ok: true, answer: await handleMcp(turn.tools, { name: "myrel", version: "1" }, body) };
    }
    return { ok: false };
  }

  /** The usage a CLI turn reported so far, from its runner. Callable over RPC. */
  cliUsage(taskId: string, usage: CliUsage): void {
    this.cliTurns.get(taskId)?.meter.update(usage);
  }

  /** A CLI turn ended on the computer (or its runner restarted). Callable over RPC. */
  cliDone(taskId: string, end: { ok: boolean; result: string }): void {
    this.cliTurns.get(taskId)?.finish(end);
  }

  // ---- Morning summary -------------------------------------------------------

  /** Turns the hourly look for the morning summary on or off, as the person's setting says. Callable over RPC. */
  async summaryChanged(): Promise<void> {
    const settings = await homeSummarySettings(this.env, this.userId);
    for (const s of this.getSchedules()) {
      if (s.callback === "summaryCheck") await this.cancelSchedule(s.id);
    }
    if (settings.enabled) await this.schedule("0 * * * *", "summaryCheck", null);
  }

  /**
   * Every hour while the summary is on: writes it once a day, at the person's hour in their time zone.
   * Only the person's own home coordinator keeps the schedule; it has each of their organizations'
   * write theirs too, in that one's chat, when the organization has projects.
   */
  async summaryCheck(): Promise<void> {
    const settings = await homeSummarySettings(this.env, this.userId);
    if (!settings.enabled) return;
    const local = localTime(new Date(), settings.timezone);
    if (local.hour !== settings.hour || this.ctx.storage.kv.get<string>(SUMMARY_DAY_KEY) === local.day) return;
    this.ctx.storage.kv.put(SUMMARY_DAY_KEY, local.day);
    if (this.organizationId) return;
    const { results: orgs } = await this.env.DB.prepare(
      `SELECT m.organization_id AS id FROM member m
       WHERE m.user_id = ? AND EXISTS (SELECT 1 FROM projects p WHERE p.organization_id = m.organization_id)`,
    )
      .bind(this.userId)
      .all<{ id: string }>();
    // Someone whose work is all in organizations gets no empty summary of their own projects.
    if (orgs.length === 0 || (await this.scopedProjects()).length > 0) await this.writeSummary();
    for (const { id } of orgs) {
      try {
        await (await getAgentByName(this.env.HOME_AGENT, homeAgentName(this.userId, id))).writeSummary();
      } catch (err) {
        this.ctx.waitUntil(reportError(this.env, "agent", "home summary", err));
      }
    }
  }

  /** Writes the morning summary now (also when the person asks for it from Settings). Callable over RPC. */
  async writeSummary(): Promise<HomeChat> {
    const projects = await this.scopedProjects();
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const summary = morningSummary(projects, await this.notifications(projects, since));
    this.insert({ authorKind: "agent", body: "", summary });
    return this.chat();
  }
}

function toMessage(r: MessageRow): HomeMessage {
  return {
    id: r.id,
    seq: r.seq,
    authorKind: r.author_kind,
    body: r.body,
    createdAt: r.created_at,
    ...(r.forward && { forward: JSON.parse(r.forward) as HomeForward }),
    ...(r.stats && { stats: JSON.parse(r.stats) as MessageStats }),
    ...(r.summary && { summary: JSON.parse(r.summary) as HomeSummary }),
    ...(r.mention && { mention: JSON.parse(r.mention) as HomeMention }),
    ...(r.relay && { relay: JSON.parse(r.relay) as HomeRelay }),
    ...(r.attachments && { attachments: JSON.parse(r.attachments) as Attachment[] }),
  };
}

/** The hour and the date in a time zone; an unknown zone counts as UTC. */
export function localTime(at: Date, timezone: string): { hour: number; day: string } {
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { hour: Number(get("hour")), day: `${get("year")}-${get("month")}-${get("day")}` };
}

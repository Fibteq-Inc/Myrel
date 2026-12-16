import { useT } from "@myrel/i18n/react";
import { type FindableMessage, HOME_ME, type HomeChat, MAX_ATTACHMENTS, type ProjectFile, type HomeForward, type HomeMessage, type HomeSummary, type HomeSummaryThread, type HomeTrack, type HomeTrackThread, MAX_FORWARD_TEXT, MAX_HOME_MESSAGE, type Project } from "@myrel/protocol";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  awaitingHomeAnswer,
  cardsStillWaiting,
  followingHomeTracks,
  HOME_TRACK_POLL,
  homeActivity,
  homeAnswerFor,
  homeAnswers,
  homeCardGroups,
  type HomeCardGroup,
  homePlace,
  mergeHomePage,
  prependHomePage,
  type LiveThreadRow,
  matchProjects,
  recentThreads,
  typedTag,
  waitingCardsKey,
  withoutTag,
} from "@myrel/client";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Paperclip, ChevronUp, CircleAlert, CircleCheck, CircleDashed, CirclePause, ChevronLeft, CloudCog, History, LoaderCircle, MonitorOff, RotateCw, Send, Sunrise, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, memo, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, homeCardsQuery, homeChatQuery, notificationsQuery, projectsQuery } from "../lib/api";
import { Button, cn, errorMessage, GhostButton, MyrelMark, useNarrow, useRelativeTime } from "../lib/ui";
import { ConversationFind, type FindSource, MESSAGE_ATTR } from "./chat/find";
import { EarlierMessages, LaterMessages, useHistoryWindow } from "./chat/history";
import { AttachmentList, PendingAttachments } from "./files";
import { ClosedThreadList, LiveThreadList, liveThreadCount, RecentlyClosed, useClosedThreads } from "./live-threads";
import { HomeMarkdown } from "./home-card";
import { ProjectBadge } from "./project-badge";
import { HomeThread } from "./home-thread";

const NO_NAMES: Record<string, string> = {};

/** While a turn runs the chat is asked again this often; while it waits for a computer, less often. */
const WORKING_POLL = 2_000;
const WAITING_POLL = 15_000;
/** While a tagged message waits for its answer from the project, the chat is asked this often. */
const ANSWER_POLL = 4_000;
/** Otherwise, now and then, for answers that came later. */
const IDLE_POLL = 30_000;
/** Room (px) kept between the conversation's end and the view's edge when it is brought into view. */
const END_ROOM = 16;
/** The class that lights a message just sent for a moment (styles.css). */
const SENT_GLOW = "sent-glow";

/**
 * The home page: one chat over all of the person's projects. They ask the home coordinator, which answers
 * from what it reads there; work it suggests comes as a forward card they send or let go. A message
 * tagged with @project (or a thread) goes straight there, and the answer comes back here. Cards waiting
 * for them sit at the end of the chat. On wide screens a panel beside the chat lists the threads at work
 * or waiting, across projects; resting on one previews it, picking one opens the whole thread in the
 * chat's place (`open`), the chat kept underneath so it is as it was on the way back. On narrower
 * screens the status line over the composer opens the same list.
 */
export function HomeCoordinator({
  projects,
  header,
  me,
  open,
  onOpen,
  onClose,
}: {
  projects: Project[];
  header: ReactNode;
  me: string;
  /** The thread shown in the chat's place. */
  open: { projectId: string; threadId: string } | null;
  onOpen: (projectId: string, threadId: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: chat } = useQuery({
    ...homeChatQuery,
    refetchInterval: (q) => {
      const data = q.state.data;
      if (data?.turn.state === "working") return WORKING_POLL;
      if (data && awaitingHomeAnswer(data.messages)) return ANSWER_POLL;
      if (data?.turn.state === "waiting") return WAITING_POLL;
      return data && followingHomeTracks(data.messages) ? HOME_TRACK_POLL : IDLE_POLL;
    },
  });
  const setChat = useCallback(
    (next: HomeChat) => queryClient.setQueryData(homeChatQuery.queryKey, (old) => ({ ...old, ...next, before: old?.before ?? null })),
    [queryClient],
  );
  // Polls bring only the newest page; what was loaded above it and what slid out of it stay held here.
  const held = useRef<HomeMessage[]>([]);
  const [older, setOlder] = useState<{ before: number | null; hasEarlier: boolean } | null>(null);
  const [heldVersion, setHeldVersion] = useState(0);
  const messages = useMemo(() => (held.current = mergeHomePage(held.current, chat?.messages ?? [])), [chat?.messages, heldVersion]);
  const loadEarlier = useCallback(async () => {
    const page = await api.homeChat((older ? older.before : chat?.before) ?? undefined);
    held.current = prependHomePage(held.current, page.messages);
    setOlder({ before: page.before, hasEarlier: page.hasEarlier });
    setHeldVersion((v) => v + 1);
  }, [older, chat?.before]);
  const [mention, setMention] = useState<Mention | null>(null);
  // A thread picked in the ongoing list opens in the chat's place.
  const pickThread = useCallback((row: LiveThreadRow) => onOpen(row.project.id, row.thread.id), [onOpen]);
  // A card in the strip opens its thread, where the card is answered under the agent's latest words.
  const openCard = useCallback(
    (group: HomeCardGroup, project: Project | undefined) => {
      const first = group.cards[0]!;
      if (first.threadId && project) onOpen(project.id, first.threadId);
    },
    [onOpen],
  );
  // The composer writes what the empty state's example questions put there.
  const [draft, setDraft] = useState("");
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const ask = useCallback((text: string) => {
    setDraft(text);
    requestAnimationFrame(() => composerInput.current?.focus());
  }, []);
  const turn = chat?.turn ?? { state: "idle" as const };
  // Answers to messages sent to projects show in those messages' status cards, not again on their own.
  const answers = useMemo(() => homeAnswers(messages), [messages]);
  const shown = useMemo(() => {
    const folded = new Set([...answers.values()].map((m) => m.id));
    return messages.filter((m) => !folded.has(m.id));
  }, [messages, answers]);
  // Only the newest page is drawn; scrolling up draws (and fetches) the ones above, as in a project chat.
  const hasEarlier = older ? older.hasEarlier : !!chat?.hasEarlier;
  const history = useHistoryWindow(shown, { hasEarlier, load: loadEarlier }, 40);
  const busy = turn.state === "working";

  // The newest message stays in view as answers come in, unless the person scrolled up to read. The
  // cards waiting for an answer sit below the conversation: at the very bottom the view follows the
  // bottom, cards and all; above the cards it follows the conversation's end, so they do not push it away.
  const list = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const following = useRef(true);
  const last = chat?.messages.at(-1)?.id;
  const cards = useHomeCards(projects);
  const cardCount = cards.length;
  const later = history.later;
  /** Scrolls by what the conversation's end lies below the view (negative: above it). */
  const endBelow = () => {
    const el = list.current;
    const mark = end.current;
    return el && mark ? mark.getBoundingClientRect().top - el.getBoundingClientRect().bottom + END_ROOM : 0;
  };
  const measure = (el: HTMLDivElement) => {
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    following.current = endBelow() < 40 + END_ROOM;
  };
  useEffect(() => {
    const el = list.current;
    // After a jump to an older message only a stretch around it is drawn; following the end would leave it.
    if (!el || later) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (following.current) el.scrollTop += Math.max(0, endBelow());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, turn.state, cardCount]);
  // A message just sent: brought into view with the line under it (not the cards below), and lit for a moment.
  const [sent, setSent] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const node = sent ? el?.querySelector<HTMLElement>(`[${MESSAGE_ATTR}="${CSS.escape(sent)}"]`) : null;
    if (!el || !node) return;
    setSent(null);
    el.scrollTop += endBelow();
    // Taller than the view: its start shows rather than its end.
    const over = el.getBoundingClientRect().top + END_ROOM - node.getBoundingClientRect().top;
    if (over > 0) el.scrollTop -= over;
    measure(el);
    following.current = true;
    node.classList.remove(SENT_GLOW);
    void node.offsetWidth;
    node.classList.add(SENT_GLOW);
    setTimeout(() => node.classList.remove(SENT_GLOW), 2000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent, history.visible]);
  // Back at the newest page (from the pill, or a message sent): brought to its end once it is drawn.
  const toEnd = useRef(false);
  const toNewest = history.toNewest;
  const backToNewest = useCallback(() => {
    toEnd.current = true;
    pinned.current = true;
    toNewest();
  }, [toNewest]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!later && toEnd.current && el) {
      toEnd.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, [later]);
  // The waiting cards, brought into view from the status line, or on the way back from a thread opened in the chat's place.
  const showCards = useCallback(() => {
    const show = () => document.getElementById("home-cards")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (!later) return show();
    backToNewest();
    requestAnimationFrame(show);
  }, [later, backToNewest]);
  const toCards = useRef(false);
  useEffect(() => {
    if (open || !toCards.current) return;
    toCards.current = false;
    showCards();
  }, [open, showCards]);

  // The strip beside the chat and search inside it; both reach messages not loaded yet through the server.
  // A project's answer copied here shows in the card of the message it answers, so it is left out.
  const findable = useMemo(
    () =>
      shown
        .filter((m) => !m.relay && m.seq)
        .map(
          (m): FindableMessage => ({
            id: m.id,
            seq: m.seq!,
            authorKind: m.authorKind,
            authorId: m.authorKind === "user" ? HOME_ME : "home",
            body: m.body,
            createdAt: m.createdAt,
          }),
        ),
    [shown],
  );
  const find: FindSource = {
    key: "home",
    messages: findable,
    hasEarlier,
    history,
    loadPage: async (before, since) => {
      const page = await api.homeChat(before, since);
      held.current = prependHomePage(held.current, page.messages);
      setOlder({ before: page.before, hasEarlier: page.hasEarlier });
      setHeldVersion((v) => v + 1);
      return { messages: page.messages.map((m) => ({ seq: m.seq ?? 0 })), hasEarlier: page.hasEarlier };
    },
    outline: () => api.homeOutline(),
    search: (query) => api.searchHome(query),
    me: HOME_ME,
    names: NO_NAMES,
  };

  // A forward or tagged message that was sent changes the project's activity; the cards list may change too.
  const refreshProjects = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
        queryClient.invalidateQueries({ queryKey: homeCardsQuery.queryKey }),
      ]),
    [queryClient],
  );
  const action = useMutation({
    mutationFn: (run: () => Promise<HomeChat>) => run(),
    onSuccess: setChat,
  });
  // Stable, so a message's view redraws only when that message (or what it shows) changes.
  const mutateAction = action.mutate;
  const onSendForward = useCallback(
    async (id: string, input: { projectId?: string; text?: string }) => {
      setChat(await api.sendHomeForward(id, input));
      await refreshProjects();
    },
    [setChat, refreshProjects],
  );
  const onDismissForward = useCallback((id: string) => mutateAction(() => api.dismissHomeForward(id)), [mutateAction]);

  return (
    <div className="flex min-h-0 flex-1">
      {/* Hidden, not unmounted, while a thread is open: its place in the chat, draft and cards stay as they were. */}
      <section aria-label={t("home.title")} hidden={!!open} className="flex min-h-0 min-w-0 flex-1 flex-col [&[hidden]]:hidden">
        {header}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={list}
            onScroll={(e) => measure(e.currentTarget)}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-4 py-6 sm:px-6" aria-live="polite">
              <EarlierMessages hidden={history.hidden} more={history.more} loading={history.loading} onShow={history.showEarlier} />
              {chat && messages.length === 0 && <HomeIntro projects={projects} onAsk={ask} />}
              {history.visible.map((m) => (
                <div key={m.id} {...{ [MESSAGE_ATTR]: m.id }} className="transition-shadow">
                  <HomeMessageView
                    message={m}
                    answer={homeAnswerFor(m, answers)}
                    projects={projects}
                    onSend={onSendForward}
                    onDismiss={onDismissForward}
                  />
                </div>
              ))}
              <LaterMessages later={later} onShow={history.showLater} />
              {!later && (
                <TurnLine
                  chat={chat}
                  onRetry={() => action.mutate(() => api.retryHome())}
                  onAskServer={() => action.mutate(() => api.askHomeServer())}
                  pending={action.isPending}
                />
              )}
              {action.error && <p className="text-xs text-bad">{errorMessage(action.error, t)}</p>}
              {/* The conversation's end, above the cards: what following it keeps in view. */}
              <div ref={end} aria-hidden="true" className="-mt-5" />
              {/* Kept while a stretch above is drawn, hidden, so the status bar still counts its cards. */}
              <div className={later ? "hidden" : "contents"}>
                <HomeCards projects={projects} groups={cards} onOpen={openCard} />
              </div>
            </div>
          </div>
          {chat && messages.length > 0 && <ConversationFind source={find} scroller={list} liftOnPhone />}
          {later && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
              <button
                type="button"
                onClick={backToNewest}
                className="pointer-events-auto flex h-9 items-center gap-1.5 rounded-full border border-line bg-raised px-3.5 text-[13px] text-fg shadow-lg transition-colors hover:border-edge"
              >
                <ArrowDown size={15} aria-hidden="true" />
                {t("find.toNewest")}
              </button>
            </div>
          )}
        </div>
        <div className="mx-auto flex w-full max-w-[820px] flex-none flex-col gap-2 px-4 pb-4 sm:px-6">
          <StatusLine
            projects={projects}
            cards={cardCount}
            selected={open?.threadId ?? null}
            onPick={pickThread}
            onCards={showCards}
          />
          <HomeComposer
            busy={busy}
            projects={projects}
            mention={mention}
            onMention={setMention}
            draft={draft}
            onDraft={setDraft}
            inputRef={composerInput}
            onSend={async (body, mention, attachments) => {
              if (later) backToNewest();
              const next = await api.postHome(body, mention, attachments);
              setSent(next.messages.findLast((m) => m.authorKind === "user")?.id ?? null);
              setChat(next);
              if (mention) await refreshProjects();
            }}
          />
        </div>
      </section>
      {open && (
        <HomeThread
          key={open.projectId}
          projectId={open.projectId}
          threadId={open.threadId}
          projects={projects}
          me={me}
          cards={cards.filter(({ cards: [card] }) => card!.threadId !== open.threadId).length}
          onCards={() => {
            toCards.current = true;
            onClose();
          }}
          onClose={onClose}
        />
      )}
      <OngoingPanel projects={projects} selected={open?.threadId ?? null} onPick={pickThread} />
    </div>
  );
}

/**
 * Beside the chat on wide screens, from the top bar down: the threads at work or waiting across the
 * person's projects, all of them, scrolling within the panel.
 */
function OngoingPanel({ projects, selected, onPick }: { projects: Project[]; selected: string | null; onPick: (row: LiveThreadRow) => void }) {
  const t = useT();
  return (
    <aside aria-labelledby="home-ongoing" className="hidden w-[330px] flex-none flex-col border-l border-line bg-panel xl:flex 2xl:w-[380px]">
      {/* As tall as the page header beside it, so the title sits in the top bar. */}
      <div className="flex h-14 flex-none items-center gap-2 border-b border-line px-4">
        <h2 id="home-ongoing" className="text-[13.5px] font-semibold text-fg">
          {t("home.ongoing.title")}
        </h2>
        <span className="font-mono text-xs tabular-nums text-subtle">{liveThreadCount(projects)}</span>
        <div className="ml-auto">
          <RecentlyClosed projects={projects} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <LiveThreadList projects={projects} selected={selected} onPick={onPick} />
      </div>
    </aside>
  );
}

/** The chat's first screen: what the home coordinator is, example questions that fill the composer, and the projects. */
function HomeIntro({ projects, onAsk }: { projects: Project[]; onAsk: (text: string) => void }) {
  const t = useT();
  const examples = ["home.empty.example1", "home.empty.example2", "home.empty.example3"] as const;
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 flex-none">
        <MyrelMark size={24} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-4 text-[13.5px]">
        <div className="flex flex-col gap-1.5">
          <p className="text-body">{t("home.intro")}</p>
          <p className="text-subtle">{t("home.introMention")}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-subtle">{t("home.empty.examples")}</span>
          <div className="flex flex-wrap gap-1.5">
            {examples.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => onAsk(t(key))}
                className="rounded-full border border-line bg-raised px-3 py-1 text-left text-[13px] text-muted outline-none transition-colors hover:border-edge hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-subtle">{t("home.empty.projects")}</span>
          <div className="flex flex-wrap gap-1.5">
            {projects.map((p) => (
              <Link
                key={p.id}
                to="/projects/$projectId"
                params={{ projectId: p.id }}
                className="flex items-center gap-1.5 rounded-full border border-line bg-raised py-1 pl-1.5 pr-3 text-[13px] text-muted outline-none transition-colors hover:border-edge hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
              >
                <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={18} />
                <span className="max-w-[18ch] truncate">{p.name}</span>
                <span className="text-subtle">{t("home.empty.open")}</span>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A bar over the composer on screens too narrow for the ongoing panel: how many threads are at work and
 * how many wait. It opens the same list as the panel: above the bar on a laptop, from the bottom on a phone.
 */
function StatusLine({
  projects,
  cards,
  selected,
  onPick,
  onCards,
}: {
  projects: Project[];
  cards: number;
  selected: string | null;
  onPick: (row: LiveThreadRow) => void;
  onCards: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // What the list shows: the ongoing threads, or the recently closed ones its foot opens.
  const [closedView, setClosedView] = useState(false);
  const closed = useClosedThreads(projects);
  const { working, waiting, replied } = homeActivity(projects);
  const idle = !working && !waiting && !replied;
  if (idle && closed.length === 0) return null;
  const toggle = () => {
    setClosedView(idle);
    setOpen((o) => !o);
  };
  return (
    <div className="relative xl:hidden" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {open && (
        <>
          <button type="button" tabIndex={-1} aria-hidden="true" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} />
          <div
            id="home-ongoing-list"
            role="dialog"
            aria-label={closedView ? t("home.closed.title") : t("home.ongoing.title")}
            className="absolute bottom-full left-0 z-20 mb-2 flex max-h-[min(26rem,60vh)] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-y-auto rounded-xl border border-edge bg-menu p-1.5 shadow-[0_12px_40px_var(--color-shadow)] max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:mb-0 max-sm:max-h-[70vh] max-sm:w-full max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:pb-[max(0.375rem,env(safe-area-inset-bottom))]"
          >
            {/* From the bottom of a phone it is a sheet: a grab bar and its name. */}
            <div className="mx-auto mb-1.5 hidden h-1 w-9 flex-none rounded-full bg-edge max-sm:block" aria-hidden="true" />
            {!closedView && <h3 className="hidden flex-none px-2.5 pb-1 pt-0.5 text-[13px] font-semibold text-fg max-sm:block">{t("home.ongoing.title")}</h3>}
            {closedView ? (
              <>
                <div className="flex items-center gap-1 px-1 pb-1">
                  {!idle && (
                    <button
                      type="button"
                      aria-label={t("home.closed.back")}
                      onClick={() => setClosedView(false)}
                      className="flex size-7 items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
                    >
                      <ChevronLeft size={16} aria-hidden="true" />
                    </button>
                  )}
                  <h3 className={cn("text-xs font-medium text-subtle", idle && "px-1.5 pt-1")}>{t("home.closed.title")}</h3>
                </div>
                <ClosedThreadList rows={closed} onOpen={() => setOpen(false)} />
              </>
            ) : (
              <>
                <LiveThreadList
                  projects={projects}
                  selected={selected}
                  onPick={(row) => {
                    setOpen(false);
                    onPick(row);
                  }}
                />
                {cards > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onCards();
                    }}
                    className="mx-1 mt-1 rounded-md border-t border-line px-1.5 pb-1 pt-2 text-left text-xs text-link hover:underline"
                  >
                    {t("home.ongoing.cards", { count: cards })}
                  </button>
                )}
                {closed.length > 0 && (
                  <div className="mt-1 border-t border-line px-1 pt-1">
                    <button
                      type="button"
                      aria-label={t("home.closed.title")}
                      title={t("home.closed.title")}
                      onClick={() => setClosedView(true)}
                      className="flex size-8 items-center justify-center rounded-lg text-subtle outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
                    >
                      <History size={16} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
      {idle ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? "home-ongoing-list" : undefined}
          aria-label={t("home.closed.title")}
          title={t("home.closed.title")}
          onClick={toggle}
          className="flex size-11 items-center justify-center rounded-xl border border-line bg-raised text-muted transition-colors hover:text-fg aria-expanded:text-fg sm:size-8 sm:rounded-full"
        >
          <History size={14} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? "home-ongoing-list" : undefined}
          title={t("home.ongoing.show")}
          onClick={toggle}
          className="flex h-11 w-full items-center gap-2 rounded-xl border border-line bg-raised px-3 text-xs text-muted outline-none transition-colors hover:border-edge hover:text-fg focus-visible:ring-1 focus-visible:ring-accent aria-expanded:border-edge aria-expanded:text-fg"
        >
          {working > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
              {t("projects.working", { count: working })}
            </span>
          )}
          {working > 0 && waiting > 0 && (
            <span className="text-subtle" aria-hidden="true">
              ·
            </span>
          )}
          {waiting > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
              {t("projects.waiting", { count: waiting })}
            </span>
          )}
          {/* Threads that replied only count while nothing else goes on, so the bar stays short. */}
          {!working && !waiting && (
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-subtle" aria-hidden="true" />
              {t("projects.replied", { count: replied })}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1 text-subtle">
            {t("home.ongoing.showAll")}
            <ChevronUp size={12} className={cn("transition-transform", !open && "rotate-180")} aria-hidden="true" />
          </span>
        </button>
      )}
    </div>
  );
}

/** Where the turn is, under the messages: working, waiting for the computer, or failed. */
function TurnLine({ chat, onRetry, onAskServer, pending }: { chat: HomeChat | undefined; onRetry: () => void; onAskServer: () => void; pending: boolean }) {
  const t = useT();
  const relativeTime = useRelativeTime();
  const turn = chat?.turn;
  if (!turn || turn.state === "idle") return null;
  if (turn.state === "working") {
    return (
      <div className="flex items-center gap-2 text-[13px] text-subtle">
        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
        {t("home.working")}
      </div>
    );
  }
  if (turn.state === "waiting") {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-raised px-3 py-2.5 text-[13px]">
        <span className="flex items-center gap-2 text-fg">
          <MonitorOff size={14} className="flex-none text-warn" aria-hidden="true" />
          {t("home.waiting", { computer: turn.computer })}
          <time dateTime={turn.since} className="ml-auto flex-none text-xs text-subtle">
            {relativeTime(turn.since)}
          </time>
        </span>
        <span className="text-xs text-subtle">{t("home.waitingHint")}</span>
        <span className="flex flex-wrap gap-2">
          <GhostButton type="button" disabled={pending} onClick={onRetry}>
            <RotateCw size={13} aria-hidden="true" />
            {t("home.retry")}
          </GhostButton>
          <GhostButton type="button" disabled={pending} onClick={onAskServer}>
            <CloudCog size={13} aria-hidden="true" />
            {t("home.askServer")}
          </GhostButton>
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-bad-line bg-bad-soft px-3 py-2.5 text-[13px]">
      <span className="flex items-start gap-2 text-fg">
        <CircleAlert size={14} className="mt-0.5 flex-none text-bad" aria-hidden="true" />
        {t("home.failed", { reason: turn.reason })}
      </span>
      <GhostButton type="button" className="self-start" disabled={pending} onClick={onRetry}>
        <RotateCw size={13} aria-hidden="true" />
        {t("home.retry")}
      </GhostButton>
    </div>
  );
}

type Mention = { project: Project; thread: { id: string; title: string } | null };
type Pick = { key: string; label: string; project: Project; thread: { id: string; title: string } | null; dot?: string };

const STATE_DOT: Record<string, string> = { working: "animate-pulse bg-accent", queued: "bg-subtle", waiting: "bg-warn", failed: "bg-bad", replied: "bg-ok" };

/**
 * The composer. Typing @ offers the person's projects; picking one tags the message for that project's
 * chat, then offers its threads (open ones, then those that last finished) for a thread instead. The
 * draft lives above, so the empty state's example questions can write into it.
 */
function HomeComposer({
  busy,
  projects,
  mention,
  onMention: setMention,
  draft,
  onDraft: setDraft,
  inputRef: input,
  onSend,
}: {
  busy: boolean;
  projects: Project[];
  mention: Mention | null;
  onMention: (mention: Mention | null) => void;
  draft: string;
  onDraft: (draft: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (body: string, mention: { projectId: string; threadId?: string } | undefined, attachments: string[]) => Promise<void>;
}) {
  const t = useT();
  const narrow = useNarrow();
  const { data: notifications } = useQuery(notificationsQuery);
  // Files go to the tagged project: uploaded there as soon as they are picked, sent by path.
  const [pending, setPending] = useState<{ id: string; name: string; file?: ProjectFile; error?: string }[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const uploading = pending.some((p) => !p.file && !p.error);
  const ready = pending.flatMap((p) => (p.file ? [p.file.path] : []));
  const projectId = mention?.project.id;
  // A file uploaded to one project does not follow the tag to another.
  useEffect(() => setPending([]), [projectId]);
  const attach = (files: File[]) => {
    if (!projectId) return;
    for (const file of files.slice(0, MAX_ATTACHMENTS - pending.length)) {
      const id = crypto.randomUUID();
      setPending((list) => [...list, { id, name: file.name }]);
      api.upload(projectId, file.name, file).then(
        (uploaded) => setPending((list) => list.map((p) => (p.id === id ? { ...p, file: uploaded } : p))),
        (err) => setPending((list) => list.map((p) => (p.id === id ? { ...p, error: errorMessage(err, t) } : p))),
      );
    }
  };
  const [tag, setTag] = useState<{ start: number; query: string } | null>(null);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [active, setActive] = useState(0);

  const picks: Pick[] = (() => {
    if (tag && !mention) {
      return matchProjects(projects, tag.query).map((p) => ({ key: p.id, label: p.name, project: p, thread: null }));
    }
    if (threadsOpen && mention && !mention.thread) {
      const project = mention.project;
      const recent = recentThreads(notifications?.notifications ?? [], projects).filter((r) => r.project.id === project.id);
      return [
        { key: "chat", label: t("home.mention.projectChat"), project, thread: null },
        ...[...(project.live ?? []), ...(project.replied ?? [])].map((l) => ({
          key: l.id,
          label: l.title,
          project,
          thread: { id: l.id, title: l.title },
          dot: STATE_DOT[l.state],
        })),
        ...recent.map((r) => ({
          key: r.notification.threadId!,
          label: r.notification.title,
          project,
          thread: { id: r.notification.threadId!, title: r.notification.title },
          dot: "bg-ok",
        })),
      ].slice(0, 9);
    }
    return [];
  })();
  const open = picks.length > 0;

  const send = useMutation({
    mutationFn: ({ body, mention, attachments }: { body: string; mention: Mention | null; attachments: string[] }) =>
      onSend(body, mention ? { projectId: mention.project.id, ...(mention.thread && { threadId: mention.thread.id }) } : undefined, attachments),
    onSuccess: () => {
      setDraft("");
      setMention(null);
      setPending([]);
    },
  });
  const canSend = (!!draft.trim() || (!!mention && ready.length > 0)) && !uploading && !send.isPending;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (canSend) send.mutate({ body: draft.trim(), mention, attachments: mention ? ready : [] });
  };

  // Grows with the text, wrapped lines too, up to a cap; past it the box scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft, mention]);
  const choose = (pick: Pick) => {
    if (!mention && tag) {
      // The typed @name gives way to the tag above the box.
      setDraft(withoutTag(draft, tag));
      setMention({ project: pick.project, thread: null });
      setTag(null);
      setThreadsOpen(true);
    } else {
      setMention({ project: pick.project, thread: pick.thread });
      setThreadsOpen(false);
    }
    setActive(0);
    input.current?.focus();
  };
  const onChange = (value: string, caret: number) => {
    setDraft(value);
    setThreadsOpen(false);
    setTag(mention ? null : typedTag(value, caret));
    setActive(0);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (i + (e.key === "ArrowDown" ? 1 : picks.length - 1)) % picks.length);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        choose(picks[Math.min(active, picks.length - 1)]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setTag(null);
        setThreadsOpen(false);
        return;
      }
    }
    if (e.key === "Backspace" && mention && input.current?.selectionStart === 0 && input.current.selectionEnd === 0) {
      e.preventDefault();
      setMention(mention.thread ? { ...mention, thread: null } : null);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <form
      onSubmit={submit}
      className="relative flex flex-col gap-1"
      onDragOver={(e) => projectId && e.preventDefault()}
      onDrop={(e) => {
        if (!projectId || e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        attach([...e.dataTransfer.files]);
      }}
    >
      {open && (
        <ul
          id="home-mention-list"
          role="listbox"
          aria-label={tag ? t("home.mention.projects") : t("home.mention.threads", { project: mention?.project.name ?? "" })}
          className="absolute bottom-full left-0 z-20 mb-2 flex max-h-72 w-full max-w-sm flex-col overflow-y-auto rounded-xl border border-edge bg-menu p-1.5 shadow-[0_12px_40px_var(--color-shadow)]"
        >
          <li className="px-2 pb-1 pt-0.5 text-[11px] font-medium uppercase tracking-[0.06em] text-subtle" aria-hidden="true">
            {tag ? t("home.mention.projects") : t("home.mention.threads", { project: mention?.project.name ?? "" })}
          </li>
          {picks.map((pick, i) => (
            <li key={pick.key} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(pick)}
                className={cn("flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-fg", i === active && "bg-selected")}
              >
                {pick.thread || pick.key === "chat" ? (
                  <span className={cn("mx-1.5 size-1.5 flex-none rounded-full", pick.dot ?? "bg-transparent ring-1 ring-subtle")} aria-hidden="true" />
                ) : (
                  <ProjectBadge name={pick.project.name} icon={pick.project.icon} color={pick.project.color} size={20} />
                )}
                <span className="min-w-0 flex-1 truncate">{pick.label}</span>
                {!pick.thread && pick.key !== "chat" && (pick.project.activity?.waiting ?? 0) > 0 && (
                  <span className="flex-none text-[11.5px] text-warn">{t("projects.waiting", { count: pick.project.activity!.waiting })}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-1.5 rounded-2xl border border-edge bg-field px-3 py-2 focus-within:border-accent">
        {mention && (
          <span className="flex min-w-0 items-center gap-1.5 self-start rounded-md bg-accent-soft py-0.5 pl-1 pr-1.5 text-[12.5px] font-medium text-link">
            <ProjectBadge name={mention.project.name} icon={mention.project.icon} color={mention.project.color} size={16} />
            <span className="min-w-0 truncate">
              {homePlace({ projectName: mention.project.name, threadTitle: mention.thread?.title ?? null })}
            </span>
            <button
              type="button"
              aria-label={t("home.mention.remove")}
              title={t("home.mention.remove")}
              onClick={() => {
                setMention(null);
                setThreadsOpen(false);
                input.current?.focus();
              }}
              className="flex-none rounded text-link/70 hover:text-fg"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </span>
        )}
        <PendingAttachments items={pending} onRemove={(id) => setPending((list) => list.filter((p) => p.id !== id))} />
        <div className="flex items-end gap-2">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              attach([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            aria-label={projectId ? t("composer.attach") : t("home.attachTag")}
            title={projectId ? t("composer.attach") : t("home.attachTag")}
            disabled={!projectId || pending.length >= MAX_ATTACHMENTS}
            onClick={() => picker.current?.click()}
            className="flex size-8 flex-none items-center justify-center rounded-lg text-subtle hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-subtle"
          >
            <Paperclip size={16} aria-hidden="true" />
          </button>
          <label htmlFor="home-composer" className="sr-only">
            {t("home.placeholder")}
          </label>
          <textarea
            id="home-composer"
            ref={input}
            value={draft}
            onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              if (!projectId || e.clipboardData.files.length === 0) return;
              e.preventDefault();
              attach([...e.clipboardData.files]);
            }}
            onBlur={() => {
              setTag(null);
              setThreadsOpen(false);
            }}
            placeholder={mention ? t("home.mention.placeholder", { project: mention.project.name }) : narrow ? t("home.placeholderShort") : t("home.placeholder")}
            maxLength={MAX_HOME_MESSAGE}
            rows={1}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? "home-mention-list" : undefined}
            aria-autocomplete="list"
            className="min-h-8 flex-1 resize-none bg-transparent py-1 text-[14px] text-fg outline-none placeholder:text-subtle"
          />
          <Button type="submit" aria-label={t("home.send")} title={t("home.send")} disabled={!canSend} className="size-8 flex-none p-0">
            {send.isPending || (busy && !mention) ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}
          </Button>
        </div>
      </div>
      {send.error && <p className="px-1 text-xs text-bad">{errorMessage(send.error, t)}</p>}
    </form>
  );
}

const HomeMessageView = memo(function HomeMessageView({
  message,
  answer,
  projects,
  onSend,
  onDismiss,
}: {
  message: HomeMessage;
  /** The answer to this message from the project it was sent to (homeAnswerFor). */
  answer: HomeMessage | undefined;
  projects: Project[];
  onSend: (id: string, input: { projectId?: string; text?: string }) => Promise<void>;
  onDismiss: (id: string) => void;
}) {
  const t = useT();
  const relativeTime = useRelativeTime();
  if (message.summary) return <SummaryView summary={message.summary} createdAt={message.createdAt} />;
  if (message.authorKind === "user") {
    const mention = message.mention;
    return (
      <div className="flex flex-col items-end gap-1">
        <div data-bubble className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-bubble px-3.5 py-2 text-[14px] text-fg">
          {mention && (
            <span className="mr-1.5 inline-flex items-center rounded-md bg-accent-soft px-1.5 text-[13px] font-medium text-link">
              @{homePlace(mention)}
            </span>
          )}
          {message.body}
        </div>
        {mention && <AttachmentList attachments={message.attachments} project={mention.projectId} />}
        {mention && <TrackCard place={mention} track={mention.track} answer={answer} projects={projects} />}
      </div>
    );
  }
  if (message.authorKind === "system") {
    return <p className="text-center text-xs text-subtle">{message.body}</p>;
  }
  if (message.relay) {
    const relay = message.relay;
    const project = projects.find((p) => p.id === relay.projectId);
    return (
      <div className="flex gap-2.5">
        <span className="mt-0.5 flex-none">
          <ProjectBadge name={project?.name ?? relay.projectName} icon={project?.icon} color={project?.color} size={24} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-[14px]">
          <span className="truncate text-xs text-subtle">
            <span className="font-medium text-fg">{relay.threadTitle ? homePlace(relay) : t("home.relay.coordinator", { project: relay.projectName })}</span>
          </span>
          {message.body && <HomeMarkdown body={message.body} />}
          <span className="flex items-center gap-2 text-xs text-subtle">
            <time dateTime={message.createdAt}>{relativeTime(message.createdAt)}</time>
            <span aria-hidden="true">·</span>
            <PlaceLink place={relay} className="text-accent hover:underline">
              {relay.threadId ? t("home.relay.openThread") : t("home.relay.openChat")}
            </PlaceLink>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 flex-none">
        <MyrelMark size={24} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 text-[14px]">
        {message.body && <HomeMarkdown body={message.body} />}
        {message.forward && (
          <ForwardCard
            forward={message.forward}
            answer={answer}
            projects={projects}
            onSend={(input) => onSend(message.id, input)}
            onDismiss={() => onDismiss(message.id)}
          />
        )}
        {/* The home chat keeps to the conversation: the model's stats stay in the project chat and in Usage. */}
        {(message.body || !message.forward) && (
          <time dateTime={message.createdAt} className="text-xs text-subtle">
            {relativeTime(message.createdAt)}
          </time>
        )}
      </div>
    </div>
  );
});

type Place = { projectId: string; projectName: string; threadId: string | null; threadTitle: string | null };

/**
 * Under a message the person sent to a project (tagged, or a forward card): where it is there. It went
 * in; the coordinator is still to take it or is at it; the thread it opened or passed it on to, and how
 * that thread is doing; the first answer. Kept up to date as the home chat is asked for again.
 */
function TrackCard({ place, track, answer, projects }: { place: Place; track: HomeTrack | undefined; answer: HomeMessage | undefined; projects: Project[] }) {
  const t = useT();
  const project = projects.find((p) => p.id === place.projectId);
  const coordinator = place.threadId ? "done" : (track?.coordinator ?? "queued");
  return (
    <div className="flex w-full max-w-[460px] flex-col gap-2 rounded-xl border border-edge bg-raised px-3 py-2.5 text-[13px] text-body">
      <span className="flex min-w-0 items-center gap-2 text-xs text-subtle">
        <ProjectBadge name={project?.name ?? place.projectName} icon={project?.icon} color={project?.color} size={18} />
        <span className="min-w-0 truncate font-medium text-fg">{place.threadTitle ? homePlace(place) : t("home.relay.coordinator", { project: place.projectName })}</span>
      </span>
      <TrackLine icon={<Check size={13} className="text-ok" aria-hidden="true" />}>
        <PlaceLink place={place}>{place.threadTitle ? t("home.mention.sentThread") : t("home.mention.sentChat", { project: place.projectName })}</PlaceLink>
      </TrackLine>
      {coordinator === "queued" && (
        <TrackLine icon={<span className="size-1.5 rounded-full bg-subtle" aria-hidden="true" />}>
          <span className="text-subtle">{t("home.track.queued")}</span>
        </TrackLine>
      )}
      {coordinator === "working" && (
        <TrackLine icon={<LoaderCircle size={13} className="animate-spin text-accent motion-reduce:animate-none" aria-hidden="true" />}>
          <span className="text-subtle">{t("home.track.working")}</span>
        </TrackLine>
      )}
      {track?.threads.map((thread) => (
        <div key={thread.id} className="flex flex-col gap-1.5">
          {thread.how !== "tagged" && (
            <TrackLine icon={<Check size={13} className="text-ok" aria-hidden="true" />}>
              {thread.how === "started" ? t("home.track.started") : t("home.track.forwarded")}
            </TrackLine>
          )}
          <TrackThreadRow projectId={place.projectId} thread={thread} />
          {thread.state === "waiting" && thread.cards > 0 && (
            <button
              type="button"
              onClick={() => document.getElementById("home-cards")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="self-start pl-6 text-xs text-link hover:underline"
            >
              {t("home.track.toCard")} ↓
            </button>
          )}
        </div>
      ))}
      {answer && (
        <div className="flex flex-col gap-0.5 border-l-2 border-line pl-2.5">
          <span className="text-xs text-subtle">{answer.relay?.threadId ? t("home.track.answerThread") : t("home.track.answerChat")}</span>
          {answer.body && <HomeMarkdown body={answer.body} />}
        </div>
      )}
    </div>
  );
}

function TrackLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex w-4 flex-none justify-center">{icon}</span>
      <span className="min-w-0">{children}</span>
    </span>
  );
}

/** A thread on a status card: how it is doing, its pull request, and a link to it. */
function TrackThreadRow({ projectId, thread }: { projectId: string; thread: HomeTrackThread }) {
  const t = useT();
  const props = { size: 14, "aria-hidden": true } as const;
  const icon =
    thread.state === "working" ? (
      <LoaderCircle {...props} className="flex-none animate-spin text-accent motion-reduce:animate-none" />
    ) : thread.state === "queued" ? (
      <CircleDashed {...props} className="flex-none text-subtle" />
    ) : thread.state === "waiting" ? (
      <CirclePause {...props} className="flex-none text-warn" />
    ) : thread.state === "failed" ? (
      <CircleAlert {...props} className="flex-none text-bad" />
    ) : (
      <CircleCheck {...props} className="flex-none text-ok" />
    );
  // A thread at work says how far its plan is; the step itself is in the ongoing panel, the preview and
  // the thread (and this row's tooltip), where it has room. Here a long step pushed the title to
  // nothing and the pull request out of the card.
  const label =
    thread.state === "working"
      ? (thread.progress ?? t("status.working"))
      : thread.state === "queued"
        ? t("projects.liveQueued")
        : thread.state === "failed"
          ? t("status.failed")
          : thread.state === "done"
            ? t("home.track.done")
            : thread.needs === "decision"
              ? t("projects.liveDecision")
              : thread.needs === "review"
                ? t("projects.liveReview")
                : t("status.reviewReady");
  return (
    <Link
      to="/projects/$projectId/threads/$threadId"
      params={{ projectId, threadId: thread.id }}
      title={thread.step ?? undefined}
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 hover:bg-hover",
        thread.state === "waiting" ? "border-warn-line bg-warn-soft" : "border-line bg-field",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate font-medium text-fg">{thread.title}</span>
      <span className={cn("min-w-0 max-w-[50%] truncate text-xs", thread.state === "waiting" ? "text-warn" : thread.state === "failed" ? "text-bad" : "text-subtle")}>{label}</span>
      {thread.pullRequest && <span className="flex-none rounded-full border border-line px-1.5 text-[11.5px] text-merged">{t("home.track.pullRequest", { number: thread.pullRequest })}</span>}
      <ArrowUpRight size={14} className="flex-none text-subtle" aria-hidden="true" />
    </Link>
  );
}

/** A link to where a tagged message went or an answer came from: the thread, else the project chat. */
function PlaceLink({ place, className = "hover:text-fg hover:underline", children }: { place: { projectId: string; threadId: string | null }; className?: string; children: ReactNode }) {
  return place.threadId ? (
    <Link to="/projects/$projectId/threads/$threadId" params={{ projectId: place.projectId, threadId: place.threadId }} className={className}>
      {children}
    </Link>
  ) : (
    <Link to="/projects/$projectId" params={{ projectId: place.projectId }} className={className}>
      {children}
    </Link>
  );
}

/**
 * Work the home coordinator suggests for a project. Nothing goes until the person taps Send; they may
 * pick another of their projects and change the text first. Once sent or let go, one line says so.
 */
function ForwardCard({
  forward,
  answer,
  projects,
  onSend,
  onDismiss,
}: {
  forward: HomeForward;
  answer: HomeMessage | undefined;
  projects: Project[];
  onSend: (input: { projectId?: string; text?: string }) => Promise<void>;
  onDismiss: () => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [projectId, setProjectId] = useState(forward.projectId);
  const [text, setText] = useState(forward.text);
  const send = useMutation({
    mutationFn: () =>
      onSend({
        ...(projectId !== forward.projectId && { projectId }),
        ...(text.trim() !== forward.text && { text: text.trim() }),
      }),
  });
  const project = projects.find((p) => p.id === (forward.status === "proposed" ? projectId : forward.projectId));
  const name = project?.name ?? forward.projectName;

  if (forward.status === "sent") {
    return (
      <TrackCard
        place={{ projectId: forward.projectId, projectName: name, threadId: null, threadTitle: null }}
        track={forward.track}
        answer={answer}
        projects={projects}
      />
    );
  }
  if (forward.status === "dismissed") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs text-subtle">
        <Send size={13} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t("home.forward.dismissed", { project: name })}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-accent-line bg-accent-soft p-3">
      <div className="flex items-center gap-2 text-xs text-accent">
        <Send size={13} aria-hidden="true" />
        {project && <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={18} />}
        <span className="truncate font-medium">{t("home.forward.to", { project: name })}</span>
      </div>
      {editing ? (
        <>
          <label className="flex flex-col gap-1 text-xs text-subtle">
            {t("home.forward.project")}
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="h-8 rounded-md border border-edge bg-ground px-2 text-[13px] text-fg"
            >
              {!projects.some((p) => p.id === forward.projectId) && <option value={forward.projectId}>{forward.projectName}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-subtle">
            {t("home.forward.text")}
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={MAX_FORWARD_TEXT}
              rows={Math.min(10, Math.max(3, text.split("\n").length))}
              className="resize-y rounded-md border border-edge bg-ground px-2 py-1.5 text-[13px] text-fg outline-none focus:border-accent"
            />
          </label>
        </>
      ) : (
        <p className="whitespace-pre-wrap break-words text-[13px] text-fg">{text}</p>
      )}
      <p className="text-xs text-subtle">{t("home.forward.hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={send.isPending || !text.trim()} onClick={() => send.mutate()}>
          <Send size={14} aria-hidden="true" />
          {t("home.forward.send")}
        </Button>
        {!editing && (
          <GhostButton type="button" disabled={send.isPending} onClick={() => setEditing(true)}>
            {t("home.forward.edit")}
          </GhostButton>
        )}
        <GhostButton type="button" disabled={send.isPending} onClick={onDismiss}>
          {t("home.forward.dismiss")}
        </GhostButton>
      </div>
      {send.error && <p className="text-xs text-bad">{errorMessage(send.error, t)}</p>}
    </div>
  );
}

/** A morning summary, worded here from its lists so it reads in the person's language. */
function SummaryView({ summary, createdAt }: { summary: HomeSummary; createdAt: string }) {
  const t = useT();
  const relativeTime = useRelativeTime();
  const quiet = !summary.waiting.length && !summary.finished.length && !summary.failed.length;
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-raised px-3.5 py-3 text-[13px]">
      <span className="flex items-center gap-2 font-medium text-fg">
        <Sunrise size={15} className="text-warn" aria-hidden="true" />
        {t("home.summary.title")}
        <time dateTime={createdAt} className="ml-auto text-xs font-normal text-subtle">
          {relativeTime(createdAt)}
        </time>
      </span>
      {quiet && <p className="text-subtle">{t("home.summary.quiet")}</p>}
      <SummaryList title={t("home.summary.waiting")} rows={summary.waiting} tone="text-warn" />
      <SummaryList title={t("home.summary.finished")} rows={summary.finished} tone="text-ok" />
      <SummaryList title={t("home.summary.failed")} rows={summary.failed} tone="text-bad" />
      {summary.working > 0 && <p className="text-subtle">{t("home.summary.working", { count: summary.working })}</p>}
    </div>
  );
}

function SummaryList({ title, rows, tone }: { title: string; rows: HomeSummaryThread[]; tone: string }) {
  const t = useT();
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <span className={cn("text-xs font-medium", tone)}>{title}</span>
      <ul className="flex flex-col gap-0.5">
        {rows.map((r, i) => (
          <li key={`${r.projectId}-${r.threadId ?? i}`} className="flex min-w-0 gap-2">
            {r.threadId ? (
              <Link
                to="/projects/$projectId/threads/$threadId"
                params={{ projectId: r.projectId, threadId: r.threadId }}
                className="min-w-0 truncate text-fg hover:underline"
              >
                {r.title}
              </Link>
            ) : (
              <Link to="/projects/$projectId" params={{ projectId: r.projectId }} className="min-w-0 truncate text-fg hover:underline">
                {r.title || t("home.summary.inChat")}
              </Link>
            )}
            <span className="max-w-[40%] flex-none truncate text-subtle">{r.projectName}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The cards waiting for the person across the projects shown (the org switcher's scope), one per message.
 * Asked again as soon as the project list names other cards, and counted by what it names now.
 */
function useHomeCards(projects: Project[]): HomeCardGroup[] {
  const { waiting, key } = waitingCardsKey(projects);
  const { data } = useQuery({ ...homeCardsQuery, queryKey: [...homeCardsQuery.queryKey, key], enabled: waiting, placeholderData: keepPreviousData });
  return useMemo(() => (waiting && data ? homeCardGroups(cardsStillWaiting(data, projects)) : []), [waiting, data, projects]);
}

/**
 * Cards waiting for the person's answer across their projects, at the end of the home chat, as one line
 * each: where it comes from and what it asks. A line opens that thread in the chat's place, where the card
 * is answered under the agent's own words; a card in a project chat opens that chat.
 */
function HomeCards({ projects, groups, onOpen }: { projects: Project[]; groups: HomeCardGroup[]; onOpen: (group: HomeCardGroup, project: Project | undefined) => void }) {
  const t = useT();
  if (groups.length === 0) return null;
  return (
    <section id="home-cards" aria-labelledby="home-cards-title" className="flex scroll-mt-4 flex-col gap-2">
      <h2 id="home-cards-title" className="flex items-center gap-2 text-[13px] text-muted">
        <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
        {t("home.cards.title", { count: groups.length })}
      </h2>
      <ul className="flex flex-col overflow-hidden rounded-xl border border-line bg-raised">
        {groups.map((group) => (
          <HomeCardRow key={group.key} group={group} project={projects.find((p) => p.id === group.cards[0]!.projectId)} onOpen={() => onOpen(group, projects.find((p) => p.id === group.cards[0]!.projectId))} />
        ))}
      </ul>
    </section>
  );
}

/** One waiting card as a line: its thread, its first open question, and the way to answer it. */
function HomeCardRow({ group, project, onOpen }: { group: HomeCardGroup; project: Project | undefined; onOpen: () => void }) {
  const t = useT();
  const first = group.cards[0]!;
  const body = (
    <>
      {project && <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={20} />}
      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2.5">
        <span className="truncate text-[13px] font-medium text-fg sm:max-w-[40%] sm:flex-none">{first.threadTitle ?? t("home.cards.inChat")}</span>
        <span className="truncate text-[12.5px] text-muted sm:min-w-0 sm:flex-1">{first.decision.question}</span>
      </span>
      {group.total > 1 && <span className="flex-none text-[11.5px] text-subtle">{t("home.cards.questions", { count: group.total })}</span>}
      <span className="flex-none rounded-md border border-accent-line bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-link">{first.threadId ? t("home.cards.answer") : t("home.cards.openChat")}</span>
    </>
  );
  const row = "flex w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent";
  return (
    <li className="border-b border-line last:border-b-0">
      {first.threadId ? (
        <button type="button" aria-haspopup="dialog" onClick={onOpen} className={row}>
          {body}
        </button>
      ) : (
        <Link to="/projects/$projectId" params={{ projectId: first.projectId }} className={row}>
          {body}
        </Link>
      )}
    </li>
  );
}

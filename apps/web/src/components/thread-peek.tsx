import { homeCardGroups, type LiveThreadRow, PEEK_HOVER_MS, PEEK_POLL_MS, peekPlan, peekReply } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { type HomeCard, type HomeThreadPeek, type LiveThread, MAX_HOME_MESSAGE, type Project, type ThreadNeeds } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUp, ArrowUpRight, Check, CircleAlert, CircleCheck, CircleDashed, CirclePause, GitPullRequest, LoaderCircle, MessageSquareReply, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, homeCardsQuery, homeThreadQuery, projectsQuery } from "../lib/api";
import { Button, cn, errorMessage, useRelativeTime } from "../lib/ui";
import { StopButton } from "./chat/stop-button";
import { CardContext, HomeCardView, HomeMarkdown } from "./home-card";
import { ProjectBadge } from "./project-badge";

/** idle: open and nobody's turn, which is a thread that replied (the ongoing list's own "replied"). */
type PeekState = HomeThreadPeek["state"] | LiveThread["state"];

/** How a thread on the home page is doing, as an icon. */
export function StateIcon({ state, size = 15 }: { state: PeekState; size?: number }) {
  const props = { size, "aria-hidden": true } as const;
  switch (state) {
    case "working":
      // Turns even with reduced motion: it is how a thread at work tells itself apart from a stuck one.
      return <LoaderCircle {...props} className="flex-none animate-spin text-accent" />;
    case "queued":
      return <CircleDashed {...props} className="flex-none text-subtle" />;
    case "waiting":
      return <CirclePause {...props} className="flex-none text-warn" />;
    case "failed":
      return <CircleAlert {...props} className="flex-none text-bad" />;
    case "idle":
    case "replied":
      return <MessageSquareReply {...props} className="flex-none text-subtle" />;
    case "done":
      return <CircleCheck {...props} className="flex-none text-ok" />;
  }
}

/** What a thread is up to, in words: what it asks of the person when it waits. */
function useStateText() {
  const t = useT();
  return (state: PeekState, needs: ThreadNeeds | null, cards: number): string => {
    switch (state) {
      case "failed":
        return t("status.failed");
      case "queued":
        return t("projects.liveQueued");
      case "working":
        return t("status.working");
      case "idle":
      case "replied":
        return t("status.replied");
      case "done":
        return t("home.peek.done");
      case "waiting":
        if (cards && !needs) return t("chat.waiting", { count: cards });
        return needs === "decision" ? t("projects.liveDecision") : needs === "review" ? t("projects.liveReview") : t("status.reviewReady");
    }
  };
}

/**
 * Around a row of the ongoing list: resting the pointer on it (or reaching it with the keyboard) opens a
 * preview beside it after a moment, which asks the thread's project for its details then. Only a pointer
 * that can hover opens it; on touch the row's tap opens the quick window straight away.
 */
export function PeekHover({ row, children }: { row: LiveThreadRow; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(true), PEEK_HOVER_MS);
  };
  // A short grace, so the pointer can cross over to the preview.
  const hide = (wait = 150) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), wait);
  };
  return (
    <div
      ref={anchor}
      aria-describedby={open ? id : undefined}
      onPointerEnter={(e) => e.pointerType === "mouse" && show()}
      onPointerLeave={(e) => e.pointerType === "mouse" && hide()}
      onFocus={(e) => e.target.matches(":focus-visible") && show()}
      onBlur={() => hide(0)}
      // Clicking opens the quick window, which shows all of it.
      onMouseDown={() => hide(0)}
      onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), hide(0))}
    >
      {children}
      {open &&
        createPortal(
          <PeekCard id={id} row={row} anchor={anchor} onEnter={() => clearTimeout(timer.current)} onLeave={() => hide()} />,
          document.body,
        )}
    </div>
  );
}

const PEEK_WIDTH = 320;
const GAP = 8;

/** The preview: what the list already knows at once, the plan, newest reply, question and pull request once asked for. */
function PeekCard({
  id,
  row,
  anchor,
  onEnter,
  onLeave,
}: {
  id: string;
  row: LiveThreadRow;
  anchor: RefObject<HTMLDivElement | null>;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const t = useT();
  const relativeTime = useRelativeTime();
  const stateText = useStateText();
  const { project, thread } = row;
  const { data: peek, isError } = useQuery(homeThreadQuery(project.id, thread.id));
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  // Beside the row: to its left where there is room (the panel sits on the right), else to its right.
  useLayoutEffect(() => {
    const at = anchor.current?.getBoundingClientRect();
    const height = card.current?.offsetHeight ?? 0;
    if (!at) return;
    const roomLeft = at.left - GAP - PEEK_WIDTH >= GAP;
    const left = roomLeft ? at.left - GAP - PEEK_WIDTH : Math.min(at.right + GAP, window.innerWidth - PEEK_WIDTH - GAP);
    const top = Math.max(GAP, Math.min(at.top - 6, window.innerHeight - height - GAP));
    setPlace((was) => (was?.left === left && was.top === top ? was : { left, top }));
  });
  const state: PeekState = peek?.state ?? thread.state;
  const plan = peekPlan(peek?.plan ?? null);
  const reply = peekReply(peek);
  const question = peek?.cards[0];
  return (
    <div
      ref={card}
      id={id}
      role="tooltip"
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      style={{ width: PEEK_WIDTH, left: place?.left ?? -9999, top: place?.top ?? 0, visibility: place ? "visible" : "hidden" }}
      className="fixed z-40 flex max-h-[min(30rem,calc(100vh-16px))] flex-col gap-2 overflow-hidden rounded-xl border border-edge bg-menu px-3.5 py-3 text-[13px] shadow-[0_12px_40px_var(--color-shadow)]"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
        <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={16} />
        <span className="truncate">{project.name}</span>
        <time dateTime={peek?.updatedAt ?? thread.updatedAt} className="ml-auto flex-none">
          {relativeTime(peek?.updatedAt ?? thread.updatedAt)}
        </time>
      </div>
      <p className="line-clamp-2 font-semibold leading-snug text-fg">{peek?.title ?? thread.title}</p>
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <StateIcon state={state} size={13} />
        <span className="truncate">{stateText(state, peek?.needs ?? thread.needs, peek?.cards.length ?? thread.cards)}</span>
      </p>
      {!peek && !isError && (
        <div className="flex flex-col gap-1.5 py-1" aria-label={t("common.loading")}>
          <span className="h-2.5 w-4/5 animate-pulse rounded bg-hover" />
          <span className="h-2.5 w-3/5 animate-pulse rounded bg-hover" />
          <span className="h-2.5 w-2/3 animate-pulse rounded bg-hover" />
        </div>
      )}
      {isError && <p className="text-xs text-bad">{t("home.peek.loadFailed")}</p>}
      {plan.steps.length > 0 && <PlanSteps {...plan} />}
      {question && (
        <div className="rounded-lg border border-warn-line bg-warn-soft px-2.5 py-1.5">
          <p className="text-[11.5px] text-warn">{t("home.peek.question")}</p>
          <p className="line-clamp-2 text-fg">{question.decision.question}</p>
        </div>
      )}
      {/* The agent's own words stay beside the question: they are why it asks. */}
      {reply && (
        <div className="border-l-2 border-edge pl-2.5 [&_p]:line-clamp-3">
          <CardContext context={reply.text} />
        </div>
      )}
      {peek?.pullRequest && <PullLine pull={peek.pullRequest} />}
      <p className="border-t border-line pt-2 text-[11.5px] text-subtle">{t("home.peek.hint")}</p>
    </div>
  );
}

/** A plan's top-level steps, folded around the step at work when long. */
function PlanSteps({ done, steps, more }: ReturnType<typeof peekPlan>) {
  const t = useT();
  return (
    <ul className="flex flex-col gap-0.5 text-[12.5px]">
      {done > 0 && (
        <li className="flex items-center gap-2 text-subtle">
          <Check size={12} className="flex-none text-ok" aria-hidden="true" />
          {t("home.peek.stepsDone", { count: done })}
        </li>
      )}
      {steps.map((step, i) => (
        <li
          key={i}
          className={cn(
            "flex items-start gap-2",
            step.state === "done" ? "text-subtle line-through decoration-edge" : step.state === "active" ? "text-fg" : step.state === "failed" ? "text-bad" : "text-muted",
          )}
        >
          <StepMark state={step.state} />
          <span className="line-clamp-2">{step.text}</span>
        </li>
      ))}
      {more > 0 && <li className="pl-5 text-subtle">{t("home.peek.moreSteps", { count: more })}</li>}
    </ul>
  );
}

function StepMark({ state }: { state: string }) {
  if (state === "done") return <Check size={12} className="mt-[3px] flex-none text-ok" aria-hidden="true" />;
  if (state === "failed") return <X size={12} className="mt-[3px] flex-none text-bad" aria-hidden="true" />;
  return (
    <span
      aria-hidden="true"
      className={cn("mt-[4px] size-2.5 flex-none rounded-full border", state === "active" ? "border-accent bg-accent-soft" : "border-edge")}
    />
  );
}

/** The thread's newest pull request: its number and title, where it stands and its CI. */
function PullLine({ pull }: { pull: NonNullable<HomeThreadPeek["pullRequest"]> }) {
  const t = useT();
  const checks = pull.checks === "success" ? t("pr.checksSuccess") : pull.checks === "failure" ? t("pr.checksFailure") : pull.checks === "pending" ? t("pr.checksPending") : null;
  return (
    <a
      href={pull.url}
      target="_blank"
      rel="noreferrer"
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted hover:text-fg"
      title={pull.title}
    >
      <GitPullRequest size={13} className={cn("flex-none", pull.state === "merged" ? "text-merged" : pull.state === "open" ? "text-ok" : "text-subtle")} aria-hidden="true" />
      <span className="flex-none tabular-nums">#{pull.number}</span>
      <span className="min-w-0 truncate">{pull.title}</span>
      {checks && (
        <span className={cn("ml-auto flex flex-none items-center gap-1", pull.checks === "success" ? "text-ok" : pull.checks === "failure" ? "text-bad" : "text-warn")}>
          <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
          {checks}
        </span>
      )}
    </a>
  );
}

/**
 * A thread's quick window on the home page: where it is, its plan, newest messages, the cards waiting on
 * the person (answered with an option, as on the home page), a box to write to it as the person, Stop
 * while it works, and the way into the thread. While it is open only this thread is asked again, every
 * PEEK_POLL_MS.
 */
export function ThreadQuickWindow({ row, projects, onClose }: { row: LiveThreadRow; projects: Project[]; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const queryClient = useQueryClient();
  const stateText = useStateText();
  const { project, thread } = row;
  const query = homeThreadQuery(project.id, thread.id);
  const { data: peek, error } = useQuery({ ...query, refetchInterval: PEEK_POLL_MS, staleTime: 0 });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: query.queryKey }),
      queryClient.invalidateQueries({ queryKey: homeCardsQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    ]);
  const pick = useMutation({
    mutationFn: ({ card, label }: { card: HomeCard; label: string }) =>
      api.pickHomeCard({ projectId: card.projectId, messageId: card.messageId, card: card.card, label }),
    onSettled: refresh,
  });

  // Like a thread, it opens on its newest messages and cards, and stays there as they come in, unless the
  // person scrolled up to read.
  const body = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const toEnd = () => {
    const el = body.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    // Shown only now, so only now does its body have a height to scroll.
    toEnd();
    return () => dialog.close();
  }, []);
  useLayoutEffect(toEnd, [peek]);

  const state: PeekState = peek?.state ?? thread.state;
  const steps = (peek?.plan?.steps ?? []).filter((s) => s.state !== "skipped");
  const thisProject = projects.find((p) => p.id === project.id) ?? project;
  const place = { to: "/projects/$projectId/threads/$threadId", params: { projectId: project.id, threadId: thread.id } } as const;
  return (
    <dialog
      ref={ref}
      {...{ closedby: "any" }}
      aria-labelledby={titleId}
      // StrictMode runs the effect twice in development: the first close() fires its event after showModal() reopened it.
      onClose={(e) => !e.currentTarget.open && onClose()}
      // A click on the backdrop lands on the dialog itself (for browsers without closedby).
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-auto max-h-[min(760px,calc(100dvh-48px))] w-[min(640px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60 open:flex max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none"
    >
      <header className="flex flex-none items-start gap-3 border-b border-line py-3 pl-4 pr-2.5">
        <span className="mt-0.5">
          <ProjectBadge name={thisProject.name} icon={thisProject.icon} color={thisProject.color} size={26} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-xs text-subtle">{thisProject.name}</span>
          <h2 id={titleId} className="line-clamp-2 text-[15px] font-semibold leading-snug">
            {peek?.title ?? thread.title}
          </h2>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <span className="flex items-center gap-1.5">
              <StateIcon state={state} size={13} />
              {stateText(state, peek?.needs ?? thread.needs, peek?.cards.length ?? thread.cards)}
            </span>
            {(state === "working" || state === "queued") && (
              <StopButton
                onStop={async () => {
                  await api.stopThread(project.id, thread.id);
                  await refresh();
                }}
              />
            )}
          </span>
        </div>
        <Link
          {...place}
          onClick={onClose}
          className="flex h-8 flex-none items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ArrowUpRight size={15} aria-hidden="true" />
          <span className="max-sm:hidden">{t("home.ongoing.openShort")}</span>
        </Link>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("home.peek.close")}
          title={t("home.peek.close")}
          className="flex size-8 flex-none items-center justify-center rounded-lg text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
        >
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5"
      >
        {!peek && !error && (
          <div className="flex justify-center py-10 text-subtle">
            <LoaderCircle size={20} className="animate-spin" aria-label={t("common.loading")} />
          </div>
        )}
        {error && !peek && <p className="text-[13px] text-bad">{errorMessage(error, t)}</p>}
        {steps.length > 0 && (
          <section className="rounded-xl border border-line bg-panel px-3 py-2.5">
            <h3 className="pb-1.5 text-[11.5px] font-medium uppercase tracking-[0.05em] text-subtle">
              {t("home.peek.plan")} · {steps.filter((s) => s.depth === 0 && s.state === "done").length}/{steps.filter((s) => s.depth === 0).length}
            </h3>
            <ul className="flex flex-col gap-0.5 text-[13px]">
              {steps.map((step, i) => (
                <li
                  key={i}
                  style={{ paddingLeft: step.depth * 16 }}
                  className={cn(
                    "flex items-start gap-2",
                    step.state === "done" ? "text-subtle" : step.state === "active" ? "text-fg" : step.state === "failed" ? "text-bad" : "text-muted",
                  )}
                >
                  <StepMark state={step.state} />
                  <span>{step.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {peek && peek.messages.length > 0 && (
          <section className="flex flex-col gap-3">
            <h3 className="text-[11.5px] font-medium uppercase tracking-[0.05em] text-subtle">{t("home.peek.messages")}</h3>
            {peek.messages.map((m) => (
              <PeekMessage key={m.id} message={m} />
            ))}
            <Link {...place} onClick={onClose} className="self-start text-xs text-link hover:underline">
              {t("home.peek.olderInThread")}
            </Link>
          </section>
        )}
        {peek && peek.messages.length === 0 && steps.length === 0 && <p className="text-[13px] text-subtle">{t("home.peek.noMessages")}</p>}
        {peek?.pullRequest && (
          <div className="rounded-xl border border-line bg-panel px-3 py-2">
            <PullLine pull={peek.pullRequest} />
          </div>
        )}
        {peek && peek.cards.length > 0 && (
          // On a phone it is pushed to the bottom when the messages above leave room, so a card sits by the box it is answered from.
          <ul className="flex flex-col gap-2.5 max-sm:mt-auto">
            {homeCardGroups(peek.cards).map((group) => (
              <HomeCardView key={group.key} group={group} onPick={(card, label) => pick.mutateAsync({ card, label })} />
            ))}
          </ul>
        )}
        {pick.error && <p className="text-xs text-bad">{errorMessage(pick.error, t)}</p>}
      </div>
      <ThreadReply
        projectId={project.id}
        threadId={thread.id}
        onSent={() => {
          // Their message shows at the end: go there.
          atEnd.current = true;
          return refresh();
        }}
      />
    </dialog>
  );
}

function PeekMessage({ message }: { message: HomeThreadPeek["messages"][number] }) {
  const relativeTime = useRelativeTime();
  const mine = message.authorKind === "user";
  return (
    <div className={cn("flex flex-col gap-1", mine && "items-end")}>
      <span className="flex items-center gap-1.5 text-xs text-subtle">
        <span className="font-medium text-muted">{message.author ?? "Myrel"}</span>
        <time dateTime={message.createdAt}>{relativeTime(message.createdAt)}</time>
      </span>
      <div className={cn("min-w-0 max-w-full text-[13.5px]", mine && "rounded-2xl bg-bubble px-3 py-1.5")}>
        <HomeMarkdown body={message.text} />
      </div>
    </div>
  );
}

/** The box at the foot of the quick window: the person's message to the thread, as if written there. */
function ThreadReply({ projectId, threadId, onSent }: { projectId: string; threadId: string; onSent: () => Promise<unknown> }) {
  const t = useT();
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const send = useMutation({
    mutationFn: (body: string) => api.postHomeThread(projectId, threadId, body),
    onSuccess: async () => {
      setText("");
      setSent(true);
      if (box.current) box.current.style.height = "auto";
      await onSent();
    },
  });
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const body = text.trim();
    if (body && !send.isPending) send.mutate(body);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-none flex-col gap-1 border-t border-line px-3 py-2.5">
      <div className="flex items-end gap-2 rounded-xl border border-edge bg-field py-1.5 pl-3 pr-1.5 focus-within:border-accent">
        <textarea
          ref={box}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSent(false);
            // Grows with its text, up to max-h.
            e.target.style.height = "auto";
            e.target.style.height = `${e.target.scrollHeight}px`;
          }}
          onKeyDown={onKeyDown}
          rows={1}
          maxLength={MAX_HOME_MESSAGE}
          placeholder={t("home.peek.placeholder")}
          aria-label={t("home.peek.placeholder")}
          className="max-h-40 min-h-8 flex-1 resize-none bg-transparent py-1 text-[13.5px] text-fg outline-none placeholder:text-subtle"
        />
        <Button type="submit" disabled={!text.trim() || send.isPending} aria-label={t("home.peek.send")} title={t("home.peek.send")} className="size-8 flex-none p-0">
          {send.isPending ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}
        </Button>
      </div>
      {sent && (
        <p role="status" className="flex items-center gap-1 px-1 text-xs text-ok">
          <Check size={12} aria-hidden="true" />
          {t("home.peek.sent")}
        </p>
      )}
      {send.error && <p className="px-1 text-xs text-bad">{errorMessage(send.error, t)}</p>}
    </form>
  );
}

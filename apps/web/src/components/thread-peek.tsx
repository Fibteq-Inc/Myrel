import { type LiveThreadRow, PEEK_HOVER_MS, peekPlan, peekReply } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { HomeThreadPeek, LiveThread, ThreadNeeds } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { Check, CircleAlert, CircleCheck, CircleDashed, CirclePause, GitPullRequest, LoaderCircle, MessageSquareReply, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { homeThreadQuery } from "../lib/api";
import { cn, useRelativeTime } from "../lib/ui";
import { CardContext } from "./home-card";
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
 * that can hover opens it; on touch the row's tap opens the thread straight away.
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
      // Clicking opens the whole thread, which shows all of it.
      onMouseDown={() => hide(0)}
      onKeyDown={(e) => e.key === "Escape" && open && (e.preventDefault(), e.stopPropagation(), hide(0))}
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

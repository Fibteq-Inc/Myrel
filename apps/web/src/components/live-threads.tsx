import { closedThreads, liveProgress, liveThreadGroups, type LiveThreadRow, type RecentThread } from "@myrel/client";
import type { LiveThread, Project } from "@myrel/protocol";
import { useT } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleCheck, History } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { notificationsQuery } from "../lib/api";
import { cn, useRelativeTime } from "../lib/ui";
import { WaitingBadge } from "./chat/thread-status";
import { ProjectBadge } from "./project-badge";
import { PeekHover, StateIcon } from "./thread-peek";

type PickProps = {
  /** The thread open in the home page's main area, if any: its row shows as chosen. */
  selected: string | null;
  /** Picking a row opens its thread in the home page's main area. */
  onPick: (row: LiveThreadRow) => void;
};

/**
 * Threads across the person's projects that wait on them, by what they ask (a decision, a review,
 * something to unblock, a failure), then those at work, then those that replied and are not closed
 * yet: the home page's ongoing panel, and what its status bar opens on narrower screens. Resting on
 * one previews it; picking one opens it in the home page's main area; the arrow opens it in its project.
 */
export function LiveThreadList({ projects, ...pick }: { projects: Project[] } & PickProps) {
  const t = useT();
  const { decisions, reviews, blocked, failed, working, replied } = liveThreadGroups(projects);
  if (decisions.length + reviews.length + blocked.length + failed.length + working.length + replied.length === 0)
    return <p className="px-2.5 py-2 text-[13px] text-subtle">{t("projects.liveEmpty")}</p>;
  return (
    <div className="flex flex-col gap-1">
      <Group title={t("home.ongoing.decisions")} tone="text-warn" rows={decisions} {...pick} />
      <Group title={t("home.ongoing.reviews")} tone="text-warn" rows={reviews} {...pick} />
      <Group title={t("home.ongoing.blocked")} tone="text-warn" rows={blocked} {...pick} />
      <Group title={t("home.ongoing.failed")} tone="text-bad" rows={failed} {...pick} />
      <Group title={t("status.working")} tone="text-subtle" rows={working} {...pick} />
      <Group title={t("status.replied")} tone="text-subtle" rows={replied} {...pick} />
    </div>
  );
}

/** How many threads the list holds, for the panel's heading. */
export function liveThreadCount(projects: Project[]): number {
  const { waiting, working, replied } = liveThreadGroups(projects);
  return waiting.length + working.length + replied.length;
}

function Group({ title, tone, rows, ...pick }: { title: string; tone: string; rows: LiveThreadRow[] } & PickProps) {
  if (rows.length === 0) return null;
  return (
    <div>
      <h3 className={`px-2.5 pb-1 pt-2 text-[11.5px] font-medium uppercase tracking-[0.06em] ${tone}`}>
        {title} · {rows.length}
      </h3>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li key={row.thread.id}>
            <Row row={row} {...pick} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ row, selected, onPick }: { row: LiveThreadRow } & PickProps) {
  const t = useT();
  const relativeTime = useRelativeTime();
  const { project, thread } = row;
  const chosen = selected === thread.id;
  // A thread at work shows how far its plan is as a bar; "2/5" stays as the bar's label.
  const progress = thread.state === "working" ? liveProgress(thread) : null;
  return (
    <PeekHover row={row}>
      <div className={cn("group flex items-center rounded-lg", chosen ? "bg-accent-soft ring-1 ring-accent-line" : "hover:bg-hover")}>
        <button
          type="button"
          aria-current={chosen || undefined}
          onClick={() => onPick(row)}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pl-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <StateIcon state={thread.state} />
          <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={22} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13px] font-medium text-fg">{thread.title}</span>
            <span className="flex min-w-0 gap-1.5 text-xs text-subtle">
              <span className="max-w-[45%] flex-none truncate">{project.name}</span>
              <StateLabel thread={thread} />
            </span>
            {progress !== null && (
              <span
                role="progressbar"
                aria-label={thread.progress ?? undefined}
                aria-valuenow={Math.round(progress * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-line"
              >
                <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
            )}
          </span>
          <WaitingBadge count={thread.cards} />
          <time dateTime={thread.updatedAt} className="flex-none text-[11px] tabular-nums text-subtle">
            {relativeTime(thread.updatedAt)}
          </time>
        </button>
        <Link
          to="/projects/$projectId/threads/$threadId"
          params={{ projectId: project.id, threadId: thread.id }}
          aria-label={t("home.ongoing.open", { thread: thread.title })}
          title={t("home.ongoing.openShort")}
          className="mx-1 flex size-7 flex-none items-center justify-center rounded-md text-subtle outline-none hover:bg-selected hover:text-fg focus-visible:ring-1 focus-visible:ring-accent"
        >
          <ArrowUpRight size={15} aria-hidden="true" />
        </Link>
      </div>
    </PeekHover>
  );
}

/**
 * What a thread at work is doing now: the plan's step. What a waiting thread asks of the person is its
 * group's title, and its open cards are the badge, so its row names the project alone.
 */
function StateLabel({ thread }: { thread: LiveThread }) {
  const t = useT();
  const label = thread.state === "queued" ? t("projects.liveQueued") : thread.state === "working" ? (thread.step ?? t("status.working")) : null;
  if (!label) return null;
  return (
    <>
      <span aria-hidden="true">·</span>
      <span className="truncate">{label}</span>
    </>
  );
}

/** The threads last closed across the person's projects, newest first, read from their notifications. */
export function useClosedThreads(projects: Project[]): RecentThread[] {
  const { data } = useQuery(notificationsQuery);
  return useMemo(() => closedThreads(data?.notifications ?? [], projects), [data, projects]);
}

/** Recently closed threads, newest first; a row opens its thread. */
export function ClosedThreadList({ rows, onOpen }: { rows: RecentThread[]; onOpen?: () => void }) {
  const relativeTime = useRelativeTime();
  return (
    <ul className="flex flex-col">
      {rows.map(({ project, notification }) => (
        <li key={notification.id}>
          <Link
            to="/projects/$projectId/threads/$threadId"
            params={{ projectId: project.id, threadId: notification.threadId! }}
            onClick={onOpen}
            className="flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-accent"
          >
            <CircleCheck size={15} className="mt-0.5 flex-none text-ok" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] font-medium text-fg">{notification.title}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
                <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={14} />
                <span className="truncate">{project.name}</span>
                <span aria-hidden="true">·</span>
                <time dateTime={notification.createdAt} className="flex-none">
                  {relativeTime(notification.createdAt)}
                </time>
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * In the ongoing panel's heading: a button whose list of recently closed threads opens under it, on
 * hover (and on a click, for the keyboard and touch).
 */
export function RecentlyClosed({ projects }: { projects: Project[] }) {
  const t = useT();
  const rows = useClosedThreads(projects);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (rows.length === 0) return null;
  const show = () => {
    clearTimeout(timer.current);
    setOpen(true);
  };
  // A short grace, so the pointer can cross the gap between the button and the list.
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), 150);
  };
  return (
    <div className="relative" onMouseEnter={show} onMouseLeave={hide} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      {open && (
        <div
          id="home-closed"
          role="dialog"
          aria-label={t("home.closed.title")}
          className="absolute right-0 top-full z-20 mt-2 flex max-h-[min(26rem,70vh)] w-[19rem] flex-col overflow-y-auto rounded-xl border border-edge bg-menu p-1.5 shadow-[0_12px_40px_var(--color-shadow)]"
        >
          <h3 className="px-2.5 pb-1 pt-1 text-xs font-medium text-subtle">{t("home.closed.title")}</h3>
          <ClosedThreadList rows={rows} onOpen={() => setOpen(false)} />
        </div>
      )}
      <button
        type="button"
        aria-label={t("home.closed.title")}
        aria-expanded={open}
        aria-controls={open ? "home-closed" : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex size-8 items-center justify-center rounded-lg text-subtle outline-none hover:bg-hover hover:text-fg focus-visible:ring-1 focus-visible:ring-accent aria-expanded:bg-hover aria-expanded:text-fg"
      >
        <History size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

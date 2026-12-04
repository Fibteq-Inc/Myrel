import { closedThreads, liveThreadGroups, type LiveThreadRow, type RecentThread } from "@myrel/client";
import type { LiveThread, Project } from "@myrel/protocol";
import { useT } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleAlert, CircleCheck, CircleDashed, CirclePause, History, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { notificationsQuery } from "../lib/api";
import { cn, useRelativeTime } from "../lib/ui";
import { WaitingBadge } from "./chat/thread-status";
import { ProjectBadge } from "./project-badge";

type PickProps = {
  /** The thread the home composer is tagged with, if any: its row shows as chosen. */
  selected: string | null;
  /** Picking a row tags the home composer with its thread. */
  onPick: (row: LiveThreadRow) => void;
};

/**
 * Threads across the person's projects that wait on them or are at work: the home page's ongoing panel,
 * and what its status line opens on narrower screens. Picking one tags the composer with it; the arrow
 * opens it.
 */
export function LiveThreadList({ projects, ...pick }: { projects: Project[] } & PickProps) {
  const t = useT();
  const { waiting, working } = liveThreadGroups(projects);
  if (waiting.length + working.length === 0) return <p className="px-2.5 py-2 text-[13px] text-subtle">{t("projects.liveEmpty")}</p>;
  return (
    <div className="flex flex-col gap-1">
      <Group title={t("status.reviewReady")} tone="text-warn" rows={waiting} {...pick} />
      <Group title={t("status.working")} tone="text-subtle" rows={working} {...pick} />
    </div>
  );
}

/** How many threads the list holds, for the panel's heading. */
export function liveThreadCount(projects: Project[]): number {
  const { waiting, working } = liveThreadGroups(projects);
  return waiting.length + working.length;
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
  const { project, thread } = row;
  const chosen = selected === thread.id;
  return (
    <div className={cn("group flex items-center rounded-lg", chosen ? "bg-accent-soft ring-1 ring-accent-line" : "hover:bg-hover")}>
      <button
        type="button"
        aria-pressed={chosen}
        onClick={() => onPick(row)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pl-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <StateIcon state={thread.state} />
        <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={22} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-medium text-fg">{thread.title}</span>
          <span className="flex min-w-0 gap-1.5 text-xs text-subtle">
            <span className="max-w-[45%] flex-none truncate">{project.name}</span>
            <span aria-hidden="true">·</span>
            <StateLabel thread={thread} />
          </span>
        </span>
        <WaitingBadge count={thread.cards} />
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
  );
}

function StateIcon({ state }: { state: LiveThread["state"] }) {
  const props = { size: 15, "aria-hidden": true } as const;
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
  }
}

/** What the row's thread is up to: the plan's step at work, what it asks when waiting. */
function StateLabel({ thread }: { thread: LiveThread }) {
  const t = useT();
  if (thread.state === "failed") return <span className="truncate text-bad">{t("status.failed")}</span>;
  if (thread.state === "queued") return <span className="truncate">{t("projects.liveQueued")}</span>;
  if (thread.state === "waiting") {
    if (thread.cards && !thread.needs) return <span className="truncate">{t("chat.waiting", { count: thread.cards })}</span>;
    const label = thread.needs === "decision" ? t("projects.liveDecision") : thread.needs === "review" ? t("projects.liveReview") : t("status.reviewReady");
    return <span className="truncate">{label}</span>;
  }
  return (
    <>
      <span className="truncate">{thread.step ?? t("status.working")}</span>
      {thread.progress && <span className="flex-none tabular-nums">{thread.progress}</span>}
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
 * At the foot of the ongoing panel: an icon whose list of recently closed threads opens on hover (and on
 * a click, for the keyboard and touch).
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
  // A short grace, so the pointer can cross the gap between the icon and the list.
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
          className="absolute bottom-full left-0 z-20 mb-2 flex max-h-[min(26rem,70vh)] w-[19rem] flex-col overflow-y-auto rounded-xl border border-edge bg-menu p-1.5 shadow-[0_12px_40px_var(--color-shadow)]"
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

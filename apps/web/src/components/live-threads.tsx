import { liveThreadGroups, type LiveThreadRow } from "@myrel/client";
import type { LiveThread, Project } from "@myrel/protocol";
import { useT } from "@myrel/i18n/react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CircleAlert, CircleDashed, CirclePause, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { cn } from "../lib/ui";
import { WaitingBadge } from "./chat/thread-status";
import { ProjectBadge } from "./project-badge";

/** Rows a group shows before "N more". */
const GROUP_ROWS = 4;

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
  const t = useT();
  const [open, setOpen] = useState(false);
  if (rows.length === 0) return null;
  const shown = open ? rows : rows.slice(0, GROUP_ROWS);
  const hidden = rows.length - shown.length;
  return (
    <div>
      <h3 className={`px-2.5 pb-1 pt-2 text-[11.5px] font-medium uppercase tracking-[0.06em] ${tone}`}>
        {title} · {rows.length}
      </h3>
      <ul className="flex flex-col">
        {shown.map((row) => (
          <li key={row.thread.id}>
            <Row row={row} {...pick} />
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" onClick={() => setOpen(true)} className="rounded-md px-2.5 py-1.5 text-xs text-link hover:underline">
          {t("projects.liveMore", { count: hidden })}
        </button>
      )}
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
      return <LoaderCircle {...props} className="flex-none animate-spin text-accent motion-reduce:animate-none" />;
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

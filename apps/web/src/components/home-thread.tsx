import { useT } from "@myrel/i18n/react";
import type { Project } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { membersQuery } from "../lib/api";
import { ProjectProvider } from "../lib/project-context";
import { NavToggle, PaneHeader } from "./shell/shell";
import { ProjectPlace } from "./project-view";
import { ThreadPanelProvider } from "./thread/panel-state";
import { ThreadPanel } from "./thread/thread-panel";

/**
 * A thread picked on the home page, in the home chat's place: the same panel as in its project, with a
 * bar above it that leads back to the home chat and says how many cards wait there. Only this thread's
 * project is connected, and only while it is open. Esc (outside a text field or a dialog) goes back too.
 */
export function HomeThread({
  projectId,
  threadId,
  projects,
  me,
  cards,
  onClose,
}: {
  projectId: string;
  threadId: string;
  projects: Project[];
  me: string;
  /** Cards waiting at the end of the home chat. */
  cards: number;
  onClose: () => void;
}) {
  const t = useT();
  const project = projects.find((p) => p.id === projectId);
  const { data: members = [] } = useQuery({ ...membersQuery(projectId), enabled: !!project });
  // The output open in the thread's Outputs tab; on the home page it is not part of the address.
  const [output, setOutput] = useState<{ id?: string; version?: number }>({});
  const place = useMemo(() => ({ projectId, threadId }), [projectId, threadId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=listbox], dialog")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <section aria-label={t("home.thread.label")} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className="gap-2">
        <NavToggle />
        <button
          type="button"
          onClick={onClose}
          className="-ml-1.5 flex h-8 min-w-0 items-center gap-1 rounded-lg pl-1 pr-2.5 text-[13.5px] font-medium text-link outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ChevronLeft size={17} aria-hidden="true" className="flex-none" />
          <span className="truncate">{t("home.thread.back")}</span>
        </button>
        {cards > 0 && (
          <span className="flex-none rounded-full border border-warn-line bg-warn-soft px-2 text-[11.5px] leading-5 text-warn">
            {t("home.thread.cards", { count: cards })}
          </span>
        )}
        <span className="ml-auto hidden flex-none text-[11.5px] text-subtle lg:inline">{t("home.thread.escHint")}</span>
      </PaneHeader>
      {project ? (
        <ProjectPlace.Provider value={place}>
          <ProjectProvider project={project} members={members}>
            <ThreadPanelProvider>
              <ThreadPanel
                key={threadId}
                threadId={threadId}
                me={me}
                artifact={output.id}
                version={output.version}
                onOpenArtifact={(id, version) => setOutput({ id, version })}
                home={{ onClose }}
              />
            </ThreadPanelProvider>
          </ProjectProvider>
        </ProjectPlace.Provider>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-subtle">
          <p>{t("thread.missing")}</p>
          <button type="button" onClick={onClose} className="text-link hover:underline">
            {t("home.thread.back")}
          </button>
        </div>
      )}
    </section>
  );
}

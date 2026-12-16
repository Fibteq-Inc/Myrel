import { useT } from "@myrel/i18n/react";
import type { Project } from "@myrel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { membersQuery, projectsQuery } from "../lib/api";
import { ProjectProvider, useProjectContext } from "../lib/project-context";
import { NavToggle, PaneHeader } from "./shell/shell";
import { ProjectPlace } from "./project-view";
import { ThreadPanelProvider } from "./thread/panel-state";
import { ThreadPanel } from "./thread/thread-panel";

/**
 * A thread picked on the home page, in the home chat's place: the same panel as in its project, with a
 * bar above it that leads back to the home chat, and to the cards that wait in other places. Only this thread's
 * project is connected, and only while it is open. Esc (outside a text field or a dialog) goes back too.
 */
export function HomeThread({
  projectId,
  threadId,
  projects,
  me,
  cards,
  onCards,
  onClose,
}: {
  projectId: string;
  threadId: string;
  projects: Project[];
  me: string;
  /** Cards waiting anywhere but in this thread, whose own it points to itself. */
  cards: number;
  /** Back to the home chat, at its list of waiting cards. */
  onCards: () => void;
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
          <button
            type="button"
            onClick={onCards}
            title={t("home.thread.cardsHint")}
            className="flex-none rounded-full border border-warn-line bg-warn-soft px-2 text-[11.5px] leading-5 text-warn outline-none transition-colors hover:bg-warn-strong focus-visible:ring-2 focus-visible:ring-accent"
          >
            {t("home.thread.cards", { count: cards })}
          </button>
        )}
        <span className="ml-auto hidden flex-none text-[11.5px] text-subtle lg:inline">{t("home.thread.escHint")}</span>
      </PaneHeader>
      {project ? (
        <ProjectPlace.Provider value={place}>
          <ProjectProvider project={project} members={members}>
            <CardsAnswered threadId={threadId} />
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

/** The project list writes a moment after a card is answered: asked again then, so the cards counted around the thread follow at once. */
const LIST_SETTLES_MS = 1_000;

/** Asks for the project list again when a card comes or is answered in the open thread, ahead of its next poll. */
function CardsAnswered({ threadId }: { threadId: string }) {
  const { state } = useProjectContext();
  const queryClient = useQueryClient();
  const waiting = state.threads[threadId]?.summary?.waiting;
  const before = useRef(waiting);
  useEffect(() => {
    const known = before.current;
    before.current = waiting;
    if (known === undefined || known === waiting) return;
    const id = setTimeout(() => void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }), LIST_SETTLES_MS);
    return () => clearTimeout(id);
  }, [waiting, queryClient]);
  return null;
}

import { useT } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { LoaderCircle, X } from "lucide-react";
import { createContext, type ReactNode, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { projectQuery } from "../lib/api";
import { IconButton } from "../lib/ui";
import { ProjectSettings, type ProjectSettingsTab, roleKey } from "./project-settings";
import type { ProjectSearch } from "./project-view";

/** What the dialog opens on: a tab, and the result of a GitHub or connector sign-in that came back to it. */
type Opening = { tab: ProjectSettingsTab; github?: string; connectorId?: string; connectorResult?: string };

const SettingsDialogContext = createContext<((tab?: ProjectSettingsTab) => void) | null>(null);

/**
 * Lets anything inside a project open its settings in a dialog over the page. A link with `?settings=`
 * (older settings pages, GitHub and connector sign-ins) opens it too, once: the param is then dropped.
 */
export function ProjectSettingsDialogProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const search = useSearch({ strict: false }) as ProjectSearch;
  const navigate = useNavigate();
  // What it opens on, or null while closed.
  const [open, setOpen] = useState<Opening | null>(null);
  const show = useCallback((tab: ProjectSettingsTab = "general") => setOpen({ tab }), []);
  useEffect(() => {
    if (!search.settings) return;
    setOpen({ tab: search.settings, github: search.github, connectorId: search.connectorId, connectorResult: search.connectorResult });
    void navigate({
      to: ".",
      search: ((prev: Record<string, unknown>) => ({ ...prev, settings: undefined, github: undefined, connectorId: undefined, connectorResult: undefined })) as never,
      replace: true,
    });
  }, [search.settings, search.github, search.connectorId, search.connectorResult, navigate]);
  return (
    <SettingsDialogContext.Provider value={show}>
      {children}
      {open && <ProjectSettingsDialog projectId={projectId} opening={open} onClose={() => setOpen(null)} />}
    </SettingsDialogContext.Provider>
  );
}

/** Opens the current project's settings dialog, on its general tab unless told otherwise. */
export function useOpenProjectSettings() {
  const open = useContext(SettingsDialogContext);
  if (!open) throw new Error("useOpenProjectSettings must be used inside <ProjectSettingsDialogProvider>");
  return open;
}

function ProjectSettingsDialog({
  projectId,
  opening,
  onClose,
}: {
  projectId: string;
  opening: Opening;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { data: project } = useQuery(projectQuery(projectId));
  const t = useT();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      {...{ closedby: "any" }}
      aria-labelledby="project-settings-title"
      // StrictMode runs the effect twice in development: the first close() fires its event after showModal() reopened it.
      onClose={(e) => !e.currentTarget.open && onClose()}
      // A click on the backdrop lands on the dialog itself (for browsers without closedby).
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-auto max-h-[min(860px,calc(100dvh-48px))] h-[min(720px,calc(100dvh-48px))] w-[min(880px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60 max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none open:flex"
    >
      <header className="flex h-14 flex-none items-center gap-3 border-b border-line pl-5 pr-3">
        <div className="flex min-w-0 flex-1 flex-col leading-tight">
          <h2 id="project-settings-title" className="truncate text-[15px] font-semibold">
            {project ? t("projectSettings.dialogTitle", { name: project.name }) : t("chat.projectSettings")}
          </h2>
          {project && (
            <span className="text-xs text-subtle">
              {t("projectSettings.youAre", { role: t(roleKey(project.role)) })}
            </span>
          )}
        </div>
        <IconButton type="button" onClick={onClose} aria-label={t("projectSettings.close")} title={t("projectSettings.close")} className="size-9">
          <X size={17} />
        </IconButton>
      </header>
      <Suspense
        fallback={
          <div className="flex flex-1 justify-center py-16 text-subtle">
            <LoaderCircle size={20} className="animate-spin" aria-label={t("common.loading")} />
          </div>
        }
      >
        <ProjectSettings
          projectId={projectId}
          initialTab={opening.tab}
          github={opening.github}
          connectorId={opening.connectorId}
          connectorResult={opening.connectorResult}
        />
      </Suspense>
    </dialog>
  );
}

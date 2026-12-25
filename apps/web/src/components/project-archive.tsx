import { useT } from "@myrel/i18n/react";
import type { Project } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Archive, ArchiveRestore, ChevronRight } from "lucide-react";
import { useState } from "react";
import { api, archivedProjectsQuery, projectQuery, projectsQuery } from "../lib/api";
import { useOrgScope } from "../lib/org-scope";
import { cn, errorMessage, GhostButton } from "../lib/ui";
import { ProjectBadge } from "./project-badge";
import { Section } from "./settings";
import { ConfirmDialog } from "./ui/confirm-dialog";

function useArchive(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (archived: boolean) => api.archiveProject(projectId, archived),
    onSuccess: async (project) => {
      queryClient.setQueryData(projectQuery(projectId).queryKey, project);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: archivedProjectsQuery.queryKey }),
      ]);
    },
  });
}

/** Across the top of an archived project: what that means, and the way back for those who may. */
export function ArchivedBanner({ project }: { project: Project }) {
  const t = useT();
  const archive = useArchive(project.id);
  if (!project.archivedAt) return null;
  const canManage = project.role === "owner" || project.role === "admin";
  return (
    <div role="status" className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-warn-line bg-warn-soft px-4 py-2 text-[13px]">
      <Archive size={15} className="flex-none text-warn" aria-hidden="true" />
      <p className="min-w-0 flex-1">{archive.error ? errorMessage(archive.error, t) : t(canManage ? "archiveProject.banner" : "archiveProject.bannerMember")}</p>
      {canManage && (
        <GhostButton type="button" disabled={archive.isPending} onClick={() => archive.mutate(false)} className="h-8 flex-none px-3">
          {t("archiveProject.restore")}
        </GhostButton>
      )}
    </div>
  );
}

/** In the General settings: archives the project, or restores an archived one. Owners and admins. */
export function ArchiveSection({ project }: { project: Project }) {
  const t = useT();
  const archive = useArchive(project.id);
  const [confirming, setConfirming] = useState(false);
  const archived = !!project.archivedAt;
  return (
    <Section title={t("archiveProject.title")}>
      <div className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3 sm:flex-row sm:items-center">
        <p className="flex-1 text-[13px] text-muted">
          {archived && archive.error ? errorMessage(archive.error, t) : t(archived ? "archiveProject.restoreDescription" : "archiveProject.description")}
        </p>
        <GhostButton
          type="button"
          disabled={archive.isPending}
          onClick={() => (archived ? archive.mutate(false) : setConfirming(true))}
          className="h-8 flex-none px-3"
        >
          {archived ? <ArchiveRestore size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />}
          {t(archived ? "archiveProject.restore" : "archiveProject.button")}
        </GhostButton>
      </div>
      {confirming && (
        <ConfirmDialog
          title={t("archiveProject.confirmTitle", { name: project.name })}
          body={t("archiveProject.confirmBody")}
          confirmLabel={t("archiveProject.button")}
          busyLabel={t("archiveProject.archiving")}
          busy={archive.isPending}
          error={archive.error ? errorMessage(archive.error, t) : undefined}
          onConfirm={() => archive.mutate(true, { onSuccess: () => setConfirming(false) })}
          onClose={() => setConfirming(false)}
        />
      )}
    </Section>
  );
}

/** At the end of the sidebar's projects: the archived ones, folded, and nothing when there are none. */
export function SidebarArchived({ current }: { current?: string }) {
  const t = useT();
  const { data: all = [] } = useQuery(archivedProjectsQuery);
  const { inScope } = useOrgScope();
  const [open, setOpen] = useState(false);
  const projects = inScope(all);
  if (projects.length === 0) return null;
  return (
    <li className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 w-full items-center gap-1.5 rounded-lg px-1.5 text-[12.5px] text-subtle hover:bg-hover hover:text-fg"
      >
        <ChevronRight size={13} className={cn("flex-none transition-transform", open && "rotate-90")} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-left">{t("archiveProject.list")}</span>
        <span className="flex-none pr-1 tabular-nums">{projects.length}</span>
      </button>
      {open && (
        <ul>
          {projects.map((p) => (
            <li key={p.id}>
              <Link
                to="/projects/$projectId"
                params={{ projectId: p.id }}
                className={cn("flex h-9 items-center gap-2 rounded-lg pl-6 pr-2 text-[13.5px] text-subtle hover:bg-hover hover:text-fg", p.id === current && "bg-selected text-fg")}
              >
                <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={20} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

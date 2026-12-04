import { useT } from "@myrel/i18n/react";
import type { Project } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { Cloud, Folder } from "lucide-react";
import { workspaceQuery, workspacesQuery } from "../lib/api";
import { useOpenProjectSettings } from "./project-settings-dialog";
import { OnlineDot } from "./runners";

/**
 * Header control: the project's local folder and whether its computer is online, at a glance. It opens
 * the Work tab of the project's settings, where the folders are listed and changed.
 */
export function WorkspaceButton({ project }: { project: Project }) {
  const t = useT();
  const openSettings = useOpenProjectSettings();
  const { data: workspace, isPending } = useQuery(workspaceQuery(project.id));
  const { data: workspaces = [] } = useQuery({ ...workspacesQuery(project.id), enabled: !!workspace });

  if (isPending) return null;
  const canEdit = project.role === "owner" || project.role === "admin";
  if (!workspace && !canEdit) return null;

  return (
    <button
      type="button"
      onClick={() => openSettings("work")}
      title={
        workspace
          ? t("localFolder.pathOn", { path: workspace.path, computer: workspace.runnerName })
          : t("localFolder.cloudHint")
      }
      className="flex h-8 max-w-[260px] items-center gap-2 rounded-lg border border-edge bg-raised px-2.5 text-[13px] text-fg hover:bg-hover"
    >
      {workspace ? (
        <>
          <OnlineDot online={workspace.online} />
          <Folder size={14} className="flex-none text-muted" aria-hidden="true" />
          <span className="truncate">{folderName(workspace.path)}</span>
          {workspaces.length > 1 && (
            <span className="flex-none text-xs text-subtle" title={t("localFolder.computers", { count: workspaces.length })}>
              +{workspaces.length - 1}
            </span>
          )}
          <span className="sr-only">{workspace.online ? t("localFolder.connected") : t("localFolder.computerOffline")}</span>
        </>
      ) : (
        <>
          <Cloud size={14} className="flex-none text-muted" aria-hidden="true" />
          <span className="hidden sm:inline">{t("localFolder.cloud")}</span>
        </>
      )}
    </button>
  );
}

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

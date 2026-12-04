import { useT } from "@myrel/i18n/react";
import { CLI_NAMES, type Project, type ProjectWorkspace } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder, FolderPlus, X } from "lucide-react";
import { useState } from "react";
import { api, runnersQuery, workspaceQuery, workspacesQuery } from "../lib/api";
import { useFormat } from "../lib/format";
import { Button, errorMessage, GhostButton, IconButton } from "../lib/ui";
import { FolderPicker, folderPickerBlocker } from "./folder-picker";
import { WorkspaceForm } from "./local-folder";
import { memoryLow, OnlineDot, usageSummary } from "./runners";
import { Badge, List, Notice, Row, Section } from "./settings";

/**
 * The folders on the person's computers the project's agent may work in: on each computer in the
 * project, its main folder and any others. Anything outside them, Claude Code asks about in the
 * thread first. Members who cannot change them still see every computer here.
 */
export function ProjectFolders({ project, canManage }: { project: Project; canManage: boolean }) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const { data: workspaces = [], isPending } = useQuery(workspacesQuery(project.id));
  const { data: runners = [] } = useQuery({ ...runnersQuery, enabled: canManage });
  // connect: the folder form, on the computer it was opened from; pick: browsing for another folder on one computer.
  const [mode, setMode] = useState<
    { kind: "idle" } | { kind: "connect"; workspace: ProjectWorkspace | null } | { kind: "pick"; runnerId: string }
  >({ kind: "idle" });

  const refresh = () => queryClient.invalidateQueries({ queryKey: workspaceQuery(project.id).queryKey });
  const add = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.addWorkspaceFolder(project.id, path, runnerId),
    onSuccess: async () => {
      await refresh();
      setMode({ kind: "idle" });
    },
  });
  const remove = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.removeWorkspaceFolder(project.id, path, runnerId),
    onSuccess: refresh,
  });

  if (isPending) return null;
  const description = (
    <>
      {t("projectFolders.description")}
      {!canManage && ` ${t("projectFolders.readOnly")}`}
    </>
  );

  if (workspaces.length === 0 || mode.kind === "connect") {
    const workspace = mode.kind === "connect" ? mode.workspace : null;
    return (
      <Section title={t("projectFolders.title")} description={description}>
        {mode.kind === "connect" ? (
          <div className="rounded-xl border border-line bg-raised p-4">
            <WorkspaceForm project={project} workspace={workspace} onDone={() => setMode({ kind: "idle" })} />
          </div>
        ) : (
          <>
            <p className="text-[13px] text-subtle">{t("projectFolders.cloud")}</p>
            {canManage && (
              <Button type="button" onClick={() => setMode({ kind: "connect", workspace: null })}>
                {t("projectFolders.connect")}
              </Button>
            )}
          </>
        )}
      </Section>
    );
  }

  const several = workspaces.length > 1;
  const main = workspaces.find((w) => w.isDefault) ?? workspaces[0]!;
  return (
    <Section title={t("projectFolders.title")} description={description}>
      {several && <p className="text-[13px] text-subtle">{t("localFolder.severalHint")}</p>}
      {workspaces.map((workspace) => {
        // Folders are browsed through the computer's runner, so only its owner adds them.
        const runner = runners.find((r) => r.id === workspace.runnerId);
        const blocker = runner ? folderPickerBlocker(runner, t) : null;
        const picking = mode.kind === "pick" && mode.runnerId === workspace.runnerId;
        return (
          <div key={workspace.runnerId} className="flex flex-col gap-2">
            <List empty="">
              {[
                <Row key="main">
                  <Folder size={16} className="flex-none text-muted" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[13px] font-medium">
                      <OnlineDot online={workspace.online} />
                      <span className="truncate">{folderName(workspace.path)}</span>
                      <span className="flex-none text-xs font-normal text-subtle">
                        {t("projectFolders.main")} ·{" "}
                        {t("projectFolders.mainHint", { computer: workspace.runnerName, cli: CLI_NAMES[workspace.cli] ?? workspace.cli })}
                        {!workspace.online && ` · ${t("localFolder.offline")}`}
                        {workspace.online && workspace.stats && (
                          <span className={`tabular-nums ${memoryLow(workspace.stats) ? "text-bad" : ""}`}> · {usageSummary(workspace.stats, t, format)}</span>
                        )}
                      </span>
                      {several && workspace.isDefault && <Badge>{t("localFolder.default")}</Badge>}
                    </div>
                    <FolderPath path={workspace.path} />
                  </div>
                  {canManage && (
                    <GhostButton type="button" onClick={() => setMode({ kind: "connect", workspace })}>
                      {t("projectFolders.change")}
                    </GhostButton>
                  )}
                </Row>,
                ...workspace.folders.map((path) => (
                  <Row key={path}>
                    <Folder size={16} className="flex-none text-subtle" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[13px] font-medium">
                        <span className="truncate">{folderName(path)}</span>
                        <span className="flex-none text-xs font-normal text-subtle">{t("projectFolders.other")}</span>
                      </div>
                      <FolderPath path={path} />
                    </div>
                    {canManage && (
                      <IconButton
                        type="button"
                        className="size-8 flex-none"
                        aria-label={t("projectFolders.remove", { path })}
                        title={t("projectFolders.remove", { path })}
                        disabled={remove.isPending}
                        onClick={() => remove.mutate({ path, runnerId: workspace.runnerId })}
                      >
                        <X size={15} />
                      </IconButton>
                    )}
                  </Row>
                )),
              ]}
            </List>
            {canManage &&
              runner &&
              (picking ? (
                <div className="rounded-xl border border-line bg-raised p-3">
                  <FolderPicker
                    runner={runner}
                    onShared={(path) => add.mutate({ path, runnerId: workspace.runnerId })}
                    onCancel={() => setMode({ kind: "idle" })}
                  />
                </div>
              ) : blocker ? (
                <p className="text-[13px] text-subtle">{blocker}</p>
              ) : (
                <GhostButton
                  type="button"
                  className="flex items-center gap-2 self-start"
                  onClick={() => setMode({ kind: "pick", runnerId: workspace.runnerId })}
                >
                  <FolderPlus size={15} aria-hidden="true" />
                  {several ? t("projectFolders.addOn", { computer: workspace.runnerName }) : t("projectFolders.add")}
                </GhostButton>
              ))}
          </div>
        );
      })}
      <p className="text-[13px] text-subtle">
        {main.cli === "claude" ? t("projectFolders.asksClaude") : t("projectFolders.asksOther", { cli: CLI_NAMES[main.cli] ?? main.cli })}
      </p>
      {(add.error || remove.error) && <Notice>{errorMessage(add.error ?? remove.error, t)}</Notice>}
    </Section>
  );
}

/** A long path keeps its end in view: that is the part that tells folders apart. */
function FolderPath({ path }: { path: string }) {
  return (
    <div className="mt-0.5 truncate font-mono text-[12px] text-subtle [direction:rtl] [text-align:left]" title={path}>
      <bdi>{path}</bdi>
    </div>
  );
}

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

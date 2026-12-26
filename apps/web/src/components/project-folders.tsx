import { ownWorkspaces, PARALLEL_MODES, parallelInput, parallelMode, threadStart } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import {
  CLI_NAMES,
  type CliId,
  type CliModelDefault,
  type CloudCli,
  effortsFor,
  type Project,
  type ProjectWorkspace,
  type Runner,
  type TaskTarget,
} from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpToLine, Folder, FolderMinus, FolderPlus, FolderX, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api, projectSettingsQuery, runnersQuery, tourQuery, workspaceQuery, workspacesQuery } from "../lib/api";
import { useFormat } from "../lib/format";
import { Button, cn, errorMessage, GhostButton } from "../lib/ui";
import { cliName, effortName } from "./chat/cli-picker";
import { CloudEnvFields } from "./cloud-env";
import { CloudNetworkField } from "./cloud-network";
import { FolderPicker, folderPickerBlocker } from "./folder-picker";
import { CliDefaultFields, hasModels, SaveState, useProjectModel, useSaveSettings } from "./project-settings-parts";
import { memoryLow, OnlineDot, RunnerIcon, usageSummary } from "./runners";
import { Badge, Field, HowItWorks, Notice, Section, Select } from "./settings";
import { useConfirm } from "./ui/confirm";
import { Menu, MenuItem } from "./ui/menu";

const SELECT = "ui-select h-8 min-w-0 rounded-lg border border-edge bg-panel px-2.5 text-[13px] text-fg outline-none focus:border-accent";

const TASK_TARGETS: TaskTarget[] = ["auto", "local", "cloud"];

/**
 * Where the project's threads run, with what and in which order, first on the Work tab: a line saying
 * where a new thread would start right now, the choice of place (ProjectSettings.taskTarget), then the
 * computers and the cloud in the order a new thread tries them. A computer's line opens to its CLI
 * (the folder's, ProjectWorkspace.cli), that CLI's model, effort and login (the project's defaults,
 * ProjectSettings.cliModels) and its folders. Only the computer's owner changes those, since they come
 * from its runner; other members see them.
 */
export function ThreadPlaces({ project, canManage }: { project: Project; canManage: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(project.id));
  const save = useSaveSettings(project.id);
  const { cloudModel, onServerProvider } = useProjectModel(project.id);
  const { data: workspaces = [], isPending } = useQuery(workspacesQuery(project.id));
  // Only the viewer's own computers: the ones that take their threads, and whose folders and CLIs they can change.
  const { data: runners = [], isPending: runnersPending } = useQuery(runnersQuery);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (row: string) => setOpen(open === row ? null : row);
  const [joining, setJoining] = useState(false);

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceQuery(project.id).queryKey }),
      // The first folder makes the offer to get to know the project due.
      queryClient.invalidateQueries({ queryKey: tourQuery(project.id).queryKey }),
    ]);
  const addFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.addWorkspaceFolder(project.id, path, runnerId),
    onSuccess: refresh,
  });
  const removeFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.removeWorkspaceFolder(project.id, path, runnerId),
    onSuccess: refresh,
  });
  // A computer's main folder and CLI go together: changing one sends both, and a new computer joins this way.
  const setMain = useMutation({
    mutationFn: (input: { runnerId: string; path: string; cli: CliId }) => api.setWorkspace(project.id, { ...input, add: true }),
    onSuccess: async () => {
      await refresh();
      setJoining(false);
    },
  });
  // Stops sharing a folder on the person's computer, for every project (as on Devices).
  const unshare = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.unshareRunnerFolder(runnerId, path),
    onSuccess: () => Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey })]),
  });
  // The first computer of the order is the project's default one.
  const makeFirst = useMutation({ mutationFn: (runnerId: string) => api.setDefaultWorkspace(project.id, runnerId), onSuccess: refresh });
  const removeComputer = useMutation({ mutationFn: (runnerId: string) => api.clearWorkspace(project.id, runnerId), onSuccess: refresh });
  const error = addFolder.error ?? removeFolder.error ?? setMain.error ?? unshare.error ?? makeFirst.error ?? removeComputer.error;

  if (isPending || runnersPending) return null;
  const target = settings.taskTarget;
  const runnerIds = runners.map((r) => r.id);
  const own = ownWorkspaces(workspaces, runnerIds);
  const others = workspaces.filter((w) => !own.includes(w));
  const outside = runners.filter((r) => !workspaces.some((w) => w.runnerId === r.id));
  const cloudSummary = [t(`projectSettings.cloudCli.${settings.cloudCli}`), cloudModel, settings.cloudNetwork.mode === "limited" && t("projectSettings.cloudNetwork.limited")]
    .filter(Boolean)
    .join(" · ");
  const summaryOf = (w: ProjectWorkspace) => computerSummary(w, runners.find((r) => r.id === w.runnerId), settings.cliModels[w.cli], t);

  const askRemove = async (workspace: ProjectWorkspace) => {
    const ok = await confirm({
      title: t("projectFolders.removeComputerTitle", { computer: workspace.runnerName }),
      body: t("projectFolders.removeComputerBody"),
      action: t("projectFolders.removeComputerAction"),
      danger: true,
    });
    if (ok) removeComputer.mutate(workspace.runnerId);
  };
  const askUnshare = async (workspace: ProjectWorkspace, path: string) => {
    const computer = workspace.runnerName;
    const ok = await confirm({
      title: t("projectFolders.stopSharingTitle", { name: folderName(path), computer }),
      body: t(path === workspace.path ? "projectFolders.stopSharingMainBody" : "projectFolders.stopSharingBody", { computer }),
      action: t("projectFolders.stopSharingAction"),
      danger: true,
    });
    if (ok) unshare.mutate({ path, runnerId: workspace.runnerId });
  };
  const row = (workspace: ProjectWorkspace, place: number | null) => (
    <ComputerRow
      key={workspace.runnerId}
      place={target === "cloud" ? null : place}
      dimmed={target === "cloud"}
      workspace={workspace}
      runner={runners.find((r) => r.id === workspace.runnerId)}
      summary={summaryOf(workspace)}
      shared={workspaces.some((w) => w.runnerId !== workspace.runnerId && w.cli === workspace.cli)}
      value={settings.cliModels[workspace.cli] ?? { model: null, effort: null }}
      canManage={canManage}
      open={open === workspace.runnerId}
      onToggle={() => toggle(workspace.runnerId)}
      busy={setMain.isPending || addFolder.isPending}
      onModel={(next) => save.mutate({ cliModels: { [workspace.cli]: next } })}
      onMain={(path, cli) => setMain.mutateAsync({ runnerId: workspace.runnerId, path, cli })}
      onAdd={(path) => addFolder.mutateAsync({ path, runnerId: workspace.runnerId })}
      onRemoveFolder={(path) => removeFolder.mutate({ path, runnerId: workspace.runnerId })}
      onUnshare={(path) => void askUnshare(workspace, path)}
      onMakeFirst={place !== null && place > 1 ? () => makeFirst.mutate(workspace.runnerId) : undefined}
      onRemove={() => void askRemove(workspace)}
    />
  );

  return (
    <Section title={t("projectSettings.threads")} description={t("projectSettings.threadsDescription")}>
      <StartLine target={target} workspaces={workspaces} runnerIds={runnerIds} summaryOf={summaryOf} cloudSummary={cloudSummary} />

      <div className="space-y-2">
        <h3 className="text-[13px] font-medium text-muted">{t("projectSettings.tasks")}</h3>
        <div role="radiogroup" aria-label={t("projectSettings.tasks")} className="grid grid-cols-3 gap-1 rounded-lg border border-edge bg-panel p-1">
          {TASK_TARGETS.map((value) => (
            <label
              key={value}
              className={cn(
                "relative flex min-w-0 items-center justify-center rounded-md px-2 py-1.5 text-center text-[13px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent",
                target === value ? "bg-accent-soft font-medium text-fg ring-1 ring-accent" : "text-muted",
                canManage ? "cursor-pointer" : "opacity-70",
                canManage && target !== value && "hover:bg-hover hover:text-fg",
              )}
            >
              <input
                type="radio"
                name="project-task-target"
                className="sr-only"
                checked={target === value}
                disabled={!canManage}
                onChange={() => save.mutate({ taskTarget: value })}
              />
              {t(`projectSettings.where.${value}`)}
            </label>
          ))}
        </div>
        <p className="text-xs text-subtle">{t(`projectSettings.where.${target}Hint`)}</p>
      </div>

      <ol className="divide-y divide-line rounded-xl border border-line bg-raised">
        {own.map((w, i) => row(w, i + 1))}
        <PlaceRow
          id="project-cloud"
          place={target === "local" ? null : target === "cloud" ? 1 : own.length + 1}
          dimmed={target === "local"}
          name={t("projectSettings.cloudRow")}
          summary={target === "local" ? t("projectSettings.cloudUnused") : cloudSummary}
          open={open === "cloud"}
          onToggle={() => toggle("cloud")}
          canManage={canManage}
        >
          <div className="space-y-3 p-4">
            <Field label={t("projectSettings.cloudCli")} hint={t("projectSettings.cloudCliHint")}>
              <Select value={settings.cloudCli} onChange={(e) => save.mutate({ cloudCli: e.target.value as CloudCli })} disabled={!canManage}>
                <option value="opencode">{t("projectSettings.cloudCli.opencode")}</option>
                <option value="claude">{t("projectSettings.cloudCli.claude")}</option>
                <option value="codex">{t("projectSettings.cloudCli.codex")}</option>
              </Select>
            </Field>
            <p className="text-xs text-subtle">{t(onServerProvider ? "projectSettings.cloudModelServerHint" : "projectSettings.cloudModelOwnHint")}</p>
            <CloudNetworkField value={settings.cloudNetwork} disabled={!canManage} onChange={(cloudNetwork) => save.mutate({ cloudNetwork })} />
            {settings.cloudEnv && <CloudEnvFields value={settings.cloudEnv} disabled={!canManage} onChange={(cloudEnv) => save.mutateAsync({ cloudEnv })} />}
          </div>
        </PlaceRow>
        {others.map((w) => row(w, null))}
      </ol>

      {canManage &&
        (runners.length === 0 ? (
          workspaces.length === 0 && (
            <div className="flex flex-col items-start gap-2 text-[13px]">
              <p className="text-body">{t("localFolder.connectFirst")}</p>
              <Link to="/devices" className="font-medium text-accent hover:underline">
                {t("localFolder.connectComputer")}
              </Link>
            </div>
          )
        ) : joining && outside.length > 0 ? (
          <JoinComputer
            computers={outside}
            busy={setMain.isPending}
            onSave={(runnerId, path, cli) => setMain.mutate({ runnerId, path, cli })}
            onCancel={() => setJoining(false)}
          />
        ) : (
          outside.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <GhostButton type="button" className="flex items-center gap-1.5 border border-dashed border-edge" onClick={() => setJoining(true)}>
                <Plus size={15} aria-hidden="true" />
                {t("projectFolders.addComputer")}
              </GhostButton>
              <span className="min-w-0 truncate text-xs text-subtle">{t("projectFolders.canJoin", { names: outside.map((r) => r.name).join(", ") })}</span>
            </div>
          )
        ))}

      {workspaces.length > 0 && (
        <HowItWorks>
          <p>{t("projectFolders.howDefault")}</p>
          <p>{t("projectFolders.howFolders")}</p>
          <p>{t("projectFolders.howShare")}</p>
          <p>{t("projectFolders.howAsk")}</p>
        </HowItWorks>
      )}
      {error && <Notice>{errorMessage(error, t)}</Notice>}
      <SaveState save={save} />
    </Section>
  );
}

/** Where a thread the viewer opens now would start, with what, and what takes over when that is off. */
function StartLine({
  target,
  workspaces,
  runnerIds,
  summaryOf,
  cloudSummary,
}: {
  target: TaskTarget;
  workspaces: ProjectWorkspace[];
  runnerIds: string[];
  summaryOf: (workspace: ProjectWorkspace) => string;
  cloudSummary: string;
}) {
  const t = useT();
  const start = threadStart(target, workspaces, runnerIds);
  const names = (list: ProjectWorkspace[]) => list.map((w) => w.runnerName);
  const next = start.kind === "computer" ? [...names(start.next), ...(start.thenCloud ? [t("projectSettings.cloudRow")] : [])] : [];
  const notes = [
    start.skipped.length > 0 && t("projectSettings.start.skipped", { names: names(start.skipped).join(", ") }),
    start.kind === "computer" && (next.length > 0 ? t("projectSettings.start.next", { names: next.join(", ") }) : t("projectSettings.start.nextNone")),
    start.kind !== "computer" && start.why === "notOwn" && t("projectSettings.start.notOwn"),
    start.kind !== "computer" && start.why === "noComputer" && t("projectSettings.start.noComputer"),
  ].filter(Boolean);
  return (
    <div
      role="status"
      className={cn("rounded-xl border px-4 py-3", start.kind === "none" ? "border-warn-line bg-warn-soft" : "border-accent-line bg-accent-soft")}
    >
      <p className="text-xs text-muted">{t(start.kind === "none" ? "projectSettings.start.none" : "projectSettings.start.title")}</p>
      {start.kind !== "none" && (
        <p className="mt-0.5 text-[14px] text-body">
          <span className="font-semibold text-fg">{start.kind === "computer" ? start.workspace.runnerName : t("projectSettings.cloudRow")}</span>
          {` · ${start.kind === "computer" ? summaryOf(start.workspace) : cloudSummary}`}
        </p>
      )}
      {notes.map((note) => (
        <p key={String(note)} className="mt-0.5 text-xs text-muted">
          {note}
        </p>
      ))}
    </div>
  );
}

/** What a computer's threads run with, in one line: its CLI, that CLI's login when not its own, model and effort. */
function computerSummary(workspace: ProjectWorkspace, runner: Runner | undefined, value: CliModelDefault | undefined, t: ReturnType<typeof useT>): string {
  const cli = runner?.clis.find((c) => c.id === workspace.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, value?.model ?? null);
  return [
    cliName(workspace.cli),
    value?.account && (cli?.accounts?.find((a) => a.id === value.account)?.name ?? value.account),
    value?.model ? (models.find((m) => m.id === value.model)?.name ?? value.model) : t("projectSettings.cliPicksModel", { cli: cliName(workspace.cli) }),
    value?.effort && (efforts.length === 0 || efforts.includes(value.effort)) && effortName(value.effort, t),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One place threads can run, with its number in the order: its name and what it runs with, opened to change it. */
function PlaceRow({
  id,
  place,
  dimmed,
  name,
  mark,
  aside,
  summary,
  open,
  onToggle,
  canManage,
  children,
}: {
  id: string;
  /** Its number in the order a new thread of the viewer tries; null when it takes none. */
  place: number | null;
  dimmed: boolean;
  name: string;
  /** After the name: whether the computer is on. */
  mark?: ReactNode;
  /** On the right: how busy the computer is. */
  aside?: ReactNode;
  summary: string;
  open: boolean;
  onToggle: () => void;
  canManage: boolean;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li className="group">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className={cn("flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover group-first:rounded-t-xl", !open && "group-last:rounded-b-xl")}
      >
        <span
          aria-hidden={place === null}
          className={cn("grid size-6 flex-none place-items-center rounded-full bg-selected text-xs tabular-nums text-muted", dimmed && "opacity-50")}
        >
          {place ?? "–"}
        </span>
        <span className={cn("min-w-0 flex-1", dimmed && "opacity-60")}>
          <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-fg">
            <span className="truncate">{name}</span>
            {mark}
          </span>
          <span className="mt-0.5 block truncate text-[13px] text-muted">{summary}</span>
        </span>
        {aside}
        <span className="flex-none text-xs text-accent">{t(open ? "projectSettings.cliClose" : canManage ? "projectSettings.cliChange" : "projectSettings.show")}</span>
      </button>
      {open && (
        <div id={id} className="border-t border-line bg-panel group-last:rounded-b-xl">
          {children}
        </div>
      )}
    </li>
  );
}

/** One computer of the project: its CLI, model, effort and login, then its folders, changed in place. */
function ComputerRow({
  place,
  dimmed,
  workspace,
  runner,
  summary,
  shared,
  value,
  canManage,
  open,
  onToggle,
  busy,
  onModel,
  onMain,
  onAdd,
  onRemoveFolder,
  onUnshare,
  onMakeFirst,
  onRemove,
}: {
  place: number | null;
  dimmed: boolean;
  workspace: ProjectWorkspace;
  /** The computer, when it is the viewer's own. */
  runner?: Runner;
  summary: string;
  /** Another computer of the project runs the same CLI, so they share its model and effort. */
  shared: boolean;
  value: CliModelDefault;
  canManage: boolean;
  open: boolean;
  onToggle: () => void;
  busy: boolean;
  onModel: (next: CliModelDefault) => void;
  onMain: (path: string, cli: CliId) => Promise<unknown>;
  onAdd: (path: string) => Promise<unknown>;
  onRemoveFolder: (path: string) => void;
  /** Stops sharing the folder on the computer, for every project. */
  onUnshare: (path: string) => void;
  /** Left out for the computer that is first already, and for other members' ones. */
  onMakeFirst?: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const format = useFormat();
  // The folder being picked: the computer's main one or one more.
  const [picking, setPicking] = useState<"main" | "add" | null>(null);
  const mine = canManage ? runner : undefined;
  const blocker = mine ? folderPickerBlocker(mine, t) : null;
  // An offline or older runner cannot browse, but its already shared folders can still be chosen.
  const canChange = !!mine && (!blocker || mine.folders.length > 0);
  const computer = workspace.runnerName;
  const cli = runner?.clis.find((c) => c.id === workspace.cli);
  const done = () => setPicking(null);
  // Sharing is the computer's own list, changed through its runner, so only its owner can stop it.
  const stopSharing = (path: string): FolderAction[] =>
    mine && !blocker
      ? [{ label: t("projectFolders.stopSharing", { computer }), icon: <FolderX size={15} />, danger: true, onSelect: () => onUnshare(path) }]
      : [];

  return (
    <PlaceRow
      id={`project-computer-${workspace.runnerId}`}
      place={place}
      dimmed={dimmed}
      name={computer}
      mark={
        <>
          {runner && (
            <span className="flex-none text-subtle">
              <RunnerIcon runner={runner} size={14} />
            </span>
          )}
          <OnlineDot online={workspace.online} />
          <span className="sr-only">{workspace.online ? t("localFolder.connected") : t("localFolder.computerOffline")}</span>
          {!runner && <span className="truncate text-xs font-normal text-subtle">{t("projectSettings.membersComputer")}</span>}
        </>
      }
      aside={
        <span className={cn("hidden whitespace-nowrap text-xs tabular-nums text-subtle sm:block", workspace.stats && memoryLow(workspace.stats) && "text-bad")}>
          {!workspace.online ? t("localFolder.offline") : workspace.stats ? usageSummary(workspace.stats, t, format) : null}
        </span>
      }
      summary={summary}
      open={open}
      onToggle={onToggle}
      canManage={canManage}
    >
      {runner ? (
        <div className="space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("threadSettings.cli")}>
              <Select
                value={workspace.cli}
                disabled={!canManage || busy || runner.clis.length === 0}
                onChange={(e) => void onMain(workspace.path, e.target.value as CliId).catch(() => {})}
              >
                {!runner.clis.some((c) => c.id === workspace.cli) && <option value={workspace.cli}>{cliName(workspace.cli)}</option>}
                {runner.clis.map((c) => (
                  <option key={c.id} value={c.id}>
                    {cliName(c.id)}
                  </option>
                ))}
              </Select>
            </Field>
            {cli && hasModels(cli) ? (
              <CliDefaultFields cli={cli} value={value} onChange={onModel} disabled={!canManage || busy} />
            ) : (
              <p className="self-end pb-2 text-xs text-subtle sm:col-span-2">{t("threadSettings.noModels")}</p>
            )}
          </div>
          {shared && cli && hasModels(cli) && <p className="text-xs text-subtle">{t("projectSettings.modelShared", { cli: cliName(workspace.cli) })}</p>}
        </div>
      ) : (
        canManage && <p className="px-4 py-3 text-xs text-subtle">{t("projectFolders.notOwn")}</p>
      )}

      <h4 className="border-t border-line px-4 pb-1 pt-3 text-[13px] font-medium text-muted">{t("projectFolders.folders")}</h4>
      <ul>
        <FolderRow
          path={workspace.path}
          label={<Badge>{t("projectFolders.main")}</Badge>}
          action={
            <>
              {canChange && picking !== "main" && (
                <GhostButton type="button" className="flex-none" onClick={() => setPicking("main")}>
                  {t("projectFolders.change")}
                </GhostButton>
              )}
              <FolderMenu name={folderName(workspace.path)} actions={stopSharing(workspace.path)} />
            </>
          }
        />
        {workspace.folders.map((path) => (
          <FolderRow
            key={path}
            path={path}
            label={<span className="flex-none text-xs font-normal text-subtle">{t("projectFolders.other")}</span>}
            action={
              <FolderMenu
                name={folderName(path)}
                actions={[
                  ...(canManage ? [{ label: t("projectFolders.removeFolder"), icon: <FolderMinus size={15} />, onSelect: () => onRemoveFolder(path) }] : []),
                  ...stopSharing(path),
                ]}
              />
            }
          />
        ))}
      </ul>
      {picking && mine && (
        <div className="p-3">
          <FolderChooser
            runner={mine}
            action={picking === "main" ? "use" : "add"}
            // Folders of one project usually sit side by side, so the picker opens next to the main one.
            initialPath={parentPath(workspace.path)}
            busy={busy}
            onPick={(path) => void (picking === "main" ? onMain(path, workspace.cli) : onAdd(path)).then(done, () => {})}
            onCancel={done}
          />
        </div>
      )}
      {blocker && !picking && <p className="px-4 py-2 text-[13px] text-subtle">{blocker}</p>}
      {canManage && !picking && (
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2 pt-1">
          {mine && !blocker && (
            <RowAction icon={<FolderPlus size={15} />} onClick={() => setPicking("add")}>
              {t("projectFolders.add")}
            </RowAction>
          )}
          {onMakeFirst && (
            <RowAction icon={<ArrowUpToLine size={15} />} onClick={onMakeFirst}>
              {t("projectFolders.makeFirst")}
            </RowAction>
          )}
          <RowAction icon={<Trash2 size={15} />} danger onClick={onRemove}>
            {t("projectFolders.removeComputer")}
          </RowAction>
        </div>
      )}
    </PlaceRow>
  );
}

function RowAction({ icon, danger = false, onClick, children }: { icon: ReactNode; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] hover:bg-hover", danger ? "text-bad" : "text-muted hover:text-fg")}
    >
      {icon}
      {children}
    </button>
  );
}

/**
 * What happens when several threads work on a computer at once: each in its own worktree (the default),
 * or in the project's folder itself, one at a time or side by side (ProjectSettings.worktrees and
 * folderQueue as one choice).
 */
export function ParallelSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const save = useSaveSettings(projectId);
  // The project's computer, when it is the viewer's own: an older runner there cannot work in the folder itself.
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  const mode = parallelMode(settings);
  return (
    <Section title={t("projectSettings.parallel")} description={t("projectSettings.parallelDescription")}>
      <div role="radiogroup" aria-label={t("projectSettings.parallel")} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {PARALLEL_MODES.map((value) => (
          <label key={value} className={cn("flex gap-3 px-4 py-3", canManage ? "cursor-pointer hover:bg-hover" : "opacity-70")}>
            <input
              type="radio"
              name="project-parallel"
              checked={mode === value}
              disabled={!canManage}
              onChange={() => save.mutate(parallelInput(value))}
              className="mt-0.5 flex-none accent-[var(--color-accent)]"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-fg">{t(`projectSettings.parallel.${value}`)}</span>
              <span className="mt-0.5 block text-xs text-subtle">{t(`projectSettings.parallel.${value}Hint`)}</span>
            </span>
          </label>
        ))}
      </div>
      {mode !== "copies" && computer && !computer.features.includes("shared-folder") && (
        <Notice>{t("projectFolders.worktreesUpdate", { computer: computer.name, command: "npx myrel-runner@latest update" })}</Notice>
      )}
      <SaveState save={save} />
    </Section>
  );
}

type FolderAction = { label: string; icon: ReactNode; danger?: boolean; onSelect: () => void };

/** A folder's ⋯ menu: removing it from the project, stopping sharing it on the computer. */
function FolderMenu({ name, actions }: { name: string; actions: FolderAction[] }) {
  const t = useT();
  if (actions.length === 0) return null;
  return (
    <Menu
      label={t("projectFolders.folderMore", { name })}
      align="end"
      className="-mr-1.5 grid size-8 flex-none place-items-center rounded-lg text-subtle hover:bg-hover hover:text-fg"
      trigger={<MoreHorizontal size={16} aria-hidden="true" />}
    >
      {(close) =>
        actions.map((a) => (
          <MenuItem
            key={a.label}
            icon={a.icon}
            className={a.danger ? "text-bad hover:text-bad" : ""}
            onSelect={() => {
              close();
              a.onSelect();
            }}
          >
            {a.label}
          </MenuItem>
        ))
      }
    </Menu>
  );
}

function FolderRow({ path, label, action }: { path: string; label: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <Folder size={16} className="flex-none text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
          <span className="truncate">{folderName(path)}</span>
          {label}
        </div>
        <FolderPath path={path} />
      </div>
      {action}
    </li>
  );
}

/**
 * Picks a folder on the computer for the project: the folder browser, or, when the computer cannot
 * browse right now (offline, an older runner), one of the folders already shared on it.
 */
function FolderChooser({
  runner,
  action,
  initialPath,
  busy = false,
  onPick,
  onCancel,
}: {
  runner: Runner;
  action: "use" | "add";
  initialPath?: string;
  busy?: boolean;
  onPick: (path: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const blocker = folderPickerBlocker(runner, t);
  const [picked, setPicked] = useState(runner.folders[0]?.path ?? "");
  if (!blocker) return <FolderPicker runner={runner} action={action} initialPath={initialPath} onShared={onPick} onCancel={onCancel} />;
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <p className="text-subtle">{blocker}</p>
      {runner.folders.length > 0 && (
        <>
          <p className="text-subtle">{t("projectFolders.pickShared")}</p>
          <select aria-label={t("localFolder.folder")} value={picked} onChange={(e) => setPicked(e.target.value)} className={cn(SELECT, "font-mono text-[12px]")}>
            {runner.folders.map((f) => (
              <option key={f.path} value={f.path}>
                {f.path}
              </option>
            ))}
          </select>
        </>
      )}
      <div className="flex justify-end gap-2">
        <GhostButton type="button" onClick={onCancel}>
          {t("folderPicker.cancel")}
        </GhostButton>
        {runner.folders.length > 0 && (
          <Button type="button" disabled={!picked || busy} onClick={() => onPick(picked)}>
            {picked ? t(action === "use" ? "folderPicker.useNamed" : "folderPicker.addNamed", { name: folderName(picked) }) : t(action === "use" ? "folderPicker.use" : "folderPicker.add")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Adds one of the person's computers that is not in the project yet: the computer, its main folder, its CLI. */
function JoinComputer({
  computers,
  busy,
  onSave,
  onCancel,
}: {
  computers: Runner[];
  busy: boolean;
  onSave: (runnerId: string, path: string, cli: CliId) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [runnerId, setRunnerId] = useState(computers[0]!.id);
  const [path, setPath] = useState<string | null>(null);
  const [pickedCli, setCli] = useState<CliId | "">("");
  const runner = computers.find((r) => r.id === runnerId) ?? computers[0]!;
  const cli = runner.clis.some((c) => c.id === pickedCli) ? pickedCli : (runner.clis[0]?.id ?? "");

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed border-edge-strong bg-raised p-4 text-[13px]">
      <div>
        <h3 className="font-semibold text-fg">{t("projectFolders.addComputer")}</h3>
        <p className="mt-0.5 text-subtle">{t("projectFolders.addComputerHint")}</p>
      </div>

      <div role="radiogroup" aria-label={t("localFolder.computer")} className="flex flex-wrap gap-1.5">
        {computers.map((r) => {
          const on = r.id === runner.id;
          return (
            <button
              key={r.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                setRunnerId(r.id);
                setPath(null);
              }}
              className={cn(
                "flex min-w-0 max-w-full items-center gap-2 rounded-lg border px-2.5 py-1.5",
                on ? "border-accent/70 bg-accent-soft text-fg" : "border-edge text-muted hover:bg-hover",
              )}
            >
              <RunnerIcon runner={r} size={14} />
              <span className="truncate">{r.name}</span>
              <OnlineDot online={r.online} />
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-subtle">{t("projectFolders.mainFolder")}</span>
        {path ? (
          <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-2">
            <Folder size={16} className="flex-none text-muted" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-fg">{folderName(path)}</div>
              <FolderPath path={path} />
            </div>
            <GhostButton type="button" className="flex-none" onClick={() => setPath(null)}>
              {t("projectFolders.change")}
            </GhostButton>
          </div>
        ) : (
          <FolderChooser key={runner.id} runner={runner} action="use" onPick={setPath} onCancel={onCancel} />
        )}
      </div>

      {path && (
        <>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-subtle">{t("projectFolders.worksWith")}</span>
            {runner.clis.length === 0 ? (
              <p className="text-subtle">{runner.online ? t("localFolder.noClis") : t("localFolder.startRunner")}</p>
            ) : (
              <select
                aria-label={t("projectFolders.worksWith")}
                value={cli}
                onChange={(e) => setCli(e.target.value as CliId)}
                className={cn(SELECT, "self-start")}
              >
                {runner.clis.map((c) => (
                  <option key={c.id} value={c.id}>
                    {CLI_NAMES[c.id] ?? c.id}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <GhostButton type="button" onClick={onCancel}>
              {t("folderPicker.cancel")}
            </GhostButton>
            <Button type="button" disabled={!cli || busy} onClick={() => cli && onSave(runner.id, path, cli)}>
              {t("projectFolders.addThis", { computer: runner.name })}
            </Button>
          </div>
        </>
      )}
    </div>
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

function parentPath(path: string) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : undefined;
}

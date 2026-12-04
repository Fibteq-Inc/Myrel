import { useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliId, type Project, type ProjectWorkspace, type Runner } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Folder, FolderMinus, FolderPlus, FolderX, Monitor, MoreHorizontal, Plus, Star, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api, runnersQuery, workspaceQuery, workspacesQuery } from "../lib/api";
import { useFormat } from "../lib/format";
import { Button, cn, errorMessage, GhostButton } from "../lib/ui";
import { FolderPicker, folderPickerBlocker } from "./folder-picker";
import { memoryLow, OnlineDot, RunnerIcon, usageSummary } from "./runners";
import { Badge, HowItWorks, Notice, Section } from "./settings";
import { useConfirm } from "./ui/confirm";
import { Menu, MenuItem } from "./ui/menu";

type Mode =
  | { kind: "idle" }
  /** Picking a computer's main folder (`main`) or one more folder on it (`add`). */
  | { kind: "main" | "add"; runnerId: string }
  /** Adding one of the person's computers to the project. */
  | { kind: "join" };

const SELECT = "ui-select h-8 min-w-0 rounded-lg border border-edge bg-panel px-2.5 text-[13px] text-fg outline-none focus:border-accent";

/**
 * The project's computers, each in its own card with the folders the agent may work in there: its
 * main folder and any others. Anything outside them, Claude Code asks about in the thread first.
 * Members who cannot change them still see every computer here; the main folder, the CLI and new
 * folders are changed only by the computer's owner, since they are browsed through its runner.
 */
export function ProjectFolders({ project, canManage }: { project: Project; canManage: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { data: workspaces = [], isPending } = useQuery(workspacesQuery(project.id));
  // Only the viewer's own computers: the ones whose folders and CLIs they can change.
  const { data: runners = [], isPending: runnersPending } = useQuery({ ...runnersQuery, enabled: canManage });
  const [mode, setMode] = useState<Mode>({ kind: "idle" });

  const refresh = () => queryClient.invalidateQueries({ queryKey: workspaceQuery(project.id).queryKey });
  const settle = async () => {
    await refresh();
    setMode({ kind: "idle" });
  };
  const addFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.addWorkspaceFolder(project.id, path, runnerId),
    onSuccess: settle,
  });
  const removeFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.removeWorkspaceFolder(project.id, path, runnerId),
    onSuccess: refresh,
  });
  // A computer's main folder and CLI go together: changing one sends both, and a new computer joins this way.
  const setMain = useMutation({
    mutationFn: (input: { runnerId: string; path: string; cli: CliId }) => api.setWorkspace(project.id, { ...input, add: true }),
    onSuccess: settle,
  });
  // Stops sharing a folder on the person's computer, for every project (as on Devices).
  const unshare = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.unshareRunnerFolder(runnerId, path),
    onSuccess: () => Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey })]),
  });
  const makeDefault = useMutation({ mutationFn: (runnerId: string) => api.setDefaultWorkspace(project.id, runnerId), onSuccess: refresh });
  const removeComputer = useMutation({ mutationFn: (runnerId: string) => api.clearWorkspace(project.id, runnerId), onSuccess: refresh });
  const error = addFolder.error ?? removeFolder.error ?? setMain.error ?? unshare.error ?? makeDefault.error ?? removeComputer.error;

  if (isPending) return null;
  const several = workspaces.length > 1;
  const outside = runners.filter((r) => !workspaces.some((w) => w.runnerId === r.id));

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

  return (
    <Section
      title={t("projectFolders.title")}
      description={
        <>
          {t("projectFolders.description")}
          {!canManage && ` ${t("projectFolders.readOnly")}`}
        </>
      }
    >
      {workspaces.length === 0 && mode.kind !== "join" && <p className="text-[13px] text-subtle">{t("projectFolders.cloud")}</p>}

      {workspaces.map((workspace) => {
        const runner = canManage ? runners.find((r) => r.id === workspace.runnerId) : undefined;
        const picking = (mode.kind === "main" || mode.kind === "add") && mode.runnerId === workspace.runnerId ? mode.kind : null;
        return (
          <ComputerCard
            key={workspace.runnerId}
            workspace={workspace}
            runner={runner}
            several={several}
            canManage={canManage}
            // Someone else's computer: say why its folders cannot be changed from here.
            notOwn={canManage && !runnersPending && !runner}
            picking={picking}
            busy={setMain.isPending || addFolder.isPending}
            onPick={(kind) => setMode(kind ? { kind, runnerId: workspace.runnerId } : { kind: "idle" })}
            onMain={(path, cli) => setMain.mutate({ runnerId: workspace.runnerId, path, cli })}
            onAdd={(path) => addFolder.mutate({ path, runnerId: workspace.runnerId })}
            onRemoveFolder={(path) => removeFolder.mutate({ path, runnerId: workspace.runnerId })}
            onUnshare={(path) => void askUnshare(workspace, path)}
            onMakeDefault={() => makeDefault.mutate(workspace.runnerId)}
            onRemove={() => void askRemove(workspace)}
          />
        );
      })}

      {canManage &&
        !runnersPending &&
        (runners.length === 0 ? (
          workspaces.length === 0 && (
            <div className="flex flex-col items-start gap-2 text-[13px]">
              <p className="text-body">{t("localFolder.connectFirst")}</p>
              <Link to="/devices" className="font-medium text-accent hover:underline">
                {t("localFolder.connectComputer")}
              </Link>
            </div>
          )
        ) : mode.kind === "join" && outside.length > 0 ? (
          <JoinComputer
            computers={outside}
            busy={setMain.isPending}
            onSave={(runnerId, path, cli) => setMain.mutate({ runnerId, path, cli })}
            onCancel={() => setMode({ kind: "idle" })}
          />
        ) : (
          outside.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <GhostButton
                type="button"
                className="flex items-center gap-1.5 border border-dashed border-edge"
                onClick={() => setMode({ kind: "join" })}
              >
                <Plus size={15} aria-hidden="true" />
                {t("projectFolders.addComputer")}
              </GhostButton>
              <span className="min-w-0 truncate text-xs text-subtle">
                {t("projectFolders.canJoin", { names: outside.map((r) => r.name).join(", ") })}
              </span>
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
    </Section>
  );
}

/** One computer of the project: its name, CLI and usage on top, its folders below, changed in place. */
function ComputerCard({
  workspace,
  runner,
  several,
  canManage,
  notOwn,
  picking,
  busy,
  onPick,
  onMain,
  onAdd,
  onRemoveFolder,
  onUnshare,
  onMakeDefault,
  onRemove,
}: {
  workspace: ProjectWorkspace;
  /** The computer, when it is the viewer's own and they may change the project's folders. */
  runner?: Runner;
  several: boolean;
  canManage: boolean;
  notOwn: boolean;
  picking: "main" | "add" | null;
  busy: boolean;
  onPick: (kind: "main" | "add" | null) => void;
  onMain: (path: string, cli: CliId) => void;
  onAdd: (path: string) => void;
  onRemoveFolder: (path: string) => void;
  /** Stops sharing the folder on the computer, for every project. */
  onUnshare: (path: string) => void;
  onMakeDefault: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const blocker = runner ? folderPickerBlocker(runner, t) : null;
  // An offline or older runner cannot browse, but its already shared folders can still be chosen.
  const canChange = !!runner && (!blocker || runner.folders.length > 0);
  const cliName = CLI_NAMES[workspace.cli] ?? workspace.cli;
  const computer = workspace.runnerName;
  // Sharing is the computer's own list, changed through its runner, so only its owner can stop it.
  const stopSharing = (path: string): FolderAction[] =>
    runner && !blocker
      ? [{ label: t("projectFolders.stopSharing", { computer }), icon: <FolderX size={15} />, danger: true, onSelect: () => onUnshare(path) }]
      : [];

  return (
    <div className="rounded-xl border border-line bg-raised">
      <div className="flex items-center gap-2.5 px-4 pt-3">
        <span className="flex-none text-muted">{runner ? <RunnerIcon runner={runner} size={16} /> : <Monitor size={16} aria-hidden="true" />}</span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[14px] font-semibold text-fg" title={computer}>
            {computer}
          </span>
          <OnlineDot online={workspace.online} />
          <span className="sr-only">{workspace.online ? t("localFolder.connected") : t("localFolder.computerOffline")}</span>
          {several && workspace.isDefault && (
            <span className="flex-none">
              <Badge>{t("localFolder.default")}</Badge>
            </span>
          )}
        </div>
        {canManage && (
          <Menu
            label={t("projectFolders.more", { computer })}
            align="end"
            className="-mr-1.5 grid size-8 place-items-center rounded-lg text-subtle hover:bg-hover hover:text-fg"
            trigger={<MoreHorizontal size={16} aria-hidden="true" />}
          >
            {(close) => (
              <>
                {several && !workspace.isDefault && (
                  <MenuItem
                    icon={<Star size={15} />}
                    onSelect={() => {
                      close();
                      onMakeDefault();
                    }}
                  >
                    {t("localFolder.makeDefault")}
                  </MenuItem>
                )}
                {canChange && (
                  <MenuItem
                    icon={<Folder size={15} />}
                    onSelect={() => {
                      close();
                      onPick("main");
                    }}
                  >
                    {t("projectFolders.changeMain")}
                  </MenuItem>
                )}
                <MenuItem
                  icon={<Trash2 size={15} />}
                  className="text-bad hover:text-bad"
                  onSelect={() => {
                    close();
                    onRemove();
                  }}
                >
                  {t("projectFolders.removeComputer")}
                </MenuItem>
              </>
            )}
          </Menu>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-3 pl-[42px] pr-4 pt-1.5 text-[13px] text-subtle">
        <span>{t("projectFolders.worksWith")}</span>
        {runner && runner.clis.length > 0 ? (
          <select
            aria-label={t("projectFolders.worksWith")}
            value={workspace.cli}
            disabled={busy}
            onChange={(e) => onMain(workspace.path, e.target.value as CliId)}
            className={SELECT}
          >
            {!runner.clis.some((c) => c.id === workspace.cli) && <option value={workspace.cli}>{cliName}</option>}
            {runner.clis.map((c) => (
              <option key={c.id} value={c.id}>
                {CLI_NAMES[c.id] ?? c.id}
              </option>
            ))}
          </select>
        ) : (
          <span className="font-medium text-fg">{cliName}</span>
        )}
        <span className={cn("ml-auto whitespace-nowrap text-xs tabular-nums", workspace.stats && memoryLow(workspace.stats) && "text-bad")}>
          {!workspace.online ? t("localFolder.offline") : workspace.stats ? usageSummary(workspace.stats, t, format) : null}
        </span>
      </div>

      <ul className="divide-y divide-line border-t border-line">
        <FolderRow
          path={workspace.path}
          label={<Badge>{t("projectFolders.main")}</Badge>}
          action={
            <>
              {canChange && picking !== "main" && (
                <GhostButton type="button" className="flex-none" onClick={() => onPick("main")}>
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
                  ...(canManage
                    ? [{ label: t("projectFolders.removeFolder"), icon: <FolderMinus size={15} />, onSelect: () => onRemoveFolder(path) }]
                    : []),
                  ...stopSharing(path),
                ]}
              />
            }
          />
        ))}
      </ul>

      {picking && runner ? (
        <div className="border-t border-line p-3">
          <FolderChooser
            runner={runner}
            action={picking === "main" ? "use" : "add"}
            // Folders of one project usually sit side by side, so the picker opens next to the main one.
            initialPath={parentPath(workspace.path)}
            busy={busy}
            onPick={(path) => (picking === "main" ? onMain(path, workspace.cli) : onAdd(path))}
            onCancel={() => onPick(null)}
          />
        </div>
      ) : runner ? (
        blocker ? (
          <p className="border-t border-line px-4 py-2.5 text-[13px] text-subtle">{blocker}</p>
        ) : (
          <button
            type="button"
            onClick={() => onPick("add")}
            className="flex w-full items-center gap-2 rounded-b-xl border-t border-line px-4 py-2.5 text-left text-[13px] text-muted hover:bg-hover hover:text-fg"
          >
            <FolderPlus size={15} className="flex-none" aria-hidden="true" />
            <span className="truncate">{several ? t("projectFolders.addOn", { computer }) : t("projectFolders.add")}</span>
          </button>
        )
      ) : (
        notOwn && <p className="border-t border-line px-4 py-2.5 text-xs text-subtle">{t("projectFolders.notOwn")}</p>
      )}
    </div>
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

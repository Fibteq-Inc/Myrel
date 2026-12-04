import type { Translate } from "@myrel/i18n";
import { useI18n, useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliId, type Project, type ProjectWorkspace, type Runner } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { ArrowUp, Check, ChevronRight, Ellipsis, Folder, FolderMinus, FolderPlus, FolderX, House, Laptop, Monitor, Star, Trash2 } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { appPage } from "../../lib/app-page";
import { memoryLow, usageSummary } from "../../lib/format";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Option, Sheet } from "../cli-picker";
import { Notice, Section } from "../settings-section";
import { Button, errorMessage, Input, Spinner } from "../ui";
import { HowItWorks } from "./general";

/** Whether this computer can browse and share folders from the app right now, and why not (as on the web). */
function folderPickerBlocker(runner: Runner, t: Translate): string | null {
  if (!runner.online) return t("folderPicker.offline", { computer: runner.name });
  if (!runner.features.includes("folders")) return t("folderPicker.updateRunner", { command: "npx myrel-runner@latest update" });
  return null;
}

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** Everything that reads the project's folders or the person's computers refreshes after a change. */
function useRefreshFolders(projectId: string) {
  const { server } = useSession();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: workspaceQueryKey(server, projectId) }),
      queryClient.invalidateQueries({ queryKey: runnersQueryKey(server) }),
    ]);
}

/**
 * The project's computers, each in its own card with the folders the agent may work in there, as on
 * the web's Work tab: its main folder and any others. Anything outside them, Claude Code asks about
 * in the thread first. Members who cannot change them still see every computer; the main folder, the
 * CLI and new folders are changed only by the computer's owner, since they are browsed through its runner.
 */
export function FolderSettings({ project, canManage }: { project: Project; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const refresh = useRefreshFolders(project.id);
  const { data: workspaces = [], isPending } = useQuery({
    queryKey: [...workspaceQueryKey(server, project.id), "all"],
    queryFn: () => api.getWorkspaces(project.id),
  });
  // Only the person's own computers: the ones whose folders and CLIs they can change.
  const { data: runners = [], isPending: runnersPending } = useQuery({
    queryKey: runnersQueryKey(server),
    queryFn: () => api.listRunners(),
    enabled: canManage,
  });
  const [joining, setJoining] = useState(false);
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
      setJoining(false);
      await refresh();
    },
  });
  // Stops sharing a folder on the person's computer, for every project (as on the web).
  const unshare = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.unshareRunnerFolder(runnerId, path),
    onSuccess: refresh,
  });
  const makeDefault = useMutation({ mutationFn: (runnerId: string) => api.setDefaultWorkspace(project.id, runnerId), onSuccess: refresh });
  const removeComputer = useMutation({ mutationFn: (runnerId: string) => api.clearWorkspace(project.id, runnerId), onSuccess: refresh });
  const error = addFolder.error ?? removeFolder.error ?? setMain.error ?? unshare.error ?? makeDefault.error ?? removeComputer.error;

  if (isPending) {
    return (
      <View style={styles.center}>
        <Spinner />
      </View>
    );
  }
  const hint = canManage ? t("projectFolders.description") : `${t("projectFolders.description")} ${t("projectFolders.readOnly")}`;
  const several = workspaces.length > 1;
  const outside = runners.filter((r) => !workspaces.some((w) => w.runnerId === r.id));

  return (
    <Section title={t("projectFolders.title")} hint={hint}>
      <View style={{ gap: 12 }}>
        {workspaces.length === 0 && !joining && <Text style={styles.sub}>{t("projectFolders.cloud")}</Text>}

        {workspaces.map((workspace) => {
          const runner = canManage ? runners.find((r) => r.id === workspace.runnerId) : undefined;
          return (
            <ComputerCard
              key={workspace.runnerId}
              workspace={workspace}
              runner={runner}
              several={several}
              canManage={canManage}
              notOwn={canManage && !runnersPending && !runner}
              busy={setMain.isPending || addFolder.isPending}
              onMain={(path, cli) => setMain.mutate({ runnerId: workspace.runnerId, path, cli })}
              onAdd={(path) => addFolder.mutate({ path, runnerId: workspace.runnerId })}
              onRemoveFolder={(path) => removeFolder.mutate({ path, runnerId: workspace.runnerId })}
              onUnshare={(path) =>
                Alert.alert(
                  t("projectFolders.stopSharingTitle", { name: folderName(path), computer: workspace.runnerName }),
                  t(path === workspace.path ? "projectFolders.stopSharingMainBody" : "projectFolders.stopSharingBody", { computer: workspace.runnerName }),
                  [
                    { text: t("mobile.cancel"), style: "cancel" },
                    { text: t("projectFolders.stopSharingAction"), style: "destructive", onPress: () => unshare.mutate({ path, runnerId: workspace.runnerId }) },
                  ],
                )
              }
              onMakeDefault={() => makeDefault.mutate(workspace.runnerId)}
              onRemove={() =>
                Alert.alert(t("projectFolders.removeComputerTitle", { computer: workspace.runnerName }), t("projectFolders.removeComputerBody"), [
                  { text: t("mobile.cancel"), style: "cancel" },
                  { text: t("projectFolders.removeComputerAction"), style: "destructive", onPress: () => removeComputer.mutate(workspace.runnerId) },
                ])
              }
            />
          );
        })}

        {canManage &&
          !runnersPending &&
          (runners.length === 0 ? (
            workspaces.length === 0 && (
              <View style={{ gap: 10 }}>
                <Text style={styles.body}>{t("localFolder.connectFirst")}</Text>
                {/* Connecting a computer happens on Devices, which the phone app does not have yet. */}
                <Button onPress={() => void WebBrowser.openBrowserAsync(appPage(`${server}/devices`))}>{t("localFolder.connectComputer")}</Button>
              </View>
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
              <View style={{ gap: 4 }}>
                <Button variant="ghost" onPress={() => setJoining(true)}>
                  {t("projectFolders.addComputer")}
                </Button>
                <Text style={[styles.sub, { textAlign: "center" }]} numberOfLines={2}>
                  {t("projectFolders.canJoin", { names: outside.map((r) => r.name).join(", ") })}
                </Text>
              </View>
            )
          ))}

        {workspaces.length > 0 && (
          <HowItWorks texts={[t("projectFolders.howDefault"), t("projectFolders.howFolders"), t("projectFolders.howShare"), t("projectFolders.howAsk")]} />
        )}
        {error && <Notice tone="bad">{errorMessage(error, t("common.error"))}</Notice>}
      </View>
    </Section>
  );
}

/** One computer of the project: its name, CLI and usage on top, its folders below. */
function ComputerCard({
  workspace,
  runner,
  several,
  canManage,
  notOwn,
  busy,
  onMain,
  onAdd,
  onRemoveFolder,
  onUnshare,
  onMakeDefault,
  onRemove,
}: {
  workspace: ProjectWorkspace;
  /** The computer, when it is the person's own and they may change the project's folders. */
  runner?: Runner;
  several: boolean;
  canManage: boolean;
  notOwn: boolean;
  busy: boolean;
  onMain: (path: string, cli: CliId) => void;
  onAdd: (path: string) => void;
  onRemoveFolder: (path: string) => void;
  /** Stops sharing the folder on the computer, for every project. */
  onUnshare: (path: string) => void;
  onMakeDefault: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  // main/add: picking the main folder or one more; menu: the ⋯ actions; cli: the CLI list.
  const [open, setOpen] = useState<"main" | "add" | "menu" | "cli" | null>(null);
  // The folder whose ⋯ actions are open.
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const blocker = runner ? folderPickerBlocker(runner, t) : null;
  // An offline or older runner cannot browse, but its already shared folders can still be chosen.
  const canChange = !!runner && (!blocker || runner.folders.length > 0);
  const cliName = CLI_NAMES[workspace.cli] ?? workspace.cli;
  const computer = workspace.runnerName;
  const Icon = runner?.platform === "darwin" ? Laptop : Monitor;
  const picking = open === "main" || open === "add" ? open : null;
  // Sharing is the computer's own list, changed through its runner, so only its owner can stop it.
  const canUnshare = !!runner && !blocker;
  const folderActions = (path: string) => (canManage && path !== workspace.path) || canUnshare;
  const moreButton = (path: string) =>
    folderActions(path) && (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("projectFolders.folderMore", { name: folderName(path) })}
        hitSlop={10}
        onPress={() => setFolderMenu(path)}
        style={styles.more}
      >
        <Ellipsis size={18} color={colors.subtle} />
      </Pressable>
    );
  const pick = (path: string) => {
    setOpen(null);
    if (picking === "main") onMain(path, workspace.cli);
    else onAdd(path);
  };

  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Icon size={16} color={colors.muted} />
        <Text style={[styles.computerName, { flexShrink: 1 }]} numberOfLines={1}>
          {computer}
        </Text>
        <OnlineDot online={workspace.online} />
        {several && workspace.isDefault && <Text style={styles.accentBadge}>{t("localFolder.default")}</Text>}
        <View style={{ flex: 1 }} />
        {canManage && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("projectFolders.more", { computer })}
            hitSlop={10}
            onPress={() => setOpen("menu")}
            style={styles.more}
          >
            <Ellipsis size={18} color={colors.subtle} />
          </Pressable>
        )}
      </View>

      <View style={styles.cardSub}>
        <Text style={styles.sub}>{t("projectFolders.worksWith")}</Text>
        {runner && runner.clis.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t("projectFolders.worksWith")}: ${cliName}`}
            disabled={busy}
            onPress={() => setOpen("cli")}
            style={styles.chip}
          >
            <Text style={styles.chipText}>{cliName}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.sub, { color: colors.fg }]}>{cliName}</Text>
        )}
      </View>
      {(!workspace.online || workspace.stats) && (
        <Text style={[styles.usage, styles.cardUsage, workspace.stats && memoryLow(workspace.stats) && { color: colors.bad }]}>
          {!workspace.online ? t("localFolder.offline") : workspace.stats ? usageSummary(workspace.stats, t, locale) : ""}
        </Text>
      )}

      <FolderRow
        path={workspace.path}
        label={<Text style={styles.accentBadge}>{t("projectFolders.main")}</Text>}
        action={
          <>
            {canChange && (
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setOpen("main")}>
                <Text style={styles.action}>{t("projectFolders.change")}</Text>
              </Pressable>
            )}
            {moreButton(workspace.path)}
          </>
        }
      />
      {workspace.folders.map((path) => (
        <FolderRow
          key={path}
          path={path}
          label={<Text style={styles.sub}>{t("projectFolders.other")}</Text>}
          action={moreButton(path)}
        />
      ))}

      {runner ? (
        blocker ? (
          <Text style={[styles.sub, styles.cardFoot]}>{blocker}</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpen("add")}
            style={({ pressed }) => [styles.cardFoot, styles.addRow, pressed && { backgroundColor: colors.hover }]}
          >
            <FolderPlus size={15} color={colors.muted} />
            <Text style={[styles.muted, { flexShrink: 1 }]} numberOfLines={1}>
              {several ? t("projectFolders.addOn", { computer }) : t("projectFolders.add")}
            </Text>
          </Pressable>
        )
      ) : (
        notOwn && <Text style={[styles.sub, styles.cardFoot]}>{t("projectFolders.notOwn")}</Text>
      )}

      {open === "menu" && (
        <Sheet open onClose={() => setOpen(null)} title={computer}>
          {several && !workspace.isDefault && (
            <Action
              icon={Star}
              title={t("localFolder.makeDefault")}
              onPress={() => {
                setOpen(null);
                onMakeDefault();
              }}
            />
          )}
          {canChange && <Action icon={Folder} title={t("projectFolders.changeMain")} onPress={() => setOpen("main")} />}
          <Action
            icon={Trash2}
            title={t("projectFolders.removeComputer")}
            danger
            onPress={() => {
              setOpen(null);
              onRemove();
            }}
          />
        </Sheet>
      )}
      {folderMenu && (
        <Sheet open onClose={() => setFolderMenu(null)} title={folderName(folderMenu)}>
          {canManage && folderMenu !== workspace.path && (
            <Action
              icon={FolderMinus}
              title={t("projectFolders.removeFolder")}
              onPress={() => {
                setFolderMenu(null);
                onRemoveFolder(folderMenu);
              }}
            />
          )}
          {canUnshare && (
            <Action
              icon={FolderX}
              title={t("projectFolders.stopSharing", { computer })}
              danger
              onPress={() => {
                setFolderMenu(null);
                onUnshare(folderMenu);
              }}
            />
          )}
        </Sheet>
      )}
      {open === "cli" && runner && (
        <Sheet open onClose={() => setOpen(null)} title={t("projectFolders.worksWith")}>
          {runner.clis.map((c) => (
            <Option
              key={c.id}
              kind="radio"
              cli={c.id}
              checked={c.id === workspace.cli}
              title={CLI_NAMES[c.id] ?? c.id}
              onPress={() => {
                setOpen(null);
                if (c.id !== workspace.cli) onMain(workspace.path, c.id);
              }}
            />
          ))}
        </Sheet>
      )}
      {picking && runner && (
        <FolderChooser
          runner={runner}
          action={picking === "main" ? "use" : "add"}
          // Folders of one project usually sit side by side, so the picker opens next to the main one.
          initialPath={parentPath(workspace.path)}
          onPick={pick}
          onCancel={() => setOpen(null)}
        />
      )}
    </View>
  );
}

function FolderRow({ path, label, action }: { path: string; label: ReactNode; action?: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.folderRow}>
      <Folder size={16} color={colors.muted} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.titleLine}>
          <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1}>
            {folderName(path)}
          </Text>
          {label}
        </View>
        <FolderPath path={path} />
      </View>
      {action}
    </View>
  );
}

function Action({ icon: Icon, title, danger, onPress }: { icon: typeof Folder; title: string; danger?: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.sheetAction, pressed && { backgroundColor: colors.hover }]}>
      <Icon size={18} color={danger ? colors.bad : colors.muted} />
      <Text style={[styles.body, { flex: 1, color: danger ? colors.bad : colors.body }]}>{title}</Text>
    </Pressable>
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
  onPick,
  onCancel,
}: {
  runner: Runner;
  action: "use" | "add";
  initialPath?: string;
  onPick: (path: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const blocker = folderPickerBlocker(runner, t);
  if (!blocker) return <FolderPicker runner={runner} action={action} initialPath={initialPath} onShared={onPick} onCancel={onCancel} />;
  return (
    <Sheet open onClose={onCancel} title={runner.name} hint={`${blocker} ${t("projectFolders.pickShared")}`}>
      <ScrollView style={{ maxHeight: 320 }}>
        {runner.folders.map((f) => (
          <Option key={f.path} kind="radio" checked={false} title={f.path} onPress={() => onPick(f.path)} />
        ))}
      </ScrollView>
    </Sheet>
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
  const colors = useColors();
  const styles = useStyles();
  const [runnerId, setRunnerId] = useState(computers[0]!.id);
  const [path, setPath] = useState<string | null>(null);
  const [pickedCli, setCli] = useState<CliId | "">("");
  const [browsing, setBrowsing] = useState(false);
  const runner = computers.find((r) => r.id === runnerId) ?? computers[0]!;
  const cli = runner.clis.some((c) => c.id === pickedCli) ? pickedCli : (runner.clis[0]?.id ?? "");
  const blocker = folderPickerBlocker(runner, t);

  return (
    <View style={[styles.card, styles.joinCard]}>
      <View style={{ gap: 2 }}>
        <Text style={styles.heading}>{t("projectFolders.addComputer")}</Text>
        <Text style={styles.sub}>{t("projectFolders.addComputerHint")}</Text>
      </View>

      <Field label={t("localFolder.computer")}>
        {computers.map((r) => (
          <Choice
            key={r.id}
            checked={r.id === runner.id}
            onPress={() => {
              setRunnerId(r.id);
              setPath(null);
            }}
          >
            {r.platform === "darwin" ? <Laptop size={15} color={colors.muted} /> : <Monitor size={15} color={colors.muted} />}
            <Text style={[styles.name, { flex: 1 }]} numberOfLines={1}>
              {r.name}
            </Text>
            <OnlineDot online={r.online} />
          </Choice>
        ))}
      </Field>

      <Field label={t("projectFolders.mainFolder")}>
        {path ? (
          <FolderRow
            path={path}
            label={null}
            action={
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setBrowsing(true)}>
                <Text style={styles.action}>{t("projectFolders.change")}</Text>
              </Pressable>
            }
          />
        ) : blocker && runner.folders.length === 0 ? (
          <Text style={styles.sub}>{blocker}</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setBrowsing(true)}
            style={({ pressed }) => [styles.browse, pressed && { backgroundColor: colors.hover }]}
          >
            <FolderPlus size={14} color={colors.muted} />
            <Text style={styles.muted}>{t("projectFolders.mainFolder")}</Text>
          </Pressable>
        )}
      </Field>

      {path && (
        <Field label={t("projectFolders.worksWith")}>
          {runner.clis.length === 0 ? (
            <Text style={styles.sub}>{runner.online ? t("localFolder.noClis") : t("localFolder.startRunner")}</Text>
          ) : (
            <View style={styles.chips}>
              {runner.clis.map((c) => {
                const on = c.id === cli;
                return (
                  <Pressable
                    key={c.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    onPress={() => setCli(c.id)}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, !on && { color: colors.muted }]}>{CLI_NAMES[c.id] ?? c.id}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </Field>
      )}

      <View style={{ gap: 8 }}>
        {path && (
          <Button onPress={() => cli && onSave(runner.id, path, cli)} pending={busy} disabled={!cli}>
            {t("projectFolders.addThis", { computer: runner.name })}
          </Button>
        )}
        <Button variant="ghost" onPress={onCancel}>
          {t("folderPicker.cancel")}
        </Button>
      </View>

      {browsing && (
        <FolderChooser
          runner={runner}
          action="use"
          onPick={(picked) => {
            setPath(picked);
            setBrowsing(false);
          }}
          onCancel={() => setBrowsing(false)}
        />
      )}
    </View>
  );
}

function parentPath(path: string) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : undefined;
}

/**
 * A full-screen browser of a computer's folders through its runner, sharing the one picked.
 * Only folder names are fetched, never files.
 */
function FolderPicker({
  runner,
  onShared,
  onCancel,
  initialPath,
  action,
}: {
  runner: Runner;
  onShared: (path: string) => void;
  onCancel: () => void;
  /** The folder it opens in; the computer's home folder when left out. */
  initialPath?: string;
  /** What picking does for the project: the button says "Use myrel" or "Add myrel", sharing the folder first when needed. */
  action: "use" | "add";
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  // undefined: the computer's home folder.
  const [path, setPath] = useState<string | undefined>(initialPath);
  const [typed, setTyped] = useState<string | null>(null);
  // The new folder's name while one is being made here, null otherwise.
  const [naming, setNaming] = useState<string | null>(null);
  const canMake = runner.features.includes("mkdir");
  const dirsKey = (at: string) => [...runnersQueryKey(server), runner.id, "dirs", at];
  const listing = useQuery({
    queryKey: dirsKey(path ?? ""),
    queryFn: () => api.listRunnerDirs(runner.id, path),
    retry: false,
  });
  const share = useMutation({
    mutationFn: (folder: string) => api.shareRunnerFolder(runner.id, folder),
    onSuccess: async (_folders, folder) => {
      await queryClient.invalidateQueries({ queryKey: runnersQueryKey(server), exact: true });
      onShared(folder);
    },
  });

  // A new folder opens at once: its listing comes back with the answer.
  const make = useMutation({
    mutationFn: ({ parent, name }: { parent: string; name: string }) => api.createRunnerDir(runner.id, parent, name),
    onSuccess: (made, { parent }) => {
      queryClient.setQueryData(dirsKey(made.path), made);
      void queryClient.invalidateQueries({ queryKey: dirsKey(parent) });
      go(made.path);
    },
  });

  const current = listing.data;
  const shared = new Set(runner.folders.map((f) => f.path));
  // The home folder and the disk root are too broad to hand to a project.
  const tooBroad = !current || current.path === current.home || current.parent === null;
  function go(next: string | undefined) {
    setTyped(null);
    setNaming(null);
    share.reset();
    make.reset();
    setPath(next);
  }
  const create = () => {
    const name = naming?.trim();
    if (current && name && !make.isPending) make.mutate({ parent: current.path, name });
  };
  const label = current ? folderName(current.path) : "";

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onCancel}>
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle} numberOfLines={1}>
            {runner.name}
          </Text>
          <Pressable accessibilityRole="button" hitSlop={10} onPress={onCancel}>
            <Text style={[styles.name, { color: colors.accent }]}>{t("folderPicker.cancel")}</Text>
          </Pressable>
        </View>
        <View style={styles.titleLine}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("folderPicker.upLabel")}
            hitSlop={6}
            disabled={!current?.parent}
            onPress={() => current?.parent && go(current.parent)}
            style={[styles.iconButton, !current?.parent && { opacity: 0.4 }]}
          >
            <ArrowUp size={16} color={colors.fg} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("folderPicker.homeLabel")} hitSlop={6} onPress={() => go(undefined)} style={styles.iconButton}>
            <House size={16} color={colors.fg} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("folderPicker.newFolderLabel")}
            accessibilityState={{ selected: naming !== null, disabled: !current }}
            hitSlop={6}
            disabled={!current}
            onPress={() => {
              make.reset();
              setNaming((n) => (n === null ? "" : null));
            }}
            style={[styles.iconButton, naming !== null && styles.chipOn, !current && { opacity: 0.4 }]}
          >
            <FolderPlus size={16} color={colors.fg} />
          </Pressable>
          <Input
            accessibilityLabel={t("folderPicker.path")}
            value={typed ?? current?.path ?? path ?? ""}
            onChangeText={setTyped}
            onSubmitEditing={() => typed?.trim() && go(typed.trim())}
            returnKeyType="go"
            style={{ flex: 1, fontFamily: mono, fontSize: 13, minHeight: 40 }}
          />
        </View>

        {naming !== null &&
          (canMake ? (
            <View style={styles.titleLine}>
              <Input
                accessibilityLabel={t("folderPicker.newFolderName")}
                placeholder={t("folderPicker.newFolderName")}
                value={naming}
                autoFocus
                maxLength={255}
                onChangeText={(text) => {
                  make.reset();
                  setNaming(text);
                }}
                onSubmitEditing={create}
                returnKeyType="done"
                style={{ flex: 1, minHeight: 40 }}
              />
              <Button disabled={!naming.trim()} pending={make.isPending} onPress={create}>
                {t("folderPicker.create")}
              </Button>
            </View>
          ) : (
            <Text style={styles.sub}>{t("folderPicker.mkdirUpdate", { command: "npx myrel-runner@latest update" })}</Text>
          ))}
        {make.error && <Notice tone="bad">{errorMessage(make.error, t("common.error"))}</Notice>}

        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
          {listing.isPending ? (
            <Text style={styles.listNote}>{t("folderPicker.loading")}</Text>
          ) : listing.error ? (
            <Text style={[styles.listNote, { color: colors.bad }]}>{errorMessage(listing.error, t("common.error"))}</Text>
          ) : current!.dirs.length === 0 ? (
            <Text style={styles.listNote}>{t("folderPicker.empty")}</Text>
          ) : (
            current!.dirs.map((d) => (
              <Pressable
                key={d.path}
                accessibilityRole="button"
                onPress={() => go(d.path)}
                style={({ pressed }) => [styles.dir, pressed && { backgroundColor: colors.hover }]}
              >
                <Folder size={15} color={colors.subtle} />
                <Text style={[styles.name, { flex: 1 }]} numberOfLines={1}>
                  {d.name}
                </Text>
                {shared.has(d.path) && (
                  <View style={styles.titleLine}>
                    <Check size={12} color={colors.ok} />
                    <Text style={[styles.sub, { color: colors.ok }]}>{t("folderPicker.shared")}</Text>
                  </View>
                )}
                <ChevronRight size={15} color={colors.subtle} />
              </Pressable>
            ))
          )}
        </ScrollView>

        {share.error && <Notice tone="bad">{errorMessage(share.error, t("common.error"))}</Notice>}
        {current && tooBroad && <Text style={styles.sub}>{t("folderPicker.tooBroad")}</Text>}
        <Button
          disabled={tooBroad}
          pending={share.isPending}
          onPress={() => current && (shared.has(current.path) ? onShared(current.path) : share.mutate(current.path))}
        >
          {current && !tooBroad
            ? t(action === "use" ? "folderPicker.useNamed" : "folderPicker.addNamed", { name: label.length > 18 ? `${label.slice(0, 17)}…` : label })
            : t(action === "use" ? "folderPicker.use" : "folderPicker.add")}
        </Button>
      </View>
    </Modal>
  );
}

/** A long path keeps its end in view: that is the part that tells folders apart. */
function FolderPath({ path }: { path: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.path} numberOfLines={1} ellipsizeMode="head">
      {path}
    </Text>
  );
}

function OnlineDot({ online }: { online: boolean }) {
  const colors = useColors();
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? colors.ok : colors.subtle }} />;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function Choice({ checked, onPress, children }: { checked: boolean; onPress: () => void; children: ReactNode }) {
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked }} onPress={onPress} style={[styles.choice, checked && styles.chipOn]}>
      {children}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    center: { alignItems: "center", paddingVertical: 16 },
    card: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, overflow: "hidden" },
    joinCard: { gap: 16, padding: 14, borderStyle: "dashed", borderColor: colors.edge },
    cardHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 12 },
    computerName: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    more: { width: 32, height: 28, alignItems: "flex-end", justifyContent: "center" },
    cardSub: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingLeft: 38, paddingRight: 14, paddingTop: 6 },
    cardUsage: { paddingLeft: 38, paddingRight: 14, paddingTop: 4 },
    folderRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
    },
    cardFoot: { paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    addRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    sheetAction: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 12 },
    accentBadge: {
      color: colors.accent,
      fontSize: 11,
      fontWeight: "500",
      backgroundColor: colors.accentSoft,
      borderRadius: radius.sm,
      paddingHorizontal: 6,
      paddingVertical: 2,
      overflow: "hidden",
    },
    chipText: { color: colors.fg, fontSize: 14 },
    titleLine: { flexDirection: "row", alignItems: "center", gap: 6 },
    heading: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    name: { color: colors.fg, fontSize: 15 },
    body: { color: colors.body, fontSize: 14, lineHeight: 20 },
    sub: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    muted: { color: colors.muted, fontSize: 14 },
    label: { color: colors.subtle, fontSize: 12 },
    action: { color: colors.accent, fontSize: 14, fontWeight: "500" },
    path: { flexShrink: 1, color: colors.subtle, fontFamily: mono, fontSize: 12 },
    usage: { color: colors.subtle, fontSize: 11, fontVariant: ["tabular-nums"] },
    choice: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: "transparent",
      paddingHorizontal: 10,
      paddingVertical: 10,
    },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: { borderRadius: radius.sm, borderWidth: 1, borderColor: colors.edge, paddingHorizontal: 10, paddingVertical: 8 },
    chipOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentSoft },
    browse: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.edge,
      paddingHorizontal: 10,
      paddingVertical: 10,
    },
    sheet: { flex: 1, gap: 12, backgroundColor: colors.ground, padding: 16 },
    sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
    sheetTitle: { flex: 1, color: colors.fg, fontSize: 17, fontWeight: "600" },
    iconButton: {
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.edge,
    },
    list: { flex: 1, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel },
    listNote: { color: colors.subtle, fontSize: 14, padding: 12 },
    dir: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 12 },
  }),
);


import type { Translate } from "@myrel/i18n";
import { ownWorkspaces } from "@myrel/client";
import { useI18n, useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliId, type ProjectSettings, type ProjectWorkspace, type Runner, type UpdateProjectSettingsInput } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { ArrowUp, ArrowUpToLine, Check, ChevronDown, ChevronRight, ChevronUp, Cloud, Ellipsis, Folder, FolderMinus, FolderPlus, FolderX, House, Laptop, Monitor, Trash2 } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { appPage } from "../../lib/app-page";
import { memoryLow, usageSummary } from "../../lib/format";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { cliName, Option, Sheet } from "../cli-picker";
import { Notice, ValueRow } from "../settings-section";
import { Button, errorMessage, Input } from "../ui";
import { CliDefaultSheet, computerSummary, hasModels } from "./cli-models";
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
 * The places the project's threads run, in the order a new one tries them, as on the web's Work tab:
 * the person's own computers (the default first), the cloud, then other members' computers, which take
 * only their owners' threads. A computer opens to its CLI, that CLI's model and its folders; those are
 * changed only by its owner, since they come from its runner.
 */
export function PlaceList({
  projectId,
  canManage,
  settings,
  onSave,
  workspaces,
  runners,
  cloudSummary,
  cloudRows,
}: {
  projectId: string;
  canManage: boolean;
  settings: ProjectSettings;
  onSave: (input: UpdateProjectSettingsInput) => void;
  workspaces: ProjectWorkspace[];
  /** Only the person's own computers. */
  runners: Runner[];
  cloudSummary: string;
  /** What the cloud's card opens to. */
  cloudRows: ReactNode;
}) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const refresh = useRefreshFolders(projectId);
  const [joining, setJoining] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (row: string) => setOpen(open === row ? null : row);
  const addFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.addWorkspaceFolder(projectId, path, runnerId),
    onSuccess: refresh,
  });
  const removeFolder = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.removeWorkspaceFolder(projectId, path, runnerId),
    onSuccess: refresh,
  });
  // A computer's main folder and CLI go together: changing one sends both, and a new computer joins this way.
  const setMain = useMutation({
    mutationFn: (input: { runnerId: string; path: string; cli: CliId }) => api.setWorkspace(projectId, { ...input, add: true }),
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
  // The first computer of the order is the project's default one.
  const makeFirst = useMutation({ mutationFn: (runnerId: string) => api.setDefaultWorkspace(projectId, runnerId), onSuccess: refresh });
  const removeComputer = useMutation({ mutationFn: (runnerId: string) => api.clearWorkspace(projectId, runnerId), onSuccess: refresh });
  const error = addFolder.error ?? removeFolder.error ?? setMain.error ?? unshare.error ?? makeFirst.error ?? removeComputer.error;

  const target = settings.taskTarget;
  const own = ownWorkspaces(
    workspaces,
    runners.map((r) => r.id),
  );
  const others = workspaces.filter((w) => !own.includes(w));
  const outside = runners.filter((r) => !workspaces.some((w) => w.runnerId === r.id));
  const card = (workspace: ProjectWorkspace, place: number | null) => (
    <ComputerCard
      key={workspace.runnerId}
      place={target === "cloud" ? null : place}
      dimmed={target === "cloud"}
      open={open === workspace.runnerId}
      onToggle={() => toggle(workspace.runnerId)}
      workspace={workspace}
      runner={runners.find((r) => r.id === workspace.runnerId)}
      settings={settings}
      shared={workspaces.some((w) => w.runnerId !== workspace.runnerId && w.cli === workspace.cli)}
      canManage={canManage}
      onSave={onSave}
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
      onMakeFirst={place !== null && place > 1 ? () => makeFirst.mutate(workspace.runnerId) : undefined}
      onRemove={() =>
        Alert.alert(t("projectFolders.removeComputerTitle", { computer: workspace.runnerName }), t("projectFolders.removeComputerBody"), [
          { text: t("mobile.cancel"), style: "cancel" },
          { text: t("projectFolders.removeComputerAction"), style: "destructive", onPress: () => removeComputer.mutate(workspace.runnerId) },
        ])
      }
    />
  );

  return (
    <View style={{ gap: 12 }}>
      {own.map((w, i) => card(w, i + 1))}
      <View style={styles.card}>
        <PlaceHead
          place={target === "local" ? null : target === "cloud" ? 1 : own.length + 1}
          dimmed={target === "local"}
          icon={Cloud}
          name={t("projectSettings.cloudRow")}
          summary={target === "local" ? t("projectSettings.cloudUnused") : cloudSummary}
          open={open === "cloud"}
          onToggle={() => toggle("cloud")}
        />
        {open === "cloud" && <View style={styles.cardPart}>{cloudRows}</View>}
      </View>
      {others.map((w) => card(w, null))}

      {canManage &&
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
  );
}

/** A place's line: its number in the order (none when it takes no new thread), its name and what it runs with. Pressing it opens the card. */
function PlaceHead({
  place,
  dimmed,
  icon: Icon,
  name,
  online,
  note,
  summary,
  open,
  onToggle,
  action,
}: {
  place: number | null;
  dimmed: boolean;
  icon: typeof Folder;
  name: string;
  /** Left out for the cloud, which is always on. */
  online?: boolean;
  /** Under the summary: whose threads it takes, that it is off. */
  note?: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const Chevron = open ? ChevronUp : ChevronDown;
  const state = online === undefined ? null : t(online ? "localFolder.connected" : "localFolder.computerOffline");
  return (
    <View style={styles.cardHead}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[place, name, state, summary, note].filter(Boolean).join(", ")}
        onPress={onToggle}
        style={({ pressed }) => [styles.cardOpen, pressed && { backgroundColor: colors.hover }]}
      >
        <View style={[styles.place, dimmed && styles.dimmed]}>
          <Text style={styles.placeText}>{place ?? "–"}</Text>
        </View>
        <View style={[{ flex: 1, gap: 2 }, dimmed && styles.dimmed]}>
          <View style={styles.titleLine}>
            <Icon size={15} color={colors.muted} />
            <Text style={[styles.computerName, { flexShrink: 1 }]} numberOfLines={1}>
              {name}
            </Text>
            {online !== undefined && <OnlineDot online={online} />}
          </View>
          <Text style={styles.sub}>{summary}</Text>
          {note && <Text style={styles.usage}>{note}</Text>}
        </View>
        <Chevron size={16} color={colors.subtle} />
      </Pressable>
      {action}
    </View>
  );
}

/** One computer of the project: its line, opened to its CLI and model and its folders. */
function ComputerCard({
  place,
  dimmed,
  open: shown,
  onToggle,
  workspace,
  runner: own,
  settings,
  shared,
  canManage,
  onSave,
  onMain,
  onAdd,
  onRemoveFolder,
  onUnshare,
  onMakeFirst,
  onRemove,
}: {
  place: number | null;
  dimmed: boolean;
  open: boolean;
  onToggle: () => void;
  workspace: ProjectWorkspace;
  /** The computer, when it is the person's own. */
  runner?: Runner;
  settings: ProjectSettings;
  /** Another computer of the project runs the same CLI, so they share its model and effort. */
  shared: boolean;
  canManage: boolean;
  onSave: (input: UpdateProjectSettingsInput) => void;
  onMain: (path: string, cli: CliId) => void;
  onAdd: (path: string) => void;
  onRemoveFolder: (path: string) => void;
  /** Stops sharing the folder on the computer, for every project. */
  onUnshare: (path: string) => void;
  /** Left out for the computer that is first already, and for other members' ones. */
  onMakeFirst?: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const { locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  // main/add: picking the main folder or one more; menu: the ⋯ actions; cli: the CLI and model sheet.
  const [open, setOpen] = useState<"main" | "add" | "menu" | "cli" | null>(null);
  // The folder whose ⋯ actions are open.
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  // The computer, when the person may also change what the project does on it.
  const runner = canManage ? own : undefined;
  const blocker = runner ? folderPickerBlocker(runner, t) : null;
  // An offline or older runner cannot browse, but its already shared folders can still be chosen.
  const canChange = !!runner && (!blocker || runner.folders.length > 0);
  const cli = own?.clis.find((c) => c.id === workspace.cli);
  const value = settings.cliModels[workspace.cli];
  const summary = computerSummary(workspace, own, value, t);
  const computer = workspace.runnerName;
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
  const cliChoice = runner && (
    <>
      <Text style={styles.part}>{t("threadSettings.cli")}</Text>
      {runner.clis.map((c) => (
        <Option
          key={c.id}
          kind="radio"
          cli={c.id}
          checked={c.id === workspace.cli}
          title={cliName(c.id)}
          onPress={() => {
            if (c.id !== workspace.cli) onMain(workspace.path, c.id);
            setOpen(null);
          }}
        />
      ))}
    </>
  );

  return (
    <View style={styles.card}>
      <PlaceHead
        place={place}
        dimmed={dimmed}
        icon={own?.platform === "darwin" ? Laptop : Monitor}
        name={computer}
        online={workspace.online}
        note={[!own && t("projectSettings.membersComputer"), !workspace.online && t("localFolder.offline")].filter(Boolean).join(" · ") || undefined}
        summary={summary}
        open={shown}
        onToggle={onToggle}
        action={
          canManage && (
            <Pressable accessibilityRole="button" accessibilityLabel={t("projectFolders.more", { computer })} onPress={() => setOpen("menu")} style={styles.headMore}>
              <Ellipsis size={18} color={colors.subtle} />
            </Pressable>
          )
        }
      />

      {shown && (
        <>
          <View style={styles.cardPart}>
            <ValueRow
              label={`${t("threadSettings.cli")} · ${t("threadSettings.model")}`}
              value={summary}
              // Only the computer's owner has its lists, and only they change its CLI.
              onPress={runner && runner.clis.length > 0 ? () => setOpen("cli") : undefined}
            />
            {shared && cli && hasModels(cli) && <Text style={styles.sub}>{t("projectSettings.modelShared", { cli: cliName(workspace.cli) })}</Text>}
            {workspace.online && workspace.stats && (
              <Text style={[styles.usage, memoryLow(workspace.stats) && { color: colors.bad }]}>{usageSummary(workspace.stats, t, locale)}</Text>
            )}
            {canManage && !own && <Text style={styles.sub}>{t("projectFolders.notOwn")}</Text>}
          </View>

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
            <FolderRow key={path} path={path} label={<Text style={styles.sub}>{t("projectFolders.other")}</Text>} action={moreButton(path)} />
          ))}

          {runner &&
            (blocker ? (
              <Text style={[styles.sub, styles.cardFoot]}>{blocker}</Text>
            ) : (
              <Pressable
                accessibilityRole="button"
                onPress={() => setOpen("add")}
                style={({ pressed }) => [styles.cardFoot, styles.addRow, pressed && { backgroundColor: colors.hover }]}
              >
                <FolderPlus size={15} color={colors.muted} />
                <Text style={[styles.muted, { flexShrink: 1 }]} numberOfLines={1}>
                  {t("projectFolders.add")}
                </Text>
              </Pressable>
            ))}
        </>
      )}

      {open === "menu" && (
        <Sheet open onClose={() => setOpen(null)} title={computer}>
          {onMakeFirst && (
            <Action
              icon={ArrowUpToLine}
              title={t("projectFolders.makeFirst")}
              onPress={() => {
                setOpen(null);
                onMakeFirst();
              }}
            />
          )}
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
      {open === "cli" &&
        // Without the folder's CLI on the computer any more, only the CLI choice is left.
        (cli ? (
          <CliDefaultSheet
            title={computer}
            cli={cli}
            value={value}
            onChange={(next) => onSave({ cliModels: { ...settings.cliModels, [workspace.cli]: next } })}
            onClose={() => setOpen(null)}
            top={cliChoice}
          />
        ) : (
          <Sheet open onClose={() => setOpen(null)} title={computer}>
            {cliChoice}
          </Sheet>
        ))}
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
    cardHead: { flexDirection: "row", alignItems: "center" },
    cardOpen: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 10, paddingVertical: 12 },
    place: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: colors.hover },
    placeText: { color: colors.muted, fontSize: 12, fontVariant: ["tabular-nums"] },
    dimmed: { opacity: 0.6 },
    computerName: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    more: { width: 32, height: 28, alignItems: "flex-end", justifyContent: "center" },
    headMore: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
    cardPart: { gap: 4, paddingHorizontal: 14, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600" },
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


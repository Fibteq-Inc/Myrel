import type { Translate } from "@myrel/i18n";
import { useI18n, useT } from "@myrel/i18n/react";
import { CLI_NAMES, type CliId, type Project, type ProjectWorkspace, type Runner } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { ArrowUp, Check, ChevronRight, Folder, FolderPlus, House, X } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { appPage } from "../../lib/app-page";
import { memoryLow, usageSummary } from "../../lib/format";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Notice, Section } from "../settings-section";
import { Button, errorMessage, Input, Spinner } from "../ui";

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
 * The folders on the person's computers the project's agent may work in: on each computer in the
 * project, its main folder and any others, as in the web's Work tab. Anything outside them, Claude
 * Code asks about in the thread first. Members who cannot change them still see every computer.
 */
export function FolderSettings({ project, canManage }: { project: Project; canManage: boolean }) {
  const t = useT();
  const { locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const refresh = useRefreshFolders(project.id);
  const { data: workspaces = [], isPending } = useQuery({
    queryKey: [...workspaceQueryKey(server, project.id), "all"],
    queryFn: () => api.getWorkspaces(project.id),
  });
  const { data: runners = [] } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners(), enabled: canManage });
  // connect: the folder form, on the computer it was opened from; pick: browsing for another folder on one computer.
  const [mode, setMode] = useState<
    { kind: "idle" } | { kind: "connect"; workspace: ProjectWorkspace | null } | { kind: "pick"; runnerId: string }
  >({ kind: "idle" });
  const add = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.addWorkspaceFolder(project.id, path, runnerId),
    onSuccess: async () => {
      setMode({ kind: "idle" });
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: ({ path, runnerId }: { path: string; runnerId: string }) => api.removeWorkspaceFolder(project.id, path, runnerId),
    onSuccess: refresh,
  });

  if (isPending) {
    return (
      <View style={styles.center}>
        <Spinner />
      </View>
    );
  }
  const hint = canManage ? t("projectFolders.description") : `${t("projectFolders.description")} ${t("projectFolders.readOnly")}`;

  if (workspaces.length === 0 || mode.kind === "connect") {
    return (
      <Section title={t("projectFolders.title")} hint={hint}>
        {mode.kind === "connect" ? (
          <WorkspaceForm project={project} workspace={mode.workspace} onDone={() => setMode({ kind: "idle" })} />
        ) : (
          <View style={{ gap: 10 }}>
            <Text style={styles.sub}>{t("projectFolders.cloud")}</Text>
            {canManage && <Button onPress={() => setMode({ kind: "connect", workspace: null })}>{t("projectFolders.connect")}</Button>}
          </View>
        )}
      </Section>
    );
  }

  const several = workspaces.length > 1;
  const main = workspaces.find((w) => w.isDefault) ?? workspaces[0]!;
  const mainCli = CLI_NAMES[main.cli] ?? main.cli;
  const confirmRemove = (path: string, runnerId: string) =>
    Alert.alert(t("projectFolders.remove", { path }), undefined, [
      { text: t("mobile.cancel"), style: "cancel" },
      { text: t("members.remove"), style: "destructive", onPress: () => remove.mutate({ path, runnerId }) },
    ]);
  const picking = mode.kind === "pick" ? runners.find((r) => r.id === mode.runnerId) : undefined;

  return (
    <Section title={t("projectFolders.title")} hint={hint}>
      {several && <Text style={[styles.sub, { marginBottom: 4 }]}>{t("localFolder.severalHint")}</Text>}
      {workspaces.map((workspace, i) => {
        // Folders are browsed through the computer's runner, so only its owner adds them.
        const runner = runners.find((r) => r.id === workspace.runnerId);
        const blocker = runner ? folderPickerBlocker(runner, t) : null;
        const cli = CLI_NAMES[workspace.cli] ?? workspace.cli;
        return (
          <View key={workspace.runnerId} style={i > 0 && styles.computer}>
            <View style={styles.row}>
              <Folder size={16} color={colors.muted} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.titleLine}>
                  <OnlineDot online={workspace.online} />
                  <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1}>
                    {folderName(workspace.path)}
                  </Text>
                  {several && workspace.isDefault && <Text style={styles.badge}>{t("localFolder.default")}</Text>}
                </View>
                <Text style={styles.sub}>
                  {t("projectFolders.main")} · {t("projectFolders.mainHint", { computer: workspace.runnerName, cli })}
                  {!workspace.online && ` · ${t("localFolder.offline")}`}
                </Text>
                {workspace.online && workspace.stats && (
                  <Text style={[styles.sub, memoryLow(workspace.stats) && { color: colors.bad }]}>{usageSummary(workspace.stats, t, locale)}</Text>
                )}
                <FolderPath path={workspace.path} />
              </View>
              {canManage && (
                <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setMode({ kind: "connect", workspace })}>
                  <Text style={styles.action}>{t("projectFolders.change")}</Text>
                </Pressable>
              )}
            </View>
            {workspace.folders.map((path) => (
              <View key={path} style={styles.row}>
                <Folder size={16} color={colors.subtle} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.name} numberOfLines={1}>
                    {folderName(path)} <Text style={styles.sub}>{t("projectFolders.other")}</Text>
                  </Text>
                  <FolderPath path={path} />
                </View>
                {canManage && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("projectFolders.remove", { path })}
                    hitSlop={8}
                    disabled={remove.isPending}
                    onPress={() => confirmRemove(path, workspace.runnerId)}
                  >
                    <X size={16} color={colors.subtle} />
                  </Pressable>
                )}
              </View>
            ))}
            {canManage &&
              runner &&
              (blocker ? (
                <Text style={[styles.sub, { marginTop: 4 }]}>{blocker}</Text>
              ) : (
                <Button variant="ghost" onPress={() => setMode({ kind: "pick", runnerId: workspace.runnerId })} style={{ marginTop: 4 }}>
                  {several ? t("projectFolders.addOn", { computer: workspace.runnerName }) : t("projectFolders.add")}
                </Button>
              ))}
          </View>
        );
      })}
      <Text style={[styles.sub, { marginTop: 8 }]}>
        {main.cli === "claude" ? t("projectFolders.asksClaude") : t("projectFolders.asksOther", { cli: mainCli })}
      </Text>
      {(add.error || remove.error) && <Notice tone="bad">{errorMessage(add.error ?? remove.error, t("common.error"))}</Notice>}
      {picking && (
        <FolderPicker
          runner={picking}
          onShared={(path) => add.mutate({ path, runnerId: picking.id })}
          onCancel={() => setMode({ kind: "idle" })}
        />
      )}
    </Section>
  );
}

/** Connects or changes the project's folder on one of the person's computers, as the web's WorkspaceForm. */
function WorkspaceForm({ project, workspace, onDone }: { project: Project; workspace: ProjectWorkspace | null; onDone: () => void }) {
  const t = useT();
  const { locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const refresh = useRefreshFolders(project.id);
  const { data: runners = [], isPending } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const { data: workspaces = [] } = useQuery({
    queryKey: [...workspaceQueryKey(server, project.id), "all"],
    queryFn: () => api.getWorkspaces(project.id),
  });
  const [runnerId, setRunnerId] = useState(workspace?.runnerId ?? "");
  const [pickedPath, setPath] = useState(workspace?.path ?? "");
  const [pickedCli, setCli] = useState<CliId | "">(workspace?.cli ?? "");
  const [browsing, setBrowsing] = useState(false);

  // Fall back to the first computer, its first folder and its first CLI.
  const runner = runners.find((r) => r.id === runnerId) ?? runners[0];
  const path = runner?.folders.some((f) => f.path === pickedPath) ? pickedPath : (runner?.folders[0]?.path ?? "");
  const cli = runner?.clis.some((c) => c.id === pickedCli) ? pickedCli : (runner?.clis[0]?.id ?? "");
  // This computer's local folder in the project, when it has one: the form changes that one.
  const inProject = workspaces.find((w) => w.runnerId === runner?.id);
  const pickRunner = (id: string) => {
    const w = workspaces.find((x) => x.runnerId === id);
    setRunnerId(id);
    setPath(w?.path ?? "");
    setCli(w?.cli ?? "");
  };
  const done = async () => {
    await refresh();
    onDone();
  };
  // A computer's folder goes next to the project's others; the first one is the default.
  const save = useMutation({
    mutationFn: () => api.setWorkspace(project.id, { runnerId: runner!.id, path, cli: cli as CliId, add: true }),
    onSuccess: done,
  });
  const clear = useMutation({ mutationFn: () => api.clearWorkspace(project.id, runner!.id), onSuccess: done });
  const makeDefault = useMutation({ mutationFn: () => api.setDefaultWorkspace(project.id, runner!.id), onSuccess: done });

  if (isPending) {
    return (
      <View style={styles.center}>
        <Spinner />
      </View>
    );
  }
  if (!runner) {
    return (
      <View style={{ gap: 10 }}>
        <Text style={styles.body}>{t("localFolder.connectFirst")}</Text>
        {/* Connecting a computer happens on Devices, which the phone app does not have yet. */}
        <Button onPress={() => void WebBrowser.openBrowserAsync(appPage(`${server}/devices`))}>{t("localFolder.connectComputer")}</Button>
        <Button variant="ghost" onPress={onDone}>
          {t("folderPicker.cancel")}
        </Button>
      </View>
    );
  }
  const blocker = folderPickerBlocker(runner, t);
  const error = save.error ?? clear.error ?? makeDefault.error;

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={styles.heading}>{t("localFolder.title")}</Text>
        <Text style={styles.sub}>{workspace ? t("localFolder.intro") : t("localFolder.introCloud")}</Text>
        {workspaces.length > 1 && <Text style={styles.sub}>{t("localFolder.severalHint")}</Text>}
      </View>

      {runners.length > 1 && (
        <Field label={t("localFolder.computer")}>
          {runners.map((r) => {
            const w = workspaces.find((x) => x.runnerId === r.id);
            return (
              <Choice key={r.id} checked={r.id === runner.id} onPress={() => pickRunner(r.id)}>
                {/* Name over usage, both giving way, so a long host name never pushes the row wider than the sheet. */}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.name} numberOfLines={1}>
                    {r.name}
                  </Text>
                  {r.online && r.stats && (
                    <Text style={[styles.usage, memoryLow(r.stats) && { color: colors.bad }]} numberOfLines={1}>
                      {usageSummary(r.stats, t, locale)}
                    </Text>
                  )}
                </View>
                {w && (
                  <Text style={styles.badge}>{workspaces.length > 1 && w.isDefault ? t("localFolder.default") : t("localFolder.inProject")}</Text>
                )}
                <OnlineDot online={r.online} />
              </Choice>
            );
          })}
        </Field>
      )}

      <Field label={runners.length > 1 ? t("localFolder.folder") : t("localFolder.folderOn", { computer: runner.name })}>
        {runner.folders.map((f) => (
          <Choice key={f.path} checked={f.path === path} onPress={() => setPath(f.path)}>
            <Folder size={14} color={colors.subtle} />
            <Text style={styles.path} numberOfLines={1} ellipsizeMode="head">
              {f.path}
            </Text>
          </Choice>
        ))}
        {blocker ? (
          runner.folders.length === 0 && <Text style={styles.sub}>{t("localFolder.noFolders", { reason: blocker })}</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setBrowsing(true)}
            style={({ pressed }) => [styles.browse, pressed && { backgroundColor: colors.hover }]}
          >
            <FolderPlus size={14} color={colors.muted} />
            <Text style={styles.muted}>{runner.folders.length === 0 ? t("localFolder.chooseFolder") : t("localFolder.addFolder")}</Text>
          </Pressable>
        )}
      </Field>

      <Field label={t("localFolder.cli")}>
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
                  <Text style={[styles.muted, on && { color: colors.fg }]}>{CLI_NAMES[c.id] ?? c.id}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </Field>

      {!runner.online && (
        <View style={styles.titleLine}>
          <OnlineDot online={false} />
          <Text style={[styles.sub, { flex: 1 }]}>
            {t("localFolder.runnerOffline", { computer: runner.name, command: "npx myrel-runner service install" })}
          </Text>
        </View>
      )}
      {error && <Notice tone="bad">{errorMessage(error, t("common.error"))}</Notice>}

      <View style={{ gap: 8 }}>
        <Button onPress={() => save.mutate()} pending={save.isPending} disabled={!path || !cli}>
          {inProject ? t("localFolder.save") : workspace ? t("localFolder.addComputer") : t("localFolder.useFolder")}
        </Button>
        {inProject && !inProject.isDefault && (
          <Button variant="ghost" onPress={() => makeDefault.mutate()} pending={makeDefault.isPending}>
            {t("localFolder.makeDefault")}
          </Button>
        )}
        {inProject && (
          <Button variant="ghost" onPress={() => clear.mutate()} pending={clear.isPending}>
            {t("localFolder.disconnect")}
          </Button>
        )}
        <Button variant="ghost" onPress={onDone}>
          {t("folderPicker.cancel")}
        </Button>
      </View>

      {browsing && (
        <FolderPicker
          runner={runner}
          onShared={(shared) => {
            setPath(shared);
            setBrowsing(false);
          }}
          onCancel={() => setBrowsing(false)}
        />
      )}
    </View>
  );
}

/**
 * A full-screen browser of a computer's folders through its runner, sharing the one picked.
 * Only folder names are fetched, never files.
 */
function FolderPicker({ runner, onShared, onCancel }: { runner: Runner; onShared: (path: string) => void; onCancel: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  // undefined: the computer's home folder.
  const [path, setPath] = useState<string | undefined>();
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
        {current && shared.has(current.path) ? (
          <Button onPress={() => onShared(current.path)}>{t("folderPicker.alreadyShared")}</Button>
        ) : (
          <Button disabled={tooBroad} pending={share.isPending} onPress={() => current && share.mutate(current.path)}>
            {current && !tooBroad ? t("folderPicker.shareNamed", { name: label.length > 18 ? `${label.slice(0, 17)}…` : label }) : t("folderPicker.share")}
          </Button>
        )}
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
    computer: { marginTop: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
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
    badge: { color: colors.muted, fontSize: 11, backgroundColor: colors.hover, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2, overflow: "hidden" },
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


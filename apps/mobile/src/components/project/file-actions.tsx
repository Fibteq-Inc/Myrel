import { ApiError, buildFileTree, displayName, type FileFolder, freePath } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { ProjectFile } from "@myrel/protocol";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Copy, FolderInput, type LucideIcon, Pencil, Share2, Trash2, Upload } from "lucide-react-native";
import { useRef, useState } from "react";
import { Alert, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openWithSystem } from "../../lib/open-file";
import { platform } from "../../lib/platform";
import { filesQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Button, errorMessage } from "../ui";

export type FileTarget = { path: string; isFolder: boolean };

type Dialog = { mode: "rename" | "move"; target: FileTarget };

function readDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(blob);
  });
}

/**
 * What can be done to a project file or folder on the phone: a sheet of actions (open in another
 * app, upload into a folder, rename, move, copy the path, delete) and the rename/move sheet.
 * `onMoved` and `onDeleted` let the screen follow the file.
 */
export function useFileActions(
  projectId: string,
  { onMoved, onDeleted, onUploaded }: { onMoved?: (from: string, to: string) => void; onDeleted?: (path: string) => void; onUploaded?: (folder: string) => void } = {},
) {
  const t = useT();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const [menu, setMenu] = useState<FileTarget | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // iOS cannot show the next sheet or alert while this one is still sliding away, so the chosen
  // action runs once it is gone (onDismiss); Android has no such wait.
  const after = useRef<(() => void) | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const key = filesQueryKey(server, projectId);
  const files = () => queryClient.getQueryData<ProjectFile[]>(key) ?? [];
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const fail = (err: unknown) => Alert.alert(t("common.error"), errorMessage(err, t("common.error")));

  async function upload(folder: string) {
    const picked = await platform.pickFiles({ multiple: true });
    if (!picked.length) return;
    const taken = new Set(files().map((f) => f.path));
    setBusy(t("files.uploadTo", { folder: folder || "/" }));
    try {
      for (const f of picked) {
        const path = freePath(taken, folder, f.name);
        taken.add(path);
        await api.putFile(projectId, path, f.blob);
      }
      await refresh();
      onUploaded?.(folder);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  async function share(path: string) {
    setBusy(displayName(path));
    try {
      const blob = await api.getFile(projectId, path);
      await openWithSystem(await readDataUrl(blob), path, blob.type);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  function remove({ path, isFolder }: FileTarget) {
    const count = isFolder ? files().filter((f) => f.path.startsWith(`${path}/`)).length : 1;
    Alert.alert(
      isFolder ? t("files.deleteFolderConfirm", { path, count: String(count) }) : t("knowledge.deleteFileConfirm", { path }),
      undefined,
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("knowledge.delete"),
          style: "destructive",
          onPress: async () => {
            try {
              if (isFolder) await api.deleteFolder(projectId, path);
              else await api.deleteFile(projectId, path);
              await refresh();
              onDeleted?.(path);
            } catch (err) {
              fail(err);
            }
          },
        },
      ],
    );
  }

  /** Moves or renames; says why when the server refuses, null when done. */
  async function move(from: string, to: string): Promise<string | null> {
    try {
      await api.moveFile(projectId, from, to);
      await refresh();
      onMoved?.(from, to);
      return null;
    } catch (err) {
      const code = err instanceof ApiError && typeof err.body === "object" && err.body && "error" in err.body ? err.body.error : null;
      return code === "exists"
        ? t("files.moveExists", { path: to })
        : code === "into_itself"
          ? t("files.moveIntoItself")
          : code === "not_found"
            ? t("files.moveGone")
            : errorMessage(err, t("common.error"));
    }
  }

  const items = (target: FileTarget): SheetItem[] => [
    ...(target.isFolder
      ? [{ Icon: Upload, label: t("files.uploadHere"), run: () => void upload(target.path) }]
      : [{ Icon: Share2, label: t("mobile.openFile"), run: () => void share(target.path) }]),
    { Icon: Pencil, label: t("files.rename"), run: () => setDialog({ mode: "rename", target }) },
    { Icon: FolderInput, label: t("files.move"), run: () => setDialog({ mode: "move", target }) },
    { Icon: Copy, label: t("files.copyPath"), run: () => void Clipboard.setStringAsync(target.isFolder ? `${target.path}/` : target.path) },
    { Icon: Trash2, label: t("knowledge.delete"), danger: true, run: () => remove(target) },
  ];

  const element = (
    <>
      {menu && (
        <ActionSheet
          visible={menuOpen}
          title={menu.path}
          items={items(menu)}
          onClose={() => setMenuOpen(false)}
          onChoose={(run) => {
            setMenuOpen(false);
            if (Platform.OS === "ios") after.current = run;
            else run();
          }}
          onDismiss={() => {
            const run = after.current;
            after.current = null;
            run?.();
          }}
        />
      )}
      {dialog && (
        <PathSheet
          {...dialog}
          folders={folderPaths(buildFileTree(files()))}
          onClose={() => setDialog(null)}
          onSubmit={async (to) => {
            const why = to === dialog.target.path ? null : await move(dialog.target.path, to);
            if (!why) setDialog(null);
            return why;
          }}
        />
      )}
      {busy && <BusyNote text={busy} />}
    </>
  );

  const open = (target: FileTarget) => {
    setMenu(target);
    setMenuOpen(true);
  };
  return { open, upload, element, busy: !!busy };
}

function folderPaths(root: FileFolder): string[] {
  const out: string[] = [];
  const walk = (f: FileFolder) => {
    for (const c of f.children)
      if (c.kind === "folder") {
        out.push(c.path);
        walk(c);
      }
  };
  walk(root);
  return out;
}

type SheetItem = { Icon: LucideIcon; label: string; danger?: boolean; run: () => void };

function ActionSheet({
  visible,
  title,
  items,
  onClose,
  onChoose,
  onDismiss,
}: {
  visible: boolean;
  title: string;
  items: SheetItem[];
  onClose: () => void;
  onChoose: (run: () => void) => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismiss}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <Text style={styles.sheetTitle} numberOfLines={2}>
          {title}
        </Text>
        {items.map((item) => (
          <Pressable
            key={item.label}
            accessibilityRole="button"
            onPress={() => onChoose(item.run)}
            style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.hover }]}
          >
            <item.Icon size={18} color={item.danger ? colors.bad : colors.muted} />
            <Text style={[styles.itemText, item.danger && { color: colors.bad }]}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  );
}

/** Rename (a new name in the same folder) or move (a folder to put it in; typing a new path makes one). */
function PathSheet({
  mode,
  target,
  folders,
  onClose,
  onSubmit,
}: Dialog & { folders: string[]; onClose: () => void; onSubmit: (to: string) => Promise<string | null> }) {
  const t = useT();
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { path, isFolder } = target;
  const name = path.split("/").at(-1)!;
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const [value, setValue] = useState(mode === "rename" ? name : parent);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const clean = value.trim().replace(/^\/+|\/+$/g, "");
  const to = mode === "rename" ? (parent ? `${parent}/${clean}` : clean) : clean ? `${clean}/${name}` : name;
  const invalid = mode === "rename" && (!clean || clean.includes("/"));
  const choices = ["", ...folders.filter((f) => f !== path && !f.startsWith(`${path}/`) && f !== parent)];
  const submit = async () => {
    if (invalid || busy || to === path) return;
    setBusy(true);
    setRefused(await onSubmit(to));
    setBusy(false);
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 12, gap: 12 }]}>
          <Text style={styles.title}>
            {mode === "rename" ? (isFolder ? t("files.renameFolder") : t("files.renameFile")) : t("files.moveTitle", { name })}
          </Text>
          <Text style={styles.label}>{mode === "rename" ? t("files.newName") : t("files.targetFolder")}</Text>
          <TextInput
            autoFocus
            value={value}
            onChangeText={(v) => {
              setValue(v);
              setRefused(null);
            }}
            placeholder={mode === "move" ? t("files.topFolder") : undefined}
            placeholderTextColor={colors.subtle}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => void submit()}
            style={styles.input}
          />
          {mode === "move" && (
            <FlatList
              data={choices}
              keyExtractor={(f) => f || "/"}
              style={{ maxHeight: 200 }}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <Pressable onPress={() => setValue(item)} style={({ pressed }) => [styles.choice, pressed && { backgroundColor: colors.hover }]}>
                  <Text style={[styles.choiceText, item === clean && { color: colors.accent }]} numberOfLines={1}>
                    {item ? `${item}/` : t("files.topFolder")}
                  </Text>
                </Pressable>
              )}
            />
          )}
          <Text style={styles.hint}>
            {t("files.newPath")} <Text style={{ fontFamily: mono }}>{to || "…"}</Text>
          </Text>
          {refused && (
            <Text accessibilityRole="alert" style={[styles.hint, { color: colors.bad, fontSize: 13 }]}>
              {refused}
            </Text>
          )}
          <Text style={styles.hint}>{t("files.moveLinksNote")}</Text>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button variant="ghost" onPress={onClose} style={{ flex: 1 }}>
              {t("common.cancel")}
            </Button>
            <Button onPress={() => void submit()} pending={busy} disabled={invalid || to === path} style={{ flex: 1 }}>
              {mode === "rename" ? t("files.rename") : t("files.move")}
            </Button>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function BusyNote({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <View pointerEvents="none" style={styles.busy}>
      <Text style={styles.busyText} numberOfLines={1}>
        {text}…
      </Text>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 16,
      paddingTop: 16,
    },
    sheetTitle: { color: colors.subtle, fontSize: 12, fontFamily: mono, marginBottom: 6 },
    item: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 13, paddingHorizontal: 6, borderRadius: radius.sm },
    itemText: { color: colors.body, fontSize: 15 },
    title: { color: colors.fg, fontSize: 16, fontWeight: "600" },
    label: { color: colors.muted, fontSize: 13 },
    input: {
      borderWidth: 1,
      borderColor: colors.edge,
      borderRadius: radius.sm,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.fg,
      fontFamily: mono,
      fontSize: 14,
      backgroundColor: colors.raised,
    },
    choice: { paddingVertical: 9, paddingHorizontal: 6, borderRadius: radius.sm },
    choiceText: { color: colors.body, fontFamily: mono, fontSize: 13 },
    hint: { color: colors.subtle, fontSize: 12, lineHeight: 17 },
    busy: {
      position: "absolute",
      left: 16,
      right: 16,
      bottom: 24,
      borderRadius: radius.md,
      backgroundColor: colors.raised,
      borderWidth: 1,
      borderColor: colors.edge,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    busyText: { color: colors.body, fontSize: 13 },
  }),
);

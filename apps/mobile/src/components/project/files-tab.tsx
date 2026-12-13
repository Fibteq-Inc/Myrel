import { buildFileTree, displayName, type FileFolder, fileKind, type FileTreeNode, filterFileTree, formatFileSize, parentFolders } from "@myrel/client";
import { useI18n } from "@myrel/i18n/react";
import { UPLOADS_FOLDER } from "@myrel/protocol";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import {
  ChevronRight,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FileSpreadsheet,
  FileText,
  FileVideoCamera,
  Folder,
  FolderOpen,
  Globe,
  type LucideIcon,
  MoreHorizontal,
  Search,
  Upload,
  X,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useProjectId } from "../../lib/project";
import { filesQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { errorMessage, Spinner } from "../ui";
import { Empty } from "./empty";
import { useFileActions } from "./file-actions";

const OPEN_KEY = (projectId: string) => `myrel.files.open.${projectId}`;
const INDENT = 18;

const ICONS: Record<ReturnType<typeof fileKind>, LucideIcon> = {
  image: FileImage,
  pdf: FileText,
  video: FileVideoCamera,
  audio: FileMusic,
  markdown: FileText,
  csv: FileSpreadsheet,
  html: Globe,
  text: FileCode,
  archive: FileArchive,
  office: FileText,
  other: File,
};

type Row = { node: FileTreeNode; depth: number };

function flatten(root: FileFolder, open: Set<string>, all: boolean): Row[] {
  const rows: Row[] = [];
  const walk = (folder: FileFolder, depth: number) => {
    for (const node of folder.children) {
      rows.push({ node, depth });
      if (node.kind === "folder" && (all || open.has(node.path))) walk(node, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/**
 * The project's shared files as a folder tree: folders open and close with a tap (remembered on
 * this phone), search filters the whole tree, a file opens its preview, and ⋯ or a long press
 * offers upload here, rename, move, copy path and delete.
 */
export function FilesTab() {
  const { t, locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const { api, server } = useSession();
  const projectId = useProjectId();
  const files = useQuery({
    queryKey: filesQueryKey(server, projectId),
    queryFn: () => api.listFiles(projectId),
  });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    void AsyncStorage.getItem(OPEN_KEY(projectId)).then((saved) => {
      try {
        const list = JSON.parse(saved ?? "[]");
        if (live && Array.isArray(list)) setOpen(new Set(list.filter((p): p is string => typeof p === "string")));
      } catch {
        // A broken entry: start with everything closed.
      }
    });
    return () => {
      live = false;
    };
  }, [projectId]);

  const updateOpen = (change: (next: Set<string>) => void) =>
    setOpen((prev) => {
      const next = new Set(prev);
      change(next);
      void AsyncStorage.setItem(OPEN_KEY(projectId), JSON.stringify([...next]));
      return next;
    });
  const reveal = (folder: string) =>
    updateOpen((next) => {
      for (const p of parentFolders(`${folder}/x`)) next.add(p);
    });

  const actions = useFileActions(projectId, {
    onUploaded: (folder) => folder && reveal(folder),
    onMoved: (from, to) =>
      updateOpen((next) => {
        for (const p of [...next])
          if (p === from || p.startsWith(`${from}/`)) {
            next.delete(p);
            next.add(to + p.slice(from.length));
          }
      }),
  });

  const tree = useMemo(() => buildFileTree(files.data ?? []), [files.data]);
  const searching = query.trim().length > 0;
  const shown = useMemo(() => filterFileTree(tree, query.trim()), [tree, query]);
  const rows = useMemo(() => (shown ? flatten(shown, open, searching) : []), [shown, open, searching]);
  const when = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), [locale]);

  if (files.isPending) {
    return (
      <View style={styles.center}>
        <Spinner size={22} color={colors.subtle} />
      </View>
    );
  }
  if (files.error) return <Empty title={errorMessage(files.error, t("common.error"))} />;

  const empty = (files.data ?? []).length === 0;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.bar}>
        <View style={styles.search}>
          <Search size={15} color={colors.subtle} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t("files.search")}
            placeholderTextColor={colors.subtle}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={styles.searchInput}
          />
          {searching && (
            <Pressable accessibilityLabel={t("files.clearSearch")} hitSlop={10} onPress={() => setQuery("")}>
              <X size={15} color={colors.subtle} />
            </Pressable>
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("knowledge.upload")}
          disabled={actions.busy}
          onPress={() => void actions.upload("")}
          style={({ pressed }) => [styles.barButton, pressed && { backgroundColor: colors.hover }]}
        >
          <Upload size={17} color={colors.fg} />
        </Pressable>
      </View>
      <FlatList<Row>
        data={rows}
        keyExtractor={(r) => `${r.node.kind}:${r.node.path}`}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={files.isRefetching} onRefresh={() => void files.refetch()} tintColor={colors.subtle} />}
        ListEmptyComponent={
          empty ? (
            <Empty icon={<FolderOpen size={22} color={colors.subtle} />} title={t("knowledge.filesEmpty")} />
          ) : (
            <Empty title={t("files.noMatch", { query: query.trim() })} />
          )
        }
        ListFooterComponent={
          empty ? undefined : <Text style={styles.footer}>{t("files.total", { count: String(tree.count), size: formatFileSize(tree.size) })}</Text>
        }
        renderItem={({ item: { node, depth } }) => {
          const isFolder = node.kind === "folder";
          const isOpen = isFolder && (searching || open.has(node.path));
          const Icon = isFolder ? (isOpen ? FolderOpen : Folder) : ICONS[fileKind(node.path, node.file.contentType)];
          const meta = isFolder
            ? String(node.count)
            : node.path.startsWith(`${UPLOADS_FOLDER}/`)
              ? when.format(new Date(node.file.updatedAt))
              : formatFileSize(node.file.size);
          const press = () =>
            isFolder
              ? updateOpen((next) => (next.has(node.path) ? next.delete(node.path) : next.add(node.path)))
              : router.push(`/projects/${projectId}/file?path=${encodeURIComponent(node.path)}` as Href);
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={isFolder ? { expanded: isOpen } : undefined}
              accessibilityLabel={isFolder ? node.name : displayName(node.path)}
              onPress={press}
              onLongPress={() => actions.open({ path: node.path, isFolder })}
              style={({ pressed }) => [styles.row, { paddingLeft: 8 + depth * INDENT }, pressed && { backgroundColor: colors.hover }]}
            >
              {Array.from({ length: depth }, (_, i) => (
                <View key={i} style={[styles.guide, { left: 17 + i * INDENT }]} />
              ))}
              <View style={styles.chevron}>
                {isFolder && <ChevronRight size={15} color={colors.subtle} style={isOpen ? { transform: [{ rotate: "90deg" }] } : undefined} />}
              </View>
              <Icon size={17} color={isFolder ? colors.accent : colors.muted} />
              <Text style={styles.name} numberOfLines={1}>
                {isFolder ? node.name : displayName(node.path)}
              </Text>
              <Text style={styles.meta}>{meta}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("files.moreFor", { name: node.name })}
                hitSlop={8}
                onPress={() => actions.open({ path: node.path, isFolder })}
                style={styles.more}
              >
                <MoreHorizontal size={17} color={colors.subtle} />
              </Pressable>
            </Pressable>
          );
        }}
      />
      {actions.element}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
    search: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      height: 40,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.raised,
    },
    searchInput: { flex: 1, color: colors.fg, fontSize: 15, paddingVertical: 0 },
    barButton: {
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.edge,
    },
    list: { paddingHorizontal: 6, paddingBottom: 24, flexGrow: 1 },
    row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingRight: 4, borderRadius: radius.sm },
    guide: { position: "absolute", top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: colors.line },
    chevron: { width: 15, alignItems: "center" },
    name: { flex: 1, minWidth: 0, color: colors.body, fontSize: 15 },
    meta: { color: colors.subtle, fontSize: 12, fontVariant: ["tabular-nums"] },
    more: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
    footer: { color: colors.subtle, fontSize: 12, paddingHorizontal: 10, paddingTop: 12 },
  }),
);

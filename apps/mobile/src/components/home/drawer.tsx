import { withProjectPinned } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { LiveThread, Project } from "@myrel/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { type Href, useRouter } from "expo-router";
import { ChevronRight, House, Pin, Plus, Settings } from "lucide-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { ProjectBadge } from "../project-badge";
import { errorMessage, Input, MyrelMark } from "../ui";

/**
 * The app's menu, opened from the home screen's ☰, as the web's sidebar: Home, the person's projects
 * with their open threads, and Settings. Each project has a pin toggle (a long press does the same);
 * pinned ones come first, set apart from the rest by a line.
 */
export function HomeDrawer({ open, onClose, projects }: { open: boolean; onClose: () => void; projects: Project[] }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const go = (href: string) => {
    onClose();
    router.push(href as Href);
  };
  const create = useMutation({
    mutationFn: (projectName: string) => api.createProject({ name: projectName }),
    onSuccess: (project) => {
      setCreating(false);
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["projects", server] });
      go(`/projects/${project.id}`);
    },
  });
  // Moves the row at once; the server's order replaces it when the list refetches.
  const pin = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => api.pinProject(id, pinned),
    onMutate: async ({ id, pinned }) => {
      const key = ["projects", server];
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const before = queryClient.getQueryData<Project[]>(key);
      if (before) queryClient.setQueryData(key, withProjectPinned(before, id, pinned));
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(["projects", server], context.before);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["projects", server], exact: true }),
  });

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.frame}>
        <View style={[styles.panel, { paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 8) }]}>
          <View style={styles.brand}>
            <MyrelMark size={28} />
            <Text style={styles.brandText}>Myrel</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: true }} onPress={onClose} style={[styles.item, styles.itemActive]}>
            <House size={18} color={colors.accent} />
            <Text style={[styles.itemText, { color: colors.fg }]}>{t("nav.home")}</Text>
          </Pressable>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{t("rail.projects")}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("mobile.newProject")} hitSlop={10} onPress={() => setCreating((v) => !v)}>
              <Plus size={18} color={colors.subtle} />
            </Pressable>
          </View>
          {creating && (
            <View style={{ paddingHorizontal: 8, gap: 6, marginBottom: 6 }}>
              <Input
                value={name}
                onChangeText={setName}
                placeholder={t("projects.name")}
                autoFocus
                autoCapitalize="sentences"
                returnKeyType="done"
                editable={!create.isPending}
                onSubmitEditing={() => name.trim() && create.mutate(name.trim())}
              />
              {create.error && <Text style={styles.error}>{errorMessage(create.error, t("common.error"))}</Text>}
            </View>
          )}
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 8 }}>
            {projects.map((p, i) => {
              const open = unfolded[p.id] ?? false;
              const live = p.live ?? [];
              const working = p.live ? live.filter((l) => l.state === "working").length : (p.activity?.working ?? 0);
              const waiting = p.activity?.waiting ?? 0;
              return (
                <View key={p.id}>
                  <View style={styles.projectRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: open }}
                      accessibilityLabel={t(open ? "nav.hideThreads" : "nav.showThreads", { name: p.name })}
                      hitSlop={6}
                      onPress={() => setUnfolded((u) => ({ ...u, [p.id]: !open }))}
                      style={styles.chevron}
                    >
                      <ChevronRight size={15} color={colors.subtle} style={open ? { transform: [{ rotate: "90deg" }] } : undefined} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityHint={p.pinned ? t("projects.unpin") : t("projects.pin")}
                      onPress={() => go(`/projects/${p.id}`)}
                      onLongPress={() => {
                        void Haptics.selectionAsync().catch(() => {});
                        pin.mutate({ id: p.id, pinned: !p.pinned });
                      }}
                      style={({ pressed }) => [styles.project, pressed && { backgroundColor: colors.hover }]}
                    >
                      <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={24} />
                      <Text style={styles.projectName} numberOfLines={1}>
                        {p.name}
                      </Text>
                      {working > 0 && <View style={[styles.dot, { backgroundColor: colors.accent }]} accessibilityLabel={t("projects.working", { count: working })} />}
                      {waiting > 0 && (
                        <View style={styles.pill} accessibilityLabel={t("projects.waiting", { count: waiting })}>
                          <Text style={styles.pillText}>{waiting}</Text>
                        </View>
                      )}
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={p.pinned ? t("projects.unpin") : t("projects.pin")}
                      accessibilityState={{ selected: !!p.pinned }}
                      hitSlop={6}
                      onPress={() => pin.mutate({ id: p.id, pinned: !p.pinned })}
                      style={styles.pin}
                    >
                      <Pin size={15} color={p.pinned ? colors.link : colors.subtle} fill={p.pinned ? colors.link : "transparent"} />
                    </Pressable>
                  </View>
                  {open && (
                    <View style={styles.threads}>
                      {live.map((thread) => (
                        <ThreadRow key={thread.id} thread={thread} onPress={() => go(`/projects/${p.id}/threads/${thread.id}`)} />
                      ))}
                      {live.length === 0 && <Text style={[styles.threadText, { paddingHorizontal: 8, paddingVertical: 6 }]}>{t("nav.noLive")}</Text>}
                      <Pressable accessibilityRole="button" onPress={() => go(`/projects/${p.id}`)} style={styles.thread}>
                        <Text style={styles.threadText}>{t("nav.allThreads")}</Text>
                      </Pressable>
                    </View>
                  )}
                  {p.pinned && projects[i + 1] && !projects[i + 1]?.pinned && <View style={styles.pinLine} />}
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable accessibilityRole="button" onPress={() => go("/settings")} style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.hover }]}>
              <Settings size={18} color={colors.muted} />
              <Text style={styles.itemText}>{t("settings.title")}</Text>
            </Pressable>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("shell.closeMenu")} onPress={onClose} style={styles.scrim} />
      </View>
    </Modal>
  );
}

function ThreadRow({ thread, onPress }: { thread: LiveThread; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const dot = { working: colors.accent, queued: colors.subtle, waiting: colors.warn, failed: colors.bad, replied: colors.ok }[thread.state];
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.thread, pressed && { backgroundColor: colors.hover }]}>
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={[styles.threadText, { flex: 1 }]} numberOfLines={1}>
        {thread.title}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    frame: { flex: 1, flexDirection: "row" },
    panel: { width: "82%", maxWidth: 340, backgroundColor: colors.panel, borderRightWidth: 1, borderColor: colors.line },
    scrim: { flex: 1, backgroundColor: colors.scrim },
    brand: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
    brandText: { color: colors.fg, fontSize: 17, fontWeight: "600" },
    item: { flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 10, borderRadius: radius.md },
    itemActive: { backgroundColor: colors.card },
    itemText: { color: colors.muted, fontSize: 15 },
    section: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingTop: 18, paddingBottom: 8 },
    sectionTitle: { color: colors.subtle, fontSize: 12, fontWeight: "600", letterSpacing: 0.7, textTransform: "uppercase" },
    projectRow: { flexDirection: "row", alignItems: "center" },
    pin: { width: 34, height: 40, alignItems: "center", justifyContent: "center" },
    pinLine: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginHorizontal: 8, marginVertical: 6 },
    chevron: { width: 26, height: 40, alignItems: "center", justifyContent: "center" },
    project: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingRight: 4, borderRadius: radius.md },
    projectName: { flex: 1, color: colors.body, fontSize: 15 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    pill: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: "center", justifyContent: "center", backgroundColor: colors.warnSoft, borderWidth: 1, borderColor: colors.warnLine },
    pillText: { color: colors.warn, fontSize: 11.5, fontWeight: "600" },
    threads: { marginLeft: 22, paddingLeft: 10, borderLeftWidth: 1, borderColor: colors.line, marginBottom: 6 },
    thread: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 8 },
    threadText: { color: colors.muted, fontSize: 14 },
    footer: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 8 },
    error: { color: colors.bad, fontSize: 13 },
  }),
);

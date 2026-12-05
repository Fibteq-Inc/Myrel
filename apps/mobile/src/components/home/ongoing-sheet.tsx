import { closedThreads, liveThreadGroups, type LiveThreadRow, type RecentThread } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { LiveThread, Project } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import { ArrowUpRight, ChevronLeft, CircleAlert, CircleCheck, CircleDashed, CirclePause, History, MessageSquareReply } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../../lib/session";
import { type Colors, makeStyles, radius, useColors } from "../../theme";
import { ProjectBadge } from "../project-badge";
import { Spinner, useRelativeTime } from "../ui";
import { WaitingBadge } from "../thread-status";

/**
 * What the home screen's status line opens, from the bottom: the threads waiting for the person, then
 * those at work, then those that replied and are not closed yet, across their projects (the web's ongoing panel). Tapping one opens its sheet (ThreadSheet);
 * the arrow opens the thread.
 */
export function OngoingSheet({
  projects,
  selected,
  closedFirst = false,
  onPick,
  onClose,
}: {
  projects: Project[];
  selected: string | null;
  /** Opens on the recently closed threads, as the status line does when nothing is ongoing. */
  closedFirst?: boolean;
  onPick: (row: LiveThreadRow) => void;
  onClose: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const closed = useClosedThreads(projects);
  const [closedView, setClosedView] = useState(closedFirst);
  const { waiting, working, replied } = liveThreadGroups(projects);
  const live = waiting.length + working.length + replied.length > 0;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.grab} />
        {closedView ? (
          <>
            <View style={styles.titleRow}>
              {live && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("home.closed.back")}
                  hitSlop={8}
                  onPress={() => setClosedView(false)}
                  style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}
                >
                  <ChevronLeft size={20} color={colors.muted} />
                </Pressable>
              )}
              <Text style={[styles.title, live && { paddingHorizontal: 0 }]} accessibilityRole="header">
                {t("home.closed.title")}
              </Text>
            </View>
            <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 4 }}>
              {closed.map((row) => (
                <ClosedRow key={row.notification.id} row={row} onClose={onClose} />
              ))}
            </ScrollView>
          </>
        ) : (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {t("home.ongoing.title")}
            </Text>
            <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 4 }}>
              {!live && <Text style={styles.empty}>{t("projects.liveEmpty")}</Text>}
              <Group title={t("status.reviewReady")} warn rows={waiting} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("status.working")} rows={working} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("status.replied")} rows={replied} selected={selected} onPick={onPick} onClose={onClose} />
            </ScrollView>
            {closed.length > 0 && (
              <View style={styles.foot}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("home.closed.title")}
                  hitSlop={6}
                  onPress={() => setClosedView(true)}
                  style={({ pressed }) => [styles.footIcon, pressed && { backgroundColor: colors.hover }]}
                >
                  <History size={18} color={colors.subtle} />
                </Pressable>
              </View>
            )}
          </>
        )}
      </View>
    </Modal>
  );
}

/** The threads last closed across the person's projects, newest first, read from their notifications. */
export function useClosedThreads(projects: Project[]): RecentThread[] {
  const { api, server } = useSession();
  const notifications = useQuery({ queryKey: ["notifications", server], queryFn: () => api.listNotifications(), staleTime: 60_000 });
  return useMemo(() => closedThreads(notifications.data?.notifications ?? [], projects), [notifications.data, projects]);
}

/** A recently closed thread; a tap opens it. */
function ClosedRow({ row, onClose }: { row: RecentThread; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const relativeTime = useRelativeTime();
  const { project, notification } = row;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => {
        onClose();
        router.push(`/projects/${project.id}/threads/${notification.threadId}` as Href);
      }}
      style={({ pressed }) => [styles.closedRow, pressed && { backgroundColor: colors.hover }]}
    >
      <CircleCheck size={16} color={colors.ok} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={styles.threadTitle} numberOfLines={1}>
          {notification.title}
        </Text>
        <View style={styles.closedSub}>
          <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={14} />
          <Text style={[styles.sub, { flexShrink: 1 }]} numberOfLines={1}>
            {project.name} · {relativeTime(notification.createdAt)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function Group({
  title,
  warn,
  rows,
  selected,
  onPick,
  onClose,
}: {
  title: string;
  warn?: boolean;
  rows: LiveThreadRow[];
  selected: string | null;
  onPick: (row: LiveThreadRow) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  if (rows.length === 0) return null;
  return (
    <View>
      <Text style={[styles.group, { color: warn ? colors.warn : colors.subtle }]}>
        {title} · {rows.length}
      </Text>
      {rows.map((row) => (
        <Row key={row.thread.id} row={row} chosen={selected === row.thread.id} onPick={onPick} onClose={onClose} />
      ))}
    </View>
  );
}

function Row({ row, chosen, onPick, onClose }: { row: LiveThreadRow; chosen: boolean; onPick: (row: LiveThreadRow) => void; onClose: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const { project, thread } = row;
  return (
    <View style={[styles.row, chosen && styles.chosen]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: chosen }}
        onPress={() => {
          onClose();
          onPick(row);
        }}
        style={({ pressed }) => [styles.pick, pressed && { opacity: 0.6 }]}
      >
        <StateIcon state={thread.state} colors={colors} />
        <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={22} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.threadTitle} numberOfLines={1}>
            {thread.title}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {project.name} · <StateLabel thread={thread} colors={colors} />
          </Text>
        </View>
        <WaitingBadge count={thread.cards} />
      </Pressable>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={t("home.ongoing.open", { thread: thread.title })}
        hitSlop={8}
        onPress={() => {
          onClose();
          router.push(`/projects/${project.id}/threads/${thread.id}` as Href);
        }}
        style={({ pressed }) => [styles.open, pressed && { opacity: 0.6 }]}
      >
        <ArrowUpRight size={17} color={colors.subtle} />
      </Pressable>
    </View>
  );
}

function StateIcon({ state, colors }: { state: LiveThread["state"]; colors: Colors }) {
  switch (state) {
    case "working":
      return <Spinner size={15} color={colors.accent} />;
    case "queued":
      return <CircleDashed size={15} color={colors.subtle} />;
    case "waiting":
      return <CirclePause size={15} color={colors.warn} />;
    case "failed":
      return <CircleAlert size={15} color={colors.bad} />;
    case "replied":
      return <MessageSquareReply size={15} color={colors.subtle} />;
  }
}

/** What the thread is up to: the plan's step at work, what it asks when waiting, when it replied. */
function StateLabel({ thread, colors }: { thread: LiveThread; colors: Colors }) {
  const t = useT();
  const relativeTime = useRelativeTime();
  if (thread.state === "replied") return <Text>{`${t("status.replied")} · ${relativeTime(thread.updatedAt)}`}</Text>;
  if (thread.state === "failed") return <Text style={{ color: colors.bad }}>{t("status.failed")}</Text>;
  if (thread.state === "queued") return <Text>{t("projects.liveQueued")}</Text>;
  if (thread.state === "waiting") {
    if (thread.cards && !thread.needs) return <Text>{t("chat.waiting", { count: thread.cards })}</Text>;
    return (
      <Text>{thread.needs === "decision" ? t("projects.liveDecision") : thread.needs === "review" ? t("projects.liveReview") : t("status.reviewReady")}</Text>
    );
  }
  return <Text>{[thread.step ?? t("status.working"), thread.progress].filter(Boolean).join(" ")}</Text>;
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      maxHeight: "75%",
      gap: 4,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 8,
      paddingTop: 8,
    },
    grab: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: colors.edge, marginBottom: 6 },
    title: { color: colors.fg, fontSize: 16, fontWeight: "600", paddingHorizontal: 8, paddingBottom: 2 },
    empty: { color: colors.subtle, fontSize: 13, padding: 8 },
    group: { fontSize: 11.5, fontWeight: "500", letterSpacing: 0.6, textTransform: "uppercase", paddingHorizontal: 8, paddingTop: 10, paddingBottom: 4 },
    row: { flexDirection: "row", alignItems: "center", borderRadius: radius.md },
    chosen: { backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accentLine },
    pick: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9, paddingLeft: 8, minWidth: 0 },
    threadTitle: { color: colors.fg, fontSize: 14, fontWeight: "500" },
    sub: { color: colors.subtle, fontSize: 12 },
    open: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 4 },
    back: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
    foot: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 6, marginTop: 2 },
    footIcon: { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.md },
    closedRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 9, paddingHorizontal: 8, borderRadius: radius.md },
    closedSub: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  }),
);

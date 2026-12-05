import { closedThreads, liveProgress, liveThreadGroups, type LiveThreadRow, type RecentThread } from "@myrel/client";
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
 * What the home screen's status bar opens, from the bottom: the threads waiting for the person, by what
 * they ask (a decision, a review, something to unblock, a failure), then those at work, then those that
 * replied and are not closed yet, across their projects (the web's ongoing panel). Tapping one opens its
 * sheet (ThreadSheet); the arrow opens the thread.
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
  /** Opens on the recently closed threads, as the status bar does when nothing is ongoing. */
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
  const { decisions, reviews, blocked, failed, working, replied } = liveThreadGroups(projects);
  const live = decisions.length + reviews.length + blocked.length + failed.length + working.length + replied.length > 0;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.grab} />
        <View style={styles.titleRow}>
          {closedView && live && (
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
            {closedView ? t("home.closed.title") : t("home.ongoing.title")}
          </Text>
          {/* The recently closed threads sit behind one button in the heading, not at the foot of the list. */}
          {!closedView && closed.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("home.closed.title")}
              hitSlop={6}
              onPress={() => setClosedView(true)}
              style={({ pressed }) => [styles.history, pressed && { backgroundColor: colors.hover }]}
            >
              <History size={18} color={colors.subtle} />
            </Pressable>
          )}
        </View>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 4 }}>
          {closedView ? (
            closed.map((row) => <ClosedRow key={row.notification.id} row={row} onClose={onClose} />)
          ) : (
            <>
              {!live && <Text style={styles.empty}>{t("projects.liveEmpty")}</Text>}
              <Group title={t("home.ongoing.decisions")} warn rows={decisions} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("home.ongoing.reviews")} warn rows={reviews} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("home.ongoing.blocked")} warn rows={blocked} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("home.ongoing.failed")} bad rows={failed} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("status.working")} rows={working} selected={selected} onPick={onPick} onClose={onClose} />
              <Group title={t("status.replied")} rows={replied} selected={selected} onPick={onPick} onClose={onClose} />
            </>
          )}
        </ScrollView>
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
  bad,
  rows,
  selected,
  onPick,
  onClose,
}: {
  title: string;
  warn?: boolean;
  bad?: boolean;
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
      <Text style={[styles.group, { color: bad ? colors.bad : warn ? colors.warn : colors.subtle }]}>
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
  const relativeTime = useRelativeTime();
  const { project, thread } = row;
  // A thread at work shows how far its plan is as a bar; "2/5" stays as the bar's label.
  const progress = thread.state === "working" ? liveProgress(thread) : null;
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
            {project.name}
            <StateLabel thread={thread} />
          </Text>
          {progress !== null && (
            <View
              accessibilityRole="progressbar"
              accessibilityLabel={thread.progress ?? undefined}
              accessibilityValue={{ now: Math.round(progress * 100), min: 0, max: 100 }}
              style={styles.progress}
            >
              <View style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
            </View>
          )}
        </View>
        <WaitingBadge count={thread.cards} />
        <Text style={styles.age}>{relativeTime(thread.updatedAt)}</Text>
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

/**
 * What a thread at work is doing now: the plan's step. What a waiting thread asks of the person is its
 * group's title, and its open cards are the badge, so its row names the project alone.
 */
function StateLabel({ thread }: { thread: LiveThread }) {
  const t = useT();
  const label = thread.state === "queued" ? t("projects.liveQueued") : thread.state === "working" ? (thread.step ?? t("status.working")) : null;
  return label ? <Text>{` · ${label}`}</Text> : null;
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
    history: { marginLeft: "auto", width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.md },
    age: { color: colors.subtle, fontSize: 11 },
    progress: { height: 3, borderRadius: 2, backgroundColor: colors.line, marginTop: 5, overflow: "hidden" },
    progressFill: { height: 3, borderRadius: 2, backgroundColor: colors.accent },
    closedRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 9, paddingHorizontal: 8, borderRadius: radius.md },
    closedSub: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  }),
);

import { liveThreadGroups, type LiveThreadRow } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { LiveThread, Project } from "@myrel/protocol";
import { type Href, useRouter } from "expo-router";
import { ArrowUpRight, CircleAlert, CircleDashed, CirclePause, LoaderCircle } from "lucide-react-native";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type Colors, makeStyles, radius, useColors } from "../../theme";
import { ProjectBadge } from "../project-badge";
import { WaitingBadge } from "../thread-status";

/**
 * What the home screen's status line opens, from the bottom: the threads waiting for the person, then
 * those at work, across their projects (the web's ongoing panel). Tapping one tags the composer with it;
 * the arrow opens it.
 */
export function OngoingSheet({
  projects,
  selected,
  onPick,
  onClose,
}: {
  projects: Project[];
  selected: string | null;
  onPick: (row: LiveThreadRow) => void;
  onClose: () => void;
}) {
  const t = useT();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { waiting, working } = liveThreadGroups(projects);
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.grab} />
        <Text style={styles.title} accessibilityRole="header">
          {t("home.ongoing.title")}
        </Text>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: 4 }}>
          {waiting.length + working.length === 0 && <Text style={styles.empty}>{t("projects.liveEmpty")}</Text>}
          <Group title={t("status.reviewReady")} warn rows={waiting} selected={selected} onPick={onPick} onClose={onClose} />
          <Group title={t("status.working")} rows={working} selected={selected} onPick={onPick} onClose={onClose} />
        </ScrollView>
      </View>
    </Modal>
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
      return <LoaderCircle size={15} color={colors.accent} />;
    case "queued":
      return <CircleDashed size={15} color={colors.subtle} />;
    case "waiting":
      return <CirclePause size={15} color={colors.warn} />;
    case "failed":
      return <CircleAlert size={15} color={colors.bad} />;
  }
}

/** What the thread is up to: the plan's step at work, what it asks when waiting. */
function StateLabel({ thread, colors }: { thread: LiveThread; colors: Colors }) {
  const t = useT();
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
  }),
);

import { groupThreads, threadReplyCount } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { Thread } from "@myrel/protocol";
import { type Href, useRouter } from "expo-router";
import { ListTree } from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { useProject } from "../../lib/project";
import { makeStyles, radius, useColors } from "../../theme";
import { ChildThreads } from "../thread-card";
import { threadActivity, ThreadStatusIcon, WaitingBadge } from "../thread-status";
import { useRelativeTime } from "../ui";
import { CliSessionsButton } from "./cli-sessions";
import { Empty } from "./empty";
import { ResearchList } from "./research-list";

/** Every thread in the project: by where it stands, resolved ones last, most recently active on top. */
export function ThreadsTab({ archived }: { archived: boolean }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const relativeTime = useRelativeTime();
  const { projectId, state, status, loadPullRequests } = useProject();
  const [view, setView] = useState<"threads" | "research">("threads");
  // Older servers cannot list them for the whole project: their threads read as idle until opened.
  useEffect(() => {
    if (status === "open") loadPullRequests().catch(() => {});
  }, [status, loadPullRequests]);
  const { threads, pullRequests } = state;
  const { open, resolved, children: checks } = useMemo(() => groupThreads({ threads, pullRequests }), [threads, pullRequests]);
  const sections = useMemo(
    () => [
      ...open.map(({ group, threads: data }) => ({ key: group as string, title: t(`threads.group.${group}`), data })),
      ...(resolved.length > 0 ? [{ key: "resolved", title: t("sidebar.resolved"), data: resolved }] : []),
    ],
    [open, resolved, t],
  );

  // Threads or the project's researches, like the web's switch at the top of the tab.
  const toggle = (
    <View style={styles.toggle} accessibilityRole="tablist">
      {(["threads", "research"] as const).map((v) => (
        <Pressable
          key={v}
          accessibilityRole="tab"
          accessibilityState={{ selected: view === v }}
          onPress={() => setView(v)}
          style={[styles.toggleItem, view === v && { backgroundColor: colors.bubble }]}
        >
          <Text style={[styles.toggleText, { color: view === v ? colors.fg : colors.muted }]}>{t(`research.view.${v}`)}</Text>
        </Pressable>
      ))}
    </View>
  );

  const sessions = archived ? null : <CliSessionsButton projectId={projectId} />;

  if (view === "research") return <ResearchList header={toggle} />;

  if (sections.length === 0) {
    return (
      <View style={{ flex: 1 }}>
        <View style={styles.list}>
          {toggle}
          {sessions}
        </View>
        <Empty icon={<ListTree size={22} color={colors.subtle} />} title={t("sidebar.noThreads")} />
      </View>
    );
  }

  return (
    <SectionList<Thread>
      sections={sections}
      ListHeaderComponent={
        <View style={{ gap: 12 }}>
          {toggle}
          {sessions}
        </View>
      }
      keyExtractor={(th) => th.id}
      contentContainerStyle={styles.list}
      stickySectionHeadersEnabled={false}
      renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title}</Text>}
      renderItem={({ item }) => {
        const activity = threadActivity(item, t, colors);
        const rounds = checks.get(item.id);
        return (
          <View>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(`/projects/${projectId}/threads/${item.id}` as Href)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
            >
              <View style={{ marginTop: 2 }}>
                <ThreadStatusIcon thread={item} />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={[styles.activity, { color: activity.color }]} numberOfLines={1}>
                  {activity.label}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end", gap: 3 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <WaitingBadge count={item.resolved ? 0 : item.summary?.waiting} />
                  <Text style={styles.meta}>{relativeTime(item.updatedAt)}</Text>
                </View>
                <Text style={styles.meta}>{t("threadCard.replies", { count: threadReplyCount(state, item.id) })}</Text>
              </View>
            </Pressable>
            {rounds && <ChildThreads projectId={projectId} threads={rounds} />}
          </View>
        );
      }}
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    list: { padding: 16, gap: 8 },
    toggle: { flexDirection: "row", alignSelf: "flex-start", borderWidth: 1, borderColor: colors.edge, borderRadius: radius.md, padding: 2 },
    toggleItem: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.sm },
    toggleText: { fontSize: 14 },
    section: { color: colors.subtle, fontSize: 13, fontWeight: "600", marginTop: 8, marginBottom: 2 },
    row: {
      flexDirection: "row",
      gap: 12,
      padding: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
    },
    title: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    activity: { fontSize: 13 },
    meta: { color: colors.subtle, fontSize: 12 },
  }),
);

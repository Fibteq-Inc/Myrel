import { chatCardAbove, conversationState, draftKey, projectChat, splitRoutines, threadByCard, threadChildren, threadReplyCount } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { type Href, Stack, useRouter } from "expo-router";
import { AlarmClock, Settings, Target } from "lucide-react-native";
import type { CliId, DecisionPick, ProjectIssue } from "@myrel/protocol";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AskCliPicker, OfferedClis, usePickableClis } from "../../../../components/cli-picker";
import type { ComposerHandle } from "../../../../components/composer";
import { Conversation } from "../../../../components/conversation";
import { ArtifactsTab } from "../../../../components/project/artifacts-tab";
import { FilesTab } from "../../../../components/project/files-tab";
import { KnowledgeTab } from "../../../../components/project/knowledge-tab";
import { IssuesTab } from "../../../../components/project/issues-tab";
import { ProjectBadge } from "../../../../components/project-badge";
import { GoalBanner } from "../../../../components/project/goal-banner";
import { GoalSheet } from "../../../../components/project/goal-sheet";
import { StarterExamples, StarterList } from "../../../../components/project/starter";
import { Tabs } from "../../../../components/project/tabs";
import { ThreadsTab } from "../../../../components/project/threads-tab";
import { UsageTab } from "../../../../components/project/usage-tab";
import { ThreadCard } from "../../../../components/thread-card";
import { ComputerTip } from "../../../../components/tips";
import { TourCard } from "../../../../components/tour-card";
import { drafts } from "../../../../lib/drafts";
import { useProject } from "../../../../lib/project";
import { useSession } from "../../../../lib/session";
import { useNames } from "../../../../lib/use-names";
import { makeStyles, useColors } from "../../../../theme";

type Tab = "chat" | "threads" | "issues" | "artifacts" | "files" | "knowledge" | "usage";

/** A project: its conversation and the Threads, Issues, Artifacts, Files, Memory and Usage tabs, as on the web. */
export default function ProjectScreen() {
  const t = useT();
  const styles = useStyles();
  const colors = useColors();
  const router = useRouter();
  const { api, server } = useSession();
  const { projectId, status, state } = useProject();
  // Finished one-off routines sit in the routines page's archive, so the badge counts the ones still armed or paused.
  const routineCount = useMemo(() => splitRoutines(Object.values(state.routines)).active.length, [state.routines]);
  const project = useQuery({ queryKey: ["projects", server, projectId], queryFn: () => api.getProject(projectId) });
  const [tab, setTab] = useState<Tab>("chat");
  /** An issue's "Work on it": a request naming it waits in the conversation's composer, after anything typed there. */
  const workOn = useCallback(
    (issue: ProjectIssue) => {
      const key = draftKey(projectId);
      const ask = t("issues.workDraft", { ref: `${issue.repo}#${issue.number}`, url: issue.url });
      const typed = drafts.get(key).trim();
      drafts.set(key, typed ? `${typed}\n\n${ask}` : ask);
      setTab("chat");
    },
    [projectId, t],
  );

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          headerTitle: () => (
            <View style={styles.title}>
              <View style={styles.titleRow}>
                {project.data && (
                  <ProjectBadge name={project.data.name} icon={project.data.icon} color={project.data.color} size={22} />
                )}
                <Text style={styles.titleText} numberOfLines={1}>
                  {project.data?.name ?? ""}
                </Text>
              </View>
              {status !== "open" && (
                <Text style={styles.status}>
                  {status === "connecting" ? t("connection.connecting") : t("connection.closed")}
                </Text>
              )}
            </View>
          ),
          headerRight: () => (
            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={routineCount ? `${t("routines.title")} (${routineCount})` : t("routines.title")}
                hitSlop={10}
                onPress={() => router.push(`/projects/${projectId}/routines` as Href)}
              >
                <AlarmClock size={20} color={colors.subtle} />
                {routineCount > 0 && (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{routineCount}</Text>
                  </View>
                )}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.projectSettings")}
                hitSlop={10}
                onPress={() => router.push(`/projects/${projectId}/settings` as Href)}
              >
                <Settings size={20} color={colors.subtle} />
              </Pressable>
            </View>
          ),
        }}
      />
      <Tabs<Tab>
        label={t("tabs.label")}
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "chat", label: t("tabs.chat") },
          { key: "threads", label: t("sidebar.threads") },
          { key: "issues", label: t("tabs.issues") },
          { key: "artifacts", label: t("sidebar.artifacts") },
          { key: "files", label: t("tabs.files") },
          { key: "knowledge", label: t("mobile.knowledge") },
          { key: "usage", label: t("tabs.usage") },
        ]}
      />
      {tab === "chat" ? (
        <ChatTab owner={project.data?.role === "owner"} role={project.data?.role ?? "member"} archived={!!project.data?.archivedAt} />
      ) : tab === "threads" ? (
        <ThreadsTab archived={!!project.data?.archivedAt} />
      ) : tab === "issues" ? (
        <IssuesTab onWork={workOn} />
      ) : tab === "artifacts" ? (
        <ArtifactsTab />
      ) : tab === "files" ? (
        <FilesTab />
      ) : tab === "knowledge" ? (
        <KnowledgeTab />
      ) : (
        <UsageTab />
      )}
    </View>
  );
}

function ChatTab({ owner, role, archived }: { owner: boolean; role: string; archived: boolean }) {
  const t = useT();
  const styles = useStyles();
  const colors = useColors();
  const { user, api, server } = useSession();
  const { data: projects } = useQuery({ queryKey: ["projects", server], queryFn: () => api.listProjects() });
  const { projectId, state, status, ready, send, emit, loadConversation } = useProject();
  const names = useNames(projectId);
  const threads = useMemo(() => threadByCard(state), [state]);
  const checks = useMemo(() => threadChildren(state), [state]);
  // A visual check's evaluator shows under the thread it checks, not as a line of its own here.
  const messages = useMemo(() => projectChat(state).filter((m) => !threads.get(m.id)?.parentId), [state, threads]);
  // The CLIs the next ask's thread may run with; each ask picks its own.
  const pickable = usePickableClis(projectId);
  const [clis, setClis] = useState<CliId[]>([]);
  const composer = useRef<ComposerHandle>(null);
  const asked = messages.length > 0;
  // The goal sheet, opened by the Goal button or by sending "/goal" with what is to be done after it.
  const [goalSheet, setGoalSheet] = useState<{ text: string } | null>(null);
  const onSend = useCallback(
    (body: string, attachments?: string[]) => {
      const slash = /^\/goal(?:\s+([\s\S]*))?$/.exec(body.trim());
      if (slash && !attachments?.length) return setGoalSheet({ text: slash[1]?.trim() ?? "" });
      send(body, null, attachments, pickable ? clis : []);
      setClis([]);
    },
    [send, pickable, clis],
  );
  // A tap on a card answers it; it is not a new ask, so it offers no CLIs.
  const onPick = useCallback((label: string, pick: DecisionPick) => send(label, null, undefined, undefined, pick), [send]);

  return (
    <Conversation
      projectId={projectId}
      messages={messages}
      loading={!ready}
      hasEarlier={ready && conversationState(state, null).hasEarlier}
      onLoadEarlier={() => loadConversation(null, messages[0]?.seq)}
      cardsAbove={() => chatCardAbove(projects?.find((p) => p.id === projectId), messages)}
      find={{
        key: `${projectId}:chat`,
        loadPage: (before, since) => loadConversation(null, before, since),
        outline: () => api.conversationOutline(projectId, null),
        search: (query) => api.searchConversation(projectId, null, query),
      }}
      me={user?.id ?? ""}
      names={names}
      reactions={state.reactions}
      artifacts={state.artifacts}
      working={state.active[""] ? (state.progress[""] ?? t("message.thinking")) : null}
      placeholder={t("chat.placeholder")}
      archived={archived}
      onSend={onSend}
      onPick={onPick}
      onEdit={(messageId, body) => emit({ type: "message.edit", messageId, body })}
      tools={
        <>
          {pickable && <AskCliPicker pickable={pickable} value={clis} onChange={setClis} />}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("goalForm.openTitle")}
            onPress={() => setGoalSheet({ text: "" })}
            hitSlop={6}
            style={({ pressed }) => [styles.goalButton, pressed && { opacity: 0.7 }]}
          >
            <Target size={16} color={colors.muted} />
            <Text style={styles.goalButtonText}>{t("goalForm.open")}</Text>
          </Pressable>
          <GoalSheet
            projectId={projectId}
            open={!!goalSheet}
            initialText={goalSheet?.text ?? ""}
            replaces={!!state.goal}
            // The CLI picked above the message box carries over: the goal's threads run with it.
            tools={pickable && <AskCliPicker pickable={pickable} value={clis} onChange={setClis} />}
            onClose={() => setGoalSheet(null)}
            onSubmit={(goal) => {
              emit({ type: "goal.set", ...goal, ...(pickable && clis.length ? { clis } : {}) });
              setClis([]);
              setGoalSheet(null);
            }}
          />
        </>
      }
      composer={composer}
      header={
        asked || state.goal ? (
          <>
            {asked && <StarterList projectId={projectId} owner={owner} asked folded />}
            {asked && ready && <TourCard projectId={projectId} enabled={role !== "member" && !archived} style={{ marginTop: 8, marginHorizontal: 12 }} />}
            {asked && ready && <ComputerTip threads={Object.values(state.threads)} />}
            {state.goal && (
              <GoalBanner
                goal={state.goal}
                onStop={() => emit({ type: "goal.stop" })}
                onBudget={(budget) => emit({ type: "goal.budget", budget })}
                onCriterion={(criterion) => emit({ type: "goal.criterion", criterion })}
                onCheck={() => emit({ type: "goal.check" })}
                canEdit={state.goal.createdBy === (user?.id ?? "") || role === "owner" || role === "admin"}
                canCommand={state.goal.createdBy === (user?.id ?? "")}
              />
            )}
          </>
        ) : undefined
      }
      footerFor={(m) => {
        const thread = threads.get(m.id);
        const offered = m.clis?.length ? <OfferedClis clis={m.clis} /> : null;
        if (!thread) return offered;
        return (
          <>
            {offered}
            <ThreadCard projectId={projectId} thread={thread} replies={threadReplyCount(state, thread.id)} checks={checks.get(thread.id)} />
          </>
        );
      }}
      empty={
        status === "open" ? (
          <View style={{ alignItems: "center", alignSelf: "stretch", gap: 6, paddingHorizontal: 8 }}>
            <Text style={styles.emptyTitle}>{t("chat.emptyTitle")}</Text>
            <TourCard projectId={projectId} enabled={role !== "member" && !archived} />
            <Text style={styles.emptyHint}>{t("starter.try")}</Text>
            <StarterExamples onPick={(text, select) => composer.current?.fill(text, select)} />
            <StarterList projectId={projectId} owner={owner} asked={false} />
          </View>
        ) : null
      }
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    title: { alignItems: "center" },
    goalButton: { flexDirection: "row", alignItems: "center", gap: 6, height: 32, paddingHorizontal: 8, borderRadius: 8 },
    goalButtonText: { color: colors.muted, fontSize: 13 },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    titleText: { color: colors.fg, fontSize: 17, fontWeight: "600", maxWidth: 240 },
    status: { color: colors.subtle, fontSize: 12 },
    headerActions: { flexDirection: "row", alignItems: "center", gap: 18 },
    badge: {
      position: "absolute",
      top: -6,
      right: -9,
      minWidth: 16,
      height: 16,
      borderRadius: 8,
      paddingHorizontal: 4,
      backgroundColor: colors.bubble,
      alignItems: "center",
      justifyContent: "center",
    },
    badgeText: { color: colors.muted, fontSize: 10, fontWeight: "600", fontVariant: ["tabular-nums"] },
    emptyTitle: { color: colors.fg, fontSize: 18, fontWeight: "600", textAlign: "center" },
    emptyHint: { color: colors.subtle, fontSize: 14, lineHeight: 20, textAlign: "center" },
  }),
);

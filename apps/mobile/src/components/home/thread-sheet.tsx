import { homeCardGroups, type LiveThreadRow, PEEK_POLL_MS } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { type HomeCard, type HomeThreadPeek, type LiveThread, MAX_HOME_MESSAGE, type Project } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import { ArrowUp, ArrowUpRight, Check, CircleAlert, CircleCheck, CircleDashed, CirclePause, GitPullRequest, MessageSquareReply, X } from "lucide-react-native";
import { type ComponentRef, useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "../../lib/session";
import { type Colors, makeStyles, radius, useColors } from "../../theme";
import { MessageMarkdown } from "../markdown";
import { ProjectBadge } from "../project-badge";
import { StopButton } from "../stop-button";
import { errorMessage, Spinner, useRelativeTime } from "../ui";
import { HomeCardView } from "./card";

/** idle: open and nobody's turn, which is a thread that replied (the ongoing list's own "replied"). */
type PeekState = HomeThreadPeek["state"] | LiveThread["state"];

/**
 * A thread's sheet on the home screen, opened by tapping it in the ongoing list (the web's quick window):
 * where it is, its plan, newest messages, the cards waiting on the person (answered with an option), a
 * box to write to it as the person, Stop while it works, and the way into the thread. While it is open
 * only this thread is asked again, every PEEK_POLL_MS.
 */
export function ThreadSheet({ row, projects, onClose }: { row: LiveThreadRow; projects: Project[]; onClose: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const { project, thread } = row;
  const key = ["home", "thread", server, project.id, thread.id];
  const { data: peek, error } = useQuery({ queryKey: key, queryFn: () => api.homeThread(project.id, thread.id), refetchInterval: PEEK_POLL_MS });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      queryClient.invalidateQueries({ queryKey: ["home", "cards", server] }),
      queryClient.invalidateQueries({ queryKey: ["projects", server] }),
    ]);
  const pick = useMutation({
    mutationFn: ({ card, label }: { card: HomeCard; label: string }) =>
      api.pickHomeCard({ projectId: card.projectId, messageId: card.messageId, card: card.card, label }),
    onSettled: refresh,
  });
  const open = () => {
    onClose();
    router.push(`/projects/${project.id}/threads/${thread.id}` as Href);
  };
  const onLink = (href: string) => {
    const inApp = href.match(/^\/projects\/([^/?#]+)(?:\/threads\/([^/?#]+))?/);
    if (inApp) {
      onClose();
      router.push((inApp[2] ? `/projects/${inApp[1]}/threads/${inApp[2]}` : `/projects/${inApp[1]}`) as Href);
    } else if (/^(https?|mailto|tel):/i.test(href)) void Linking.openURL(href).catch(() => {});
  };
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const atEnd = useRef(true);
  const state: PeekState = peek?.state ?? thread.state;
  const steps = (peek?.plan?.steps ?? []).filter((s) => s.state !== "skipped");
  const top = steps.filter((s) => s.depth === 0);
  const thisProject = projects.find((p) => p.id === project.id) ?? project;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("home.peek.close")} onPress={onClose} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.sheet}>
        <View style={styles.grab} />
        <View style={styles.head}>
          <ProjectBadge name={thisProject.name} icon={thisProject.icon} color={thisProject.color} size={26} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={styles.small} numberOfLines={1}>
              {thisProject.name}
            </Text>
            <Text style={styles.title} numberOfLines={2} accessibilityRole="header">
              {peek?.title ?? thread.title}
            </Text>
            <View style={styles.stateRow}>
              <StateIcon state={state} colors={colors} />
              <Text style={styles.stateText} numberOfLines={1}>
                {stateText(t, state, peek?.needs ?? thread.needs, peek?.cards.length ?? thread.cards)}
              </Text>
              {(state === "working" || state === "queued") && (
                <StopButton
                  onStop={async () => {
                    await api.stopThread(project.id, thread.id);
                    await refresh();
                  }}
                />
              )}
            </View>
          </View>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={t("home.ongoing.open", { thread: thread.title })}
            hitSlop={6}
            onPress={open}
            style={({ pressed }) => [styles.icon, pressed && { backgroundColor: colors.hover }]}
          >
            <ArrowUpRight size={19} color={colors.muted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.peek.close")}
            hitSlop={6}
            onPress={onClose}
            style={({ pressed }) => [styles.icon, pressed && { backgroundColor: colors.hover }]}
          >
            <X size={19} color={colors.muted} />
          </Pressable>
        </View>
        <ScrollView
          ref={scroller}
          style={{ flexGrow: 0, flexShrink: 1 }}
          // Grows to fill the sheet, so a card can be pushed down to the box it is answered from.
          contentContainerStyle={[styles.body, { flexGrow: 1 }]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={100}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
            atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
          }}
          // Like a thread, it opens on its newest messages and cards and stays there as they come in, unless the person scrolled up.
          onContentSizeChange={() => atEnd.current && scroller.current?.scrollToEnd({ animated: false })}
        >
          {!peek && !error && (
            <View style={{ paddingVertical: 24, alignItems: "center" }}>
              <Spinner size={20} color={colors.subtle} />
            </View>
          )}
          {!!error && !peek && <Text style={styles.error}>{errorMessage(error, t("common.error"))}</Text>}
          {steps.length > 0 && (
            <View style={styles.box}>
              <Text style={styles.boxTitle}>
                {t("home.peek.plan")} · {top.filter((s) => s.state === "done").length}/{top.length}
              </Text>
              {steps.map((step, i) => (
                <View key={i} style={[styles.step, { paddingLeft: step.depth * 16 }]}>
                  <StepMark state={step.state} colors={colors} />
                  <Text
                    style={[
                      styles.stepText,
                      step.state === "done" && { color: colors.subtle },
                      step.state === "active" && { color: colors.fg },
                      step.state === "failed" && { color: colors.bad },
                    ]}
                  >
                    {step.text}
                  </Text>
                </View>
              ))}
            </View>
          )}
          {peek && peek.messages.length > 0 && (
            <View style={{ gap: 12 }}>
              <Text style={styles.boxTitle}>{t("home.peek.messages")}</Text>
              {peek.messages.map((m) => (
                <PeekMessage key={m.id} message={m} onLink={onLink} />
              ))}
              <Pressable accessibilityRole="link" onPress={open} hitSlop={6}>
                <Text style={styles.link}>{t("home.peek.olderInThread")}</Text>
              </Pressable>
            </View>
          )}
          {peek && peek.messages.length === 0 && steps.length === 0 && <Text style={styles.small}>{t("home.peek.noMessages")}</Text>}
          {peek?.pullRequest && <PullLine pull={peek.pullRequest} />}
          {peek && peek.cards.length > 0 && (
            // Pushed to the bottom when the messages above leave room, so a card sits by the box it is answered from.
            <View style={{ gap: 10, marginTop: "auto" }}>
              {homeCardGroups(peek.cards).map((group) => (
                <HomeCardView key={group.key} group={group} onPick={(card, label) => pick.mutateAsync({ card, label })} />
              ))}
            </View>
          )}
          {pick.error && <Text style={styles.error}>{errorMessage(pick.error, t("common.error"))}</Text>}
        </ScrollView>
        <ThreadReply
          projectId={project.id}
          threadId={thread.id}
          onSent={() => {
            // Their message shows at the end: go there.
            atEnd.current = true;
            return refresh();
          }}
          bottom={insets.bottom}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

function stateText(t: ReturnType<typeof useT>, state: PeekState, needs: HomeThreadPeek["needs"], cards: number): string {
  switch (state) {
    case "failed":
      return t("status.failed");
    case "queued":
      return t("projects.liveQueued");
    case "working":
      return t("status.working");
    case "idle":
    case "replied":
      return t("status.replied");
    case "done":
      return t("home.peek.done");
    case "waiting":
      if (cards && !needs) return t("chat.waiting", { count: cards });
      return needs === "decision" ? t("projects.liveDecision") : needs === "review" ? t("projects.liveReview") : t("status.reviewReady");
  }
}

function StateIcon({ state, colors }: { state: PeekState; colors: Colors }) {
  switch (state) {
    case "working":
      return <Spinner size={13} color={colors.accent} />;
    case "queued":
      return <CircleDashed size={13} color={colors.subtle} />;
    case "idle":
    case "replied":
      return <MessageSquareReply size={13} color={colors.subtle} />;
    case "waiting":
      return <CirclePause size={13} color={colors.warn} />;
    case "failed":
      return <CircleAlert size={13} color={colors.bad} />;
    case "done":
      return <CircleCheck size={13} color={colors.ok} />;
  }
}

function StepMark({ state, colors }: { state: string; colors: Colors }) {
  if (state === "done") return <Check size={13} color={colors.ok} style={{ marginTop: 3 }} />;
  if (state === "failed") return <X size={13} color={colors.bad} style={{ marginTop: 3 }} />;
  const active = state === "active";
  return (
    <View
      style={{
        width: 10,
        height: 10,
        borderRadius: 5,
        marginTop: 5,
        marginHorizontal: 1.5,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.edge,
        backgroundColor: active ? colors.accentSoft : "transparent",
      }}
    />
  );
}

function PeekMessage({ message, onLink }: { message: HomeThreadPeek["messages"][number]; onLink: (href: string) => void }) {
  const styles = useStyles();
  const relativeTime = useRelativeTime();
  const mine = message.authorKind === "user";
  return (
    <View style={{ gap: 4, alignItems: mine ? "flex-end" : "stretch" }}>
      <Text style={styles.small}>
        <Text style={styles.author}>{message.author ?? "Myrel"}</Text> · {relativeTime(message.createdAt)}
      </Text>
      <View style={mine ? styles.bubble : undefined}>
        <MessageMarkdown body={message.text} onLink={onLink} />
      </View>
    </View>
  );
}

function PullLine({ pull }: { pull: NonNullable<HomeThreadPeek["pullRequest"]> }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const checks = pull.checks === "success" ? t("pr.checksSuccess") : pull.checks === "failure" ? t("pr.checksFailure") : pull.checks === "pending" ? t("pr.checksPending") : null;
  const checkColor = pull.checks === "success" ? colors.ok : pull.checks === "failure" ? colors.bad : colors.warn;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => void Linking.openURL(pull.url).catch(() => {})}
      style={({ pressed }) => [styles.box, styles.pull, pressed && { opacity: 0.6 }]}
    >
      <GitPullRequest size={14} color={pull.state === "merged" ? colors.merged : pull.state === "open" ? colors.ok : colors.subtle} />
      <Text style={styles.stepText}>#{pull.number}</Text>
      <Text style={[styles.stepText, { flex: 1 }]} numberOfLines={1}>
        {pull.title}
      </Text>
      {checks && <Text style={[styles.small, { color: checkColor }]}>● {checks}</Text>}
    </Pressable>
  );
}

function ThreadReply({ projectId, threadId, onSent, bottom }: { projectId: string; threadId: string; onSent: () => Promise<unknown>; bottom: number }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { api } = useSession();
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: (body: string) => api.postHomeThread(projectId, threadId, body),
    onSuccess: async () => {
      setText("");
      setSent(true);
      await onSent();
    },
  });
  const canSend = !!text.trim() && !send.isPending;
  return (
    <View style={[styles.foot, { paddingBottom: bottom + 8 }]}>
      {sent && (
        <Text accessibilityLiveRegion="polite" style={[styles.small, { color: colors.ok }]}>
          {t("home.peek.sent")}
        </Text>
      )}
      {send.error && <Text style={styles.error}>{errorMessage(send.error, t("common.error"))}</Text>}
      <View style={styles.composer}>
        <TextInput
          value={text}
          onChangeText={(v) => {
            setText(v);
            setSent(false);
          }}
          placeholder={t("home.peek.placeholder")}
          placeholderTextColor={colors.subtle}
          accessibilityLabel={t("home.peek.placeholder")}
          maxLength={MAX_HOME_MESSAGE}
          multiline
          style={styles.input}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("home.peek.send")}
          disabled={!canSend}
          onPress={() => send.mutate(text.trim())}
          style={({ pressed }) => [styles.send, !canSend && { opacity: 0.4 }, pressed && { opacity: 0.7 }]}
        >
          {send.isPending ? <Spinner size={15} color="#ffffff" /> : <ArrowUp size={18} color="#ffffff" />}
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      maxHeight: "90%",
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.ground,
      paddingTop: 8,
    },
    grab: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: colors.edge, marginBottom: 6 },
    head: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 14, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: colors.line },
    title: { color: colors.fg, fontSize: 16, fontWeight: "600" },
    stateRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
    stateText: { color: colors.muted, fontSize: 13, flexShrink: 1 },
    icon: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
    body: { padding: 14, gap: 14 },
    box: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
    boxTitle: { color: colors.subtle, fontSize: 11.5, fontWeight: "500", letterSpacing: 0.6, textTransform: "uppercase" },
    step: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
    stepText: { color: colors.muted, fontSize: 14, flexShrink: 1 },
    pull: { flexDirection: "row", alignItems: "center", gap: 6 },
    small: { color: colors.subtle, fontSize: 12.5 },
    author: { color: colors.muted, fontWeight: "600" },
    bubble: { backgroundColor: colors.bubble, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 4, maxWidth: "90%" },
    link: { color: colors.link, fontSize: 13 },
    error: { color: colors.bad, fontSize: 13 },
    foot: { borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: 12, paddingTop: 8, gap: 6 },
    composer: {
      flexDirection: "row",
      alignItems: "flex-end",
      gap: 8,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.raised,
      borderRadius: 20,
      paddingLeft: 12,
      paddingRight: 6,
      paddingVertical: 6,
    },
    input: { flex: 1, color: colors.fg, fontSize: 16, maxHeight: 120, paddingVertical: 6 },
    send: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.send, alignItems: "center", justifyContent: "center" },
  }),
);

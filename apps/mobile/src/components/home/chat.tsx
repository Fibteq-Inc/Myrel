import {
  awaitingHomeAnswer,
  cardsStillWaiting,
  caretAfterEdit,
  followingHomeTracks,
  HOME_TRACK_POLL,
  homeActivity,
  homeAnswerFor,
  homeAnswers,
  homeCardGroups,
  type HomeCardGroup,
  homePlace,
  type LiveThreadRow,
  matchProjects,
  mergeHomePage,
  prependHomePage,
  recentThreads,
  typedTag,
  waitingCardsKey,
  withoutTag,
} from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import {
  type FindableMessage,
  HOME_ME,
  type HomeCard,
  type HomeChat as HomeChatData,
  type HomeForward,
  type HomeMessage,
  type HomeSummary,
  type HomeSummaryThread,
  type HomeTrack,
  type HomeTrackThread,
  MAX_FORWARD_TEXT,
  MAX_ATTACHMENTS,
  MAX_HOME_MESSAGE,
  type Project,
  type ProjectFile,
} from "@myrel/protocol";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  ChevronUp,
  CloudCog,
  History,
  MonitorOff,
  Paperclip,
  RotateCw,
  Send,
  Sunrise,
  X,
} from "lucide-react-native";
import { type ComponentRef, memo, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Easing,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NoFileRefs } from "../../lib/file-refs";
import { pickPhotos } from "../../lib/pick-photos";
import { platform } from "../../lib/platform";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { MessageMarkdown } from "../markdown";
import { Attachments } from "../message";
import { ProjectBadge } from "../project-badge";
import { useHomeLink } from "./card";
import { OngoingSheet, useClosedThreads } from "./ongoing-sheet";
import { ThreadSheet } from "./thread-sheet";
import { FindBar, FindButton, FindRail, type FindSource, useConversationFind, useScrolling } from "../find";
import { errorMessage, MyrelMark, Spinner, useRelativeTime } from "../ui";

/** While a turn runs the chat is asked again this often; while it waits for a computer, less often. */
const WORKING_POLL = 2_000;
const WAITING_POLL = 15_000;
/** While a tagged message waits for its answer from the project. */
const ANSWER_POLL = 4_000;
/** Otherwise, now and then, for answers that came later. */
const IDLE_POLL = 30_000;

export const homeChatKey = (server: string) => ["home", server] as const;
const homeCardsKey = (server: string) => ["home", "cards", server] as const;

type Place = { projectId: string; threadId: string | null };

/** Opens where a tagged message went or an answer came from: the thread, else the project. */
function useOpenPlace() {
  const router = useRouter();
  return useCallback(
    (place: Place) => router.push((place.threadId ? `/projects/${place.projectId}/threads/${place.threadId}` : `/projects/${place.projectId}`) as Href),
    [router],
  );
}

/**
 * The home screen's chat over all of the person's projects, as on the web: the home coordinator answers
 * from what it reads there; work it suggests comes as a forward card they send or let go; a message
 * tagged with @project (or a thread) goes straight there and its answer comes back here. Cards waiting
 * for them sit at the bottom, under one line saying what is at work; that line opens the threads at work
 * or waiting: tapping one opens the whole thread, a long press its sheet (what it is doing, its cards, a
 * box to write to it).
 */
export function HomeChat({ projects }: { projects: Project[] }) {
  const t = useT();
  const router = useRouter();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const chat = useQuery({
    queryKey: homeChatKey(server),
    queryFn: () => api.homeChat(),
    refetchInterval: (q) => {
      const data = q.state.data;
      if (data?.turn.state === "working") return WORKING_POLL;
      if (data && awaitingHomeAnswer(data.messages)) return ANSWER_POLL;
      if (data?.turn.state === "waiting") return WAITING_POLL;
      return data && followingHomeTracks(data.messages) ? HOME_TRACK_POLL : IDLE_POLL;
    },
  });
  const setChat = useCallback(
    (next: HomeChatData) =>
      queryClient.setQueryData<HomeChatData & { before: number | null }>(homeChatKey(server), (old) => ({ ...next, before: old?.before ?? null })),
    [queryClient, server],
  );
  // Polls bring only the newest page; what was loaded above it and what slid out of it stay held here.
  const held = useRef<HomeMessage[]>([]);
  const [older, setOlder] = useState<{ before: number | null; hasEarlier: boolean } | null>(null);
  const [heldVersion, setHeldVersion] = useState(0);
  const messages = useMemo(() => (held.current = mergeHomePage(held.current, chat.data?.messages ?? [])), [chat.data?.messages, heldVersion]);
  const loadEarlier = useMutation({
    mutationFn: () => api.homeChat((older ? older.before : chat.data?.before) ?? undefined),
    onSuccess: (page) => {
      held.current = prependHomePage(held.current, page.messages);
      setOlder({ before: page.before, hasEarlier: page.hasEarlier });
      setHeldVersion((v) => v + 1);
    },
  });
  const hasEarlier = older ? older.hasEarlier : !!chat.data?.hasEarlier;
  const refreshProjects = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects", server] }),
        queryClient.invalidateQueries({ queryKey: homeCardsKey(server) }),
      ]),
    [queryClient, server],
  );
  const action = useMutation({ mutationFn: (run: () => Promise<HomeChatData>) => run(), onSuccess: setChat });
  // An answer to a tagged or sent message shows on that message's status card, not again on its own.
  const answers = useMemo(() => homeAnswers(messages), [messages]);
  // Inverted: the newest message first, at the bottom.
  const data = useMemo(() => {
    const folded = new Set([...answers.values()].map((m) => m.id));
    return messages.filter((m) => !folded.has(m.id)).reverse();
  }, [messages, answers]);
  const list = useRef<FlatList<HomeMessage>>(null);
  // The strip at the list's edge and search inside the chat; both reach messages not loaded yet. A
  // project's answer copied here shows in the card of the message it answers, so it is left out.
  const findable = useMemo(
    () =>
      data
        .filter((m) => !m.relay && m.seq)
        .reverse()
        .map(
          (m): FindableMessage => ({
            id: m.id,
            seq: m.seq!,
            authorKind: m.authorKind,
            authorId: m.authorKind === "user" ? HOME_ME : "home",
            body: m.body,
            createdAt: m.createdAt,
          }),
        ),
    [data],
  );
  const findSource: FindSource = {
    key: `home:${server}`,
    messages: findable,
    hasEarlier,
    loadPage: async (before, since) => {
      const page = await api.homeChat(before, since);
      held.current = prependHomePage(held.current, page.messages);
      setOlder({ before: page.before, hasEarlier: page.hasEarlier });
      setHeldVersion((v) => v + 1);
      return { messages: page.messages.map((m) => ({ seq: m.seq ?? 0 })), hasEarlier: page.hasEarlier };
    },
    outline: () => api.homeOutline(),
    search: (query) => api.searchHome(query),
    me: HOME_ME,
    names: NO_NAMES,
  };
  const dataRef = useRef(data);
  dataRef.current = data;
  const scrollTo = useCallback((id: string) => {
    const index = dataRef.current.findIndex((m) => m.id === id);
    if (index < 0) return false;
    list.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
    return true;
  }, []);
  const find = useConversationFind(findSource, scrollTo, data);
  const scrolling = useScrolling();
  // Stable, so a row redraws only when its message (or what it shows) changes.
  const mutateAction = action.mutate;
  const onSendForward = useCallback(
    async (id: string, input: { projectId?: string; text?: string }) => {
      setChat(await api.sendHomeForward(id, input));
      await refreshProjects();
    },
    [api, setChat, refreshProjects],
  );
  const onDismissForward = useCallback((id: string) => mutateAction(() => api.dismissHomeForward(id)), [api, mutateAction]);
  const onToCards = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), []);
  // The cards waiting for an answer sit under the conversation (at the list's start, as it is inverted):
  // a message just sent is brought into view with the line under it, the cards scrolled past, and lit for a moment.
  const header = useRef({ height: 0, cardsTop: 0 });
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    if (!sent) return;
    const id = setTimeout(() => setSent(null), 2200);
    return () => clearTimeout(id);
  }, [sent]);
  const turn = chat.data?.turn;
  const cards = useHomeCards(projects);
  const [mention, setMention] = useState<Mention | null>(null);
  // The ongoing sheet, open on the ongoing threads or on the recently closed ones.
  const [ongoingOpen, setOngoingOpen] = useState<false | "ongoing" | "closed">(false);
  const composerInput = useRef<ComponentRef<typeof TextInput>>(null);
  // The composer writes what the empty state's example questions put there.
  const [draft, setDraft] = useState("");
  const ask = useCallback((text: string) => {
    setDraft(text);
    composerInput.current?.focus();
  }, []);
  // A thread picked in the ongoing list opens whole, on its own screen; back returns here.
  const pickThread = (row: LiveThreadRow) => router.push(`/projects/${row.project.id}/threads/${row.thread.id}` as Href);
  // A long press shows the thread's short sheet instead: plan, latest messages, its cards.
  const [peek, setPeek] = useState<LiveThreadRow | null>(null);
  const peekThread = (row: LiveThreadRow) => {
    // After the ongoing sheet's slide-out: iOS shows no second modal while one is still leaving.
    setTimeout(() => setPeek(row), 350);
  };
  // A card in the strip opens its thread, where the card is answered under the agent's latest words.
  const openCard = useCallback(
    (group: HomeCardGroup, project: Project | undefined) => {
      const first = group.cards[0]!;
      if (first.threadId && project) router.push(`/projects/${project.id}/threads/${first.threadId}` as Href);
    },
    [router],
  );

  // KeyboardAvoidingView measures itself from its parent, so the header above it is made up for (see Conversation).
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return (
    <NoFileRefs>
      <View ref={frame} style={{ flex: 1 }} onLayout={() => frame.current?.measureInWindow((_x, y) => setTop(y))}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={top}>
          <View style={{ flex: 1 }}>
            <FlatList
              ref={list}
              inverted
              data={data}
              keyExtractor={(m) => m.id}
              contentContainerStyle={styles.list}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              onScroll={scrolling.onScroll}
              scrollEventThrottle={100}
              // A row not drawn yet has no place to scroll to: go near it, then to it once it is drawn.
              onScrollToIndexFailed={(info) => {
                list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
                setTimeout(() => list.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: true }), 300);
              }}
              // Inverted: the header sits under the newest message.
              ListHeaderComponent={
                <View style={{ gap: 16 }} onLayout={(e) => (header.current.height = e.nativeEvent.layout.height)}>
                  <TurnLine
                    turn={turn}
                    pending={action.isPending}
                    onRetry={() => action.mutate(() => api.retryHome())}
                    onAskServer={() => action.mutate(() => api.askHomeServer())}
                  />
                  {action.error && <Text style={styles.error}>{errorMessage(action.error, t("common.error"))}</Text>}
                  {cards.length > 0 && (
                    <View onLayout={(e) => (header.current.cardsTop = e.nativeEvent.layout.y)}>
                      <HomeCards projects={projects} cards={cards} onOpen={openCard} />
                    </View>
                  )}
                </View>
              }
              onEndReached={() => hasEarlier && !loadEarlier.isPending && loadEarlier.mutate()}
              onEndReachedThreshold={0.5}
              ListFooterComponent={chat.isPending ? <Spinner size={20} color={colors.subtle} /> : undefined}
              ListEmptyComponent={chat.data ? <HomeIntro projects={projects} onAsk={ask} /> : undefined}
              renderItem={({ item }) => (
                // Always wrapped, so a mark for a moment does not draw the message anew.
                <View style={item.id === find.marked ? styles.marked : styles.unmarked}>
                  <HomeMessageView
                    message={item}
                    projects={projects}
                    answer={homeAnswerFor(item, answers)}
                    glow={item.id === sent}
                    onToCards={onToCards}
                    onSend={onSendForward}
                    onDismiss={onDismissForward}
                  />
                </View>
              )}
            />
            {data.length > 0 && (
              <>
                <FindRail find={find} scrolling={scrolling} me={HOME_ME} names={NO_NAMES} />
                <FindButton find={find} />
              </>
            )}
          </View>
          {find.open ? (
            <View style={{ paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom, 8) }}>
              <FindBar find={find} />
            </View>
          ) : (
            <View style={[styles.bottom, { paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom, 8) }]}>
              <StatusLine projects={projects} onPress={(closedFirst) => setOngoingOpen(closedFirst ? "closed" : "ongoing")} />
              <HomeComposer
                projects={projects}
                mention={mention}
                onMention={setMention}
                inputRef={composerInput}
                draft={draft}
                onDraft={setDraft}
                busy={turn?.state === "working"}
                onSend={async (body, mention, attachments) => {
                  const next = await api.postHome(body, mention, attachments);
                  setChat(next);
                  setSent(next.messages.findLast((m) => m.authorKind === "user")?.id ?? null);
                  const { height, cardsTop } = header.current;
                  list.current?.scrollToOffset({ offset: cards.length > 0 ? Math.max(0, height - cardsTop) : 0, animated: true });
                  if (mention) await refreshProjects();
                }}
              />
            </View>
          )}
        </KeyboardAvoidingView>
      </View>
      {ongoingOpen && (
        <OngoingSheet
          projects={projects}
          selected={peek?.thread.id ?? null}
          closedFirst={ongoingOpen === "closed"}
          onPick={pickThread}
          onPeek={peekThread}
          onClose={() => setOngoingOpen(false)}
        />
      )}
      {peek && <ThreadSheet key={peek.thread.id} row={peek} projects={projects} onClose={() => setPeek(null)} />}
    </NoFileRefs>
  );
}

/** The chat's first screen: what the home coordinator is, example questions that fill the composer, and the projects. */
function HomeIntro({ projects, onAsk }: { projects: Project[]; onAsk: (text: string) => void }) {
  const t = useT();
  const styles = useStyles();
  const router = useRouter();
  const examples = ["home.empty.example1", "home.empty.example2", "home.empty.example3"] as const;
  return (
    <View style={[styles.row, { alignItems: "flex-start" }]}>
      <MyrelMark size={24} />
      <View style={{ flex: 1, gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Text style={styles.body}>{t("home.intro")}</Text>
          <Text style={styles.hint}>{t("home.introMention")}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={styles.small}>{t("home.empty.examples")}</Text>
          <View style={styles.emptyWrap}>
            {examples.map((key) => (
              <Pressable key={key} accessibilityRole="button" onPress={() => onAsk(t(key))} style={({ pressed }) => [styles.emptyChip, pressed && { opacity: 0.6 }]}>
                <Text style={styles.emptyChipText}>{t(key)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={styles.small}>{t("home.empty.projects")}</Text>
          <View style={styles.emptyWrap}>
            {projects.map((p) => (
              <Pressable
                key={p.id}
                accessibilityRole="link"
                onPress={() => router.push(`/projects/${p.id}` as Href)}
                style={({ pressed }) => [styles.emptyChip, pressed && { opacity: 0.6 }]}
              >
                <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={18} />
                <Text style={styles.emptyChipText} numberOfLines={1}>
                  {p.name}
                </Text>
                <Text style={styles.small}>{t("home.empty.open")}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

/** A bar over the composer: threads at work and what waits for the person; a tap opens the list of them. */
function StatusLine({ projects, onPress }: { projects: Project[]; onPress: (closedFirst: boolean) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const closed = useClosedThreads(projects);
  const { working, waiting, replied } = homeActivity(projects);
  if (!working && !waiting && !replied) {
    // Nothing ongoing: only the way to the recently closed threads stays.
    if (closed.length === 0) return null;
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={t("home.closed.title")} onPress={() => onPress(true)} style={[styles.status, styles.statusIcon]}>
        <History size={15} color={colors.muted} />
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("home.ongoing.show")} onPress={() => onPress(false)} style={styles.status}>
      {working > 0 && (
        <View style={styles.statusItem}>
          <Spinner size={11} color={colors.accent} />
          <Text style={styles.statusText}>{t("projects.working", { count: working })}</Text>
        </View>
      )}
      {waiting > 0 && (
        <View style={styles.statusItem}>
          <View style={[styles.dot, { backgroundColor: colors.warn }]} />
          <Text style={styles.statusText}>{t("projects.waiting", { count: waiting })}</Text>
        </View>
      )}
      {/* Threads that replied only count while nothing else goes on, so the bar stays short. */}
      {!working && !waiting && (
        <View style={styles.statusItem}>
          <View style={[styles.dot, { backgroundColor: colors.subtle }]} />
          <Text style={styles.statusText}>{t("projects.replied", { count: replied })}</Text>
        </View>
      )}
      <View style={styles.statusMore}>
        <Text style={styles.statusText}>{t("home.ongoing.showAll")}</Text>
        <ChevronUp size={13} color={colors.subtle} />
      </View>
    </Pressable>
  );
}

function TurnLine({
  turn,
  pending,
  onRetry,
  onAskServer,
}: {
  turn: HomeChatData["turn"] | undefined;
  pending: boolean;
  onRetry: () => void;
  onAskServer: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const relativeTime = useRelativeTime();
  if (!turn || turn.state === "idle") return null;
  if (turn.state === "working") {
    return (
      <View style={styles.row}>
        <Spinner size={14} color={colors.subtle} />
        <Text style={styles.hint}>{t("home.working")}</Text>
      </View>
    );
  }
  if (turn.state === "waiting") {
    return (
      <View style={styles.box}>
        <View style={styles.row}>
          <MonitorOff size={15} color={colors.warn} />
          <Text style={[styles.body, { flex: 1 }]}>{t("home.waiting", { computer: turn.computer })}</Text>
          <Text style={styles.small}>{relativeTime(turn.since)}</Text>
        </View>
        <Text style={styles.small}>{t("home.waitingHint")}</Text>
        <View style={styles.actions}>
          <SmallButton icon={<RotateCw size={14} color={colors.fg} />} label={t("home.retry")} disabled={pending} onPress={onRetry} />
          <SmallButton icon={<CloudCog size={14} color={colors.fg} />} label={t("home.askServer")} disabled={pending} onPress={onAskServer} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.box, { borderColor: colors.bad, backgroundColor: colors.badSoft }]}>
      <View style={styles.row}>
        <CircleAlert size={15} color={colors.bad} />
        <Text style={[styles.body, { flex: 1 }]}>{t("home.failed", { reason: turn.reason })}</Text>
      </View>
      <View style={styles.actions}>
        <SmallButton icon={<RotateCw size={14} color={colors.fg} />} label={t("home.retry")} disabled={pending} onPress={onRetry} />
      </View>
    </View>
  );
}

function SmallButton({ icon, label, onPress, disabled, primary }: { icon?: ReactNode; label: string; onPress: () => void; disabled?: boolean; primary?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.small_button, primary && { backgroundColor: colors.accent, borderColor: colors.accent }, (pressed || disabled) && { opacity: 0.6 }]}
    >
      {icon}
      <Text style={[styles.smallButtonText, primary && { color: colors.onAccent }]}>{label}</Text>
    </Pressable>
  );
}

type Mention = { project: Project; thread: { id: string; title: string } | null };
type Pick = { key: string; label: string; project: Project; thread: { id: string; title: string } | null; dot?: string };

/**
 * The composer. Typing @ offers the person's projects; picking one tags the message for that project's
 * chat, then offers its threads (open ones, then those that last finished) for a thread instead.
 */
function HomeComposer({
  projects,
  busy,
  mention,
  onMention: setMention,
  inputRef: input,
  draft,
  onDraft: setDraft,
  onSend,
}: {
  projects: Project[];
  busy: boolean;
  mention: Mention | null;
  onMention: (mention: Mention | null) => void;
  inputRef: RefObject<ComponentRef<typeof TextInput> | null>;
  draft: string;
  onDraft: (draft: string) => void;
  onSend: (body: string, mention: { projectId: string; threadId?: string } | undefined, attachments: string[]) => Promise<void>;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const notifications = useQuery({ queryKey: ["notifications", server], queryFn: () => api.listNotifications(), staleTime: 60_000 });
  const [tag, setTag] = useState<{ start: number; query: string } | null>(null);
  const [threadsOpen, setThreadsOpen] = useState(false);
  // Files go to the tagged project: uploaded there as soon as they are picked, sent by path.
  const [pending, setPending] = useState<{ id: number; name: string; file?: ProjectFile; error?: string }[]>([]);
  const nextId = useRef(0);
  const uploading = pending.some((p) => !p.file && !p.error);
  const ready = pending.flatMap((p) => (p.file ? [p.file.path] : []));
  const projectId = mention?.project.id;
  // A file uploaded to one project does not follow the tag to another.
  useEffect(() => setPending([]), [projectId]);
  const attach = (files: { name: string; blob: Blob }[]) => {
    if (!projectId) return;
    for (const f of files.slice(0, MAX_ATTACHMENTS - pending.length)) {
      const id = nextId.current++;
      setPending((list) => [...list, { id, name: f.name }]);
      api.upload(projectId, f.name, f.blob).then(
        (file) => setPending((list) => list.map((p) => (p.id === id ? { ...p, file } : p))),
        (err) => setPending((list) => list.map((p) => (p.id === id ? { ...p, error: errorMessage(err, t("common.error")) } : p))),
      );
    }
  };
  const chooseSource = () => {
    if (!projectId) return Alert.alert(t("home.attachTag"));
    const pick = (from: "photos" | "files") =>
      (from === "photos" ? pickPhotos() : platform.pickFiles({ multiple: true })).then(attach, (err) => Alert.alert(t("common.error"), errorMessage(err, "")));
    Alert.alert(t("composer.attach"), undefined, [
      { text: t("mobile.attachPhotos"), onPress: () => void pick("photos") },
      { text: t("mobile.attachFiles"), onPress: () => void pick("files") },
      { text: t("common.cancel"), style: "cancel" },
    ]);
  };
  const dotColor = { working: colors.accent, queued: colors.subtle, waiting: colors.warn, failed: colors.bad, replied: colors.ok } as const;

  const picks: Pick[] = (() => {
    if (tag && !mention) return matchProjects(projects, tag.query).map((p) => ({ key: p.id, label: p.name, project: p, thread: null }));
    if (threadsOpen && mention && !mention.thread) {
      const project = mention.project;
      const recent = recentThreads(notifications.data?.notifications ?? [], projects).filter((r) => r.project.id === project.id);
      return [
        { key: "chat", label: t("home.mention.projectChat"), project, thread: null },
        ...[...(project.live ?? []), ...(project.replied ?? [])].map((l) => ({
          key: l.id,
          label: l.title,
          project,
          thread: { id: l.id, title: l.title },
          dot: dotColor[l.state],
        })),
        ...recent.map((r) => ({
          key: r.notification.threadId!,
          label: r.notification.title,
          project,
          thread: { id: r.notification.threadId!, title: r.notification.title },
          dot: colors.ok,
        })),
      ].slice(0, 9);
    }
    return [];
  })();

  const send = useMutation({
    mutationFn: ({ body, mention, attachments }: { body: string; mention: Mention | null; attachments: string[] }) =>
      onSend(body, mention ? { projectId: mention.project.id, ...(mention.thread && { threadId: mention.thread.id }) } : undefined, attachments),
    onSuccess: () => {
      setDraft("");
      setMention(null);
      setThreadsOpen(false);
      setPending([]);
    },
  });
  const canSend = (!!draft.trim() || (!!mention && ready.length > 0)) && !uploading && !send.isPending;
  const submit = () => {
    if (canSend) send.mutate({ body: draft.trim(), mention, attachments: mention ? ready : [] });
  };
  const choose = (pick: Pick) => {
    if (!mention && tag) {
      setDraft(withoutTag(draft, tag));
      setMention({ project: pick.project, thread: null });
      setTag(null);
      setThreadsOpen(true);
    } else {
      setMention({ project: pick.project, thread: pick.thread });
      setThreadsOpen(false);
    }
    input.current?.focus();
  };

  return (
    <View style={{ gap: 6 }}>
      {picks.length > 0 && (
        <View style={styles.picker}>
          <Text style={styles.pickerTitle}>{tag ? t("home.mention.projects") : t("home.mention.threads", { project: mention?.project.name ?? "" })}</Text>
          <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 240 }}>
            {picks.map((pick) => (
              <Pressable
                key={pick.key}
                accessibilityRole="button"
                onPress={() => choose(pick)}
                style={({ pressed }) => [styles.pick, pressed && { backgroundColor: colors.hover }]}
              >
                {pick.thread || pick.key === "chat" ? (
                  <View style={[styles.pickDot, pick.dot ? { backgroundColor: pick.dot } : { borderWidth: 1, borderColor: colors.subtle }]} />
                ) : (
                  <ProjectBadge name={pick.project.name} icon={pick.project.icon} color={pick.project.color} size={22} />
                )}
                <Text style={[styles.body, { flex: 1 }]} numberOfLines={1}>
                  {pick.label}
                </Text>
                {!pick.thread && pick.key !== "chat" && (pick.project.activity?.waiting ?? 0) > 0 && (
                  <Text style={[styles.small, { color: colors.warn }]}>{t("projects.waiting", { count: pick.project.activity!.waiting })}</Text>
                )}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
      <View style={styles.composer}>
        {mention && (
          <View style={styles.tag}>
            <ProjectBadge name={mention.project.name} icon={mention.project.icon} color={mention.project.color} size={18} />
            <Text style={styles.tagText} numberOfLines={1}>
              {homePlace({ projectName: mention.project.name, threadTitle: mention.thread?.title ?? null })}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("home.mention.remove")}
              hitSlop={10}
              onPress={() => {
                setMention(null);
                setThreadsOpen(false);
              }}
            >
              <X size={14} color={colors.link} />
            </Pressable>
          </View>
        )}
        {pending.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {pending.map((p) => (
              <View key={p.id} style={[styles.chip, p.error && { borderColor: colors.bad }]}>
                {p.error ? <CircleAlert size={13} color={colors.bad} /> : p.file ? <Paperclip size={13} color={colors.subtle} /> : <Spinner size={13} color={colors.subtle} />}
                <Text style={[styles.small, { maxWidth: 180 }]} numberOfLines={1}>
                  {p.error ?? p.name}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("files.remove", { name: p.name })}
                  hitSlop={8}
                  onPress={() => setPending((list) => list.filter((x) => x.id !== p.id))}
                >
                  <X size={14} color={colors.subtle} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}
        <View style={styles.inputRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={projectId ? t("composer.attach") : t("home.attachTag")}
            disabled={pending.length >= MAX_ATTACHMENTS}
            hitSlop={6}
            onPress={chooseSource}
            style={[styles.attach, !projectId && { opacity: 0.45 }]}
          >
            <Paperclip size={19} color={colors.muted} />
          </Pressable>
          <TextInput
            ref={input}
            value={draft}
            onChangeText={(next) => {
              const caret = caretAfterEdit(draft, next);
              setDraft(next);
              setThreadsOpen(false);
              setTag(mention ? null : typedTag(next, caret));
            }}
            onKeyPress={(e) => {
              // Backspace in an empty box takes the tag off, the thread first.
              if (e.nativeEvent.key === "Backspace" && draft === "" && mention) setMention(mention.thread ? { ...mention, thread: null } : null);
            }}
            placeholder={mention ? t("home.mention.placeholder", { project: mention.project.name }) : t("home.placeholder")}
            placeholderTextColor={colors.subtle}
            maxLength={MAX_HOME_MESSAGE}
            multiline
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("home.send")}
            disabled={!canSend}
            onPress={submit}
            style={[styles.send, !canSend && { opacity: 0.5 }]}
          >
            {send.isPending || (busy && !mention) ? <Spinner size={15} color="#ffffff" /> : <ArrowUp size={18} color="#ffffff" />}
          </Pressable>
        </View>
      </View>
      {send.error && <Text style={styles.error}>{errorMessage(send.error, t("common.error"))}</Text>}
    </View>
  );
}

/** Around a message just sent: lit, then fading out. */
function SentGlow() {
  const styles = useStyles();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: 0, duration: 1300, delay: 500, easing: Easing.out(Easing.quad), useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [opacity]);
  return <Animated.View pointerEvents="none" style={[styles.sentGlow, { opacity }]} />;
}

const HomeMessageView = memo(function HomeMessageView({
  message,
  projects,
  answer,
  glow,
  onToCards,
  onSend,
  onDismiss,
}: {
  message: HomeMessage;
  projects: Project[];
  /** The answer to this message from the project it was sent to (homeAnswerFor). */
  answer: HomeMessage | undefined;
  /** Just sent: lit for a moment. */
  glow?: boolean;
  onToCards: () => void;
  onSend: (id: string, input: { projectId?: string; text?: string }) => Promise<void>;
  onDismiss: (id: string) => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const relativeTime = useRelativeTime();
  const openPlace = useOpenPlace();
  const onLink = useHomeLink();
  if (message.summary) return <SummaryView summary={message.summary} createdAt={message.createdAt} />;
  if (message.authorKind === "user") {
    const mention = message.mention;
    return (
      <View style={{ alignItems: "flex-end", gap: 4 }}>
        <View style={styles.bubbleWrap}>
          {glow && <SentGlow />}
          <View style={styles.bubble}>
            <Text style={styles.bubbleText}>
              {mention && <Text style={styles.inlineTag}>@{homePlace(mention)} </Text>}
              {message.body}
            </Text>
          </View>
        </View>
        {mention && <Attachments projectId={mention.projectId} attachments={message.attachments} />}
        {mention && (
          <TrackCard
            place={mention}
            track={mention.track}
            answer={answer}
            projects={projects}
            onToCards={onToCards}
          />
        )}
      </View>
    );
  }
  if (message.authorKind === "system") return <Text style={[styles.small, { textAlign: "center" }]}>{message.body}</Text>;
  if (message.relay) {
    const relay = message.relay;
    const project = projects.find((p) => p.id === relay.projectId);
    return (
      <View style={styles.agent}>
        <ProjectBadge name={project?.name ?? relay.projectName} icon={project?.icon} color={project?.color} size={24} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={styles.author} numberOfLines={1}>
            {relay.threadTitle ? homePlace(relay) : t("home.relay.coordinator", { project: relay.projectName })}
          </Text>
          {!!message.body && <MessageMarkdown body={message.body} onLink={onLink} />}
          <View style={styles.row}>
            <Text style={styles.small}>{relativeTime(message.createdAt)}</Text>
            <Pressable accessibilityRole="link" hitSlop={8} onPress={() => openPlace(relay)}>
              <Text style={[styles.small, { color: colors.link }]}>{relay.threadId ? t("home.relay.openThread") : t("home.relay.openChat")}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.agent}>
      <MyrelMark size={24} />
      <View style={{ flex: 1, gap: 8 }}>
        {!!message.body && <MessageMarkdown body={message.body} onLink={onLink} />}
        {message.forward && (
          <ForwardCard
            forward={message.forward}
            answer={answer}
            projects={projects}
            onToCards={onToCards}
            onSend={(input) => onSend(message.id, input)}
            onDismiss={() => onDismiss(message.id)}
          />
        )}
        {/* The home chat keeps to the conversation: the model's stats stay in the project chat and in Usage. */}
        {(!!message.body || !message.forward) && <Text style={styles.small}>{relativeTime(message.createdAt)}</Text>}
      </View>
    </View>
  );
});

type TrackPlace = Place & { projectName: string; threadTitle: string | null };

/**
 * Under a tagged or sent message: that it went, whether the project's coordinator took it, the threads
 * it started or passed it on to and how they are doing, and the first answer, as it changes.
 */
function TrackCard({
  place,
  track,
  answer,
  projects,
  onToCards,
}: {
  place: TrackPlace;
  track: HomeTrack | undefined;
  answer: HomeMessage | undefined;
  projects: Project[];
  onToCards: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const openPlace = useOpenPlace();
  const onLink = useHomeLink();
  const project = projects.find((p) => p.id === place.projectId);
  const coordinator = place.threadId ? "done" : (track?.coordinator ?? "queued");
  return (
    <View style={[styles.box, styles.track]}>
      <View style={styles.row}>
        <ProjectBadge name={project?.name ?? place.projectName} icon={project?.icon} color={project?.color} size={18} />
        <Text style={[styles.author, { flex: 1 }]} numberOfLines={1}>
          {place.threadTitle ? homePlace(place) : t("home.relay.coordinator", { project: place.projectName })}
        </Text>
      </View>
      <Pressable accessibilityRole="link" onPress={() => openPlace(place)} style={styles.trackLine}>
        <View style={styles.trackIcon}>
          <Check size={13} color={colors.ok} />
        </View>
        <Text style={[styles.trackText, { color: colors.link }]}>
          {place.threadTitle ? t("home.mention.sentThread") : t("home.mention.sentChat", { project: place.projectName })}
        </Text>
      </Pressable>
      {coordinator !== "done" && (
        <View style={styles.trackLine}>
          <View style={styles.trackIcon}>
            {coordinator === "working" ? <Spinner size={12} color={colors.accent} /> : <View style={[styles.dot, { backgroundColor: colors.subtle }]} />}
          </View>
          <Text style={styles.small}>{coordinator === "working" ? t("home.track.working") : t("home.track.queued")}</Text>
        </View>
      )}
      {track?.threads.map((thread) => (
        <View key={thread.id} style={{ gap: 6 }}>
          {thread.how !== "tagged" && (
            <View style={styles.trackLine}>
              <View style={styles.trackIcon}>
                <Check size={13} color={colors.ok} />
              </View>
              <Text style={styles.trackText}>{thread.how === "started" ? t("home.track.started") : t("home.track.forwarded")}</Text>
            </View>
          )}
          <TrackThreadRow projectId={place.projectId} thread={thread} />
          {thread.state === "waiting" && thread.cards > 0 && (
            <Pressable accessibilityRole="button" hitSlop={6} onPress={onToCards} style={{ paddingLeft: 24 }}>
              <Text style={[styles.small, { color: colors.link }]}>{t("home.track.toCard")} ↓</Text>
            </Pressable>
          )}
        </View>
      ))}
      {answer && (
        <View style={styles.trackAnswer}>
          <Text style={styles.small}>{answer.relay?.threadId ? t("home.track.answerThread") : t("home.track.answerChat")}</Text>
          {!!answer.body && <MessageMarkdown body={answer.body} onLink={onLink} />}
        </View>
      )}
    </View>
  );
}

/** A thread on a status card: how it is doing, its pull request, and a way into it. */
function TrackThreadRow({ projectId, thread }: { projectId: string; thread: HomeTrackThread }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const openPlace = useOpenPlace();
  const waiting = thread.state === "waiting";
  const icon =
    thread.state === "working" ? (
      <Spinner size={13} color={colors.accent} />
    ) : thread.state === "queued" ? (
      <CircleDashed size={14} color={colors.subtle} />
    ) : waiting ? (
      <CirclePause size={14} color={colors.warn} />
    ) : thread.state === "failed" ? (
      <CircleAlert size={14} color={colors.bad} />
    ) : (
      <CircleCheck size={14} color={colors.ok} />
    );
  // A thread at work says how far its plan is; the step itself is in the ongoing list and the thread's
  // sheet, where it has room. Here a long step pushed the title to nothing and the pull request out of the card.
  const label =
    thread.state === "working"
      ? (thread.progress ?? t("status.working"))
      : thread.state === "queued"
        ? t("projects.liveQueued")
        : thread.state === "failed"
          ? t("status.failed")
          : thread.state === "done"
            ? t("home.track.done")
            : thread.needs === "decision"
              ? t("projects.liveDecision")
              : thread.needs === "review"
                ? t("projects.liveReview")
                : t("status.reviewReady");
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openPlace({ projectId, threadId: thread.id })}
      style={[styles.trackThread, waiting && { borderColor: colors.warnLine, backgroundColor: colors.warnSoft }]}
    >
      {icon}
      <Text style={[styles.trackText, { flex: 1, color: colors.fg, fontWeight: "500" }]} numberOfLines={1}>
        {thread.title}
      </Text>
      <Text style={[styles.small, { flexShrink: 1, maxWidth: "50%" }, waiting && { color: colors.warn }, thread.state === "failed" && { color: colors.bad }]} numberOfLines={1}>
        {label}
      </Text>
      {thread.pullRequest && (
        <Text style={[styles.pill, { color: colors.merged }]}>{t("home.track.pullRequest", { number: thread.pullRequest })}</Text>
      )}
      <ArrowUpRight size={14} color={colors.subtle} />
    </Pressable>
  );
}


/** Work the home coordinator suggests for a project; nothing goes until the person taps Send, maybe to another project and in their own words. */
function ForwardCard({
  forward,
  answer,
  projects,
  onToCards,
  onSend,
  onDismiss,
}: {
  forward: HomeForward;
  answer: HomeMessage | undefined;
  projects: Project[];
  onToCards: () => void;
  onSend: (input: { projectId?: string; text?: string }) => Promise<void>;
  onDismiss: () => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const [projectId, setProjectId] = useState(forward.projectId);
  const [text, setText] = useState(forward.text);
  const send = useMutation({
    mutationFn: () =>
      onSend({
        ...(projectId !== forward.projectId && { projectId }),
        ...(text.trim() !== forward.text && { text: text.trim() }),
      }),
  });
  const project = projects.find((p) => p.id === (forward.status === "proposed" ? projectId : forward.projectId));
  const name = project?.name ?? forward.projectName;

  if (forward.status === "sent") {
    return (
      <TrackCard
        place={{ projectId: forward.projectId, projectName: name, threadId: null, threadTitle: null }}
        track={forward.track}
        answer={answer}
        projects={projects}
        onToCards={onToCards}
      />
    );
  }
  if (forward.status === "dismissed") {
    return (
      <View style={[styles.box, styles.row]}>
        <Send size={13} color={colors.subtle} />
        <Text style={[styles.small, { flex: 1 }]} numberOfLines={1}>
          {t("home.forward.dismissed", { project: name })}
        </Text>
      </View>
    );
  }
  return (
    <View style={[styles.box, { borderColor: colors.accentLine, backgroundColor: colors.accentSoft, gap: 10 }]}>
      <View style={styles.row}>
        <Send size={13} color={colors.accent} />
        {project && <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={18} />}
        <Text style={[styles.small, { color: colors.accent, fontWeight: "600", flex: 1 }]} numberOfLines={1}>
          {t("home.forward.to", { project: name })}
        </Text>
      </View>
      {editing ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {projects.map((p) => (
              <Pressable
                key={p.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: p.id === projectId }}
                onPress={() => setProjectId(p.id)}
                style={[styles.chip, p.id === projectId && { borderColor: colors.accent }]}
              >
                <ProjectBadge name={p.name} icon={p.icon} color={p.color} size={16} />
                <Text style={styles.small}>{p.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <TextInput
            value={text}
            onChangeText={setText}
            maxLength={MAX_FORWARD_TEXT}
            multiline
            accessibilityLabel={t("home.forward.text")}
            style={[styles.input, styles.field]}
          />
        </>
      ) : (
        <Text style={styles.body}>{text}</Text>
      )}
      <Text style={styles.small}>{t("home.forward.hint")}</Text>
      <View style={styles.actions}>
        <SmallButton primary icon={<Send size={14} color={colors.onAccent} />} label={t("home.forward.send")} disabled={send.isPending || !text.trim()} onPress={() => send.mutate()} />
        {!editing && <SmallButton label={t("home.forward.edit")} disabled={send.isPending} onPress={() => setEditing(true)} />}
        <SmallButton label={t("home.forward.dismiss")} disabled={send.isPending} onPress={onDismiss} />
      </View>
      {send.error && <Text style={styles.error}>{errorMessage(send.error, t("common.error"))}</Text>}
    </View>
  );
}

function SummaryView({ summary, createdAt }: { summary: HomeSummary; createdAt: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const relativeTime = useRelativeTime();
  const quiet = !summary.waiting.length && !summary.finished.length && !summary.failed.length;
  return (
    <View style={[styles.box, { gap: 10 }]}>
      <View style={styles.row}>
        <Sunrise size={15} color={colors.warn} />
        <Text style={[styles.body, { fontWeight: "600", flex: 1 }]}>{t("home.summary.title")}</Text>
        <Text style={styles.small}>{relativeTime(createdAt)}</Text>
      </View>
      {quiet && <Text style={styles.hint}>{t("home.summary.quiet")}</Text>}
      <SummaryList title={t("home.summary.waiting")} rows={summary.waiting} tone={colors.warn} />
      <SummaryList title={t("home.summary.finished")} rows={summary.finished} tone={colors.ok} />
      <SummaryList title={t("home.summary.failed")} rows={summary.failed} tone={colors.bad} />
      {summary.working > 0 && <Text style={styles.hint}>{t("home.summary.working", { count: summary.working })}</Text>}
    </View>
  );
}

function SummaryList({ title, rows, tone }: { title: string; rows: HomeSummaryThread[]; tone: string }) {
  const t = useT();
  const styles = useStyles();
  const openPlace = useOpenPlace();
  if (rows.length === 0) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={[styles.small, { color: tone, fontWeight: "600" }]}>{title}</Text>
      {rows.map((r, i) => (
        <Pressable key={`${r.projectId}-${r.threadId ?? i}`} accessibilityRole="link" onPress={() => openPlace(r)} style={styles.row}>
          <Text style={[styles.body, { flex: 1 }]} numberOfLines={1}>
            {r.title || t("home.summary.inChat")}
          </Text>
          <Text style={styles.small} numberOfLines={1}>
            {r.projectName}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Cards waiting for the person across their projects: asked again as soon as the project list names other cards, and only those it names now. */
function useHomeCards(projects: Project[]) {
  const { api, server } = useSession();
  const { waiting, key } = waitingCardsKey(projects);
  const { data } = useQuery({ queryKey: [...homeCardsKey(server), key], queryFn: () => api.homeCards(), enabled: waiting, placeholderData: keepPreviousData });
  return useMemo(() => (waiting && data ? cardsStillWaiting(data, projects) : []), [waiting, data, projects]);
}

/**
 * Cards waiting for the person across their projects, at the bottom of the chat, as one line each: where
 * it comes from and what it asks. A line opens that thread's sheet, where the card is answered with the
 * agent's own words above it; a card in a project chat opens that chat.
 */
function HomeCards({ projects, cards, onOpen }: { projects: Project[]; cards: HomeCard[]; onOpen: (group: HomeCardGroup, project: Project | undefined) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  if (cards.length === 0) return null;
  const groups = homeCardGroups(cards);
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.row}>
        <View style={[styles.dot, { backgroundColor: colors.warn }]} />
        <Text style={styles.cardsTitle}>{t("home.cards.title", { count: groups.length })}</Text>
      </View>
      <View style={styles.strip}>
        {groups.map((group, i) => {
          const first = group.cards[0]!;
          const project = projects.find((p) => p.id === first.projectId);
          const open = () => (first.threadId ? onOpen(group, project) : router.push(`/projects/${first.projectId}` as Href));
          return (
            <Pressable
              key={group.key}
              accessibilityRole="button"
              onPress={open}
              style={({ pressed }) => [styles.stripRow, i < groups.length - 1 && styles.stripDivider, pressed && { backgroundColor: colors.hover }]}
            >
              {project && <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={20} />}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.stripTitle} numberOfLines={1}>
                  {first.threadTitle ?? t("home.cards.inChat")}
                </Text>
                <Text style={styles.stripQuestion} numberOfLines={1}>
                  {first.decision.question}
                </Text>
              </View>
              {group.total > 1 && <Text style={styles.small}>{t("home.cards.questions", { count: group.total })}</Text>}
              <Text style={styles.stripAction}>{first.threadId ? t("home.cards.answer") : t("home.cards.openChat")}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const NO_NAMES: Record<string, string> = {};

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    list: { paddingHorizontal: 16, paddingVertical: 16, gap: 18, flexGrow: 1 },
    marked: { borderRadius: 16, borderWidth: 2, borderColor: colors.warn, padding: 4, margin: -6 },
    unmarked: { borderWidth: 2, borderColor: "transparent", padding: 4, margin: -6 },
    bottom: { paddingHorizontal: 12, paddingTop: 6, gap: 6, backgroundColor: colors.ground },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    agent: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    author: { color: colors.fg, fontSize: 13, fontWeight: "600" },
    body: { color: colors.body, fontSize: 15, lineHeight: 22 },
    hint: { color: colors.subtle, fontSize: 14, lineHeight: 20 },
    small: { color: colors.subtle, fontSize: 12.5 },
    error: { color: colors.bad, fontSize: 13 },
    bubbleWrap: { maxWidth: "85%" },
    sentGlow: {
      position: "absolute",
      top: -3,
      bottom: -3,
      left: -3,
      right: -3,
      borderRadius: 21,
      borderBottomRightRadius: 9,
      borderWidth: 2,
      borderColor: colors.accentLine,
      backgroundColor: colors.accentSoft,
    },
    bubble: { backgroundColor: colors.bubble, borderRadius: 18, borderBottomRightRadius: 6, paddingHorizontal: 14, paddingVertical: 9 },
    bubbleText: { color: colors.fg, fontSize: 15, lineHeight: 21 },
    inlineTag: { color: colors.link, fontWeight: "600" },
    track: { alignSelf: "stretch", maxWidth: 460, marginLeft: "auto", paddingVertical: 10 },
    trackLine: { flexDirection: "row", alignItems: "center", gap: 8 },
    trackIcon: { width: 16, alignItems: "center" },
    trackText: { color: colors.body, fontSize: 13.5, flexShrink: 1 },
    trackThread: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.ground, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8 },
    trackAnswer: { gap: 2, borderLeftWidth: 2, borderLeftColor: colors.line, paddingLeft: 10 },
    pill: { fontSize: 11.5, borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 6, overflow: "hidden" },
    box: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, borderRadius: radius.md, padding: 12, gap: 8 },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    small_button: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      borderWidth: 1,
      borderColor: colors.edge,
      borderRadius: 9,
      paddingHorizontal: 12,
      paddingVertical: 7,
      backgroundColor: colors.option,
    },
    smallButtonText: { color: colors.fg, fontSize: 13.5, fontWeight: "500" },
    chip: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: colors.edge, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
    status: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      height: 44,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
      borderRadius: radius.md,
      paddingHorizontal: 12,
    },
    statusItem: { flexDirection: "row", alignItems: "center", gap: 6 },
    statusIcon: { alignSelf: "flex-start", width: 44, justifyContent: "center" },
    statusMore: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: "auto" },
    cardsTitle: { color: colors.muted, fontSize: 13.5 },
    strip: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.lg, backgroundColor: colors.raised, overflow: "hidden" },
    stripRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 9 },
    stripDivider: { borderBottomWidth: 1, borderBottomColor: colors.line },
    stripTitle: { color: colors.fg, fontSize: 13.5, fontWeight: "600" },
    stripQuestion: { color: colors.muted, fontSize: 13 },
    stripAction: {
      color: colors.link,
      fontSize: 12.5,
      fontWeight: "600",
      borderWidth: 1,
      borderColor: colors.accentLine,
      backgroundColor: colors.accentSoft,
      borderRadius: 7,
      paddingHorizontal: 8,
      paddingVertical: 3,
      overflow: "hidden",
    },
    emptyWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    emptyChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
      borderRadius: 999,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    emptyChipText: { color: colors.muted, fontSize: 13.5 },
    card: { borderWidth: 1, borderRadius: radius.lg, backgroundColor: colors.raised, overflow: "hidden" },
    cardHead: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 9,
      backgroundColor: colors.panel,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    cardProject: { color: colors.fg, fontSize: 13, fontWeight: "600", flexShrink: 0, maxWidth: "45%" },
    cardThread: { color: colors.muted, fontSize: 13, flexShrink: 1 },
    ownLink: { color: colors.link, fontSize: 14 },
    statusText: { color: colors.muted, fontSize: 12.5 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    picker: { borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.option, borderRadius: radius.md, padding: 6 },
    pickerTitle: { color: colors.subtle, fontSize: 11, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase", paddingHorizontal: 8, paddingVertical: 4 },
    pick: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 8, paddingVertical: 9, borderRadius: 8 },
    pickDot: { width: 7, height: 7, borderRadius: 4, marginHorizontal: 7 },
    composer: { borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.raised, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, gap: 6 },
    tag: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", gap: 6, backgroundColor: colors.accentSoft, borderRadius: 8, paddingVertical: 3, paddingLeft: 4, paddingRight: 8 },
    tagText: { color: colors.link, fontSize: 13, fontWeight: "600", flexShrink: 1 },
    inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    input: { flex: 1, color: colors.fg, fontSize: 16, maxHeight: 140, paddingVertical: 6 },
    field: { borderWidth: 1, borderColor: colors.edge, borderRadius: 8, paddingHorizontal: 10, minHeight: 80, textAlignVertical: "top" },
    attach: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
    send: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.send, alignItems: "center", justifyContent: "center" },
  }),
);

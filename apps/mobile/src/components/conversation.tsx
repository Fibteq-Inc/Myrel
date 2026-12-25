import { useT } from "@myrel/i18n/react";
import { type Artifact, hiddenByBlock, type Message, parsePlanUpdate, planChecklist, type Reaction } from "@myrel/protocol";
import * as Haptics from "expo-haptics";
import { ArrowDown, ArrowUp, CircleAlert } from "lucide-react-native";
import { type ComponentRef, memo, type ReactNode, type Ref, type RefObject, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type DecisionAnswer, type DecisionPick, decisionState, waitingMessages } from "../lib/decision";
import { useOpenArtifact, useOpenLink } from "../lib/links";
import { useBlocked } from "../lib/use-names";
import { makeStyles, useColors } from "../theme";
import { ChatSkeleton } from "./chat-skeleton";
import { PlanCard, PlanUpdateNote } from "./checklist";
import { Composer, type ComposerHandle } from "./composer";
import { FindBar, FindButton, FindRail, type FindSource, useConversationFind, useScrolling } from "./find";
import { MessageView, type Names, Thinking } from "./message";
import { MessageSheet } from "./moderation";

/**
 * A chat column: messages newest at the bottom, a thinking line while the
 * agent works, and the composer. Decision cards in agent messages are
 * answered with one tap, which sends the option as the person's reply. A long
 * press on a message opens its sheet (copy, select, report, block); messages of
 * members the person blocked show as a hidden line.
 */
export function Conversation({
  messages,
  loading = false,
  hasEarlier = false,
  onLoadEarlier,
  me,
  names,
  reactions,
  artifacts,
  projectId,
  threadId,
  working,
  workingCli,
  waits,
  placeholder,
  archived,
  onSend,
  onPick,
  onEdit,
  onInterrupt,
  onStop,
  header,
  plan,
  onOpenPlan,
  footerFor,
  empty,
  tools,
  composer,
  closed = false,
  cardsAbove,
  find,
}: {
  messages: Message[];
  /** The first sync is still running: a placeholder instead of messages, so the list opens at its newest one. */
  loading?: boolean;
  /** Older messages are still on the server: scrolling up to the oldest held fetches the page before it. */
  hasEarlier?: boolean;
  onLoadEarlier?: () => Promise<unknown>;
  me: string;
  names: Names;
  reactions: Record<string, Reaction[]>;
  artifacts: Record<string, Artifact>;
  projectId: string;
  /** The thread this is, for file links that point into its worktree. */
  threadId?: string;
  /** Null when idle; otherwise what to show while the agent works. */
  working: string | null;
  /** The CLI doing a thread's work, shown by its mark on the working line. */
  workingCli?: string | null;
  /** Nothing runs now: `working` says what the work waits for (a usage limit's reset). */
  waits?: boolean;
  placeholder: string;
  /** The project is archived: a line says so in the composer's place. */
  archived?: boolean;
  /** `attachments` are paths of files the composer uploaded. */
  onSend: (body: string, attachments?: string[]) => void;
  /** A tap on a decision card's option: its label goes as the person's reply to that card. */
  onPick: (label: string, pick: DecisionPick) => void;
  /** Changes the text of a message the person sent. */
  onEdit?: (messageId: string, body: string) => void;
  /** Set when a message waits for the thread's working agent: stops its turn so the message goes now. */
  onInterrupt?: { messageId: string; run: () => Promise<unknown> };
  /** Set in a thread: stops its agent's turn from the "Working" line. */
  onStop?: () => Promise<unknown>;
  /** Pinned above the list (e.g. a thread's checklist). */
  header?: ReactNode;
  /** The plan card the agent is moving along, drawn from the thread's fresh checklist. */
  plan?: { messageId: string; text: string; live: boolean };
  /** Opens the whole plan above the conversation, from a plan update note. */
  onOpenPlan?: () => void;
  /** Rendered under a message, e.g. the card of the thread it opened. */
  footerFor?: (message: Message) => ReactNode;
  empty?: ReactNode;
  /** Controls in the composer, e.g. the CLI picker. */
  tools?: ReactNode;
  /** Puts text in the composer from outside, e.g. a picked example task. */
  composer?: Ref<ComposerHandle>;
  /** In a thread: it is closed, so its cards wait for nobody (as in the lists). */
  closed?: boolean;
  /** Whether a card waits further up than the messages held, told how many of those held do. */
  cardsAbove?: (held: number) => boolean;
  /** The strip at the list's edge and search inside the conversation, reaching messages not loaded yet. */
  find?: Pick<FindSource, "key" | "loadPage" | "outline" | "search">;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const openLink = useOpenLink(projectId, threadId);
  const openArtifact = useOpenArtifact(projectId);
  // Each card has its own answer; a tap on a card is shown on the card itself, not again as a bubble.
  const { answers, picks } = useDecisions(messages);
  // Inverted list: index 0 sits at the bottom, so the newest message comes first.
  const all = useMemo(() => (loading ? NO_MESSAGES : [...messages].reverse()), [loading, messages]);
  // The messages are drawn as a transition React can pause for a tap: opening a long thread drew its
  // first page in one go, and the screen took no taps (its tabs, say) until that was done. Until the
  // first draw lands, the placeholder shows.
  const data = useDeferredValue(all, NO_MESSAGES);
  const drawing = loading || (data.length === 0 && all.length > 0);
  const list = useRef<FlatList<Message>>(null);
  // A message the person just sent brings them to the newest one even when they had scrolled up.
  const newest = data[0];
  const seen = useRef(newest?.id);
  useEffect(() => {
    const sent = newest && newest.id !== seen.current && newest.authorKind === "user" && newest.authorId === me;
    seen.current = newest?.id;
    if (sent) list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [newest, me]);
  // Rows hold on to these while the screen redraws around them, so they stay the same functions.
  const choose = useLatest((messageId: string, card: number, label: string) => onPick(label, { messageId, card }));
  const edit = useLatest((messageId: string, body: string) => onEdit?.(messageId, body));
  const interrupt = useLatest(() => onInterrupt?.run() ?? Promise.resolve());
  const openPlan = useLatest(() => onOpenPlan?.());
  const blocked = useBlocked(projectId);
  const [acting, setActing] = useState<Message | null>(null);
  const openActions = useCallback((message: Message) => {
    void Haptics.selectionAsync().catch(() => {});
    setActing(message);
  }, []);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadEarlier = () => {
    if (drawing || !hasEarlier || loadingEarlier || !onLoadEarlier) return;
    setLoadingEarlier(true);
    onLoadEarlier()
      .catch(() => {})
      .finally(() => setLoadingEarlier(false));
  };
  // Far from the newest message, a button takes the reader back down in one tap.
  const [away, setAway] = useState(false);
  const waiting = useWaitingCards(closed ? NO_MESSAGES : messages, answers, data, list);
  // Fetched down to a card that waits above the page held, so the button that leads to it can: agents
  // often write more than a page after asking. A page that brings nothing new ends it.
  const above = !drawing && hasEarlier && !closed && !!cardsAbove?.(waiting.count);
  const fetchEarlier = useLatest(() => onLoadEarlier?.() ?? Promise.resolve());
  useEffect(() => {
    if (above) fetchEarlier().catch(() => {});
  }, [above, messages.length, fetchEarlier]);
  // The strip and search: a message they go to is brought to the reading line once the list holds it.
  const scrollTo = useLatest((id: string) => {
    const index = data.findIndex((m) => m.id === id);
    if (index < 0) return false;
    list.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
    return true;
  });
  const findState = useConversationFind(
    {
      key: find?.key ?? "",
      messages,
      hasEarlier: !!find && hasEarlier,
      loadPage: find?.loadPage ?? NO_PAGE,
      outline: find?.outline ?? NO_OUTLINE,
      search: find?.search ?? NO_SEARCH,
      me,
      names,
    },
    scrollTo,
    data,
  );
  const scrolling = useScrolling();
  // KeyboardAvoidingView measures itself relative to its parent, so anything
  // above it (the navigation header, the project tabs) would leave the
  // composer under the keyboard. Its distance from the top of the window
  // is the offset that makes up for that.
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  // The keyboard covers the home indicator and navigation bar, so their inset
  // would only add a gap between the composer and the keyboard.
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
    <View
      ref={frame}
      style={{ flex: 1 }}
      onLayout={() => frame.current?.measureInWindow((_x, y) => setTop(y))}
    >
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={top}>
        {header}
        <View style={{ flex: 1 }}>
          <FlatList
            ref={list}
            inverted
            data={data}
            keyExtractor={(m) => m.id}
            // Draws about four screens of messages around the one in view instead of ten: a thread opens
            // with a page of 60 and each message is markdown, so the default drew the whole page at once.
            windowSize={WINDOW}
            // Then a few messages at a time, so taps go through between the steps.
            initialNumToRender={FIRST}
            maxToRenderPerBatch={BATCH}
            contentContainerStyle={styles.list}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            // A new message keeps what the reader is looking at in place, and follows only near the newest one.
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: FOLLOW }}
            // Inverted: the offset is the distance from the newest message.
            onScroll={(e) => {
              setAway(e.nativeEvent.contentOffset.y > AWAY);
              scrolling.onScroll();
            }}
            scrollEventThrottle={100}
            onViewableItemsChanged={waiting.onViewableItemsChanged}
            viewabilityConfig={VIEWABLE}
            onScrollToIndexFailed={waiting.onScrollToIndexFailed}
            ListHeaderComponent={working ? <Thinking label={working} cli={workingCli} waits={waits} onStop={onStop} /> : undefined}
            // Inverted: the end of the list is its top, the oldest message held.
            onEndReached={loadEarlier}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              hasEarlier && !drawing ? (
                <View style={styles.earlier}>
                  <ActivityIndicator color={colors.subtle} />
                </View>
              ) : undefined
            }
            ListEmptyComponent={
              drawing ? (
                <View style={styles.loading}>
                  <ChatSkeleton />
                </View>
              ) : empty ? (
                <View style={styles.empty}>{empty}</View>
              ) : undefined
            }
            renderItem={({ item }) => {
              const footer = footerFor?.(item);
              // A pick that opened a thread keeps its bubble, which carries the thread's card.
              if (picks.has(item.id) && !footer) return null;
              const current = plan && item.id === plan.messageId;
              return (
                <Row
                  message={item}
                  me={me}
                  names={names}
                  reactions={reactions[item.id]}
                  artifacts={artifacts}
                  answers={answers.get(item.id)}
                  planText={current ? plan.text : undefined}
                  planLive={current ? plan.live : undefined}
                  onOpenPlan={onOpenPlan && openPlan}
                  onLink={openLink}
                  onOpenArtifact={openArtifact}
                  onEdit={onEdit && edit}
                  onInterrupt={item.id === onInterrupt?.messageId ? interrupt : undefined}
                  onChoose={choose}
                  hidden={hiddenByBlock(item, blocked)}
                  onActions={openActions}
                  flash={item.id === waiting.flash || item.id === findState.marked}
                >
                  {footer}
                </Row>
              );
            }}
          />
          {find && !drawing && data.length > 0 && (
            <>
              <FindRail find={findState} scrolling={scrolling} me={me} names={names} />
              <FindButton find={findState} />
            </>
          )}
          {(away || (!drawing && waiting.hidden.length > 0)) && (
            <View style={styles.floating} pointerEvents="box-none">
              {!drawing && waiting.hidden.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t("chat.waitingJump")} (${t("chat.waiting", { count: waiting.count })})`}
                  onPress={waiting.jump}
                  style={({ pressed }) => [styles.waiting, pressed && { backgroundColor: colors.warnStrong }]}
                >
                  <CircleAlert size={16} color={colors.warn} />
                  <Text style={styles.waitingText}>{t("chat.waiting", { count: waiting.count })}</Text>
                  {waiting.below ? <ArrowDown size={15} color={colors.warn} /> : <ArrowUp size={15} color={colors.warn} />}
                </Pressable>
              )}
              {away && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("chat.toEnd")}
                  onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
                  style={({ pressed }) => [styles.toEnd, pressed && { backgroundColor: colors.hover }]}
                >
                  <ArrowDown size={18} color={colors.muted} />
                </Pressable>
              )}
            </View>
          )}
        </View>
        <View style={{ paddingBottom: keyboardOpen ? 8 : Platform.OS === "ios" ? insets.bottom : insets.bottom + 4 }}>
          {findState.open ? (
            <FindBar find={findState} />
          ) : archived ? (
            <Text style={styles.archived}>{t("archiveProject.bannerMember")}</Text>
          ) : (
            <Composer placeholder={placeholder} onSend={onSend} tools={tools} handle={composer} threadId={threadId} />
          )}
        </View>
      </KeyboardAvoidingView>
      {acting && <MessageSheet key={acting.id} message={acting} me={me} names={names} onClose={() => setActing(null)} />}
    </View>
  );
}

/**
 * One message of the list. Every live event (a tool step, a terminal line, another thread's reply)
 * gives the project a new state and redraws the screen, and FlatList then redraws each row it holds;
 * a row only draws again when its own message, reactions, answer or plan changed.
 */
const Row = memo(function Row({
  message,
  me,
  names,
  reactions,
  artifacts,
  answers,
  planText,
  planLive,
  onOpenPlan,
  onLink,
  onOpenArtifact,
  onEdit,
  onInterrupt,
  onChoose,
  hidden,
  onActions,
  flash,
  children,
}: {
  message: Message;
  me: string;
  names: Names;
  reactions?: Reaction[];
  artifacts: Record<string, Artifact>;
  answers?: readonly (DecisionAnswer | undefined)[];
  /** Its author is someone the person blocked. */
  hidden: boolean;
  onActions: (message: Message) => void;
  /** Set on the plan card the agent is moving along: the thread's fresh checklist. */
  planText?: string;
  planLive?: boolean;
  onOpenPlan?: () => void;
  onLink: (href: string) => void;
  onOpenArtifact: (artifactId: string, version?: number) => void;
  onEdit?: (messageId: string, body: string) => void;
  onInterrupt?: () => Promise<unknown>;
  onChoose: (messageId: string, card: number, label: string) => void;
  /** Marked for a moment: the waiting-cards button just brought it into view. */
  flash?: boolean;
  children?: ReactNode;
}) {
  const styles = useStyles();
  const agent = message.authorKind === "agent";
  const choose = useCallback((label: string, card: number) => onChoose(message.id, card, label), [onChoose, message.id]);
  const checklist = agent ? planChecklist(message.body) : null;
  if (checklist !== null) return <PlanCard text={planText ?? checklist} live={planLive ?? false} />;
  const update = agent ? parsePlanUpdate(message.body) : null;
  if (update) return <PlanUpdateNote update={update} onOpenPlan={onOpenPlan} />;
  // Always wrapped, so a mark for a moment does not draw the message anew.
  return (
    <View style={flash ? styles.flash : styles.still}>
    <MessageView
      message={message}
      me={me}
      names={names}
      reactions={reactions}
      artifacts={artifacts}
      onLink={onLink}
      onOpenArtifact={onOpenArtifact}
      onEdit={onEdit && ((body) => onEdit(message.id, body))}
      onInterrupt={onInterrupt}
      decision={agent ? { answers, onChoose: choose } : undefined}
      hidden={hidden}
      onLongPress={() => onActions(message)}
    >
      {children}
    </MessageView>
    </View>
  );
});

/**
 * The cards still waiting for people (waitingMessages) and which of them are out of view: a button
 * over the end of the list scrolls to the oldest one out of view and marks it for a moment.
 */
function useWaitingCards(
  messages: Message[],
  answers: ReadonlyMap<string, readonly (DecisionAnswer | undefined)[]>,
  data: Message[],
  list: RefObject<FlatList<Message> | null>,
) {
  const ids = useMemo(() => waitingMessages(messages, answers), [messages, answers]);
  const key = ids.join(" ");
  // What the list shows, kept out of state: it changes on every scroll.
  const inView = useRef(new Map<string, number>());
  const [hidden, setHidden] = useState<{ ids: string[]; below: boolean }>({ ids: [], below: false });
  const [flash, setFlash] = useState<string | null>(null);
  const update = useLatest(() => {
    const out = ids.filter((id) => !inView.current.has(id));
    // Inverted: a lower index is nearer the newest message, so below what is in view.
    const first = out[0] ? data.findIndex((m) => m.id === out[0]) : -1;
    const shown = [...inView.current.values()];
    const below = first >= 0 && shown.length > 0 && first < Math.min(...shown);
    setHidden((was) => (was.below === below && was.ids.join(" ") === out.join(" ") ? was : { ids: out, below }));
  });
  // Measured again when the waiting cards change (`update` is the same function throughout).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => update(), [key]);
  const onViewableItemsChanged = useLatest(({ viewableItems }: { viewableItems: { item: Message; index?: number | null }[] }) => {
    inView.current = new Map(viewableItems.flatMap((v) => (v.index == null ? [] : [[v.item.id, v.index] as const])));
    update();
  });
  const jump = useLatest(() => {
    const id = hidden.ids[0];
    const index = id ? data.findIndex((m) => m.id === id) : -1;
    if (index < 0) return;
    void Haptics.selectionAsync().catch(() => {});
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
    setFlash(id!);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 1600);
  });
  // A row not drawn yet has no place to scroll to: go near it, then to it once it is drawn.
  const onScrollToIndexFailed = useLatest((info: { index: number; averageItemLength: number }) => {
    list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
    setTimeout(() => list.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: true }), 300);
  });
  return { hidden: hidden.ids, below: hidden.below, count: ids.length, flash, jump, onViewableItemsChanged, onScrollToIndexFailed };
}

/**
 * The answers to the conversation's decision cards and the picks it leaves out (decisionState). A
 * message whose cards' answers did not change keeps the same array, so its row does not redraw.
 */
function useDecisions(messages: Message[]) {
  const previous = useRef(new Map<string, (DecisionAnswer | undefined)[]>());
  return useMemo(() => {
    const state = decisionState(messages);
    for (const [id, answers] of state.answers) {
      const before = previous.current.get(id);
      if (before && before.length === answers.length && before.every((a, i) => a === answers[i])) state.answers.set(id, before);
    }
    previous.current = state.answers;
    return state;
  }, [messages]);
}

/** A function that stays the same across renders and always calls the latest `fn`. */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

/** How much of a row has to be on screen to count as seen. */
const VIEWABLE = { itemVisiblePercentThreshold: 30 };

/** How far from the newest message (in px) the reader has to be before the "jump to latest" button shows. */
const AWAY = 400;

/** Within this distance (in px) of the newest message, the list keeps following new ones. */
const FOLLOW = 80;

/** How many screens of messages the list keeps drawn, the one in view included (FlatList's default is 21). */
const WINDOW = 9;

/** Messages drawn first (FlatList's default is 10), then per step (default 10): a long agent message is a lot of markdown. */
const FIRST = 6;
const BATCH = 3;

const NO_MESSAGES: Message[] = [];
const NO_PAGE = async () => ({ messages: [], hasEarlier: false });
const NO_OUTLINE = async () => ({ entries: [], lastSeq: 0 });
const NO_SEARCH = async () => ({ hits: [], truncated: false, lastSeq: 0 });

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    archived: { color: colors.muted, fontSize: 14, lineHeight: 20, textAlign: "center", paddingHorizontal: 20, paddingVertical: 14 },
    list: { paddingHorizontal: 16, paddingVertical: 16, gap: 22, flexGrow: 1 },
    // Inverted lists flip their children; flip the empty state back.
    floating: { position: "absolute", bottom: 12, left: 16, right: 16, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 },
    waiting: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      height: 38,
      paddingHorizontal: 14,
      borderRadius: 19,
      borderWidth: 1,
      borderColor: colors.warnLine,
      backgroundColor: colors.warnSoft,
    },
    waitingText: { color: colors.warn, fontSize: 14, fontWeight: "600" },
    flash: { borderRadius: 16, borderWidth: 2, borderColor: colors.warn, padding: 4, margin: -6 },
    still: { borderWidth: 2, borderColor: "transparent", padding: 4, margin: -6 },
    toEnd: {
      width: 38,
      height: 38,
      borderRadius: 19,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.raised,
      alignItems: "center",
      justifyContent: "center",
    },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", transform: [{ scaleY: -1 }] },
    // Flipped back like the empty state; the placeholder sits where the newest messages will.
    loading: { flex: 1, justifyContent: "flex-end", overflow: "hidden", transform: [{ scaleY: -1 }] },
    earlier: { alignItems: "center", paddingVertical: 8 },
  }),
);

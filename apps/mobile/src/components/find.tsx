// Finding things in one conversation on the phone, as on the web: a thin strip at the right edge
// marks people's messages (a press and drag previews one, letting go goes there), and search inside
// the conversation from a magnifier over its top corner. Both reach messages not loaded yet through
// the server; the matching message is marked, as the phone's text cannot be painted over.

import { useT } from "@myrel/i18n/react";
import {
  type ConversationOutline,
  type ConversationSearch,
  type FindableMessage,
  mergeOutline,
  mergeSearch,
  type OutlineEntry,
  railEntries,
  railFit,
  SEARCH_MAX,
  SEARCH_MIN,
} from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react-native";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { makeStyles, radius, useColors } from "../theme";
import type { Names } from "./message";

/** One conversation for the strip and search: what is held, and how to reach what is not. */
export type FindSource = {
  /** The conversation's identity; what was found resets when it changes. */
  key: string;
  /** Its messages held on this device, oldest first. */
  messages: FindableMessage[];
  /** Older messages are left on the server. */
  hasEarlier: boolean;
  /** Fetches the messages from `sinceSeq` up to `beforeSeq` (undefined: the newest), a page at most. */
  loadPage: (beforeSeq: number | undefined, sinceSeq: number) => Promise<{ messages: Array<{ seq: number }>; hasEarlier: boolean }>;
  outline: () => Promise<ConversationOutline>;
  search: (query: string) => Promise<ConversationSearch>;
  me: string;
  names: Names;
};

/** How long a message the strip went to stays marked. */
const MARK = 1600;
/** How long (ms) after a conversation opens its outline is fetched. */
const OUTLINE_DELAY = 800;
/** How long after scrolling stops the strip stays in view. */
const IDLE = 1400;

/**
 * The strip and search of a conversation. `scrollTo` brings a held message into view (false: the list
 * does not hold it yet); it is tried again as the list changes (`drawn`) until it does.
 */
export function useConversationFind(source: FindSource, scrollTo: (id: string) => boolean, drawn: unknown) {
  const { key, messages, hasEarlier } = source;
  const src = useRef(source);
  src.current = source;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 200);
    return () => clearTimeout(id);
  }, [text]);
  const searching = open && query.length >= SEARCH_MIN;
  // One request per conversation for the strip and one per search, never one per message. The outline
  // reads the whole conversation on the server, so it is asked for a moment after the conversation opens
  // rather than alongside its messages.
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!hasEarlier) return;
    const id = setTimeout(() => setSettled(key), OUTLINE_DELAY);
    return () => clearTimeout(id);
  }, [key, hasEarlier]);
  const outline = useQuery({
    queryKey: ["conversation-outline", key],
    queryFn: () => src.current.outline(),
    enabled: hasEarlier && settled === key,
    staleTime: 30_000,
  });
  const server = useQuery({
    queryKey: ["conversation-search", key, query],
    queryFn: () => src.current.search(query),
    enabled: searching && hasEarlier,
    staleTime: 30_000,
  });
  const entries = useMemo(() => mergeOutline(messages, hasEarlier ? outline.data : null), [messages, hasEarlier, outline.data]);
  const hits = useMemo(
    () => (searching ? mergeSearch(messages, query, hasEarlier ? server.data : null) : []),
    [searching, messages, query, hasEarlier, server.data],
  );

  // The message to bring into view once the list holds it, and the one marked for now.
  const pending = useRef<string | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const unmark = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback(() => {
    const id = pending.current;
    if (id && scrollTo(id)) pending.current = null;
  }, [scrollTo]);
  useEffect(settle, [drawn, settle]);
  const [loading, setLoading] = useState(false);
  const jump = useCallback(
    async (id: string, seq: number, hold: boolean) => {
      const s = src.current;
      if (!s.messages.some((m) => m.id === id)) {
        setLoading(true);
        try {
          let before = s.messages[0]?.seq;
          // A page at most per request: far back takes a few.
          for (let n = 0; n < 50; n++) {
            const page = await s.loadPage(before, seq);
            const first = page.messages[0];
            if (!first || first.seq <= seq || !page.hasEarlier) break;
            before = first.seq;
          }
        } catch {
          return;
        } finally {
          setLoading(false);
        }
      }
      pending.current = id;
      clearTimeout(unmark.current);
      setMarked(id);
      if (!hold) unmark.current = setTimeout(() => setMarked((m) => (m === id ? null : m)), MARK);
      settle();
    },
    [settle],
  );
  useEffect(() => () => clearTimeout(unmark.current), []);

  // The match in view: a new search starts at the newest; older goes up, newer down, round the ends.
  const [cursor, setCursor] = useState<string | null>(null);
  useEffect(() => setCursor(null), [query, key]);
  const at = cursor ? hits.findIndex((h) => h.id === cursor) : -1;
  const go = useCallback(
    (step: -1 | 1) => {
      if (!hits.length) return;
      const from = at < 0 ? (step < 0 ? hits.length : -1) : at;
      const hit = hits[(from + step + hits.length) % hits.length]!;
      setCursor(hit.id);
      void jump(hit.id, hit.seq, true);
    },
    [hits, at, jump],
  );
  // The newest match is shown as soon as a search finds it.
  const first = hits.at(-1);
  useEffect(() => {
    if (searching && cursor === null && first) {
      setCursor(first.id);
      void jump(first.id, first.seq, true);
    }
    // Only when a search's results first come in, not as they change after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, cursor, first?.id]);
  const close = useCallback(() => {
    setOpen(false);
    setText("");
    setQuery("");
    setMarked(null);
  }, []);

  const truncated = !!server.data?.truncated;
  return {
    open,
    setOpen,
    text,
    setText,
    searching,
    pendingSearch: searching && hasEarlier && server.isFetching,
    hits,
    index: at < 0 ? 0 : hits.length - at,
    truncated,
    go,
    close,
    entries,
    /** The server left out people's messages older than what it sent. */
    olderOnServer: hasEarlier && !!outline.data?.older,
    held: (id: string) => messages.some((m) => m.id === id),
    jumpTo: (entry: OutlineEntry) => void jump(entry.id, entry.seq, false),
    marked,
    loading,
  };
}

export type ConversationFindState = ReturnType<typeof useConversationFind>;

/** In place of the composer while searching: the search box, how many it found, older and newer. */
export function FindBar({ find }: { find: ConversationFindState }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const total = find.hits.length;
  const counter = !find.searching
    ? ""
    : total
      ? t("find.count", { index: find.index, total: find.truncated ? t("find.more", { total }) : total })
      : find.pendingSearch
        ? t("find.searching")
        : t("find.none");
  return (
    <View style={styles.bar}>
      <Search size={16} color={colors.subtle} />
      <TextInput
        value={find.text}
        onChangeText={find.setText}
        placeholder={t("find.placeholder")}
        placeholderTextColor={colors.subtle}
        maxLength={SEARCH_MAX}
        autoFocus
        autoCorrect={false}
        returnKeyType="search"
        // The keyboard's search key goes to the next older match, as Enter does on the web.
        submitBehavior="submit"
        onSubmitEditing={() => find.go(-1)}
        style={styles.input}
        accessibilityLabel={t("find.label")}
      />
      {find.loading ? <ActivityIndicator size="small" color={colors.subtle} /> : null}
      <Text style={styles.counter} accessibilityLiveRegion="polite">
        {counter}
      </Text>
      <BarButton label={t("find.olderMatch")} disabled={!total} onPress={() => find.go(-1)}>
        <ChevronUp size={20} color={total ? colors.fg : colors.subtle} />
      </BarButton>
      <BarButton label={t("find.newerMatch")} disabled={!total} onPress={() => find.go(1)}>
        <ChevronDown size={20} color={total ? colors.fg : colors.subtle} />
      </BarButton>
      <BarButton label={t("find.closeSearch")} onPress={find.close}>
        <X size={18} color={colors.muted} />
      </BarButton>
    </View>
  );
}

function BarButton({ label, disabled, onPress, children }: { label: string; disabled?: boolean; onPress: () => void; children: ReactNode }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.barButton, pressed && { backgroundColor: colors.hover }]}
    >
      {children}
    </Pressable>
  );
}

/** The magnifier over the conversation's top corner that opens its search. */
export function FindButton({ find }: { find: ConversationFindState }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  if (find.open) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("find.label")}
      onPress={() => find.setOpen(true)}
      hitSlop={6}
      style={({ pressed }) => [styles.open, pressed && { backgroundColor: colors.hover }]}
    >
      <Search size={16} color={colors.muted} />
    </Pressable>
  );
}

/** Tells the strip whether its list is being scrolled (FindRail shows only then). */
export type Scrolling = { onScroll: () => void; listen: { current: ((scrolling: boolean) => void) | null } };

/**
 * Whether the list is being scrolled, for the strip that shows only then. Kept out of the
 * conversation's own state: starting and stopping a scroll redraws the strip, not the whole list.
 */
export function useScrolling(): Scrolling {
  const listen = useRef<((scrolling: boolean) => void) | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onScroll = useCallback(() => {
    listen.current?.(true);
    clearTimeout(idle.current);
    idle.current = setTimeout(() => listen.current?.(false), IDLE);
  }, []);
  useEffect(() => () => clearTimeout(idle.current), []);
  return useMemo(() => ({ onScroll, listen }), [onScroll]);
}

/**
 * The strip at the right edge of the list: a line per person's message, oldest at the top, shown while
 * the list scrolls or the strip is held. It covers recent messages only (railEntries), as many as can
 * be told apart; a mark at its top says older ones were left out. Pressing and dragging previews the
 * message under the finger; letting go goes there (loading it first if it is not held).
 */
export function FindRail({ find, scrolling: scroll, me, names }: { find: ConversationFindState; scrolling: Scrolling; me: string; names: Names }) {
  const [scrolling, setScrolling] = useState(false);
  useEffect(() => {
    scroll.listen.current = setScrolling;
    return () => {
      scroll.listen.current = null;
    };
  }, [scroll]);
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const [height, setHeight] = useState(0);
  const { entries, older } = useMemo(() => {
    const recent = railEntries(find.entries, Date.now(), railFit(height));
    return { entries: recent.entries, older: recent.older || find.olderOnServer };
  }, [find.entries, height, find.olderOnServer]);
  const [hover, setHover] = useState<number | null>(null);
  // The strip's top on the page: a touch's own position is relative to the line under the finger.
  const rail = useRef<ComponentRef<typeof View>>(null);
  const top = useRef(0);
  const measure = () => rail.current?.measure((_x, _y, _w, _h, _px, pageY) => (top.current = pageY ?? 0));
  const found = useMemo(() => {
    if (!find.hits.length) return new Set<string>();
    // A match belongs to the person's message it follows.
    const out = new Set<string>();
    let e = 0;
    for (const h of find.hits) {
      while (e + 1 < entries.length && entries[e + 1]!.seq <= h.seq) e++;
      if (entries[e] && entries[e]!.seq <= h.seq) out.add(entries[e]!.id);
    }
    return out;
  }, [find.hits, entries]);
  const n = entries.length;
  // At most a line every 3px; more messages share one (railFit keeps them further apart).
  const lines = Math.max(1, Math.min(n, Math.floor(height / 3)));
  const ticks = useMemo(() => {
    const out: { y: number; own: boolean; found: boolean; index: number }[] = [];
    for (let line = 0; line < lines; line++) {
      const from = Math.floor((line * n) / lines);
      const to = Math.max(from + 1, Math.floor(((line + 1) * n) / lines));
      const group = entries.slice(from, to);
      out.push({
        y: lines === 1 ? 0 : (line / (lines - 1)) * height,
        own: group.some((e) => e.authorId === me),
        found: group.some((e) => found.has(e.id)),
        index: from,
      });
    }
    return out;
  }, [entries, lines, n, height, me, found]);

  const pick = useRef<(y: number) => number>(() => 0);
  pick.current = (y) => Math.max(0, Math.min(n - 1, Math.round((Math.max(0, Math.min(height, y)) / Math.max(1, height)) * (n - 1))));
  const last = useRef<number | null>(null);
  const move = useRef<(y: number) => void>(() => {});
  move.current = (y) => {
    const i = pick.current(y);
    if (i !== last.current) void Haptics.selectionAsync().catch(() => {});
    last.current = i;
    setHover(i);
  };
  const release = useRef<() => void>(() => {});
  release.current = () => {
    const entry = last.current !== null ? entries[last.current] : undefined;
    last.current = null;
    setHover(null);
    if (entry) find.jumpTo(entry);
  };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        // The list under it does not take the drag over.
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => move.current(e.nativeEvent.pageY - top.current - PAD),
        onPanResponderMove: (e) => move.current(e.nativeEvent.pageY - top.current - PAD),
        onPanResponderRelease: () => release.current(),
        onPanResponderTerminate: () => {
          last.current = null;
          setHover(null);
        },
      }),
    [],
  );
  if (n < 2) return null;
  const visible = scrolling || hover !== null || find.searching;
  const shown = hover !== null ? entries[hover] : undefined;
  const y = hover !== null ? (n === 1 ? 0 : (hover / (n - 1)) * height) : 0;
  return (
    <View style={styles.railFrame} pointerEvents="box-none">
      <View
        ref={rail}
        {...responder.panHandlers}
        // Hidden, it leaves the list's edge to the list; it is taken hold of once it shows.
        pointerEvents={visible ? "auto" : "none"}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={t("find.rail")}
        onAccessibilityAction={(e) => {
          const i = Math.max(0, Math.min(n - 1, (hover ?? n - 1) + (e.nativeEvent.actionName === "increment" ? 1 : -1)));
          find.jumpTo(entries[i]!);
        }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        style={[styles.rail, { opacity: visible ? 1 : 0 }]}
        onLayout={(e) => {
          setHeight(Math.max(0, e.nativeEvent.layout.height - PAD * 2));
          measure();
        }}
      >
        {older && (
          <View pointerEvents="none" style={styles.older} accessibilityLabel={t("find.railOlder")}>
            <ChevronUp size={11} strokeWidth={2.5} color={colors.subtle} />
          </View>
        )}
        {ticks.map((tick) => (
          <View
            key={tick.index}
            pointerEvents="none"
            style={[
              styles.tick,
              {
                top: PAD + tick.y - 1,
                backgroundColor: hover !== null && tick.index === hover ? colors.accent : tick.own ? colors.body : colors.edge,
              },
            ]}
          >
            {tick.found && <View style={styles.dot} />}
          </View>
        ))}
      </View>
      {shown && (
        <View style={[styles.preview, { top: Math.max(0, Math.min(height - 40, y)) }]} pointerEvents="none">
          <Text style={styles.previewMeta} numberOfLines={1}>
            {shown.authorId === me ? t("find.you") : (names[shown.authorId] ?? "")}
          </Text>
          <Text style={styles.previewText} numberOfLines={3}>
            {shown.text}
          </Text>
          {shown.reply ? (
            <Text style={styles.previewReply} numberOfLines={2}>
              {shown.reply}
            </Text>
          ) : null}
          {!find.held(shown.id) && <Text style={styles.previewMeta}>{t("find.loadOnRelease")}</Text>}
        </View>
      )}
    </View>
  );
}

/** Room above the first line and under the last, so they can be pressed. */
const PAD = 10;

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    bar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      marginHorizontal: 12,
      marginTop: 6,
      paddingLeft: 12,
      paddingRight: 4,
      minHeight: 46,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.raised,
    },
    input: { flex: 1, color: colors.fg, fontSize: 16, paddingVertical: 10, paddingHorizontal: 6 },
    counter: { color: colors.subtle, fontSize: 13, fontVariant: ["tabular-nums"], marginHorizontal: 4 },
    barButton: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
    open: {
      position: "absolute",
      top: 8,
      right: 10,
      width: 34,
      height: 34,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
      alignItems: "center",
      justifyContent: "center",
      opacity: 0.9,
    },
    railFrame: { position: "absolute", top: 52, bottom: 64, right: 0, left: 0 },
    rail: { position: "absolute", top: 0, bottom: 0, right: 0, width: 26 },
    tick: { position: "absolute", right: 4, width: 10, height: 2, borderRadius: 1 },
    older: { position: "absolute", top: -6, right: 3 },
    dot: { position: "absolute", left: -6, top: -1.5, width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.warn },
    preview: {
      position: "absolute",
      right: 34,
      width: 240,
      maxWidth: "80%",
      gap: 3,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.card,
    },
    previewMeta: { color: colors.subtle, fontSize: 12 },
    previewText: { color: colors.fg, fontSize: 14, fontWeight: "600", lineHeight: 19 },
    previewReply: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  }),
);

import { useT } from "@myrel/i18n/react";
import {
  type ConversationOutline,
  type ConversationSearch,
  type FindableMessage,
  findMatches,
  mergeOutline,
  mergeSearch,
  type OutlineEntry,
  railEntries,
  railFit,
  SEARCH_MAX,
  SEARCH_MIN,
  type SearchHit,
} from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, LoaderCircle, Search, X } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFormat } from "../../lib/format";
import { cn } from "../../lib/ui";
import type { HistoryWindow } from "./history";
import type { Names } from "./message";

/** The attribute on the element around each drawn message, which the strip and search scroll to. */
export const MESSAGE_ATTR = "data-mid";

/** One conversation for the strip and search: what is held, and how to reach what is not. */
export type FindSource = {
  /** The conversation's identity; what was found resets when it changes. */
  key: string;
  /** Its messages held on this device, oldest first. */
  messages: FindableMessage[];
  /** Older messages are left on the server. */
  hasEarlier: boolean;
  history: HistoryWindow;
  /** Fetches the messages from `sinceSeq` up to `beforeSeq` (undefined: the newest), a page at most. */
  loadPage: (beforeSeq: number | undefined, sinceSeq: number) => Promise<{ messages: Array<{ seq: number }>; hasEarlier: boolean }>;
  /** The strip from the server, for a conversation not all held. */
  outline: () => Promise<ConversationOutline>;
  /** Search on the server, for a conversation not all held. */
  search: (query: string) => Promise<ConversationSearch>;
  me: string;
  names: Names;
};

const HIGHLIGHT = "myrel-find";
const HIGHLIGHT_CURRENT = "myrel-find-current";
/** Classes a message wears for a moment after a jump brought it into view. */
const FLASH = ["ring-2", "ring-accent", "ring-offset-4", "ring-offset-ground", "rounded-xl"];
/** Height (px) each point of the strip takes at most, and the least before points share a line. */
const TICK_GAP = 13;
const MIN_GAP = 3;
/** Height (px) of the scroll area the strip leaves free above and below it. */
const RAIL_MARGIN = 112;
/** Where in the scroll area (share of its height from the top) the message being read is taken. */
const READING_LINE = 0.4;

type Cursor = { id: string; occ: number | "last" };
/** A message (or a match in it) to scroll to once drawn; `smooth` only for a short move within what is drawn. */
type Pending = { id: string; occ?: number | "last"; smooth?: boolean };

/** Runs `fn` once the page is idle (soon after at the latest); returns a cancel. */
function whenIdle(fn: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(fn, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(fn, 500);
  return () => clearTimeout(id);
}

const canHighlight = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

/**
 * How matches look. The rules are on the page only while a search marks something: with a
 * ::highlight rule in a stylesheet the browser works out the marks' style for every element each
 * time it restyles, which made every conversation slower to draw.
 */
const HIGHLIGHT_CSS = `::highlight(${HIGHLIGHT}) {
  background-color: color-mix(in srgb, var(--color-warn) 30%, transparent);
  color: var(--color-fg);
}
::highlight(${HIGHLIGHT_CURRENT}) {
  background-color: var(--color-warn);
  color: var(--color-ground);
}`;
let marking = 0;
let markStyle: HTMLStyleElement | null = null;

/** Counts a conversation starting (+1) or stopping (-1) to mark matches; the rules stay while any does. */
function marks(delta: 1 | -1) {
  marking = Math.max(0, marking + delta);
  if (marking > 0 && !markStyle) {
    markStyle = document.createElement("style");
    markStyle.textContent = HIGHLIGHT_CSS;
    document.head.append(markStyle);
  } else if (marking === 0 && markStyle) {
    markStyle.remove();
    markStyle = null;
  }
}

/** Conversations on screen, the one used last at the end: Ctrl/Cmd+F opens its search. */
const finders: { scope: HTMLElement; input: () => HTMLInputElement | null; open: () => void }[] = [];

function onFindKey(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
  const finder = finders.at(-1);
  if (!finder) return;
  // A second press in the search box is the browser's own find.
  if (finders.some((f) => f.input() === document.activeElement)) return;
  // A dialog over the conversation keeps the browser's find.
  if (document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]')) return;
  e.preventDefault();
  finder.open();
}

/**
 * The strip beside a conversation and search inside it (Ctrl/Cmd+F), drawn over its scroll area.
 * The strip marks people's messages, the viewer's own stronger; hovering one shows its start and
 * the reply's, a click or a press-and-drag goes there. Both reach messages not loaded yet: the
 * server outlines and searches the whole conversation, and a jump loads down to the message and
 * draws a stretch around it.
 */
export function ConversationFind({ source, scroller, liftOnPhone = false }: { source: FindSource; scroller: RefObject<HTMLDivElement | null>; liftOnPhone?: boolean }) {
  const t = useT();
  const src = useRef(source);
  src.current = source;
  const { key, messages, hasEarlier } = source;

  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<Pending | null>(null);
  const ranges = useRef(new Map<string, Range[]>());
  const input = useRef<HTMLInputElement>(null);

  // Typing settles for a moment before the search runs.
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 200);
    return () => clearTimeout(id);
  }, [text]);
  // Another conversation starts with nothing found.
  useEffect(() => {
    setOpen(false);
    setText("");
    setQuery("");
    setCursor(null);
    pending.current = null;
  }, [key]);

  const searching = open && query.length >= SEARCH_MIN;
  const server = useQuery({
    queryKey: ["conversation-search", key, query],
    queryFn: () => src.current.search(query),
    enabled: searching && hasEarlier,
    staleTime: 30_000,
  });
  const hits: SearchHit[] = useMemo(
    () => (searching ? mergeSearch(messages, query, hasEarlier ? server.data : null) : []),
    [searching, messages, query, hasEarlier, server.data],
  );
  // The outline reads the whole conversation on the server: asked for once the conversation is drawn
  // and the page is idle, so it does not hold up the messages being opened.
  const [idle, setIdle] = useState<string | null>(null);
  useEffect(() => {
    if (!hasEarlier) return;
    return whenIdle(() => setIdle(key));
  }, [key, hasEarlier]);
  const outlineQuery = useQuery({
    queryKey: ["conversation-outline", key],
    queryFn: () => src.current.outline(),
    enabled: hasEarlier && idle === key,
    staleTime: 60_000,
  });
  const entries = useMemo(() => mergeOutline(messages, hasEarlier ? outlineQuery.data : null), [messages, hasEarlier, outlineQuery.data]);

  /** Scrolls the scroll area by `delta` px: smoothly when near, at once when far. */
  // A jump goes at once: pages drawn above or below it right after would cut a smooth scroll short.
  const scrollBy = useCallback(
    (delta: number, smooth = false) => {
      const el = scroller.current;
      if (!el) return;
      const far = Math.abs(delta) > el.clientHeight * 1.5;
      el.scrollTo({ top: el.scrollTop + delta, behavior: smooth && !far ? "smooth" : "auto" });
    },
    [scroller],
  );

  const messageEl = useCallback(
    (id: string) => scroller.current?.querySelector<HTMLElement>(`[${MESSAGE_ATTR}="${CSS.escape(id)}"]`) ?? null,
    [scroller],
  );

  /** Marks every match drawn, the current one apart. */
  const painted = useRef(false);
  const paint = useCallback(() => {
    if (!canHighlight()) return;
    if (!searching || !hits.length) {
      // Runs after every draw: with nothing marked there is nothing to clear.
      if (!painted.current) return;
      painted.current = false;
      marks(-1);
      ranges.current = new Map();
      CSS.highlights.delete(HIGHLIGHT);
      CSS.highlights.delete(HIGHLIGHT_CURRENT);
      return;
    }
    if (!painted.current) marks(1);
    painted.current = true;
    ranges.current = new Map();
    const all: Range[] = [];
    for (const hit of hits) {
      const el = messageEl(hit.id);
      if (!el) continue;
      const found: Range[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        for (const [start, end] of findMatches(node.data, query)) {
          const range = new Range();
          range.setStart(node, start);
          range.setEnd(node, end);
          found.push(range);
        }
      }
      if (found.length) ranges.current.set(hit.id, found);
      all.push(...found);
    }
    const current = cursor && ranges.current.get(cursor.id);
    const index = current ? (cursor.occ === "last" ? current.length - 1 : Math.min(cursor.occ, current.length - 1)) : -1;
    const mark = current?.[index];
    CSS.highlights.set(HIGHLIGHT, new Highlight(...all.filter((r) => r !== mark)));
    if (mark) {
      const h = new Highlight(mark);
      h.priority = 1;
      CSS.highlights.set(HIGHLIGHT_CURRENT, h);
    } else CSS.highlights.delete(HIGHLIGHT_CURRENT);
  }, [searching, hits, query, cursor, messageEl]);

  /** Scrolls to a message (or a match in it) asked for, once it is drawn. */
  const settle = useCallback(() => {
    const want = pending.current;
    const el = scroller.current;
    if (!want || !el) return;
    const target = messageEl(want.id);
    if (!target) return;
    pending.current = null;
    const box = el.getBoundingClientRect();
    const list = want.occ !== undefined ? ranges.current.get(want.id) : undefined;
    if (list?.length) {
      const range = list[want.occ === "last" ? list.length - 1 : Math.min(want.occ as number, list.length - 1)]!;
      const r = range.getBoundingClientRect();
      scrollBy(r.top - box.top - box.height * READING_LINE, want.smooth);
      return;
    }
    const r = target.getBoundingClientRect();
    scrollBy(r.top - box.top - (r.height > box.height * 0.6 ? 24 : (box.height - r.height) * READING_LINE));
    target.classList.add(...FLASH);
    setTimeout(() => target.classList.remove(...FLASH), 1600);
  }, [scroller, messageEl, scrollBy]);

  // After each draw: marks and any scroll still owed (a message drawn only now).
  useLayoutEffect(() => {
    paint();
    settle();
  });
  // Messages drawn later (a page below a jump, a message that grew) get their marks too.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !searching) return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        paint();
        settle();
      });
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, searching, paint, settle]);
  useEffect(
    () => () => {
      if (!canHighlight() || !painted.current) return;
      painted.current = false;
      marks(-1);
      CSS.highlights.delete(HIGHLIGHT);
      CSS.highlights.delete(HIGHLIGHT_CURRENT);
    },
    [],
  );

  /** Brings a message into view: loads it (and everything down to what is held) first when needed. */
  const jump = useCallback(
    async (id: string, seq: number, occ?: number | "last") => {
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
      pending.current = { id, occ };
      s.history.focus(id);
      settle();
    },
    [settle],
  );

  // A new search starts at the newest match.
  useEffect(() => {
    setCursor(null);
  }, [query]);
  useEffect(() => {
    if (cursor && hits.some((h) => h.id === cursor.id)) return;
    const newest = hits.at(-1);
    if (!newest) {
      if (cursor) setCursor(null);
      return;
    }
    setCursor({ id: newest.id, occ: "last" });
    // A match that went away (an edit) moves the cursor without scrolling; a new search goes there.
    if (!cursor) void jump(newest.id, newest.seq, "last");
  }, [hits, cursor, jump]);

  const step = useCallback(
    (dir: -1 | 1) => {
      if (!cursor || !hits.length) return;
      const at = hits.findIndex((h) => h.id === cursor.id);
      const count = ranges.current.get(cursor.id)?.length ?? 1;
      const occ = cursor.occ === "last" ? count - 1 : cursor.occ;
      let next: Cursor;
      if (dir < 0 && occ > 0) next = { id: cursor.id, occ: occ - 1 };
      else if (dir > 0 && occ + 1 < count) next = { id: cursor.id, occ: occ + 1 };
      else {
        const hit = hits[(at + dir + hits.length) % hits.length]!;
        next = { id: hit.id, occ: dir < 0 ? "last" : 0 };
      }
      setCursor(next);
      const hit = hits.find((h) => h.id === next.id)!;
      if (src.current.history.drawn(next.id) && messageEl(next.id)) {
        pending.current = { id: next.id, occ: next.occ, smooth: true };
      } else void jump(hit.id, hit.seq, next.occ);
    },
    [cursor, hits, jump, messageEl],
  );

  const openFind = useCallback(() => {
    setOpen(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }, []);
  const closeFind = useCallback(() => {
    setOpen(false);
    setText("");
    setQuery("");
  }, []);

  // Ctrl/Cmd+F opens the search of the conversation used last.
  useEffect(() => {
    const scope = scroller.current?.parentElement?.parentElement;
    if (!scope) return;
    const finder = { scope, input: () => input.current, open: openFind };
    finders.push(finder);
    if (finders.length === 1) window.addEventListener("keydown", onFindKey);
    const use = () => {
      const i = finders.indexOf(finder);
      if (i >= 0 && i < finders.length - 1) finders.push(...finders.splice(i, 1));
    };
    scope.addEventListener("pointerdown", use);
    scope.addEventListener("focusin", use);
    return () => {
      scope.removeEventListener("pointerdown", use);
      scope.removeEventListener("focusin", use);
      finders.splice(finders.indexOf(finder), 1);
      if (!finders.length) window.removeEventListener("keydown", onFindKey);
    };
  }, [scroller, openFind]);

  const at = cursor ? hits.findIndex((h) => h.id === cursor.id) : -1;
  const total = hits.length;
  const counter = !searching
    ? ""
    : total
      ? t("find.count", { index: at < 0 ? 1 : total - at, total: server.data?.truncated ? t("find.more", { total }) : total })
      : server.isFetching
        ? ""
        : t("find.none");

  return (
    <>
      {open && (
        <div
          role="search"
          className="absolute right-3 top-3 z-20 flex items-center gap-1 rounded-xl border border-edge bg-menu py-1 pl-2.5 pr-1 shadow-lg"
        >
          <Search size={14} className="flex-none text-subtle" aria-hidden="true" />
          <input
            ref={input}
            value={text}
            maxLength={SEARCH_MAX}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // Typed and Enter at once: search now instead of after the pause.
                if (text.trim() !== query) setQuery(text.trim());
                else step(e.shiftKey ? 1 : -1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeFind();
              }
            }}
            placeholder={t("find.placeholder")}
            aria-label={t("find.label")}
            className="w-40 min-w-0 bg-transparent py-1 text-[13px] text-fg outline-none placeholder:text-subtle sm:w-52"
          />
          <span className="min-w-12 whitespace-nowrap text-right text-xs tabular-nums text-subtle" aria-live="polite">
            {(server.isFetching || loading) && searching ? (
              <LoaderCircle size={13} className="ml-auto animate-spin" aria-label={t("find.searching")} />
            ) : (
              counter
            )}
          </span>
          <span className="mx-0.5 h-5 w-px bg-line" />
          <FindButton label={t("find.older")} disabled={total === 0} onClick={() => step(-1)}>
            <ChevronUp size={16} aria-hidden="true" />
          </FindButton>
          <FindButton label={t("find.newer")} disabled={total === 0} onClick={() => step(1)}>
            <ChevronDown size={16} aria-hidden="true" />
          </FindButton>
          <FindButton label={t("find.close")} onClick={closeFind}>
            <X size={16} aria-hidden="true" />
          </FindButton>
        </div>
      )}
      {!open && (
        <button
          type="button"
          onClick={openFind}
          aria-label={t("find.label")}
          title={`${t("find.label")} (${isMac() ? "⌘" : "Ctrl+"}F)`}
          className={cn(
            "absolute right-3 top-3 z-20 flex size-8 items-center justify-center rounded-lg border border-transparent text-subtle opacity-60 transition-[opacity,colors] hover:border-line hover:bg-raised hover:text-fg hover:opacity-100 focus-visible:opacity-100",
            // On a phone the conversation starts right under the pane header: the button sits in the header's free corner, not over the messages.
            liftOnPhone && "max-sm:-top-11 max-sm:opacity-100",
          )}
        >
          <Search size={15} aria-hidden="true" />
        </button>
      )}
      {entries.length > 1 && (
        <NavRail
          outline={entries}
          olderOnServer={hasEarlier && !!outlineQuery.data?.older}
          hits={searching ? hits : []}
          me={source.me}
          names={source.names}
          scroller={scroller}
          messages={messages}
          held={(id) => messages.some((m) => m.id === id)}
          onJump={(e) => void jump(e.id, e.seq)}
          onDragTo={(e) => {
            // While dragging only what is held goes along; the rest loads on release.
            if (!src.current.messages.some((m) => m.id === e.id)) return false;
            pending.current = { id: e.id };
            src.current.history.focus(e.id);
            settle();
            return true;
          }}
        />
      )}
    </>
  );
}

function FindButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function isMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/**
 * The strip: one line per person's message, the viewer's own stronger, the one being read
 * brightest. It covers recent messages only (railEntries), as many as can be told apart; a mark at
 * its top says older ones were left out.
 */
function NavRail({
  outline,
  olderOnServer,
  hits,
  me,
  names,
  scroller,
  messages,
  held,
  onJump,
  onDragTo,
}: {
  outline: OutlineEntry[];
  /** The server left out people's messages older than what it sent. */
  olderOnServer: boolean;
  hits: SearchHit[];
  me: string;
  names: Names;
  scroller: RefObject<HTMLDivElement | null>;
  messages: FindableMessage[];
  held: (id: string) => boolean;
  onJump: (entry: OutlineEntry) => void;
  /** Follows a drag; false when the message is not held (it loads on release). */
  onDragTo: (entry: OutlineEntry) => boolean;
}) {
  const t = useT();
  const format = useFormat();
  const rail = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ height: 0, width: 0, gutter: Infinity });
  const [current, setCurrent] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const moved = useRef(false);
  const maxHeight = Math.max(0, size.height - RAIL_MARGIN);
  const { entries, older } = useMemo(() => {
    const recent = railEntries(outline, Date.now(), railFit(maxHeight));
    return { entries: recent.entries, older: recent.older || olderOnServer };
  }, [outline, maxHeight, olderOnServer]);

  // The scroll area's size sets the strip's height. Where the messages leave no room beside them for
  // it (a narrow window, or a column beside a panel), it is thin; where even that would cover them,
  // it shows only while in use.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const content = el.firstElementChild;
    const measure = () => {
      let gutter = Infinity;
      if (content) {
        const box = el.getBoundingClientRect();
        const edge = content.getBoundingClientRect().right - parseFloat(getComputedStyle(content).paddingRight);
        gutter = box.left + el.clientLeft + el.clientWidth - edge;
      }
      const next = { height: el.clientHeight, width: el.clientWidth, gutter };
      // The content is watched for its width, but it also grows with every message drawn.
      setSize((s) => (s.height === next.height && s.width === next.width && s.gutter === next.gutter ? s : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [scroller]);

  // The message being read: the last person's message at or above the reading line.
  const seqOf = useMemo(() => new Map(messages.map((m) => [m.id, m.seq])), [messages]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      const line = el.getBoundingClientRect().top + el.clientHeight * READING_LINE;
      // Messages are drawn top to bottom: the last one starting above the line is found in a few measurements.
      const nodes = el.querySelectorAll<HTMLElement>(`[${MESSAGE_ATTR}]`);
      let lo = 0;
      let hi = nodes.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (nodes[mid]!.getBoundingClientRect().top > line) hi = mid;
        else lo = mid + 1;
      }
      let seq = -1;
      for (let i = lo - 1; i >= 0 && seq < 0; i--) seq = seqOf.get(nodes[i]!.getAttribute(MESSAGE_ATTR)!) ?? -1;
      let id: string | null = null;
      for (const e of entries) {
        if (e.seq > seq) break;
        id = e.id;
      }
      // Reading above the strip's first message: no point is current, the mark at its top lights up.
      setCurrent(id ?? (older && seq >= 0 ? null : (entries[0]?.id ?? null)));
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
      setScrolling(true);
      clearTimeout(idle);
      idle = setTimeout(() => setScrolling(false), 1200);
    };
    // In the next frame, with the layout the browser makes anyway, rather than forcing one now.
    frame = requestAnimationFrame(read);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      clearTimeout(idle);
    };
  }, [scroller, entries, seqOf, older]);

  // The full strip takes 44px from the right edge (right-3, w-8).
  const narrow = size.width > 0 && (size.width < 640 || size.gutter < 44);
  const n = entries.length;
  const railHeight = Math.max(0, Math.min(maxHeight, (n - 1) * TICK_GAP));
  const lines = Math.max(1, Math.min(n, Math.floor(railHeight / MIN_GAP) + 1));
  // Matches per person's message: those from it up to the next one.
  const found = useMemo(() => {
    const out = new Map<string, number>();
    if (!hits.length) return out;
    let h = 0;
    for (let i = 0; i < entries.length; i++) {
      const next = entries[i + 1]?.seq ?? Number.MAX_SAFE_INTEGER;
      let count = 0;
      while (h < hits.length && hits[h]!.seq < next) {
        if (hits[h]!.seq >= entries[i]!.seq) count += hits[h]!.count;
        h++;
      }
      if (count) out.set(entries[i]!.id, count);
    }
    return out;
  }, [entries, hits]);
  const currentIndex = current ? entries.findIndex((e) => e.id === current) : -1;

  const indexAt = (clientY: number) => {
    const box = rail.current?.getBoundingClientRect();
    if (!box || n < 2) return 0;
    const frac = (clientY - box.top - 8) / Math.max(1, box.height - 16);
    return Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
  };
  const lineOf = (i: number) => (lines === n ? i : Math.floor((i * lines) / n));
  const yOf = (line: number) => (lines < 2 ? railHeight / 2 : (line * railHeight) / (lines - 1));

  if (n < 2 || size.height < 160) return null;
  const ticks = Array.from({ length: lines }, (_, line) => {
    const from = lines === n ? line : Math.floor((line * n) / lines);
    const to = lines === n ? line + 1 : Math.max(from + 1, Math.floor(((line + 1) * n) / lines));
    const group = entries.slice(from, to);
    return {
      line,
      first: from,
      mine: group.some((e) => e.authorId === me),
      longest: Math.max(...group.map((e) => e.length)),
      found: group.some((e) => found.has(e.id)),
      current: currentIndex >= from && currentIndex < to,
      hover: hover !== null && hover >= from && hover < to,
    };
  });
  const shown = hover !== null ? entries[hover] : null;
  // The thin strip takes 18px (right-0.5, w-4).
  const covers = size.width < 640 || size.gutter < 18;
  const visible = !narrow || !covers || scrolling || drag;
  const railTop = `calc(50% - ${(railHeight + 16) / 2}px)`;

  return (
    <>
      {older && (
        <span
          role="img"
          aria-label={t("find.railOlder")}
          title={t("find.railOlder")}
          style={{ top: `calc(${railTop} - 14px)` }}
          className={cn(
            "absolute z-10 flex h-3.5 justify-end transition-opacity",
            narrow ? "right-0.5 w-4 pr-1" : "right-3 w-8 pr-1.5",
            visible ? "opacity-100" : "pointer-events-none opacity-0",
            current === null ? "text-fg" : "text-subtle",
          )}
        >
          <ChevronUp size={narrow ? 10 : 12} strokeWidth={2.5} aria-hidden="true" />
        </span>
      )}
      <div
        ref={rail}
        role="slider"
        tabIndex={0}
        aria-label={t("find.rail")}
        aria-orientation="vertical"
        aria-valuemin={1}
        aria-valuemax={n}
        aria-valuenow={(hover ?? Math.max(0, currentIndex)) + 1}
        aria-valuetext={(shown ?? entries[Math.max(0, currentIndex)])?.text}
        style={{ height: railHeight + 16 }}
        className={cn(
          "absolute top-1/2 z-10 -translate-y-1/2 cursor-pointer touch-none select-none rounded-lg outline-none transition-[opacity,background-color] focus-visible:ring-2 focus-visible:ring-accent",
          narrow ? "right-0.5 w-4" : "right-3 w-8 hover:bg-hover/70",
          drag && "bg-hover/80",
          visible ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          e.preventDefault();
          moved.current = false;
          setDrag(true);
          setHover(indexAt(e.clientY));
        }}
        onPointerMove={(e) => {
          const i = indexAt(e.clientY);
          if (!drag) {
            if (e.pointerType === "mouse") setHover(i);
            return;
          }
          if (i === hover) return;
          moved.current = true;
          setHover(i);
          onDragTo(entries[i]!);
        }}
        onPointerUp={() => {
          setDrag(false);
          const entry = hover !== null ? entries[hover] : undefined;
          // A drag already brought held messages along; a click, or a message not held, jumps now.
          if (entry && (!moved.current || !held(entry.id))) onJump(entry);
          if (narrow) setHover(null);
        }}
        onPointerCancel={() => setDrag(false)}
        onPointerLeave={() => {
          if (!drag) setHover(null);
        }}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Home" || e.key === "End") {
            e.preventDefault();
            const base = hover ?? Math.max(0, currentIndex);
            const next =
              e.key === "Home" ? 0 : e.key === "End" ? n - 1 : Math.max(0, Math.min(n - 1, base + (e.key === "ArrowUp" ? -1 : 1)));
            setHover(next);
          } else if (e.key === "Enter" && hover !== null) {
            e.preventDefault();
            onJump(entries[hover]!);
          } else if (e.key === "Escape") setHover(null);
        }}
      >
        {ticks.map((tick) => {
          const width = (narrow ? 5 : 8) + Math.min(narrow ? 6 : 12, Math.round(Math.sqrt(tick.longest) / 1.6));
          return (
            <span
              key={tick.line}
              style={{ top: 8 + yOf(tick.line) - 1, width: tick.current || tick.hover ? width + 5 : width }}
              className={cn(
                "absolute right-1.5 h-0.5 rounded-full transition-[width,background-color]",
                tick.hover ? "bg-accent" : tick.current ? "bg-fg" : tick.mine ? "bg-body/75" : "bg-edge-strong",
              )}
            >
              {tick.found && <span className="absolute -left-2 -top-[3px] size-[5px] rounded-full bg-warn" />}
            </span>
          );
        })}
      </div>
      {shown && hover !== null && (
        <div
          style={{ top: `calc(50% - ${(railHeight + 16) / 2}px + ${8 + yOf(lineOf(hover))}px)` }}
          className={cn(
            "pointer-events-none absolute z-30 w-80 max-w-[calc(100%-4rem)] -translate-y-1/2 rounded-xl border border-edge bg-menu px-3.5 py-2.5 shadow-lg",
            narrow ? "right-6" : "right-12",
          )}
        >
          <div className="mb-0.5 flex justify-between gap-2 text-[11px] text-subtle">
            <span className="truncate">
              {shown.authorId === me ? t("find.you") : (names[shown.authorId] ?? "")} · {format.dateTime(shown.createdAt)}
            </span>
            {found.get(shown.id) ? (
              <span className="flex-none text-accent">{t("find.matches", { count: found.get(shown.id)! })}</span>
            ) : !held(shown.id) && drag ? (
              <span className="flex-none">{t("find.loadOnRelease")}</span>
            ) : null}
          </div>
          <p className="truncate text-[13px] font-medium text-fg">{shown.text}</p>
          {shown.reply && <p className="mt-0.5 line-clamp-3 text-[13px] text-subtle">{shown.reply}</p>}
        </div>
      )}
    </>
  );
}

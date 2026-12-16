import { useT } from "@myrel/i18n/react";
import { ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** Messages drawn when a conversation opens; earlier ones come in pages of this size. */
export const HISTORY_PAGE = 60;

/** How close to the top (in px) the reader scrolls before the page above is drawn. */
const NEAR_TOP = 600;

/** Older messages of a conversation that are still on the server, and how to fetch the page before those held. */
export type EarlierOnServer = { hasEarlier: boolean; load: () => Promise<unknown> };

/** Messages drawn above a message jumped to, so it does not open at the very top. */
const FOCUS_CONTEXT = 6;

/**
 * The newest part of a long conversation. Drawing every message of a long
 * chat at once is what makes it slow to open and to update, so only the last
 * page is drawn; scrolling up draws the page before it, fetching it from the
 * server once the messages held run out. The oldest message drawn stays drawn
 * as new ones arrive, so nothing moves under a reader who scrolled up.
 *
 * A jump to an older message (the strip beside the conversation, search) draws
 * a stretch around it instead of everything down to the newest: the stretch
 * grows downwards as the reader scrolls, and `toNewest` goes back to the end.
 */
export function useHistoryWindow<T extends { id: string }>(items: T[], earlier?: EarlierOnServer, page = HISTORY_PAGE) {
  // The window starts at `extra` messages before the anchor (the oldest message drawn when it opened).
  const [anchor, setAnchor] = useState<string | null>(null);
  const [extra, setExtra] = useState(0);
  // The last message drawn after a jump; null: down to the newest.
  const [until, setUntil] = useState<string | null>(null);
  // A message to jump to once it is held.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const keep = useRef<{ el: HTMLElement; node: Element; top: number } | null>(null);
  const at = anchor === null ? -1 : items.findIndex((m) => m.id === anchor);
  const start = at < 0 ? Math.max(0, items.length - page) : Math.max(0, at - extra);
  const last = until === null ? -1 : items.findIndex((m) => m.id === until);
  const end = last < 0 ? items.length : last + 1;
  // Anchor the window once there are messages (and again when they change to another conversation's).
  useEffect(() => {
    if (at < 0 && items.length > 0) {
      setAnchor(items[start]!.id);
      setExtra(0);
      setUntil(null);
    }
  }, [at, items, start]);
  // A jump draws the message with a few above it: down to the newest when that is near, else a page below it.
  useEffect(() => {
    if (!focusId) return;
    const i = items.findIndex((m) => m.id === focusId);
    if (i < 0) return;
    setFocusId(null);
    if (i >= start && i < end) return;
    setAnchor(items[Math.max(0, i - FOCUS_CONTEXT)]!.id);
    setExtra(0);
    setUntil(items.length - i > page * 2 ? items[i + page]!.id : null);
  }, [focusId, items, start, end, page]);
  // The page drawn above keeps the message the reader was looking at in place.
  // Measured on the first item in view, not the bottom: a page drawn below at the same time (after
  // a jump) must not move it either.
  useLayoutEffect(() => {
    const k = keep.current;
    keep.current = null;
    if (k && k.node.isConnected) k.el.scrollTop += k.node.getBoundingClientRect().top - k.top;
  }, [extra]);
  const hold = (from: HTMLElement) => {
    const el = scrollParent(from);
    if (!el) return;
    const edge = el.getBoundingClientRect().top;
    const node = [...(from.parentElement?.children ?? [])].find((c) => c !== from && c.getBoundingClientRect().bottom > edge);
    if (node) keep.current = { el, node, top: node.getBoundingClientRect().top };
  };
  return {
    visible: start || end < items.length ? items.slice(start, end) : items,
    hidden: start,
    /** Something is above what is drawn: held here or still on the server. */
    more: start > 0 || !!earlier?.hasEarlier,
    /** Messages below what is drawn, after a jump: the reader is not at the newest. */
    later: end < items.length,
    loading,
    /** Draws every message from `id` on, when it is held above what is drawn. */
    reveal: (id: string) => {
      const i = items.findIndex((m) => m.id === id);
      if (i >= 0 && i < start) setExtra((n) => n + (start - i));
    },
    /** Draws a stretch around `id` (once it is held), without everything below it. */
    focus: (id: string) => setFocusId(id),
    /** Whether `id` is drawn now. */
    drawn: (id: string) => {
      const i = items.findIndex((m) => m.id === id);
      return i >= start && i < end;
    },
    /** Draws the page below a stretch drawn after a jump. */
    showLater: () => {
      const next = end + page;
      setUntil(next >= items.length ? null : items[next - 1]!.id);
    },
    /** Back to the newest page, as when the conversation opened. */
    toNewest: () => {
      setUntil(null);
      setFocusId(null);
      if (items.length) setAnchor(items[Math.max(0, items.length - page)]!.id);
      setExtra(0);
    },
    /** Draws the page above; `from` is an element inside the scroll area. */
    showEarlier: (from: HTMLElement) => {
      if (loading) return;
      if (start > 0 || !earlier?.hasEarlier) {
        hold(from);
        setExtra((n) => n + page);
        return;
      }
      // Everything held is drawn: anchor at the oldest, then widen by the page fetched above it.
      if (items.length) setAnchor(items[0]!.id);
      setExtra(0);
      setLoading(true);
      earlier
        .load()
        .then(() => {
          // Measured right before the fetched page is drawn, in the same render as the wider window.
          hold(from);
          setExtra(page);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    },
  };
}

/**
 * Fetches the pages above what is held while a card waiting for people is up there (`above`), so the
 * pill that leads to it can: agents often write more than a page after asking. `oldest` is the oldest
 * message held; a page that brings nothing new ends it.
 */
export function useCardsAbove(above: boolean, oldest: string | undefined, load: () => Promise<unknown>) {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (above) latest.current().catch(() => {});
  }, [above, oldest]);
}

export type HistoryWindow = ReturnType<typeof useHistoryWindow>;

function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/**
 * The top of a long conversation: the page before it is drawn once the reader
 * scrolls near it, and the button does the same for a click or the keyboard.
 */
export function EarlierMessages({
  hidden,
  more,
  loading = false,
  onShow,
}: {
  /** Earlier messages held but not drawn; 0 when the rest are still on the server. */
  hidden: number;
  more: boolean;
  loading?: boolean;
  onShow: (from: HTMLElement) => void;
}) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const show = useRef(onShow);
  show.current = onShow;
  // Observed again after each page, so a page that still leaves the top in view draws the next one.
  useEffect(() => {
    const button = ref.current;
    if (!button || !more || loading || typeof IntersectionObserver === "undefined") return;
    // The first check comes after the scroll area was brought to its end, so opening draws one page;
    // a page too short to fill the area draws the next one.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) show.current(button);
      },
      { root: scrollParent(button), rootMargin: `${NEAR_TOP}px 0px 0px 0px` },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [more, hidden, loading]);
  if (!more) return null;
  return (
    <button
      ref={ref}
      type="button"
      disabled={loading}
      onClick={(e) => onShow(e.currentTarget)}
      className="mx-auto flex h-8 items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-xs text-muted transition-colors hover:border-edge hover:text-fg disabled:opacity-70"
    >
      {loading ? (
        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
      ) : (
        <ChevronUp size={14} aria-hidden="true" />
      )}
      {hidden ? t("chat.earlier", { count: hidden }) : t("chat.earlierMore")}
    </button>
  );
}

/**
 * The bottom of a stretch drawn after a jump: the page below it is drawn once the reader scrolls
 * near it, and the button does the same for a click or the keyboard.
 */
export function LaterMessages({ later, onShow }: { later: boolean; onShow: () => void }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const show = useRef(onShow);
  show.current = onShow;
  useEffect(() => {
    const button = ref.current;
    if (!button || !later || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) show.current();
      },
      { root: scrollParent(button), rootMargin: `0px 0px ${NEAR_TOP}px 0px` },
    );
    observer.observe(button);
    return () => observer.disconnect();
  });
  if (!later) return null;
  return (
    <button
      ref={ref}
      type="button"
      onClick={onShow}
      className="mx-auto flex h-8 items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-xs text-muted transition-colors hover:border-edge hover:text-fg"
    >
      <ChevronDown size={14} aria-hidden="true" />
      {t("find.later")}
    </button>
  );
}

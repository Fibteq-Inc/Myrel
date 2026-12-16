import { useT } from "@myrel/i18n/react";
import { ArrowDown } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { WaitingCards } from "./waiting-cards";

/** How far from the end (in px) the reader has to be before the "jump to latest" button shows. */
const AWAY = 400;

/**
 * A scroll area that follows new content while the reader is at the bottom.
 * It follows what is at the end (the last message, and whether someone is thinking), not how much there is:
 * a reply and the end of "Thinking" often arrive in the same batch, and a count would stay the same.
 * A message the reader just sent (`mine`) brings them to the end even when they had scrolled up.
 * What grows after it is drawn (cards, previews, pull requests that arrive a moment later, the area
 * coming back from a hidden tab) keeps a reader at the bottom there too.
 * Far from the end, a button takes the reader back down in one tap; a card waiting for people out
 * of view gets one of its own (WaitingCards).
 * After a jump to an older message only a stretch around it is drawn (`detached`): a pill takes the
 * reader back to the newest, and so does sending a message.
 */
export function ScrollToEnd({
  last,
  busy,
  mine,
  className,
  waiting,
  detached,
  aside,
  children,
}: {
  last: string | undefined;
  busy: boolean;
  mine: boolean;
  className: string;
  /** Messages with a card waiting for people (waitingMessages), and how to draw one held above the drawn page. */
  waiting?: { ids: string[]; reveal?: (messageId: string) => void };
  /** Set while only a stretch before the newest is drawn: goes back to the newest page. */
  detached?: () => void;
  /** Drawn over the scroll area (the strip beside it, search), with the scroll area itself. */
  aside?: (scroller: RefObject<HTMLDivElement | null>) => ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const unpin = useCallback(() => void (pinned.current = false), []);
  const [away, setAway] = useState(false);
  const seen = useRef(last);
  // Back at the newest page (from the pill, or a message sent): brought to its end once it is drawn.
  const toEnd = useRef(false);
  useEffect(() => {
    const el = ref.current;
    const sent = mine && last !== seen.current;
    seen.current = last;
    if (sent && detached) {
      toEnd.current = true;
      detached();
      return;
    }
    // Following new messages at the bottom of a stretch drawn after a jump would leave the reader there.
    if (el && ((pinned.current && !detached) || sent)) el.scrollTop = el.scrollHeight;
    // `mine` describes `last`, so it changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, busy]);
  const isDetached = !!detached;
  const detachedNow = useRef(isDetached);
  detachedNow.current = isDetached;
  // The newest message often grows once drawn, and the area itself changes size (a tab shown again,
  // the composer growing); without this a reader at the bottom is left above the conversation's end.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const follow = () => {
      if (pinned.current && !detachedNow.current) el.scrollTop = el.scrollHeight;
    };
    const sizes = new ResizeObserver(follow);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of el.children) sizes.observe(child);
    };
    watch();
    // What is drawn inside changes element (the skeleton, then the messages): watch the new one.
    const children = new MutationObserver(watch);
    children.observe(el, { childList: true });
    return () => {
      sizes.disconnect();
      children.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!isDetached && toEnd.current && el) {
      toEnd.current = false;
      el.scrollTop = el.scrollHeight;
      pinned.current = true;
      setAway(false);
    }
  }, [isDetached]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        className={className}
        onScroll={(e) => {
          const el = e.currentTarget;
          const fromEnd = el.scrollHeight - el.scrollTop - el.clientHeight;
          // Keep following new messages only while the reader is at the bottom.
          pinned.current = fromEnd < 80;
          setAway(fromEnd > AWAY);
        }}
      >
        {children}
      </div>
      {aside?.(ref)}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex items-center justify-center gap-2 px-3 [&>*]:pointer-events-auto">
        {waiting && waiting.ids.length > 0 && <WaitingCards ids={waiting.ids} root={ref} reveal={waiting.reveal} onJump={unpin} />}
        {detached && (
          <button
            type="button"
            onClick={() => {
              toEnd.current = true;
              detached();
            }}
            className="flex h-9 items-center gap-1.5 rounded-full border border-line bg-raised px-3.5 text-[13px] text-fg shadow-lg transition-colors hover:border-edge"
          >
            <ArrowDown size={15} aria-hidden="true" />
            {t("find.toNewest")}
          </button>
        )}
        {away && !detached && (
          <button
            type="button"
            aria-label={t("chat.toEnd")}
            title={t("chat.toEnd")}
            onClick={() => {
              const el = ref.current;
              if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }}
            className="flex size-9 items-center justify-center rounded-full border border-line bg-raised text-muted shadow-lg transition-colors hover:border-edge hover:text-fg"
          >
            <ArrowDown size={16} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

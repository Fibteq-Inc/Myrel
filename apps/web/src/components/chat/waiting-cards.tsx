import { useT } from "@myrel/i18n/react";
import { ArrowDown, ArrowUp, CircleAlert } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useState } from "react";

/** The id of the element around a message whose card waits for people, which the pill scrolls to. */
export const waitingAnchor = (messageId: string) => `waiting-${messageId}`;

/** Classes a card wears for a moment after the pill brought it into view. */
const FLASH = ["ring-2", "ring-warn", "ring-offset-4", "ring-offset-ground", "rounded-xl"];

/** How much of a card (in px) has to be in view for it to count as seen. */
const SEEN = 48;

/**
 * "N cards waiting for you", over the end of a conversation while one of its waiting cards is out
 * of view. A click scrolls to the oldest one out of view and marks it for a moment; the next click
 * goes on to the next. `reveal` draws a message held above the drawn page of a long conversation.
 */
export function WaitingCards({
  ids,
  root,
  reveal,
  onJump,
}: {
  /** Messages with a card waiting for people, oldest first (waitingMessages). */
  ids: string[];
  root: RefObject<HTMLDivElement | null>;
  reveal?: (messageId: string) => void;
  /** The view leaves the conversation's end for a card. */
  onJump: () => void;
}) {
  const t = useT();
  // The waiting cards out of view, and whether the first of them is below what is in view.
  const [hidden, setHidden] = useState<{ ids: string[]; below: boolean }>({ ids: [], below: false });
  const [pending, setPending] = useState<string | null>(null);
  const key = ids.join(" ");

  const measure = useCallback(() => {
    const el = root.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const out = key
      .split(" ")
      .filter(Boolean)
      .filter((id) => {
        const card = document.getElementById(waitingAnchor(id));
        if (!card) return true;
        const r = card.getBoundingClientRect();
        return Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top) < Math.min(SEEN, r.height);
      });
    const first = out[0] && document.getElementById(waitingAnchor(out[0]));
    const below = !!first && first.getBoundingClientRect().top > box.bottom;
    setHidden((was) => (was.below === below && was.ids.join(" ") === out.join(" ") ? was : { ids: out, below }));
  }, [key, root]);

  // Measured on scroll and size changes, and after each redraw (new messages move the cards).
  useLayoutEffect(measure);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    el.addEventListener("scroll", later, { passive: true });
    const resize = new ResizeObserver(later);
    resize.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", later);
      resize.disconnect();
    };
  }, [measure, root]);

  const jump = useCallback((id: string) => {
    const card = document.getElementById(waitingAnchor(id));
    if (!card) return false;
    // Far away it goes at once: a smooth scroll starts at the conversation's end, which the view follows,
    // so what is drawn meanwhile (the page above, a new message) would pull it back down.
    const el = root.current;
    const far = !!el && Math.abs(card.getBoundingClientRect().top - el.getBoundingClientRect().top) > el.clientHeight * 1.5;
    onJump();
    card.scrollIntoView({ behavior: far ? "auto" : "smooth", block: "center" });
    card.classList.add(...FLASH);
    setTimeout(() => card.classList.remove(...FLASH), 1600);
    return true;
  }, [root, onJump]);

  // A card that had to be drawn first is scrolled to once it is.
  useEffect(() => {
    if (pending && jump(pending)) setPending(null);
  });

  if (!hidden.ids.length) return null;
  const target = hidden.ids[0]!;
  return (
    <button
      type="button"
      aria-label={`${t("chat.waitingJump")} (${t("chat.waiting", { count: ids.length })})`}
      title={t("chat.waitingJump")}
      onClick={() => {
        if (jump(target)) return;
        reveal?.(target);
        setPending(target);
      }}
      className="flex h-9 items-center gap-1.5 rounded-full border border-warn-line bg-warn-soft px-3.5 text-[13px] font-medium text-warn shadow-lg transition-colors hover:bg-warn-strong"
    >
      <CircleAlert size={15} aria-hidden="true" />
      {t("chat.waiting", { count: ids.length })}
      {hidden.below ? <ArrowDown size={14} aria-hidden="true" /> : <ArrowUp size={14} aria-hidden="true" />}
    </button>
  );
}

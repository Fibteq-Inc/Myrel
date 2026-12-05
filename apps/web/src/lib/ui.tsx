import { cliMark } from "@myrel/client";
import { relativeTime, type Translate } from "@myrel/i18n";
import { useI18n } from "@myrel/i18n/react";
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, useEffect, useState } from "react";

/** Joins class names, skipping falsy ones. */
export function cn(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

export function Button({ className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-ground hover:bg-accent-hover disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function GhostButton({ className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-edge bg-raised px-2.5 text-[13px] text-fg hover:bg-hover disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export function IconButton({ className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-flex size-9 flex-none items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "h-9 w-full rounded-lg border border-edge bg-raised px-3 text-sm text-fg outline-none placeholder:text-subtle focus:border-accent",
        className,
      )}
      {...props}
    />
  );
}

/** A keyboard shortcut hint, e.g. ⌘K. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-frame px-1.5 font-mono text-[11px] leading-4 text-subtle">{children}</kbd>
  );
}

/** The four-petal mark (same as the app icon), drawn by MyrelMark here and in apps/mobile. */
const MARK_PETAL = "M512 512C512 360 600 250 700 250C760 250 790 300 770 350C740 430 620 470 512 512Z";

/** The assistant's mark, used as its avatar. */
export function MyrelMark({ size = 28 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
      className="flex flex-none items-center justify-center bg-gradient-to-br from-[#6d63ff] to-[#3a2fb8]"
    >
      <svg width={size * 0.62} height={size * 0.62} viewBox="232 232 560 560" fill="#f4efe6">
        {[0, 90, 180, 270].map((angle) => (
          <path key={angle} d={MARK_PETAL} transform={`rotate(${angle} 512 512)`} />
        ))}
      </svg>
    </span>
  );
}

/**
 * The CLI that does a thread's work, in place of MyrelMark: its logo, or its initial when there is
 * none. `tile` sets it on a card like MyrelMark's, as an avatar; without it, it sits inline next to
 * the CLI's name in the text's colour. Anything that is not a CLI gets MyrelMark (tile) or nothing.
 */
export function CliMark({ cli, size = 28, tile = false }: { cli: string | null | undefined; size?: number; tile?: boolean }) {
  const mark = cliMark(cli);
  if (!mark) return tile ? <MyrelMark size={size} /> : null;
  const glyph = tile ? size * 0.6 : size;
  const inner = mark.logo ? (
    <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {mark.logo.map((p) => (
        <path key={p.d} d={p.d} fillRule={p.evenOdd ? "evenodd" : undefined} clipRule={p.evenOdd ? "evenodd" : undefined} />
      ))}
    </svg>
  ) : (
    <span style={{ fontSize: Math.round(glyph * (tile ? 0.85 : 0.7)) }} className="font-semibold leading-none">
      {mark.initial}
    </span>
  );
  return (
    <span
      role="img"
      aria-label={mark.name}
      title={mark.name}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.3) }}
      className={cn(
        "flex flex-none items-center justify-center",
        tile ? "border border-frame bg-card text-fg" : !mark.logo && "border border-current",
      )}
    >
      {inner}
    </span>
  );
}

const AVATAR_GRADIENTS = [
  "from-[#5b6cff] to-[#9b5bff]",
  "from-[#ff8a5b] to-[#e0457b]",
  "from-[#35c49a] to-[#2178c4]",
  "from-[#f5b94a] to-[#e0663d]",
  "from-[#4fb3ff] to-[#5b6cff]",
];

/** A person's initials on a gradient that stays the same for the same id. */
export function UserAvatar({
  id,
  name,
  size = 32,
  className = "",
}: {
  id: string;
  name: string;
  size?: number;
  className?: string;
}) {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const gradient = AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) }}
      className={cn(
        "flex flex-none items-center justify-center rounded-full bg-gradient-to-br font-semibold text-white",
        gradient,
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

export function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toLocaleUpperCase())
      .join("") || "?"
  );
}

/** "now", "5m", "3h", "2d", then a short date, in the user's language. */
export function useRelativeTime() {
  const { t, locale } = useI18n();
  return (iso: string) => relativeTime(t, locale, iso);
}

/** Whether the viewport is narrower than Tailwind's sm breakpoint (640px): a phone. */
export function useNarrow() {
  const [query] = useState(() => (typeof window === "undefined" ? null : (window.matchMedia?.("(max-width: 639px)") ?? null)));
  const [narrow, setNarrow] = useState(() => !!query?.matches);
  useEffect(() => {
    if (!query) return;
    const onChange = () => setNarrow(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [query]);
  return narrow;
}

export function errorMessage(err: unknown, t: Translate) {
  return err instanceof Error ? err.message : t("common.error");
}

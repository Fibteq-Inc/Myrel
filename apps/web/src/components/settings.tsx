import { useT } from "@myrel/i18n/react";
import type { ReactNode, SelectHTMLAttributes } from "react";

/** A titled block on a settings page. */
export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** A button on the title's right, such as "Invite people". */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-subtle">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-[13px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="block text-xs text-subtle">{hint}</span>}
    </label>
  );
}

export { Select } from "./ui/controls";

/** Bordered list used for keys, members and invites. */
export function List({ children, empty }: { children: ReactNode[]; empty: string }) {
  if (children.length === 0) return <p className="text-[13px] text-subtle">{empty}</p>;
  return <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">{children}</ul>;
}

export function Row({ children }: { children: ReactNode }) {
  return <li className="flex items-center gap-3 px-4 py-3">{children}</li>;
}

export function Badge({ children }: { children: ReactNode }) {
  return <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{children}</span>;
}

export function Notice({ tone = "bad", children }: { tone?: "bad" | "ok"; children: ReactNode }) {
  return <p className={`text-[13px] ${tone === "ok" ? "text-ok" : "text-bad"}`}>{children}</p>;
}

/** "How does it work?": the longer explanation, folded away until asked for. */
export function HowItWorks({ children }: { children: ReactNode }) {
  const t = useT();
  return (
    <details className="text-[13px]">
      <summary className="cursor-pointer text-accent">{t("projectSettings.howItWorks")}</summary>
      <div className="mt-2 space-y-2 text-xs text-subtle">{children}</div>
    </details>
  );
}

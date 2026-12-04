import { useT } from "@myrel/i18n/react";
import type { UsageBudget } from "@myrel/protocol";
import { useState } from "react";
import { Input } from "../lib/ui";

/** A budget's two parts as people type them: millions of tokens and dollars. Empty: no limit on that part. */
export function budgetDraft(budget: UsageBudget | null): { tokens: string; usd: string } {
  return {
    tokens: budget?.tokens != null ? trim(budget.tokens / 1e6) : "",
    usd: budget?.costMicros != null ? trim(budget.costMicros / 1e6) : "",
  };
}

/** The budget the two fields say; null parts for empty or unreadable ones. */
export function draftBudget(draft: { tokens: string; usd: string }): UsageBudget {
  const read = (text: string) => {
    const n = Number(text.trim().replace(",", "."));
    return text.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) : null;
  };
  return { tokens: read(draft.tokens), costMicros: read(draft.usd) };
}

function trim(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/**
 * The two fields of a budget, side by side. Keeps what is typed as text, so "1." or "0,5" can be typed,
 * and passes the budget it reads on every change.
 */
export function BudgetInputs({ value, onChange, disabled }: { value: UsageBudget | null; onChange: (budget: UsageBudget) => void; disabled?: boolean }) {
  const t = useT();
  const [draft, setDraft] = useState(() => budgetDraft(value));
  const set = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange(draftBudget(next));
  };
  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="block space-y-1">
        <span className="block text-xs text-muted">{t("budget.tokens")}</span>
        <Input inputMode="decimal" value={draft.tokens} placeholder={t("budget.noLimit")} disabled={disabled} onChange={(e) => set({ tokens: e.target.value })} />
      </label>
      <label className="block space-y-1">
        <span className="block text-xs text-muted">{t("budget.usd")}</span>
        <Input inputMode="decimal" value={draft.usd} placeholder={t("budget.noLimit")} disabled={disabled} onChange={(e) => set({ usd: e.target.value })} />
      </label>
    </div>
  );
}

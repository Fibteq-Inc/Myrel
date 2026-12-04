import { useI18n } from "@myrel/i18n/react";
import { BUDGET_WARN, budgetShare, DEFAULT_GOAL_BUDGET, type Goal, GOAL_MAX_THREADS, type UsageBudget } from "@myrel/protocol";
import { Square, Target } from "lucide-react";
import { useState } from "react";
import { formatDateTime, useFormat } from "../../lib/format";
import { Button, GhostButton } from "../../lib/ui";
import { BudgetInputs } from "../budget-inputs";
import { useConfirm } from "../ui/confirm";

/**
 * Above the project chat while a standing goal is open: what the coordinator keeps working toward
 * by itself, until when, and a way for any member to stop it.
 */
export function GoalBanner({ goal, onStop, onBudget }: { goal: Goal; onStop: () => void; onBudget: (budget: UsageBudget | null) => void }) {
  const { t, locale } = useI18n();
  const fmt = useFormat();
  const [draft, setDraft] = useState<UsageBudget | null>(null);
  const share = budgetShare(goal.budget, goal.spent);
  const used = goal.budget
    ? [
        goal.budget.tokens !== null && t("budget.tokensUsed", { used: fmt.tokens(goal.spent.tokens), limit: fmt.tokens(goal.budget.tokens) }),
        goal.budget.costMicros !== null && t("budget.costUsed", { used: fmt.cost(goal.spent.costMicros), limit: fmt.cost(goal.budget.costMicros) }),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const confirm = useConfirm();
  const stop = async () => {
    if (await confirm({ title: t("goal.stopTitle"), body: t("goal.stopConfirm"), action: t("goal.stop") })) onStop();
  };
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-raised px-3.5 py-2.5 text-[13px]">
      <Target size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{t("goal.until", { time: formatDateTime(goal.until, locale) })}</p>
        <p className="line-clamp-2 text-subtle" title={goal.text}>
          {goal.text}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          {t("goal.threads", { count: String(goal.threads), max: String(GOAL_MAX_THREADS) })}
          {used && (
            <>
              {" · "}
              <span className={share !== null && share >= BUDGET_WARN ? "text-warn" : undefined}>{t("budget.goalLine", { used })}</span>
            </>
          )}
          {!draft && (
            <>
              {" · "}
              <button type="button" onClick={() => setDraft(goal.budget ?? DEFAULT_GOAL_BUDGET)} className="rounded text-link hover:underline">
                {goal.budget ? t("budget.edit") : t("budget.goalEdit")}
              </button>
            </>
          )}
        </p>
        {draft && (
          <div className="mt-2 max-w-sm space-y-2">
            <BudgetInputs value={draft} onChange={setDraft} />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => {
                  onBudget(draft.tokens === null && draft.costMicros === null ? null : draft);
                  setDraft(null);
                }}
              >
                {t("budget.save")}
              </Button>
              <GhostButton type="button" onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </GhostButton>
            </div>
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={stop}
        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg"
      >
        <Square size={10} aria-hidden="true" />
        {t("goal.stop")}
      </button>
    </div>
  );
}

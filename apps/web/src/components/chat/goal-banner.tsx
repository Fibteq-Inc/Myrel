import { useI18n } from "@myrel/i18n/react";
import { BUDGET_WARN, budgetShare, DEFAULT_GOAL_BUDGET, type Goal, type GoalCheckReason, GOAL_MAX_THREADS, type UsageBudget } from "@myrel/protocol";
import { Square, Target } from "lucide-react";
import { useState } from "react";
import { formatDateTime, useFormat } from "../../lib/format";
import { Button, GhostButton, Input } from "../../lib/ui";
import { BudgetInputs } from "../budget-inputs";
import { useConfirm } from "../ui/confirm";

/** What a person edits a goal's done criterion to: the words, and the command that proves it (or none). */
export type CriterionDraft = { text: string; command: string | null };


/** Why a check could not run, when Myrel knows: shown in the reader's language. */
const NOT_RUN = {
  "no-computer": "goal.notRun.no-computer",
  offline: "goal.notRun.offline",
  outdated: "goal.notRun.outdated",
  "read-only": "goal.notRun.read-only",
  "no-answer": "goal.notRun.no-answer",
} as const satisfies Record<GoalCheckReason, string>;
/**
 * Above the project chat while a standing goal is open: what the coordinator keeps working toward
 * by itself, until when, what counts as done (and how its check went), and a way for any member to stop it.
 */
export function GoalBanner({
  goal,
  onStop,
  onBudget,
  onCriterion,
  onCheck,
  canEdit,
  canCommand,
}: {
  goal: Goal;
  onStop: () => void;
  onBudget: (budget: UsageBudget | null) => void;
  onCriterion: (criterion: CriterionDraft | null) => void;
  onCheck: () => void;
  /** The person who set the goal, or an owner or admin: they may change what counts as done and run the check. */
  canEdit: boolean;
  /** The person who set the goal: only they name the command, since it runs on their computer. */
  canCommand: boolean;
}) {
  const { t, locale } = useI18n();
  const fmt = useFormat();
  const [draft, setDraft] = useState<UsageBudget | null>(null);
  const [criterion, setCriterion] = useState<CriterionDraft | null>(null);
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
  const editCriterion = () => setCriterion({ text: goal.criterion?.text ?? "", command: goal.criterion?.command ?? "" });
  const saveCriterion = () => {
    if (!criterion?.text.trim()) return;
    // Someone who may not name a command keeps the one there is, if any.
    const command = canCommand ? criterion.command?.trim() || null : (goal.criterion?.command ?? null);
    onCriterion({ text: criterion.text.trim(), command });
    setCriterion(null);
  };
  const check = goal.check;
  const checkAt = check ? formatDateTime(check.at, locale) : "";
  const checkLine = !goal.criterion?.command
    ? null
    : !check
      ? t("goal.checkNone")
      : !check.ran
        ? t("goal.checkNotRun", { reason: check.reason ? t(NOT_RUN[check.reason]) : check.output })
        : check.passed
          ? t("goal.checkPassed", { time: checkAt })
          : t("goal.checkFailed", { time: checkAt });
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-raised px-3.5 py-2.5 text-[13px]">
      <Target size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{t("goal.until", { time: formatDateTime(goal.until, locale) })}</p>
        <p className="line-clamp-2 text-subtle" title={goal.text}>
          {goal.text}
        </p>
        {goal.criterion && (
          <p className="mt-0.5 line-clamp-2 text-subtle" title={goal.criterion.text}>
            {t("goal.done", { text: goal.criterion.text })}
          </p>
        )}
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
        {goal.criterion?.command && (
          <p className="mt-0.5 line-clamp-2 text-xs text-muted" title={goal.criterion.command}>
            <code className="rounded bg-hover px-1">{goal.criterion.command}</code>
            {!goal.criterion.approved && <> · {t("goal.checkWaiting")}</>}
            {goal.checking && <> · {t("goal.checkRunning")}</>}
            {checkLine && (
              <>
                {" · "}
                <span className={check?.ran && !check.passed ? "text-warn" : undefined}>{checkLine}</span>
              </>
            )}
            {canEdit && goal.criterion.approved && !criterion && (
              <>
                {" · "}
                <button type="button" disabled={goal.checking} onClick={onCheck} className="rounded text-link hover:underline disabled:text-muted">
                  {t("goal.checkNow")}
                </button>
              </>
            )}
          </p>
        )}
        {canEdit && !criterion && (
          <p className="mt-0.5 text-xs text-muted">
            <button type="button" onClick={editCriterion} className="rounded text-link hover:underline">
              {goal.criterion ? t("goal.criterionEdit") : t("goal.criterionAdd")}
            </button>
          </p>
        )}
        {criterion && (
          <div className="mt-2 max-w-md space-y-2">
            <label className="block space-y-1">
              <span className="block text-xs text-muted">{t("goal.criterionText")}</span>
              <Input value={criterion.text} onChange={(e) => setCriterion({ ...criterion, text: e.target.value })} />
            </label>
            {canCommand && (
              <>
                <label className="block space-y-1">
                  <span className="block text-xs text-muted">{t("goal.criterionCommand")}</span>
                  <Input value={criterion.command ?? ""} onChange={(e) => setCriterion({ ...criterion, command: e.target.value })} />
                </label>
                <p className="text-xs text-muted">{t("goal.criterionHint")}</p>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={!criterion.text.trim()} onClick={saveCriterion}>
                {t("goal.criterionSave")}
              </Button>
              {goal.criterion && (
                <GhostButton
                  type="button"
                  onClick={() => {
                    onCriterion(null);
                    setCriterion(null);
                  }}
                >
                  {t("goal.criterionRemove")}
                </GhostButton>
              )}
              <GhostButton type="button" onClick={() => setCriterion(null)}>
                {t("common.cancel")}
              </GhostButton>
            </div>
          </div>
        )}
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

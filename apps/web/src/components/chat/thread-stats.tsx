import { useI18n, useT } from "@myrel/i18n/react";
import {
  BUDGET_WARN,
  budgetShare,
  type Message,
  type Thread,
  threadBudget,
  threadWork,
  timeSplit,
  type UsageBudget,
  usageSpeed,
  type WorkStats,
} from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChartColumn } from "lucide-react";
import { useMemo, useState } from "react";
import { projectSettingsQuery } from "../../lib/api";
import { Button, GhostButton } from "../../lib/ui";
import { BudgetInputs } from "../budget-inputs";
import { useFormat } from "../../lib/format";
import { CliMark } from "../../lib/ui";
import { useThreadStatsMessages } from "../thread/use-thread-stats";
import { Menu } from "../ui/menu";
import { seriesColor } from "../usage-chart";
import { speedText } from "../usage-dashboard";
import { ComposerButton } from "./composer-button";
import { duration, harnessName, modelName } from "./message-stats";

/**
 * Composer control in a thread: its statistics in short. The button shows the last turn's model speed
 * where that was measured and there is room. The Usage tab has the rest.
 */
export function ThreadStatsPicker({
  projectId,
  threadId,
  messages,
  complete,
  version,
  onDetails,
  thread,
  merged,
  onBudget,
}: {
  projectId: string;
  threadId: string;
  /** The thread itself, for its budget. */
  thread: Thread;
  /** Its pull requests that were merged. */
  merged: number;
  /** Sets the thread's own budget; null: the project's again. */
  onBudget: (budget: UsageBudget | null) => void;
  /** The messages held, the newest ones at least. */
  messages: Message[];
  /** Every message of the thread is held. */
  complete: boolean;
  /** Changes when the thread's usage does. */
  version: string;
  onDetails: () => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const last = useMemo(() => threadWork(messages).last, [messages]);
  const model = last && usageSpeed(last).model;
  const budget = useThreadBudget(projectId, thread);
  return (
    <Menu
      label={t("threadStats.button")}
      kind="dialog"
      side="top"
      trigger={
        <ComposerButton>
          <ChartColumn size={14} className="flex-none" aria-hidden="true" />
          {budget.warn ? (
            // Past 80% of its budget the button says so, in place of the speed.
            <span className="whitespace-nowrap tabular-nums text-warn" title={t("budget.warn", { percent: fmt.percent(budget.share!) })}>
              {fmt.percent(budget.share!)}
            </span>
          ) : (
            model !== null && <span className="hidden whitespace-nowrap tabular-nums @md:inline">{speedText(model, fmt, t)}</span>
          )}
        </ComposerButton>
      }
      className="flex-none rounded-lg"
      panelClassName="w-[22rem] max-w-[calc(100vw-1rem)] max-h-[min(36rem,75vh)] overflow-y-auto"
    >
      {(close) => (
        <ThreadStats
          projectId={projectId}
          threadId={threadId}
          messages={messages}
          complete={complete}
          version={version}
          thread={thread}
          merged={merged}
          onBudget={onBudget}
          onDetails={() => {
            close();
            onDetails();
          }}
        />
      )}
    </Menu>
  );
}

const SPLIT = [
  { key: "modelMs", label: "threadStats.splitModel", slot: 1 },
  { key: "restMs", label: "threadStats.splitRest", slot: 2 },
  { key: "waitMs", label: "threadStats.splitWait", slot: 4 },
] as const;

/** The window: the last turn, the thread so far, where the time went and who did the work. */
function ThreadStats(props: {
  projectId: string;
  threadId: string;
  messages: Message[];
  complete: boolean;
  version: string;
  thread: Thread;
  merged: number;
  onBudget: (budget: UsageBudget | null) => void;
  onDetails: () => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const { locale } = useI18n();
  const all = useThreadStatsMessages(props);
  const { total, last, groups } = useMemo(() => threadWork(all ?? props.messages), [all, props.messages]);
  if (!last) {
    return (
      <div className="px-3 pb-2.5 pt-2">
        <p className="py-2 text-[13px] text-subtle">{t("threadStats.empty")}</p>
        <BudgetSection projectId={props.projectId} thread={props.thread} merged={props.merged} onBudget={props.onBudget} />
      </div>
    );
  }
  const split = timeSplit(total);
  const parts = split ? SPLIT.map((p) => ({ ...p, ms: split[p.key] })).filter((p) => p.ms > 0) : [];
  const whole = parts.reduce((sum, p) => sum + p.ms, 0);
  const time = (ms: number) => duration(ms, t, locale);
  const local = groups.some((g) => g.runtime === "local" && g.harness);
  return (
    <div className="px-3 pb-2.5 pt-2" aria-busy={!all}>
      <h2 className="text-[13px] font-medium text-fg">{t("threadStats.title")}</h2>
      <h3 className="mt-2.5 text-xs text-subtle">{t("threadStats.lastTurn")}</h3>
      <Figures work={last} />
      {total.turns > 1 && (
        <>
          <h3 className="mt-3 text-xs text-subtle">
            {t("threadStats.thread")}, {t("threadStats.turns", { count: total.turns })}
          </h3>
          <Figures work={total} />
        </>
      )}

      {split && (
        <>
          <h3 className="mt-3 text-xs text-subtle">{t("threadStats.split")}</h3>
          <div className="mt-1.5 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
            {parts.map((p) => (
              <span key={p.key} style={{ width: `${(p.ms / whole) * 100}%`, background: seriesColor(p.slot) }} />
            ))}
          </div>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
            {parts.map((p) => (
              <div key={p.key} className="contents">
                <dt className="flex items-center gap-1.5 text-muted">
                  <span className="size-2 flex-none rounded-sm" style={{ background: seriesColor(p.slot) }} aria-hidden="true" />
                  {t(p.label)}
                </dt>
                <dd className="text-right text-body">{time(p.ms)}</dd>
              </div>
            ))}
          </dl>
          {total.measuredMs < total.durationMs && <p className="mt-1 text-xs text-subtle">{t("threadStats.splitPart")}</p>}
        </>
      )}

      <h3 className="mt-3 text-xs text-subtle">{t("threadStats.byCli")}</h3>
      <ul className="mt-1 divide-y divide-line text-[12.5px]">
        {groups.map((g) => {
          const speed = usageSpeed(g);
          const model = modelName(g.model);
          return (
            <li key={g.key} className="flex items-start gap-3 py-2">
              <div className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-body">
                  <CliMark cli={g.harness} size={13} />
                  <span className="truncate">{g.harness ? harnessName(g.harness) : model}</span>
                </span>
                <span className="block truncate text-xs text-subtle">
                  {[g.harness && model, g.computer ?? t(g.runtime === "local" ? "stats.local" : "stats.cloud")].filter(Boolean).join(" · ")}
                </span>
              </div>
              <div className="text-right tabular-nums">
                <span className="block text-body">{t("stats.tokens", { tokens: fmt.tokens(g.inputTokens + g.outputTokens) })}</span>
                {/* Each speed under its own name: they are not comparable. */}
                <span className="block text-xs text-subtle">
                  {t(speed.model === null ? "usage.turnSpeed" : "usage.modelSpeed")} {speedText(speed.model ?? speed.turn, fmt, t)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {local && <p className="mt-1 text-xs leading-relaxed text-subtle">{t("threadStats.localCost")}</p>}
      <BudgetSection projectId={props.projectId} thread={props.thread} merged={props.merged} onBudget={props.onBudget} />
      <button type="button" onClick={props.onDetails} className="mt-2 rounded text-[13px] text-link hover:underline">
        {t("threadStats.details")}
      </button>
    </div>
  );
}

function Figures({ work }: { work: WorkStats }) {
  const t = useT();
  const fmt = useFormat();
  const { locale } = useI18n();
  const speed = usageSpeed(work);
  const rows = [
    [t("usage.modelSpeed"), speedText(speed.model, fmt, t)],
    [t("usage.turnSpeed"), speedText(speed.turn, fmt, t)],
    [t("usage.time"), duration(work.durationMs, t, locale)],
    [t("threadStats.inOut"), `${fmt.tokens(work.inputTokens)} / ${fmt.tokens(work.outputTokens)}`],
    ...(work.cachedInputTokens > 0 && work.inputTokens > 0
      ? [[t("stats.cached"), fmt.percent(Math.min(1, work.cachedInputTokens / work.inputTokens))]]
      : []),
    ...(work.costMicros ? [[t("stats.cost"), fmt.cost(work.costMicros)]] : []),
  ] as [string, string][];
  return (
    <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1.5">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="truncate text-xs text-muted">{label}</dt>
          <dd className="truncate text-sm font-medium text-fg">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The budget a thread works within (its own, else the project's; none while the project has budgets
 * off), what it used of it so far by its stats lines, and whether that is past BUDGET_WARN.
 */
function useThreadBudget(projectId: string, thread: Thread) {
  const { data: settings } = useQuery(projectSettingsQuery(projectId));
  const budget = threadBudget(settings?.threadBudget, thread.budget);
  const usage = thread.summary?.usage;
  const spend = { tokens: usage?.tokens ?? 0, costMicros: usage?.costMicros ?? 0 };
  const share = budgetShare(budget, spend);
  return { budget, spend, share, own: !!budget && !!thread.budget, warn: share !== null && share >= BUDGET_WARN, project: settings?.threadBudget ?? null };
}

/** The statistics window's budget part: the bar, the figures, changing it, and the cost per merged pull request. */
function BudgetSection({ projectId, thread, merged, onBudget }: { projectId: string; thread: Thread; merged: number; onBudget: (budget: UsageBudget | null) => void }) {
  const t = useT();
  const fmt = useFormat();
  const { budget, spend, share, own } = useThreadBudget(projectId, thread);
  const [draft, setDraft] = useState<UsageBudget | null>(null);
  const usage = thread.summary?.usage;
  const perMerged = merged > 0 && usage ? usage : null;
  if (!budget && !perMerged) return null;
  return (
    <>
      {budget && (
        <>
          <h3 className="mt-3 text-xs text-subtle">
            {t("budget.section")} · {t(own ? "budget.own" : "budget.project")}
          </h3>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
            <span
              className={`block h-full rounded-full ${share !== null && share >= 1 ? "bg-bad" : share !== null && share >= BUDGET_WARN ? "bg-warn" : "bg-accent"}`}
              style={{ width: `${Math.min(100, (share ?? 0) * 100)}%` }}
            />
          </div>
          <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
            {budget.tokens !== null && (
              <div className="contents">
                <dt className="text-muted">{t("budget.tokensLabel")}</dt>
                <dd className="text-right text-body">{t("budget.tokensUsed", { used: fmt.tokens(spend.tokens), limit: fmt.tokens(budget.tokens) })}</dd>
              </div>
            )}
            {budget.costMicros !== null && (
              <div className="contents">
                <dt className="text-muted">{t("stats.cost")}</dt>
                <dd className="text-right text-body">{t("budget.costUsed", { used: fmt.cost(spend.costMicros), limit: fmt.cost(budget.costMicros) })}</dd>
              </div>
            )}
          </dl>
          {share !== null && share >= BUDGET_WARN && (
            <p className={`mt-1 text-xs ${share >= 1 ? "text-bad" : "text-warn"}`}>{share >= 1 ? t("budget.full") : t("budget.warn", { percent: fmt.percent(share) })}</p>
          )}
          {draft ? (
            <div className="mt-2 space-y-2">
              <BudgetInputs value={draft} onChange={setDraft} />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    onBudget(draft.tokens === null && draft.costMicros === null ? null : draft);
                    setDraft(null);
                  }}
                >
                  {t("budget.save")}
                </Button>
                {own && (
                  <GhostButton
                    type="button"
                    onClick={() => {
                      onBudget(null);
                      setDraft(null);
                    }}
                  >
                    {t("budget.reset")}
                  </GhostButton>
                )}
                <GhostButton type="button" onClick={() => setDraft(null)}>
                  {t("common.cancel")}
                </GhostButton>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setDraft(budget)} className="mt-1 rounded text-xs text-link hover:underline">
              {t("budget.edit")}
            </button>
          )}
        </>
      )}
      {perMerged && (
        <>
          <h3 className="mt-3 text-xs text-subtle">{t("budget.perMerged")}</h3>
          <p className="mt-1 text-sm font-medium tabular-nums text-fg">
            {t("stats.tokens", { tokens: fmt.tokens(Math.round(perMerged.tokens / merged)) })}
            {perMerged.costMicros ? ` · ${fmt.cost(Math.round(perMerged.costMicros / merged))}` : ""}
          </p>
          {merged > 1 && <p className="text-xs text-subtle">{t("budget.perMergedThread", { tokens: fmt.tokens(perMerged.tokens), count: merged })}</p>}
        </>
      )}
    </>
  );
}

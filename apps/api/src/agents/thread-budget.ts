import { type BudgetSpend, type DecisionInput, formatDecision, raiseBudget, type UsageBudget } from "@myrel/protocol";

/**
 * A thread's budget (ProjectSettings.threadBudget, or its own Thread.budget): past 80% one line says so,
 * at 100% its turn stops and the person it works for gets a card to raise it by half, double it or
 * leave the thread stopped. The texts and the card are here; ThreadAgent does the counting.
 */

export type BudgetAnswer = "half" | "double" | "stop";
type Lang = "en" | "tr";

const lang = (language: string): Lang => (language.startsWith("tr") ? "tr" : "en");

const LABELS: Record<Lang, (half: string, double: string) => Record<BudgetAnswer, { label: string; consequence: string }>> = {
  en: (half, double) => ({
    half: { label: "+50%", consequence: `The budget becomes ${half} and the work goes on where it stopped.` },
    double: { label: "+100%", consequence: `The budget becomes ${double} and the work goes on where it stopped.` },
    stop: { label: "Stop", consequence: "The thread stays stopped. Its budget can still be raised from its statistics." },
  }),
  tr: (half, double) => ({
    half: { label: "+%50", consequence: `Bütçe ${half} olur ve iş kaldığı yerden sürer.` },
    double: { label: "+%100", consequence: `Bütçe ${double} olur ve iş kaldığı yerden sürer.` },
    stop: { label: "Durdur", consequence: "Thread durmuş kalır. Bütçesi istatistiklerinden yine artırılabilir." },
  }),
};

/** A token count in short: 1.6M, 820K. */
export function shortTokens(n: number, language: string): string {
  const l = lang(language);
  const [v, unit] = n >= 1e6 ? [n / 1e6, "M"] : n >= 1e3 ? [n / 1e3, "K"] : [n, ""];
  const text = v >= 100 || unit === "" ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, "");
  return (l === "tr" ? text.replace(".", ",") : text) + unit;
}

export function shortUsd(micros: number, language: string): string {
  const text = (micros / 1e6).toFixed(2);
  return lang(language) === "tr" ? `${text.replace(".", ",")} $` : `$${text}`;
}

/** The budget's parts that are set: "2M tokens", "2M tokens or $10.00". */
export function budgetText(budget: UsageBudget, language: string): string {
  const l = lang(language);
  const parts = [
    budget.tokens !== null ? `${shortTokens(budget.tokens, language)} ${l === "tr" ? "token" : "tokens"}` : null,
    budget.costMicros !== null ? shortUsd(budget.costMicros, language) : null,
  ].filter(Boolean);
  return parts.join(l === "tr" ? " veya " : " or ");
}

/** Used against the limit, part by part: "1.6M / 2M tokens · $4.10 / $10.00". */
export function spendText(budget: UsageBudget, spend: BudgetSpend, language: string): string {
  const l = lang(language);
  const parts = [
    budget.tokens !== null ? `${shortTokens(spend.tokens, language)} / ${shortTokens(budget.tokens, language)} ${l === "tr" ? "token" : "tokens"}` : null,
    budget.costMicros !== null ? `${shortUsd(spend.costMicros, language)} / ${shortUsd(budget.costMicros, language)}` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * What the card's raise adds to: each part's limit, or what was used when that is more (a limit lowered
 * below what the thread had used already), so a raise always leaves room to work.
 */
export function raisedBudget(budget: UsageBudget, spend: BudgetSpend, answer: Exclude<BudgetAnswer, "stop">): UsageBudget {
  const base = {
    tokens: budget.tokens === null ? null : Math.max(budget.tokens, spend.tokens),
    costMicros: budget.costMicros === null ? null : Math.max(budget.costMicros, spend.costMicros),
  };
  return raiseBudget(base, answer === "half" ? 0.5 : 1);
}

function budgetDecision(budget: UsageBudget, spend: BudgetSpend, language: string): DecisionInput {
  const l = lang(language);
  const options = LABELS[l](budgetText(raisedBudget(budget, spend, "half"), language), budgetText(raisedBudget(budget, spend, "double"), language));
  return {
    question: l === "tr" ? "Thread bütçesine ulaştı. Devam etsin mi?" : "The thread reached its budget. Go on?",
    options: [options.half, options.double, options.stop],
    recommended: 0,
  };
}

/** The card at a full budget: what was used, then the three options. */
export function budgetCardMessage(budget: UsageBudget, spend: BudgetSpend, language: string): string {
  const l = lang(language);
  const intro =
    l === "tr"
      ? `Bu thread bütçesini doldurdu (${spendText(budget, spend, language)}), bu yüzden çalışması durdu.`
      : `This thread used up its budget (${spendText(budget, spend, language)}), so its work stopped.`;
  return `${intro}\n\n${formatDecision(budgetDecision(budget, spend, language))}`;
}

/** The line past BUDGET_WARN of the budget. */
export function budgetWarnMessage(budget: UsageBudget, spend: BudgetSpend, share: number, language: string): string {
  const pct = Math.floor(share * 100);
  return lang(language) === "tr"
    ? `Bu thread bütçesinin %${pct}'ini kullandı (${spendText(budget, spend, language)}). Bütçe dolunca çalışma durur ve devam etsin mi diye sorulur.`
    : `This thread used ${pct}% of its budget (${spendText(budget, spend, language)}). When it is full, its work stops and you are asked whether to go on.`;
}

/** Which answer a person's message gives to the budget card, in either language; null for anything else. */
export function budgetAnswer(body: string): BudgetAnswer | null {
  const text = body.trim().toLocaleLowerCase("tr");
  for (const l of ["en", "tr"] as const) {
    for (const [answer, { label }] of Object.entries(LABELS[l]("", "")) as [BudgetAnswer, { label: string }][]) {
      if (label.toLocaleLowerCase("tr") === text) return answer;
    }
  }
  return null;
}

/** The line after a raise. */
export function budgetRaisedMessage(budget: UsageBudget, language: string): string {
  return lang(language) === "tr"
    ? `Bütçe ${budgetText(budget, language)} oldu; iş kaldığı yerden sürüyor.`
    : `The budget is now ${budgetText(budget, language)}; the work goes on where it stopped.`;
}

/** A tap on the card by someone who may not answer it. */
export function budgetForbiddenMessage(language: string): string {
  return lang(language) === "tr"
    ? "Bütçeyi yalnızca thread'in çalıştığı kişi ya da proje sahibi veya yöneticisi artırabilir."
    : "Only the person the thread works for, or a project owner or admin, can raise its budget.";
}

/** What the agent is told on the turn after a raise, so it picks up the work the stop cut off. */
export function budgetResumeNote(budget: UsageBudget): string {
  return [
    "## Your last run was stopped at the thread's budget",
    `The thread used up its usage budget, so Myrel stopped your run mid-work. The person raised the budget to ${budgetText(budget, "en")}: pick the work up where it stopped.`,
    "A command that was running may not have finished: check the state (git status, the files you were changing, your plan) before going on, and do not redo what is already done or send a reply you already sent. Keep the rest of the work lean: the budget counts every token.",
  ].join("\n");
}

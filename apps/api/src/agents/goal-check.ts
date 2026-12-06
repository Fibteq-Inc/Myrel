import { type DecisionInput, formatDecision, type Goal, type GoalCheck, type GoalCriterion } from "@myrel/protocol";

/**
 * Mission mode's texts for a standing goal with a done criterion: the card that asks the person
 * before the command runs on their computer, the card after checks that keep failing, and the lines
 * people and the coordinator read. The counting and the runs are in ProjectAgent.
 */

export type GoalOutcome = "reached" | "unverified" | "gave_up" | "stopped";
export type CriterionAnswer = "approve" | "decline";
export type FailsAnswer = "more" | "stop";
type Lang = "en" | "tr";

const lang = (language: string): Lang => (language.startsWith("tr") ? "tr" : "en");

/** The longest output kept from a check run: its end, where the failure is. */
export const GOAL_CHECK_OUTPUT_CHARS = 4000;
export const clipCheckOutput = (output: string): string =>
  output.length <= GOAL_CHECK_OUTPUT_CHARS ? output : `…${output.slice(-GOAL_CHECK_OUTPUT_CHARS)}`;

/** Checks in a row that ran and failed before the person is asked what to do. */
export const GOAL_MAX_FAILS = 3;
/** How long the command may run on the computer. */
export const GOAL_CHECK_TIMEOUT_SEC = 600;
/** What one answer to the fails card allows. */
export const GOAL_EXTRA_WAKES = 5;

/** Whether the goal's criterion can be checked: it names a command the person approved. */
export const goalCheckable = (goal: Goal): boolean => !!goal.criterion?.command && goal.criterion.approved;

const CRITERION_LABELS: Record<Lang, Record<CriterionAnswer, { label: string; consequence: string }>> = {
  en: {
    approve: { label: "Run it", consequence: "Myrel runs it on the computer that works on this project, each time the goal's threads are done." },
    decline: { label: "Don't run it", consequence: "The command is dropped; the goal ends when the coordinator judges it done." },
  },
  tr: {
    approve: { label: "Çalıştır", consequence: "Myrel komutu, bu projede çalışan bilgisayarda, hedefin thread'leri bittikçe çalıştırır." },
    decline: { label: "Çalıştırma", consequence: "Komut bırakılır; hedef, koordinatör bittiğine karar verince biter." },
  },
};

const FAILS_LABELS: Record<Lang, Record<FailsAnswer, { label: string; consequence: string }>> = {
  en: {
    more: { label: "+5 wakes", consequence: `The goal may wake the coordinator ${GOAL_EXTRA_WAKES} more times.` },
    stop: { label: "Stop", consequence: "The goal ends; the threads it started carry on." },
  },
  tr: {
    more: { label: "+5 uyanma", consequence: `Hedef koordinatörü ${GOAL_EXTRA_WAKES} kez daha uyandırabilir.` },
    stop: { label: "Durdur", consequence: "Hedef biter; başlattığı thread'ler devam eder." },
  },
};

const labelKey = (s: string) => s.trim().toLocaleLowerCase("tr");

/** Which answer a person's message gives to one of the cards, in either language; null for anything else. */
function answerOf<T extends string>(body: string, labels: Record<Lang, Record<T, { label: string }>>): T | null {
  const text = labelKey(body);
  for (const l of ["en", "tr"] as const) {
    for (const [answer, { label }] of Object.entries(labels[l]) as [T, { label: string }][]) {
      if (labelKey(label) === text) return answer;
    }
  }
  return null;
}

export const criterionAnswer = (body: string): CriterionAnswer | null => answerOf<CriterionAnswer>(body, CRITERION_LABELS);
export const failsAnswer = (body: string): FailsAnswer | null => answerOf<FailsAnswer>(body, FAILS_LABELS);

/** The card asking the person before the command runs on their computer. */
export function criterionCardMessage(criterion: GoalCriterion, language: string): string {
  const l = lang(language);
  const intro =
    l === "tr"
      ? `Bu hedefin "bitti" komutu: \`${criterion.command}\`. Yalnızca sen onaylarsan çalışır: bu projede çalışan bilgisayarda, geçici bir worktree'de, en fazla ${GOAL_CHECK_TIMEOUT_SEC / 60} dakika.`
      : `This goal's "done" command: \`${criterion.command}\`. It runs only if you approve it: on the computer that works on this project, in a throwaway worktree, for at most ${GOAL_CHECK_TIMEOUT_SEC / 60} minutes.`;
  const decision: DecisionInput = {
    question: l === "tr" ? "Kontrol komutu çalıştırılsın mı?" : "Run the check command?",
    options: [CRITERION_LABELS[l].approve, CRITERION_LABELS[l].decline],
    recommended: 0,
  };
  return `${intro}\n\n${formatDecision(decision)}`;
}

/** The card after GOAL_MAX_FAILS checks in a row that ran and failed. */
export function failsCardMessage(check: GoalCheck, language: string): string {
  const l = lang(language);
  const intro =
    l === "tr"
      ? `Hedefin kontrol komutu art arda ${GOAL_MAX_FAILS} kez başarısız oldu (${check.ref}).`
      : `The goal's check command failed ${GOAL_MAX_FAILS} times in a row (${check.ref}).`;
  const decision: DecisionInput = {
    question: l === "tr" ? "Hedef sürsün mü?" : "Should the goal go on?",
    options: [FAILS_LABELS[l].more, FAILS_LABELS[l].stop],
  };
  return `${intro}\n\n${formatDecision(decision)}`;
}

export const criterionApprovedLine = (command: string, language: string): string =>
  lang(language) === "tr" ? `Kontrol komutu onaylandı: \`${command}\`.` : `The check command is approved: \`${command}\`.`;

export const criterionDeclinedLine = (language: string): string =>
  lang(language) === "tr"
    ? "Kontrol komutu bırakıldı; hedef, koordinatör bittiğine karar verince biter."
    : "The check command was dropped; the goal ends when the coordinator judges it done.";

export const failsMoreLine = (language: string): string =>
  lang(language) === "tr" ? `Hedef ${GOAL_EXTRA_WAKES} uyanma daha kazandı.` : `The goal may wake ${GOAL_EXTRA_WAKES} more times.`;

export const goalCardForbiddenLine = (language: string): string =>
  lang(language) === "tr"
    ? "Bu karta yalnızca hedefi kuran kişi ya da proje sahibi veya yöneticisi cevap verebilir."
    : "Only the person who set the goal, or a project owner or admin, can answer this card.";

/** Why the server refuses finish_goal(reached), for the coordinator. */
export function reachedRefused(check: GoalCheck | null): string {
  if (!check || !check.ran) {
    return `The goal's check command could not run (${check?.output || "no result"}). It is not reached: end the goal with outcome "unverified" and say why, or try again when the computer is there.`;
  }
  return `The goal's check command just failed (exit ${check.code ?? "unknown"}, ${check.ref}). It is not reached: start the work that makes it pass, or end the goal with outcome "gave_up".`;
}

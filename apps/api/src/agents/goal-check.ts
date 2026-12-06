import { type DecisionInput, formatDecision, type Goal, type GoalCheck, type GoalCriterion } from "@myrel/protocol";

/**
 * Mission mode's texts for a standing goal with a done criterion: the card that asks the person
 * before the command runs on their computer, the card after checks that keep failing, and the lines
 * people and the coordinator read. The counting and the runs are in ProjectAgent.
 */

export type GoalOutcome = "reached" | "unverified" | "gave_up" | "stopped";
export type CriterionAnswer = "approve" | "decline";
export type FailsAnswer = "more" | "stop";
/** What the last check says about the goal as it is now; only "passed" lets finish_goal call it reached. */
export type GoalVerdict = "passed" | "unapproved" | "none" | "not-run" | "failed" | "stale";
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
    approve: { label: "Run it", consequence: "Myrel runs it on your computer, each time the goal's threads are done." },
    decline: { label: "Don't run it", consequence: "The command is dropped; the goal ends when the coordinator judges it done." },
  },
  tr: {
    approve: { label: "Çalıştır", consequence: "Myrel komutu senin bilgisayarında, hedefin thread'leri bittikçe çalıştırır." },
    decline: { label: "Çalıştırma", consequence: "Komut bırakılır; hedef, koordinatör bittiğine karar verince biter." },
  },
};

const FAILS_LABELS: Record<Lang, Record<FailsAnswer, { label: string; consequence: string }>> = {
  en: {
    more: { label: "+5 wakes", consequence: `The goal may wake the coordinator ${GOAL_EXTRA_WAKES} more times, and the count of failed checks starts again.` },
    stop: { label: "Stop", consequence: "The goal ends; the threads it started carry on." },
  },
  tr: {
    more: { label: "+5 uyanma", consequence: `Hedef koordinatörü ${GOAL_EXTRA_WAKES} kez daha uyandırabilir; başarısız kontrol sayacı sıfırlanır.` },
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

/**
 * The card asking the person who set the goal before the command runs on their computer. The command
 * is one line without backticks (GOAL_COMMAND_PATTERN), shown in full in a fenced block.
 */
export function criterionCardMessage(criterion: GoalCriterion, language: string): string {
  const l = lang(language);
  const intro = l === "tr" ? 'Bu hedefin "bitti" komutu senin bilgisayarında çalışır:' : 'This goal\'s "done" command runs on your computer:';
  const note =
    l === "tr"
      ? `Yalnızca sen onaylarsan çalışır: geçici bir worktree'de, en fazla ${GOAL_CHECK_TIMEOUT_SEC / 60} dakika. Başka hiçbir üye onaylayamaz.`
      : `It runs only if you approve it: in a throwaway worktree, for at most ${GOAL_CHECK_TIMEOUT_SEC / 60} minutes. No other member can approve it.`;
  const decision: DecisionInput = {
    question: l === "tr" ? "Kontrol komutu çalıştırılsın mı?" : "Run the check command?",
    options: [CRITERION_LABELS[l].approve, CRITERION_LABELS[l].decline],
    recommended: 0,
  };
  // Only a tap on this card answers it: a message that merely says one of the labels does not.
  return `${intro}\n\n\`\`\`sh\n${criterion.command}\n\`\`\`\n\n${note}\n\n${formatDecision(decision)}`;
}

/** The card after GOAL_MAX_FAILS checks in a row that ran and failed. */
export function failsCardMessage(check: GoalCheck, language: string): string {
  const l = lang(language);
  const intro =
    l === "tr"
      ? `Hedefin kontrol komutu art arda ${GOAL_MAX_FAILS} kez başarısız oldu (${check.ref}). Siz cevap verene kadar hedef kendiliğinden devam etmez.`
      : `The goal's check command failed ${GOAL_MAX_FAILS} times in a row (${check.ref}). The goal does not go on by itself until you answer.`;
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

export const criterionChangedLine = (language: string): string =>
  lang(language) === "tr" ? "Kriter değiştiği için bu soru kapandı." : "This question is closed: the criterion changed.";

export const goalEndedCardLine = (language: string): string =>
  lang(language) === "tr" ? "Hedef bittiği için bu soru kapandı." : "This question is closed: the goal ended.";

export const failsMoreLine = (language: string): string =>
  lang(language) === "tr" ? `Hedef ${GOAL_EXTRA_WAKES} uyanma daha kazandı ve kaldığı yerden sürüyor.` : `The goal may wake ${GOAL_EXTRA_WAKES} more times, and goes on where it stopped.`;

export const failsClosedLine = (language: string): string =>
  lang(language) === "tr" ? "Kontrol geçti; bu soru kapandı." : "The check passed; this question is closed.";

/** A tap on the command's card by someone who may not answer it: it runs on another member's computer. */
export const criterionForbiddenLine = (language: string): string =>
  lang(language) === "tr"
    ? "Bu komut, hedefi kuran kişinin bilgisayarında çalışır; yalnızca o kişi onaylayabilir."
    : "This command runs on the computer of the person who set the goal; only they can approve it.";

export const goalCardForbiddenLine = (language: string): string =>
  lang(language) === "tr"
    ? "Bu karta yalnızca hedefi kuran kişi ya da proje sahibi veya yöneticisi cevap verebilir."
    : "Only the person who set the goal, or a project owner or admin, can answer this card.";

/** The line the server puts before the coordinator's summary, so people see how the goal really ended. */
export function goalOutcomeLine(outcome: GoalOutcome, goal: Goal, language: string): string {
  const l = lang(language);
  const check = goal.check;
  if (outcome === "reached") {
    if (!goal.criterion?.command) {
      return l === "tr" ? "Ulaşıldı (koordinatörün kararı; kontrol komutu yok)." : "Reached (the coordinator's judgement; no check command).";
    }
    return l === "tr" ? `Ulaşıldı · kontrol komutu geçti (${check?.at}, ${check?.ref}).` : `Reached · the check command passed (${check?.at}, ${check?.ref}).`;
  }
  if (outcome === "unverified") {
    const why = !goal.criterion?.command
      ? l === "tr"
        ? "kontrol komutu yok"
        : "there is no check command"
      : !goal.criterion.approved
        ? l === "tr"
          ? "komut onaylanmadı, hiç çalışmadı"
          : "the command was not approved, so it never ran"
        : check?.output || (l === "tr" ? "kontrol çalışmadı" : "the check did not run");
    return l === "tr" ? `Doğrulanamadı: ${why}.` : `Not verified: ${why}.`;
  }
  if (outcome === "gave_up") {
    return l === "tr"
      ? `Vazgeçildi: son kontrol geçmedi (çıkış kodu ${check?.code ?? "?"}, ${check?.ref}).`
      : `Gave up: the last check failed (exit ${check?.code ?? "?"}, ${check?.ref}).`;
  }
  return l === "tr" ? "Durduruldu." : "Stopped.";
}

/** How the goal's last check went, for the system's own line when a goal ends by itself. */
export function goalCheckBrief(goal: Goal, language: string): string {
  const l = lang(language);
  if (!goal.criterion?.command) return "";
  const check = goal.check;
  if (!check) return l === "tr" ? " Son kontrol: henüz çalışmadı." : " Last check: none ran.";
  if (!check.ran) return l === "tr" ? " Son kontrol çalıştırılamadı." : " The last check could not run.";
  return check.passed ? (l === "tr" ? " Son kontrol geçti." : " The last check passed.") : l === "tr" ? " Son kontrol geçmedi." : " The last check failed.";
}

/** Why the server refuses finish_goal(reached), for the coordinator. */
export function reachedRefused(verdict: Exclude<GoalVerdict, "passed">): string {
  switch (verdict) {
    case "unapproved":
      return 'The goal\'s check command is not approved yet, so nothing ran. It is not reached: end the goal with outcome "unverified" and say the command was never approved.';
    case "none":
      return 'The goal\'s check command has not run yet. It is not reached: a check is starting now and you will be woken with its result; call finish_goal again then, or end the goal with outcome "unverified".';
    case "not-run":
      return 'The goal\'s check command could not run on the computer of the person who set the goal. It is not reached: end the goal with outcome "unverified" and say why.';
    case "stale":
      return 'The goal\'s branches or its criterion changed since the last check, so that result proves nothing any more. It is not reached: a new check is starting now and you will be woken with its result; call finish_goal again then, or end the goal with outcome "gave_up".';
    default:
      return 'The goal\'s check command failed. It is not reached: start the work that makes it pass, or end the goal with outcome "gave_up".';
  }
}

export const unverifiedRefused =
  'The goal\'s check command did run, so the goal is not unverified: end it with outcome "reached" when it passed, or "gave_up" when it failed.';

export const gaveUpRefused =
  'Outcome "gave_up" is for a check that ran and failed. The goal\'s check has not failed: use "reached" when it passed, or "unverified" when it could not run.';

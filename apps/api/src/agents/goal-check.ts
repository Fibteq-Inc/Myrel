import { type DecisionInput, formatDecision, type Goal, type GoalCheck, type GoalCheckReason, type GoalCriterion } from "@myrel/protocol";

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

/**
 * What a check ran on, in the reader's language: e.g. "main@1a2b3c4 + 2 dal" / "main@1a2b3c4 + 2 branches",
 * and how many pull requests from forks it left out.
 */
export function checkedText(check: Pick<GoalCheck, "base" | "branches" | "forks">, language: string): string {
  const l = lang(language);
  const base = check.base || (l === "tr" ? "varsayılan dal" : "the default branch");
  const merged = !check.branches ? base : l === "tr" ? `${base} + ${check.branches} dal` : `${base} + ${check.branches} branch${check.branches === 1 ? "" : "es"}`;
  if (!check.forks) return merged;
  return l === "tr"
    ? `${merged}; fork'tan gelen ${check.forks} PR dışarıda bırakıldı`
    : `${merged}; ${check.forks} pull request${check.forks === 1 ? "" : "s"} from a fork left out`;
}

/** One of the project's open pull requests, as a goal check sees it. `fork` is null when Myrel does not know yet. */
export type GoalPull = { threadId: string; branch: string; sha: string | null; number: number; fork: boolean | null };

/**
 * What a check of a goal merges: the branches of its threads' open pull requests, each at its head
 * commit (`heads`, sorted, tell whether a result still holds). A pull request whose branch is in a
 * fork is left out and only counted: the check runs on the computer of the person who set the goal,
 * and a fork's code is not the agents' to run there. A name git could read as an option is never sent
 * (git refuses such branch names anyway).
 */
export function goalBranches(
  pulls: GoalPull[],
  threadIds: Set<string>,
): { branches: { name: string; sha: string; pull: number }[]; heads: string[]; forks: number } {
  const goals = pulls.filter((p) => threadIds.has(p.threadId) && p.branch && !p.branch.startsWith("-") && !/\s/.test(p.branch));
  const open = goals.filter((p) => p.fork !== true);
  const branches = new Map(open.map((p) => [p.branch, { name: p.branch, sha: p.sha ?? "", pull: p.number }]));
  return { branches: [...branches.values()], heads: [...new Set(open.map((p) => p.sha ?? ""))].sort(), forks: goals.length - open.length };
}

const NOT_RUN: Record<Lang, Record<GoalCheckReason, string>> = {
  en: {
    "no-computer": "the person who set the goal has no computer connected to this project",
    offline: "their computer is offline",
    outdated: "myrel-runner on their computer is too old for it",
    "read-only": "their computer gives Myrel read-only access",
    "no-answer": "their computer did not answer in time",
  },
  tr: {
    "no-computer": "hedefi kuran kişinin bu projeye bağlı bilgisayarı yok",
    offline: "bilgisayarı çevrimdışı",
    outdated: "bilgisayarındaki myrel-runner bunun için eski",
    "read-only": "bilgisayarı Myrel'e yalnızca okuma izni veriyor",
    "no-answer": "bilgisayarı zamanında cevap vermedi",
  },
};

/** Why a check could not run, in the reader's language when Myrel knows the reason; else the computer's own words. */
export function notRunText(check: Pick<GoalCheck, "reason" | "output">, language: string): string {
  return check.reason ? NOT_RUN[lang(language)][check.reason] : check.output;
}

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
      ? `Yalnızca sen onaylarsan çalışır: varsayılan dalın geçici bir kopyasında (hedefin PR dalları birleştirilmiş olarak), en fazla ${GOAL_CHECK_TIMEOUT_SEC / 60} dakika. Başka hiçbir üye onaylayamaz. Kopya temizdir, bağımlılıklar kurulu değildir: gerekiyorsa kurulumu komuta ekle (ör. \`pnpm install && pnpm test\`).\n\nOnaylarsan bu komut, hedef sürdükçe her kontrolde yeniden sormadan çalışır. Bilgisayarının erişim düzeyi "Tam yetki" olmasa da korumasız (CLI'ların sandbox'ı dışında) çalışır ve PR dallarındaki kodu da (testler, kurulum betikleri) çalıştırır. Ajanların bu dallara koyduğu her kod onunla birlikte senin bilgisayarında çalışır; fork'lardan gelen PR'lar dışarıda bırakılır. Yalnızca "Sadece okusun" düzeyinde hiç çalışmaz.`
      : `It runs only if you approve it: in a throwaway copy of the default branch (with the goal's pull request branches merged in), for at most ${GOAL_CHECK_TIMEOUT_SEC / 60} minutes. No other member can approve it. The copy is clean, with no dependencies installed: if it needs them, put the install in the command (e.g. \`pnpm install && pnpm test\`).\n\nOnce approved, it runs at every check while the goal lasts, without asking again. It runs unprotected (outside the CLIs' sandbox) even when your computer's access level is not "Full access", and it runs the code on the pull request branches too (tests, install scripts). Whatever code the agents put on those branches runs on your computer with it; pull requests from forks are left out. Only under "Only read" does it never run.`;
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
      ? `Hedefin kontrol komutu art arda ${GOAL_MAX_FAILS} kez başarısız oldu (${checkedText(check, "tr")}). Sen cevap verene kadar hedef kendiliğinden devam etmez.`
      : `The goal's check command failed ${GOAL_MAX_FAILS} times in a row (${checkedText(check, "en")}). The goal does not go on by itself until you answer.`;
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
    const what = check ? ` (${checkedText(check, l)})` : "";
    return l === "tr" ? `Ulaşıldı · kontrol komutu geçti${what}.` : `Reached · the check command passed${what}.`;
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
        : check
          ? notRunText(check, l)
          : l === "tr"
            ? "kontrol çalışmadı"
            : "the check did not run";
    return l === "tr" ? `Doğrulanamadı: ${why}.` : `Not verified: ${why}.`;
  }
  if (outcome === "gave_up") {
    return l === "tr"
      ? `Vazgeçildi: son kontrol geçmedi (çıkış kodu ${check?.code ?? "?"}${check ? `, ${checkedText(check, "tr")}` : ""}).`
      : `Gave up: the last check failed (exit ${check?.code ?? "?"}${check ? `, ${checkedText(check, "en")}` : ""}).`;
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

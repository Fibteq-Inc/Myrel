import { useT } from "@myrel/i18n/react";
import { chosenOption, type Decision, type DecisionAnswer, MAX_OWN_ANSWER } from "@myrel/protocol";
import { Check, CircleCheck, CornerDownLeft, PenLine, TriangleAlert } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { cn } from "../../lib/ui";
import { DecisionTip, useDecisionTip } from "./tips";

/**
 * A tap shows on the card at once, before its message comes back from the server: the label, as
 * long as the answer is still the one it replaced (`was`). An answer that came in from elsewhere
 * since then wins.
 */
type Tapped = { label: string; was: DecisionAnswer | undefined };
const shownAnswer = (answer: DecisionAnswer | undefined, tapped: Tapped | undefined) =>
  tapped && answer === tapped.was ? tapped.label : answer;

/**
 * A question with 2 to 4 options, one recommended. Picking an option sends
 * its label as the person's reply. Once answered, the card shows the pick.
 * An agent's own question (fromAgent) also takes the person's own words, and its answer can be changed.
 */
export function DecisionCard({
  decision,
  answer,
  onChoose,
}: {
  decision: Decision;
  /** The reply that answered it; null when a message of the person's closed several cards at once. */
  answer?: DecisionAnswer;
  /** Missing when the viewer cannot answer here (e.g. read-only). */
  onChoose?: (label: string) => void;
}) {
  const titleId = useId();
  const tip = useDecisionTip();
  const [tapped, setTapped] = useState<Tapped>();
  const [changing, setChanging] = useState(false);
  const shown = shownAnswer(answer, tapped);
  const showTip = tip.due && shown === undefined && !!onChoose;
  const canChange = !!decision.fromAgent && !!onChoose;

  // Answered: the question and the pick, so the conversation moves on.
  if (shown !== undefined && !changing) {
    return (
      <AnsweredCard>
        <AnsweredLine decision={decision} answer={shown} titleId={titleId} onChange={canChange ? () => setChanging(true) : undefined} />
      </AnsweredCard>
    );
  }

  const pick = (label: string) => {
    setChanging(false);
    // The same answer again changes nothing.
    if (shown !== undefined && label.trim() === (shown ?? "").trim()) return;
    if (showTip) tip.seen();
    setTapped({ label, was: answer });
    onChoose?.(label);
  };
  return (
    <QuestionCard
      decision={decision}
      titleId={titleId}
      onPick={onChoose && pick}
      chosen={changing ? chosenOption(decision, shown) : -1}
      onCancel={changing ? () => setChanging(false) : undefined}
      own={decision.fromAgent && onChoose ? <OwnAnswer key={changing ? "change" : "open"} onSend={pick} /> : undefined}
      foot={showTip ? <DecisionTip onSeen={tip.seen} /> : undefined}
    />
  );
}

/**
 * Questions an agent asked together, answered one by one in a single card: the answered ones as a
 * line each on top, the current one with its options. Numbered steps show where the person is; an
 * answered one opens again on a click. Each pick goes as the person's reply to that question alone.
 */
export function DecisionSteps({
  decisions,
  answers,
  onChoose,
}: {
  decisions: Decision[];
  /** What answered each question, in order (decisionState); undefined while open. */
  answers?: readonly (DecisionAnswer | undefined)[];
  /** `card`: which of the questions the option is on. Missing when the viewer cannot answer here. */
  onChoose?: (label: string, card: number) => void;
}) {
  const t = useT();
  const titleId = useId();
  const tip = useDecisionTip();
  // A tap moves on to the next question at once, before its message comes back from the server.
  const [tapped, setTapped] = useState<Record<number, Tapped>>({});
  // An answered question opened again to change its answer.
  const [editing, setEditing] = useState<number | null>(null);
  const given = decisions.map((_, i) => shownAnswer(answers?.[i], tapped[i]));
  const current = editing ?? given.findIndex((a) => a === undefined);
  const canChange = (i: number) => !!decisions[i]!.fromAgent && !!onChoose;
  const lines = decisions.flatMap((decision, i) => {
    const answer = given[i];
    if (answer === undefined || i === current) return [];
    const change = canChange(i) ? () => setEditing(i) : undefined;
    return [<AnsweredLine key={i} decision={decision} answer={answer} titleId={`${titleId}-${i}`} onChange={change} />];
  });

  // Every question answered: their lines, so the conversation moves on.
  if (current < 0) return <AnsweredCard label={t("decision.answered")}>{lines}</AnsweredCard>;

  const decision = decisions[current]!;
  const showTip = tip.due && !!onChoose && editing === null;
  const pick = (label: string) => {
    setEditing(null);
    const before = given[current];
    if (before !== undefined && label.trim() === (before ?? "").trim()) return;
    if (showTip) tip.seen();
    setTapped((was) => ({ ...was, [current]: { label, was: answers?.[current] } }));
    onChoose?.(label, current);
  };
  return (
    <QuestionCard
      key={current}
      decision={decision}
      titleId={titleId}
      steps={{
        current,
        questions: decisions.map((d) => d.question),
        done: given.map((a) => a !== undefined),
        onGo: (i) => (canChange(i) ? setEditing(i) : undefined),
      }}
      answered={lines.length > 0 ? lines : undefined}
      onPick={onChoose && pick}
      chosen={editing !== null ? chosenOption(decision, given[current]) : -1}
      onCancel={editing !== null ? () => setEditing(null) : undefined}
      own={decision.fromAgent && onChoose ? <OwnAnswer key={`${current}-${editing}`} onSend={pick} /> : undefined}
      foot={showTip ? <DecisionTip onSeen={tip.seen} /> : undefined}
    />
  );
}

/** Where a card stands among the questions asked together. */
export type Steps = {
  current: number;
  questions: string[];
  /** Which of them have an answer. */
  done: boolean[];
  /** Opens an answered one again; missing (or doing nothing) where answers cannot change. */
  onGo?: (index: number) => void;
};

/**
 * One open question as a card: a quiet frame (red only for a step that cannot be undone), a line
 * saying it waits (and which step it is), what was answered before, the question, then its options
 * as numbered rows: the keys 1 to 4 pick them while the card has focus.
 */
export function QuestionCard({
  decision,
  titleId,
  head,
  lead,
  steps,
  answered,
  onPick,
  chosen = -1,
  onCancel,
  own,
  foot,
  waiting = true,
}: {
  decision: Decision;
  titleId: string;
  /** Says it waits for an answer; off where the list around it already says so (the home page). */
  waiting?: boolean;
  /** Above everything, edge to edge (where the card comes from, on the home page). */
  head?: ReactNode;
  /** Above the question (why it is asked, on the home page). */
  lead?: ReactNode;
  steps?: Steps;
  answered?: ReactNode;
  onPick?: (label: string) => void;
  /** An answer being changed: its option is marked. */
  chosen?: number;
  /** Closes an answered question opened again, keeping its answer. */
  onCancel?: () => void;
  own?: ReactNode;
  foot?: ReactNode;
}) {
  const t = useT();
  const danger = !!decision.danger;
  const multi = !!steps && steps.questions.length > 1;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onPick || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    const option = decision.options[Number(e.key) - 1];
    if (!/^[1-9]$/.test(e.key) || !option) return;
    e.preventDefault();
    onPick(option.label);
  };
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      className={cn("flex flex-col overflow-hidden rounded-xl border bg-raised", danger ? "border-bad-line" : "border-edge")}
    >
      {head}
      <div className="flex flex-col gap-3 p-3.5">
        {(danger || waiting || multi || onCancel) && (
          <div className="flex min-h-[22px] flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
            {danger ? (
              <span className="flex items-center gap-1.5 rounded-full bg-bad-soft px-2 py-0.5 font-medium text-bad">
                <TriangleAlert size={12} aria-hidden="true" />
                {t("decision.danger")}
              </span>
            ) : waiting ? (
              <span className="flex items-center gap-1.5 text-muted">
                <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
                {t("decision.waiting")}
              </span>
            ) : null}
            {onCancel && (
              <button type="button" onClick={onCancel} className="rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-fg">
                {t("decision.changeCancel")}
              </button>
            )}
            {multi && <StepPills steps={steps} />}
          </div>
        )}
        {answered && <div className="flex flex-col gap-2.5 border-b border-line pb-3">{answered}</div>}
        {lead}
        <div id={titleId} aria-live={steps ? "polite" : undefined} className="break-words text-[15.5px] font-semibold leading-snug text-fg">
          {decision.question}
        </div>
        <OptionRows decision={decision} chosen={chosen} onPick={onPick} />
        {own}
        {foot}
      </div>
    </div>
  );
}

/** "Question 2 of 3" and a numbered mark per question: the current one filled, answered ones checked (and opened again on a click). */
function StepPills({ steps }: { steps: Steps }) {
  const t = useT();
  const { current, questions, done, onGo } = steps;
  return (
    <span className="ml-auto flex items-center gap-2 text-subtle">
      {t("decision.step", { n: current + 1, total: questions.length })}
      <span className="flex items-center gap-1">
        {questions.map((question, i) => {
          const answered = done[i] && i !== current;
          const cls = cn(
            "flex h-[22px] min-w-[22px] items-center justify-center rounded-full px-1.5 text-[11px] font-medium",
            i === current ? "bg-fg text-ground" : answered ? "bg-accent-soft text-accent" : "border border-line text-subtle",
          );
          const mark = answered ? <Check size={11} strokeWidth={3} aria-hidden="true" /> : i + 1;
          return answered && onGo ? (
            <button
              key={i}
              type="button"
              onClick={() => onGo(i)}
              title={question}
              aria-label={t("decision.goBack", { n: i + 1, question })}
              className={cn(cls, "outline-none hover:ring-1 hover:ring-accent focus-visible:ring-1 focus-visible:ring-accent")}
            >
              {mark}
            </button>
          ) : (
            <span key={i} title={question} aria-hidden="true" className={cls}>
              {mark}
            </span>
          );
        })}
      </span>
    </span>
  );
}

/** A card whose questions are all answered: their lines, quiet. */
function AnsweredCard({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2.5 rounded-xl border border-line bg-raised px-3.5 py-3 text-sm">
      {children}
    </div>
  );
}

/**
 * One answered question: the question small, the pick under it (the person's own words in quotes, or
 * that a message answered it), with a way to change it when it can be.
 */
export function AnsweredLine({
  decision,
  answer,
  titleId,
  onChange,
}: {
  decision: Decision;
  answer: DecisionAnswer;
  titleId?: string;
  onChange?: () => void;
}) {
  const t = useT();
  const chosen = chosenOption(decision, answer);
  const own = chosen < 0 && !!answer;
  const picked = chosen >= 0 ? decision.options[chosen]!.label : (answer ?? t("decision.inMessage"));
  const short = picked.length > 240 ? `${picked.slice(0, 240)}…` : picked;
  return (
    <div className="flex items-start gap-2.5">
      <CircleCheck size={15} className="mt-0.5 flex-none text-accent" aria-label={t("decision.answered")} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span id={titleId} className="break-words text-[12.5px] leading-snug text-subtle">
          {decision.question}
        </span>
        <span
          title={picked.length > 240 ? picked : undefined}
          className={cn(
            "whitespace-pre-wrap break-words text-[13.5px] leading-snug",
            answer === null ? "text-subtle" : own ? "italic text-fg" : "font-medium text-fg",
          )}
        >
          {own ? `“${short}”` : short}
        </span>
      </div>
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          aria-label={`${t("decision.change")}: ${decision.question}`}
          className="flex-none rounded-md px-2 py-0.5 text-xs text-link transition-colors hover:bg-hover"
        >
          {t("decision.change")}
        </button>
      )}
    </div>
  );
}

/**
 * A question's options as numbered rows in one frame; the recommended one carries a badge (grey on a
 * card that cannot be undone, so the only red there is the warning), and `chosen` (an answer being
 * changed) is marked. Without `onPick` they cannot be clicked.
 */
export function OptionRows({ decision, chosen = -1, onPick }: { decision: Decision; chosen?: number; onPick?: (label: string) => void }) {
  const t = useT();
  const danger = !!decision.danger;
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-line">
      {decision.options.map((option, i) => {
        const recommended = i === decision.recommended;
        const picked = i === chosen;
        return (
          <button
            key={option.label}
            type="button"
            disabled={!onPick}
            aria-pressed={chosen >= 0 ? picked : undefined}
            onClick={() => onPick?.(option.label)}
            className={cn(
              "flex items-start gap-3 border-b border-line px-3 py-2.5 text-left outline-none transition-colors last:border-b-0 focus-visible:bg-hover",
              recommended && !danger && "bg-accent-soft/30",
              picked && "bg-accent-soft/60",
              onPick ? "cursor-pointer hover:bg-hover" : "cursor-default",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex size-[22px] flex-none items-center justify-center rounded-md border font-mono text-[11px]",
                picked ? "border-accent bg-accent text-ground" : "border-edge bg-ground text-muted",
              )}
            >
              {i + 1}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="break-words text-[14px] font-semibold leading-snug text-fg">{option.label}</span>
                {recommended && (
                  <span className={cn("flex-none rounded-full px-2 py-px text-[11px] font-medium", danger ? "bg-hover text-muted" : "bg-accent-soft text-accent")}>
                    {t("decision.recommended")}
                  </span>
                )}
              </span>
              {option.consequence && <span className="break-words text-[13px] leading-snug text-muted">{option.consequence}</span>}
            </span>
            {picked && <Check size={16} className="mt-0.5 flex-none text-accent" aria-label={t("decision.chosen")} />}
          </button>
        );
      })}
    </div>
  );
}

/** "Or write your own answer": a field in the card whose text answers this question alone. */
function OwnAnswer({ onSend }: { onSend: (text: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 rounded-lg border border-line bg-field px-3 py-2 text-left text-[13px] text-subtle transition-colors hover:border-edge hover:text-muted"
      >
        <PenLine size={14} aria-hidden="true" />
        {t("decision.own")}
      </button>
    );
  }
  const submit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (text.trim()) onSend(text.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border border-accent bg-field p-2">
      <textarea
        // Opened by the person's own click, to type at once.
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
          if (e.key === "Escape") setOpen(false);
        }}
        maxLength={MAX_OWN_ANSWER}
        rows={2}
        aria-label={t("decision.own")}
        placeholder={t("decision.ownPlaceholder")}
        className="w-full resize-y bg-transparent px-1 text-sm text-fg outline-none placeholder:text-subtle"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-xs text-subtle">
          <CornerDownLeft size={12} aria-hidden="true" />
          {t("decision.ownHint")}
        </span>
        <span className="flex gap-1">
          <button type="button" onClick={() => setOpen(false)} className="rounded-md px-2.5 py-1 text-[13px] text-muted hover:bg-hover hover:text-fg">
            {t("decision.changeCancel")}
          </button>
          <button
            type="submit"
            disabled={!text.trim()}
            className="rounded-md bg-accent px-3 py-1 text-[13px] font-medium text-ground hover:bg-accent-hover disabled:opacity-50"
          >
            {t("decision.ownSend")}
          </button>
        </span>
      </div>
    </form>
  );
}

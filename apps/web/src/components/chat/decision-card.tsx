import { useT } from "@myrel/i18n/react";
import { chosenOption, type Decision, type DecisionAnswer, MAX_OWN_ANSWER } from "@myrel/protocol";
import { CircleCheck, CircleHelp, PenLine, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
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
  const t = useT();
  const titleId = useId();
  const danger = !!decision.danger;
  const tip = useDecisionTip();
  const [tapped, setTapped] = useState<Tapped>();
  const [changing, setChanging] = useState(false);
  const shown = shownAnswer(answer, tapped);
  const showTip = tip.due && shown === undefined && !!onChoose;
  const canChange = !!decision.fromAgent && !!onChoose;

  // Answered: one line with the question and the pick, so the conversation moves on.
  if (shown !== undefined && !changing) {
    return (
      <div role="group" aria-labelledby={titleId} className="rounded-xl border border-line bg-raised px-3.5 py-2.5 text-sm">
        <AnsweredLine decision={decision} answer={shown} titleId={titleId} onChange={canChange ? () => setChanging(true) : undefined} />
      </div>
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
    <div
      role="group"
      aria-labelledby={titleId}
      className={cn("flex flex-col gap-2.5 rounded-xl border p-3.5", danger ? "border-bad-line bg-bad-soft" : "border-warn-line bg-warn-soft")}
    >
      <div className={cn("flex items-center gap-2 text-xs", danger ? "text-bad" : "text-warn")}>
        {danger ? <TriangleAlert size={14} aria-hidden="true" /> : <CircleHelp size={14} aria-hidden="true" />}
        {danger ? t("decision.danger") : t("decision.yourCall")}
        {changing && <CancelChange onCancel={() => setChanging(false)} />}
      </div>
      <div id={titleId} className="font-medium text-fg">
        {decision.question}
      </div>
      <OptionList decision={decision} chosen={changing ? chosenOption(decision, shown) : -1} onPick={onChoose && pick} />
      {decision.fromAgent && onChoose && <OwnAnswer key={changing ? "change" : "open"} onSend={pick} />}
      {showTip && <DecisionTip onSeen={tip.seen} />}
    </div>
  );
}

/**
 * Questions an agent asked together, answered one by one in a single card: the answered ones as a
 * line each on top, the current one with its options, the ones still to come by their question.
 * Each pick goes as the person's reply to that question alone. An answered question of an agent's
 * own can be opened again and changed.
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
  const lines = decisions.flatMap((decision, i) => {
    const answer = given[i];
    if (answer === undefined || i === current) return [];
    const change = decision.fromAgent && onChoose ? () => setEditing(i) : undefined;
    return [<AnsweredLine key={i} decision={decision} answer={answer} titleId={`${titleId}-${i}`} onChange={change} />];
  });

  // Every question answered: their lines, so the conversation moves on.
  if (current < 0) {
    return (
      <div role="group" aria-label={t("decision.answered")} className="flex flex-col gap-2 rounded-xl border border-line bg-raised px-3.5 py-2.5 text-sm">
        {lines}
      </div>
    );
  }

  const decision = decisions[current]!;
  const danger = !!decision.danger;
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
    <div
      role="group"
      aria-labelledby={titleId}
      className={cn("flex flex-col gap-2.5 rounded-xl border p-3.5", danger ? "border-bad-line bg-bad-soft" : "border-warn-line bg-warn-soft")}
    >
      <div className={cn("flex items-center gap-2 text-xs", danger ? "text-bad" : "text-warn")}>
        {danger ? <TriangleAlert size={14} aria-hidden="true" /> : <CircleHelp size={14} aria-hidden="true" />}
        <span>
          {danger ? t("decision.danger") : t("decision.yourCall")} · {t("decision.step", { n: current + 1, total: decisions.length })}
        </span>
        {editing !== null && <CancelChange onCancel={() => setEditing(null)} />}
        <span className={cn("flex gap-1", editing === null && "ml-auto")} aria-hidden="true">
          {decisions.map((_, i) => (
            <span key={i} className={cn("h-1 w-4 rounded-full", given[i] !== undefined || i === current ? "bg-warn" : "bg-warn-line")} />
          ))}
        </span>
      </div>
      {lines.length > 0 && <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-raised px-3 py-2 text-sm">{lines}</div>}
      <div id={titleId} aria-live="polite" className="font-medium text-fg">
        {decision.question}
      </div>
      <OptionList
        key={current}
        decision={decision}
        chosen={editing !== null ? chosenOption(decision, given[current]) : -1}
        onPick={onChoose && pick}
      />
      {decision.fromAgent && onChoose && <OwnAnswer key={`${current}-${editing}`} onSend={pick} />}
      {decisions.map((next, i) =>
        i > current && given[i] === undefined ? (
          <div key={i} className="rounded-lg border border-dashed border-frame px-3 py-2 text-[13px] text-subtle">
            {i + 1}. {next.question}
          </div>
        ) : null,
      )}
      {showTip && <DecisionTip onSeen={tip.seen} />}
    </div>
  );
}

/** Closes an answered card opened again, keeping its answer. */
function CancelChange({ onCancel }: { onCancel: () => void }) {
  const t = useT();
  return (
    <button type="button" onClick={onCancel} className="ml-auto rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-fg">
      {t("decision.changeCancel")}
    </button>
  );
}

/** One answered question: the question and the pick (or that a message answered it), with a way to change it when it can be. */
function AnsweredLine({
  decision,
  answer,
  titleId,
  onChange,
}: {
  decision: Decision;
  answer: DecisionAnswer;
  titleId: string;
  onChange?: () => void;
}) {
  const t = useT();
  const chosen = chosenOption(decision, answer);
  const picked = chosen >= 0 ? decision.options[chosen]!.label : (answer ?? t("decision.inMessage"));
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <CircleCheck size={14} className="flex-none text-accent" aria-label={t("decision.answered")} />
      <span id={titleId} className="min-w-0 text-muted">
        {decision.question}
      </span>
      <span
        className={cn("ml-auto min-w-0 break-words", answer === null ? "text-subtle" : "font-medium text-fg")}
        title={picked.length > 160 ? picked : t("decision.chosen")}
      >
        {picked.length > 160 ? `${picked.slice(0, 160)}…` : picked}
      </span>
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          aria-label={`${t("decision.change")}: ${decision.question}`}
          className="rounded-md border border-line px-2 py-0.5 text-xs text-muted transition-colors hover:border-edge hover:text-fg"
        >
          {t("decision.change")}
        </button>
      )}
    </div>
  );
}

/**
 * A question's options; the recommended one stands out, and `chosen` (an answer being changed) is
 * marked. Without `onPick` they cannot be tapped.
 */
function OptionList({ decision, chosen = -1, onPick }: { decision: Decision; chosen?: number; onPick?: (label: string) => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      {decision.options.map((option, i) => {
        const recommended = i === decision.recommended;
        return (
          <button
            key={option.label}
            type="button"
            disabled={!onPick}
            aria-pressed={chosen >= 0 ? i === chosen : undefined}
            onClick={() => onPick?.(option.label)}
            className={cn(
              "flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
              recommended ? "border-warn bg-warn-strong hover:bg-warn-hover" : "border-frame bg-option hover:bg-hover",
              i === chosen && "ring-2 ring-accent",
              onPick ? "cursor-pointer" : "cursor-default",
            )}
          >
            <span className="flex items-center gap-2 font-medium text-fg">
              {option.label}
              {recommended && <span className="text-xs font-normal text-warn">{t("decision.recommended")}</span>}
              {i === chosen && <CircleCheck size={14} className="ml-auto text-accent" aria-label={t("decision.chosen")} />}
            </span>
            {option.consequence && <span className="text-[13px] text-muted">{option.consequence}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** "Write my own answer": a field in the card whose text answers this question alone. */
function OwnAnswer({ onSend }: { onSend: (text: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 rounded-lg border border-dashed border-frame px-3 py-2 text-left text-[13px] text-muted transition-colors hover:border-edge hover:text-fg"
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
    <form onSubmit={submit} className="flex flex-col gap-2">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: opened by the person's own click, to type at once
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
        className="w-full resize-y rounded-lg border border-edge bg-raised px-3 py-2 text-sm text-fg outline-none placeholder:text-subtle focus:border-accent"
      />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2.5 py-1 text-[13px] text-muted hover:bg-hover hover:text-fg">
          {t("decision.changeCancel")}
        </button>
        <button
          type="submit"
          disabled={!text.trim()}
          className="rounded-lg bg-accent px-3 py-1 text-[13px] font-medium text-ground hover:bg-accent-hover disabled:opacity-50"
        >
          {t("decision.ownSend")}
        </button>
      </div>
    </form>
  );
}

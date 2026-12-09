import { useT } from "@myrel/i18n/react";
import { GOAL_COMMAND_PATTERN, type GoalCriterionInput, type UsageBudget } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Clock, Coins, Plus, Target, Terminal, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { projectSettingsQuery } from "../../lib/api";
import { useFormat } from "../../lib/format";
import { Button, cn, GhostButton, Input } from "../../lib/ui";
import { BudgetInputs } from "../budget-inputs";

/** What the goal form sends: the goal, and the message that shows it in the project chat. */
export type GoalFormResult = {
  body: string;
  text: string;
  until: string;
  budget: UsageBudget | null;
  criterion: GoalCriterionInput | null;
  approve: boolean;
};

type Until = "2h" | "evening" | "morning" | "custom";
type Section = "until" | "budget" | "command" | null;

const HOUR = 60 * 60 * 1000;
const MAX_MS = 24 * HOUR;

/** The next time the clock shows `hour`:00 here, today or tomorrow. */
function nextAt(hour: number, now: Date): Date {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

/** A date as a datetime-local input shows it, in local time. */
function localInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function endOf(choice: Until, custom: string, now: Date): Date | null {
  if (choice === "2h") return new Date(now.getTime() + 2 * HOUR);
  if (choice === "evening") return nextAt(20, now);
  if (choice === "morning") return nextAt(8, now);
  const at = new Date(custom);
  return Number.isNaN(at.getTime()) || at.getTime() <= now.getTime() ? null : at;
}

/**
 * The goal form, in place of the message box: the goal and what counts as done are open; the end
 * time, the budget and a check command sit behind small buttons. A check command needs the person's
 * consent here, since it runs on their computer at every check; that consent is its approval.
 */
export function GoalForm({
  projectId,
  initialText = "",
  replaces,
  tools,
  onSubmit,
  onClose,
}: {
  projectId: string;
  initialText?: string;
  /** A goal is open: this one takes its place. */
  replaces: boolean;
  /** Shown by the buttons, as under the message box: the CLI picker, whose pick the goal's threads run with. */
  tools?: ReactNode;
  onSubmit: (goal: GoalFormResult) => void;
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const { data: settings } = useQuery(projectSettingsQuery(projectId));
  const [text, setText] = useState(initialText);
  const [done, setDone] = useState("");
  const [until, setUntil] = useState<Until>("morning");
  const [custom, setCustom] = useState(() => localInput(nextAt(8, new Date())));
  // Filled in with the project's goal budget once the settings are in, unless the person changed it.
  const [budget, setBudget] = useState<UsageBudget | null | undefined>(undefined);
  const shownBudget = budget === undefined ? (settings?.goalBudget ?? null) : budget;
  const [command, setCommand] = useState("");
  const [consent, setConsent] = useState(false);
  const [open, setOpen] = useState<Section>(null);
  const goalRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = goalRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const now = new Date();
  const end = endOf(until, custom, now);
  const evening = nextAt(20, now);
  const commandText = command.trim();
  const commandOk = !commandText || (GOAL_COMMAND_PATTERN.test(commandText) && commandText.length <= 500);
  const ready = !!text.trim() && !!end && commandOk && (!commandText || consent);
  const budgetLabel =
    shownBudget && (shownBudget.tokens != null || shownBudget.costMicros != null)
      ? [
          shownBudget.tokens != null ? t("goalForm.budgetTokens", { tokens: format.tokens(shownBudget.tokens) }) : null,
          shownBudget.costMicros != null ? format.cost(shownBudget.costMicros) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : t("goalForm.budgetNone");
  const untilLabel = {
    "2h": t("goalForm.until2h"),
    evening: t("goalForm.untilEvening"),
    morning: t("goalForm.untilMorning"),
    custom: end ? format.dateTime(end.toISOString()) : t("goalForm.untilCustom"),
  }[until];

  function submit() {
    if (!ready) return;
    // The end is read again at the moment it is sent, so "2 hours" means two hours from now.
    const at = endOf(until, custom, new Date());
    if (!at) return;
    const capped = new Date(Math.min(at.getTime(), Date.now() + MAX_MS));
    const criterion = done.trim() ? { text: done.trim(), command: commandText || null } : commandText ? { text: commandText, command: commandText } : null;
    const limit = shownBudget && (shownBudget.tokens != null || shownBudget.costMicros != null) ? shownBudget : null;
    const lines = [
      `**${t("goalForm.bodyGoal")}:** ${text.trim()}`,
      done.trim() ? `**${t("goalForm.bodyDone")}:** ${done.trim()}` : null,
      commandText ? `**${t("goalForm.bodyCommand")}:** \`${commandText}\`` : null,
      `**${t("goalForm.bodyUntil")}:** ${format.dateTime(capped.toISOString())}${limit ? ` · **${t("goalForm.bodyBudget")}:** ${budgetLabel}` : ""}`,
    ];
    onSubmit({
      body: lines.filter(Boolean).join("\n"),
      text: text.trim(),
      until: capped.toISOString(),
      budget: limit,
      criterion,
      approve: !!commandText && consent,
    });
  }

  const toggle = (section: Exclude<Section, null>) => setOpen((s) => (s === section ? null : section));

  return (
    <form
      className="px-4 pb-4 pt-2 sm:px-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        // A menu inside the form (the CLI picker) handles its own Escape first.
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex max-h-[min(640px,75dvh)] flex-col rounded-2xl border border-accent/50 bg-raised shadow-[0_8px_24px_rgba(0,0,0,0.25)] light:shadow-[0_8px_24px_rgba(20,20,30,0.08)]">
        <div className="min-h-0 overflow-y-auto px-4 pt-3.5 pb-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                <Target size={16} className="text-accent" aria-hidden="true" />
                {t("goalForm.title")}
              </h2>
              <p className="mt-1 text-xs text-muted">
                {t("goalForm.subtitle")} {replaces && <span className="text-fg">{t("goalForm.replaces")}</span>}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("goalForm.cancel")}
              className="flex size-7 flex-none items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <X size={16} />
            </button>
          </div>

          <div className="mt-3 space-y-2.5">
            <Area
              ref={goalRef}
              value={text}
              onChange={setText}
              placeholder={t("goalForm.goal")}
              onEnter={submit}
              maxLength={2000}
            />
            <Area value={done} onChange={setDone} placeholder={t("goalForm.done")} onEnter={submit} maxLength={2000} />
            <div className="flex flex-wrap gap-1.5">
              <Pill icon={<Clock size={14} />} label={untilLabel} active={open === "until"} onClick={() => toggle("until")} chevron />
              <Pill icon={<Coins size={14} />} label={budgetLabel} active={open === "budget"} onClick={() => toggle("budget")} chevron />
              <Pill
                icon={commandText ? <Terminal size={14} /> : <Plus size={14} />}
                label={commandText ? commandText : t("goalForm.command")}
                active={open === "command"}
                onClick={() => toggle("command")}
                mono={!!commandText}
              />
            </div>

            {open === "until" && (
              <div className="space-y-2 rounded-xl border border-line bg-ground/60 p-3">
                <div className="flex flex-wrap gap-1.5">
                  {(["2h", "evening", "morning", "custom"] as const).map((choice) =>
                    // Evening is gone once it is that late: tomorrow evening is what "another time" is for.
                    choice === "evening" && evening.getDate() !== now.getDate() ? null : (
                      <Chip key={choice} selected={until === choice} onClick={() => setUntil(choice)}>
                        {
                          {
                            "2h": t("goalForm.until2h"),
                            evening: t("goalForm.untilEvening"),
                            morning: t("goalForm.untilMorning"),
                            custom: t("goalForm.untilCustom"),
                          }[choice]
                        }
                      </Chip>
                    ),
                  )}
                </div>
                {until === "custom" && (
                  <Input
                    type="datetime-local"
                    value={custom}
                    min={localInput(now)}
                    max={localInput(new Date(now.getTime() + MAX_MS))}
                    onChange={(e) => setCustom(e.target.value)}
                    className="w-auto"
                  />
                )}
                {end && <p className="text-xs text-subtle">{t("goalForm.untilAt", { time: format.dateTime(new Date(Math.min(end.getTime(), now.getTime() + MAX_MS)).toISOString()) })}</p>}
              </div>
            )}

            {open === "budget" && (
              <div className="space-y-2 rounded-xl border border-line bg-ground/60 p-3">
                <BudgetInputs value={shownBudget} onChange={setBudget} />
                <p className="text-xs text-subtle">{t("goalForm.budgetHint")}</p>
              </div>
            )}

            {open === "command" && (
              <div className="space-y-2 rounded-xl border border-line bg-ground/60 p-3">
                <div className="relative">
                  <Terminal size={16} className="pointer-events-none absolute left-3 top-2.5 text-subtle" aria-hidden="true" />
                  <Input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="pnpm test"
                    maxLength={500}
                    aria-label={t("goalForm.command")}
                    aria-invalid={!commandOk}
                    className={cn("pl-9 font-mono text-[13px]", !commandOk && "border-danger")}
                    autoFocus
                  />
                </div>
                <p className="text-xs text-subtle">{t("goalForm.commandHint")}</p>
                {commandText && (
                  <label className="flex items-start gap-2 rounded-lg border border-edge bg-raised px-3 py-2 text-xs text-muted">
                    <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-4 flex-none accent-[var(--color-accent)]" />
                    <span>{t("goalForm.consent")}</span>
                  </label>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-none items-center gap-3 border-t border-line px-4 py-2.5">
          {tools && <div className="flex flex-none items-center gap-1">{tools}</div>}
          <span className="hidden min-w-0 flex-1 truncate text-xs text-subtle sm:block">{t("goalForm.typeHint")}</span>
          <div className="ml-auto flex gap-2">
            <GhostButton type="button" onClick={onClose} className="h-9 px-3">
              {t("goalForm.cancel")}
            </GhostButton>
            <Button type="submit" disabled={!ready}>
              <Target size={16} aria-hidden="true" />
              {t("goalForm.start")}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

function Area({
  ref,
  value,
  onChange,
  placeholder,
  onEnter,
  maxLength,
}: {
  ref?: React.Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  onEnter: () => void;
  maxLength: number;
}) {
  return (
    <textarea
      ref={ref}
      rows={2}
      value={value}
      maxLength={maxLength}
      aria-label={placeholder}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      // Enter starts the goal, as it sends a message; Shift+Enter breaks the line.
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onEnter();
        }
      }}
      className="block w-full resize-none rounded-lg border border-edge bg-ground px-3 py-2 text-sm text-fg outline-none placeholder:text-subtle focus:border-accent"
    />
  );
}

function Pill({
  icon,
  label,
  active,
  onClick,
  chevron,
  mono,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  chevron?: boolean;
  mono?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={active}
      className={cn(
        "inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-[13px]",
        active ? "border-accent bg-accent-soft text-fg" : "border-edge bg-ground text-muted hover:bg-hover hover:text-fg",
      )}
    >
      <span className="flex-none">{icon}</span>
      <span className={cn("truncate", mono && "font-mono text-[12px]")}>{label}</span>
      {chevron && <ChevronDown size={14} className={cn("flex-none transition-transform", active && "rotate-180")} />}
    </button>
  );
}

function Chip({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "inline-flex h-8 items-center rounded-full border px-3 text-[13px]",
        selected ? "border-accent bg-accent-soft text-fg" : "border-edge bg-raised text-muted hover:bg-hover hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}

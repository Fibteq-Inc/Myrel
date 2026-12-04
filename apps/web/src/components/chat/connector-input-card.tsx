import { useT } from "@myrel/i18n/react";
import { type ConnectorInputCard as Card, type InputField, type InputValue, inputValueText } from "@myrel/protocol";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, CircleSlash, Clock, ExternalLink, MessageCircleQuestion } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api } from "../../lib/api";
import { cn, errorMessage } from "../../lib/ui";

const control = "h-9 w-full rounded-lg border border-edge bg-panel px-2.5 text-sm text-fg outline-none focus:border-accent";

/** The values a form starts with: each field's default, a switch off. */
function initialValues(fields: readonly InputField[]): Record<string, InputValue | undefined> {
  const values: Record<string, InputValue | undefined> = {};
  for (const f of fields) values[f.key] = f.default ?? (f.type === "boolean" ? false : f.type === "choices" ? [] : undefined);
  return values;
}

/** A date-time field's value as the browser's local input shows it. */
function localDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * A connector's question during an agent's tool call (MCP 2026-07-28 elicitation): its own words, then
 * a form to fill in or a page of its own to open. The call waits for the answer; once given (or when
 * nobody answered in time) the card shows what came of it.
 */
export function ConnectorInputCard({ card, projectId, threadId }: { card: Card; projectId: string; threadId: string }) {
  const t = useT();
  const [values, setValues] = useState(() => initialValues(card.fields));
  const answer = useMutation({
    mutationFn: (input: { action: "accept" | "decline"; content?: Record<string, InputValue> }) => api.answerConnectorInput(projectId, threadId, card.id, input),
  });
  const done = card.answer;
  const set = (key: string, value: InputValue | undefined) => setValues((v) => ({ ...v, [key]: value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const content: Record<string, InputValue> = {};
    for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== "") content[k] = v;
    answer.mutate({ action: "accept", content });
  };
  const yesNo = { yes: t("connectorInput.yes"), no: t("connectorInput.no") };
  const host = card.url ? hostOf(card.url) : "";

  return (
    <section className="rounded-xl border border-card bg-raised px-4 py-3.5 text-[13px]" aria-label={t("connectorInput.title", { connector: card.connector })}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <MessageCircleQuestion size={16} className="flex-none text-muted" aria-hidden="true" />
        <span className="min-w-0 truncate font-semibold text-fg">{t("connectorInput.title", { connector: card.connector })}</span>
        <Status card={card} />
      </header>

      {card.message && (
        <blockquote className="mt-2.5 border-edge border-l-2 pl-3 text-body" title={t("connectorInput.outside")}>
          <span className="whitespace-pre-wrap">{card.message}</span>
        </blockquote>
      )}

      {done ? (
        done.action === "accept" && card.mode === "form" && done.content && Object.keys(done.content).length > 0 && (
          <dl className="mt-3 grid grid-cols-[minmax(0,auto)_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            {card.fields
              .filter((f) => done.content?.[f.key] !== undefined)
              .map((f) => (
                <div key={f.key} className="contents">
                  <dt className="text-subtle">{f.title}</dt>
                  <dd className="min-w-0 break-words text-body">{inputValueText(f, done.content?.[f.key], yesNo)}</dd>
                </div>
              ))}
          </dl>
        )
      ) : card.mode === "url" ? (
        <div className="mt-3 flex flex-col gap-2.5">
          <p className="text-xs text-subtle">{t("connectorInput.linkHint", { host })}</p>
          <div className="flex flex-wrap gap-2">
            <a
              href={card.url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-ground hover:bg-accent-hover"
            >
              <ExternalLink size={14} aria-hidden="true" />
              {t("connectorInput.open", { host })}
            </a>
            <button
              type="button"
              disabled={answer.isPending}
              onClick={() => answer.mutate({ action: "accept" })}
              className="rounded-lg border border-edge bg-panel px-3 py-1.5 text-[13px] text-fg hover:bg-hover disabled:opacity-60"
            >
              {t("connectorInput.done")}
            </button>
            <DeclineButton pending={answer.isPending} onDecline={() => answer.mutate({ action: "decline" })} />
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
          {card.fields.map((f) => (
            <Field key={f.key} field={f} value={values[f.key]} onChange={(v) => set(f.key, v)} />
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={answer.isPending}
              className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-ground hover:bg-accent-hover disabled:opacity-60"
            >
              {t("connectorInput.send")}
            </button>
            <DeclineButton pending={answer.isPending} onDecline={() => answer.mutate({ action: "decline" })} />
          </div>
        </form>
      )}
      {answer.error && <p className="mt-2 text-xs text-bad">{errorMessage(answer.error, t)}</p>}
    </section>
  );
}

function DeclineButton({ pending, onDecline }: { pending: boolean; onDecline: () => void }) {
  const t = useT();
  return (
    <button type="button" disabled={pending} onClick={onDecline} className="rounded-lg px-3 py-1.5 text-[13px] text-muted hover:bg-hover hover:text-fg disabled:opacity-60">
      {t("connectorInput.decline")}
    </button>
  );
}

function Status({ card }: { card: Card }) {
  const t = useT();
  const done = card.answer;
  const [Icon, text, tone] = !done
    ? [Clock, t("connectorInput.waiting"), "text-accent"]
    : done.expired || done.action === "cancel"
      ? [Clock, t("connectorInput.expired"), "text-warn"]
      : done.action === "decline"
        ? [CircleSlash, t("connectorInput.declined"), "text-muted"]
        : [CircleCheck, t("connectorInput.accepted"), "text-ok"];
  return (
    <span className={cn("ml-auto flex flex-none items-center gap-1.5 font-medium", tone)}>
      <Icon size={15} aria-hidden="true" />
      {text}
      {done?.by && <span className="font-normal text-subtle">· {t("connectorInput.by", { name: done.by })}</span>}
    </span>
  );
}

/** One field of the form, by its type. */
function Field({ field, value, onChange }: { field: InputField; value: InputValue | undefined; onChange: (v: InputValue | undefined) => void }) {
  const t = useT();
  const label = (
    <span className="text-[12.5px] font-medium text-fg">
      {field.title}
      {!field.required && <span className="ml-1.5 font-normal text-subtle">{t("connectorInput.optional")}</span>}
    </span>
  );
  const hint = field.description && <span className="text-xs text-subtle">{field.description}</span>;

  if (field.type === "boolean") {
    return (
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
        <span className="flex flex-col gap-0.5">
          {label}
          {hint}
        </span>
      </label>
    );
  }

  if (field.type === "choices") {
    const picked = Array.isArray(value) ? value : [];
    return (
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 flex flex-col gap-0.5">
          {label}
          {hint}
        </legend>
        {field.options.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-body">
            <input
              type="checkbox"
              checked={picked.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...picked, o.value] : picked.filter((x) => x !== o.value))}
              className="accent-[var(--color-accent)]"
            />
            {o.label}
          </label>
        ))}
      </fieldset>
    );
  }

  if (field.type === "choice" && field.options.length <= 5) {
    return (
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 flex flex-col gap-0.5">
          {label}
          {hint}
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {field.options.map((o) => (
            <label
              key={o.value}
              className={cn(
                "cursor-pointer rounded-lg border px-3 py-1.5 text-[13px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent",
                value === o.value ? "border-accent bg-accent-soft text-fg" : "border-edge bg-panel text-body hover:bg-hover",
              )}
            >
              <input type="radio" name={field.key} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} required={field.required} className="sr-only" />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  let input: React.ReactNode;
  if (field.type === "choice") {
    input = (
      <select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)} required={field.required} className={control}>
        <option value="">{t("connectorInput.choose")}</option>
        {field.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (field.type === "number") {
    input = (
      <input
        type="number"
        inputMode={field.integer ? "numeric" : "decimal"}
        step={field.integer ? 1 : "any"}
        min={field.minimum}
        max={field.maximum}
        required={field.required}
        value={typeof value === "number" ? value : ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        className={control}
      />
    );
  } else if (field.format === "date-time") {
    input = (
      <input
        type="datetime-local"
        required={field.required}
        value={typeof value === "string" ? localDateTime(value) : ""}
        onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : undefined)}
        className={control}
      />
    );
  } else {
    const type = field.format === "email" ? "email" : field.format === "uri" ? "url" : field.format === "date" ? "date" : "text";
    input = (
      <input
        type={type}
        required={field.required}
        minLength={field.minLength}
        maxLength={field.maxLength ?? 2000}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        className={control}
      />
    );
  }
  return (
    <label className="flex flex-col gap-1">
      {label}
      {hint}
      {input}
    </label>
  );
}

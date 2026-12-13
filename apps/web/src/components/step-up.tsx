import { stepUpRequired } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { Button, GhostButton, Input } from "../lib/ui";
import { twoFactorError } from "./two-factor-settings";

type Ask = { method: "code" | "password"; done: () => void; cancel: () => void };

/**
 * Steps the server lets through only after the person proves it is still them (apps/api
 * src/step-up.ts): `guard(call)` runs the call and, when the server asks for that, shows a dialog for
 * the authenticator code (or a recovery code), or the password without two-step sign-in, then runs
 * the call once more. Closing the dialog fails the call with a "not changed" error. Render `dialog`.
 */
export function useStepUp(): { guard: <T>(call: () => Promise<T>) => Promise<T>; dialog: ReactNode } {
  const t = useT();
  const [ask, setAsk] = useState<Ask | null>(null);

  const guard = useCallback(
    async <T,>(call: () => Promise<T>): Promise<T> => {
      try {
        return await call();
      } catch (err) {
        const method = stepUpRequired(err);
        if (!method) throw err;
        await new Promise<void>((resolve, reject) =>
          setAsk({
            method,
            done: () => {
              setAsk(null);
              resolve();
            },
            cancel: () => {
              setAsk(null);
              reject(new Error(t("stepUp.cancelled")));
            },
          }),
        );
        return call();
      }
    },
    [t],
  );

  const dialog = ask ? createPortal(<StepUpDialog key={ask.method} ask={ask} />, document.body) : null;
  return { guard, dialog };
}

function StepUpDialog({ ask }: { ask: Ask }) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const code = ask.method === "code";

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // The dialog sits in a portal, but React still bubbles the submit to the form that opened it.
    e.stopPropagation();
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.stepUp(code ? { code: recovery ? value.trim() : value.replace(/\s/g, ""), recovery } : { password: value });
      ask.done();
    } catch (err) {
      setError(twoFactorError(err, t));
      setValue("");
      setBusy(false);
    }
  }

  const hint = !code ? t("stepUp.passwordHint") : recovery ? t("stepUp.recoveryHint") : t("stepUp.codeHint");
  return (
    <dialog
      ref={ref}
      aria-labelledby="step-up-title"
      onClose={ask.cancel}
      onCancel={(e) => busy && e.preventDefault()}
      onClick={(e) => e.target === e.currentTarget && !busy && ask.cancel()}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60"
    >
      <form onSubmit={onSubmit} className="space-y-4 p-5">
        <h2 id="step-up-title" className="text-[15px] font-semibold">
          {t("stepUp.title")}
        </h2>
        <p className="text-[13px] leading-relaxed text-muted">{hint}</p>
        {code ? (
          <Input
            key={recovery ? "recovery" : "app"}
            name="code"
            aria-label={recovery ? t("login.recoveryCode") : t("login.code")}
            placeholder={recovery ? "xxxxx-xxxxx" : "123456"}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus
            autoComplete="one-time-code"
            {...(recovery ? { spellCheck: false, autoCapitalize: "off" } : { inputMode: "numeric" as const, maxLength: 7 })}
            className="font-mono tracking-widest"
          />
        ) : (
          <Input
            type="password"
            name="password"
            aria-label={t("settings.twoFactorPassword")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus
            autoComplete="current-password"
          />
        )}
        {error && (
          <p role="alert" className="text-[13px] text-bad">
            {error}
          </p>
        )}
        {code && (
          <button
            type="button"
            className="text-[13px] text-subtle hover:underline"
            onClick={() => {
              setRecovery(!recovery);
              setValue("");
              setError(null);
            }}
          >
            {recovery ? t("login.useApp") : t("login.useRecovery")}
          </button>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <GhostButton type="button" className="h-9" onClick={ask.cancel} disabled={busy}>
            {t("stepUp.cancel")}
          </GhostButton>
          <Button type="submit" className="h-9" disabled={busy || !value.trim()}>
            {t("stepUp.confirm")}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

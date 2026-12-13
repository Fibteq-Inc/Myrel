import { type Passkey, qrPath, recoveryCodesFile, totpSecret, twoFactorProblem } from "@myrel/client";
import type { Translate } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { startRegistration } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { api, canChooseServer, platform, server, serverInfoQuery, sessionQuery } from "../lib/api";
import { Button, errorMessage, GhostButton, Input } from "../lib/ui";
import { Field, List, Notice, Row, Section } from "./settings";
import { ConfirmDialog } from "./ui/confirm-dialog";

/** A two-factor or passkey error in the person's language. */
export function twoFactorError(err: unknown, t: Translate): string {
  const problem = twoFactorProblem(err);
  if (problem) return t(`twoFactor.${problem}`);
  // The browser's passkey prompt was closed or timed out.
  if (err instanceof Error && err.name === "NotAllowedError") return t("twoFactor.passkeyCancelled");
  return errorMessage(err, t);
}

/**
 * Settings › Account: two-step sign-in (an authenticator app's code after the password, recovery
 * codes) and passkeys. Turning it on shows the QR code and the recovery codes once, then asks for
 * the app's first code. Lost codes cannot be reset (İsmail, 2026-12-13), so the codes are shown
 * with a download.
 */
export function TwoFactorSettings({ email }: { email: string }) {
  const { data: info } = useQuery(serverInfoQuery);
  if (!info?.auth.twoFactor) return null;
  return (
    <>
      <TwoFactorSection email={email} />
      {info.auth.passkey && <PasskeysSection />}
    </>
  );
}

type Step =
  | { kind: "idle" }
  | { kind: "password"; action: "enable" | "disable" | "codes" }
  | { kind: "setup"; uri: string; codes: string[] }
  | { kind: "codes"; codes: string[] };

function TwoFactorSection({ email }: { email: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const enabled = session?.user.twoFactorEnabled === true;
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);

  const refresh = () => queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 });

  const withPassword = useMutation({
    mutationFn: async (action: "enable" | "disable" | "codes") => {
      if (action === "enable") {
        const { totpURI, backupCodes } = await api.enableTwoFactor(password);
        setStep({ kind: "setup", uri: totpURI, codes: backupCodes });
      } else if (action === "disable") {
        await api.disableTwoFactor(password);
        await refresh();
        setStep({ kind: "idle" });
      } else {
        setStep({ kind: "codes", codes: await api.newRecoveryCodes(password) });
      }
      setPassword("");
      setDone(false);
    },
  });

  const confirm = useMutation({
    mutationFn: async () => {
      await api.confirmTwoFactor(code);
      setCode("");
      await refresh();
      setStep({ kind: "idle" });
      setDone(true);
    },
  });

  function onPassword(e: FormEvent) {
    e.preventDefault();
    if (step.kind === "password") withPassword.mutate(step.action);
  }

  function onConfirm(e: FormEvent) {
    e.preventDefault();
    confirm.mutate();
  }

  const cancel = () => {
    setStep({ kind: "idle" });
    setPassword("");
    setCode("");
    withPassword.reset();
    confirm.reset();
  };

  return (
    <Section title={t("settings.twoFactor")} description={t("settings.twoFactorHint")}>
      {step.kind === "idle" && (
        <div className="flex flex-wrap items-center gap-3">
          <p className={`flex-1 text-[13px] ${enabled ? "text-ok" : "text-subtle"}`}>
            {enabled ? t("settings.twoFactorOn") : t("settings.twoFactorOff")}
          </p>
          {enabled ? (
            <>
              <GhostButton type="button" onClick={() => setStep({ kind: "password", action: "codes" })}>
                {t("settings.twoFactorNewCodes")}
              </GhostButton>
              <GhostButton type="button" onClick={() => setStep({ kind: "password", action: "disable" })}>
                {t("settings.twoFactorDisable")}
              </GhostButton>
            </>
          ) : (
            <Button type="button" onClick={() => setStep({ kind: "password", action: "enable" })}>
              {t("settings.twoFactorEnable")}
            </Button>
          )}
        </div>
      )}
      {done && step.kind === "idle" && <Notice tone="ok">{t("settings.twoFactorDone")}</Notice>}

      {step.kind === "password" && (
        <form onSubmit={onPassword} className="space-y-3 rounded-xl border border-line bg-panel p-4">
          {step.action === "disable" && <p className="text-xs text-subtle">{t("settings.twoFactorDisableHint")}</p>}
          {step.action === "codes" && <p className="text-xs text-subtle">{t("settings.twoFactorNewCodesHint")}</p>}
          <Field label={t("settings.twoFactorPassword")}>
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={withPassword.isPending || !password}>
              {t("settings.twoFactorContinue")}
            </Button>
            <GhostButton type="button" onClick={cancel}>
              {t("settings.cancel")}
            </GhostButton>
          </div>
          {withPassword.error && <Notice>{twoFactorError(withPassword.error, t)}</Notice>}
        </form>
      )}

      {step.kind === "setup" && (
        <div className="space-y-4 rounded-xl border border-line bg-panel p-4">
          <ol className="space-y-4">
            <li className="space-y-3">
              <p className="text-[13px] text-body">{t("settings.twoFactorScan")}</p>
              <div className="flex flex-wrap items-center gap-4">
                <QrCode text={step.uri} label={t("settings.twoFactorQr")} />
                <p className="min-w-0 flex-1 text-xs text-subtle">
                  {t("settings.twoFactorKey")}
                  <code className="mt-1 block break-all font-mono text-[13px] text-fg select-all">{totpSecret(step.uri)}</code>
                </p>
              </div>
            </li>
            <li>
              <RecoveryCodes codes={step.codes} email={email} />
            </li>
            <li>
              <form onSubmit={onConfirm} className="space-y-3">
                <Field label={t("settings.twoFactorConfirm")}>
                  <Input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9 ]{6,7}"
                    maxLength={7}
                    required
                    className="max-w-40 font-mono tracking-widest"
                  />
                </Field>
                <div className="flex gap-2">
                  <Button type="submit" disabled={confirm.isPending || code.replace(/\s/g, "").length !== 6}>
                    {t("settings.twoFactorFinish")}
                  </Button>
                  <GhostButton type="button" onClick={cancel}>
                    {t("settings.cancel")}
                  </GhostButton>
                </div>
                {confirm.error && <Notice>{twoFactorError(confirm.error, t)}</Notice>}
              </form>
            </li>
          </ol>
        </div>
      )}

      {step.kind === "codes" && (
        <div className="space-y-3 rounded-xl border border-line bg-panel p-4">
          <RecoveryCodes codes={step.codes} email={email} />
          <Button type="button" onClick={cancel}>
            {t("settings.twoFactorSaved")}
          </Button>
        </div>
      )}
    </Section>
  );
}

/** The QR code on a light square, as scanners expect it in either theme. */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, d } = useMemo(() => qrPath(text), [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-40 flex-none rounded-md bg-white"
    >
      <path d={d} fill="black" />
    </svg>
  );
}

function RecoveryCodes({ codes, email }: { codes: string[]; email: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const text = recoveryCodesFile(codes, server || location.host, email);

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "myrel-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  }

  return (
    <div className="space-y-2">
      <p className="text-[13px] font-medium text-fg">{t("settings.twoFactorCodes")}</p>
      <p className="text-xs text-warn">{t("settings.twoFactorCodesHint")}</p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-line bg-well px-4 py-3 font-mono text-[13px] text-fg sm:max-w-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <GhostButton type="button" onClick={download}>
          {t("settings.twoFactorDownload")}
        </GhostButton>
        <GhostButton type="button" onClick={() => void copy()}>
          {copied ? t("settings.twoFactorCopied") : t("settings.twoFactorCopy")}
        </GhostButton>
      </div>
    </div>
  );
}

const passkeysQuery = { queryKey: ["passkeys"], queryFn: () => api.listPasskeys() };

/**
 * Passkeys sign in on their own, with no password or code. A passkey belongs to the server's web
 * address, so the desktop app (its own address) lists and removes them and adds them in the browser.
 */
function PasskeysSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: passkeys = [] } = useQuery(passkeysQuery);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const supported = !canChooseServer && typeof window !== "undefined" && "PublicKeyCredential" in window;

  const add = useMutation({
    mutationFn: async () => {
      const optionsJSON = (await api.passkeyRegistrationOptions()) as unknown as Parameters<typeof startRegistration>[0]["optionsJSON"];
      const response = await startRegistration({ optionsJSON });
      await api.verifyPasskeyRegistration(response, passkeyName());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deletePasskey(id),
    onSuccess: () => {
      setRemoving(null);
      return queryClient.invalidateQueries({ queryKey: passkeysQuery.queryKey });
    },
  });

  const addButton = supported ? (
    <Button type="button" onClick={() => add.mutate()} disabled={add.isPending}>
      {t("settings.passkeyAdd")}
    </Button>
  ) : canChooseServer && server ? (
    <GhostButton type="button" onClick={() => void platform.openExternal(`${server}/settings`)}>
      {t("settings.passkeyOpenBrowser")}
    </GhostButton>
  ) : null;

  return (
    <Section title={t("settings.passkeys")} description={t("settings.passkeysHint")} action={addButton}>
      {canChooseServer && <p className="text-xs text-subtle">{t("settings.passkeyInBrowser", { host: hostOf(server) })}</p>}
      <List empty={t("settings.passkeyNone")}>
        {passkeys.map((p) => (
          <Row key={p.id}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] text-fg">{p.name || t("settings.passkeyUnnamed")}</p>
              <p className="text-xs text-subtle">{t("settings.passkeyAdded", { date: new Date(p.createdAt).toLocaleDateString() })}</p>
            </div>
            <GhostButton type="button" onClick={() => setRemoving(p)}>
              {t("settings.passkeyRemove")}
            </GhostButton>
          </Row>
        ))}
      </List>
      {add.error && <Notice>{twoFactorError(add.error, t)}</Notice>}
      {removing && (
        <ConfirmDialog
          title={t("settings.passkeyRemoveTitle")}
          body={<p>{t("settings.passkeyRemoveBody", { name: removing.name || t("settings.passkeyUnnamed") })}</p>}
          confirmLabel={t("settings.passkeyRemove")}
          busyLabel={t("settings.passkeyRemoving")}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
          busy={remove.isPending}
          error={remove.error && errorMessage(remove.error, t)}
        />
      )}
    </Section>
  );
}

/** A name for a new passkey from the browser and system it was made on, e.g. "Chrome on macOS". */
function passkeyName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} · ${os}` : browser;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

import type { ConnectorSignInStarted, Connector, Runner } from "@myrel/protocol";
import { useT } from "@myrel/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, CircleCheck, Copy, ExternalLink, LoaderCircle, LogIn, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, platform, runnersQuery, sessionQuery } from "../lib/api";
import { Button, cn, errorMessage, GhostButton, Input } from "../lib/ui";

type Waiting = Extract<ConnectorSignInStarted, { login: unknown }>["login"] & { runnerId: string };

const statusKey = (connectorId: string, runnerId: string) => ["connector-sign-in", connectorId, runnerId] as const;

/**
 * A command connector's own sign-in, per computer of the person who set the command (it starts only
 * there): whether its CLI is signed in, and the steps to sign it in without a terminal. Only the link
 * and a short code to compare come from the computer; the page's code goes back to it and nowhere else.
 */
export function ConnectorSignIn({ connector: c, projectId }: { connector: Connector; projectId?: string }) {
  const t = useT();
  const { data: session } = useQuery(sessionQuery);
  const { data: runners = [] } = useQuery(runnersQuery);
  if (!c.signIn) return null;
  const mine = session?.user.id != null && c.setBy === session.user.id;

  return (
    <div>
      <span className="mb-1.5 block text-xs font-medium text-muted">{t("connectors.signInCli.title")}</span>
      {c.runsOn === "cloud" ? (
        <p className="text-xs text-subtle">{t("connectors.signInCli.cloud")}</p>
      ) : !mine ? (
        <p className="text-xs text-subtle">{t("connectors.signInCli.notYours")}</p>
      ) : runners.length === 0 ? (
        <p className="text-xs text-subtle">{t("connectors.signInCli.noComputer")}</p>
      ) : (
        <ul className="space-y-2">
          {runners.map((r) => (
            <RunnerSignIn key={r.id} connector={c} runner={r} projectId={projectId} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RunnerSignIn({ connector: c, runner, projectId }: { connector: Connector; runner: Runner; projectId?: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const supported = runner.features.includes("connector-login");
  const ready = runner.online && supported;
  const key = statusKey(c.id, runner.id);
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.checkConnectorSignIn(c.id, runner.id, projectId),
    enabled: ready && !!c.signIn?.status,
    staleTime: 60_000,
    retry: false,
  });
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const waitingRef = useRef<Waiting | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    waitingRef.current = waiting;
  }, [waiting]);
  // Closing the settings must not leave the sign-in command waiting on the computer.
  useEffect(
    () => () => {
      const w = waitingRef.current;
      if (w) void api.cancelConnectorSignIn(c.id, w.runnerId, w.loginId, projectId).catch(() => {});
    },
    [c.id, projectId],
  );

  const settle = (signedIn: boolean | null) => {
    queryClient.setQueryData(key, signedIn);
    setWaiting(null);
    setCode("");
  };
  const start = useMutation({
    mutationFn: () => api.startConnectorSignIn(c.id, runner.id, projectId),
    onMutate: () => finish.reset(),
    onSuccess: (res) => {
      if ("login" in res) setWaiting({ ...res.login, runnerId: runner.id });
      else settle(res.signedIn);
    },
  });
  const finish = useMutation({
    mutationFn: (w: Waiting) =>
      api.finishConnectorSignIn(c.id, { runnerId: w.runnerId, loginId: w.loginId, ...(code.trim() && { code: code.trim() }) }, projectId),
    onSuccess: settle,
  });
  const cancel = useMutation({
    mutationFn: (w: Waiting) => api.cancelConnectorSignIn(c.id, w.runnerId, w.loginId, projectId),
    onSettled: () => {
      setWaiting(null);
      setCode("");
    },
  });
  const error = start.error ?? finish.error ?? status.error;
  const signedIn = status.data;

  const open = (url: string) => {
    if (platform.name === "web") window.open(url, "_blank", "noopener,noreferrer");
    else void platform.openExternal(url);
  };
  const copy = async (url: string) => {
    await navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <li className="rounded-lg border border-line bg-raised/40 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="text-[13px] font-medium">{runner.name}</span>
        <span className="text-xs text-subtle" aria-live="polite">
          {!runner.online ? (
            t("connectors.signInCli.offline")
          ) : !supported ? (
            t("connectors.signInCli.update")
          ) : status.isFetching ? (
            <span className="inline-flex items-center gap-1">
              <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {t("connectors.signInCli.checking")}
            </span>
          ) : signedIn === true ? (
            <span className="inline-flex items-center gap-1 text-ok">
              <CircleCheck size={12} aria-hidden="true" />
              {t("connectors.signInCli.signedIn")}
            </span>
          ) : signedIn === false ? (
            <span className="inline-flex items-center gap-1 text-warn">
              <CircleAlert size={12} aria-hidden="true" />
              {t("connectors.signInCli.signedOut")}
            </span>
          ) : c.signIn?.status ? null : (
            t("connectors.signInCli.unknown")
          )}
        </span>
        <span className="flex-1" />
        {ready && !waiting && (
          <>
            {c.signIn?.status && (
              <GhostButton type="button" disabled={status.isFetching} onClick={() => void status.refetch()}>
                <RefreshCw size={13} className={cn(status.isFetching && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
                {t("connectors.signInCli.recheck")}
              </GhostButton>
            )}
            <Button type="button" disabled={start.isPending} onClick={() => start.mutate()}>
              {start.isPending ? <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <LogIn size={14} aria-hidden="true" />}
              {signedIn ? t("connectors.signInCli.again") : t("connectors.signInCli.start")}
            </Button>
          </>
        )}
      </div>
      {!supported && runner.online && <code className="mt-1 block font-mono text-[11.5px] text-subtle">npx myrel-runner@latest update</code>}

      {waiting && (
        <form
          className="mt-2.5 space-y-2.5 border-t border-line pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!waiting.needsCode || code.trim()) finish.mutate(waiting);
          }}
        >
          <ol className="list-decimal space-y-2.5 pl-5 text-[13px]">
            {waiting.userCode && (
              <li>
                {t("connectors.signInCli.noteCode")}{" "}
                <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px] font-semibold tracking-wider">{waiting.userCode}</code>
              </li>
            )}
            <li>
              <span>{t("connectors.signInCli.openPage", { host: new URL(waiting.url).host })}</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <GhostButton type="button" onClick={() => open(waiting.url)}>
                  <ExternalLink size={14} aria-hidden="true" />
                  {t("connectors.signInCli.open")}
                </GhostButton>
                <GhostButton type="button" onClick={() => void copy(waiting.url)}>
                  {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copied ? t("connectors.signInCli.copied") : t("connectors.signInCli.copy")}
                </GhostButton>
              </div>
            </li>
            <li>
              {waiting.needsCode ? (
                <>
                  <label htmlFor={`sign-in-code-${c.id}-${runner.id}`}>{t("connectors.signInCli.pasteCode")}</label>
                  <Input
                    id={`sign-in-code-${c.id}-${runner.id}`}
                    type="password"
                    className="mt-1.5"
                    value={code}
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("connectors.signInCli.codePlaceholder")}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </>
              ) : (
                t("connectors.signInCli.finishOnPage")
              )}
            </li>
          </ol>
          <p className="text-xs text-subtle">{t("connectors.signInCli.stays", { computer: runner.name })}</p>
          <div className="flex items-center justify-end gap-2">
            <GhostButton type="button" disabled={cancel.isPending || finish.isPending} onClick={() => cancel.mutate(waiting)}>
              {t("common.cancel")}
            </GhostButton>
            <Button type="submit" disabled={finish.isPending || (waiting.needsCode && !code.trim())}>
              {finish.isPending && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {t("connectors.signInCli.finish")}
            </Button>
          </div>
        </form>
      )}
      {finish.isSuccess && finish.data === false && <p className="mt-1.5 text-xs text-bad">{t("connectors.signInCli.failed")}</p>}
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-bad">
          {errorMessage(error, t)}
        </p>
      )}
    </li>
  );
}

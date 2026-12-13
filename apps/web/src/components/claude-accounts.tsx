import { useT } from "@myrel/i18n/react";
import { cliLogins, type ClaudeLoginStart, type ClaudeSettingsFile, type Runner } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, FileCog, LoaderCircle, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, platform, runnersQuery } from "../lib/api";
import { Button, cn, errorMessage, GhostButton, Input } from "../lib/ui";
import { useStepUp } from "./step-up";
import { useConfirm } from "./ui/confirm";

/** Claude Code's logins on one computer: add one through its own sign-in, or edit its settings.json. */
export function ClaudeAccounts({ runner, onSettingsDirty }: { runner: Runner; onSettingsDirty?: (dirty: boolean) => void }) {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const claude = runner.clis.find((c) => c.id === "claude");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState<ClaudeLoginStart | null>(null);
  const pendingRef = useRef<ClaudeLoginStart | null>(null);
  const activeRef = useRef(true);
  const [code, setCode] = useState("");
  const [editing, setEditing] = useState<{ account?: string; name: string } | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const dirtyChanged = (dirty: boolean) => {
    setSettingsDirty(dirty);
    onSettingsDirty?.(dirty);
  };
  const chooseEditor = async (next: { account?: string; name: string }) => {
    if (editing?.account === next.account) return;
    if (
      settingsDirty &&
      !(await confirm({
        title: t("claudeAccounts.discardTitle"),
        body: t("claudeAccounts.discardBody"),
        action: t("claudeAccounts.discard"),
        danger: true,
      }))
    ) {
      return;
    }
    dirtyChanged(false);
    setEditing(next);
  };
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  // Leaving the tab must not leave a Claude Code sign-in waiting on the computer.
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      const login = pendingRef.current;
      if (login) void api.cancelClaudeLogin(runner.id, login.loginId).catch(() => {});
    };
  }, [runner.id]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: runnersQuery.queryKey });
  const start = useMutation({
    mutationFn: (accountName: string) => api.startClaudeLogin(runner.id, accountName),
    onSuccess: (login) => {
      if (!activeRef.current) {
        void api.cancelClaudeLogin(runner.id, login.loginId).catch(() => {});
        return;
      }
      setPending(login);
      setCode("");
    },
  });
  const complete = useMutation({
    mutationFn: (login: ClaudeLoginStart) => api.completeClaudeLogin(runner.id, login.loginId, code),
    onSuccess: async () => {
      setPending(null);
      setAdding(false);
      setName("");
      setCode("");
      await refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (login: ClaudeLoginStart) => api.cancelClaudeLogin(runner.id, login.loginId),
    onSuccess: () => {
      setPending(null);
      setCode("");
    },
  });

  if (!claude) return null;
  const supported = runner.features.includes("claude-manage");
  const editable = supported && runner.online && runner.settings?.remote !== false;
  const why = !runner.online
    ? t("runnerSettings.offline")
    : !supported
      ? t("claudeAccounts.old")
      : runner.settings?.remote === false
        ? t("runnerSettings.remoteOff")
        : null;
  const logins = cliLogins(claude);
  const actionError = start.error ?? complete.error ?? cancel.error;

  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4" aria-label={t("claudeAccounts.title")}>
      <div className="flex items-start gap-3">
        <span className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium">{t("claudeAccounts.title")}</h3>
          <p className="mt-0.5 text-xs text-subtle">{t("claudeAccounts.body")}</p>
        </span>
        {!adding && (
          <GhostButton type="button" className="h-8 flex-none px-2.5 text-xs" disabled={!editable} onClick={() => setAdding(true)}>
            <Plus size={14} aria-hidden="true" />
            {t("claudeAccounts.add")}
          </GhostButton>
        )}
      </div>

      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-panel">
        {logins.map((login) => {
          const account = login.account ?? undefined;
          const loginName = login.name ?? t("cliPicker.ownLogin");
          return (
            <li key={account ?? "default"} className="flex items-center gap-3 px-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{loginName}</span>
                {!account && <span className="block text-[11px] text-subtle">{t("claudeAccounts.own")}</span>}
              </span>
              <GhostButton
                type="button"
                className="h-8 flex-none px-2.5 text-xs"
                disabled={!editable}
                onClick={() => void chooseEditor({ account, name: loginName })}
              >
                <FileCog size={14} aria-hidden="true" />
                {t("claudeAccounts.settings")}
              </GhostButton>
            </li>
          );
        })}
      </ul>

      {why && (
        <div className="rounded-lg border border-dashed border-edge px-3 py-2.5 text-xs text-muted">
          <p>{why}</p>
          {!supported && runner.online && <code className="mt-1.5 block font-mono text-[11.5px] text-subtle">npx myrel-runner@latest update</code>}
        </div>
      )}

      {adding && !pending && (
        <form
          className="flex flex-col gap-2 rounded-lg border border-edge bg-panel p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) start.mutate(name.trim());
          }}
        >
          <label htmlFor={`claude-account-${runner.id}`} className="text-[13px] font-medium">
            {t("claudeAccounts.name")}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id={`claude-account-${runner.id}`}
              value={name}
              maxLength={80}
              required
              autoFocus
              placeholder={t("claudeAccounts.namePlaceholder")}
              onChange={(e) => setName(e.target.value)}
              className="flex-1"
            />
            <Button type="submit" className="flex-none" disabled={start.isPending || !name.trim()}>
              {start.isPending && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {t("claudeAccounts.continue")}
            </Button>
            <IconCancel label={t("devices.cancel")} disabled={start.isPending} onClick={() => setAdding(false)} />
          </div>
        </form>
      )}

      {pending && (
        <form
          className="flex flex-col gap-3 rounded-lg border border-accent/50 bg-panel p-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) complete.mutate(pending);
          }}
        >
          <div>
            <h4 className="text-[13px] font-medium">{t("claudeAccounts.signInTitle", { name: pending.account.name })}</h4>
            <p className="mt-1 text-xs text-subtle">{t("claudeAccounts.signInBody")}</p>
          </div>
          <div>
            <GhostButton
              type="button"
              onClick={() => {
                if (platform.name === "web") window.open(pending.authorizeUrl, "_blank", "noopener,noreferrer");
                else void platform.openExternal(pending.authorizeUrl);
              }}
            >
              <ExternalLink size={14} aria-hidden="true" />
              {t("claudeAccounts.open")}
            </GhostButton>
          </div>
          <label htmlFor={`claude-code-${runner.id}`} className="text-[13px] font-medium">
            {t("claudeAccounts.code")}
          </label>
          <Input
            id={`claude-code-${runner.id}`}
            type="password"
            value={code}
            required
            autoComplete="off"
            placeholder={t("claudeAccounts.codePlaceholder")}
            onChange={(e) => setCode(e.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            <GhostButton type="button" disabled={cancel.isPending || complete.isPending} onClick={() => cancel.mutate(pending)}>
              {t("claudeAccounts.cancel")}
            </GhostButton>
            <Button type="submit" disabled={complete.isPending || !code.trim()}>
              {complete.isPending && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {t("claudeAccounts.finish")}
            </Button>
          </div>
        </form>
      )}
      {actionError && <p role="alert" className="text-xs text-bad">{errorMessage(actionError, t)}</p>}

      {editing && (
        <ClaudeSettingsEditor
          key={editing.account ?? "default"}
          runnerId={runner.id}
          account={editing.account}
          name={editing.name}
          onDirtyChange={dirtyChanged}
          onDone={() => {
            dirtyChanged(false);
            setEditing(null);
          }}
        />
      )}
    </section>
  );
}

function IconCancel({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <GhostButton type="button" className="flex-none" disabled={disabled} onClick={onClick}>
      <X size={14} aria-hidden="true" />
      {label}
    </GhostButton>
  );
}

/** A raw JSON editor whose hidden values are restored by the runner, never by this page. */
function ClaudeSettingsEditor({
  runnerId,
  account,
  name,
  onDirtyChange,
  onDone,
}: {
  runnerId: string;
  account?: string;
  name: string;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const t = useT();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const queryKey = ["runners", runnerId, "claude-settings", account ?? "default"] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => api.readClaudeSettings(runnerId, account),
    retry: false,
    refetchOnMount: "always",
  });
  const [file, setFile] = useState<ClaudeSettingsFile | null>(null);
  const [content, setContent] = useState("");
  const [validation, setValidation] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirtyRef = useRef(false);
  useEffect(() => {
    if (!query.data || dirtyRef.current) return;
    setFile(query.data);
    setContent(query.data.content);
    setValidation(null);
  }, [query.data]);

  // Writing settings.json (hooks run commands) asks the person to confirm it is them (step-up.tsx).
  const stepUp = useStepUp();
  const save = useMutation({
    mutationFn: () => stepUp.guard(() => api.writeClaudeSettings(runnerId, { account, editorId: file!.editorId, content })),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setFile(next);
      setContent(next.content);
      setSaved(true);
      setValidation(null);
    },
  });
  const dirty = Boolean(file && content !== file.content);
  dirtyRef.current = dirty;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const validate = () => {
    try {
      const value: unknown = JSON.parse(content);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("object");
      setValidation(null);
      return true;
    } catch {
      setValidation(t("claudeAccounts.invalidJson"));
      return false;
    }
  };
  const close = async () => {
    if (
      dirty &&
      !(await confirm({
        title: t("claudeAccounts.discardTitle"),
        body: t("claudeAccounts.discardBody"),
        action: t("claudeAccounts.discard"),
        danger: true,
      }))
    ) {
      return;
    }
    onDone();
  };

  return (
    <form
      className="flex flex-col gap-2.5 rounded-lg border border-edge bg-panel p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (validate()) save.mutate();
      }}
    >
      {stepUp.dialog}
      <div className="flex items-center gap-2">
        <FileCog size={16} className="text-muted" aria-hidden="true" />
        <h4 className="min-w-0 flex-1 truncate text-[13px] font-medium">{t("claudeAccounts.editorTitle", { name })}</h4>
        <GhostButton type="button" className="size-8 px-0" aria-label={t("devices.close")} disabled={save.isPending} onClick={() => void close()}>
          <X size={14} aria-hidden="true" />
        </GhostButton>
      </div>
      <p id={`claude-settings-help-${runnerId}`} className="text-xs text-subtle">{t("claudeAccounts.editorBody")}</p>
      {query.isPending ? (
        <p className="flex items-center gap-2 py-5 text-xs text-subtle">
          <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {t("claudeAccounts.loading")}
        </p>
      ) : query.error ? (
        <div className="flex flex-col items-start gap-2 py-2">
          <p role="alert" className="text-xs text-bad">{errorMessage(query.error, t)}</p>
          <GhostButton type="button" onClick={() => void query.refetch()}>{t("routeError.retry")}</GhostButton>
        </div>
      ) : file ? (
        <>
          <label htmlFor={`claude-settings-${runnerId}`} className="sr-only">settings.json</label>
          <textarea
            id={`claude-settings-${runnerId}`}
            value={content}
            rows={16}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-describedby={`claude-settings-help-${runnerId}${validation ? ` claude-settings-error-${runnerId}` : ""}`}
            aria-invalid={Boolean(validation)}
            disabled={save.isPending}
            onChange={(e) => {
              setContent(e.target.value);
              setSaved(false);
              setValidation(null);
              if (save.error) save.reset();
            }}
            onBlur={() => {
              if (dirty) validate();
            }}
            className={cn(
              "min-h-64 w-full resize-y rounded-lg border bg-raised p-3 font-mono text-[12.5px] leading-relaxed text-fg outline-none focus:border-accent",
              validation ? "border-bad" : "border-edge",
            )}
          />
          {validation && <p id={`claude-settings-error-${runnerId}`} role="alert" className="text-xs text-bad">{validation}</p>}
          {save.error && <p role="alert" className="text-xs text-bad">{errorMessage(save.error, t)}</p>}
          <div className="flex min-h-8 items-center gap-2">
            {saved && !dirty && (
              <span className="flex items-center gap-1.5 text-xs text-ok">
                <Check size={13} aria-hidden="true" />
                {t("claudeAccounts.saved")}
              </span>
            )}
            <div className="ml-auto flex gap-2">
              <GhostButton type="button" disabled={save.isPending} onClick={() => void close()}>{t("devices.cancel")}</GhostButton>
              <Button type="submit" disabled={!dirty || save.isPending}>
                {save.isPending && <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                {t("claudeAccounts.save")}
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </form>
  );
}

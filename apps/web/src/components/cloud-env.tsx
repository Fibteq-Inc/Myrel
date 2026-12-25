import { useT } from "@myrel/i18n/react";
import { type CloudEnv, type CloudEnvInput, CloudVarName, formatCloudVars, MAX_CLOUD_SETUP, parseCloudVars } from "@myrel/protocol";
import { X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { GhostButton, IconButton, Input } from "../lib/ui";
import { Field, Notice } from "./settings";
import { useConfirm } from "./ui/confirm";

const AREA =
  "w-full resize-y rounded-lg border border-edge bg-raised px-3 py-2 font-mono text-[13px] text-fg outline-none placeholder:text-subtle focus:border-accent";

/**
 * What the project's cloud sandbox starts with (ProjectSettings.cloudEnv), folded away with a line
 * saying what is set: a setup script and variables, which save when their box loses focus, and secret
 * variables, whose values go in once and are never shown again.
 */
export function CloudEnvFields({
  value,
  disabled,
  onChange,
}: {
  value: CloudEnv;
  disabled: boolean;
  /** Resolves once it is saved; rejects when the server refuses it, which the caller shows. */
  onChange: (next: CloudEnvInput) => Promise<unknown>;
}) {
  const t = useT();
  const confirm = useConfirm();
  const savedVars = formatCloudVars(value.vars);
  const [setup, setSetup] = useState(value.setup);
  const [vars, setVars] = useState(savedVars);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setSetup(value.setup), [value.setup]);
  useEffect(() => setVars(savedVars), [savedVars]);

  const save = (input: CloudEnvInput) => onChange(input).then(
    () => true,
    () => false,
  );
  const commitVars = () => {
    const parsed = parseCloudVars(vars);
    if ("invalid" in parsed) return setInvalid(parsed.invalid);
    setInvalid([]);
    if (formatCloudVars(parsed.vars) !== savedVars) void save({ vars: parsed.vars });
  };
  const wanted = name.trim();
  const badName = wanted !== "" && !CloudVarName.safeParse(wanted).success;
  const addSecret = async (e: FormEvent) => {
    e.preventDefault();
    if (!wanted || badName || !secret || busy) return;
    setBusy(true);
    if (await save({ setSecrets: [{ name: wanted, value: secret }] })) {
      setName("");
      setSecret("");
    }
    setBusy(false);
  };
  const removeSecret = async (gone: string) => {
    const ok = await confirm({
      title: t("projectSettings.cloudSecretRemoveTitle", { name: gone }),
      body: t("projectSettings.cloudSecretRemoveBody"),
      action: t("projectSettings.cloudSecretRemove"),
      danger: true,
    });
    if (ok) void save({ removeSecrets: [gone] });
  };

  const summary = [
    value.setup && t("projectSettings.cloudEnv.hasSetup"),
    value.vars.length > 0 && t("projectSettings.cloudEnv.vars", { count: value.vars.length }),
    value.secretNames.length > 0 && t("projectSettings.cloudEnv.secrets", { count: value.secretNames.length }),
  ].filter(Boolean);

  return (
    <details className="rounded-lg border border-edge bg-panel px-3 py-2">
      <summary className="cursor-pointer text-[13px] font-medium text-muted">
        {t("projectSettings.cloudEnv")}
        <span className="ml-2 font-normal text-subtle">{summary.length > 0 ? summary.join(" · ") : t("projectSettings.cloudEnv.none")}</span>
      </summary>
      <div className="mt-3 space-y-4 pb-1">
        <p className="text-xs text-subtle">{t("projectSettings.cloudEnvHint")}</p>
        <Field label={t("projectSettings.cloudSetup")} hint={t("projectSettings.cloudSetupHint")}>
          <textarea
            value={setup}
            onChange={(e) => setSetup(e.target.value)}
            onBlur={() => setup.trimEnd() !== value.setup && void save({ setup })}
            disabled={disabled}
            maxLength={MAX_CLOUD_SETUP}
            rows={4}
            spellCheck={false}
            placeholder={"apt-get update && apt-get install -y ffmpeg\nnpm install -g turbo"}
            className={AREA}
          />
        </Field>
        <Field label={t("projectSettings.cloudVars")} hint={t("projectSettings.cloudVarsHint")}>
          <textarea
            value={vars}
            onChange={(e) => setVars(e.target.value)}
            onBlur={commitVars}
            disabled={disabled}
            rows={3}
            spellCheck={false}
            aria-invalid={invalid.length > 0}
            placeholder={"API_URL=https://staging.example.com\nFEATURE_X=on"}
            className={AREA}
          />
        </Field>
        {invalid.length > 0 && <Notice>{t("projectSettings.cloudVarsInvalid", { names: invalid.join(", ") })}</Notice>}
        <div className="space-y-1.5" role="group" aria-labelledby="cloud-secrets">
          <span id="cloud-secrets" className="block text-[13px] font-medium text-muted">
            {t("projectSettings.cloudSecrets")}
          </span>
          {value.secretNames.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-edge bg-raised">
              {value.secretNames.map((n) => (
                <li key={n} className="flex items-center gap-2 py-1 pl-3 pr-1">
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-fg">{n}</span>
                  <span className="text-xs text-subtle" aria-hidden="true">
                    ••••••
                  </span>
                  {!disabled && (
                    <IconButton
                      type="button"
                      className="size-8"
                      onClick={() => void removeSecret(n)}
                      aria-label={t("projectSettings.cloudSecretRemoveNamed", { name: n })}
                      title={t("projectSettings.cloudSecretRemove")}
                    >
                      <X size={14} />
                    </IconButton>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!disabled && (
            <form onSubmit={(e) => void addSecret(e)} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label={t("projectSettings.cloudSecretName")}
                aria-invalid={badName}
                placeholder="STRIPE_TEST_KEY"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-[13px] sm:w-2/5"
              />
              <Input
                type="password"
                autoComplete="new-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                aria-label={t("projectSettings.cloudSecretValue")}
                placeholder={t("projectSettings.cloudSecretValue")}
                spellCheck={false}
                className="min-w-0 flex-1 font-mono text-[13px]"
              />
              <GhostButton type="submit" className="flex-none border border-edge" disabled={!wanted || badName || !secret || busy}>
                {t(value.secretNames.includes(wanted) ? "projectSettings.cloudSecretReplace" : "projectSettings.cloudSecretAdd")}
              </GhostButton>
            </form>
          )}
          {badName && <Notice>{t("projectSettings.cloudVarsInvalid", { names: wanted })}</Notice>}
          <p className="text-xs text-subtle">{t("projectSettings.cloudSecretsHint")}</p>
        </div>
      </div>
    </details>
  );
}

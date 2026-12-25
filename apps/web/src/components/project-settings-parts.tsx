import { useT } from "@myrel/i18n/react";
import {
  type CliId,
  cliLogins,
  type CliModelDefault,
  effortsFor,
  type ProjectSettings as Settings,
  REVIEW_CLIS,
  type RunnerCli,
  type UpdateProjectSettingsInput,
} from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { api, projectQuery, projectSettingsQuery, projectsQuery, providersQuery } from "../lib/api";
import { errorMessage } from "../lib/ui";
import { cliName, effortName } from "./chat/cli-picker";
import { Field, Notice, Select } from "./settings";

/** The settings with what a save is changing already in them, so a switch moves at once. */
function withChange(settings: Settings, input: UpdateProjectSettingsInput): Settings {
  // cloudEnv says what to change (and may carry a secret value), not what the settings then read.
  const { coordinator: _coordinator, upkeep: _upkeep, cloudEnv: _cloudEnv, cliModels, ...rest } = input;
  const next = { ...settings } as Record<string, unknown>;
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) next[key] = value;
  if (cliModels) next.cliModels = { ...settings.cliModels, ...cliModels };
  return next as Settings;
}

/**
 * Saves some of the project's settings. The change shows at once and stays unless the server refuses
 * it; renaming or a new icon or color also refreshes the project lists.
 */
export function useSaveSettings(projectId: string) {
  const queryClient = useQueryClient();
  const key = projectSettingsQuery(projectId).queryKey;
  return useMutation({
    mutationFn: (input: UpdateProjectSettingsInput) => api.updateProjectSettings(projectId, input),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, (old) => old && withChange(old, input));
    },
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
    onSuccess: (s, input) => {
      queryClient.setQueryData(key, s);
      if (input.name === undefined && input.icon === undefined && input.color === undefined) return;
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQuery(projectId).queryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }),
      ]);
    },
  });
}

/** What became of the last change: "Saved" for a moment, or why it was not. */
export function SaveState({ save }: { save: ReturnType<typeof useSaveSettings> }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!save.isSuccess) return;
    setShown(true);
    const timer = setTimeout(() => setShown(false), 2000);
    return () => clearTimeout(timer);
  }, [save.isSuccess, save.submittedAt]);
  if (save.error) return <Notice>{errorMessage(save.error, t)}</Notice>;
  return (
    <p aria-live="polite" className="h-4 text-xs text-ok">
      {shown && !save.isPending ? t("settings.saved") : ""}
    </p>
  );
}

/**
 * One line of a list that says what a setting is and what it is set to, opened to change it
 * (the CLI defaults, the evaluators, the server and cloud).
 */
export function SummaryRow({
  id,
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: ReactNode;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover"
      >
        {/* On a phone the summary goes under the name, so it is not cut to a few letters. */}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          <span className="min-w-0 shrink-0 text-[13px] font-medium text-fg sm:w-36">{label}</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{summary}</span>
        </span>
        <span className="shrink-0 text-xs text-accent">{open ? t("projectSettings.cliClose") : t("projectSettings.cliChange")}</span>
      </button>
      {open && (
        <div id={id} className="space-y-3 border-t border-line bg-panel px-4 py-4">
          {children}
        </div>
      )}
    </li>
  );
}

export type ListingCli = RunnerCli & { models: NonNullable<RunnerCli["models"]> };

export const hasModels = (c: RunnerCli): c is ListingCli => !!c.models?.length;

/** A CLI's project default in one line: its login when another than its own, model and effort. */
export function cliDefaultSummary(cli: ListingCli, value: CliModelDefault, t: ReturnType<typeof useT>): string {
  const efforts = effortsFor(cli.models, value.model);
  const login = value.account ? (cli.accounts?.find((a) => a.id === value.account)?.name ?? value.account) : null;
  return [
    login,
    value.model ? (cli.models.find((m) => m.id === value.model)?.name ?? value.model) : t("modelPicker.cliDefault"),
    efforts.length > 0 && value.effort ? effortName(value.effort, t) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A CLI's project default: model, effort and login as grid cells, and the model that approves its
 * commands under Advanced. Lists come from the CLI itself.
 */
export function CliDefaultFields({
  cli,
  value,
  onChange,
  disabled,
}: {
  cli: ListingCli;
  value: CliModelDefault;
  onChange: (next: CliModelDefault) => void;
  disabled: boolean;
}) {
  const t = useT();
  const efforts = effortsFor(cli.models, value.model);
  const reviews = (REVIEW_CLIS as readonly CliId[]).includes(cli.id);
  const accounts = cli.accounts ?? [];
  // An effort the model does not take would be dropped when it runs: clear it here instead.
  const set = (model: string | null, effort: string | null) =>
    onChange({ ...value, model, effort: effort && effortsFor(cli.models, model).includes(effort) ? effort : null });
  return (
    <>
      <Field label={t("threadSettings.model")}>
        <Select value={value.model ?? ""} disabled={disabled} onChange={(e) => set(e.target.value || null, value.effort)}>
          <option value="">{t("modelPicker.cliDefault")}</option>
          {/* A default the CLI no longer lists stays visible until someone changes it. */}
          {value.model && !cli.models.some((m) => m.id === value.model) && <option value={value.model}>{value.model}</option>}
          {cli.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("modelPicker.effort")} hint={efforts.length === 0 ? t("modelPicker.noEffort") : undefined}>
        <Select value={value.effort ?? ""} disabled={disabled || efforts.length === 0} onChange={(e) => set(value.model, e.target.value || null)}>
          <option value="">{t("modelPicker.effortDefault")}</option>
          {efforts.map((e) => (
            <option key={e} value={e}>
              {effortName(e, t)}
            </option>
          ))}
        </Select>
      </Field>
      {accounts.length > 0 && (
        <Field label={t("projectSettings.account")} hint={t("projectSettings.cliAccountHint")}>
          <Select value={value.account ?? ""} disabled={disabled} onChange={(e) => onChange({ ...value, account: e.target.value || null })}>
            {cliLogins(cli).map((l) => (
              <option key={l.account ?? ""} value={l.account ?? ""}>
                {l.name ?? t("cliPicker.ownLogin")}
              </option>
            ))}
            {/* A default the computer no longer has stays visible until someone changes it. */}
            {value.account && !accounts.some((a) => a.id === value.account) && <option value={value.account}>{value.account}</option>}
          </Select>
        </Field>
      )}
      {reviews && (
        <details open={!!value.reviewModel} className="text-[13px] sm:col-span-3">
          <summary className="cursor-pointer text-accent">{t("projectSettings.advanced")}</summary>
          <div className="mt-3">
            <Field label={t("reviewModel.title", { cli: cliName(cli.id) })} hint={t("reviewModel.projectHint")}>
              <Select value={value.reviewModel ?? ""} disabled={disabled} onChange={(e) => onChange({ ...value, reviewModel: e.target.value || null })}>
                <option value="">{t("reviewModel.projectDefault")}</option>
                {value.reviewModel && !cli.models.some((m) => m.id === value.reviewModel) && (
                  <option value={value.reviewModel}>{value.reviewModel}</option>
                )}
                {cli.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </details>
      )}
    </>
  );
}

/**
 * What the project's provider, model and key come to: what the coordinator runs with on Myrel's server
 * and what a cloud turn runs with, as the settings say it.
 */
export function useProjectModel(projectId: string) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const { data: providers } = useQuery(providersQuery);
  const providerId = settings.provider || providers?.serverDefault;
  const provider = providers?.providers.find((p) => p.id === providerId);
  // On the server's own provider a cloud turn takes the server's cloud model (RUNNER_MODEL), not the project's.
  const onServerProvider = !!providers && providerId === providers.serverDefault;
  const serverModel = provider ? `${provider.name} · ${shortModel(settings.model?.trim() || provider.defaultModel)}` : "";
  const cloudModel = !providers ? "" : onServerProvider ? t("projectSettings.cloudServerModel") : serverModel;
  return { providers, providerId, provider, onServerProvider, serverModel, cloudModel };
}

/** Fireworks ids are paths ("accounts/fireworks/models/…"): lines name the model by its last part. */
export const shortModel = (id: string) => id.split("/").pop() ?? id;

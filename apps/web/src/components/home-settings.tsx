import { useT } from "@myrel/i18n/react";
import {
  cliLogins,
  COORDINATOR_CLIS,
  type CoordinatorCli,
  effortsFor,
  type HomeAgentInput,
  type HomeAgentSettings,
  type HomeSettings,
  type HomeSummarySettings,
  type Runner,
} from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, homeChatQuery, homeSettingsQuery, runnersQuery } from "../lib/api";
import { errorMessage, GhostButton } from "../lib/ui";
import { cliName, effortName } from "./chat/cli-picker";
import { ModeChoice } from "./coordinator-settings";
import { Field, Notice, Section, Select } from "./settings";

const homeClis = (runner: Runner | undefined) => runner?.clis.filter((c) => (COORDINATOR_CLIS as readonly string[]).includes(c.id)) ?? [];

/** What to save for the stored setting, without the computer's name. */
function asInput(agent: HomeAgentSettings): HomeAgentInput {
  if (agent.mode === "model") return agent;
  const { computer: _, ...rest } = agent;
  return rest;
}

/**
 * The person's home coordinator (personal settings): the server's model, or a CLI on one of their own
 * computers; and the morning summary. Each change saves.
 */
export function HomeSettingsSections() {
  const { data } = useQuery(homeSettingsQuery);
  if (!data) return null;
  return (
    <>
      <HomeAgentSection settings={data} />
      <HomeSummarySection settings={data} />
    </>
  );
}

function useSaved() {
  const queryClient = useQueryClient();
  return (next: HomeSettings) => {
    queryClient.setQueryData(homeSettingsQuery.queryKey, next);
    // A question that waited for the old computer may be answered with the new setting.
    return queryClient.invalidateQueries({ queryKey: homeChatQuery.queryKey, exact: true });
  };
}

function HomeAgentSection({ settings }: { settings: HomeSettings }) {
  const t = useT();
  const saved = useSaved();
  const { data: runners = [] } = useQuery(runnersQuery);
  const save = useMutation({ mutationFn: (input: HomeAgentInput) => api.setHomeAgent(input), onSuccess: saved });
  const value: HomeAgentInput = save.isPending && save.variables ? save.variables : asInput(settings.agent);
  const disabled = save.isPending;

  const pickComputer = (runnerId: string) => {
    const cli = homeClis(runners.find((r) => r.id === runnerId))[0]?.id;
    if (cli) save.mutate({ mode: "cli", runnerId, cli: cli as CoordinatorCli, model: null, effort: null, account: null });
  };
  const usable = runners.filter((r) => homeClis(r).length > 0);
  const draft = value.mode === "cli" ? value : null;
  const runner = draft ? runners.find((r) => r.id === draft.runnerId) : undefined;
  const clis = homeClis(runner);
  const cli = clis.find((c) => c.id === draft?.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, draft?.model ?? null);
  const accounts = cli?.accounts ?? [];
  const computer = runner?.name ?? (settings.agent.mode === "cli" ? settings.agent.computer : "");
  const set = (patch: Partial<Extract<HomeAgentInput, { mode: "cli" }>>) => {
    if (!draft) return;
    const next = { ...draft, ...patch };
    if (next.effort && !effortsFor(models, next.model).includes(next.effort)) next.effort = null;
    save.mutate(next);
  };

  return (
    <Section title={t("home.settings.title")} description={t("home.settings.description")}>
      <div role="radiogroup" aria-label={t("home.settings.mode")} className="grid gap-2 sm:grid-cols-2">
        <ModeChoice
          checked={value.mode === "model"}
          disabled={disabled}
          onChange={() => save.mutate({ mode: "model" })}
          title={t("home.settings.modeModel")}
          detail={t("home.settings.modeModelHint")}
        />
        <ModeChoice
          checked={value.mode === "cli"}
          disabled={disabled || (usable.length === 0 && value.mode !== "cli")}
          onChange={() => pickComputer(usable[0]?.id ?? "")}
          title={t("home.settings.modeCli")}
          detail={cli && computer ? `${cliName(cli.id)} · ${computer}` : t("home.settings.modeCliHint")}
        />
      </div>
      {usable.length === 0 && value.mode === "model" && <p className="text-[13px] text-subtle">{t("home.settings.noComputer")}</p>}
      {draft && (
        <>
          <Field label={t("coordinator.computer")}>
            <Select value={draft.runnerId} disabled={disabled} onChange={(e) => pickComputer(e.target.value)}>
              {!runners.some((r) => r.id === draft.runnerId) && <option value={draft.runnerId}>{computer || draft.runnerId}</option>}
              {usable.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          {runner && clis.length === 0 ? (
            <Notice>{t("coordinator.noCli", { computer: runner.name })}</Notice>
          ) : (
            runner && (
              <>
                <div className={`grid gap-3 ${accounts.length ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                  <Field label={t("coordinator.cli")}>
                    <Select
                      value={draft.cli}
                      disabled={disabled}
                      onChange={(e) => set({ cli: e.target.value as CoordinatorCli, model: null, effort: null, account: null })}
                    >
                      {clis.map((c) => (
                        <option key={c.id} value={c.id}>
                          {cliName(c.id)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {cli && accounts.length > 0 && (
                    <Field label={t("coordinator.account")} hint={t("coordinator.accountHint")}>
                      <Select value={draft.account ?? ""} disabled={disabled} onChange={(e) => set({ account: e.target.value || null })}>
                        {cliLogins(cli).map((l) => (
                          <option key={l.account ?? ""} value={l.account ?? ""}>
                            {l.name ?? t("cliPicker.ownLogin")}
                          </option>
                        ))}
                        {draft.account && !accounts.some((a) => a.id === draft.account) && <option value={draft.account}>{draft.account}</option>}
                      </Select>
                    </Field>
                  )}
                  <Field label={t("coordinator.model")}>
                    <Select value={draft.model ?? ""} disabled={disabled || models.length === 0} onChange={(e) => set({ model: e.target.value || null })}>
                      <option value="">{t("modelPicker.cliDefault")}</option>
                      {draft.model && !models.some((m) => m.id === draft.model) && <option value={draft.model}>{draft.model}</option>}
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("modelPicker.effort")} hint={efforts.length === 0 ? t("modelPicker.noEffort") : undefined}>
                    <Select value={draft.effort ?? ""} disabled={disabled || efforts.length === 0} onChange={(e) => set({ effort: e.target.value || null })}>
                      <option value="">{t("modelPicker.effortDefault")}</option>
                      {efforts.map((e) => (
                        <option key={e} value={e}>
                          {effortName(e, t)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                {!runner.features.includes("coordinator") && <Notice>{t("coordinator.oldRunner", { computer: runner.name })}</Notice>}
                <p className="text-[13px] text-subtle">{t("home.settings.cliHint", { computer: runner.name })}</p>
              </>
            )
          )}
        </>
      )}
      {save.error && <Notice>{errorMessage(save.error, t)}</Notice>}
    </Section>
  );
}

/** The browser's time zone, which a summary turned on for the first time starts with. */
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function timeZones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([current, "UTC", ...all])];
}

function HomeSummarySection({ settings }: { settings: HomeSettings }) {
  const t = useT();
  const saved = useSaved();
  const queryClient = useQueryClient();
  const save = useMutation({ mutationFn: (input: HomeSummarySettings) => api.setHomeSummary(input), onSuccess: saved });
  const now = useMutation({
    mutationFn: () => api.writeHomeSummary(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: homeChatQuery.queryKey, exact: true }),
  });
  const value = save.isPending && save.variables ? save.variables : settings.summary;
  const zones = timeZones(value.timezone);
  const set = (patch: Partial<HomeSummarySettings>) => save.mutate({ ...value, ...patch });

  return (
    <Section title={t("home.settings.summaryTitle")} description={t("home.settings.summaryDescription")}>
      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={save.isPending}
          // Turned on the first time, it starts in the browser's time zone rather than UTC.
          onChange={(e) => set({ enabled: e.target.checked, ...(e.target.checked && value.timezone === "UTC" && { timezone: localZone() }) })}
          className="accent-[var(--color-accent)]"
        />
        {t("home.settings.summaryEnabled")}
      </label>
      {value.enabled && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("home.settings.summaryHour")}>
            <Select value={value.hour} disabled={save.isPending} onChange={(e) => set({ hour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {`${String(h).padStart(2, "0")}:00`}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("home.settings.summaryTimezone")}>
            <Select value={value.timezone} disabled={save.isPending} onChange={(e) => set({ timezone: e.target.value })}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replaceAll("_", " ")}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      <GhostButton type="button" className="self-start" disabled={now.isPending} onClick={() => now.mutate()}>
        {t("home.settings.summaryNow")}
      </GhostButton>
      {(save.error || now.error) && <Notice>{errorMessage(save.error ?? now.error, t)}</Notice>}
    </Section>
  );
}

import { useT } from "@myrel/i18n/react";
import { type CliId, cliLogins, type CloudCli, effortsFor, type UpkeepInput, type UpkeepSettings } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { membersQuery, runnersQuery, workspacesQuery } from "../lib/api";
import { cliName, effortName } from "./chat/cli-picker";
import { ModeChoice } from "./coordinator-settings";
import { Field, Notice, Select } from "./settings";

const CLOUD_CLIS: CloudCli[] = ["opencode", "claude", "codex"];

/** What the form holds; a CLI not picked yet is "". `account`: the CLI's login, null for the project's default. */
export type UpkeepDraft =
  | { mode: "default" }
  | { mode: "cli"; runnerId: string; cli: CliId | ""; model: string | null; effort: string | null; account: string | null }
  | { mode: "cloud"; cli: CloudCli };

export function upkeepDraft(settings: UpkeepSettings): UpkeepDraft {
  if (settings.mode !== "cli") return settings;
  const { runnerId, cli, model, effort, account } = settings;
  return { mode: "cli", runnerId, cli, model, effort, account };
}

/** The change to save, if the form holds one that can be saved. */
export function upkeepChange(saved: UpkeepSettings, draft: UpkeepDraft): UpkeepInput | undefined {
  if (JSON.stringify(upkeepDraft(saved)) === JSON.stringify(draft)) return undefined;
  if (draft.mode !== "cli") return draft;
  if (!draft.runnerId || !draft.cli) return undefined;
  return { ...draft, cli: draft.cli };
}

/**
 * Where memory upkeep runs and with what (ProjectSettings.upkeep): like the project's threads (the
 * default), with a CLI, model and effort on one of your own computers with the project's folder, or in
 * the cloud with a cloud CLI. Only the computer's owner picks or changes its CLI; other owners and admins
 * see whose computer it is and can pick the cloud or the default. Lists come from the CLI itself.
 */
export function UpkeepSection({
  projectId,
  saved,
  value,
  onChange,
  disabled,
  cloudModel,
}: {
  projectId: string;
  saved: UpkeepSettings;
  value: UpkeepDraft;
  onChange: (next: UpkeepDraft) => void;
  disabled: boolean;
  /** What a cloud turn runs with, as the threads card says it. */
  cloudModel: string;
}) {
  const t = useT();
  const { user } = useRouteContext({ from: "/_app" });
  const { data: runners = [] } = useQuery(runnersQuery);
  const { data: workspaces = [] } = useQuery(workspacesQuery(projectId));
  const elsewhere = saved.mode === "cli" && saved.by !== user.id ? saved : null;
  const { data: members = [] } = useQuery({ ...membersQuery(projectId), enabled: !!elsewhere });
  // Your own computers with this project's folder: only there can it run with your CLI.
  const mine = runners.filter((r) => workspaces.some((w) => w.runnerId === r.id));

  const pickComputer = (runnerId: string) => {
    const runner = runners.find((r) => r.id === runnerId);
    // The folder's own CLI first: what the threads run there.
    const folderCli = workspaces.find((w) => w.runnerId === runnerId)?.cli;
    const cli = runner?.clis.find((c) => c.id === folderCli)?.id ?? runner?.clis[0]?.id ?? "";
    onChange({ mode: "cli", runnerId, cli, model: null, effort: null, account: null });
  };
  const onMode = (mode: UpkeepDraft["mode"]) => {
    // Back to what was saved when it was this mode.
    const back = upkeepDraft(saved);
    if (back.mode === mode) return onChange(back);
    if (mode === "default") return onChange({ mode: "default" });
    if (mode === "cloud") return onChange({ mode: "cloud", cli: "opencode" });
    pickComputer(mine[0]?.id ?? "");
  };

  const draft = value.mode === "cli" ? value : null;
  const runner = draft ? runners.find((r) => r.id === draft.runnerId) : undefined;
  const onOther = !!draft && !!elsewhere && draft.runnerId === elsewhere.runnerId;
  const clis = runner?.clis ?? [];
  const cli = clis.find((c) => c.id === draft?.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, draft?.model ?? null);
  const accounts = cli?.accounts ?? [];
  const set = (patch: Partial<Extract<UpkeepDraft, { mode: "cli" }>>) => {
    if (!draft) return;
    const next = { ...draft, ...patch };
    // An effort the model does not take would be dropped when it runs: clear it here instead.
    if (next.effort && !effortsFor(models, next.model).includes(next.effort)) next.effort = null;
    onChange(next);
  };

  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label={t("upkeep.mode")} className="grid gap-2 sm:grid-cols-3">
        <ModeChoice
          checked={value.mode === "default"}
          disabled={disabled}
          onChange={() => onMode("default")}
          title={t("upkeep.modeDefault")}
          detail={t("upkeep.modeDefaultHint")}
          wrap
        />
        <ModeChoice
          checked={value.mode === "cli"}
          disabled={disabled}
          onChange={() => onMode("cli")}
          title={t("upkeep.modeCli")}
          detail={cli && runner ? `${cliName(cli.id)} · ${runner.name}` : t("upkeep.modeCliHint")}
          wrap
        />
        <ModeChoice
          checked={value.mode === "cloud"}
          disabled={disabled}
          onChange={() => onMode("cloud")}
          title={t("upkeep.modeCloud")}
          detail={t("upkeep.modeCloudHint")}
          wrap
        />
      </div>
      {value.mode === "cloud" && (
        <>
          <Field label={t("projectSettings.cloudCli")}>
            <Select value={value.cli} disabled={disabled} onChange={(e) => onChange({ mode: "cloud", cli: e.target.value as CloudCli })}>
              {CLOUD_CLIS.map((c) => (
                <option key={c} value={c}>
                  {t(`projectSettings.cloudCli.${c}`)}
                </option>
              ))}
            </Select>
          </Field>
          <p className="text-[13px] text-subtle">{t("upkeep.cloudHint", { model: cloudModel })}</p>
        </>
      )}
      {draft && (
        <>
          {(mine.length > 0 || elsewhere) && (
            <Field label={t("upkeep.computer")}>
              <Select value={draft.runnerId} disabled={disabled} onChange={(e) => pickComputer(e.target.value)}>
                {elsewhere && !mine.some((r) => r.id === elsewhere.runnerId) && <option value={elsewhere.runnerId}>{elsewhere.computer}</option>}
                {mine.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {onOther ? (
            <p className="text-[13px] text-muted">
              {t("upkeep.elsewhere", {
                cli: cliName(elsewhere.cli),
                computer: elsewhere.computer,
                person: members.find((m) => m.id === elsewhere.by)?.name ?? t("coordinator.someone"),
              })}
            </p>
          ) : mine.length === 0 ? (
            <Notice>{t("upkeep.noComputer")}</Notice>
          ) : !runner ? null : clis.length === 0 ? (
            <Notice>{t("upkeep.noCli", { computer: runner.name })}</Notice>
          ) : (
            <>
              <div className={`grid gap-3 ${accounts.length ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                <Field label={t("threadSettings.cli")}>
                  <Select value={draft.cli} disabled={disabled} onChange={(e) => set({ cli: e.target.value as CliId, model: null, effort: null, account: null })}>
                    {clis.map((c) => (
                      <option key={c.id} value={c.id}>
                        {cliName(c.id)}
                      </option>
                    ))}
                  </Select>
                </Field>
                {cli && accounts.length > 0 && (
                  <Field label={t("projectSettings.account")} hint={t("projectSettings.cliAccountHint")}>
                    <Select value={draft.account ?? ""} disabled={disabled} onChange={(e) => set({ account: e.target.value || null })}>
                      {cliLogins(cli).map((l) => (
                        <option key={l.account ?? ""} value={l.account ?? ""}>
                          {l.name ?? t("cliPicker.ownLogin")}
                        </option>
                      ))}
                      {/* A login the computer no longer has stays visible until someone changes it. */}
                      {draft.account && !accounts.some((a) => a.id === draft.account) && <option value={draft.account}>{draft.account}</option>}
                    </Select>
                  </Field>
                )}
                <Field label={t("threadSettings.model")} hint={models.length === 0 ? t("threadSettings.noModels") : undefined}>
                  <Select value={draft.model ?? ""} disabled={disabled || models.length === 0} onChange={(e) => set({ model: e.target.value || null })}>
                    <option value="">{t("upkeep.projectDefault")}</option>
                    {/* A model the CLI no longer lists stays visible until someone changes it. */}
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
                    <option value="">{t("upkeep.projectDefault")}</option>
                    {efforts.map((e) => (
                      <option key={e} value={e}>
                        {effortName(e, t)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <p className="text-[13px] text-subtle">{t("upkeep.cliHint", { computer: runner.name })}</p>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The setting in one line, for the Models tab's summary row. */
export function upkeepSummary(
  saved: UpkeepSettings,
  t: ReturnType<typeof useT>,
  opts: { cloudModel: string; modelName: (cli: CliId, id: string) => string },
): string {
  if (saved.mode === "default") return t("upkeep.modeDefault");
  if (saved.mode === "cloud") return [t("upkeep.modeCloud"), t(`projectSettings.cloudCli.${saved.cli}`), opts.cloudModel].filter(Boolean).join(" · ");
  return [cliName(saved.cli), saved.model ? opts.modelName(saved.cli, saved.model) : null, saved.effort ? effortName(saved.effort, t) : null, saved.computer]
    .filter(Boolean)
    .join(" · ");
}

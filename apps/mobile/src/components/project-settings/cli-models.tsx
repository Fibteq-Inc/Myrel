import { useT } from "@myrel/i18n/react";
import { type CliId, type CliModelDefault, cliLogins, effortsFor, type ProjectWorkspace, REVIEW_CLIS, type Runner, type RunnerCli } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles } from "../../theme";
import { cliName, effortName, Option, Sheet } from "../cli-picker";
import { ReviewModelRow, ReviewModelSheet } from "../review-model";
import { Notice, Section, ValueRow } from "../settings-section";
import { errorMessage } from "../ui";
import { useProjectSettings } from "./general";

export type Listing = RunnerCli & { models: NonNullable<RunnerCli["models"]> };

export const hasModels = (c: RunnerCli): c is Listing => !!c.models?.length;

/** A CLI's project default in one line: its login when another than its own, model and effort. */
export function cliDefaultSummary(cli: RunnerCli, value: CliModelDefault | undefined, t: ReturnType<typeof useT>): string {
  const models = cli.models ?? [];
  const own = value ?? { model: null, effort: null };
  const efforts = effortsFor(models, own.model);
  const login = own.account ? (cli.accounts?.find((a) => a.id === own.account)?.name ?? own.account) : null;
  const model = own.model ? (models.find((m) => m.id === own.model)?.name ?? own.model) : t("modelPicker.cliDefault");
  return [login, models.length > 0 && model, efforts.length > 0 && own.effort && effortName(own.effort, t)].filter(Boolean).join(" · ");
}

/** What a computer's threads run with, in one line: its CLI, that CLI's login when not its own, model and effort. */
export function computerSummary(workspace: ProjectWorkspace, runner: Runner | undefined, value: CliModelDefault | undefined, t: ReturnType<typeof useT>): string {
  const cli = runner?.clis.find((c) => c.id === workspace.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, value?.model ?? null);
  return [
    cliName(workspace.cli),
    value?.account && (cli?.accounts?.find((a) => a.id === value.account)?.name ?? value.account),
    value?.model ? (models.find((m) => m.id === value.model)?.name ?? value.model) : t("projectSettings.cliPicksModel", { cli: cliName(workspace.cli) }),
    value?.effort && (efforts.length === 0 || efforts.includes(value.effort)) && effortName(value.effort, t),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The sheet that changes a CLI's project default: its login (when the computer has several), model,
 * effort and, under Advanced, the model that approves its commands, which opens a sheet of its own.
 * `top`: what goes above it, such as the computer's CLI choice. Each pick saves and closes it.
 */
export function CliDefaultSheet({
  title,
  cli,
  value,
  onChange,
  onClose,
  top,
}: {
  title: string;
  cli: RunnerCli;
  value: CliModelDefault | undefined;
  onChange: (next: CliModelDefault) => void;
  onClose: () => void;
  top?: ReactNode;
}) {
  const t = useT();
  const styles = useStyles();
  const [review, setReview] = useState(false);
  const current = value ?? { model: null, effort: null };
  const models = cli.models ?? [];
  const efforts = effortsFor(models, current.model);
  const save = (next: CliModelDefault) => {
    onChange(next);
    onClose();
  };
  // An effort the model does not take would be dropped when it runs: clear it here instead.
  const set = (model: string | null, effort: string | null) =>
    save({ ...current, model, effort: effort && effortsFor(models, model).includes(effort) ? effort : null });

  if (review && hasModels(cli)) {
    return (
      <ReviewModelSheet
        cli={cli.id}
        models={cli.models}
        value={current.reviewModel ?? null}
        none={t("reviewModel.projectDefault")}
        onPick={(id) => save({ ...current, reviewModel: id })}
        onClose={onClose}
      />
    );
  }
  return (
    <Sheet open onClose={onClose} title={title}>
      {top}
      {!!cli.accounts?.length && (
        <>
          <Text style={styles.part}>{t("projectSettings.cliAccount", { cli: cliName(cli.id) })}</Text>
          {cliLogins(cli).map((l) => (
            <Option
              key={l.account ?? ""}
              kind="radio"
              checked={(current.account ?? null) === l.account}
              title={l.name ?? t("cliPicker.ownLogin")}
              onPress={() => save({ ...current, account: l.account })}
            />
          ))}
        </>
      )}
      {models.length === 0 ? (
        <Text style={styles.empty}>{t("threadSettings.noModels")}</Text>
      ) : (
        <>
          <Text style={styles.part}>{t("threadSettings.model")}</Text>
          <ScrollView style={{ maxHeight: 260 }}>
            <Option kind="radio" checked={!current.model} title={t("modelPicker.cliDefault")} onPress={() => set(null, current.effort)} />
            {/* A default the CLI no longer lists stays visible until someone changes it. */}
            {current.model && !models.some((m) => m.id === current.model) && <Option kind="radio" checked title={current.model} onPress={onClose} />}
            {models.map((m) => (
              <Option key={m.id} kind="radio" checked={current.model === m.id} title={m.name} onPress={() => set(m.id, current.effort)} />
            ))}
          </ScrollView>
          <Text style={styles.part}>{t("modelPicker.effort")}</Text>
          {efforts.length > 0 ? (
            [null, ...efforts].map((e) => (
              <Option
                key={e ?? ""}
                kind="radio"
                checked={(current.effort ?? null) === e}
                title={e ? effortName(e, t) : t("modelPicker.effortDefault")}
                onPress={() => set(current.model, e)}
              />
            ))
          ) : (
            <Text style={styles.empty}>{t("modelPicker.noEffort")}</Text>
          )}
        </>
      )}
      {/* The model that approves commands is rarely changed: under Advanced, in a sheet of its own. */}
      {hasModels(cli) && (REVIEW_CLIS as readonly CliId[]).includes(cli.id) && (
        <>
          <Text style={styles.part}>{t("projectSettings.advanced")}</Text>
          <ReviewModelRow
            cli={cli.id}
            hint={t("reviewModel.projectHint")}
            value={current.reviewModel ? (models.find((m) => m.id === current.reviewModel)?.name ?? current.reviewModel) : t("reviewModel.projectDefault")}
            onPress={() => setReview(true)}
          />
        </>
      )}
    </Sheet>
  );
}

/**
 * "Other CLIs" under the Models page's Advanced, as on the web: the project's default model and
 * effort for the CLIs of its default computer that no computer of the project runs by default, used
 * when a thread picks one of them. Only the computer's owner sees them (only their own computers are
 * listed). Each pick saves.
 */
export function CliModelSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { api, server } = useSession();
  const { settings, save } = useProjectSettings(projectId);
  const { data: workspace } = useQuery({ queryKey: workspaceQueryKey(server, projectId), queryFn: () => api.getWorkspace(projectId) });
  const { data: workspaces = [] } = useQuery({
    queryKey: [...workspaceQueryKey(server, projectId), "all"],
    queryFn: () => api.getWorkspaces(projectId),
    enabled: !!workspace,
  });
  const { data: runners } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners(), enabled: !!workspace });
  const [open, setOpen] = useState<CliId | null>(null);
  const runner = workspace && runners?.find((r) => r.id === workspace.runnerId);
  if (!settings.data || !runner) return null;
  const value = settings.data.cliModels;
  const listing = runner.clis.filter(hasModels).filter((c) => !workspaces.some((w) => w.cli === c.id));
  if (listing.length === 0) return null;
  const openCli = open && listing.find((c) => c.id === open);

  return (
    <Section title={t("projectSettings.otherClis", { computer: runner.name })} hint={t("projectSettings.otherClisDescription")}>
      {listing.map((c) => (
        <ValueRow key={c.id} label={cliName(c.id)} value={cliDefaultSummary(c, value[c.id], t)} onPress={canManage ? () => setOpen(c.id) : undefined} />
      ))}
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
      {openCli && (
        <CliDefaultSheet
          title={cliName(openCli.id)}
          cli={openCli}
          value={value[openCli.id]}
          onChange={(next) => save.mutate({ cliModels: { ...value, [openCli.id]: next } })}
          onClose={() => setOpen(null)}
        />
      )}
    </Section>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    empty: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600" },
  }),
);

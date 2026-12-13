import { useT } from "@myrel/i18n/react";
import type { MessageKey } from "@myrel/i18n";
import { type CliId, cliLogins, type CloudCli, effortsFor, type Runner, type UpkeepInput } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { runnersQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { useNames } from "../../lib/use-names";
import { makeStyles } from "../../theme";
import { cliName, effortName, Option, Sheet, useOwnWorkspaces } from "../cli-picker";
import { Notice, Section, ValueRow } from "../settings-section";
import { errorMessage } from "../ui";
import { useProjectSettings } from "./general";

const CLOUD_CLIS: CloudCli[] = ["opencode", "claude", "codex"];

/**
 * Where memory upkeep runs and with what, as on the web's Models tab: like the project's threads (the
 * default), with a CLI, model and effort on one of your own computers with the project's folder, or in
 * the cloud with a cloud CLI. Only the computer's owner changes its CLI; others see whose computer it is
 * and can pick the cloud or the default. Each pick saves.
 */
export function UpkeepSettingsSection({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { api, server, user } = useSession();
  const { settings, save } = useProjectSettings(projectId);
  const own = useOwnWorkspaces(projectId);
  const { data: runners = [] } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const providers = useQuery({ queryKey: ["providers", server], queryFn: () => api.listProviders() });
  const names = useNames(projectId);
  const [open, setOpen] = useState<"mode" | "computer" | "cli" | "cloudCli" | "model" | "account" | null>(null);
  // No computer of yours to pick: say so rather than offer an empty list.
  const [noComputer, setNoComputer] = useState(false);
  if (!settings.data) return null;
  const s = settings.data;
  const saved = s.upkeep;
  const mine = runners.filter((r) => own.some((w) => w.runnerId === r.id));
  const set = (input: UpkeepInput) => {
    save.mutate({ upkeep: input });
    setOpen(null);
  };
  const onComputer = (runner: Runner) => {
    // The folder's own CLI first: what the threads run there.
    const folderCli = own.find((w) => w.runnerId === runner.id)?.cli;
    const cli = runner.clis.find((c) => c.id === folderCli)?.id ?? runner.clis[0]?.id;
    if (cli) set({ mode: "cli", runnerId: runner.id, cli, model: null, effort: null, account: null });
    else setOpen(null);
  };

  // What a cloud turn really runs with: the server's cloud model on its own provider, else the project's.
  const list = providers.data;
  const effective = s.provider ?? list?.serverDefault;
  const info = list?.providers.find((p) => p.id === effective);
  const cloudModel = !list
    ? ""
    : effective === list.serverDefault
      ? t("projectSettings.cloudServerModel")
      : info
        ? (s.model?.trim() || info.defaultModel).split("/").pop()!
        : "";

  const cliMode = saved.mode === "cli" ? saved : null;
  const elsewhere = cliMode && cliMode.by !== user?.id ? cliMode : null;
  const runner = cliMode ? runners.find((r) => r.id === cliMode.runnerId) : undefined;
  const clis = runner?.clis ?? [];
  const cli = clis.find((c) => c.id === cliMode?.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, cliMode?.model ?? null);
  const pick = (model: string | null, effort: string | null) => {
    if (!cliMode || !cli) return;
    // An effort the model does not take would be dropped when it runs: clear it here instead.
    const kept = effort && effortsFor(models, model).includes(effort) ? effort : null;
    set({ mode: "cli", runnerId: cliMode.runnerId, cli: cli.id, model, effort: kept, account: cliMode.account });
  };
  // Whose subscription its turns use, when the computer has more than the CLI's own login.
  const logins = cli?.accounts?.length ? cliLogins(cli) : [];
  const account = cliMode?.account ?? null;
  const accountLabel = logins.find((l) => l.account === account)?.name ?? (account && !logins.some((l) => l.account === account) ? account : t("cliPicker.ownLogin"));
  const modelName = cliMode?.model ? (models.find((m) => m.id === cliMode.model)?.name ?? cliMode.model) : t("upkeep.projectDefault");
  const effortLabel = cliMode?.effort ? effortName(cliMode.effort, t) : t("upkeep.projectDefault");
  const modeLabel = saved.mode === "cli" ? t("upkeep.modeCli") : saved.mode === "cloud" ? t("upkeep.modeCloud") : t("upkeep.modeDefault");
  const cloudCliName = (c: CloudCli) => t(`projectSettings.cloudCli.${c}` as MessageKey);

  return (
    <Section title={t("upkeep.title")} hint={t("upkeep.description")}>
      <ValueRow label={t("upkeep.mode")} value={modeLabel} onPress={canManage ? () => setOpen("mode") : undefined} />
      {saved.mode === "default" && <Text style={styles.note}>{t("upkeep.modeDefaultHint")}</Text>}
      {noComputer && !cliMode && <Notice tone="bad">{t("upkeep.noComputer")}</Notice>}
      {saved.mode === "cloud" && (
        <>
          <ValueRow label={t("projectSettings.cloudCli")} value={cloudCliName(saved.cli)} onPress={canManage ? () => setOpen("cloudCli") : undefined} />
          <Text style={styles.note}>{t("upkeep.cloudHint", { model: cloudModel })}</Text>
        </>
      )}
      {elsewhere ? (
        <Text style={styles.note}>
          {t("upkeep.elsewhere", { cli: cliName(elsewhere.cli), computer: elsewhere.computer, person: names[elsewhere.by] ?? t("coordinator.someone") })}
        </Text>
      ) : (
        cliMode && (
          <>
            <ValueRow label={t("upkeep.computer")} value={cliMode.computer} onPress={canManage && mine.length > 1 ? () => setOpen("computer") : undefined} />
            {runner && clis.length === 0 && <Notice tone="bad">{t("upkeep.noCli", { computer: runner.name })}</Notice>}
            <ValueRow label={t("threadSettings.cli")} value={cliName(cliMode.cli)} onPress={canManage && clis.length > 1 ? () => setOpen("cli") : undefined} />
            {logins.length > 0 && <ValueRow label={t("projectSettings.account")} value={accountLabel} onPress={canManage ? () => setOpen("account") : undefined} />}
            <ValueRow
              label={t("threadSettings.model")}
              value={[modelName, efforts.length > 0 && effortLabel].filter(Boolean).join(" · ")}
              onPress={canManage && models.length > 0 ? () => setOpen("model") : undefined}
            />
            <Text style={styles.note}>{t("upkeep.cliHint", { computer: cliMode.computer })}</Text>
          </>
        )
      )}
      {save.error && save.variables?.upkeep && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}

      <Sheet open={open === "mode"} onClose={() => setOpen(null)} title={t("upkeep.mode")}>
        <Option
          kind="radio"
          checked={saved.mode === "default"}
          title={t("upkeep.modeDefault")}
          note={t("upkeep.modeDefaultHint")}
          onPress={() => (saved.mode === "default" ? setOpen(null) : set({ mode: "default" }))}
        />
        <Option
          kind="radio"
          checked={!!cliMode}
          title={t("upkeep.modeCli")}
          note={t("upkeep.modeCliHint")}
          onPress={() => {
            if (cliMode) return setOpen(null);
            if (!mine[0]) {
              setNoComputer(true);
              return setOpen(null);
            }
            onComputer(mine[0]);
          }}
        />
        <Option
          kind="radio"
          checked={saved.mode === "cloud"}
          title={t("upkeep.modeCloud")}
          note={t("upkeep.modeCloudHint")}
          onPress={() => (saved.mode === "cloud" ? setOpen(null) : set({ mode: "cloud", cli: "opencode" }))}
        />
      </Sheet>
      <Sheet open={open === "cloudCli"} onClose={() => setOpen(null)} title={t("projectSettings.cloudCli")}>
        {CLOUD_CLIS.map((c) => (
          <Option key={c} kind="radio" checked={saved.mode === "cloud" && saved.cli === c} title={cloudCliName(c)} onPress={() => set({ mode: "cloud", cli: c })} />
        ))}
      </Sheet>
      <Sheet open={open === "computer"} onClose={() => setOpen(null)} title={t("upkeep.computer")}>
        {mine.map((r) => (
          <Option key={r.id} kind="radio" checked={cliMode?.runnerId === r.id} title={r.name} onPress={() => onComputer(r)} />
        ))}
      </Sheet>
      <Sheet open={open === "cli"} onClose={() => setOpen(null)} title={t("threadSettings.cli")}>
        {cliMode &&
          clis.map((c) => (
            <Option
              key={c.id}
              kind="radio"
              checked={cliMode.cli === c.id}
              title={cliName(c.id)}
              onPress={() => set({ mode: "cli", runnerId: cliMode.runnerId, cli: c.id as CliId, model: null, effort: null, account: null })}
            />
          ))}
      </Sheet>
      <Sheet open={open === "account"} onClose={() => setOpen(null)} title={t("projectSettings.account")}>
        {logins.map((l) => (
          <Option
            key={l.account ?? ""}
            kind="radio"
            checked={account === l.account}
            title={l.name ?? t("cliPicker.ownLogin")}
            onPress={() => cliMode && cli && set({ mode: "cli", runnerId: cliMode.runnerId, cli: cli.id, model: cliMode.model, effort: cliMode.effort, account: l.account })}
          />
        ))}
        {/* A login the computer no longer has stays visible until someone changes it. */}
        {account && !logins.some((l) => l.account === account) && <Option kind="radio" checked title={account} onPress={() => setOpen(null)} />}
        <Text style={styles.note}>{t("projectSettings.cliAccountHint")}</Text>
      </Sheet>
      <Sheet open={open === "model"} onClose={() => setOpen(null)} title={t("threadSettings.model")}>
        <ScrollView style={{ maxHeight: 280 }}>
          <Option kind="radio" checked={!cliMode?.model} title={t("upkeep.projectDefault")} onPress={() => pick(null, cliMode?.effort ?? null)} />
          {/* A model the CLI no longer lists stays visible until someone changes it. */}
          {cliMode?.model && !models.some((m) => m.id === cliMode.model) && <Option kind="radio" checked title={cliMode.model} onPress={() => setOpen(null)} />}
          {models.map((m) => (
            <Option key={m.id} kind="radio" checked={cliMode?.model === m.id} title={m.name} onPress={() => pick(m.id, cliMode?.effort ?? null)} />
          ))}
        </ScrollView>
        <Text style={styles.part}>{t("modelPicker.effort")}</Text>
        {efforts.length > 0 ? (
          [null, ...efforts].map((e) => (
            <Option
              key={e ?? ""}
              kind="radio"
              checked={(cliMode?.effort ?? null) === e}
              title={e ? effortName(e, t) : t("upkeep.projectDefault")}
              onPress={() => pick(cliMode?.model ?? null, e)}
            />
          ))
        ) : (
          <Text style={styles.note}>{t("modelPicker.noEffort")}</Text>
        )}
      </Sheet>
    </Section>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    note: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600" },
  }),
);

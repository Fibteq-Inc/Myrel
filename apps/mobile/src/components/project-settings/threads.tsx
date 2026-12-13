import type { MessageKey } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { type CliId, type CliModelDefault, CloudCli, DEFAULT_CLOUD_HOSTS, parseCloudHosts, type RunnerCli, TaskTarget } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles } from "../../theme";
import { cliName, Option, Sheet } from "../cli-picker";
import { Notice, Section, ValueRow } from "../settings-section";
import { Button, errorMessage, Input } from "../ui";
import { CliDefaultSheet, cliDefaultSummary } from "./cli-models";
import { useProjectSettings } from "./general";

/**
 * "Threads: where and with what", first on the Models page as on the web: where threads run
 * (ProjectSettings.taskTarget), one row per computer of the project with its CLI (the folder's) and
 * that CLI's model, effort and login (the project's defaults), and one row for the cloud. A
 * computer's row opens only for its owner: the lists come from their runner.
 */
export function ThreadsSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const { settings, save } = useProjectSettings(projectId);
  const { data: workspaces = [] } = useQuery({
    queryKey: [...workspaceQueryKey(server, projectId), "all"],
    queryFn: () => api.getWorkspaces(projectId),
  });
  const { data: runners = [] } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const providers = useQuery({ queryKey: ["providers", server], queryFn: () => api.listProviders() });
  const [open, setOpen] = useState<string | null>(null);
  const [hosts, setHosts] = useState("");
  const [invalidHosts, setInvalidHosts] = useState<string[]>([]);
  // The folder's CLI is sent with its folder, as Work › Folders always did.
  const setCli = useMutation({
    mutationFn: (input: { runnerId: string; path: string; cli: CliId }) => api.setWorkspace(projectId, { ...input, add: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQueryKey(server, projectId) }),
  });
  if (!settings.data) return null;
  const s = settings.data;
  // What a cloud turn really runs with: the server's cloud model on its own provider, else the project's.
  const list = providers.data;
  const effective = s.provider ?? list?.serverDefault;
  const info = list?.providers.find((p) => p.id === effective);
  const onServerProvider = !!list && effective === list.serverDefault;
  const short = (id: string) => id.split("/").pop() ?? id;
  const cloudModel = !list ? "" : onServerProvider ? t("projectSettings.cloudServerModel") : info ? short(s.model?.trim() || info.defaultModel) : "";
  const several = workspaces.length > 1;
  const openComputer = workspaces.find((w) => `computer:${w.runnerId}` === open);
  const openRunner = openComputer && runners.find((r) => r.id === openComputer.runnerId);
  const openCli = openComputer && openRunner?.clis.find((c) => c.id === openComputer.cli);

  return (
    <Section title={t("projectSettings.threads")} hint={t("projectSettings.threadsDescription")}>
      <ValueRow
        label={t("projectSettings.tasks")}
        value={`${t(`projectSettings.where.${s.taskTarget}` as MessageKey)} · ${t(`projectSettings.where.${s.taskTarget}Hint` as MessageKey)}`}
        onPress={canManage ? () => setOpen("where") : undefined}
      />
      {workspaces.map((w) => {
        const runner = runners.find((r) => r.id === w.runnerId);
        const cli = runner?.clis.find((c) => c.id === w.cli);
        const rest = cli ? cliDefaultSummary(cli, s.cliModels[w.cli], t) : "";
        return (
          <ValueRow
            key={w.runnerId}
            label={several && w.isDefault ? `🖥 ${w.runnerName} · ${t("localFolder.default")}` : `🖥 ${w.runnerName}`}
            value={[cliName(w.cli), rest].filter(Boolean).join(" · ")}
            // Only the computer's owner has its lists, and only they change its CLI.
            onPress={canManage && runner ? () => setOpen(`computer:${w.runnerId}`) : undefined}
          />
        );
      })}
      <ValueRow
        label={`☁ ${t("projectSettings.cloudRow")}`}
        value={[t(`projectSettings.cloudCli.${s.cloudCli}` as MessageKey), cloudModel].filter(Boolean).join(" · ")}
        onPress={canManage ? () => setOpen("cloud") : undefined}
      />
      <ValueRow
        label={t("projectSettings.cloudNetwork")}
        value={t(`projectSettings.cloudNetwork.${s.cloudNetwork.mode}`)}
        onPress={
          canManage
            ? () => {
                setHosts(s.cloudNetwork.mode === "limited" ? s.cloudNetwork.hosts.join("\n") : "");
                setInvalidHosts([]);
                setOpen("network");
              }
            : undefined
        }
      />
      {workspaces.length === 0 && <Text style={styles.hint}>{t("projectSettings.noComputers")}</Text>}
      {(save.error ?? setCli.error) && <Notice tone="bad">{errorMessage(save.error ?? setCli.error, t("common.error"))}</Notice>}

      <Sheet open={open === "where"} onClose={() => setOpen(null)} title={t("projectSettings.tasks")} hint={t("projectSettings.tasksDescription")}>
        {TaskTarget.options.map((target) => (
          <Option
            key={target}
            kind="radio"
            wrap
            checked={s.taskTarget === target}
            title={t(`projectSettings.where.${target}` as MessageKey)}
            note={t(`projectSettings.where.${target}Hint` as MessageKey)}
            onPress={() => {
              if (target !== s.taskTarget) save.mutate({ taskTarget: target });
              setOpen(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet
        open={open === "cloud"}
        onClose={() => setOpen(null)}
        title={t("projectSettings.cloudCli")}
        hint={`${t("projectSettings.cloudCliHint")} ${t(onServerProvider ? "projectSettings.cloudModelServerHint" : "projectSettings.cloudModelOwnHint")}`}
      >
        {CloudCli.options.map((cli) => (
          <Option
            key={cli}
            kind="radio"
            checked={s.cloudCli === cli}
            title={t(`projectSettings.cloudCli.${cli}` as MessageKey)}
            onPress={() => {
              if (cli !== s.cloudCli) save.mutate({ cloudCli: cli });
              setOpen(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet open={open === "network"} onClose={() => setOpen(null)} title={t("projectSettings.cloudNetwork")} hint={t("projectSettings.cloudNetworkHint")}>
        <Option
          kind="radio"
          checked={s.cloudNetwork.mode === "open"}
          title={t("projectSettings.cloudNetwork.open")}
          onPress={() => {
            if (s.cloudNetwork.mode !== "open") save.mutate({ cloudNetwork: { mode: "open" } });
            setOpen(null);
          }}
        />
        <Option
          kind="radio"
          checked={s.cloudNetwork.mode === "limited"}
          title={t("projectSettings.cloudNetwork.limited")}
          onPress={() => {
            if (s.cloudNetwork.mode !== "limited") save.mutate({ cloudNetwork: { mode: "limited", hosts: [] } });
          }}
        />
        {s.cloudNetwork.mode === "limited" && (
          <>
            <Text style={styles.part}>{t("projectSettings.cloudNetworkHosts")}</Text>
            <Input value={hosts} onChangeText={setHosts} multiline placeholder={"api.example.com\n*.example.org"} style={styles.hosts} />
            <Text style={styles.hint}>{t("projectSettings.cloudNetworkHostsHint", { hosts: DEFAULT_CLOUD_HOSTS.join(", ") })}</Text>
            {invalidHosts.length > 0 && <Notice tone="bad">{t("projectSettings.cloudNetworkInvalid", { hosts: invalidHosts.join(", ") })}</Notice>}
            <Button
              onPress={() => {
                const parsed = parseCloudHosts(hosts);
                if ("invalid" in parsed) return setInvalidHosts(parsed.invalid);
                save.mutate({ cloudNetwork: { mode: "limited", hosts: parsed.hosts } });
                setOpen(null);
              }}
            >
              {t("settings.save")}
            </Button>
          </>
        )}
      </Sheet>
      {openComputer && openRunner && (
        <ComputerSheet
          title={openComputer.runnerName}
          top={
            <>
              <Text style={styles.part}>{t("threadSettings.cli")}</Text>
              {openRunner.clis.map((c) => (
                <Option
                  key={c.id}
                  kind="radio"
                  cli={c.id}
                  checked={c.id === openComputer.cli}
                  title={cliName(c.id)}
                  onPress={() => {
                    if (c.id !== openComputer.cli) setCli.mutate({ runnerId: openComputer.runnerId, path: openComputer.path, cli: c.id });
                    setOpen(null);
                  }}
                />
              ))}
            </>
          }
          cli={openCli}
          value={s.cliModels[openComputer.cli]}
          onChange={(next) => save.mutate({ cliModels: { ...s.cliModels, [openComputer.cli]: next } })}
          onClose={() => setOpen(null)}
        />
      )}
    </Section>
  );
}

/** A computer's sheet: its CLI choice, then that CLI's default model, effort and login. */
function ComputerSheet({
  title,
  top,
  cli,
  value,
  onChange,
  onClose,
}: {
  title: string;
  top: ReactNode;
  cli: RunnerCli | undefined;
  value: CliModelDefault | undefined;
  onChange: (next: CliModelDefault) => void;
  onClose: () => void;
}) {
  // The folder's CLI is no longer installed there: only the CLI choice.
  if (!cli) {
    return (
      <Sheet open onClose={onClose} title={title}>
        {top}
      </Sheet>
    );
  }
  return <CliDefaultSheet title={title} cli={cli} value={value} onChange={onChange} onClose={onClose} top={top} />;
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600" },
    hosts: { minHeight: 72, paddingTop: 8, textAlignVertical: "top" },
  }),
);

import { threadStart } from "@myrel/client";
import type { MessageKey } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { CloudCli, DEFAULT_CLOUD_HOSTS, parseCloudHosts, type ProjectSettings, type ProjectWorkspace, type Runner, TaskTarget } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, radius } from "../../theme";
import { Option, Sheet } from "../cli-picker";
import { Notice, Section, ValueRow } from "../settings-section";
import { Button, errorMessage, Input, Spinner } from "../ui";
import { computerSummary } from "./cli-models";
import { CloudEnvForm, cloudEnvSummary } from "./cloud-env";
import { PlaceList } from "./folders";
import { useProjectSettings } from "./general";

/**
 * Where the project's threads run, with what and in which order, first on the Work page as on the web:
 * where a new thread would start right now, the choice of place (ProjectSettings.taskTarget), then the
 * computers and the cloud in the order a new thread tries them (PlaceList).
 */
export function ThreadsSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const { settings, save } = useProjectSettings(projectId);
  const { data: workspaces = [], isPending } = useQuery({
    queryKey: [...workspaceQueryKey(server, projectId), "all"],
    queryFn: () => api.getWorkspaces(projectId),
  });
  // Only the person's own computers: the ones that take their threads.
  const { data: runners = [], isPending: runnersPending } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const providers = useQuery({ queryKey: ["providers", server], queryFn: () => api.listProviders() });
  const [open, setOpen] = useState<"where" | "cloud" | "network" | "env" | null>(null);
  const [hosts, setHosts] = useState("");
  const [invalidHosts, setInvalidHosts] = useState<string[]>([]);
  if (!settings.data || isPending || runnersPending) {
    return (
      <View style={styles.center}>
        <Spinner />
      </View>
    );
  }
  const s = settings.data;
  // What a cloud turn really runs with: the server's cloud model on its own provider, else the project's.
  const list = providers.data;
  const effective = s.provider ?? list?.serverDefault;
  const info = list?.providers.find((p) => p.id === effective);
  const onServerProvider = !!list && effective === list.serverDefault;
  const short = (id: string) => id.split("/").pop() ?? id;
  const cloudModel = !list ? "" : onServerProvider ? t("projectSettings.cloudServerModel") : info ? short(s.model?.trim() || info.defaultModel) : "";
  const cloudSummary = [
    t(`projectSettings.cloudCli.${s.cloudCli}` as MessageKey),
    cloudModel,
    s.cloudNetwork.mode === "limited" && t("projectSettings.cloudNetwork.limited"),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={{ gap: 12 }}>
      <Section title={t("projectSettings.threads")} hint={t(`projectSettings.where.${s.taskTarget}Hint`)}>
        <StartBox settings={s} workspaces={workspaces} runners={runners} cloudSummary={cloudSummary} />
        <ValueRow
          label={t("projectSettings.tasks")}
          value={t(`projectSettings.where.${s.taskTarget}`)}
          onPress={canManage ? () => setOpen("where") : undefined}
        />
      </Section>
      {!canManage && <Text style={styles.hint}>{t("projectFolders.readOnly")}</Text>}
      <PlaceList
        projectId={projectId}
        canManage={canManage}
        settings={s}
        onSave={(input) => save.mutate(input)}
        workspaces={workspaces}
        runners={runners}
        cloudSummary={cloudSummary}
        cloudRows={
          <>
            <ValueRow
              label={t("projectSettings.cloudCli")}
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
            {/* Servers before it send none. */}
            {s.cloudEnv && (
              <ValueRow label={t("projectSettings.cloudEnv")} value={cloudEnvSummary(s.cloudEnv, t)} onPress={canManage ? () => setOpen("env") : undefined} />
            )}
          </>
        }
      />
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}

      <Sheet open={open === "where"} onClose={() => setOpen(null)} title={t("projectSettings.tasks")} hint={t("projectSettings.threadsDescription")}>
        {TaskTarget.options.map((target) => (
          <View key={target}>
            <Option
              kind="radio"
              wrap
              checked={s.taskTarget === target}
              title={t(`projectSettings.where.${target}`)}
              onPress={() => {
                if (target !== s.taskTarget) save.mutate({ taskTarget: target });
                setOpen(null);
              }}
            />
            <Text style={[styles.hint, styles.optionHint]}>{t(`projectSettings.where.${target}Hint`)}</Text>
          </View>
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
      <Sheet open={open === "env"} onClose={() => setOpen(null)} title={t("projectSettings.cloudEnv")}>
        {open === "env" && s.cloudEnv && (
          <CloudEnvForm
            value={s.cloudEnv}
            error={save.error ? errorMessage(save.error, t("common.error")) : null}
            onSave={(cloudEnv) => save.mutateAsync({ cloudEnv })}
          />
        )}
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
    </View>
  );
}

/** Where a thread the person opens now would start, with what, and what takes over when that is off. */
function StartBox({
  settings,
  workspaces,
  runners,
  cloudSummary,
}: {
  settings: ProjectSettings;
  workspaces: ProjectWorkspace[];
  runners: Runner[];
  cloudSummary: string;
}) {
  const t = useT();
  const styles = useStyles();
  const start = threadStart(
    settings.taskTarget,
    workspaces,
    runners.map((r) => r.id),
  );
  const names = (list: ProjectWorkspace[]) => list.map((w) => w.runnerName);
  const next = start.kind === "computer" ? [...names(start.next), ...(start.thenCloud ? [t("projectSettings.cloudRow")] : [])] : [];
  const notes = [
    start.skipped.length > 0 && t("projectSettings.start.skipped", { names: names(start.skipped).join(", ") }),
    start.kind === "computer" && (next.length > 0 ? t("projectSettings.start.next", { names: next.join(", ") }) : t("projectSettings.start.nextNone")),
    start.kind !== "computer" && start.why === "notOwn" && t("projectSettings.start.notOwn"),
    start.kind !== "computer" && start.why === "noComputer" && t("projectSettings.start.noComputer"),
  ].filter((note) => note !== false);
  const runsWith =
    start.kind === "computer"
      ? computerSummary(
          start.workspace,
          runners.find((r) => r.id === start.workspace.runnerId),
          settings.cliModels[start.workspace.cli],
          t,
        )
      : cloudSummary;
  return (
    <View style={[styles.start, start.kind === "none" && styles.startNone]}>
      <Text style={styles.hint}>{t(start.kind === "none" ? "projectSettings.start.none" : "projectSettings.start.title")}</Text>
      {start.kind !== "none" && (
        <Text style={styles.startLine}>
          <Text style={styles.startPlace}>{start.kind === "computer" ? start.workspace.runnerName : t("projectSettings.cloudRow")}</Text>
          {` · ${runsWith}`}
        </Text>
      )}
      {notes.map((note) => (
        <Text key={note} style={styles.hint}>
          {note}
        </Text>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    center: { alignItems: "center", paddingVertical: 16 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    optionHint: { paddingLeft: 40, paddingRight: 8, paddingBottom: 6 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600" },
    hosts: { minHeight: 72, paddingTop: 8, textAlignVertical: "top" },
    start: { gap: 2, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.accentBorderSoft, backgroundColor: colors.accentSoft, padding: 12 },
    startNone: { borderColor: colors.warnLine, backgroundColor: colors.warnSoft },
    startLine: { color: colors.body, fontSize: 15, lineHeight: 21 },
    startPlace: { color: colors.fg, fontWeight: "600" },
  }),
);

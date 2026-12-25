import { useT } from "@myrel/i18n/react";
import type { ProviderId } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSession } from "../../lib/session";
import { makeStyles } from "../../theme";
import { Option, Sheet } from "../cli-picker";
import { Notice, Section, ValueRow } from "../settings-section";
import { Button, errorMessage, Input } from "../ui";
import { CliModelSettings } from "./cli-models";
import { useProjectSettings } from "./general";
import { UpkeepSettingsSection } from "./upkeep";

/**
 * "Myrel's server and cloud" under Advanced of the web's Models tab: the provider and key the coordinator (on
 * the server) and cloud threads use, and the coordinator's model. The CLI in the cloud is on the
 * Work page's cloud row. Keys are added under the
 * web's Settings → Model keys; here a project picks among the ones the person can see.
 */
export function ModelSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const { settings, save } = useProjectSettings(projectId);
  const providers = useQuery({ queryKey: ["providers", server], queryFn: () => api.listProviders() });
  const keys = useQuery({ queryKey: ["keys", server], queryFn: () => api.listKeys() });
  const [open, setOpen] = useState<"provider" | "key" | null>(null);
  const [model, setModel] = useState("");
  const savedModel = settings.data?.model ?? "";
  useEffect(() => setModel(savedModel), [savedModel]);
  if (!settings.data) return null;
  const s = settings.data;

  const list = providers.data;
  const effective = s.provider ?? list?.serverDefault;
  const info = list?.providers.find((p) => p.id === effective);
  const usableKeys = (keys.data ?? []).filter((k) => k.provider === effective);
  // A key you cannot see (someone else's) stays selected but is shown as such.
  const foreignKey = !!s.keyId && !(keys.data ?? []).some((k) => k.id === s.keyId);
  const ownKey = (keys.data ?? []).find((k) => k.id === s.keyId);
  const serverDefault = list
    ? t("projectSettings.serverDefaultNamed", { name: list.providers.find((p) => p.id === list.serverDefault)?.name ?? "" })
    : t("projectSettings.serverDefault");
  const keyLabel = ownKey
    ? `${ownKey.label} ${ownKey.hint}`
    : foreignKey
      ? t("projectSettings.foreignKey")
      : info?.serverKey
        ? t("projectSettings.serverKey")
        : t("projectSettings.noKey");
  const modelChanged = model.trim() !== (s.model ?? "");
  // On the server's own provider a cloud turn takes the server's cloud model, not this one.
  const onServerProvider = !!list && effective === list.serverDefault;
  const description =
    s.coordinator.mode === "cli" ? `${t("projectSettings.serverDescription")} ${t("coordinator.modelFallback")}` : t("projectSettings.serverDescription");

  return (
    <>
      <Section title={t("projectSettings.server")} hint={description}>
        <ValueRow
          label={t("projectSettings.provider")}
          value={s.provider ? (list?.providers.find((p) => p.id === s.provider)?.name ?? s.provider) : serverDefault}
          onPress={canManage ? () => setOpen("provider") : undefined}
        />
        <ValueRow label={t("projectSettings.key")} value={keyLabel} onPress={canManage ? () => setOpen("key") : undefined} />
        <Text style={styles.hint}>{`${t("projectSettings.keyHintBefore")} ${t("settings.keys")}${t("projectSettings.keyHintAfter")}`}</Text>
        {!s.keyId && info && !info.serverKey && <Notice>{t("projectSettings.missingKey", { provider: info.name })}</Notice>}
        <View style={{ gap: 8, paddingTop: 6 }}>
          <Text style={styles.label}>{t("projectSettings.coordinatorModel")}</Text>
          <Input
            value={model}
            onChangeText={setModel}
            editable={canManage}
            accessibilityLabel={t("projectSettings.coordinatorModel")}
            placeholder={info?.defaultModel ?? t("projectSettings.modelPlaceholder")}
            returnKeyType="done"
            onSubmitEditing={() => modelChanged && save.mutate({ model: model.trim() || null })}
          />
          {info && (
            <Text style={styles.hint}>
              {`${t("projectSettings.modelHint", { model: info.defaultModel })}. ${t(
                onServerProvider ? "projectSettings.coordinatorModelServer" : "projectSettings.coordinatorModelOwn",
              )}`}
            </Text>
          )}
          {canManage && modelChanged && (
            <Button onPress={() => save.mutate({ model: model.trim() || null })} pending={save.isPending && save.variables?.model !== undefined}>
              {t("settings.saveChanges")}
            </Button>
          )}
        </View>
        {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
      </Section>

      <Sheet open={open === "provider"} onClose={() => setOpen(null)} title={t("projectSettings.provider")}>
        <ScrollView style={{ maxHeight: 360 }}>
          {[null, ...(list?.providers ?? []).map((p) => p.id)].map((id: ProviderId | null) => (
            <Option
              key={id ?? ""}
              kind="radio"
              checked={s.provider === id}
              title={id ? (list?.providers.find((p) => p.id === id)?.name ?? id) : serverDefault}
              onPress={() => {
                // Another provider takes its own model and key, as on the web.
                if (id !== s.provider) save.mutate({ provider: id, model: null, keyId: null });
                setOpen(null);
              }}
            />
          ))}
        </ScrollView>
      </Sheet>
      <Sheet open={open === "key"} onClose={() => setOpen(null)} title={t("projectSettings.key")}>
        <ScrollView style={{ maxHeight: 360 }}>
          <Option
            kind="radio"
            checked={!s.keyId}
            title={info?.serverKey ? t("projectSettings.serverKey") : t("projectSettings.noKey")}
            onPress={() => {
              if (s.keyId) save.mutate({ keyId: null });
              setOpen(null);
            }}
          />
          {foreignKey && <Option kind="radio" checked title={t("projectSettings.foreignKey")} onPress={() => setOpen(null)} />}
          {usableKeys.map((k) => (
            <Option
              key={k.id}
              kind="radio"
              checked={s.keyId === k.id}
              title={`${k.label} ${k.hint}`}
              note={k.scope === "instance" ? t("projectSettings.shared") : undefined}
              onPress={() => {
                if (k.id !== s.keyId) save.mutate({ keyId: k.id });
                setOpen(null);
              }}
            />
          ))}
        </ScrollView>
      </Sheet>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    label: { color: colors.muted, fontSize: 13, fontWeight: "500" },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
  }),
);

/**
 * Advanced on the Models page, as on the web: memory upkeep, the provider and key, the coordinator's
 * model and the other CLIs' defaults, folded away until asked for (or while the provider has no key).
 */
export function AdvancedModelSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { api, server } = useSession();
  const { settings } = useProjectSettings(projectId);
  const providers = useQuery({ queryKey: ["providers", server], queryFn: () => api.listProviders() });
  const [open, setOpen] = useState(false);
  const s = settings.data;
  const info = providers.data?.providers.find((p) => p.id === (s?.provider ?? providers.data?.serverDefault));
  const noKey = !!s && !s.keyId && !!info && !info.serverKey;
  const shown = open || noKey;
  return (
    <>
      <Section title={t("projectSettings.advanced")}>
        <ValueRow label={t("projectSettings.advancedSummary")} value={shown ? t("projectSettings.hide") : t("projectSettings.show")} onPress={() => setOpen(!shown)} />
      </Section>
      {shown && (
        <>
          <UpkeepSettingsSection projectId={projectId} canManage={canManage} />
          <ModelSettings projectId={projectId} canManage={canManage} />
          <CliModelSettings projectId={projectId} canManage={canManage} />
        </>
      )}
    </>
  );
}

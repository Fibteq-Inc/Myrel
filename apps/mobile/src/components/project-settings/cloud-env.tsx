import type { Translate } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { type CloudEnv, type CloudEnvInput, CloudVarName, formatCloudVars, MAX_CLOUD_SETUP, parseCloudVars } from "@myrel/protocol";
import { X } from "lucide-react-native";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { makeStyles, useColors } from "../../theme";
import { Notice } from "../settings-section";
import { Button, Input } from "../ui";

/** What is set, in a few words: "Setup script · 3 variables · 1 secret". */
export function cloudEnvSummary(env: CloudEnv, t: Translate): string {
  const parts = [
    env.setup && t("projectSettings.cloudEnv.hasSetup"),
    env.vars.length > 0 && t("projectSettings.cloudEnv.vars", { count: env.vars.length }),
    env.secretNames.length > 0 && t("projectSettings.cloudEnv.secrets", { count: env.secretNames.length }),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("projectSettings.cloudEnv.none");
}

/**
 * The cloud sandbox's setup script, variables and secret variables (ProjectSettings.cloudEnv), in a
 * sheet as on the web's Work tab. Secret values go in once and are never shown again.
 */
export function CloudEnvForm({ value, error, onSave }: { value: CloudEnv; error: string | null; onSave: (next: CloudEnvInput) => Promise<unknown> }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const [setup, setSetup] = useState(value.setup);
  const [vars, setVars] = useState(() => formatCloudVars(value.vars));
  const [invalid, setInvalid] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (input: CloudEnvInput) => {
    setBusy(true);
    const ok = await onSave(input).then(
      () => true,
      () => false,
    );
    setBusy(false);
    return ok;
  };
  const changed = setup.trimEnd() !== value.setup || vars.trim() !== formatCloudVars(value.vars);
  const wanted = name.trim();
  const badName = wanted !== "" && !CloudVarName.safeParse(wanted).success;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Text style={styles.hint}>{t("projectSettings.cloudEnvHint")}</Text>
      <Text style={styles.part}>{t("projectSettings.cloudSetup")}</Text>
      <Input
        value={setup}
        onChangeText={setSetup}
        multiline
        maxLength={MAX_CLOUD_SETUP}
        accessibilityLabel={t("projectSettings.cloudSetup")}
        placeholder={"apt-get update && apt-get install -y ffmpeg"}
        style={styles.area}
      />
      <Text style={styles.hint}>{t("projectSettings.cloudSetupHint")}</Text>
      <Text style={styles.part}>{t("projectSettings.cloudVars")}</Text>
      <Input
        value={vars}
        onChangeText={setVars}
        multiline
        accessibilityLabel={t("projectSettings.cloudVars")}
        placeholder={"API_URL=https://staging.example.com"}
        style={styles.area}
      />
      <Text style={styles.hint}>{t("projectSettings.cloudVarsHint")}</Text>
      {invalid.length > 0 && <Notice tone="bad">{t("projectSettings.cloudVarsInvalid", { names: invalid.join(", ") })}</Notice>}
      <Button
        disabled={!changed || busy}
        onPress={() => {
          const parsed = parseCloudVars(vars);
          if ("invalid" in parsed) return setInvalid(parsed.invalid);
          setInvalid([]);
          void save({ setup, vars: parsed.vars });
        }}
      >
        {t("settings.save")}
      </Button>

      <Text style={styles.part}>{t("projectSettings.cloudSecrets")}</Text>
      {value.secretNames.map((n) => (
        <View key={n} style={styles.secret}>
          <Text style={styles.secretName} numberOfLines={1}>
            {n}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("projectSettings.cloudSecretRemoveNamed", { name: n })}
            hitSlop={8}
            disabled={busy}
            onPress={() =>
              Alert.alert(t("projectSettings.cloudSecretRemoveTitle", { name: n }), t("projectSettings.cloudSecretRemoveBody"), [
                { text: t("common.cancel"), style: "cancel" },
                { text: t("projectSettings.cloudSecretRemove"), style: "destructive", onPress: () => void save({ removeSecrets: [n] }) },
              ])
            }
          >
            <X size={18} color={colors.subtle} />
          </Pressable>
        </View>
      ))}
      <Input value={name} onChangeText={setName} accessibilityLabel={t("projectSettings.cloudSecretName")} placeholder="STRIPE_TEST_KEY" />
      {badName && <Notice tone="bad">{t("projectSettings.cloudVarsInvalid", { names: wanted })}</Notice>}
      <Input
        value={secret}
        onChangeText={setSecret}
        secureTextEntry
        autoComplete="off"
        accessibilityLabel={t("projectSettings.cloudSecretValue")}
        placeholder={t("projectSettings.cloudSecretValue")}
      />
      <Button
        variant="ghost"
        disabled={!wanted || badName || !secret || busy}
        onPress={() =>
          void save({ setSecrets: [{ name: wanted, value: secret }] }).then((ok) => {
            if (!ok) return;
            setName("");
            setSecret("");
          })
        }
      >
        {t(value.secretNames.includes(wanted) ? "projectSettings.cloudSecretReplace" : "projectSettings.cloudSecretAdd")}
      </Button>
      <Text style={styles.hint}>{t("projectSettings.cloudSecretsHint")}</Text>
      {error && <Notice tone="bad">{error}</Notice>}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    scroll: { flexGrow: 0, flexShrink: 1 },
    body: { gap: 8, paddingBottom: 8 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600", marginTop: 6 },
    area: { minHeight: 84, maxHeight: 200, paddingTop: 8, textAlignVertical: "top" },
    secret: { flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, paddingVertical: 8 },
    secretName: { flex: 1, color: colors.fg, fontSize: 14 },
  }),
);

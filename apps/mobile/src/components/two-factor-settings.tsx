import { type Passkey, qrPath, recoveryCodesFile, totpSecret, twoFactorProblem } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { useMemo, useState } from "react";
import { Alert, Linking, Pressable, Share, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useSession } from "../lib/session";
import { makeStyles, mono, radius, useColors } from "../theme";
import { Notice, Section } from "./settings-section";
import { Button, errorMessage, Input } from "./ui";

type Step =
  | { kind: "idle" }
  | { kind: "password"; action: "enable" | "disable" | "codes" }
  | { kind: "setup"; uri: string; codes: string[] }
  | { kind: "codes"; codes: string[] };

/**
 * Settings: two-step sign-in (an authenticator app's code after the password, recovery codes) and
 * the account's passkeys, like the web's Account page. On the phone the app is opened with the
 * otpauth:// link rather than scanned; passkeys are added in the browser (they belong to the
 * server's web address) and listed and removed here.
 */
export function TwoFactorSettings() {
  const { info } = useSession();
  if (!info?.auth.twoFactor) return null;
  return (
    <>
      <TwoFactorSection />
      {info.auth.passkey && <PasskeysSection />}
    </>
  );
}

function useProblem() {
  const t = useT();
  return (err: unknown) => {
    const problem = twoFactorProblem(err);
    return problem ? t(`twoFactor.${problem}`) : errorMessage(err, t("common.error"));
  };
}

function TwoFactorSection() {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const describe = useProblem();
  const { api, user, refresh } = useSession();
  const enabled = user?.twoFactorEnabled === true;
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);

  const withPassword = useMutation({
    mutationFn: async (action: "enable" | "disable" | "codes") => {
      if (action === "enable") {
        const { totpURI, backupCodes } = await api.enableTwoFactor(password);
        setStep({ kind: "setup", uri: totpURI, codes: backupCodes });
      } else if (action === "disable") {
        await api.disableTwoFactor(password);
        await refresh();
        setStep({ kind: "idle" });
      } else {
        setStep({ kind: "codes", codes: await api.newRecoveryCodes(password) });
      }
      setPassword("");
      setDone(false);
    },
  });

  const confirm = useMutation({
    mutationFn: async () => {
      await api.confirmTwoFactor(code);
      setCode("");
      await refresh();
      setStep({ kind: "idle" });
      setDone(true);
    },
  });

  const cancel = () => {
    setStep({ kind: "idle" });
    setPassword("");
    setCode("");
    withPassword.reset();
    confirm.reset();
  };

  return (
    <Section title={t("settings.twoFactor")} hint={t("settings.twoFactorHint")}>
      {step.kind === "idle" && (
        <View style={{ gap: 10 }}>
          <Text style={[styles.value, { color: enabled ? colors.ok : colors.subtle }]}>
            {enabled ? t("settings.twoFactorOn") : t("settings.twoFactorOff")}
          </Text>
          {done && <Text style={[styles.hint, { color: colors.ok }]}>{t("settings.twoFactorDone")}</Text>}
          {enabled ? (
            <View style={styles.buttons}>
              <Button variant="ghost" onPress={() => setStep({ kind: "password", action: "codes" })}>
                {t("settings.twoFactorNewCodes")}
              </Button>
              <Button variant="ghost" onPress={() => setStep({ kind: "password", action: "disable" })}>
                {t("settings.twoFactorDisable")}
              </Button>
            </View>
          ) : (
            <Button onPress={() => setStep({ kind: "password", action: "enable" })}>{t("settings.twoFactorEnable")}</Button>
          )}
        </View>
      )}

      {step.kind === "password" && (
        <View style={{ gap: 10 }}>
          {step.action === "disable" && <Text style={styles.hint}>{t("settings.twoFactorDisableHint")}</Text>}
          {step.action === "codes" && <Text style={styles.hint}>{t("settings.twoFactorNewCodesHint")}</Text>}
          <Input
            value={password}
            onChangeText={setPassword}
            placeholder={t("settings.twoFactorPassword")}
            accessibilityLabel={t("settings.twoFactorPassword")}
            secureTextEntry
            textContentType="password"
            autoComplete="current-password"
            autoFocus
            returnKeyType="go"
            onSubmitEditing={() => password && withPassword.mutate(step.action)}
          />
          {withPassword.error && <Notice tone="bad">{describe(withPassword.error)}</Notice>}
          <View style={styles.buttons}>
            <Button onPress={() => withPassword.mutate(step.action)} pending={withPassword.isPending} disabled={!password}>
              {t("settings.twoFactorContinue")}
            </Button>
            <Button variant="ghost" onPress={cancel}>
              {t("mobile.cancel")}
            </Button>
          </View>
        </View>
      )}

      {step.kind === "setup" && (
        <View style={{ gap: 14 }}>
          <Text style={styles.body}>{t("settings.twoFactorScanPhone")}</Text>
          <Button onPress={() => void Linking.openURL(step.uri).catch(() => Alert.alert(t("settings.twoFactorNoApp")))}>
            {t("settings.twoFactorOpenApp")}
          </Button>
          <View style={styles.keyRow}>
            <QrCode text={step.uri} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.hint}>{t("settings.twoFactorKey")}</Text>
              <Text selectable style={styles.key}>
                {totpSecret(step.uri)}
              </Text>
              <Pressable onPress={() => void Clipboard.setStringAsync(totpSecret(step.uri).replace(/\s/g, ""))} accessibilityRole="button" hitSlop={8}>
                <Text style={styles.link}>{t("settings.twoFactorCopy")}</Text>
              </Pressable>
            </View>
          </View>
          <RecoveryCodes codes={step.codes} />
          <Text style={styles.body}>{t("settings.twoFactorConfirm")}</Text>
          <Input
            value={code}
            onChangeText={setCode}
            placeholder="123456"
            accessibilityLabel={t("login.code")}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="one-time-code"
            maxLength={7}
            style={{ fontFamily: mono, letterSpacing: 4 }}
          />
          {confirm.error && <Notice tone="bad">{describe(confirm.error)}</Notice>}
          <View style={styles.buttons}>
            <Button onPress={() => confirm.mutate()} pending={confirm.isPending} disabled={code.replace(/\s/g, "").length !== 6}>
              {t("settings.twoFactorFinish")}
            </Button>
            <Button variant="ghost" onPress={cancel}>
              {t("mobile.cancel")}
            </Button>
          </View>
        </View>
      )}

      {step.kind === "codes" && (
        <View style={{ gap: 12 }}>
          <RecoveryCodes codes={step.codes} />
          <Button onPress={cancel}>{t("settings.twoFactorSaved")}</Button>
        </View>
      )}
    </Section>
  );
}

/** The QR code on a light square, as scanners expect it in either theme (for adding it on another device). */
function QrCode({ text }: { text: string }) {
  const t = useT();
  const { size, d } = useMemo(() => qrPath(text), [text]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={t("settings.twoFactorQr")} style={{ borderRadius: 6, overflow: "hidden" }}>
      <Svg width={112} height={112} viewBox={`0 0 ${size} ${size}`}>
        <Path d={`M0 0h${size}v${size}h-${size}z`} fill="white" />
        <Path d={d} fill="black" />
      </Svg>
    </View>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { server, user } = useSession();
  const [copied, setCopied] = useState(false);
  const text = recoveryCodesFile(codes, server, user?.email ?? "");
  return (
    <View style={{ gap: 8 }}>
      <Text style={[styles.body, { fontWeight: "600" }]}>{t("settings.twoFactorCodes")}</Text>
      <Text style={[styles.hint, { color: colors.warn }]}>{t("settings.twoFactorCodesHint")}</Text>
      <View style={styles.codes}>
        {codes.map((c) => (
          <Text key={c} selectable style={styles.code}>
            {c}
          </Text>
        ))}
      </View>
      <View style={styles.buttons}>
        <Button variant="ghost" onPress={() => void Share.share({ message: text })}>
          {t("settings.twoFactorShare")}
        </Button>
        <Button
          variant="ghost"
          onPress={() => {
            void Clipboard.setStringAsync(text);
            setCopied(true);
          }}
        >
          {copied ? t("settings.twoFactorCopied") : t("settings.twoFactorCopy")}
        </Button>
      </View>
    </View>
  );
}

function PasskeysSection() {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const { data: passkeys = [] } = useQuery({ queryKey: ["passkeys"], queryFn: () => api.listPasskeys() });
  const remove = useMutation({
    mutationFn: (id: string) => api.deletePasskey(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["passkeys"] }),
    onError: (err) => Alert.alert(errorMessage(err, t("common.error"))),
  });

  function confirmRemove(p: Passkey) {
    const name = p.name || t("settings.passkeyUnnamed");
    Alert.alert(t("settings.passkeyRemoveTitle"), t("settings.passkeyRemoveBody", { name }), [
      { text: t("mobile.cancel"), style: "cancel" },
      { text: t("settings.passkeyRemove"), style: "destructive", onPress: () => remove.mutate(p.id) },
    ]);
  }

  return (
    <Section title={t("settings.passkeys")} hint={t("settings.passkeyInBrowser", { host: server.replace(/^https?:\/\//, "") })}>
      <Text style={styles.hint}>{t("settings.passkeysHint")}</Text>
      {passkeys.length === 0 ? (
        <Text style={styles.hint}>{t("settings.passkeyNone")}</Text>
      ) : (
        passkeys.map((p) => (
          <View key={p.id} style={styles.passkey}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.value} numberOfLines={1}>
                {p.name || t("settings.passkeyUnnamed")}
              </Text>
              <Text style={styles.hint}>{t("settings.passkeyAdded", { date: new Date(p.createdAt).toLocaleDateString() })}</Text>
            </View>
            <Pressable onPress={() => confirmRemove(p)} accessibilityRole="button" hitSlop={8}>
              <Text style={styles.link}>{t("settings.passkeyRemove")}</Text>
            </Pressable>
          </View>
        ))
      )}
      <Button variant="ghost" onPress={() => void WebBrowser.openBrowserAsync(`${server}/settings`)}>
        {t("settings.passkeyOpenBrowser")}
      </Button>
    </Section>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    value: { color: colors.fg, fontSize: 15 },
    body: { color: colors.body, fontSize: 14, lineHeight: 20 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    link: { color: colors.link, fontSize: 13 },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    keyRow: { flexDirection: "row", alignItems: "center", gap: 14 },
    key: { color: colors.fg, fontFamily: mono, fontSize: 14 },
    codes: {
      flexDirection: "row",
      flexWrap: "wrap",
      rowGap: 4,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.sunken,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    code: { width: "50%", color: colors.fg, fontFamily: mono, fontSize: 14 },
    passkey: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  }),
);

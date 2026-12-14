import { useT } from "@myrel/i18n/react";
import type { Connector, ConnectorSignInStarted, Runner } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { CircleAlert, CircleCheck, Copy, ExternalLink, LogIn, RefreshCw } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { runnersQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Sheet } from "../cli-picker";
import { Button, errorMessage, Input, Spinner } from "../ui";
import { SmallButton } from "./connector-form";

type Waiting = Extract<ConnectorSignInStarted, { login: unknown }>["login"] & { runnerId: string };

/**
 * A command connector's own sign-in on the computers of whoever set the command, as on the web:
 * each computer's status, and the steps in a bottom sheet. The page's code goes to the computer only.
 */
export function ConnectorSignIn({ connector: c, projectId }: { connector: Connector; projectId: string }) {
  const t = useT();
  const styles = useStyles();
  const { api, server, user } = useSession();
  const { data: runners = [] } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  if (!c.signIn) return null;
  const mine = !!user && c.setBy === user.id;
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.label}>{t("connectors.signInCli.title")}</Text>
      {c.runsOn === "cloud" ? (
        <Text style={styles.sub}>{t("connectors.signInCli.cloud")}</Text>
      ) : !mine ? (
        <Text style={styles.sub}>{t("connectors.signInCli.notYours")}</Text>
      ) : runners.length === 0 ? (
        <Text style={styles.sub}>{t("connectors.signInCli.noComputer")}</Text>
      ) : (
        runners.map((r) => <RunnerSignIn key={r.id} connector={c} runner={r} projectId={projectId} />)
      )}
    </View>
  );
}

function RunnerSignIn({ connector: c, runner, projectId }: { connector: Connector; runner: Runner; projectId: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const supported = runner.features.includes("connector-login");
  const ready = runner.online && supported;
  const key = ["connector-sign-in", server, c.id, runner.id] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.checkConnectorSignIn(c.id, runner.id, projectId),
    enabled: ready && !!c.signIn?.status,
    staleTime: 60_000,
    retry: false,
  });
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const waitingRef = useRef<Waiting | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    waitingRef.current = waiting;
  }, [waiting]);
  useEffect(
    () => () => {
      const w = waitingRef.current;
      if (w) void api.cancelConnectorSignIn(c.id, w.runnerId, w.loginId, projectId).catch(() => {});
    },
    [api, c.id, projectId],
  );

  const settle = (signedIn: boolean | null) => {
    queryClient.setQueryData(key, signedIn);
    setWaiting(null);
    setCode("");
  };
  const finish = useMutation({
    mutationFn: (w: Waiting) => api.finishConnectorSignIn(c.id, { runnerId: w.runnerId, loginId: w.loginId, ...(code.trim() && { code: code.trim() }) }, projectId),
    onSuccess: settle,
  });
  const start = useMutation({
    mutationFn: () => api.startConnectorSignIn(c.id, runner.id, projectId),
    onMutate: () => finish.reset(),
    onSuccess: (res) => {
      if ("login" in res) setWaiting({ ...res.login, runnerId: runner.id });
      else settle(res.signedIn);
    },
  });
  const close = () => {
    const w = waiting;
    setWaiting(null);
    setCode("");
    if (w) void api.cancelConnectorSignIn(c.id, w.runnerId, w.loginId, projectId).catch(() => {});
  };
  const error = start.error ?? finish.error ?? status.error;
  const signedIn = status.data;

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.name}>{runner.name}</Text>
        {!runner.online ? (
          <Text style={styles.sub}>{t("connectors.signInCli.offline")}</Text>
        ) : !supported ? (
          <Text style={styles.sub}>{t("connectors.signInCli.update")}</Text>
        ) : status.isFetching ? (
          <Spinner size={14} />
        ) : signedIn === true ? (
          <View style={styles.row}>
            <CircleCheck size={13} color={colors.ok} />
            <Text style={[styles.sub, { color: colors.ok }]}>{t("connectors.signInCli.signedIn")}</Text>
          </View>
        ) : signedIn === false ? (
          <View style={styles.row}>
            <CircleAlert size={13} color={colors.warn} />
            <Text style={[styles.sub, { color: colors.warn }]}>{t("connectors.signInCli.signedOut")}</Text>
          </View>
        ) : c.signIn?.status ? null : (
          <Text style={styles.sub}>{t("connectors.signInCli.unknown")}</Text>
        )}
      </View>
      {ready && (
        <View style={styles.actions}>
          <SmallButton
            icon={start.isPending ? <Spinner size={14} /> : <LogIn size={14} color={colors.fg} />}
            label={signedIn ? t("connectors.signInCli.again") : t("connectors.signInCli.start")}
            disabled={start.isPending}
            onPress={() => start.mutate()}
          />
          {c.signIn?.status && (
            <SmallButton
              icon={<RefreshCw size={14} color={colors.fg} />}
              label={t("connectors.signInCli.recheck")}
              disabled={status.isFetching}
              onPress={() => void status.refetch()}
            />
          )}
        </View>
      )}
      {finish.isSuccess && finish.data === false && <Text style={styles.bad}>{t("connectors.signInCli.failed")}</Text>}
      {error && <Text style={styles.bad}>{errorMessage(error, t("common.error"))}</Text>}

      <Sheet open={!!waiting} onClose={close} title={t("connectors.signInCli.title")} hint={waiting ? t("connectors.signInCli.stays", { computer: runner.name }) : undefined}>
        {waiting && (
          <View style={{ gap: 14, paddingVertical: 4 }}>
            {waiting.userCode && (
              <View style={{ gap: 6 }}>
                <Text style={styles.body}>{t("connectors.signInCli.noteCode")}</Text>
                <Text selectable style={styles.userCode}>
                  {waiting.userCode}
                </Text>
              </View>
            )}
            <View style={{ gap: 6 }}>
              <Text style={styles.body}>{t("connectors.signInCli.openPage", { host: hostOf(waiting.url) })}</Text>
              <View style={styles.actions}>
                <SmallButton icon={<ExternalLink size={14} color={colors.fg} />} label={t("connectors.signInCli.open")} onPress={() => void Linking.openURL(waiting.url).catch(() => {})} />
                <SmallButton
                  icon={<Copy size={14} color={colors.fg} />}
                  label={copied ? t("connectors.signInCli.copied") : t("connectors.signInCli.copy")}
                  onPress={() => {
                    void Clipboard.setStringAsync(waiting.url);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                />
              </View>
            </View>
            {waiting.needsCode ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.body}>{t("connectors.signInCli.pasteCode")}</Text>
                <Input value={code} onChangeText={setCode} secureTextEntry placeholder={t("connectors.signInCli.codePlaceholder")} style={{ fontFamily: mono }} />
              </View>
            ) : (
              <Text style={styles.body}>{t("connectors.signInCli.finishOnPage")}</Text>
            )}
            {finish.error && <Text style={styles.bad}>{errorMessage(finish.error, t("common.error"))}</Text>}
            <Button onPress={() => finish.mutate(waiting)} pending={finish.isPending} disabled={waiting.needsCode && !code.trim()}>
              {t("connectors.signInCli.finish")}
            </Button>
          </View>
        )}
      </Sheet>
    </View>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { gap: 8, padding: 12, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
    row: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    name: { color: colors.fg, fontSize: 14, fontWeight: "500" },
    label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
    sub: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    body: { color: colors.body, fontSize: 14, lineHeight: 20 },
    bad: { color: colors.bad, fontSize: 12 },
    userCode: { color: colors.fg, fontFamily: mono, fontSize: 20, fontWeight: "600", letterSpacing: 2 },
  }),
);

import { THEME_PREFERENCES } from "@myrel/client";
import { LOCALE_NAMES, LOCALES } from "@myrel/i18n";
import { type BillingSummary, type CheckModels, type CliId, modelsOf, REVIEW_CLIS, type ReviewModels } from "@myrel/protocol";
import { useI18n } from "@myrel/i18n/react";
import { ExternalLink } from "lucide-react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PurchasesPackage } from "react-native-purchases";
import { cliName, Option, Sheet } from "../../components/cli-picker";
import { EvaluatorList, mergeClis } from "../../components/evaluator-picker";
import { ReviewModelRow, ReviewModelSheet } from "../../components/review-model";
import { Notice, Section, ValueRow } from "../../components/settings-section";
import { TwoFactorSettings } from "../../components/two-factor-settings";
import { Button, errorMessage } from "../../components/ui";
import { appPage } from "../../lib/app-page";
import * as purchases from "../../lib/purchases";
import { runnersQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { useThemePreference } from "../../lib/theme";
import { makeStyles, radius, useColors } from "../../theme";

// The app's own policies, published by Fibteq; a self-hosted server's operator sets that server's terms.
const LEGAL_SITE = "https://myrel.fibteq.io";

const THEME_LABELS = { system: "settings.themeSystem", light: "settings.themeLight", dark: "settings.themeDark" } as const;

/**
 * The person's settings as one grouped list: profile, two-step sign-in and passkeys, plan, language and theme (each a row with its
 * value, a sheet to change it), the agent defaults folded under Advanced, then about (server, version,
 * legal), signing out and deleting the account. Like the web's Account and Agents pages.
 */
export default function SettingsScreen() {
  const { t, locale, setLocale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { preference, setPreference } = useThemePreference();
  const { user, server, info, signOut, deleteAccount } = useSession();
  const [sheet, setSheet] = useState<"language" | "theme" | null>(null);
  const [advanced, setAdvanced] = useState(false);

  function confirmSignOut() {
    Alert.alert(t("mobile.signOutConfirm", { email: user?.email ?? "" }), undefined, [
      { text: t("mobile.cancel"), style: "cancel" },
      { text: t("rail.signOut"), style: "destructive", onPress: () => void signOut() },
    ]);
  }

  function confirmDelete() {
    Alert.alert(t("deleteAccount.confirmTitle"), t("deleteAccount.confirmBody", { email: user?.email ?? "" }), [
      { text: t("mobile.cancel"), style: "cancel" },
      {
        text: t("deleteAccount.confirm"),
        style: "destructive",
        onPress: () =>
          void deleteAccount().catch((err: unknown) => Alert.alert(errorMessage(err, t("common.error")))),
      },
    ]);
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Section title={t("settings.profile")}>
        <Text style={styles.value}>{user?.name}</Text>
        <Text style={styles.hint}>{user?.email}</Text>
      </Section>

      <TwoFactorSettings />

      {/* Only once this build can sell in the stores: until then the app says nothing about plans. */}
      {info?.billing && purchases.canSell && <PlanSection />}

      <Section title={t("settings.languageAndTheme")} hint={t("settings.languageAndThemeHint")}>
        <ValueRow label={t("settings.language")} value={LOCALE_NAMES[locale]} onPress={() => setSheet("language")} />
        <ValueRow label={t("settings.theme")} value={t(THEME_LABELS[preference])} onPress={() => setSheet("theme")} />
      </Section>

      <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(!advanced)} hitSlop={8}>
        <Text style={[styles.value, { color: colors.accent }]}>{t("settings.advanced")}</Text>
      </Pressable>
      {advanced && (
        <>
          <EvaluatorSection />
          <ReviewModelSection />
        </>
      )}

      <Section title={t("settings.about")}>
        <ValueRow label={t("settings.server")} value={`${info?.name ?? ""} · ${server.replace(/^https?:\/\//, "")}`} />
        <AppVersion />
        <LegalLink label={t("legal.privacy")} url={`${LEGAL_SITE}/privacy/`} />
        <LegalLink label={t("legal.terms")} url={`${LEGAL_SITE}/terms/`} />
      </Section>

      <View style={styles.card}>
        <Pressable onPress={confirmSignOut} accessibilityRole="button" style={styles.option}>
          <Text style={styles.value}>{t("rail.signOut")}</Text>
        </Pressable>
        <Pressable onPress={confirmDelete} accessibilityRole="button" accessibilityHint={t("deleteAccount.description")} style={styles.option}>
          <Text style={[styles.value, { color: colors.bad }]}>{t("deleteAccount.button")}</Text>
        </Pressable>
      </View>

      <Sheet open={sheet === "language"} onClose={() => setSheet(null)} title={t("settings.language")} hint={t("settings.languageHint")}>
        {LOCALES.map((l) => (
          <Option
            key={l}
            kind="radio"
            checked={l === locale}
            title={LOCALE_NAMES[l]}
            onPress={() => {
              setLocale(l);
              setSheet(null);
            }}
          />
        ))}
      </Sheet>
      <Sheet open={sheet === "theme"} onClose={() => setSheet(null)} title={t("settings.theme")} hint={t("settings.themeHint")}>
        {THEME_PREFERENCES.map((p) => (
          <Option
            key={p}
            kind="radio"
            checked={p === preference}
            title={t(THEME_LABELS[p])}
            onPress={() => {
              setPreference(p);
              setSheet(null);
            }}
          />
        ))}
      </Sheet>
    </ScrollView>
  );
}

/**
 * The person's plan and, on Free, Pro from the App Store or Google Play. A plan bought on the web
 * is managed there; one bought in a store, in that store.
 */
function PlanSection() {
  const { t } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { api, user, server } = useSession();
  const [busy, setBusy] = useState(false);
  const billing = useQuery({ queryKey: ["billing", server, user?.id], queryFn: () => api.getBilling(), enabled: Boolean(user) });
  const selling = purchases.canSell && billing.data?.plan === "free" && billing.data.storeSales && Boolean(user);
  const offer = useQuery({
    queryKey: ["store-packages", user?.id],
    queryFn: () => purchases.packages(user!.id),
    enabled: selling,
    staleTime: 5 * 60_000,
  });

  /** Asks the server to read the store again, then waits briefly for the plan to change. */
  async function settle(): Promise<BillingSummary | undefined> {
    let latest: BillingSummary | undefined;
    for (let i = 0; i < 5; i++) {
      await api.syncStorePurchases().catch(() => {});
      latest = (await billing.refetch()).data;
      if (latest && latest.plan !== "free") break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return latest;
  }

  async function buy(pkg: PurchasesPackage) {
    setBusy(true);
    try {
      if (!(await purchases.buy(user!.id, pkg))) return;
      const after = await settle();
      Alert.alert(after?.plan === "pro" ? t("billing.purchased") : t("billing.purchasePending"));
    } catch (err) {
      Alert.alert(errorMessage(err, t("common.error")));
    } finally {
      setBusy(false);
    }
  }

  async function restore() {
    setBusy(true);
    try {
      const found = await purchases.restore(user!.id);
      if (found) await settle();
      Alert.alert(found ? t("billing.restored") : t("billing.nothingToRestore"));
    } catch (err) {
      Alert.alert(errorMessage(err, t("common.error")));
    } finally {
      setBusy(false);
    }
  }

  const b = billing.data;
  if (!b) return null;
  const storeSource = b.source === "app_store" || b.source === "play_store" ? b.source : null;
  const per = (p: PurchasesPackage) => (p.packageType === purchases.PACKAGE_TYPE.ANNUAL ? t("billing.per.year") : t("billing.per.month"));
  const host = server.replace(/^https?:\/\//, "");

  return (
    <Section title={t("billing.title")}>
      <Text style={styles.value}>{t(`billing.plan.${b.plan}`)}</Text>
      {b.plan === "admin" && <Text style={styles.hint}>{t("billing.adminNote")}</Text>}
      {!b.owner && <Text style={styles.hint}>{t("billing.memberNote")}</Text>}
      {b.owner && storeSource && (
        <>
          <Text style={styles.hint}>{t(`billing.storeNote.${storeSource}`)}</Text>
          <Pressable onPress={() => void Linking.openURL(purchases.manageUrl(storeSource))} accessibilityRole="link" style={styles.option}>
            <Text style={[styles.value, { color: colors.accent }]}>{t("billing.storeManage")}</Text>
            <ExternalLink size={16} color={colors.subtle} />
          </Pressable>
        </>
      )}
      {b.owner && b.source === "stripe" && <Text style={styles.hint}>{t("billing.webNote", { host })}</Text>}

      {selling && (
        <View style={{ gap: 8, marginTop: 8 }}>
          <Text style={styles.hint}>
            {t("billing.pro.feature1")} · {t("billing.pro.feature2")} · {t("billing.pro.feature3")}
          </Text>
          {offer.data?.length === 0 && <Text style={styles.hint}>{t("billing.storeUnavailable")}</Text>}
          {offer.error && <Text style={styles.hint}>{errorMessage(offer.error, t("billing.storeUnavailable"))}</Text>}
          {offer.data?.map((pkg) => (
            <Button key={pkg.identifier} pending={busy} onPress={() => void buy(pkg)}>
              {`Pro · ${pkg.product.priceString} ${per(pkg)}`}
            </Button>
          ))}
          {offer.data?.some((p) => p.product.introPrice) && <Text style={styles.hint}>{t("billing.storeTrial")}</Text>}
          <Button variant="ghost" disabled={busy} onPress={() => void restore()}>
            {t("billing.restore")}
          </Button>
          <Text style={styles.hint}>{t(`billing.storeTerms.${purchases.store}`)}</Text>
          <LegalLink label={t("legal.terms")} url={`${LEGAL_SITE}/terms/`} />
          <LegalLink label={t("legal.privacy")} url={`${LEGAL_SITE}/privacy/`} />
        </View>
      )}
    </Section>
  );
}

/** Which code is running (the build's own, or an EAS Update) and a way to fetch a newer update now. */
function AppVersion() {
  const { t } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const [checking, setChecking] = useState(false);
  const version = Constants.expoConfig?.version ?? "";
  const running =
    Updates.isEmbeddedLaunch || !Updates.updateId
      ? t("mobile.versionBuiltIn")
      : t("mobile.versionUpdate", {
          id: Updates.updateId.slice(0, 8),
          date: Updates.createdAt?.toISOString().slice(0, 16).replace("T", " ") ?? "",
        });

  async function check() {
    if (!Updates.isEnabled) {
      Alert.alert(t("mobile.updatesOff"));
      return;
    }
    setChecking(true);
    try {
      const { isAvailable } = await Updates.checkForUpdateAsync();
      if (!isAvailable) {
        Alert.alert(t("mobile.upToDate"));
        return;
      }
      await Updates.fetchUpdateAsync();
      Alert.alert(t("mobile.updateReady"), t("mobile.updateReadyBody"), [
        { text: t("mobile.later"), style: "cancel" },
        { text: t("mobile.restart"), onPress: () => void Updates.reloadAsync() },
      ]);
    } catch (err) {
      Alert.alert(errorMessage(err, t("common.error")));
    } finally {
      setChecking(false);
    }
  }

  return (
    <View>
      <ValueRow label={t("mobile.version")} value={`Myrel ${version}${Updates.channel ? ` · ${Updates.channel}` : ""}`} />
      <Text style={styles.hint}>{running}</Text>
      <Pressable onPress={() => void check()} disabled={checking} accessibilityRole="button" style={styles.option}>
        <Text style={[styles.value, { color: colors.accent }]}>
          {checking ? t("mobile.checkingUpdates") : t("mobile.checkUpdates")}
        </Text>
      </Pressable>
    </View>
  );
}

function LegalLink({ label, url }: { label: string; url: string }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable onPress={() => void WebBrowser.openBrowserAsync(appPage(url))} accessibilityRole="link" style={styles.option}>
      <Text style={styles.value}>{label}</Text>
      <ExternalLink size={16} color={colors.subtle} />
    </Pressable>
  );
}

/** The CLIs that may judge the visual checks of this person's projects that list none (CheckModels), from the CLIs of their computers. */
function EvaluatorSection() {
  const { t } = useI18n();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const meKey = ["me", server];
  const me = useQuery({ queryKey: meKey, queryFn: () => api.getMe() });
  const runners = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const save = useMutation({
    mutationFn: (next: CheckModels) => api.setCheckModels(next),
    onSuccess: (checkModels) => queryClient.setQueryData(meKey, (old: typeof me.data) => old && { ...old, checkModels }),
  });
  if (!me.data) return null;
  return (
    <Section title={t("evaluator.title")} hint={t("evaluator.accountHint")}>
      <EvaluatorList
        clis={mergeClis((runners.data ?? []).map((r) => r.clis))}
        value={save.isPending ? (save.variables ?? {}) : (me.data.checkModels ?? {})}
        onChange={(next) => save.mutate(next)}
        disabled={save.isPending}
      />
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
    </Section>
  );
}

/** The models that judge CLIs' commands at auto access in this person's projects that pick none (ReviewModels). */
function ReviewModelSection() {
  const { t } = useI18n();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const meKey = ["me", server];
  const me = useQuery({ queryKey: meKey, queryFn: () => api.getMe() });
  const runners = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const [open, setOpen] = useState<CliId | null>(null);
  const save = useMutation({
    mutationFn: (next: ReviewModels) => api.setReviewModels(next),
    onSuccess: (reviewModels) => queryClient.setQueryData(meKey, (old: typeof me.data) => old && { ...old, reviewModels }),
  });
  if (!me.data) return null;
  const saved = save.isPending ? (save.variables ?? {}) : (me.data.reviewModels ?? {});
  return REVIEW_CLIS.map((cli) => {
    const models = modelsOf(cli, runners.data ?? []);
    const picked = saved[cli];
    if (models.length === 0 && !picked) return null;
    const { [cli]: _, ...rest } = saved;
    return (
      <Section key={cli} title={t("reviewModel.title", { cli: cliName(cli) })}>
        <ReviewModelRow
          cli={cli}
          hint={t("reviewModel.accountHint")}
          value={picked ? (models.find((m) => m.id === picked)?.name ?? picked) : t("reviewModel.accountDefault")}
          onPress={save.isPending ? undefined : () => setOpen(cli)}
        />
        {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
        {open === cli && (
          <ReviewModelSheet
            cli={cli}
            models={models}
            value={picked ?? null}
            none={t("reviewModel.accountDefault")}
            onPick={(id) => {
              save.mutate(id ? { ...rest, [cli]: id } : rest);
              setOpen(null);
            }}
            onClose={() => setOpen(null)}
          />
        )}
      </Section>
    );
  });
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { padding: 16, gap: 24 },
    option: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 },
    value: { color: colors.fg, fontSize: 15 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    card: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, paddingHorizontal: 14, paddingVertical: 4 },
  }),
);

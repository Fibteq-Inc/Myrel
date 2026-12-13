import { twoFactorProblem } from "@myrel/client";
import { LOCALE_NAMES, LOCALES } from "@myrel/i18n";
import { useI18n, useT } from "@myrel/i18n/react";
import * as WebBrowser from "expo-web-browser";
import { Check } from "lucide-react-native";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MyrelMark, Button, errorMessage, Input } from "../components/ui";
import { appPage } from "../lib/app-page";
import { useSession } from "../lib/session";
import { makeStyles, mono, useColors } from "../theme";

export default function LoginScreen() {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const session = useSession();
  const [editingServer, setEditingServer] = useState(session.server === "");

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.ground }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <MyrelMark size={44} />
            <Text style={styles.brandName}>Myrel</Text>
          </View>
          {session.offline && !editingServer ? (
            <Offline />
          ) : editingServer ? (
            <ServerForm onDone={() => setEditingServer(false)} />
          ) : (
            <>
              <SignInForm />
              <Pressable onPress={() => setEditingServer(true)} style={styles.serverRow} accessibilityRole="button">
                <Text style={styles.serverText} numberOfLines={1}>
                  {session.info?.name ?? t("settings.server")} · {hostOf(session.server)}
                </Text>
                <Text style={styles.link}>{t("server.change")}</Text>
              </Pressable>
            </>
          )}
          <LanguageSwitch />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Language choice before signing in, as on the web sign-in page. */
export function LanguageSwitch() {
  const colors = useColors();
  const styles = useStyles();
  const { locale, setLocale } = useI18n();
  return (
    <View style={styles.languages} accessibilityRole="radiogroup">
      {LOCALES.map((l) => (
        <Pressable
          key={l}
          accessibilityRole="radio"
          accessibilityState={{ selected: l === locale }}
          onPress={() => setLocale(l)}
          hitSlop={8}
        >
          <Text style={[styles.language, l === locale && { color: colors.fg }]}>{LOCALE_NAMES[l]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function hostOf(origin: string) {
  return origin.replace(/^https?:\/\//, "");
}

/** Lets the user point the app at any Myrel server, e.g. a self-hosted one. */
function ServerForm({ onDone }: { onDone: () => void }) {
  const styles = useStyles();
  const t = useT();
  const session = useSession();
  const [value, setValue] = useState(session.server ? hostOf(session.server) : "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      await session.chooseServer(value);
      onDone();
    } catch (err) {
      setError(errorMessage(err, t("common.error")));
    } finally {
      setPending(false);
    }
  }

  return (
    <View style={styles.form}>
      <Text style={styles.title}>{t("mobile.serverTitle")}</Text>
      <Text style={styles.hint}>{t("mobile.serverHint")}</Text>
      <Input
        value={value}
        onChangeText={setValue}
        placeholder="myrel.example.com"
        keyboardType="url"
        textContentType="URL"
        returnKeyType="go"
        onSubmitEditing={submit}
        accessibilityLabel={t("server.label")}
      />
      {error && <Text style={styles.error}>{error}</Text>}
      <Button onPress={submit} pending={pending} disabled={!value.trim()}>
        {t("server.connect")}
      </Button>
      {session.server !== "" && (
        <Button variant="ghost" onPress={onDone}>
          {t("mobile.cancel")}
        </Button>
      )}
    </View>
  );
}

function SignInForm() {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const session = useSession();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // The password was right and the account asks for a code too.
  const [secondStep, setSecondStep] = useState(false);
  const signUpAllowed = session.info?.auth.signUp !== false;
  const legal = mode === "signup" ? session.info?.legal : null;
  // A server with a sign-up challenge (Turnstile) creates accounts on its own web page, where it can show it.
  const signUpInBrowser = mode === "signup" && session.info?.auth.captcha != null;

  async function submit() {
    setPending(true);
    setError(null);
    try {
      if (mode === "signup") await session.signUp({ email, password, name, acceptTerms: accepted });
      else if ((await session.signIn({ email, password })) === "twoFactor") {
        setSecondStep(true);
        setPending(false);
      }
    } catch (err) {
      setError(errorMessage(err, t("common.error")));
      setPending(false);
    }
  }

  if (secondStep) {
    return (
      <TwoFactorStep
        onBack={() => {
          setSecondStep(false);
          setError(null);
        }}
      />
    );
  }

  return (
    <View style={styles.form}>
      <Text style={styles.title}>{mode === "signin" ? t("login.signInTitle") : t("login.signUpTitle")}</Text>
      {!signUpInBrowser && (
        <>
          {mode === "signup" && (
            <Input value={name} onChangeText={setName} placeholder={t("login.name")} autoCapitalize="words" textContentType="name" />
          )}
          <Input
            value={email}
            onChangeText={setEmail}
            placeholder={t("login.email")}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
          />
          <Input
            value={password}
            onChangeText={setPassword}
            placeholder={t("login.password")}
            secureTextEntry
            textContentType={mode === "signin" ? "password" : "newPassword"}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          {legal && (
            <View style={styles.accept}>
              <Pressable
                onPress={() => setAccepted(!accepted)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: accepted }}
                hitSlop={10}
                style={[styles.box, accepted && styles.boxOn]}
              >
                {accepted && <Check size={14} color={colors.onAccent} strokeWidth={3} />}
              </Pressable>
              <Text style={[styles.hint, { flex: 1 }]}>
                {t("login.accept.before")}
                <Text style={styles.termsLink} onPress={() => void WebBrowser.openBrowserAsync(appPage(legal.terms))}>
                  {t("legal.terms")}
                </Text>
                {t("login.accept.and")}
                <Text style={styles.termsLink} onPress={() => void WebBrowser.openBrowserAsync(appPage(legal.privacy))}>
                  {t("legal.privacy")}
                </Text>
                {t("login.accept.after")}
              </Text>
            </View>
          )}
        </>
      )}
      {error && <Text style={styles.error}>{error}</Text>}
      {signUpInBrowser ? (
        <>
          <Text style={[styles.hint, { textAlign: "center" }]}>{t("login.signUpInBrowser")}</Text>
          <Button
            onPress={() => {
              // ?app: the page ends on "go back to the app" instead of going on into the web app, and
              // the person comes back to this form to sign in.
              void WebBrowser.openBrowserAsync(`${session.server}/login?signup&app`);
              setMode("signin");
            }}
          >
            {t("login.openSignUp")}
          </Button>
        </>
      ) : (
        <Button onPress={submit} pending={pending} disabled={!email || password.length < 8 || (legal != null && !accepted)}>
          {mode === "signin" ? t("login.signIn") : t("login.signUp")}
        </Button>
      )}
      {mode === "signin" && session.info?.auth.passwordReset && (
        // The page that sets a new password is on the server's own site.
        <Pressable onPress={() => void WebBrowser.openBrowserAsync(`${session.server}/login?forgot&app`)} accessibilityRole="link">
          <Text style={[styles.hint, { textAlign: "center" }]}>{t("login.forgot")}</Text>
        </Pressable>
      )}
      {signUpAllowed ? (
        <Pressable onPress={() => setMode(mode === "signin" ? "signup" : "signin")} accessibilityRole="button">
          <Text style={[styles.hint, { textAlign: "center" }]}>
            {mode === "signin" ? t("login.toSignUp") : t("login.toSignIn")}
          </Text>
        </Pressable>
      ) : (
        <Text style={[styles.hint, { textAlign: "center" }]}>{t("login.signUpClosed")}</Text>
      )}
    </View>
  );
}

/**
 * The second step of a sign-in with two-step sign-in on: the authenticator app's code, or a
 * recovery code, and whether to remember this phone for 30 days.
 */
function TwoFactorStep({ onBack }: { onBack: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const t = useT();
  const session = useSession();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      await session.verifyTwoFactor({ code: recovery ? code : code.replace(/\s/g, ""), recovery, trustDevice: trust });
    } catch (err) {
      const problem = twoFactorProblem(err);
      // The pending sign-in is gone: back to the password.
      if (problem === "expired" || problem === "tooManyTries") onBack();
      setError(problem ? t(`twoFactor.${problem}`) : errorMessage(err, t("common.error")));
      setCode("");
      setPending(false);
    }
  }

  return (
    <View style={styles.form}>
      <Text style={styles.title}>{t("login.twoFactorTitle")}</Text>
      <Text style={styles.hint}>{recovery ? t("login.recoveryHint") : t("login.twoFactorHint")}</Text>
      <Input
        key={recovery ? "recovery" : "app"}
        value={code}
        onChangeText={setCode}
        placeholder={recovery ? "xxxxx-xxxxx" : "123456"}
        accessibilityLabel={recovery ? t("login.recoveryCode") : t("login.code")}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={recovery ? "default" : "number-pad"}
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={recovery ? 20 : 7}
        returnKeyType="go"
        onSubmitEditing={submit}
        style={styles.code}
      />
      <View style={styles.accept}>
        <Pressable
          onPress={() => setTrust(!trust)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: trust }}
          accessibilityLabel={t("login.trustDevice")}
          hitSlop={10}
          style={[styles.box, trust && styles.boxOn]}
        >
          {trust && <Check size={14} color={colors.onAccent} strokeWidth={3} />}
        </Pressable>
        <Text style={[styles.hint, { flex: 1 }]} onPress={() => setTrust(!trust)}>
          {t("login.trustDevice")}
        </Text>
      </View>
      {error && <Text style={styles.error}>{error}</Text>}
      <Button onPress={submit} pending={pending} disabled={!code.trim()}>
        {t("login.verify")}
      </Button>
      <Pressable
        onPress={() => {
          setRecovery(!recovery);
          setCode("");
          setError(null);
        }}
        accessibilityRole="button"
      >
        <Text style={[styles.hint, { textAlign: "center" }]}>{recovery ? t("login.useApp") : t("login.useRecovery")}</Text>
      </Pressable>
      <Pressable onPress={onBack} accessibilityRole="button">
        <Text style={[styles.hint, { textAlign: "center" }]}>{t("login.backToSignIn")}</Text>
      </Pressable>
    </View>
  );
}

function Offline() {
  const styles = useStyles();
  const t = useT();
  const session = useSession();
  return (
    <View style={styles.form}>
      <Text style={styles.title}>{t("mobile.offlineTitle", { host: hostOf(session.server) })}</Text>
      <Text style={styles.hint}>{t("mobile.offlineBody")}</Text>
      <Button onPress={session.retry}>{t("mobile.retry")}</Button>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { flexGrow: 1, justifyContent: "center", padding: 24, gap: 28 },
    brand: { alignItems: "center", gap: 12 },
    brandName: { color: colors.fg, fontSize: 22, fontWeight: "600" },
    form: { gap: 12 },
    title: { color: colors.fg, fontSize: 22, fontWeight: "600" },
    hint: { color: colors.subtle, fontSize: 14, lineHeight: 20 },
    error: { color: colors.bad, fontSize: 14 },
    code: { fontFamily: mono, letterSpacing: 4 },
    accept: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    box: {
      width: 20,
      height: 20,
      marginTop: 1,
      borderRadius: 5,
      borderWidth: 1,
      borderColor: colors.edge,
      alignItems: "center",
      justifyContent: "center",
    },
    boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
    termsLink: { color: colors.link, textDecorationLine: "underline" },
    serverRow: { flexDirection: "row", alignItems: "center", gap: 12 },
    serverText: { flex: 1, color: colors.subtle, fontSize: 13 },
    link: { color: colors.link, fontSize: 13 },
    languages: { flexDirection: "row", justifyContent: "center", gap: 20 },
    language: { color: colors.subtle, fontSize: 13 },
  }),
);

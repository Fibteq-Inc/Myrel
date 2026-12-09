import { useI18n } from "@myrel/i18n/react";
import { GOAL_COMMAND_PATTERN, type GoalCriterionInput, type UsageBudget } from "@myrel/protocol";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Clock, Coins, Plus, Target, Terminal } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatCost, formatDateTime, formatTokens } from "../../lib/format";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { Button, Input } from "../ui";

/** What the goal sheet sends: the goal, and the message that shows it in the project chat. */
export type GoalSheetResult = {
  body: string;
  text: string;
  until: string;
  budget: UsageBudget | null;
  criterion: GoalCriterionInput | null;
  approve: boolean;
};

type Until = "2h" | "evening" | "morning";
type Section = "until" | "budget" | "command" | null;

const HOUR = 60 * 60 * 1000;

/** The next time the clock shows `hour`:00 here, today or tomorrow. */
function nextAt(hour: number, now: Date): Date {
  const at = new Date(now);
  at.setHours(hour, 0, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

function endOf(choice: Until, now: Date): Date {
  if (choice === "2h") return new Date(now.getTime() + 2 * HOUR);
  return nextAt(choice === "evening" ? 20 : 8, now);
}

function trim(n: number) {
  return String(Math.round(n * 100) / 100);
}

function readPart(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) : null;
}

/**
 * The goal form as a sheet from the bottom, as the web shows it in place of the message box: the goal
 * and what counts as done are open; the end time, the budget and a check command sit behind small
 * buttons. A check command needs the person's consent here, which is its approval.
 */
export function GoalSheet({
  projectId,
  open,
  initialText,
  replaces,
  tools,
  onSubmit,
  onClose,
}: {
  projectId: string;
  open: boolean;
  initialText: string;
  replaces: boolean;
  /** Shown by the goal's buttons, as above the message box: the CLI picker, whose pick the goal's threads run with. */
  tools?: ReactNode;
  onSubmit: (goal: GoalSheetResult) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
          {open && <GoalFields projectId={projectId} initialText={initialText} replaces={replaces} tools={tools} onSubmit={onSubmit} onClose={onClose} />}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function GoalFields({
  projectId,
  initialText,
  replaces,
  tools,
  onSubmit,
  onClose,
}: {
  projectId: string;
  initialText: string;
  replaces: boolean;
  tools?: ReactNode;
  onSubmit: (goal: GoalSheetResult) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const colors = useColors();
  const { api, server } = useSession();
  const { data: settings } = useQuery({ queryKey: ["project-settings", server, projectId], queryFn: () => api.getProjectSettings(projectId) });
  const [text, setText] = useState(initialText);
  const [done, setDone] = useState("");
  const [until, setUntil] = useState<Until>("morning");
  // Filled in with the project's goal budget once the settings are in, unless the person changed it.
  const [draft, setDraft] = useState<{ tokens: string; usd: string } | null>(null);
  const start = settings?.goalBudget ?? null;
  const parts = draft ?? { tokens: start?.tokens != null ? trim(start.tokens / 1e6) : "", usd: start?.costMicros != null ? trim(start.costMicros / 1e6) : "" };
  const budget: UsageBudget = { tokens: readPart(parts.tokens), costMicros: readPart(parts.usd) };
  const hasBudget = budget.tokens != null || budget.costMicros != null;
  const [command, setCommand] = useState("");
  const [consent, setConsent] = useState(false);
  const [section, setSection] = useState<Section>(null);

  const now = new Date();
  const evening = nextAt(20, now);
  const commandText = command.trim();
  const commandOk = !commandText || (GOAL_COMMAND_PATTERN.test(commandText) && commandText.length <= 500);
  const ready = !!text.trim() && commandOk && (!commandText || consent);
  const budgetLabel = hasBudget
    ? [
        budget.tokens != null ? t("goalForm.budgetTokens", { tokens: formatTokens(budget.tokens, locale) }) : null,
        budget.costMicros != null ? formatCost(budget.costMicros, locale) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : t("goalForm.budgetNone");
  const untilNames: Record<Until, string> = { "2h": t("goalForm.until2h"), evening: t("goalForm.untilEvening"), morning: t("goalForm.untilMorning") };
  const toggle = (next: Exclude<Section, null>) => setSection((s) => (s === next ? null : next));

  function submit() {
    if (!ready) return;
    // The end is read again at the moment it is sent, so "2 hours" means two hours from now.
    const at = endOf(until, new Date());
    const criterion = done.trim() ? { text: done.trim(), command: commandText || null } : commandText ? { text: commandText, command: commandText } : null;
    const lines = [
      `**${t("goalForm.bodyGoal")}:** ${text.trim()}`,
      done.trim() ? `**${t("goalForm.bodyDone")}:** ${done.trim()}` : null,
      commandText ? `**${t("goalForm.bodyCommand")}:** \`${commandText}\`` : null,
      `**${t("goalForm.bodyUntil")}:** ${formatDateTime(at.toISOString(), locale)}${hasBudget ? ` · **${t("goalForm.bodyBudget")}:** ${budgetLabel}` : ""}`,
    ];
    onSubmit({
      body: lines.filter(Boolean).join("\n"),
      text: text.trim(),
      until: at.toISOString(),
      budget: hasBudget ? budget : null,
      criterion,
      approve: !!commandText && consent,
    });
  }

  return (
    <>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
        <View style={styles.titleRow}>
          <Target size={16} color={colors.accent} />
          <Text style={styles.title}>{t("goalForm.title")}</Text>
        </View>
        <Text style={styles.hint}>
          {t("goalForm.subtitle")}
          {replaces ? ` ${t("goalForm.replaces")}` : ""}
        </Text>
        <Input
          value={text}
          onChangeText={setText}
          placeholder={t("goalForm.goal")}
          accessibilityLabel={t("goalForm.goal")}
          multiline
          maxLength={2000}
          autoFocus
          autoCapitalize="sentences"
          autoCorrect
          style={styles.area}
        />
        <Input
          value={done}
          onChangeText={setDone}
          placeholder={t("goalForm.done")}
          accessibilityLabel={t("goalForm.done")}
          multiline
          maxLength={2000}
          autoCapitalize="sentences"
          autoCorrect
          style={styles.area}
        />
        <View style={styles.pills}>
          <Pill icon={<Clock size={14} color={colors.muted} />} label={untilNames[until]} active={section === "until"} onPress={() => toggle("until")} chevron />
          <Pill icon={<Coins size={14} color={colors.muted} />} label={budgetLabel} active={section === "budget"} onPress={() => toggle("budget")} chevron />
          <Pill
            icon={commandText ? <Terminal size={14} color={colors.muted} /> : <Plus size={14} color={colors.muted} />}
            label={commandText || t("goalForm.command")}
            active={section === "command"}
            onPress={() => toggle("command")}
            mono={!!commandText}
          />
        </View>
        {tools && <View style={styles.pills}>{tools}</View>}

        {section === "until" && (
          <View style={styles.box}>
            <View style={styles.pills}>
              {(["2h", "evening", "morning"] as const).map((choice) =>
                // Evening is gone once it is that late.
                choice === "evening" && evening.getDate() !== now.getDate() ? null : (
                  <Pill key={choice} label={untilNames[choice]} active={until === choice} onPress={() => setUntil(choice)} />
                ),
              )}
            </View>
            <Text style={styles.hint}>{t("goalForm.untilAt", { time: formatDateTime(endOf(until, now).toISOString(), locale) })}</Text>
          </View>
        )}

        {section === "budget" && (
          <View style={styles.box}>
            <View style={styles.row}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.label}>{t("budget.tokens")}</Text>
                <Input
                  value={parts.tokens}
                  onChangeText={(tokens) => setDraft({ ...parts, tokens })}
                  keyboardType="decimal-pad"
                  placeholder={t("budget.noLimit")}
                  accessibilityLabel={t("budget.tokens")}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={styles.label}>{t("budget.usd")}</Text>
                <Input
                  value={parts.usd}
                  onChangeText={(usd) => setDraft({ ...parts, usd })}
                  keyboardType="decimal-pad"
                  placeholder={t("budget.noLimit")}
                  accessibilityLabel={t("budget.usd")}
                />
              </View>
            </View>
            <Text style={styles.hint}>{t("goalForm.budgetHint")}</Text>
          </View>
        )}

        {section === "command" && (
          <View style={styles.box}>
            <Input
              value={command}
              onChangeText={setCommand}
              placeholder="pnpm test"
              maxLength={500}
              accessibilityLabel={t("goalForm.command")}
              style={[styles.mono, !commandOk && { borderColor: colors.bad }]}
              autoFocus
            />
            <Text style={styles.hint}>{t("goalForm.commandHint")}</Text>
            {!!commandText && (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: consent }}
                onPress={() => setConsent((c) => !c)}
                style={styles.consent}
              >
                <View style={[styles.mark, consent && styles.markOn]}>{consent && <Check size={14} color={colors.onAccent} />}</View>
                <Text style={[styles.hint, { flex: 1 }]}>{t("goalForm.consent")}</Text>
              </Pressable>
            )}
          </View>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <Button variant="ghost" onPress={onClose} style={{ flex: 1 }}>
          {t("goalForm.cancel")}
        </Button>
        <Button onPress={submit} disabled={!ready} style={{ flex: 1.4 }}>
          {t("goalForm.start")}
        </Button>
      </View>
    </>
  );
}

function Pill({
  icon,
  label,
  active,
  onPress,
  chevron,
  mono,
}: {
  icon?: ReactNode;
  label: string;
  active: boolean;
  onPress: () => void;
  chevron?: boolean;
  mono?: boolean;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: chevron ? active : undefined, selected: chevron ? undefined : active }}
      onPress={onPress}
      style={({ pressed }) => [styles.pill, active && styles.pillOn, pressed && { opacity: 0.8 }]}
    >
      {icon}
      <Text numberOfLines={1} style={[styles.pillText, active && { color: colors.fg }, mono && styles.monoText]}>
        {label}
      </Text>
      {chevron && <ChevronDown size={14} color={colors.muted} style={active ? { transform: [{ rotate: "180deg" }] } : undefined} />}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      flexShrink: 1,
      maxHeight: "92%",
      gap: 12,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 16,
      paddingTop: 16,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    title: { color: colors.fg, fontSize: 16, fontWeight: "600" },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    label: { color: colors.muted, fontSize: 12 },
    area: { minHeight: 64, textAlignVertical: "top", paddingTop: 10 },
    pills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      maxWidth: "100%",
      height: 34,
      paddingHorizontal: 12,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.raised,
    },
    pillOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    pillText: { color: colors.muted, fontSize: 13, flexShrink: 1 },
    box: { gap: 8, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: 12, backgroundColor: colors.ground },
    row: { flexDirection: "row", gap: 10 },
    mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 13 },
    monoText: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12 },
    consent: { flexDirection: "row", alignItems: "flex-start", gap: 10, borderWidth: 1, borderColor: colors.edge, borderRadius: radius.sm, padding: 10 },
    mark: { width: 20, height: 20, borderRadius: 5, borderWidth: 1, borderColor: colors.edge, alignItems: "center", justifyContent: "center" },
    markOn: { borderColor: colors.accent, backgroundColor: colors.accent },
    footer: { flexDirection: "row", gap: 10, paddingTop: 4 },
  }),
);

import { useI18n } from "@myrel/i18n/react";
import { BUDGET_WARN, budgetShare, DEFAULT_GOAL_BUDGET, type Goal, GOAL_MAX_THREADS, type UsageBudget } from "@myrel/protocol";
import { Square, Target } from "lucide-react-native";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { formatCost, formatTokens } from "../../lib/format";
import { makeStyles, radius, useColors } from "../../theme";
import { BudgetEditor } from "../budget-inputs";

/**
 * Above the project chat while a standing goal is open: what the coordinator keeps working toward
 * by itself, until when, and a way for any member to stop it.
 */
export function GoalBanner({ goal, onStop, onBudget }: { goal: Goal; onStop: () => void; onBudget: (budget: UsageBudget | null) => void }) {
  const { t, locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const share = budgetShare(goal.budget, goal.spent);
  const used = goal.budget
    ? [
        goal.budget.tokens !== null && t("budget.tokensUsed", { used: formatTokens(goal.spent.tokens, locale), limit: formatTokens(goal.budget.tokens, locale) }),
        goal.budget.costMicros !== null && t("budget.costUsed", { used: formatCost(goal.spent.costMicros, locale), limit: formatCost(goal.budget.costMicros, locale) }),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const time = new Date(goal.until).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const stop = () =>
    Alert.alert(t("goal.stopTitle"), t("goal.stopConfirm"), [
      { text: t("mobile.cancel"), style: "cancel" },
      { text: t("goal.stop"), style: "destructive", onPress: onStop },
    ]);
  return (
    <View style={styles.banner}>
      <Target size={16} color={colors.accent} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.title}>{t("goal.until", { time })}</Text>
        <Text style={styles.text} numberOfLines={2}>
          {goal.text}
        </Text>
        <Text style={styles.meta}>{t("goal.threads", { count: String(goal.threads), max: String(GOAL_MAX_THREADS) })}</Text>
        {used && <Text style={[styles.meta, share !== null && share >= BUDGET_WARN && { color: colors.warn }]}>{t("budget.goalLine", { used })}</Text>}
        {editing ? (
          <View style={{ marginTop: 6 }}>
            <BudgetEditor
              value={goal.budget ?? DEFAULT_GOAL_BUDGET}
              fresh={!goal.budget}
              onSave={(budget) => {
                onBudget(budget);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          </View>
        ) : (
          <Pressable accessibilityRole="button" onPress={() => setEditing(true)} hitSlop={8}>
            <Text style={styles.link}>{goal.budget ? t("budget.edit") : t("budget.goalEdit")}</Text>
          </Pressable>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={stop}
        hitSlop={8}
        style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.hover }]}
      >
        <Square size={10} color={colors.muted} />
        <Text style={styles.meta}>{t("goal.stop")}</Text>
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    banner: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
      marginHorizontal: 12,
      marginTop: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      backgroundColor: colors.raised,
    },
    title: { color: colors.fg, fontSize: 13, fontWeight: "600" },
    text: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    meta: { color: colors.muted, fontSize: 12 },
    link: { color: colors.link, fontSize: 12 },
    button: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 4 },
  }),
);

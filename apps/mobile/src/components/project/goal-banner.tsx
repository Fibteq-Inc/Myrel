import { useI18n } from "@myrel/i18n/react";
import { BUDGET_WARN, budgetShare, DEFAULT_GOAL_BUDGET, type Goal, type GoalCheckReason, GOAL_MAX_THREADS, type UsageBudget } from "@myrel/protocol";
import { Square, Target } from "lucide-react-native";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { formatCost, formatDateTime, formatTokens } from "../../lib/format";
import { makeStyles, radius, useColors } from "../../theme";
import { BudgetEditor } from "../budget-inputs";
import { Button, Input } from "../ui";

/** What a person edits a goal's done criterion to: the words, and the command that proves it (or none). */
export type CriterionDraft = { text: string; command: string | null };


/** Why a check could not run, when Myrel knows: shown in the reader's language. */
const NOT_RUN = {
  "no-computer": "goal.notRun.no-computer",
  offline: "goal.notRun.offline",
  outdated: "goal.notRun.outdated",
  "read-only": "goal.notRun.read-only",
  "no-answer": "goal.notRun.no-answer",
} as const satisfies Record<GoalCheckReason, string>;
/**
 * Above the project chat while a standing goal is open: what the coordinator keeps working toward
 * by itself, until when, what counts as done (and how its check went), and a way for any member to stop it.
 */
export function GoalBanner({
  goal,
  onStop,
  onBudget,
  onCriterion,
  onCheck,
  canEdit,
  canCommand,
}: {
  goal: Goal;
  onStop: () => void;
  onBudget: (budget: UsageBudget | null) => void;
  onCriterion: (criterion: CriterionDraft | null) => void;
  onCheck: () => void;
  /** The person who set the goal, or an owner or admin: they may change what counts as done and run the check. */
  canEdit: boolean;
  /** The person who set the goal: only they name the command, since it runs on their computer. */
  canCommand: boolean;
}) {
  const { t, locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const [criterion, setCriterion] = useState<CriterionDraft | null>(null);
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
  const check = goal.check;
  const checkLine = !goal.criterion?.command
    ? null
    : !check
      ? t("goal.checkNone")
      : !check.ran
        ? t("goal.checkNotRun", { reason: check.reason ? t(NOT_RUN[check.reason]) : check.output })
        : check.passed
          ? t("goal.checkPassed", { time: formatDateTime(check.at, locale) })
          : t("goal.checkFailed", { time: formatDateTime(check.at, locale) });
  return (
    <View style={styles.banner}>
      <Target size={16} color={colors.accent} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.title}>{t("goal.until", { time })}</Text>
        <Text style={styles.text} numberOfLines={2}>
          {goal.text}
        </Text>
        {goal.criterion && (
          <Text style={styles.text} numberOfLines={2}>
            {t("goal.done", { text: goal.criterion.text })}
          </Text>
        )}
        <Text style={styles.meta}>{t("goal.threads", { count: String(goal.threads), max: String(GOAL_MAX_THREADS) })}</Text>
        {used && <Text style={[styles.meta, share !== null && share >= BUDGET_WARN && { color: colors.warn }]}>{t("budget.goalLine", { used })}</Text>}
        {goal.criterion?.command && (
          <Text style={styles.meta}>
            {t("goal.checkCommand", { command: goal.criterion.command })}
            {!goal.criterion.approved ? ` · ${t("goal.checkWaiting")}` : ""}
          </Text>
        )}
        {goal.checking && <Text style={styles.meta}>{t("goal.checkRunning")}</Text>}
        {checkLine && (
          <Text numberOfLines={2} style={[styles.meta, check?.ran && !check.passed && { color: colors.warn }]}>
            {checkLine}
          </Text>
        )}
        <View style={styles.links}>
          {canEdit && goal.criterion?.command && goal.criterion.approved && !criterion && (
            <Pressable accessibilityRole="button" disabled={goal.checking} onPress={onCheck} hitSlop={8}>
              <Text style={[styles.link, goal.checking && { color: colors.muted }]}>{t("goal.checkNow")}</Text>
            </Pressable>
          )}
          {canEdit && !criterion && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setCriterion({ text: goal.criterion?.text ?? "", command: goal.criterion?.command ?? "" })}
              hitSlop={8}
            >
              <Text style={styles.link}>{goal.criterion ? t("goal.criterionEdit") : t("goal.criterionAdd")}</Text>
            </Pressable>
          )}
        </View>
        {criterion && (
          <View style={{ marginTop: 6, gap: 8 }}>
            <Text style={styles.meta}>{t("goal.criterionText")}</Text>
            <Input value={criterion.text} onChangeText={(text) => setCriterion({ ...criterion, text })} accessibilityLabel={t("goal.criterionText")} />
            {canCommand && (
              <>
                <Text style={styles.meta}>{t("goal.criterionCommand")}</Text>
                <Input
                  value={criterion.command ?? ""}
                  onChangeText={(command) => setCriterion({ ...criterion, command })}
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel={t("goal.criterionCommand")}
                />
                <Text style={styles.meta}>{t("goal.criterionHint")}</Text>
              </>
            )}
            <View style={styles.links}>
              <Button
                disabled={!criterion.text.trim()}
                onPress={() => {
                  // Someone who may not name a command keeps the one there is, if any.
                  const command = canCommand ? criterion.command?.trim() || null : (goal.criterion?.command ?? null);
                  onCriterion({ text: criterion.text.trim(), command });
                  setCriterion(null);
                }}
              >
                {t("goal.criterionSave")}
              </Button>
              {goal.criterion && (
                <Button
                  variant="ghost"
                  onPress={() => {
                    onCriterion(null);
                    setCriterion(null);
                  }}
                >
                  {t("goal.criterionRemove")}
                </Button>
              )}
              <Button variant="ghost" onPress={() => setCriterion(null)}>
                {t("common.cancel")}
              </Button>
            </View>
          </View>
        )}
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
    links: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginTop: 2 },
    button: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 4 },
  }),
);

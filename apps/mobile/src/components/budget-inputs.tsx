import { useT } from "@myrel/i18n/react";
import type { UsageBudget } from "@myrel/protocol";
import { useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { makeStyles, useColors } from "../theme";
import { Button, Input } from "./ui";

/** A budget's two parts as people type them: millions of tokens and dollars. Empty: no limit on that part. */
function budgetDraft(budget: UsageBudget | null): { tokens: string; usd: string } {
  const trim = (n: number) => String(Math.round(n * 100) / 100);
  return {
    tokens: budget?.tokens != null ? trim(budget.tokens / 1e6) : "",
    usd: budget?.costMicros != null ? trim(budget.costMicros / 1e6) : "",
  };
}

function draftBudget(draft: { tokens: string; usd: string }): UsageBudget {
  const read = (text: string) => {
    const n = Number(text.trim().replace(",", "."));
    return text.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 1e6) : null;
  };
  return { tokens: read(draft.tokens), costMicros: read(draft.usd) };
}

/**
 * A budget's two fields and a save button (shown once something changed), as on the web. Saving with
 * both fields empty passes null.
 */
export function BudgetEditor({
  value,
  onSave,
  onCancel,
  disabled,
  pending,
  fresh,
}: {
  value: UsageBudget | null;
  onSave: (budget: UsageBudget | null) => void;
  onCancel?: () => void;
  disabled?: boolean;
  pending?: boolean;
  /** A starting point rather than a saved budget: saving it as it is saves it. */
  fresh?: boolean;
}) {
  const t = useT();
  const styles = useStyles();
  const [draft, setDraft] = useState(() => budgetDraft(value));
  const start = budgetDraft(value);
  const changed = fresh || draft.tokens !== start.tokens || draft.usd !== start.usd;
  const save = () => {
    const budget = draftBudget(draft);
    onSave(budget.tokens === null && budget.costMicros === null ? null : budget);
  };
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.row}>
        <View style={styles.field}>
          <Text style={styles.label}>{t("budget.tokens")}</Text>
          <Input
            value={draft.tokens}
            onChangeText={(tokens) => setDraft({ ...draft, tokens })}
            keyboardType="decimal-pad"
            placeholder={t("budget.noLimit")}
            editable={!disabled}
            accessibilityLabel={t("budget.tokens")}
          />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>{t("budget.usd")}</Text>
          <Input
            value={draft.usd}
            onChangeText={(usd) => setDraft({ ...draft, usd })}
            keyboardType="decimal-pad"
            placeholder={t("budget.noLimit")}
            editable={!disabled}
            accessibilityLabel={t("budget.usd")}
          />
        </View>
      </View>
      {(changed || onCancel) && !disabled && (
        <View style={styles.row}>
          <Button onPress={save} pending={pending} disabled={!changed} style={{ flex: 1 }}>
            {t("budget.save")}
          </Button>
          {onCancel && (
            <Button variant="ghost" onPress={onCancel} style={{ flex: 1 }}>
              {t("common.cancel")}
            </Button>
          )}
        </View>
      )}
    </View>
  );
}

/** One of the project's budgets: a switch (off by default) and, while on, its two limits. */
export function BudgetSetting({
  title,
  hint,
  value,
  fallback,
  disabled,
  pending,
  onSave,
}: {
  title: string;
  hint: string;
  value: UsageBudget | null;
  fallback: UsageBudget;
  disabled: boolean;
  pending: boolean;
  onSave: (budget: UsageBudget | null) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.toggle}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.toggleTitle}>{title}</Text>
          <Text style={styles.label}>{hint}</Text>
        </View>
        <Switch
          value={value !== null}
          disabled={disabled}
          onValueChange={(on) => onSave(on ? fallback : null)}
          accessibilityLabel={title}
          trackColor={{ false: colors.edge, true: colors.accent }}
          thumbColor={colors.raised}
        />
      </View>
      {value && <BudgetEditor key={JSON.stringify(value)} value={value} onSave={onSave} disabled={disabled} pending={pending} />}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    row: { flexDirection: "row", gap: 10 },
    field: { flex: 1, gap: 4 },
    label: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 },
    toggleTitle: { color: colors.fg, fontSize: 15, fontWeight: "500" },
  }),
);

import { useT } from "@myrel/i18n/react";
import * as Haptics from "expo-haptics";
import { CircleCheck, CircleHelp, PenLine, TriangleAlert } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { chosenOption, type Decision, type DecisionAnswer, MAX_OWN_ANSWER } from "../lib/decision";
import { makeStyles, radius, useColors } from "../theme";
import { DecisionTip, useDecisionTip } from "./tips";
import { Button, Input } from "./ui";

/**
 * A tap shows on the card at once, before its message comes back from the server: the label, as
 * long as the answer is still the one it replaced (`was`). An answer that came in from elsewhere
 * since then wins.
 */
type Tapped = { label: string; was: DecisionAnswer | undefined };
const shownAnswer = (answer: DecisionAnswer | undefined, tapped: Tapped | undefined) =>
  tapped && answer === tapped.was ? tapped.label : answer;

/**
 * A question with 2 to 4 options, one recommended. One tap sends the option's
 * label as the person's reply. Once answered, the card shows the pick.
 */
export function DecisionCard({
  decision,
  answer,
  onChoose,
}: {
  decision: Decision;
  /** The reply that answered it; null when a message of the person's closed several cards at once. */
  answer?: DecisionAnswer;
  /** Missing when the viewer cannot answer here. */
  onChoose?: (label: string) => void;
}) {
  const styles = useStyles();
  const danger = !!decision.danger;
  const tip = useDecisionTip();
  const [tapped, setTapped] = useState<Tapped>();
  const [changing, setChanging] = useState(false);
  const shown = shownAnswer(answer, tapped);
  const showTip = tip.due && shown === undefined && !!onChoose;
  const canChange = !!decision.fromAgent && !!onChoose;

  // Answered: one line with the question and the pick, so the conversation moves on.
  if (shown !== undefined && !changing) {
    return (
      <View accessibilityRole="none" style={[styles.compact, styles.cardAnswered]}>
        <AnsweredLine decision={decision} answer={shown} onChange={canChange ? () => setChanging(true) : undefined} />
      </View>
    );
  }

  const pick = (label: string) => {
    setChanging(false);
    // The same answer again changes nothing.
    if (shown !== undefined && label.trim() === (shown ?? "").trim()) return;
    if (showTip) tip.seen();
    setTapped({ label, was: answer });
    onChoose?.(label);
  };
  return (
    <View accessibilityRole="none" style={[styles.card, danger ? styles.cardDanger : styles.cardOpen]}>
      <View style={styles.kickerRow}>
        <Kicker danger={danger} />
        {changing && <CancelChange onCancel={() => setChanging(false)} />}
      </View>
      <Text style={styles.question}>{decision.question}</Text>
      <OptionList decision={decision} chosen={changing ? chosenOption(decision, shown) : -1} onPick={onChoose && pick} />
      {decision.fromAgent && onChoose && <OwnAnswer key={changing ? "change" : "open"} onSend={pick} />}
      {showTip && <DecisionTip onSeen={tip.seen} />}
    </View>
  );
}

/**
 * Questions an agent asked together, answered one by one in a single card: the answered ones as a
 * line each on top, the current one with its options, the ones still to come by their question.
 * Each tap goes as the person's reply to that question alone.
 */
export function DecisionSteps({
  decisions,
  answers,
  onChoose,
}: {
  decisions: Decision[];
  /** What answered each question, in order (decisionState); undefined while open. */
  answers?: readonly (DecisionAnswer | undefined)[];
  /** `card`: which of the questions the option is on. Missing when the viewer cannot answer here. */
  onChoose?: (label: string, card: number) => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const tip = useDecisionTip();
  // A tap moves on to the next question at once, before its message comes back from the server.
  const [tapped, setTapped] = useState<Record<number, Tapped>>({});
  // An answered question opened again to change its answer.
  const [editing, setEditing] = useState<number | null>(null);
  const given = decisions.map((_, i) => shownAnswer(answers?.[i], tapped[i]));
  const current = editing ?? given.findIndex((a) => a === undefined);
  const lines = decisions.flatMap((decision, i) => {
    const answer = given[i];
    if (answer === undefined || i === current) return [];
    const change = decision.fromAgent && onChoose ? () => setEditing(i) : undefined;
    return [<AnsweredLine key={i} decision={decision} answer={answer} onChange={change} />];
  });

  // Every question answered: their lines, so the conversation moves on.
  if (current < 0) return <View style={[styles.lines, styles.cardAnswered]}>{lines}</View>;

  const decision = decisions[current]!;
  const danger = !!decision.danger;
  const showTip = tip.due && !!onChoose && editing === null;
  const pick = (label: string) => {
    setEditing(null);
    const before = given[current];
    if (before !== undefined && label.trim() === (before ?? "").trim()) return;
    if (showTip) tip.seen();
    setTapped((was) => ({ ...was, [current]: { label, was: answers?.[current] } }));
    onChoose?.(label, current);
  };
  return (
    <View accessibilityRole="none" style={[styles.card, danger ? styles.cardDanger : styles.cardOpen]}>
      <View style={styles.kickerRow}>
        <Kicker danger={danger} step={t("decision.step", { n: current + 1, total: decisions.length })} />
        {editing !== null && <CancelChange onCancel={() => setEditing(null)} />}
        <View
          style={[styles.dots, editing !== null && { marginLeft: 0 }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {decisions.map((_, i) => (
            <View
              key={i}
              style={[styles.dot, { backgroundColor: given[i] !== undefined || i === current ? colors.warn : colors.warnLine }]}
            />
          ))}
        </View>
      </View>
      {lines.length > 0 && <View style={styles.answeredBox}>{lines}</View>}
      <Text style={styles.question} accessibilityLiveRegion="polite">
        {decision.question}
      </Text>
      <OptionList
        key={current}
        decision={decision}
        chosen={editing !== null ? chosenOption(decision, given[current]) : -1}
        onPick={onChoose && pick}
      />
      {decision.fromAgent && onChoose && <OwnAnswer key={`${current}-${editing}`} onSend={pick} />}
      {decisions.map((next, i) =>
        i > current && given[i] === undefined ? (
          <View key={i} style={styles.upcoming}>
            <Text style={styles.upcomingText}>
              {i + 1}. {next.question}
            </Text>
          </View>
        ) : null,
      )}
      {showTip && <DecisionTip onSeen={tip.seen} />}
    </View>
  );
}

/** Closes an answered card opened again, keeping its answer. */
function CancelChange({ onCancel }: { onCancel: () => void }) {
  const t = useT();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={8} style={styles.cancel}>
      <Text style={styles.smallAction}>{t("decision.changeCancel")}</Text>
    </Pressable>
  );
}

/** "Your call" (or the warning for a step that cannot be undone), with the step when it has one. */
function Kicker({ danger, step }: { danger: boolean; step?: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const label = danger ? t("decision.danger") : t("decision.yourCall");
  return (
    <View style={styles.kicker}>
      {danger ? <TriangleAlert size={15} color={colors.bad} /> : <CircleHelp size={15} color={colors.warn} />}
      <Text style={{ fontSize: 13, color: danger ? colors.bad : colors.warn }}>{step ? `${label} · ${step}` : label}</Text>
    </View>
  );
}

/** One answered question: the question and the pick (or that a message answered it), with a way to change it when it can be. */
function AnsweredLine({ decision, answer, onChange }: { decision: Decision; answer: DecisionAnswer; onChange?: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const chosen = chosenOption(decision, answer);
  const picked = chosen >= 0 ? decision.options[chosen]!.label : (answer ?? t("decision.inMessage"));
  return (
    <View style={styles.line}>
      <CircleCheck size={15} color={colors.accent} accessibilityLabel={t("decision.answered")} />
      <Text style={styles.compactQuestion}>{decision.question}</Text>
      <Text
        style={answer === null ? styles.compactNone : styles.compactPick}
        accessibilityLabel={answer === null ? picked : `${t("decision.chosen")}: ${picked}`}
      >
        {picked.length > 160 ? `${picked.slice(0, 160)}…` : picked}
      </Text>
      {onChange && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("decision.change")}: ${decision.question}`}
          onPress={onChange}
          hitSlop={8}
          style={({ pressed }) => [styles.change, pressed && { opacity: 0.6 }]}
        >
          <Text style={styles.smallAction}>{t("decision.change")}</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * A question's options; the recommended one stands out, and `chosen` (an answer being changed) is
 * marked. Without `onPick` they cannot be tapped.
 */
function OptionList({ decision, chosen = -1, onPick }: { decision: Decision; chosen?: number; onPick?: (label: string) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={{ gap: 8 }}>
      {decision.options.map((option, i) => {
        const recommended = i === decision.recommended;
        return (
          <Pressable
            key={option.label}
            accessibilityRole="button"
            accessibilityState={{ disabled: !onPick, ...(chosen >= 0 && { selected: i === chosen }) }}
            accessibilityHint={recommended ? t("decision.recommended") : undefined}
            disabled={!onPick}
            onPress={() => {
              void Haptics.selectionAsync();
              onPick?.(option.label);
            }}
            style={({ pressed }) => [
              styles.option,
              recommended ? styles.optionRecommended : styles.optionPlain,
              i === chosen && styles.optionChosen,
              pressed && { opacity: 0.75 },
            ]}
          >
            <View style={styles.optionHead}>
              <Text style={styles.optionLabel}>{option.label}</Text>
              {recommended && <Text style={styles.recommended}>{t("decision.recommended")}</Text>}
              {i === chosen && <CircleCheck size={15} color={colors.accent} style={{ marginLeft: "auto" }} />}
            </View>
            {!!option.consequence && <Text style={styles.consequence}>{option.consequence}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

/** "Write my own answer": a field in the card whose text answers this question alone. */
function OwnAnswer({ onSend }: { onSend: (text: string) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.own, pressed && { opacity: 0.75 }]}
      >
        <PenLine size={15} color={colors.muted} />
        <Text style={styles.ownText}>{t("decision.own")}</Text>
      </Pressable>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Input
        value={text}
        onChangeText={setText}
        multiline
        autoFocus
        autoCapitalize="sentences"
        autoCorrect
        maxLength={MAX_OWN_ANSWER}
        accessibilityLabel={t("decision.own")}
        placeholder={t("decision.ownPlaceholder")}
        style={styles.ownInput}
      />
      <View style={styles.ownActions}>
        <Button variant="ghost" onPress={() => setOpen(false)}>
          {t("decision.changeCancel")}
        </Button>
        <Button disabled={!text.trim()} onPress={() => text.trim() && onSend(text.trim())}>
          {t("decision.ownSend")}
        </Button>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { gap: 12, borderRadius: radius.lg, borderWidth: 1, padding: 14 },
    cardOpen: { borderColor: colors.warnLine, backgroundColor: colors.warnSoft },
    cardDanger: { borderColor: colors.bad, backgroundColor: colors.badSoft },
    cardAnswered: { borderColor: colors.line, backgroundColor: colors.raised },
    compact: { borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
    lines: { gap: 8, borderRadius: radius.lg, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10 },
    answeredBox: {
      gap: 6,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.raised,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 },
    compactQuestion: { flexShrink: 1, color: colors.muted, fontSize: 14, lineHeight: 20 },
    compactPick: { marginLeft: "auto", color: colors.fg, fontSize: 14, fontWeight: "600" },
    compactNone: { marginLeft: "auto", color: colors.subtle, fontSize: 14 },
    kickerRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    kicker: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
    dots: { marginLeft: "auto", flexDirection: "row", gap: 4 },
    dot: { width: 16, height: 4, borderRadius: 2 },
    question: { color: colors.fg, fontSize: 16, fontWeight: "600", lineHeight: 22 },
    upcoming: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.frame,
      paddingHorizontal: 12,
      paddingVertical: 9,
    },
    upcomingText: { color: colors.subtle, fontSize: 14, lineHeight: 20 },
    option: { gap: 3, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12 },
    optionPlain: { borderColor: colors.frame, backgroundColor: colors.option },
    optionRecommended: { borderColor: colors.warn, backgroundColor: colors.warnStrong },
    optionHead: { flexDirection: "row", alignItems: "center", gap: 8 },
    optionLabel: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    recommended: { color: colors.warn, fontSize: 13 },
    consequence: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    optionChosen: { borderColor: colors.accent, borderWidth: 2 },
    change: { borderRadius: radius.sm, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 8, paddingVertical: 2 },
    cancel: { marginLeft: "auto", paddingHorizontal: 4, paddingVertical: 2 },
    smallAction: { color: colors.muted, fontSize: 13 },
    own: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderRadius: radius.md,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: colors.frame,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    ownText: { color: colors.muted, fontSize: 14 },
    ownInput: { minHeight: 72, paddingTop: 10, textAlignVertical: "top" },
    ownActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  }),
);

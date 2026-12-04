import type { ContextPart } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import * as Haptics from "expo-haptics";
import { Check, CircleCheck, PenLine, TriangleAlert } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { chosenOption, type Decision, type DecisionAnswer, MAX_OWN_ANSWER } from "../lib/decision";
import { makeStyles, mono, radius, useColors } from "../theme";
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
  const tip = useDecisionTip();
  const [tapped, setTapped] = useState<Tapped>();
  const [changing, setChanging] = useState(false);
  const shown = shownAnswer(answer, tapped);
  const showTip = tip.due && shown === undefined && !!onChoose;
  const canChange = !!decision.fromAgent && !!onChoose;

  // Answered: the question and the pick, so the conversation moves on.
  if (shown !== undefined && !changing) {
    return (
      <AnsweredCard>
        <AnsweredLine decision={decision} answer={shown} onChange={canChange ? () => setChanging(true) : undefined} />
      </AnsweredCard>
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
    <QuestionCard
      decision={decision}
      onPick={onChoose && pick}
      chosen={changing ? chosenOption(decision, shown) : -1}
      onCancel={changing ? () => setChanging(false) : undefined}
      own={decision.fromAgent && onChoose ? <OwnAnswer key={changing ? "change" : "open"} onSend={pick} /> : undefined}
      foot={showTip ? <DecisionTip onSeen={tip.seen} /> : undefined}
    />
  );
}

/**
 * Questions an agent asked together, answered one by one in a single card: the answered ones as a
 * line each on top, the current one with its options. Numbered steps show where the person is; an
 * answered one opens again on a tap. Each tap goes as the person's reply to that question alone.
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
  const tip = useDecisionTip();
  // A tap moves on to the next question at once, before its message comes back from the server.
  const [tapped, setTapped] = useState<Record<number, Tapped>>({});
  // An answered question opened again to change its answer.
  const [editing, setEditing] = useState<number | null>(null);
  const given = decisions.map((_, i) => shownAnswer(answers?.[i], tapped[i]));
  const current = editing ?? given.findIndex((a) => a === undefined);
  const canChange = (i: number) => !!decisions[i]!.fromAgent && !!onChoose;
  const lines = decisions.flatMap((decision, i) => {
    const answer = given[i];
    if (answer === undefined || i === current) return [];
    const change = canChange(i) ? () => setEditing(i) : undefined;
    return [<AnsweredLine key={i} decision={decision} answer={answer} onChange={change} />];
  });

  // Every question answered: their lines, so the conversation moves on.
  if (current < 0) return <AnsweredCard>{lines}</AnsweredCard>;

  const decision = decisions[current]!;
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
    <QuestionCard
      key={current}
      decision={decision}
      steps={{
        current,
        questions: decisions.map((d) => d.question),
        done: given.map((a) => a !== undefined),
        onGo: (i) => (canChange(i) ? setEditing(i) : undefined),
      }}
      answered={lines.length > 0 ? lines : undefined}
      onPick={onChoose && pick}
      chosen={editing !== null ? chosenOption(decision, given[current]) : -1}
      onCancel={editing !== null ? () => setEditing(null) : undefined}
      own={decision.fromAgent && onChoose ? <OwnAnswer key={`${current}-${editing}`} onSend={pick} /> : undefined}
      foot={showTip ? <DecisionTip onSeen={tip.seen} /> : undefined}
    />
  );
}

/** Where a card stands among the questions asked together. */
export type Steps = {
  current: number;
  questions: string[];
  /** Which of them have an answer. */
  done: boolean[];
  /** Opens an answered one again; missing where answers cannot change. */
  onGo?: (index: number) => void;
};

/**
 * One open question as a card: a quiet frame (red only for a step that cannot be undone), a line
 * saying it waits (and which step it is), what was answered before, the question, then its options
 * as numbered rows.
 */
export function QuestionCard({
  decision,
  head,
  lead,
  steps,
  answered,
  onPick,
  chosen = -1,
  onCancel,
  own,
  foot,
  waiting = true,
}: {
  decision: Decision;
  /** Above everything, edge to edge (where the card comes from, on the home screen). */
  head?: ReactNode;
  /** Above the question (why it is asked, on the home screen). */
  lead?: ReactNode;
  steps?: Steps;
  answered?: ReactNode;
  onPick?: (label: string) => void;
  /** An answer being changed: its option is marked. */
  chosen?: number;
  /** Closes an answered question opened again, keeping its answer. */
  onCancel?: () => void;
  own?: ReactNode;
  foot?: ReactNode;
  /** Says it waits for an answer; off where the list around it already says so (the home screen). */
  waiting?: boolean;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const danger = !!decision.danger;
  const multi = !!steps && steps.questions.length > 1;
  return (
    <View accessibilityRole="none" style={[styles.card, { borderColor: danger ? colors.badLine : colors.edge }]}>
      {head}
      <View style={styles.inner}>
        {(danger || waiting || multi || onCancel) && (
          <View style={styles.kickerRow}>
            {danger ? (
              <View style={styles.dangerBadge}>
                <TriangleAlert size={12} color={colors.bad} />
                <Text style={styles.dangerText}>{t("decision.danger")}</Text>
              </View>
            ) : waiting ? (
              <View style={styles.kicker}>
                <View style={[styles.dot, { backgroundColor: colors.warn }]} />
                <Text style={styles.kickerText}>{t("decision.waiting")}</Text>
              </View>
            ) : null}
            {onCancel && (
              <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={8} style={styles.cancel}>
                <Text style={styles.smallAction}>{t("decision.changeCancel")}</Text>
              </Pressable>
            )}
            {multi && <StepPills steps={steps} />}
          </View>
        )}
        {answered && <View style={styles.answered}>{answered}</View>}
        {lead}
        <Text style={styles.question} accessibilityLiveRegion={steps ? "polite" : undefined}>
          {decision.question}
        </Text>
        <OptionRows decision={decision} chosen={chosen} onPick={onPick} />
        {own}
        {foot}
      </View>
    </View>
  );
}

/** "Question 2 of 3" and a numbered mark per question: the current one filled, answered ones checked (and opened again on a tap). */
function StepPills({ steps }: { steps: Steps }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { current, questions, done, onGo } = steps;
  return (
    <View style={styles.steps}>
      <Text style={styles.stepText}>{t("decision.step", { n: current + 1, total: questions.length })}</Text>
      <View style={styles.pills} accessibilityElementsHidden={!onGo} importantForAccessibility={onGo ? "auto" : "no-hide-descendants"}>
        {questions.map((question, i) => {
          const answered = done[i] && i !== current;
          const style = [styles.pill, i === current ? styles.pillCurrent : answered ? styles.pillDone : styles.pillNext];
          const mark = answered ? (
            <Check size={11} strokeWidth={3} color={colors.accent} />
          ) : (
            <Text style={[styles.pillText, { color: i === current ? colors.ground : colors.subtle }]}>{i + 1}</Text>
          );
          return answered && onGo ? (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityLabel={t("decision.goBack", { n: i + 1, question })}
              onPress={() => onGo(i)}
              hitSlop={6}
              style={({ pressed }) => [...style, pressed && { opacity: 0.6 }]}
            >
              {mark}
            </Pressable>
          ) : (
            <View key={i} style={style}>
              {mark}
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** A card whose questions are all answered: their lines, quiet. */
function AnsweredCard({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.answeredCard}>{children}</View>;
}

/**
 * One answered question: the question small, the pick under it (the person's own words in quotes, or
 * that a message answered it), with a way to change it when it can be.
 */
export function AnsweredLine({ decision, answer, onChange }: { decision: Decision; answer: DecisionAnswer; onChange?: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const chosen = chosenOption(decision, answer);
  const own = chosen < 0 && !!answer;
  const picked = chosen >= 0 ? decision.options[chosen]!.label : (answer ?? t("decision.inMessage"));
  const short = picked.length > 240 ? `${picked.slice(0, 240)}…` : picked;
  return (
    <View style={styles.line}>
      <CircleCheck size={15} color={colors.accent} style={{ marginTop: 2 }} accessibilityLabel={t("decision.answered")} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.lineQuestion}>{decision.question}</Text>
        <Text
          style={answer === null ? styles.lineNone : own ? styles.lineOwn : styles.linePick}
          accessibilityLabel={answer === null ? picked : `${t("decision.chosen")}: ${picked}`}
        >
          {own ? `“${short}”` : short}
        </Text>
      </View>
      {onChange && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("decision.change")}: ${decision.question}`}
          onPress={onChange}
          hitSlop={8}
          style={({ pressed }) => [styles.change, pressed && { opacity: 0.6 }]}
        >
          <Text style={styles.changeText}>{t("decision.change")}</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * A question's options as numbered rows in one frame; the recommended one carries a badge (grey on a
 * card that cannot be undone), and `chosen` (an answer being changed) is marked. Without `onPick`
 * they cannot be tapped.
 */
export function OptionRows({ decision, chosen = -1, onPick }: { decision: Decision; chosen?: number; onPick?: (label: string) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const danger = !!decision.danger;
  return (
    <View style={styles.rows}>
      {decision.options.map((option, i) => {
        const recommended = i === decision.recommended;
        const picked = i === chosen;
        return (
          <Pressable
            key={option.label}
            accessibilityRole="button"
            accessibilityState={{ disabled: !onPick, ...(chosen >= 0 && { selected: picked }) }}
            accessibilityHint={recommended ? t("decision.recommended") : undefined}
            disabled={!onPick}
            onPress={() => {
              void Haptics.selectionAsync();
              onPick?.(option.label);
            }}
            style={({ pressed }) => [
              styles.row,
              i > 0 && styles.rowLine,
              recommended && !danger && { backgroundColor: colors.accentWash },
              picked && { backgroundColor: colors.accentSoft },
              pressed && { backgroundColor: colors.hover },
            ]}
          >
            <View style={[styles.num, picked && { backgroundColor: colors.accent, borderColor: colors.accent }]}>
              <Text style={[styles.numText, picked && { color: colors.onAccent }]}>{i + 1}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={styles.labelRow}>
                <Text style={styles.label}>{option.label}</Text>
                {recommended && (
                  <Text style={[styles.badge, danger ? { backgroundColor: colors.hover, color: colors.muted } : { backgroundColor: colors.accentSoft, color: colors.accent }]}>
                    {t("decision.recommended")}
                  </Text>
                )}
              </View>
              {!!option.consequence && <Text style={styles.consequence}>{option.consequence}</Text>}
            </View>
            {picked && <Check size={16} color={colors.accent} style={{ marginTop: 3 }} accessibilityLabel={t("decision.chosen")} />}
          </Pressable>
        );
      })}
    </View>
  );
}

/** "Or write your own answer": a field in the card whose text answers this question alone. */
function OwnAnswer({ onSend }: { onSend: (text: string) => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return (
      <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={({ pressed }) => [styles.own, pressed && { opacity: 0.75 }]}>
        <PenLine size={15} color={colors.subtle} />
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

/** Why the agent asks, short, on a home card: prose in two lines at most, commands as code. */
export function CardContextView({ parts }: { parts: readonly ContextPart[] }) {
  const styles = useStyles();
  if (parts.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      {parts.map((part, i) =>
        part.kind === "code" ? (
          <Text key={i} style={styles.code}>
            {part.more ? `${part.text}\n…` : part.text}
          </Text>
        ) : (
          <Text key={i} style={styles.lead} numberOfLines={2}>
            {part.text}
          </Text>
        ),
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { borderRadius: radius.lg, borderWidth: 1, backgroundColor: colors.raised, overflow: "hidden" },
    inner: { gap: 12, padding: 14 },
    answeredCard: { gap: 10, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, paddingHorizontal: 14, paddingVertical: 12 },
    answered: { gap: 10, borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: 12 },
    kickerRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 6, minHeight: 22 },
    kicker: { flexDirection: "row", alignItems: "center", gap: 6 },
    kickerText: { color: colors.muted, fontSize: 13 },
    dot: { width: 6, height: 6, borderRadius: 3 },
    dangerBadge: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 999, backgroundColor: colors.badSoft, paddingHorizontal: 8, paddingVertical: 3 },
    dangerText: { color: colors.bad, fontSize: 12.5, fontWeight: "600" },
    cancel: { paddingHorizontal: 4, paddingVertical: 2 },
    smallAction: { color: colors.muted, fontSize: 13 },
    steps: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 8 },
    stepText: { color: colors.subtle, fontSize: 12.5 },
    pills: { flexDirection: "row", gap: 4 },
    pill: { minWidth: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
    pillCurrent: { backgroundColor: colors.fg },
    pillDone: { backgroundColor: colors.accentSoft },
    pillNext: { borderWidth: 1, borderColor: colors.line },
    pillText: { fontSize: 11.5, fontWeight: "600" },
    question: { color: colors.fg, fontSize: 16.5, fontWeight: "600", lineHeight: 23 },
    lead: { color: colors.body, fontSize: 14, lineHeight: 20 },
    code: {
      fontFamily: mono,
      fontSize: 13,
      lineHeight: 19,
      color: colors.fg,
      backgroundColor: colors.console,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radius.sm,
      paddingHorizontal: 10,
      paddingVertical: 6,
      overflow: "hidden",
    },
    rows: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, overflow: "hidden" },
    row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 12, paddingVertical: 12 },
    rowLine: { borderTopWidth: 1, borderTopColor: colors.line },
    num: {
      width: 24,
      height: 24,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.ground,
      alignItems: "center",
      justifyContent: "center",
    },
    numText: { fontFamily: mono, fontSize: 12, color: colors.muted },
    labelRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 },
    label: { color: colors.fg, fontSize: 15, fontWeight: "600", flexShrink: 1 },
    badge: { fontSize: 11.5, fontWeight: "500", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1, overflow: "hidden" },
    consequence: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    line: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    lineQuestion: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    linePick: { color: colors.fg, fontSize: 14.5, fontWeight: "600", lineHeight: 20 },
    lineOwn: { color: colors.fg, fontSize: 14.5, fontStyle: "italic", lineHeight: 20 },
    lineNone: { color: colors.subtle, fontSize: 14.5, lineHeight: 20 },
    change: { paddingHorizontal: 4, paddingVertical: 2 },
    changeText: { color: colors.link, fontSize: 13 },
    own: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.line,
      backgroundColor: colors.option,
      paddingHorizontal: 12,
      paddingVertical: 11,
    },
    ownText: { color: colors.subtle, fontSize: 14 },
    ownInput: { minHeight: 72, paddingTop: 10, textAlignVertical: "top" },
    ownActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  }),
);

import { contextParts, type HomeCardGroup } from "@myrel/client";
import type { HomeCard } from "@myrel/protocol";
import { type Href, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { makeStyles, radius, useColors } from "../../theme";
import { AnsweredLine, CardContextView, QuestionCard } from "../decision-card";

/** Links in the home coordinator's answers: into the person's projects (/projects/…), or web, mail and phone links to the OS. */
export function useHomeLink() {
  const router = useRouter();
  return useCallback(
    (href: string) => {
      const inApp = href.match(/^\/projects\/([^/?#]+)(?:\/threads\/([^/?#]+))?/);
      if (inApp) router.push((inApp[2] ? `/projects/${inApp[1]}/threads/${inApp[2]}` : `/projects/${inApp[1]}`) as Href);
      else if (/^(https?|mailto|tel):/i.test(href)) void Linking.openURL(href).catch(() => {});
    },
    [router],
  );
}

/**
 * The questions of one message waiting on the person, as a thread's sheet shows them: why the agent
 * asks (its text, commands included), then the current question with its options, answered in turn. A
 * tap answers that question alone; it shows as sent at once, the next one comes up, and the card
 * leaves the list once the projects say nothing waits. The sheet says where it is and has a box for
 * the person's own words, so neither shows here.
 */
export function HomeCardView({ group, onPick }: { group: HomeCardGroup; onPick: (card: HomeCard, label: string) => Promise<unknown> }) {
  const styles = useStyles();
  // Answers sent from here, by question, before the list is asked again.
  const [sent, setSent] = useState<Record<number, string>>({});
  const first = group.cards[0]!;
  const current = group.cards.find((c) => sent[c.card] === undefined);
  const parts = useMemo(() => contextParts(first.context).slice(0, 4), [first.context]);
  const choose = (card: HomeCard, label: string) => {
    if (sent[card.card] !== undefined) return;
    setSent((was) => ({ ...was, [card.card]: label }));
    // A refused answer opens the question again; the error shows under the list.
    onPick(card, label).catch(() =>
      setSent((was) => {
        const { [card.card]: _, ...rest } = was;
        return rest;
      }),
    );
  };
  const answered = group.cards.flatMap((c) => (sent[c.card] === undefined ? [] : [<AnsweredLine key={c.card} decision={c.decision} answer={sent[c.card]!} />]));
  if (!current) {
    return (
      <View style={styles.card}>
        <View style={{ gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>{answered}</View>
      </View>
    );
  }
  const open = new Set(group.cards.filter((c) => sent[c.card] === undefined).map((c) => c.card));
  return (
    <QuestionCard
      key={current.card}
      decision={current.decision}
      waiting={false}
      lead={<CardContextView parts={parts} />}
      steps={{
        current: current.card,
        questions: Array.from({ length: group.total }, (_, i) => group.cards.find((c) => c.card === i)?.decision.question ?? ""),
        done: Array.from({ length: group.total }, (_, i) => !open.has(i)),
      }}
      answered={answered.length > 0 ? answered : undefined}
      onPick={(label) => choose(current, label)}
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { borderWidth: 1, borderRadius: radius.lg, backgroundColor: colors.raised, overflow: "hidden" },
  }),
);

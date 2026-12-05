import { contextParts, type HomeCardGroup } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { HomeCard, Project } from "@myrel/protocol";
import { type Href, useRouter } from "expo-router";
import { ArrowUpRight, PenLine } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { makeStyles, radius, useColors } from "../../theme";
import { AnsweredLine, CardContextView, QuestionCard } from "../decision-card";
import { ProjectBadge } from "../project-badge";
import { useRelativeTime } from "../ui";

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
 * The questions of one message waiting on the person, as the thread shows them: project and thread on
 * top, why the agent asks (its text, commands included), then the current question with its options,
 * answered in turn. A tap answers that question alone; it shows as sent at once, the next one comes
 * up, and the card leaves the list once the projects say nothing waits. The person's own words are
 * written in the thread, so the card opens it for them.
 */
export function HomeCardView({
  group,
  project,
  onOpen,
  onPick,
  bare = false,
}: {
  group: HomeCardGroup;
  project: Project | undefined;
  onOpen: () => void;
  onPick: (card: HomeCard, label: string) => Promise<unknown>;
  /** Inside the thread's own sheet, which says where it is and has a box for the person's own words: neither shows. */
  bare?: boolean;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const relativeTime = useRelativeTime();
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
  const danger = !!current?.decision.danger;
  const head = bare ? undefined : (
    <Pressable
      accessibilityRole="link"
      onPress={onOpen}
      style={({ pressed }) => [styles.cardHead, danger ? { backgroundColor: colors.badSoft, borderBottomColor: colors.badLine } : null, pressed && { opacity: 0.6 }]}
    >
      {project && <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={18} />}
      <Text style={styles.cardProject} numberOfLines={1}>
        {first.projectName}
      </Text>
      <Text style={styles.small}>›</Text>
      <Text style={styles.cardThread} numberOfLines={1}>
        {first.threadTitle ?? t("home.cards.inChat")}
      </Text>
      <Text style={[styles.small, { marginLeft: "auto" }]}>{relativeTime(first.createdAt)}</Text>
      <ArrowUpRight size={14} color={colors.muted} />
    </Pressable>
  );
  if (!current) {
    return (
      <View style={[styles.card, { borderColor: colors.line }]}>
        {head}
        <View style={{ gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>{answered}</View>
      </View>
    );
  }
  const open = new Set(group.cards.filter((c) => sent[c.card] === undefined).map((c) => c.card));
  return (
    <QuestionCard
      key={current.card}
      decision={current.decision}
      head={head}
      waiting={false}
      lead={<CardContextView parts={parts} />}
      steps={{
        current: current.card,
        questions: Array.from({ length: group.total }, (_, i) => group.cards.find((c) => c.card === i)?.decision.question ?? ""),
        done: Array.from({ length: group.total }, (_, i) => !open.has(i)),
      }}
      answered={answered.length > 0 ? answered : undefined}
      onPick={(label) => choose(current, label)}
      own={
        current.decision.fromAgent && !bare ? (
          <Pressable accessibilityRole="link" onPress={onOpen} hitSlop={6} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
            <PenLine size={14} color={colors.link} />
            <Text style={styles.ownLink}>{first.threadId ? t("home.cards.ownThread") : t("home.cards.ownChat")}</Text>
          </Pressable>
        ) : undefined
      }
    />
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    small: { color: colors.subtle, fontSize: 12.5 },
    card: { borderWidth: 1, borderRadius: radius.lg, backgroundColor: colors.raised, overflow: "hidden" },
    cardHead: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 9,
      backgroundColor: colors.panel,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    cardProject: { color: colors.fg, fontSize: 13, fontWeight: "600", flexShrink: 0, maxWidth: "45%" },
    cardThread: { color: colors.muted, fontSize: 13, flexShrink: 1 },
    ownLink: { color: colors.link, fontSize: 14 },
  }),
);

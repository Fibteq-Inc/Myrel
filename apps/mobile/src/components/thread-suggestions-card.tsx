import { ApiError } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { ThreadSuggestions } from "@myrel/protocol";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { type Href, useRouter } from "expo-router";
import { ChevronRight, CircleCheck, CircleSlash, ListPlus } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useApi } from "../lib/session";
import { makeStyles, radius, useColors } from "../theme";
import { Button, errorMessage } from "./ui";

/** Work Myrel suggests, started one by one or all at once as the person's own ask (see the web's card). */
export function ThreadSuggestionsCard({ card, projectId, messageId }: { card: ThreadSuggestions; projectId: string; messageId: string }) {
  const t = useT();
  const api = useApi();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const start = useMutation({ mutationFn: (threads: number[]) => api.startSuggestedThreads(projectId, messageId, threads) });
  const dismiss = useMutation({ mutationFn: () => api.dismissSuggestedThreads(projectId, messageId) });

  const left = card.threads.flatMap((s, i) => (s.threadId ? [] : [i]));
  const open = card.state === "open" && left.length > 0;
  const busy = start.isPending || dismiss.isPending;
  const error = start.error ?? dismiss.error;
  const Icon = open ? ListPlus : left.length ? CircleSlash : CircleCheck;

  function begin(threads: number[]) {
    void Haptics.selectionAsync();
    start.mutate(threads);
  }

  return (
    <View style={[styles.card, open ? styles.cardOpen : styles.cardDone]}>
      <View style={styles.kicker}>
        <Icon size={15} color={open ? colors.accent : colors.subtle} />
        <Text style={{ flexShrink: 1, fontSize: 13, color: open ? colors.accent : colors.subtle }}>
          {t(open ? "threadSuggestions.title" : left.length ? "threadSuggestions.dismissed" : "threadSuggestions.done")}
        </Text>
      </View>
      <Text style={styles.intro}>{card.intro}</Text>
      <View style={{ gap: 8 }}>
        {card.threads.map((s, i) => (
          <View key={i} style={[styles.thread, !open && !s.threadId ? { opacity: 0.6 } : null]}>
            <Text style={styles.title}>{s.title}</Text>
            <Text style={styles.brief}>{s.brief}</Text>
            {s.threadId ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={t("threadSuggestions.openOne", { title: s.title })}
                hitSlop={8}
                onPress={() => router.push(`/projects/${projectId}/threads/${s.threadId}` as Href)}
                style={({ pressed }) => [styles.open, pressed && { opacity: 0.6 }]}
              >
                <Text style={styles.link}>{t("threadSuggestions.open")}</Text>
                <ChevronRight size={15} color={colors.link} />
              </Pressable>
            ) : open ? (
              <Button variant="ghost" pending={start.isPending && start.variables.includes(i)} disabled={busy} onPress={() => begin([i])}>
                {t("threadSuggestions.start")}
              </Button>
            ) : null}
          </View>
        ))}
      </View>
      {error && (
        <Text style={styles.bad} accessibilityRole="alert">
          {error instanceof ApiError && error.status === 404 ? t("threadSuggestions.answered") : errorMessage(error, t("common.error"))}
        </Text>
      )}
      {open && (
        <>
          <Text style={styles.note}>{t("threadSuggestions.note")}</Text>
          {left.length > 1 && (
            <Button disabled={busy} onPress={() => begin(left)}>
              {t("threadSuggestions.startAll", { count: left.length })}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onPress={() => dismiss.mutate()}>
            {t("threadSuggestions.notNow")}
          </Button>
        </>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { gap: 12, borderRadius: radius.lg, borderWidth: 1, padding: 14 },
    cardOpen: { borderColor: colors.accentBorderSoft, backgroundColor: colors.accentWash },
    cardDone: { borderColor: colors.line, backgroundColor: colors.raised },
    kicker: { flexDirection: "row", alignItems: "center", gap: 8 },
    intro: { color: colors.body, fontSize: 15, lineHeight: 21 },
    thread: { gap: 6, borderRadius: radius.md, borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.panel, padding: 12 },
    title: { color: colors.fg, fontSize: 15, fontWeight: "600" },
    brief: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    open: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 32 },
    link: { color: colors.link, fontSize: 14, fontWeight: "600" },
    note: { color: colors.subtle, fontSize: 12, lineHeight: 17 },
    bad: { color: colors.bad, fontSize: 14 },
  }),
);

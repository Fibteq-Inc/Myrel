import { splitRoutines } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { Routine } from "@myrel/protocol";
import { type Href, Stack, useRouter } from "expo-router";
import { ChevronDown, ChevronRight, Plus } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { routineWhere, RoutineRow } from "../../../../../components/routines";
import { Notice } from "../../../../../components/settings-section";
import { Button, errorMessage, Spinner } from "../../../../../components/ui";
import { useProject } from "../../../../../lib/project";
import { useSession } from "../../../../../lib/session";
import { makeStyles, radius, useColors } from "../../../../../theme";

/**
 * A project's routines, as the web's routines panel: the ones still armed or paused, then the one-offs
 * that have run under an archive fold. A row opens the routine to edit, run or delete; its button
 * pauses or resumes it. Every member of the project may manage its routines, as on the web.
 */
export default function RoutinesScreen() {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const { api } = useSession();
  const { projectId, state, ready } = useProject();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { active, archived } = useMemo(() => splitRoutines(Object.values(state.routines)), [state.routines]);
  // Thread titles and the "where" lines are worked out once per change, not per row.
  const where = useMemo(() => {
    const titles = Object.fromEntries(Object.values(state.threads).map((th) => [th.id, th.title]));
    return Object.fromEntries(Object.values(state.routines).map((r) => [r.id, routineWhere(r, titles, t)]));
  }, [state.routines, state.threads, t]);

  const open = useCallback((id: string) => router.push(`/projects/${projectId}/routines/${id}` as Href), [router, projectId]);
  const create = () => router.push(`/projects/${projectId}/routines/new` as Href);
  const togglePause = useCallback(
    (r: Routine) => {
      setError(null);
      api.updateRoutine(projectId, r.id, { paused: !r.paused }).catch((err: unknown) => setError(errorMessage(err, t("common.error"))));
    },
    [api, projectId, t],
  );

  const rows = (list: Routine[], finished: boolean) => (
    <View style={styles.card}>
      {list.map((r, i) => (
        <RoutineRow key={r.id} routine={r} where={where[r.id] ?? ""} finished={finished} first={i === 0} onOpen={open} onTogglePause={togglePause} />
      ))}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: t("routines.title"),
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={t("routines.newTitle")} hitSlop={10} onPress={create}>
              <Plus size={22} color={colors.fg} />
            </Pressable>
          ),
        }}
      />
      {!ready ? (
        <View style={styles.center}>
          <Spinner />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.page} contentInsetAdjustmentBehavior="automatic">
          <Text style={styles.hint}>{t("routines.intro")}</Text>
          {error && <Notice tone="bad">{error}</Notice>}
          {active.length > 0 ? rows(active, false) : <Text style={styles.hint}>{t("routines.noActive")}</Text>}
          <Button variant={active.length ? "ghost" : "primary"} onPress={create}>
            {t("routines.newTitle")}
          </Button>
          {archived.length > 0 && (
            <View style={{ gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: archiveOpen }}
                onPress={() => setArchiveOpen((o) => !o)}
                style={styles.fold}
                hitSlop={6}
              >
                {archiveOpen ? <ChevronDown size={15} color={colors.muted} /> : <ChevronRight size={15} color={colors.muted} />}
                <Text style={styles.foldText}>{t("routines.archive", { count: archived.length })}</Text>
              </Pressable>
              {archiveOpen && (
                <>
                  <Text style={styles.hint}>{t("routines.archiveHint")}</Text>
                  {rows(archived, true)}
                </>
              )}
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { padding: 16, gap: 16, paddingBottom: 48 },
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    card: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, overflow: "hidden" },
    fold: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 },
    foldText: { color: colors.muted, fontSize: 14 },
  }),
);

import { useT } from "@myrel/i18n/react";
import { routineFinished } from "@myrel/protocol";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Pause, Play, Trash2, Zap } from "lucide-react-native";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { RoutineForm, routineStatus, useRoutineFormat } from "../../../../../components/routines";
import { Notice } from "../../../../../components/settings-section";
import { errorMessage, Spinner } from "../../../../../components/ui";
import { useProject } from "../../../../../lib/project";
import { useSession } from "../../../../../lib/session";
import { makeStyles, radius, useColors } from "../../../../../theme";

/**
 * One routine: "new" creates one; any other id edits that routine, with Run now, Pause or Resume and
 * Delete under the form, as on each card of the web's routines panel.
 */
export default function RoutineScreen() {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const format = useRoutineFormat();
  const { api } = useSession();
  const { routineId } = useLocalSearchParams<{ routineId: string }>();
  const { projectId, state, ready } = useProject();
  const creating = routineId === "new";
  const routine = creating ? undefined : state.routines[routineId];
  const threads = useMemo(() => Object.values(state.threads), [state.threads]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const leaving = useRef(false);

  // Deleted here or elsewhere (on the web, or by Myrel): nothing left to show.
  useEffect(() => {
    if (!creating && ready && !routine && !leaving.current) {
      leaving.current = true;
      router.back();
    }
  }, [creating, ready, routine, router]);

  const leave = () => {
    if (leaving.current) return;
    leaving.current = true;
    router.back();
  };

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err, t("common.error")));
    } finally {
      setBusy(false);
    }
  }

  function confirmDelete() {
    if (!routine) return;
    Alert.alert(t("routines.confirmDelete", { name: routine.name }), undefined, [
      { text: t("routines.cancel"), style: "cancel" },
      {
        text: t("routines.delete"),
        style: "destructive",
        onPress: () =>
          void act(async () => {
            await api.deleteRoutine(projectId, routine.id);
            leave();
          }),
      },
    ]);
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: creating ? t("routines.newTitle") : (routine?.name ?? t("routines.edit")) }} />
      {!creating && !routine ? (
        <View style={styles.center}>
          <Spinner />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
          {creating && <Text style={styles.hint}>{t("routines.intro")}</Text>}
          {routine && <Text style={styles.hint}>{routineStatus(routine, t, format)}</Text>}
          <RoutineForm key={routine?.id ?? "new"} projectId={projectId} routine={routine} threads={threads} onSaved={leave} />
          {routine && (
            <View style={{ gap: 8 }}>
              {error && <Notice tone="bad">{error}</Notice>}
              <View style={styles.card}>
                <Action
                  icon={<Zap size={17} color={colors.muted} />}
                  label={t("routines.runNow")}
                  disabled={busy}
                  onPress={() => void act(() => api.runRoutine(projectId, routine.id))}
                />
                {!routineFinished(routine) && (
                  <Action
                    divider
                    icon={routine.paused ? <Play size={17} color={colors.muted} /> : <Pause size={17} color={colors.muted} />}
                    label={routine.paused ? t("routines.resume") : t("routines.pause")}
                    disabled={busy}
                    onPress={() => void act(() => api.updateRoutine(projectId, routine.id, { paused: !routine.paused }))}
                  />
                )}
                <Action divider danger icon={<Trash2 size={17} color={colors.bad} />} label={t("routines.delete")} disabled={busy} onPress={confirmDelete} />
              </View>
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}

function Action({
  icon,
  label,
  onPress,
  disabled,
  divider,
  danger,
}: {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  divider?: boolean;
  danger?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, divider && styles.divider, disabled && { opacity: 0.5 }, pressed && { backgroundColor: colors.hover }]}
    >
      {icon}
      <Text style={[styles.actionText, danger && { color: colors.bad }]}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { padding: 16, gap: 20, paddingBottom: 48 },
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    card: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, overflow: "hidden" },
    action: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
    divider: { borderTopWidth: 1, borderTopColor: colors.line },
    actionText: { color: colors.fg, fontSize: 15 },
  }),
);

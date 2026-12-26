import { useI18n } from "@myrel/i18n/react";
import type { ProjectTour } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { type Href, useRouter } from "expo-router";
import { Telescope } from "lucide-react-native";
import { type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { tourQueryKey } from "../lib/queries";
import { useSession } from "../lib/session";
import { makeStyles, radius, useColors } from "../theme";
import { Button, errorMessage } from "./ui";

/** Offers, once per project, a thread that reads it and proposes instructions, notes and routines (see the web's card). */
export function TourCard({ projectId, enabled, style }: { projectId: string; enabled: boolean; style?: StyleProp<ViewStyle> }) {
  const { t, locale } = useI18n();
  const { api, server } = useSession();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const queryClient = useQueryClient();
  const queryKey = tourQueryKey(server, projectId);
  // Servers without the offer answer 404, which is not worth a second try.
  const tour = useQuery({ queryKey, queryFn: () => api.projectTour(projectId), enabled, retry: false });
  const answered = () => queryClient.setQueryData<ProjectTour>(queryKey, { due: false });
  // It may have been answered meanwhile, by someone else.
  const onError = () => queryClient.invalidateQueries({ queryKey });
  const start = useMutation({
    mutationFn: () => api.startProjectTour(projectId, { language: locale }),
    onSuccess: ({ threadId }) => {
      answered();
      router.push(`/projects/${projectId}/threads/${threadId}` as Href);
    },
    onError,
  });
  const dismiss = useMutation({ mutationFn: () => api.dismissProjectTour(projectId), onSuccess: answered, onError });
  if (!enabled || !tour.data?.due) return null;
  const busy = start.isPending || dismiss.isPending;
  const error = start.error ?? dismiss.error;

  return (
    <View style={[styles.card, style]}>
      <View style={styles.head}>
        <Telescope size={16} color={colors.accent} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={styles.title}>{t("tour.title")}</Text>
          <Text style={styles.body}>{t("tour.body")}</Text>
        </View>
      </View>
      {error && (
        <Text style={styles.bad} accessibilityRole="alert">
          {errorMessage(error, t("common.error"))}
        </Text>
      )}
      <Button
        pending={start.isPending}
        disabled={busy}
        onPress={() => {
          void Haptics.selectionAsync();
          start.mutate();
        }}
      >
        {t("tour.start")}
      </Button>
      <Button variant="ghost" disabled={busy} onPress={() => dismiss.mutate()}>
        {t("tour.later")}
      </Button>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: {
      alignSelf: "stretch",
      gap: 10,
      borderWidth: 1,
      borderColor: colors.accentBorderSoft,
      backgroundColor: colors.accentWash,
      borderRadius: radius.md,
      padding: 14,
    },
    head: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    title: { color: colors.fg, fontSize: 14, fontWeight: "600" },
    body: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    bad: { color: colors.bad, fontSize: 14 },
  }),
);

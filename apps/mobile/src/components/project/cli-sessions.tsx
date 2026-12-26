import { ownWorkspaces } from "@myrel/client";
import { useI18n, useT } from "@myrel/i18n/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import { Check, SquareTerminal } from "lucide-react-native";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { Button, errorMessage, Input, useRelativeTime } from "../ui";

/** The project's folders on the person's own computers that have Claude Code. */
function useOwnComputers(projectId: string) {
  const { api, server } = useSession();
  const { data: workspaces = [] } = useQuery({ queryKey: [...workspaceQueryKey(server, projectId), "all"], queryFn: () => api.getWorkspaces(projectId) });
  const { data: runners = [] } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners() });
  const own = ownWorkspaces(workspaces, runners.map((r) => r.id));
  return runners.filter((r) => own.some((w) => w.runnerId === r.id) && r.clis.some((c) => c.id === "claude"));
}

/** Opens the person's own Claude Code sessions, to continue one as a thread (see the web's dialog). */
export function CliSessionsButton({ projectId }: { projectId: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const computers = useOwnComputers(projectId);
  if (!computers.length) return null;
  const close = () => setOpen(false);
  return (
    <>
      <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={({ pressed }) => [styles.open, pressed && { backgroundColor: colors.hover }]}>
        <SquareTerminal size={16} color={colors.muted} />
        <Text style={styles.openText}>{t("cliSessions.open")}</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <Pressable style={styles.backdrop} onPress={close} accessibilityRole="button" accessibilityLabel={t("deleteProject.cancel")} />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>{open && <Sessions projectId={projectId} onClose={close} />}</View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

function Sessions({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { api, server } = useSession();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const relativeTime = useRelativeTime();
  const computers = useOwnComputers(projectId);
  const [picked, setPicked] = useState<string | null>(null);
  const runner = computers.find((r) => r.id === picked) ?? computers.find((r) => r.online) ?? computers[0];
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const supported = !!runner?.features.includes("cli-sessions");
  // Read from the computer each time it opens, and dropped with the sheet: it is nobody else's to see.
  const list = useQuery({
    queryKey: ["runners", server, runner?.id, "cli-sessions", projectId],
    queryFn: () => api.listCliSessions(projectId, runner!.id),
    enabled: !!runner?.online && supported,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const start = useMutation({
    mutationFn: () =>
      api.importCliSession(projectId, { runnerId: runner!.id, sessionId: sessionId!, language: locale, ...(name.trim() && { title: name.trim() }), ...(note.trim() && { note: note.trim() }) }),
    onSuccess: ({ threadId }) => {
      onClose();
      router.push(`/projects/${projectId}/threads/${threadId}` as Href);
    },
  });
  const sessions = list.data?.sessions ?? [];
  const chosen = sessions.some((s) => s.id === sessionId);
  const line = !runner
    ? null
    : !runner.online
      ? t("cliSessions.offline", { computer: runner.name })
      : !supported
        ? t("cliSessions.oldRunner", { computer: runner.name, command: "npx myrel-runner@latest update" })
        : list.isPending
          ? t("cliSessions.loading")
          : list.error
            ? errorMessage(list.error, t("common.error"))
            : !sessions.length
              ? t("cliSessions.empty")
              : null;

  return (
    <>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
        <Text style={styles.title} accessibilityRole="header">
          {t("cliSessions.title")}
        </Text>
        <Text style={styles.body}>{t("cliSessions.body")}</Text>
        {computers.length > 1 && (
          <View style={styles.computers} accessibilityRole="radiogroup" accessibilityLabel={t("cliSessions.computer")}>
            {computers.map((r) => {
              const on = r.id === runner?.id;
              return (
                <Pressable
                  key={r.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => {
                    setPicked(r.id);
                    setSessionId(null);
                  }}
                  style={[styles.chip, on && { backgroundColor: colors.bubble }]}
                >
                  <Text style={{ color: on ? colors.fg : colors.muted, fontSize: 13 }}>{r.name}</Text>
                </Pressable>
              );
            })}
          </View>
        )}
        {line ? (
          <Text style={[styles.body, list.error ? { color: colors.bad } : null]}>{line}</Text>
        ) : (
          <>
            <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel={t("cliSessions.pick")}>
              {sessions.map((s, i) => {
                const on = s.id === sessionId;
                return (
                  <Pressable
                    key={s.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    onPress={() => setSessionId(s.id)}
                    style={({ pressed }) => [styles.row, i > 0 && styles.line, on && { backgroundColor: colors.accentWash }, pressed && { backgroundColor: colors.hover }]}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={styles.session} numberOfLines={2}>
                        {s.title}
                      </Text>
                      <Text style={styles.meta} numberOfLines={1}>
                        {[relativeTime(s.at), s.branch].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    {on && <Check size={16} color={colors.accent} />}
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.label}>{t("cliSessions.name")}</Text>
            <Input value={name} onChangeText={setName} maxLength={120} autoCapitalize="sentences" accessibilityLabel={t("cliSessions.name")} placeholder={t("cliSessions.namePlaceholder")} />
            <Text style={styles.meta}>{t("cliSessions.nameHint")}</Text>
            <Text style={styles.label}>{t("cliSessions.note")}</Text>
            <Input value={note} onChangeText={setNote} maxLength={4000} autoCapitalize="sentences" accessibilityLabel={t("cliSessions.note")} placeholder={t("cliSessions.notePlaceholder")} />
            <Text style={styles.meta}>
              {t("cliSessions.shared")} {t("cliSessions.uncommitted")}
            </Text>
          </>
        )}
        {start.error && (
          <Text style={[styles.body, { color: colors.bad }]} accessibilityRole="alert">
            {errorMessage(start.error, t("common.error"))}
          </Text>
        )}
      </ScrollView>
      <Button disabled={!chosen} pending={start.isPending} onPress={() => start.mutate()}>
        {t("cliSessions.start")}
      </Button>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    open: {
      flexDirection: "row",
      alignItems: "center",
      alignSelf: "flex-start",
      gap: 8,
      minHeight: 40,
      paddingHorizontal: 12,
      borderWidth: 1,
      borderColor: colors.edge,
      borderRadius: radius.md,
    },
    openText: { color: colors.fg, fontSize: 14 },
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      flexShrink: 1,
      maxHeight: "92%",
      gap: 12,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 16,
      paddingTop: 16,
    },
    title: { color: colors.fg, fontSize: 17, fontWeight: "600" },
    body: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    label: { color: colors.muted, fontSize: 14 },
    meta: { color: colors.subtle, fontSize: 12, lineHeight: 17 },
    computers: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: { borderWidth: 1, borderColor: colors.edge, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 8 },
    list: { borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, overflow: "hidden" },
    row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 },
    line: { borderTopWidth: 1, borderTopColor: colors.line },
    session: { color: colors.fg, fontSize: 14, lineHeight: 19 },
  }),
);

import { useI18n, useT } from "@myrel/i18n/react";
import { MAX_INSTRUCTIONS_LENGTH, MAX_MEMORY_LENGTH, MEMORY_INDEX, type MemoryEntry } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react-native";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useProjectId } from "../../lib/project";
import { instructionsQueryKey, memoryQueryKey } from "../../lib/queries";
import { useSession } from "../../lib/session";
import { makeStyles, mono, radius, useColors } from "../../theme";
import { Button, errorMessage, Input, Spinner } from "../ui";

const SECTIONS = ["memory", "instructions"] as const;

/** What agents work from besides files, as on the web's tab: the notes they share and the instructions members set. */
export function KnowledgeTab() {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const projectId = useProjectId();
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("memory");
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <View style={styles.toggle} accessibilityRole="tablist" accessibilityLabel={t("knowledge.label")}>
        {SECTIONS.map((s) => (
          <Pressable
            key={s}
            accessibilityRole="tab"
            accessibilityState={{ selected: section === s }}
            onPress={() => setSection(s)}
            style={[styles.toggleItem, section === s && { backgroundColor: colors.bubble }]}
          >
            <Text style={[styles.toggleText, { color: section === s ? colors.fg : colors.muted }]}>
              {t(s === "memory" ? "knowledge.tabMemory" : "knowledge.tabInstructions")}
            </Text>
          </Pressable>
        ))}
      </View>
      {section === "memory" ? <Memory projectId={projectId} /> : <Instructions projectId={projectId} />}
    </ScrollView>
  );
}

function Instructions({ projectId }: { projectId: string }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const queryKey = instructionsQueryKey(server, projectId);
  const { data, error } = useQuery({ queryKey, queryFn: () => api.getInstructions(projectId) });
  // What the person typed; null while they have not, so a change made elsewhere shows.
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (text: string) => api.setInstructions(projectId, text),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setDraft(null);
    },
  });
  if (error) return <Text style={styles.error}>{errorMessage(error, t("common.error"))}</Text>;
  if (!data) return <Loading />;
  const text = draft ?? data.text;
  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.hint}>{t("knowledge.instructionsIntro")}</Text>
      <Input
        value={text}
        onChangeText={setDraft}
        multiline
        autoCapitalize="sentences"
        autoCorrect
        maxLength={MAX_INSTRUCTIONS_LENGTH}
        textAlignVertical="top"
        placeholder={t("knowledge.instructionsPlaceholder")}
        accessibilityLabel={t("knowledge.instructionsLabel")}
        style={[styles.area, { minHeight: 240 }]}
      />
      {save.error && <Text style={styles.error}>{errorMessage(save.error, t("common.error"))}</Text>}
      {save.isSuccess && draft === null && <Text style={styles.saved}>{t("knowledge.saved")}</Text>}
      <Button onPress={() => save.mutate(text)} pending={save.isPending} disabled={text === data.text}>
        {t("knowledge.saveInstructions")}
      </Button>
    </View>
  );
}

function Memory({ projectId }: { projectId: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const { data: memory, error } = useQuery({ queryKey: memoryQueryKey(server, projectId), queryFn: () => api.listMemory(projectId) });
  // The open note's name; "" while a new one is written.
  const [editing, setEditing] = useState<string | null>(null);
  if (error) return <Text style={styles.error}>{errorMessage(error, t("common.error"))}</Text>;
  if (!memory) return <Loading />;
  const done = () => setEditing(null);
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.hint}>{t("knowledge.memoryIntro", { index: MEMORY_INDEX })}</Text>
      {editing === "" ? (
        <NoteEditor projectId={projectId} initialName={memory.some((m) => m.name === MEMORY_INDEX) ? "" : MEMORY_INDEX} onDone={done} />
      ) : (
        <Pressable accessibilityRole="button" onPress={() => setEditing("")} style={({ pressed }) => [styles.add, pressed && { opacity: 0.7 }]}>
          <Plus size={16} color={colors.muted} />
          <Text style={styles.addText}>{t("knowledge.newMemory")}</Text>
        </Pressable>
      )}
      {memory.length === 0 && editing === null && <Text style={styles.hint}>{t("knowledge.memoryEmpty")}</Text>}
      {memory.map((m) =>
        editing === m.name ? (
          <NoteEditor key={m.name} projectId={projectId} entry={m} initialName={m.name} onDone={done} />
        ) : (
          <NoteCard key={m.name} projectId={projectId} entry={m} onOpen={() => setEditing(m.name)} />
        ),
      )}
    </View>
  );
}

/** Asks first, then deletes a note. */
function useDeleteNote(projectId: string, onDone?: () => void) {
  const t = useT();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (name: string) => api.deleteMemory(projectId, name),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: memoryQueryKey(server, projectId) });
      onDone?.();
    },
  });
  const ask = (name: string) =>
    Alert.alert(t("knowledge.deleteMemoryConfirm", { name }), undefined, [
      { text: t("knowledge.cancel"), style: "cancel" },
      { text: t("knowledge.delete"), style: "destructive", onPress: () => remove.mutate(name) },
    ]);
  return { ask, error: remove.error, pending: remove.isPending };
}

function NoteCard({ projectId, entry, onOpen }: { projectId: string; entry: MemoryEntry; onOpen: () => void }) {
  const { t, locale } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const keep = useMutation({
    mutationFn: () => api.markMemory(projectId, entry.name, { status: "ok" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: memoryQueryKey(server, projectId) }),
  });
  const remove = useDeleteNote(projectId);
  const stale = entry.status === "stale";
  const failed = keep.error ?? remove.error;
  return (
    <View style={[styles.card, stale && { borderColor: colors.warn }]}>
      <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [{ gap: 4 }, pressed && { opacity: 0.7 }]}>
        <Text style={styles.name}>{entry.name}</Text>
        <Text style={styles.meta}>
          {entry.updatedByKind === "agent" ? "Myrel" : t("common.member")} · {new Date(entry.updatedAt).toLocaleDateString(locale)}
        </Text>
        {!!entry.description && <Text style={styles.description}>{entry.description}</Text>}
        <Text style={styles.body} numberOfLines={3}>
          {entry.content}
        </Text>
      </Pressable>
      {stale && (
        <View style={{ gap: 8 }}>
          <Text style={[styles.description, { color: colors.warn }]}>
            {t("knowledge.memoryStale")}
            {entry.staleReason ? `: ${entry.staleReason}` : ""}
          </Text>
          <View style={styles.actions}>
            <Button variant="ghost" style={styles.action} onPress={() => keep.mutate()} pending={keep.isPending}>
              {t("knowledge.memoryStillTrue")}
            </Button>
            <Button variant="ghost" style={styles.action} onPress={() => remove.ask(entry.name)} pending={remove.pending}>
              {t("knowledge.delete")}
            </Button>
          </View>
        </View>
      )}
      {failed && <Text style={styles.error}>{errorMessage(failed, t("common.error"))}</Text>}
    </View>
  );
}

/** Writes a new note (no `entry`) or changes one; the version before its last change can be brought back. */
function NoteEditor({ projectId, entry, initialName, onDone }: { projectId: string; entry?: MemoryEntry; initialName: string; onDone: () => void }) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(entry?.description ?? "");
  const [content, setContent] = useState(entry?.content ?? "");
  const save = useMutation({
    mutationFn: () => api.putMemory(projectId, name.trim(), { description, content }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: memoryQueryKey(server, projectId) });
      onDone();
    },
  });
  const remove = useDeleteNote(projectId, onDone);
  const failed = save.error ?? remove.error;
  return (
    <View style={styles.card}>
      {entry ? (
        <Text style={styles.name}>{entry.name}</Text>
      ) : (
        <Input value={name} onChangeText={setName} maxLength={80} placeholder={t("knowledge.memoryNamePlaceholder")} accessibilityLabel={t("knowledge.memoryName")} />
      )}
      <Input
        value={description}
        onChangeText={setDescription}
        maxLength={300}
        multiline
        placeholder={t("knowledge.memoryDescriptionPlaceholder")}
        accessibilityLabel={t("knowledge.memoryDescription")}
        style={{ paddingVertical: 12 }}
      />
      <Input
        value={content}
        onChangeText={setContent}
        multiline
        maxLength={MAX_MEMORY_LENGTH}
        textAlignVertical="top"
        accessibilityLabel={t("knowledge.memoryContent")}
        style={[styles.area, { minHeight: 180 }]}
      />
      {entry?.previousContent != null && entry.previousAt && content !== entry.previousContent && (
        <Button variant="ghost" onPress={() => setContent(entry.previousContent ?? "")}>
          {`${t("knowledge.memoryRestorePrevious")} (${new Date(entry.previousAt).toLocaleDateString(locale)})`}
        </Button>
      )}
      {failed && <Text style={styles.error}>{errorMessage(failed, t("common.error"))}</Text>}
      <View style={styles.actions}>
        {entry && (
          <Button variant="ghost" style={styles.action} onPress={() => remove.ask(entry.name)} pending={remove.pending}>
            {t("knowledge.delete")}
          </Button>
        )}
        <Button variant="ghost" style={styles.action} onPress={onDone}>
          {t("knowledge.cancel")}
        </Button>
        <Button style={styles.action} onPress={() => save.mutate()} pending={save.isPending} disabled={!name.trim()}>
          {t("knowledge.save")}
        </Button>
      </View>
    </View>
  );
}

function Loading() {
  return (
    <View style={{ alignItems: "center", paddingVertical: 48 }}>
      <Spinner />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    page: { padding: 16, gap: 14, paddingBottom: 48 },
    toggle: { flexDirection: "row", alignSelf: "flex-start", borderWidth: 1, borderColor: colors.edge, borderRadius: radius.md, padding: 2 },
    toggleItem: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.sm },
    toggleText: { fontSize: 14 },
    hint: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    error: { color: colors.bad, fontSize: 13, lineHeight: 18 },
    saved: { color: colors.ok, fontSize: 13 },
    area: { paddingVertical: 12, lineHeight: 21 },
    add: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 8 },
    addText: { color: colors.muted, fontSize: 14, fontWeight: "500" },
    card: { gap: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.raised, padding: 14 },
    name: { color: colors.fg, fontFamily: mono, fontSize: 14, fontWeight: "600" },
    meta: { color: colors.subtle, fontSize: 12 },
    description: { color: colors.muted, fontSize: 14, lineHeight: 19 },
    body: { color: colors.body, fontSize: 14, lineHeight: 20 },
    actions: { flexDirection: "row", gap: 8 },
    action: { flex: 1, paddingHorizontal: 8 },
  }),
);

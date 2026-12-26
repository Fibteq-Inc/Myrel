import { useI18n, useT } from "@myrel/i18n/react";
import { mayShareThread, type SharedEntry, sharedThreadUrl, type Thread } from "@myrel/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Link2, Paperclip } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Share, type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatDateTime } from "../../lib/format";
import { useSession } from "../../lib/session";
import { makeStyles, radius, useColors } from "../../theme";
import { OutsideMarkdown } from "../markdown";
import { Button } from "../ui";

/**
 * The thread's link in the header: for those who may share it a way to do so, and once it is shared a
 * mark every member sees, which says who shared it and when. Older servers send no `share`.
 */
export function ShareThread({
  thread,
  me,
  role,
  archived,
  style,
}: {
  thread: Thread;
  me: string;
  role: string | undefined;
  archived: boolean;
  style: StyleProp<ViewStyle>;
}) {
  const t = useT();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const may = mayShareThread(thread, me, role);
  if (thread.share === undefined || archived || (!thread.share && !may)) return null;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(thread.share ? "share.sharedTitle" : "share.button")}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 3 }}
        onPress={() => setOpen(true)}
        style={[style, !!thread.share && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
      >
        <Link2 size={18} color={thread.share ? colors.accent : colors.fg} />
      </Pressable>
      {open && <ShareSheet thread={thread} may={may} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareSheet({ thread, may, onClose }: { thread: Thread; may: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [updating, setUpdating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const share = thread.share;

  // The sharing ended, here or by someone else: nothing is left to show.
  const was = useRef(share);
  useEffect(() => {
    if (was.current && !share) onClose();
    was.current = share;
  }, [share, onClose]);

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <Text style={styles.title}>{t(share && updating ? "share.updateTitle" : "share.title")}</Text>
        {may && (!share || updating) ? (
          <Look
            thread={thread}
            onDone={() => {
              setNote(t(share ? "share.updated" : "share.created"));
              setUpdating(false);
            }}
            onCancel={() => (share ? setUpdating(false) : onClose())}
          />
        ) : share ? (
          <>
            <Text style={styles.hint}>{t("share.by", { name: share.byName, time: formatDateTime(share.at, locale) })}</Text>
            <Text style={styles.hint}>{t("share.asOf", { time: formatDateTime(share.updatedAt, locale) })}</Text>
            <Text style={styles.hint}>{t(may ? "share.who" : "share.memberHint")}</Text>
            {may ? (
              <LinkControls thread={thread} note={note} onNote={setNote} onUpdate={() => setUpdating(true)} onClose={onClose} />
            ) : (
              <Button variant="ghost" onPress={onClose}>
                {t("common.close")}
              </Button>
            )}
          </>
        ) : null}
      </View>
    </Modal>
  );
}

/** What the link will show, to look over before it is made or updated. */
function Look({ thread, onDone, onCancel }: { thread: Thread; onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const update = !!thread.share;
  const preview = useQuery({
    queryKey: ["share-preview", server, thread.projectId, thread.id],
    queryFn: () => api.sharePreview(thread.projectId, thread.id),
    // Always what the thread holds now, and still while someone reads it.
    staleTime: Infinity,
    gcTime: 0,
  });
  const save = useMutation({ mutationFn: (upTo: number) => api.shareThread(thread.projectId, thread.id, { upTo }), onSuccess: onDone });
  const error = preview.error ?? save.error;
  return (
    <>
      {update ? (
        <Text style={styles.hint}>{t("share.updateHint")}</Text>
      ) : (
        <>
          <Text style={styles.hint}>{t("share.who")}</Text>
          <Text style={styles.hint}>{t("share.what")}</Text>
        </>
      )}
      <Text style={styles.hint}>{t("share.check")}</Text>
      <ScrollView style={styles.preview} contentContainerStyle={{ gap: 18, padding: 14 }} accessibilityLabel={t("share.preview")}>
        {preview.data ? (
          <>
            <Text style={styles.previewTitle}>{preview.data.title}</Text>
            {preview.data.entries.length === 0 && <Text style={styles.hint}>{t("share.empty")}</Text>}
            {preview.data.entries.map((e, i) => (
              <Entry key={i} entry={e} />
            ))}
          </>
        ) : (
          !preview.error && <Text style={styles.hint}>{t("common.loading")}</Text>
        )}
      </ScrollView>
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error.message}
        </Text>
      )}
      <View style={styles.footer}>
        <Button variant="ghost" onPress={onCancel} disabled={save.isPending} style={{ flex: 1 }}>
          {t(update ? "share.back" : "common.cancel")}
        </Button>
        <Button
          onPress={() => preview.data && save.mutate(preview.data.upTo)}
          disabled={!preview.data?.entries.length}
          pending={save.isPending}
          style={{ flex: 1.4 }}
        >
          {t(update ? "share.updateConfirm" : "share.create")}
        </Button>
      </View>
    </>
  );
}

function Entry({ entry: e }: { entry: SharedEntry }) {
  const { t, locale } = useI18n();
  const styles = useStyles();
  const colors = useColors();
  const person = e.from === "person";
  return (
    <View style={{ gap: 6, alignItems: person ? "flex-end" : "stretch" }}>
      <Text style={styles.meta}>
        {person ? (e.name ?? t("share.formerMember")) : "Myrel"} · {formatDateTime(e.at, locale)}
      </Text>
      {!!e.body.trim() &&
        (person ? (
          <View style={styles.bubble}>
            <Text style={styles.body}>{e.body}</Text>
          </View>
        ) : (
          <OutsideMarkdown body={e.body} />
        ))}
      {e.questions.map((q, i) => (
        <View key={i} style={styles.question}>
          <Text style={[styles.body, { fontWeight: "600" }]}>{q.question}</Text>
          <Text style={styles.hint}>{q.answer ?? t("share.noAnswer")}</Text>
        </View>
      ))}
      {e.files.map((name, i) => (
        <View key={i} style={styles.file}>
          <Paperclip size={12} color={colors.muted} />
          <Text style={[styles.meta, { flexShrink: 1 }]}>{name}</Text>
        </View>
      ))}
    </View>
  );
}

/** The link of a shared thread: send or copy it, bring it up to date, or end it. */
function LinkControls({
  thread,
  note,
  onNote,
  onUpdate,
  onClose,
}: {
  thread: Thread;
  note: string | null;
  onNote: (note: string) => void;
  onUpdate: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  // Never kept: stopped and shared again, the thread has another link.
  const link = useQuery({
    queryKey: ["thread-share", server, thread.projectId, thread.id],
    queryFn: () => api.threadShareLink(thread.projectId, thread.id),
    staleTime: 0,
    gcTime: 0,
  });
  const stop = useMutation({ mutationFn: () => api.unshareThread(thread.projectId, thread.id), onSuccess: onClose });
  const url = link.data ? sharedThreadUrl(server, link.data.token) : "";
  const error = link.error ?? stop.error;
  return (
    <>
      <View style={styles.link}>
        <Text selectable numberOfLines={2} style={styles.linkText}>
          {url || t("common.loading")}
        </Text>
      </View>
      <View style={styles.footer}>
        <Button
          variant="ghost"
          disabled={!url}
          style={{ flex: 1 }}
          onPress={() =>
            void Clipboard.setStringAsync(url).then(
              () => onNote(t("share.copied")),
              () => onNote(t("share.copyFailed")),
            )
          }
        >
          {t("share.copy")}
        </Button>
        <Button disabled={!url} style={{ flex: 1 }} onPress={() => void Share.share({ message: url }).catch(() => {})}>
          {t("share.send")}
        </Button>
      </View>
      {note && (
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          {note}
        </Text>
      )}
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error.message}
        </Text>
      )}
      <Text style={[styles.hint, styles.divided]}>{t("share.stopHint")}</Text>
      <View style={styles.footer}>
        <Button variant="ghost" onPress={() => stop.mutate()} pending={stop.isPending} style={{ flex: 1 }}>
          {t("share.stop")}
        </Button>
        <Button variant="ghost" onPress={onUpdate} disabled={stop.isPending} style={{ flex: 1 }}>
          {t("share.update")}
        </Button>
      </View>
    </>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      flexShrink: 1,
      maxHeight: "92%",
      gap: 10,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 16,
      paddingTop: 16,
    },
    title: { color: colors.fg, fontSize: 16, fontWeight: "600" },
    hint: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    error: { color: colors.bad, fontSize: 13, lineHeight: 18 },
    preview: { flexShrink: 1, minHeight: 160, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, backgroundColor: colors.ground },
    previewTitle: { color: colors.fg, fontSize: 16, fontWeight: "600" },
    meta: { color: colors.muted, fontSize: 12 },
    body: { color: colors.fg, fontSize: 14, lineHeight: 20 },
    bubble: { maxWidth: "88%", borderWidth: 1, borderColor: colors.edge, borderRadius: radius.md, backgroundColor: colors.raised, paddingHorizontal: 12, paddingVertical: 8 },
    question: { gap: 2, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 8 },
    file: { flexDirection: "row", alignItems: "center", gap: 6 },
    link: { borderWidth: 1, borderColor: colors.edge, borderRadius: radius.sm, backgroundColor: colors.ground, padding: 10 },
    linkText: { color: colors.fg, fontSize: 12 },
    divided: { borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10 },
    footer: { flexDirection: "row", gap: 10 },
  }),
);

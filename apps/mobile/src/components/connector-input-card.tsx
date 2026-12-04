import { useI18n } from "@myrel/i18n/react";
import { type ConnectorInputCard as Card, type InputField, type InputValue, inputValueText } from "@myrel/protocol";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, CircleSlash, Clock, ExternalLink, MessageCircleQuestion } from "lucide-react-native";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { useSession } from "../lib/session";
import { makeStyles, radius, useColors } from "../theme";
import { Button, errorMessage, Input } from "./ui";

/** What a field holds while it is typed: numbers and date-times stay text until sent. */
type Draft = string | boolean | string[] | undefined;

function initialDraft(fields: readonly InputField[]): Record<string, Draft> {
  const values: Record<string, Draft> = {};
  for (const f of fields) {
    if (f.type === "boolean") values[f.key] = f.default ?? false;
    else if (f.type === "choices") values[f.key] = f.default ?? [];
    else if (f.type === "number") values[f.key] = f.default === undefined ? "" : String(f.default);
    else values[f.key] = f.default ?? "";
  }
  return values;
}

/** The draft as the answer's values; an unreadable number or date-time is sent as typed, for the server to refuse. */
function contentOf(fields: readonly InputField[], draft: Record<string, Draft>): Record<string, InputValue> {
  const out: Record<string, InputValue> = {};
  for (const f of fields) {
    const v = draft[f.key];
    if (v === undefined || v === "") continue;
    if (f.type === "number" && typeof v === "string") {
      const n = Number(v.replace(",", "."));
      out[f.key] = Number.isFinite(n) ? n : v;
    } else if (f.type === "text" && f.format === "date-time" && typeof v === "string") {
      const d = new Date(v.replace(" ", "T"));
      out[f.key] = Number.isNaN(d.getTime()) ? v : d.toISOString();
    } else out[f.key] = v;
  }
  return out;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * A connector's question during an agent's tool call, as on the web: its own words, then a form to
 * fill in or a page of its own to open. The call waits for the answer; afterwards the card shows
 * what came of it.
 */
export function ConnectorInputCard({ card, projectId, threadId }: { card: Card; projectId: string; threadId: string }) {
  const { t } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const { api } = useSession();
  const [draft, setDraft] = useState(() => initialDraft(card.fields));
  const answer = useMutation({
    mutationFn: (input: { action: "accept" | "decline"; content?: Record<string, InputValue> }) => api.answerConnectorInput(projectId, threadId, card.id, input),
  });
  const done = card.answer;
  const yesNo = { yes: t("connectorInput.yes"), no: t("connectorInput.no") };
  const host = card.url ? hostOf(card.url) : "";
  const set = (key: string, value: Draft) => setDraft((d) => ({ ...d, [key]: value }));
  const [Icon, statusText, tone] = !done
    ? [Clock, t("connectorInput.waiting"), colors.accent]
    : done.expired || done.action === "cancel"
      ? [Clock, t("connectorInput.expired"), colors.warn]
      : done.action === "decline"
        ? [CircleSlash, t("connectorInput.declined"), colors.muted]
        : [CircleCheck, t("connectorInput.accepted"), colors.ok];
  const decline = (
    <Button variant="ghost" pending={answer.isPending} onPress={() => answer.mutate({ action: "decline" })}>
      {t("connectorInput.decline")}
    </Button>
  );

  return (
    <View style={styles.card} accessibilityLabel={t("connectorInput.title", { connector: card.connector })}>
      <View style={styles.head}>
        <MessageCircleQuestion size={16} color={colors.muted} />
        <Text style={styles.title} numberOfLines={1}>
          {t("connectorInput.title", { connector: card.connector })}
        </Text>
        <View style={styles.status}>
          <Icon size={14} color={tone} />
          <Text style={[styles.statusText, { color: tone }]}>{statusText}</Text>
        </View>
      </View>
      {!!done?.by && <Text style={styles.meta}>{t("connectorInput.by", { name: done.by })}</Text>}

      {!!card.message && (
        <View style={styles.quote} accessibilityHint={t("connectorInput.outside")}>
          <Text selectable style={styles.body}>
            {card.message}
          </Text>
        </View>
      )}

      {done ? (
        done.action === "accept" &&
        card.mode === "form" &&
        card.fields
          .filter((f) => done.content?.[f.key] !== undefined)
          .map((f) => (
            <View key={f.key} style={styles.answerRow}>
              <Text style={styles.answerKey}>{f.title}</Text>
              <Text selectable style={styles.answerValue}>
                {inputValueText(f, done.content?.[f.key], yesNo)}
              </Text>
            </View>
          ))
      ) : card.mode === "url" ? (
        <View style={{ gap: 8 }}>
          <Text style={styles.meta}>{t("connectorInput.linkHint", { host })}</Text>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(card.url!).catch(() => {})} style={styles.openLink}>
            <ExternalLink size={15} color={colors.onAccent} />
            <Text style={styles.openText}>{t("connectorInput.open", { host })}</Text>
          </Pressable>
          <View style={styles.actions}>
            <Button variant="ghost" pending={answer.isPending} onPress={() => answer.mutate({ action: "accept" })} style={{ flex: 1 }}>
              {t("connectorInput.done")}
            </Button>
            {decline}
          </View>
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          {card.fields.map((f) => (
            <Field key={f.key} field={f} value={draft[f.key]} onChange={(v) => set(f.key, v)} />
          ))}
          <View style={styles.actions}>
            <Button pending={answer.isPending} onPress={() => answer.mutate({ action: "accept", content: contentOf(card.fields, draft) })} style={{ flex: 1 }}>
              {t("connectorInput.send")}
            </Button>
            {decline}
          </View>
        </View>
      )}
      {answer.error && <Text style={[styles.meta, { color: colors.bad }]}>{errorMessage(answer.error, t("common.error"))}</Text>}
    </View>
  );
}

function Field({ field, value, onChange }: { field: InputField; value: Draft; onChange: (v: Draft) => void }) {
  const { t } = useI18n();
  const colors = useColors();
  const styles = useStyles();
  const label = (
    <Text style={styles.label}>
      {field.title}
      {!field.required && <Text style={styles.optional}>{`  ${t("connectorInput.optional")}`}</Text>}
    </Text>
  );
  const hint = !!field.description && <Text style={styles.meta}>{field.description}</Text>;

  if (field.type === "boolean") {
    return (
      <View style={styles.toggle}>
        <View style={{ flex: 1, gap: 2 }}>
          {label}
          {hint}
        </View>
        <Switch
          value={value === true}
          onValueChange={onChange}
          accessibilityLabel={field.title}
          trackColor={{ false: colors.edge, true: colors.accent }}
          thumbColor={colors.raised}
        />
      </View>
    );
  }

  if (field.type === "choice" || field.type === "choices") {
    const many = field.type === "choices";
    const picked = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];
    return (
      <View style={{ gap: 6 }}>
        {label}
        {hint}
        <View style={styles.chips} accessibilityRole={many ? undefined : "radiogroup"}>
          {field.options.map((o) => {
            const on = picked.includes(o.value);
            return (
              <Pressable
                key={o.value}
                accessibilityRole={many ? "checkbox" : "radio"}
                accessibilityState={many ? { checked: on } : { selected: on }}
                onPress={() => onChange(many ? (on ? picked.filter((x) => x !== o.value) : [...picked, o.value]) : o.value)}
                style={[styles.chip, on && styles.chipOn]}
              >
                <Text style={[styles.chipText, on && { color: colors.fg }]}>{o.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    );
  }

  const placeholder = field.type === "text" && field.format === "date" ? "2026-12-31" : field.type === "text" && field.format === "date-time" ? "2026-12-31 09:00" : undefined;
  const keyboard = field.type === "number" ? (field.integer ? "number-pad" : "decimal-pad") : field.type === "text" && field.format === "email" ? "email-address" : field.type === "text" && field.format === "uri" ? "url" : "default";
  return (
    <View style={{ gap: 6 }}>
      {label}
      {hint}
      <Input
        value={typeof value === "string" ? value : ""}
        onChangeText={onChange}
        placeholder={placeholder}
        keyboardType={keyboard}
        maxLength={field.type === "text" ? (field.maxLength ?? 2000) : 40}
        accessibilityLabel={field.title}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    card: { gap: 10, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.card, backgroundColor: colors.raised, padding: 14 },
    head: { flexDirection: "row", alignItems: "center", gap: 8 },
    title: { color: colors.fg, fontSize: 15, fontWeight: "600", flexShrink: 1 },
    status: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 5 },
    statusText: { fontSize: 13, fontWeight: "600" },
    meta: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    quote: { borderLeftWidth: 2, borderLeftColor: colors.edge, paddingLeft: 10 },
    body: { color: colors.body, fontSize: 14, lineHeight: 20 },
    label: { color: colors.fg, fontSize: 14, fontWeight: "500" },
    optional: { color: colors.subtle, fontWeight: "400", fontSize: 13 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 12 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.edge, backgroundColor: colors.panel, paddingHorizontal: 12, paddingVertical: 8, minHeight: 40, justifyContent: "center" },
    chipOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    chipText: { color: colors.body, fontSize: 14 },
    actions: { flexDirection: "row", alignItems: "center", gap: 8 },
    openLink: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: radius.md, backgroundColor: colors.accent, paddingVertical: 11, minHeight: 44 },
    openText: { color: colors.onAccent, fontSize: 15, fontWeight: "600" },
    answerRow: { flexDirection: "row", gap: 10 },
    answerKey: { color: colors.subtle, fontSize: 13, minWidth: 90, maxWidth: "45%" },
    answerValue: { flex: 1, color: colors.body, fontSize: 13 },
  }),
);

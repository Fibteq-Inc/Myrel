import { useT } from "@myrel/i18n/react";
import { Check, type LucideIcon } from "lucide-react-native";
import { Fragment, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { makeStyles, radius, useColors } from "../../theme";
import { errorMessage, Input } from "../ui";

export type DrawerMenuItem = { label: string; Icon?: LucideIcon; checked?: boolean; danger?: boolean; run: () => void };
export type DrawerMenuSection = { title?: string; items: DrawerMenuItem[] };

/**
 * A menu from the bottom of the home drawer. Drawn inside the drawer's own window rather than as a second
 * one: iOS shows no window over another that is still opening or closing.
 */
export function DrawerMenu({ title, sections, onClose }: { title: string; sections: DrawerMenuSection[]; onClose: () => void }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Pressable style={styles.backdrop} accessibilityRole="button" accessibilityLabel={t("common.close")} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <ScrollView bounces={false}>
          {sections.map((section, i) => (
            <Fragment key={section.title ?? i}>
              {i > 0 && <View style={styles.line} />}
              {section.title && <Text style={styles.section}>{section.title}</Text>}
              {section.items.map((item, j) => (
                <Pressable
                  key={`${j}:${item.label}`}
                  accessibilityRole="button"
                  accessibilityState={item.checked === undefined ? undefined : { selected: item.checked }}
                  onPress={() => {
                    onClose();
                    item.run();
                  }}
                  style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.hover }]}
                >
                  {item.Icon && <item.Icon size={18} color={item.danger ? colors.bad : colors.muted} />}
                  <Text style={[styles.itemText, item.danger && { color: colors.bad }]} numberOfLines={1}>
                    {item.label}
                  </Text>
                  {item.checked && <Check size={17} color={colors.accent} />}
                </Pressable>
              ))}
            </Fragment>
          ))}
        </ScrollView>
      </View>
    </View>
  );
}

/** Names a new category or renames one, in place; done from the keyboard, left unchanged by leaving the field. */
export function CategoryName({
  initial = "",
  note,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  note?: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const styles = useStyles();
  const [name, setName] = useState(initial);
  return (
    <View style={styles.form}>
      <Input
        value={name}
        onChangeText={setName}
        placeholder={t("categories.name")}
        accessibilityLabel={t("categories.name")}
        autoFocus
        selectTextOnFocus
        autoCapitalize="sentences"
        maxLength={60}
        returnKeyType="done"
        editable={!pending}
        // The keyboard stays while the server answers, so a refused name can be corrected.
        submitBehavior="submit"
        onSubmitEditing={() => {
          const next = name.trim();
          if (!next || next === initial) onCancel();
          else onSubmit(next);
        }}
        onBlur={() => !pending && name.trim() === initial && onCancel()}
      />
      {note && <Text style={styles.note}>{note}</Text>}
      {error && <Text style={styles.error}>{errorMessage(error, t("common.error"))}</Text>}
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.scrim },
    sheet: {
      maxHeight: "75%",
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.edge,
      backgroundColor: colors.panel,
      paddingHorizontal: 12,
      paddingTop: 16,
    },
    title: { color: colors.fg, fontSize: 15, fontWeight: "600", paddingHorizontal: 8, marginBottom: 6 },
    section: { color: colors.subtle, fontSize: 13, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 2 },
    line: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginHorizontal: 8, marginVertical: 6 },
    item: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 8, borderRadius: radius.sm },
    itemText: { flex: 1, color: colors.body, fontSize: 15 },
    form: { paddingHorizontal: 8, gap: 6, marginVertical: 4 },
    note: { color: colors.subtle, fontSize: 13, paddingHorizontal: 4 },
    error: { color: colors.bad, fontSize: 13 },
  }),
);

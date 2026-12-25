import type { MessageKey } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import {
  MAX_PERMISSION_RULES,
  PERMISSION_ACTIONS,
  PERMISSION_TOOLS,
  type PermissionAction,
  type PermissionRule,
  type PermissionTool,
  permissionPatternError,
} from "@myrel/protocol";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { makeStyles } from "../../theme";
import { Option, Sheet } from "../cli-picker";
import { Notice, Section, ValueRow } from "../settings-section";
import { Button, errorMessage, Input } from "../ui";
import { HowItWorks, useProjectSettings } from "./general";

type Draft = { action: PermissionAction; tool: PermissionTool; pattern: string };

/**
 * The project's permission rules for the CLIs on members' computers, as on the web's Work tab: one
 * row per rule in order; a row opens a sheet that edits, moves or removes it. Each change saves the list.
 */
export function PermissionRulesSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const styles = useStyles();
  const { settings, save } = useProjectSettings(projectId);
  // The rule being edited: its place in the list (the list's length for a new one) and its draft.
  const [open, setOpen] = useState<{ index: number; draft: Draft } | null>(null);
  if (!settings.data) return null;
  const rules: PermissionRule[] = settings.data.permissionRules;
  const label = (r: Draft) => `${t(`permissionRules.action.${r.action}` as MessageKey)} · ${t(`permissionRules.tool.${r.tool}` as MessageKey)}`;
  const saveList = (next: Draft[]) => {
    save.mutate({ permissionRules: next });
    setOpen(null);
  };
  const error = open ? permissionPatternError(open.draft.tool, open.draft.pattern.trim()) : null;
  const isNew = open ? open.index === rules.length : false;
  const move = (by: number) => {
    if (!open) return;
    const next = [...rules];
    const [rule] = next.splice(open.index, 1);
    next.splice(open.index + by, 0, rule!);
    saveList(next);
  };

  return (
    <Section title={t("permissionRules.title")} hint={t("permissionRules.description")}>
      {rules.length === 0 && <Text style={styles.empty}>{t("permissionRules.empty")}</Text>}
      {rules.map((r, i) => (
        <ValueRow key={i} label={`${i + 1}. ${label(r)}`} value={r.pattern} onPress={canManage ? () => setOpen({ index: i, draft: { ...r } }) : undefined} />
      ))}
      {canManage && rules.length < MAX_PERMISSION_RULES && (
        <ValueRow label={t("permissionRules.add")} value="" onPress={() => setOpen({ index: rules.length, draft: { action: "deny", tool: "bash", pattern: "" } })} />
      )}
      <HowItWorks texts={[t("permissionRules.how"), t("permissionRules.clis")]} />
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}

      <Sheet open={!!open} onClose={() => setOpen(null)} title={isNew ? t("permissionRules.add") : t("permissionRules.title")}>
        {open && (
          <>
            <Text style={styles.part}>{t("permissionRules.action")}</Text>
            {PERMISSION_ACTIONS.map((a) => (
              <Option
                key={a}
                kind="radio"
                checked={open.draft.action === a}
                title={t(`permissionRules.action.${a}` as MessageKey)}
                onPress={() => setOpen({ ...open, draft: { ...open.draft, action: a } })}
              />
            ))}
            <Text style={styles.part}>{t("permissionRules.tool")}</Text>
            {PERMISSION_TOOLS.map((tool) => (
              <Option
                key={tool}
                kind="radio"
                checked={open.draft.tool === tool}
                title={t(`permissionRules.tool.${tool}` as MessageKey)}
                onPress={() => setOpen({ ...open, draft: { ...open.draft, tool } })}
              />
            ))}
            <Text style={styles.part}>{t("permissionRules.pattern")}</Text>
            <Input value={open.draft.pattern} onChangeText={(pattern) => setOpen({ ...open, draft: { ...open.draft, pattern } })} style={styles.pattern} />
            <Text style={error && open.draft.pattern.trim() ? styles.bad : styles.hint}>{t(`permissionRules.hint.${open.draft.tool}` as MessageKey)}</Text>
            <View style={styles.buttons}>
              <Button
                disabled={!!error || save.isPending}
                onPress={() => {
                  const next: Draft[] = [...rules];
                  next.splice(open.index, isNew ? 0 : 1, { ...open.draft, pattern: open.draft.pattern.trim() });
                  saveList(next);
                }}
              >
                {t("settings.save")}
              </Button>
              {!isNew && (
                <>
                  {open.index > 0 && (
                    <Button variant="ghost" onPress={() => move(-1)}>
                      {t("permissionRules.up")}
                    </Button>
                  )}
                  {open.index < rules.length - 1 && (
                    <Button variant="ghost" onPress={() => move(1)}>
                      {t("permissionRules.down")}
                    </Button>
                  )}
                  <Button variant="ghost" onPress={() => saveList(rules.filter((_, j) => j !== open.index))}>
                    {t("permissionRules.remove")}
                  </Button>
                </>
              )}
            </View>
          </>
        )}
      </Sheet>
    </Section>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    empty: { color: colors.subtle, fontSize: 14, padding: 12 },
    part: { color: colors.subtle, fontSize: 13, fontWeight: "600", marginTop: 6 },
    pattern: { fontFamily: "monospace" },
    hint: { color: colors.subtle, fontSize: 12, lineHeight: 17 },
    bad: { color: colors.bad, fontSize: 12, lineHeight: 17 },
    buttons: { gap: 8, marginTop: 8 },
  }),
);

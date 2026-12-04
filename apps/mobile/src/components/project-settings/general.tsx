import type { MessageKey } from "@myrel/i18n";
import { useT } from "@myrel/i18n/react";
import { type CheckModels, DEFAULT_GOAL_BUDGET, DEFAULT_THREAD_BUDGET, ProjectColor, ProjectIcon, TaskTarget, type UpdateProjectSettingsInput } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Href, useRouter } from "expo-router";
import { Check } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Alert, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { useSession } from "../../lib/session";
import { makeStyles, projectColors, radius, useColors, useTheme } from "../../theme";
import { PROJECT_ICONS, ProjectBadge } from "../project-badge";
import { Option, Sheet } from "../cli-picker";
import { EvaluatorList } from "../evaluator-picker";
import { BudgetSetting } from "../budget-inputs";
import { runnersQueryKey, workspaceQueryKey } from "../../lib/queries";
import { Notice, Section, ValueRow } from "../settings-section";
import { Button, errorMessage, Input } from "../ui";

export const projectSettingsKey = (server: string, projectId: string) => ["project-settings", server, projectId] as const;

/** The project's settings and a save that updates them everywhere (the thread pickers read the same query). */
export function useProjectSettings(projectId: string) {
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: projectSettingsKey(server, projectId), queryFn: () => api.getProjectSettings(projectId) });
  const save = useMutation({
    mutationFn: (input: UpdateProjectSettingsInput) => api.updateProjectSettings(projectId, input),
    onSuccess: (next) => {
      queryClient.setQueryData(projectSettingsKey(server, projectId), next);
      // A new name shows in the project's header and the project list.
      return queryClient.invalidateQueries({ queryKey: ["projects", server] });
    },
  });
  return { settings, save };
}

/** Name, icon and color, as in the web's General tab. A new icon or color saves at once. */
export function GeneralSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { settings, save } = useProjectSettings(projectId);
  const [name, setName] = useState("");
  const saved = settings.data?.name ?? "";
  useEffect(() => setName(saved), [saved]);
  if (!settings.data) return null;
  const s = settings.data;
  const renamed = name.trim() !== "" && name.trim() !== s.name;

  return (
    <Section title={t("projectSettings.general")} hint={t("projectSettings.lookDescription")}>
      <View style={{ gap: 10 }}>
        <Input
          value={name}
          onChangeText={setName}
          maxLength={120}
          editable={canManage}
          accessibilityLabel={t("projectSettings.name")}
          placeholder={t("projectSettings.name")}
          autoCapitalize="sentences"
          returnKeyType="done"
          onSubmitEditing={() => renamed && save.mutate({ name: name.trim() })}
        />
        {canManage && renamed && (
          <Button onPress={() => save.mutate({ name: name.trim() })} pending={save.isPending && save.variables?.name !== undefined}>
            {t("settings.save")}
          </Button>
        )}
      </View>
      <LookPicker name={name || s.name} icon={s.icon} color={s.color} disabled={!canManage} onChange={(input) => save.mutate(input)} />
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
    </Section>
  );
}

/** Where the project's threads run their code, as in the web's Work tab: a row with the choice, a sheet to change it. */
export function WhereSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { settings, save } = useProjectSettings(projectId);
  const [open, setOpen] = useState(false);
  if (!settings.data) return null;
  const s = settings.data;
  return (
    <Section title={t("projectSettings.tasks")} hint={t("projectSettings.tasksDescription")}>
      <ValueRow
        label={t(`projectSettings.where.${s.taskTarget}` as MessageKey)}
        value={t(`projectSettings.where.${s.taskTarget}Hint` as MessageKey)}
        onPress={canManage ? () => setOpen(true) : undefined}
      />
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
      <Sheet open={open} onClose={() => setOpen(false)} title={t("projectSettings.tasks")} hint={t("projectSettings.tasksDescription")}>
        {TaskTarget.options.map((target) => (
          <Option
            key={target}
            kind="radio"
            wrap
            checked={s.taskTarget === target}
            title={t(`projectSettings.where.${target}` as MessageKey)}
            note={t(`projectSettings.where.${target}Hint` as MessageKey)}
            onPress={() => {
              if (target !== s.taskTarget) save.mutate({ taskTarget: target });
              setOpen(false);
            }}
          />
        ))}
      </Sheet>
    </Section>
  );
}

/** The visual check, code review and the CLIs that do them, and the budgets, as in the web's Checks tab. */
export function ChecksSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { settings, save } = useProjectSettings(projectId);
  if (!settings.data) return null;
  const s = settings.data;
  return (
    <>
      <Section title={t("projectSettings.checks")} hint={t("projectSettings.checksDescription")}>
        <CheckToggle
          title={t("projectSettings.visualCheck")}
          hint={t("projectSettings.visualCheckHint")}
          on={s.visualCheck}
          disabled={!canManage || save.isPending}
          onChange={(visualCheck) => save.mutate({ visualCheck })}
        />
        <CheckToggle
          title={t("projectSettings.codeReview")}
          hint={t("projectSettings.codeReviewHint")}
          on={s.codeReview}
          disabled={!canManage || save.isPending}
          onChange={(codeReview) => save.mutate({ codeReview })}
        />
        {(s.visualCheck || s.codeReview) && (
          <ProjectEvaluator projectId={projectId} value={s.checkModels} canManage={canManage} onChange={(checkModels) => save.mutate({ checkModels })} />
        )}
        <HowItWorks texts={[t("projectSettings.visualCheckDetail"), t("projectSettings.codeReviewDetail")]} />
        {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
      </Section>

      <Section title={t("budget.title")} hint={t("budget.description")}>
        <BudgetSetting
          title={t("budget.thread")}
          hint={t("budget.threadHint")}
          value={s.threadBudget}
          fallback={DEFAULT_THREAD_BUDGET}
          disabled={!canManage || save.isPending}
          pending={save.isPending && save.variables?.threadBudget !== undefined}
          onSave={(threadBudget) => save.mutate({ threadBudget })}
        />
        <BudgetSetting
          title={t("budget.goal")}
          hint={t("budget.goalHint")}
          value={s.goalBudget}
          fallback={DEFAULT_GOAL_BUDGET}
          disabled={!canManage || save.isPending}
          pending={save.isPending && save.variables?.goalBudget !== undefined}
          onSave={(goalBudget) => save.mutate({ goalBudget })}
        />
        <HowItWorks texts={[t("budget.detail")]} />
      </Section>
    </>
  );
}

/** "How does it work?": the longer explanation, shown when tapped. */
export function HowItWorks({ texts }: { texts: string[] }) {
  const t = useT();
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} hitSlop={8}>
        <Text style={styles.more}>{t("projectSettings.howItWorks")}</Text>
      </Pressable>
      {open && texts.map((text) => <Text key={text} style={styles.label}>{text}</Text>)}
    </View>
  );
}

/**
 * Whether the project's threads work in their own worktree on a computer (the default) or in the
 * project's folder itself (ProjectSettings.worktrees), and there one at a time or side by side
 * (ProjectSettings.folderQueue), as on the web's Work tab. A change saves.
 */
export function WorktreeSettings({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const { api, server } = useSession();
  const { settings, save } = useProjectSettings(projectId);
  // The project's computer, when it is the viewer's own: an older runner there cannot work in the folder itself.
  const { data: workspace } = useQuery({ queryKey: workspaceQueryKey(server, projectId), queryFn: () => api.getWorkspace(projectId) });
  const { data: runners } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners(), enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  if (!settings.data) return null;
  const on = save.isPending && save.variables.worktrees !== undefined ? save.variables.worktrees : settings.data.worktrees;
  const queue = save.isPending && save.variables.folderQueue !== undefined ? save.variables.folderQueue : settings.data.folderQueue;
  return (
    <Section title={t("projectFolders.copies")}>
      <View style={styles.toggle}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.toggleTitle}>{t("projectFolders.worktrees")}</Text>
          <Text style={styles.label}>{t(on ? "projectFolders.worktreesOn" : "projectFolders.worktreesOff")}</Text>
        </View>
        <Switch
          value={on}
          disabled={!canManage || save.isPending}
          onValueChange={(worktrees) => save.mutate({ worktrees })}
          accessibilityLabel={t("projectFolders.worktrees")}
          trackColor={{ false: colors.edge, true: colors.accent }}
          thumbColor={colors.raised}
        />
      </View>
      {!on && (
        <View style={styles.toggle}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.toggleTitle}>{t("projectFolders.folderQueue")}</Text>
            <Text style={styles.label}>{t(queue ? "projectFolders.folderQueueOn" : "projectFolders.folderQueueOff")}</Text>
          </View>
          <Switch
            value={queue}
            disabled={!canManage || save.isPending}
            onValueChange={(folderQueue) => save.mutate({ folderQueue })}
            accessibilityLabel={t("projectFolders.folderQueue")}
            trackColor={{ false: colors.edge, true: colors.accent }}
            thumbColor={colors.raised}
          />
        </View>
      )}
      {!on && computer && !computer.features.includes("shared-folder") && (
        <Notice>{t("projectFolders.worktreesUpdate", { computer: computer.name, command: "npx myrel-runner@latest update" })}</Notice>
      )}
      {save.error && <Notice tone="bad">{errorMessage(save.error, t("common.error"))}</Notice>}
    </Section>
  );
}

/** The CLIs that may judge the project's visual checks, from its folder's computer (which only its owner's list has). */
function ProjectEvaluator({
  projectId,
  value,
  canManage,
  onChange,
}: {
  projectId: string;
  value: CheckModels;
  canManage: boolean;
  onChange: (next: CheckModels) => void;
}) {
  const t = useT();
  const styles = useStyles();
  const { api, server } = useSession();
  const { data: workspace } = useQuery({ queryKey: workspaceQueryKey(server, projectId), queryFn: () => api.getWorkspace(projectId) });
  const { data: runners } = useQuery({ queryKey: runnersQueryKey(server), queryFn: () => api.listRunners(), enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  return (
    <>
      <Text style={styles.toggleTitle}>{t("evaluator.title")}</Text>
      <Text style={styles.label}>{t("evaluator.projectHint")}</Text>
      <EvaluatorList clis={computer?.clis ?? []} value={value} onChange={onChange} disabled={!canManage} />
    </>
  );
}

/** A check's switch (ProjectSettings.visualCheck, codeReview), with what it does; a change saves. */
function CheckToggle({
  title,
  hint,
  on,
  disabled,
  onChange,
}: {
  title: string;
  hint: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.toggle}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.toggleTitle}>{title}</Text>
        <Text style={styles.label}>{hint}</Text>
      </View>
      <Switch
        value={on}
        disabled={disabled}
        onValueChange={onChange}
        accessibilityLabel={title}
        trackColor={{ false: colors.edge, true: colors.accent }}
        thumbColor={colors.raised}
      />
    </View>
  );
}

/** The project's icon and color, with the badge as it will look; each pick saves. */
function LookPicker({
  name,
  icon,
  color,
  disabled,
  onChange,
}: {
  name: string;
  icon: ProjectIcon | null;
  color: ProjectColor | null;
  disabled: boolean;
  onChange: (input: { icon?: ProjectIcon | null; color?: ProjectColor | null }) => void;
}) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const palette = projectColors[useTheme()];
  const tint = palette[color ?? "indigo"] ?? palette.indigo;
  return (
    <View style={{ gap: 14 }}>
      <View style={{ alignItems: "center", paddingVertical: 4 }}>
        <ProjectBadge name={name} icon={icon} color={color} size={56} />
      </View>
      <Text style={styles.label}>{t("projectSettings.color")}</Text>
      <View style={styles.grid}>
        {[null, ...ProjectColor.options].map((c) => {
          const on = color === c;
          const swatch = palette[c ?? "indigo"] ?? palette.indigo;
          return (
            <Pressable
              key={c ?? "default"}
              accessibilityRole="radio"
              accessibilityLabel={c ? t(`projectColor.${c}`) : t("projectSettings.colorDefault")}
              accessibilityState={{ checked: on, disabled }}
              disabled={disabled}
              onPress={() => !on && onChange({ color: c })}
              style={[styles.option, on && styles.optionOn]}
            >
              <View style={[styles.swatch, { backgroundColor: swatch.mark }]}>
                {on && <Check size={14} strokeWidth={3} color={swatch.soft} />}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.label}>{t("projectSettings.icon")}</Text>
      <View style={styles.grid}>
        {[null, ...ProjectIcon.options].map((i) => {
          const on = icon === i;
          const Icon = i ? PROJECT_ICONS[i] : null;
          return (
            <Pressable
              key={i ?? "letter"}
              accessibilityRole="radio"
              accessibilityLabel={i ? t(`projectIcon.${i}`) : t("projectSettings.iconLetter")}
              accessibilityState={{ checked: on, disabled }}
              disabled={disabled}
              onPress={() => !on && onChange({ icon: i })}
              style={[styles.option, on && styles.optionOn]}
            >
              {Icon ? (
                <Icon size={18} color={on ? tint.mark : colors.muted} />
              ) : (
                <Text style={[styles.letter, { color: on ? tint.mark : colors.muted }]}>{name.trim()[0]?.toLocaleUpperCase() ?? "?"}</Text>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Owners only: deletes the project for everyone after typing its name, as on the web. */
export function DeleteProject({ projectId, name }: { projectId: string; name: string }) {
  const t = useT();
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const { api, server } = useSession();
  const queryClient = useQueryClient();
  const members = useQuery({ queryKey: ["projects", server, projectId, "members"], queryFn: () => api.listMembers(projectId) });
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.deleteProject(projectId),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["projects", server, projectId] });
      await queryClient.invalidateQueries({ queryKey: ["projects", server] });
      router.dismissTo("/" as Href);
    },
  });

  return (
    <Section title={t("deleteProject.title")} hint={t("deleteProject.description")}>
      {confirming ? (
        <View style={{ gap: 10 }}>
          <Text style={styles.danger}>{t("deleteProject.confirmTitle", { name })}</Text>
          <Text style={styles.label}>{t("deleteProject.confirmBody", { count: Math.max(1, members.data?.length ?? 1) })}</Text>
          <Input value={typed} onChangeText={setTyped} placeholder={t("deleteProject.typeName", { name })} accessibilityLabel={t("deleteProject.typeName", { name })} />
          {remove.error && <Notice tone="bad">{errorMessage(remove.error, t("common.error"))}</Notice>}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button
              variant="ghost"
              style={{ flex: 1 }}
              onPress={() => {
                setConfirming(false);
                setTyped("");
                remove.reset();
              }}
            >
              {t("deleteProject.cancel")}
            </Button>
            <Button
              style={{ flex: 1, backgroundColor: colors.bad }}
              disabled={typed.trim() !== name.trim()}
              pending={remove.isPending}
              onPress={() =>
                Alert.alert(t("deleteProject.confirmTitle", { name }), t("deleteProject.description"), [
                  { text: t("deleteProject.cancel"), style: "cancel" },
                  { text: t("deleteProject.confirm"), style: "destructive", onPress: () => remove.mutate() },
                ])
              }
            >
              {t("deleteProject.confirm")}
            </Button>
          </View>
        </View>
      ) : (
        <Pressable accessibilityRole="button" onPress={() => setConfirming(true)} style={styles.deleteRow}>
          <Text style={[styles.danger, { fontWeight: "600" }]}>{t("deleteProject.button")}</Text>
        </Pressable>
      )}
    </Section>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    label: { color: colors.subtle, fontSize: 13, lineHeight: 18 },
    toggle: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 },
    toggleTitle: { color: colors.fg, fontSize: 15, fontWeight: "500" },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    option: {
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: "transparent",
    },
    optionOn: { borderColor: colors.edge, backgroundColor: colors.hover },
    swatch: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    letter: { fontSize: 15, fontWeight: "600" },
    danger: { color: colors.bad, fontSize: 15 },
    deleteRow: { paddingVertical: 8 },
    more: { color: colors.accent, fontSize: 14 },
  }),
);

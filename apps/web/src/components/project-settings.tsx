import { useT } from "@myrel/i18n/react";
import {
  type CliId,
  cliLogins,
  type CheckModels,
  type CliModelDefault,
  type CliModelDefaults,
  type CloudCli,
  DEFAULT_GOAL_BUDGET,
  DEFAULT_THREAD_BUDGET,
  effortsFor,
  type InviteRole,
  type ProjectRole,
  type ProjectSettings as Settings,
  type ProjectWorkspace,
  type ProviderId,
  REVIEW_CLIS,
  type Runner,
  type RunnerCli,
  type TaskTarget,
  type UpdateProjectSettingsInput,
  type UsageBudget,
} from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { Ban, Folder, ListChecks, Plug, Settings2, Sparkles, Users, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { CloudNetworkField } from "./cloud-network";
import { Connectors } from "./connectors";
import { PermissionRulesSection } from "./permission-rules";
import { PersonalInProject } from "./personal-in-project";
import { Skills } from "./skills";
import { SshHosts } from "./ssh-hosts";
import { GithubRepos } from "./github-repos";
import { useBlockMember } from "./moderation";
import { ProjectFolders } from "./project-folders";
import { ProjectLookPicker } from "./project-badge";
import { MoveToOrg, OrgManagedNotice } from "./org-settings";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { Switch } from "./ui/controls";
import { EvaluatorPicker } from "./evaluator-picker";
import { BudgetInputs } from "./budget-inputs";
import { type CoordinatorDraft, CoordinatorSection, coordinatorChange, coordinatorDraft, ModeChoice } from "./coordinator-settings";
import { type UpkeepDraft, UpkeepSection, upkeepChange, upkeepDraft, upkeepSummary } from "./upkeep-settings";
import { Badge, Field, HowItWorks, List, Notice, Row, Section, Select } from "./settings";
import {
  api,
  keysQuery,
  membersQuery,
  projectInvitesQuery,
  projectQuery,
  projectSettingsQuery,
  projectsQuery,
  providersQuery,
  runnersQuery,
  workspaceQuery,
  workspacesQuery,
} from "../lib/api";
import { cliName, effortName } from "./chat/cli-picker";
import { Button, errorMessage, GhostButton, IconButton, initials, Input } from "../lib/ui";
import { useConfirm } from "./ui/confirm";

export const roleKey = (role: ProjectRole) => `role.${role}` as const;

export const PROJECT_SETTINGS_TABS = ["general", "work", "model", "checks", "tools", "members"] as const;
export type ProjectSettingsTab = (typeof PROJECT_SETTINGS_TABS)[number];

/** Tabs that were merged into others, so older links (`?tab=github`, the mobile app's) still land right. */
const FORMER_TABS: Record<string, ProjectSettingsTab> = {
  folders: "work",
  github: "tools",
  connectors: "tools",
  ssh: "tools",
  skills: "tools",
};

/** The tab a `?tab=` or `?settings=` value names, today's or a former one; undefined for anything else. */
export function projectSettingsTab(value: unknown): ProjectSettingsTab | undefined {
  if (typeof value !== "string") return undefined;
  if ((PROJECT_SETTINGS_TABS as readonly string[]).includes(value)) return value as ProjectSettingsTab;
  return FORMER_TABS[value];
}

/**
 * Everything about one project, in six tabs, each answering one question: what the project is
 * (general), where its threads work (work: where tasks run, folders, working copies), with which
 * models (model: coordinator, threads on the computer, server and cloud), how their work is checked
 * and how much it may spend (checks), what agents can use (tools: GitHub, connectors, skills, SSH)
 * and who is in it (members). Drawn in the project's settings dialog. A change saves as it is made;
 * only text fields wait for a Save button.
 */
export function ProjectSettings({
  projectId,
  github,
  connectorId,
  connectorResult,
  initialTab = "general",
}: {
  projectId: string;
  github?: string;
  /** `?connector=` and `?result=` after a connector's OAuth sign-in. */
  connectorId?: string;
  connectorResult?: string;
  /** The tab to open on when no sign-in round trip picks one. */
  initialTab?: ProjectSettingsTab;
}) {
  const t = useT();
  const { data: project } = useSuspenseQuery(projectQuery(projectId));
  const canManage = project.role === "owner" || project.role === "admin";
  // Coming back from a GitHub or connector sign-in opens the tab that started it.
  const [tab, setTab] = useState<ProjectSettingsTab>(github || connectorId || connectorResult ? "tools" : initialTab);

  const tabs: { id: ProjectSettingsTab; label: string; icon: ReactNode }[] = [
    { id: "general", label: t("projectSettings.tab.general"), icon: <Settings2 size={15} /> },
    { id: "work", label: t("projectSettings.tab.work"), icon: <Folder size={15} /> },
    { id: "model", label: t("projectSettings.tab.model"), icon: <Sparkles size={15} /> },
    { id: "checks", label: t("projectSettings.tab.checks"), icon: <ListChecks size={15} /> },
    { id: "tools", label: t("projectSettings.tab.tools"), icon: <Plug size={15} /> },
    { id: "members", label: t("projectSettings.tab.members"), icon: <Users size={15} /> },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <TabList tabs={tabs} tab={tab} onChange={setTab} />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
        <div role="tabpanel" id={`project-settings-${tab}`} aria-labelledby={`project-settings-tab-${tab}`} className="space-y-10">
          {!canManage && <p className="text-[13px] text-subtle">{t("projectSettings.readOnly")}</p>}
          {tab === "general" && (
            <>
              <GeneralTab projectId={projectId} canManage={canManage} />
              {project.role === "owner" && !project.organizationId && <MoveToOrg project={project} />}
              {project.role === "owner" && <DangerZone projectId={projectId} name={project.name} />}
            </>
          )}
          {tab === "work" && (
            <>
              <ProjectFolders project={project} canManage={canManage} />
              <WorktreeSetting projectId={projectId} canManage={canManage} />
              <PermissionRulesSetting projectId={projectId} canManage={canManage} />
            </>
          )}
          {tab === "model" && <ModelForm projectId={projectId} canManage={canManage} />}
          {tab === "checks" && (
            <>
              <ChecksSetting projectId={projectId} canManage={canManage} />
              <BudgetSetting projectId={projectId} canManage={canManage} />
            </>
          )}
          {tab === "tools" && (
            <>
              <GithubRepos projectId={projectId} canManage={canManage} githubResult={github} />
              <div className="space-y-4">
                <Connectors projectId={projectId} canManage={canManage} result={connectorResult} connectorId={connectorId} />
                <PersonalInProject projectId={projectId} kind="connectors" />
              </div>
              <div className="space-y-4">
                <Skills projectId={projectId} canManage={canManage} />
                <PersonalInProject projectId={projectId} kind="skills" />
              </div>
              <SshHosts projectId={projectId} canManage={canManage} />
            </>
          )}
          {tab === "members" && <Members projectId={projectId} myRole={project.role} organizationId={project.organizationId ?? null} />}
        </div>
      </div>
    </div>
  );
}

/** The project settings' tabs: a side column in the dialog, a strip across the top on phones. */
function TabList({
  tabs,
  tab,
  onChange,
}: {
  tabs: { id: ProjectSettingsTab; label: string; icon: ReactNode }[];
  tab: ProjectSettingsTab;
  onChange: (tab: ProjectSettingsTab) => void;
}) {
  const t = useT();
  // Arrow keys move between tabs, as in any tab list.
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    if (!keys.includes(e.key) && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = tabs.findIndex((x) => x.id === tab);
    const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (back ? -1 : 1) + tabs.length) % tabs.length;
    onChange(tabs[next]!.id);
    e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label={t("projectSettings.sections")}
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className="flex flex-none gap-1 overflow-x-auto border-b border-line px-3 py-2 sm:w-48 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r sm:px-2 sm:py-4"
    >
      {tabs.map((x) => {
        const active = x.id === tab;
        return (
          <button
            key={x.id}
            type="button"
            role="tab"
            id={`project-settings-tab-${x.id}`}
            aria-selected={active}
            aria-controls={`project-settings-${x.id}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(x.id)}
            className={`flex flex-none items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] ${
              active ? "bg-hover text-fg" : "text-muted hover:bg-hover hover:text-fg"
            }`}
          >
            <span className={active ? "text-fg" : "text-subtle"}>{x.icon}</span>
            {x.label}
          </button>
        );
      })}
    </div>
  );
}

/** The settings with what a save is changing already in them, so a switch moves at once. */
function withChange(settings: Settings, input: UpdateProjectSettingsInput): Settings {
  const { coordinator: _coordinator, upkeep: _upkeep, cliModels, ...rest } = input;
  const next = { ...settings } as Record<string, unknown>;
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) next[key] = value;
  if (cliModels) next.cliModels = { ...settings.cliModels, ...cliModels };
  return next as Settings;
}

/**
 * Saves some of the project's settings. The change shows at once and stays unless the server refuses
 * it; renaming or a new icon or color also refreshes the project lists.
 */
function useSaveSettings(projectId: string) {
  const queryClient = useQueryClient();
  const key = projectSettingsQuery(projectId).queryKey;
  return useMutation({
    mutationFn: (input: UpdateProjectSettingsInput) => api.updateProjectSettings(projectId, input),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, (old) => old && withChange(old, input));
    },
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
    onSuccess: (s, input) => {
      queryClient.setQueryData(key, s);
      if (input.name === undefined && input.icon === undefined && input.color === undefined) return;
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQuery(projectId).queryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }),
      ]);
    },
  });
}

/** What became of the last change: "Saved" for a moment, or why it was not. */
function SaveState({ save }: { save: ReturnType<typeof useSaveSettings> }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!save.isSuccess) return;
    setShown(true);
    const timer = setTimeout(() => setShown(false), 2000);
    return () => clearTimeout(timer);
  }, [save.isSuccess, save.submittedAt]);
  if (save.error) return <Notice>{errorMessage(save.error, t)}</Notice>;
  return (
    <p aria-live="polite" className="h-4 text-xs text-ok">
      {shown && !save.isPending ? t("settings.saved") : ""}
    </p>
  );
}

/** A setting with a switch: its name, one line about it, and the switch. */
function SwitchRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium">{label}</span>
        <span className="mt-0.5 block text-xs text-subtle">{hint}</span>
      </span>
      <Switch checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/**
 * One line of a list that says what a setting is and what it is set to, opened to change it
 * (the CLI defaults, the evaluators, the server and cloud).
 */
function SummaryRow({
  id,
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: ReactNode;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover"
      >
        {/* On a phone the summary goes under the name, so it is not cut to a few letters. */}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          <span className="min-w-0 shrink-0 text-[13px] font-medium text-fg sm:w-36">{label}</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{summary}</span>
        </span>
        <span className="shrink-0 text-xs text-accent">{open ? t("projectSettings.cliClose") : t("projectSettings.cliChange")}</span>
      </button>
      {open && (
        <div id={id} className="space-y-3 border-t border-line bg-panel px-4 py-4">
          {children}
        </div>
      )}
    </li>
  );
}

/** Name, icon and color. The name waits for Save; a new icon or color saves at once. */
function GeneralTab({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const [name, setName] = useState(settings.name);
  useEffect(() => setName(settings.name), [settings.name]);
  const save = useSaveSettings(projectId);
  const renamed = !!name.trim() && name.trim() !== settings.name;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (renamed) save.mutate({ name: name.trim() });
  }

  return (
    <Section title={t("projectSettings.general")}>
      <form onSubmit={onSubmit} className="flex gap-2">
        <Input
          aria-label={t("projectSettings.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          required
          disabled={!canManage}
          className="flex-1"
        />
        {canManage && renamed && (
          <Button type="submit" disabled={save.isPending}>
            {t("settings.save")}
          </Button>
        )}
      </form>
      <ProjectLookPicker
        name={name || settings.name}
        icon={settings.icon}
        color={settings.color}
        onIcon={(icon) => save.mutate({ icon })}
        onColor={(color) => save.mutate({ color })}
        disabled={!canManage}
      />
      <p className="text-xs text-subtle">{t("projectSettings.lookDescription")}</p>
      <SaveState save={save} />
    </Section>
  );
}

const TASK_TARGETS: TaskTarget[] = ["auto", "local", "cloud"];

/**
 * Whether the project's threads work in their own worktree on a computer (the default) or in the
 * project's folder itself (ProjectSettings.worktrees), and there one at a time or side by side
 * (ProjectSettings.folderQueue).
 */
/** The project's permission rules for the CLIs on members' computers. */
function PermissionRulesSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const save = useSaveSettings(projectId);
  return (
    <PermissionRulesSection
      rules={settings.permissionRules}
      canManage={canManage}
      saving={save.isPending}
      onSave={(permissionRules) => save.mutate({ permissionRules })}
      status={<SaveState save={save} />}
    />
  );
}

function WorktreeSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const save = useSaveSettings(projectId);
  // The project's computer, when it is the viewer's own: an older runner there cannot work in the folder itself.
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  const on = settings.worktrees;
  return (
    <Section title={t("projectFolders.copies")}>
      <SwitchRow
        label={t("projectFolders.worktrees")}
        hint={t(on ? "projectFolders.worktreesOn" : "projectFolders.worktreesOff")}
        checked={on}
        disabled={!canManage}
        onChange={(worktrees) => save.mutate({ worktrees })}
      />
      {!on && (
        <SwitchRow
          label={t("projectFolders.folderQueue")}
          hint={t(settings.folderQueue ? "projectFolders.folderQueueOn" : "projectFolders.folderQueueOff")}
          checked={settings.folderQueue}
          disabled={!canManage}
          onChange={(folderQueue) => save.mutate({ folderQueue })}
        />
      )}
      {!on && computer && !computer.features.includes("shared-folder") && (
        <Notice>{t("projectFolders.worktreesUpdate", { computer: computer.name, command: "npx myrel-runner@latest update" })}</Notice>
      )}
      <SaveState save={save} />
    </Section>
  );
}

/**
 * The visual check and automatic code review, and the CLIs that do them (one line, opened to change
 * it). The long explanation of each sits under "How does it work?".
 */
function ChecksSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const save = useSaveSettings(projectId);
  const [open, setOpen] = useState(false);
  // The CLIs of the project's computer, which only its owner's list has.
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  const picked = Object.keys(settings.checkModels) as CliId[];
  return (
    <Section title={t("projectSettings.checks")} description={t("projectSettings.checksDescription")}>
      <SwitchRow
        label={t("projectSettings.visualCheck")}
        hint={t("projectSettings.visualCheckHint")}
        checked={settings.visualCheck}
        disabled={!canManage}
        onChange={(visualCheck) => save.mutate({ visualCheck })}
      />
      <SwitchRow
        label={t("projectSettings.codeReview")}
        hint={t("projectSettings.codeReviewHint")}
        checked={settings.codeReview}
        disabled={!canManage}
        onChange={(codeReview) => save.mutate({ codeReview })}
      />
      {(settings.visualCheck || settings.codeReview) && (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          <SummaryRow
            id="project-evaluators"
            label={t("evaluator.title")}
            summary={picked.length ? picked.map(cliName).join(", ") : t("evaluator.auto")}
            open={open}
            onToggle={() => setOpen(!open)}
          >
            <p className="text-xs text-subtle">{t("evaluator.projectHint")}</p>
            <EvaluatorPicker
              clis={computer?.clis ?? []}
              value={settings.checkModels}
              onChange={(checkModels: CheckModels) => save.mutate({ checkModels })}
              disabled={!canManage}
            />
          </SummaryRow>
        </ul>
      )}
      <HowItWorks>
        <p>{t("projectSettings.visualCheckDetail")}</p>
        <p>{t("projectSettings.codeReviewDetail")}</p>
      </HowItWorks>
      <SaveState save={save} />
    </Section>
  );
}

/** The thread and goal budgets: a switch each (off by default), and its two limits while it is on. */
function BudgetSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const save = useSaveSettings(projectId);
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  return (
    <Section title={t("budget.title")} description={t("budget.description")}>
      <BudgetSwitch
        label={t("budget.thread")}
        hint={t("budget.threadHint")}
        value={settings.threadBudget}
        fallback={DEFAULT_THREAD_BUDGET}
        onSave={(threadBudget) => save.mutate({ threadBudget })}
        disabled={!canManage}
      />
      <BudgetSwitch
        label={t("budget.goal")}
        hint={t("budget.goalHint")}
        value={settings.goalBudget}
        fallback={DEFAULT_GOAL_BUDGET}
        onSave={(goalBudget) => save.mutate({ goalBudget })}
        disabled={!canManage}
      />
      <SwitchRow
        label={t("projectSettings.resumeAfterLimit")}
        hint={t("projectSettings.resumeAfterLimitHint")}
        checked={settings.resumeAfterLimit}
        disabled={!canManage}
        onChange={(resumeAfterLimit) => save.mutate({ resumeAfterLimit })}
      />
      <HowItWorks>
        <p>{t("budget.detail")}</p>
      </HowItWorks>
      <SaveState save={save} />
    </Section>
  );
}

/** One budget: its switch saves at once, its limits a moment after typing stops. */
function BudgetSwitch(props: {
  label: string;
  hint: string;
  value: UsageBudget | null;
  fallback: UsageBudget;
  onSave: (budget: UsageBudget | null) => void;
  disabled: boolean;
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const on = props.value !== null;
  return (
    <div className="space-y-3">
      <SwitchRow
        label={props.label}
        hint={props.hint}
        checked={on}
        disabled={props.disabled}
        onChange={(checked) => {
          clearTimeout(timer.current);
          props.onSave(checked ? props.fallback : null);
        }}
      />
      {on && (
        <BudgetInputs
          value={props.value}
          disabled={props.disabled}
          onChange={(budget) => {
            clearTimeout(timer.current);
            timer.current = setTimeout(() => props.onSave(budget), 800);
          }}
        />
      )}
    </div>
  );
}

/**
 * The Models tab, by who works where: the coordinator (on the server or on your computer), the
 * threads on the project's computer (a default per CLI) and the server and cloud (provider and key,
 * the coordinator's model and the cloud's CLI, a line each, opened to change it). A choice saves as
 * it is made; the model's name waits for Save.
 */
function ModelForm({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const { data: providers } = useQuery(providersQuery);
  const { data: keys = [] } = useQuery(keysQuery);
  const save = useSaveSettings(projectId);
  const { data: runners = [] } = useQuery(runnersQuery);
  const [open, setOpen] = useState<"provider" | "model" | "coordinator" | "upkeep" | null>(null);
  const toggle = (row: "provider" | "model" | "coordinator" | "upkeep") => setOpen(open === row ? null : row);

  const [model, setModel] = useState(settings.model ?? "");
  useEffect(() => setModel(settings.model ?? ""), [settings.model]);
  // The coordinator's choice is kept here while it is not complete (a computer picked, no CLI yet).
  const savedCoordinator = JSON.stringify(settings.coordinator);
  const [coordinator, setCoordinator] = useState<CoordinatorDraft>(coordinatorDraft(settings.coordinator));
  // Reset only when the saved choice itself changes, not on every refetch of the settings.
  useEffect(() => setCoordinator(coordinatorDraft(settings.coordinator)), [savedCoordinator]);
  // Memory upkeep's choice, kept the same way.
  const savedUpkeep = JSON.stringify(settings.upkeep);
  const [upkeep, setUpkeep] = useState<UpkeepDraft>(upkeepDraft(settings.upkeep));
  useEffect(() => setUpkeep(upkeepDraft(settings.upkeep)), [savedUpkeep]);

  const provider = settings.provider ?? "";
  const keyId = settings.keyId ?? "";
  const effectiveProvider = provider || providers?.serverDefault;
  const providerInfo = providers?.providers.find((p) => p.id === effectiveProvider);
  // A key you cannot see (someone else's) stays selected but is shown as such.
  const usableKeys = keys.filter((k) => k.provider === effectiveProvider);
  const foreignKey = keyId && !keys.some((k) => k.id === keyId);
  const noKey = !keyId && providerInfo && !providerInfo.serverKey;
  // On the server's own provider a cloud turn takes the server's cloud model (RUNNER_MODEL), not this one.
  const onServerProvider = !!providers && effectiveProvider === providers.serverDefault;
  // Fireworks ids are paths ("accounts/fireworks/models/…"): lines name the model by its last part.
  const shortModel = (id: string) => id.split("/").pop() ?? id;
  const modelName = settings.model?.trim() ? shortModel(settings.model) : providerInfo ? t("projectSettings.defaultModel", { model: shortModel(providerInfo.defaultModel) }) : "";
  const serverModel = providerInfo ? `${providerInfo.name} · ${shortModel(settings.model?.trim() || providerInfo.defaultModel)}` : "";
  // What a cloud turn really runs with: the server's cloud model on its own provider, else the project's.
  const cloudModel = !providers ? "" : onServerProvider ? t("projectSettings.cloudServerModel") : serverModel;
  const keyName = keyId
    ? foreignKey
      ? t("projectSettings.foreignKey")
      : (keys.find((k) => k.id === keyId)?.label ?? "")
    : providerInfo?.serverKey
      ? t("projectSettings.serverKey")
      : t("projectSettings.noKey");
  const saved = settings.coordinator;
  const coordinatorSummary =
    saved.mode === "cli"
      ? [t("coordinator.modeCli"), cliName(saved.cli), saved.computer].filter(Boolean).join(" · ")
      : [t("coordinator.modeModel"), serverModel].filter(Boolean).join(" · ");

  function onCoordinator(next: CoordinatorDraft) {
    setCoordinator(next);
    const change = coordinatorChange(settings.coordinator, next);
    if (change) save.mutate({ coordinator: change });
  }

  function onUpkeep(next: UpkeepDraft) {
    setUpkeep(next);
    const change = upkeepChange(settings.upkeep, next);
    if (change) save.mutate({ upkeep: change });
  }
  // A model's name from the CLI's own list, on the viewer's computers; else its id.
  const cliModelName = (cli: CliId, id: string) =>
    runners.flatMap((r) => r.clis).find((c) => c.id === cli)?.models?.find((m) => m.id === id)?.name ?? id;

  function onModel(e?: FormEvent) {
    e?.preventDefault();
    if ((model.trim() || null) !== (settings.model ?? null)) save.mutate({ model: model.trim() || null });
  }

  return (
    <div className="space-y-10">
      <ThreadsCard projectId={projectId} canManage={canManage} save={save} cloudModel={cloudModel} cloudModelHint={onServerProvider ? "server" : "own"} />

      <Section title={t("coordinator.title")} description={t("coordinator.description")}>
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          <SummaryRow
            id="project-coordinator"
            label={t("coordinator.title")}
            summary={coordinatorSummary}
            open={open === "coordinator"}
            onToggle={() => toggle("coordinator")}
          >
            <CoordinatorSection
              bare
              projectId={projectId}
              saved={settings.coordinator}
              value={coordinator}
              onChange={onCoordinator}
              disabled={!canManage}
              serverModel={serverModel}
            />
          </SummaryRow>
        </ul>
      </Section>

      <Section title={t("upkeep.title")} description={t("upkeep.description")}>
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          <SummaryRow
            id="project-upkeep"
            label={t("upkeep.title")}
            summary={upkeepSummary(settings.upkeep, t, { cloudModel, modelName: cliModelName })}
            open={open === "upkeep"}
            onToggle={() => toggle("upkeep")}
          >
            <UpkeepSection projectId={projectId} saved={settings.upkeep} value={upkeep} onChange={onUpkeep} disabled={!canManage} cloudModel={cloudModel} />
          </SummaryRow>
        </ul>
      </Section>

      <details className="group" open={noKey || undefined}>
        <summary className="cursor-pointer text-[13px] font-medium text-accent">{t("projectSettings.advanced")}</summary>
        <div className="mt-6 space-y-10">
          <Section
            title={t("projectSettings.server")}
            description={
              settings.coordinator.mode === "cli" ? `${t("projectSettings.serverDescription")} ${t("coordinator.modelFallback")}` : t("projectSettings.serverDescription")
            }
          >
            <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
              <SummaryRow
                id="project-provider"
                label={t("projectSettings.providerAndKey")}
                summary={[providerInfo?.name, keyName].filter(Boolean).join(" · ")}
                open={open === "provider"}
                onToggle={() => toggle("provider")}
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("projectSettings.provider")}>
                    <Select
                      value={provider}
                      disabled={!canManage}
                      onChange={(e) => save.mutate({ provider: (e.target.value as ProviderId) || null, keyId: null, model: null })}
                    >
                      <option value="">
                        {providers
                          ? t("projectSettings.serverDefaultNamed", {
                              name: providers.providers.find((p) => p.id === providers.serverDefault)?.name ?? "",
                            })
                          : t("projectSettings.serverDefault")}
                      </option>
                      {providers?.providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("projectSettings.key")}>
                    <Select value={keyId} onChange={(e) => save.mutate({ keyId: e.target.value || null })} disabled={!canManage}>
                      <option value="">{providerInfo?.serverKey ? t("projectSettings.serverKey") : t("projectSettings.noKey")}</option>
                      {foreignKey && <option value={keyId}>{t("projectSettings.foreignKey")}</option>}
                      {usableKeys.map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.label} {k.hint} {k.scope === "instance" ? t("projectSettings.shared") : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <p className="text-xs text-subtle">
                  {t("projectSettings.keyHintBefore")}{" "}
                  <Link to="/settings/keys" className="text-accent hover:underline">
                    {t("settings.keys")}
                  </Link>
                  {t("projectSettings.keyHintAfter")}
                </p>
              </SummaryRow>
              <SummaryRow
                id="project-model"
                label={t("projectSettings.coordinatorModel")}
                summary={modelName}
                open={open === "model"}
                onToggle={() => toggle("model")}
              >
                <form onSubmit={onModel} className="flex gap-2">
                  <Input
                    aria-label={t("projectSettings.coordinatorModel")}
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder={providerInfo?.defaultModel ?? t("projectSettings.modelPlaceholder")}
                    spellCheck={false}
                    disabled={!canManage}
                    className="flex-1"
                  />
                  {canManage && (model.trim() || null) !== (settings.model ?? null) && (
                    <Button type="submit" disabled={save.isPending}>
                      {t("settings.save")}
                    </Button>
                  )}
                </form>
                {providerInfo && (
                  <p className="text-xs text-subtle">
                    {t(onServerProvider ? "projectSettings.coordinatorModelServer" : "projectSettings.coordinatorModelOwn")}
                  </p>
                )}
              </SummaryRow>
            </ul>
          </Section>
          <OtherCliModels projectId={projectId} value={settings.cliModels} onChange={(cli, next) => save.mutate({ cliModels: { [cli]: next } })} disabled={!canManage} />
        </div>
      </details>
      {noKey && <Notice>{t("projectSettings.missingKey", { provider: providerInfo.name })}</Notice>}
      <SaveState save={save} />
    </div>
  );
}

type ListingCli = RunnerCli & { models: NonNullable<RunnerCli["models"]> };

const hasModels = (c: RunnerCli): c is ListingCli => !!c.models?.length;

/**
 * Where the project's threads run and with what: the choice of place (ProjectSettings.taskTarget),
 * then one line per computer of the project saying its CLI (the folder's, ProjectWorkspace.cli) and
 * that CLI's model, effort and login (the project's defaults, ProjectSettings.cliModels), and one
 * line for the cloud. A line opens to change it, on the viewer's own computers only: the lists come
 * from their runner, and the folder's CLI is changed through it.
 */
function ThreadsCard({
  projectId,
  canManage,
  save,
  cloudModel,
  cloudModelHint,
}: {
  projectId: string;
  canManage: boolean;
  save: ReturnType<typeof useSaveSettings>;
  /** What a cloud turn runs with, as a line says it. */
  cloudModel: string;
  cloudModelHint: "server" | "own";
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const { data: workspaces = [] } = useQuery(workspacesQuery(projectId));
  const { data: runners = [] } = useQuery(runnersQuery);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (row: string) => setOpen(open === row ? null : row);
  // The folder's CLI is sent with its folder, as Work › Folders always did.
  const setCli = useMutation({
    mutationFn: (input: { runnerId: string; path: string; cli: CliId }) => api.setWorkspace(projectId, { ...input, add: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workspaceQuery(projectId).queryKey }),
  });
  const several = workspaces.length > 1;

  return (
    <Section title={t("projectSettings.threads")} description={t("projectSettings.threadsDescription")}>
      <div role="radiogroup" aria-label={t("projectSettings.tasks")} className="grid gap-2 sm:grid-cols-3">
        {TASK_TARGETS.map((target) => (
          <ModeChoice
            key={target}
            checked={settings.taskTarget === target}
            disabled={!canManage}
            onChange={() => save.mutate({ taskTarget: target })}
            title={t(`projectSettings.where.${target}`)}
            detail={t(`projectSettings.where.${target}Hint`)}
            wrap
          />
        ))}
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {workspaces.map((w) => (
          <ComputerRow
            key={w.runnerId}
            workspace={w}
            runner={runners.find((r) => r.id === w.runnerId)}
            badge={several && w.isDefault}
            value={settings.cliModels[w.cli] ?? { model: null, effort: null }}
            open={open === w.runnerId}
            onToggle={() => toggle(w.runnerId)}
            disabled={!canManage || setCli.isPending}
            onCli={(cli) => setCli.mutate({ runnerId: w.runnerId, path: w.path, cli })}
            onChange={(next) => save.mutate({ cliModels: { [w.cli]: next } })}
          />
        ))}
        <SummaryRow
          id="project-cloud"
          label={`☁ ${t("projectSettings.cloudRow")}`}
          summary={[
            t(`projectSettings.cloudCli.${settings.cloudCli}`),
            cloudModel,
            settings.cloudNetwork.mode === "limited" && t("projectSettings.cloudNetwork.limited"),
          ]
            .filter(Boolean)
            .join(" · ")}
          open={open === "cloud"}
          onToggle={() => toggle("cloud")}
        >
          <Field label={t("projectSettings.cloudCli")} hint={t("projectSettings.cloudCliHint")}>
            <Select value={settings.cloudCli} onChange={(e) => save.mutate({ cloudCli: e.target.value as CloudCli })} disabled={!canManage}>
              <option value="opencode">{t("projectSettings.cloudCli.opencode")}</option>
              <option value="claude">{t("projectSettings.cloudCli.claude")}</option>
              <option value="codex">{t("projectSettings.cloudCli.codex")}</option>
            </Select>
          </Field>
          <p className="text-xs text-subtle">{t(cloudModelHint === "server" ? "projectSettings.cloudModelServerHint" : "projectSettings.cloudModelOwnHint")}</p>
          <CloudNetworkField value={settings.cloudNetwork} disabled={!canManage} onChange={(cloudNetwork) => save.mutate({ cloudNetwork })} />
        </SummaryRow>
      </ul>
      {workspaces.length === 0 && <p className="text-xs text-subtle">{t("projectSettings.noComputers")}</p>}
      {setCli.error && <Notice>{errorMessage(setCli.error, t)}</Notice>}
    </Section>
  );
}

/**
 * One computer of the project in the threads card: its CLI, model, effort and (when there are
 * several) login in one line. Only the computer's owner opens it; others see the line.
 */
function ComputerRow({
  workspace,
  runner,
  badge,
  value,
  open,
  onToggle,
  disabled,
  onCli,
  onChange,
}: {
  workspace: ProjectWorkspace;
  /** The computer, when it is the viewer's own. */
  runner?: Runner;
  badge: boolean;
  value: CliModelDefault;
  open: boolean;
  onToggle: () => void;
  disabled: boolean;
  onCli: (cli: CliId) => void;
  onChange: (next: CliModelDefault) => void;
}) {
  const t = useT();
  const cli = runner?.clis.find((c) => c.id === workspace.cli);
  const models = cli?.models ?? [];
  const efforts = effortsFor(models, value.model);
  const login = value.account ? (cli?.accounts?.find((a) => a.id === value.account)?.name ?? value.account) : null;
  const summary = [
    cliName(workspace.cli),
    login,
    value.model ? (models.find((m) => m.id === value.model)?.name ?? value.model) : t("modelPicker.cliDefault"),
    value.effort && (efforts.length === 0 || efforts.includes(value.effort)) ? effortName(value.effort, t) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const label = (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">🖥 {workspace.runnerName}</span>
      {badge && <Badge>{t("localFolder.default")}</Badge>}
    </span>
  );
  if (!runner) {
    return (
      <li className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-center sm:gap-3" title={t("projectSettings.computerReadOnly")}>
        <span className="min-w-0 shrink-0 text-[13px] font-medium text-fg sm:w-36">{label}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{summary}</span>
      </li>
    );
  }
  return (
    <SummaryRow id={`project-computer-${workspace.runnerId}`} label={label} summary={summary} open={open} onToggle={onToggle}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t("threadSettings.cli")}>
          <Select value={workspace.cli} disabled={disabled || runner.clis.length === 0} onChange={(e) => onCli(e.target.value as CliId)}>
            {!runner.clis.some((c) => c.id === workspace.cli) && <option value={workspace.cli}>{cliName(workspace.cli)}</option>}
            {runner.clis.map((c) => (
              <option key={c.id} value={c.id}>
                {cliName(c.id)}
              </option>
            ))}
          </Select>
        </Field>
        {cli && hasModels(cli) ? (
          <CliDefaultFields cli={cli} value={value} onChange={onChange} disabled={disabled} />
        ) : (
          <p className="self-end pb-2 text-xs text-subtle sm:col-span-2">{t("threadSettings.noModels")}</p>
        )}
      </div>
    </SummaryRow>
  );
}

/**
 * The project's defaults for the CLIs of the default computer that no computer of the project runs
 * by default: used when a thread picks one of them. Only the computer's owner sees them (only their
 * own computers are listed).
 */
function OtherCliModels({
  projectId,
  value,
  onChange,
  disabled,
}: {
  projectId: string;
  value: CliModelDefaults;
  onChange: (cli: CliId, next: CliModelDefault) => void;
  disabled: boolean;
}) {
  const t = useT();
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: workspaces = [] } = useQuery({ ...workspacesQuery(projectId), enabled: !!workspace });
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const [open, setOpen] = useState<CliId | null>(null);
  const runner = workspace && runners?.find((r) => r.id === workspace.runnerId);
  if (!workspace || !runner) return null;
  const listing = runner.clis.filter(hasModels).filter((c) => !workspaces.some((w) => w.cli === c.id));
  if (listing.length === 0) return null;
  return (
    <Section title={t("projectSettings.otherClis", { computer: runner.name })} description={t("projectSettings.otherClisDescription")}>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {listing.map((c) => {
          const v = value[c.id] ?? { model: null, effort: null };
          return (
            <SummaryRow
              key={c.id}
              id={`cli-default-${c.id}`}
              label={cliName(c.id)}
              summary={cliDefaultSummary(c, v, t)}
              open={open === c.id}
              onToggle={() => setOpen(open === c.id ? null : c.id)}
            >
              <div className="grid gap-3 sm:grid-cols-3">
                <CliDefaultFields cli={c} value={v} onChange={(next) => onChange(c.id, next)} disabled={disabled} />
              </div>
            </SummaryRow>
          );
        })}
      </ul>
    </Section>
  );
}

/** A CLI's project default in one line: its login when another than its own, model and effort. */
function cliDefaultSummary(cli: ListingCli, value: CliModelDefault, t: ReturnType<typeof useT>): string {
  const efforts = effortsFor(cli.models, value.model);
  const login = value.account ? (cli.accounts?.find((a) => a.id === value.account)?.name ?? value.account) : null;
  return [
    login,
    value.model ? (cli.models.find((m) => m.id === value.model)?.name ?? value.model) : t("modelPicker.cliDefault"),
    efforts.length > 0 && value.effort ? effortName(value.effort, t) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A CLI's project default: model, effort and login as grid cells, and the model that approves its
 * commands under Advanced. Lists come from the CLI itself.
 */
function CliDefaultFields({
  cli,
  value,
  onChange,
  disabled,
}: {
  cli: ListingCli;
  value: CliModelDefault;
  onChange: (next: CliModelDefault) => void;
  disabled: boolean;
}) {
  const t = useT();
  const efforts = effortsFor(cli.models, value.model);
  const reviews = (REVIEW_CLIS as readonly CliId[]).includes(cli.id);
  const accounts = cli.accounts ?? [];
  // An effort the model does not take would be dropped when it runs: clear it here instead.
  const set = (model: string | null, effort: string | null) =>
    onChange({ ...value, model, effort: effort && effortsFor(cli.models, model).includes(effort) ? effort : null });
  return (
    <>
      <Field label={t("threadSettings.model")}>
        <Select value={value.model ?? ""} disabled={disabled} onChange={(e) => set(e.target.value || null, value.effort)}>
          <option value="">{t("modelPicker.cliDefault")}</option>
          {/* A default the CLI no longer lists stays visible until someone changes it. */}
          {value.model && !cli.models.some((m) => m.id === value.model) && <option value={value.model}>{value.model}</option>}
          {cli.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("modelPicker.effort")} hint={efforts.length === 0 ? t("modelPicker.noEffort") : undefined}>
        <Select value={value.effort ?? ""} disabled={disabled || efforts.length === 0} onChange={(e) => set(value.model, e.target.value || null)}>
          <option value="">{t("modelPicker.effortDefault")}</option>
          {efforts.map((e) => (
            <option key={e} value={e}>
              {effortName(e, t)}
            </option>
          ))}
        </Select>
      </Field>
      {accounts.length > 0 && (
        <Field label={t("projectSettings.account")} hint={t("projectSettings.cliAccountHint")}>
          <Select value={value.account ?? ""} disabled={disabled} onChange={(e) => onChange({ ...value, account: e.target.value || null })}>
            {cliLogins(cli).map((l) => (
              <option key={l.account ?? ""} value={l.account ?? ""}>
                {l.name ?? t("cliPicker.ownLogin")}
              </option>
            ))}
            {/* A default the computer no longer has stays visible until someone changes it. */}
            {value.account && !accounts.some((a) => a.id === value.account) && <option value={value.account}>{value.account}</option>}
          </Select>
        </Field>
      )}
      {reviews && (
        <details open={!!value.reviewModel} className="text-[13px] sm:col-span-3">
          <summary className="cursor-pointer text-accent">{t("projectSettings.advanced")}</summary>
          <div className="mt-3">
            <Field label={t("reviewModel.title", { cli: cliName(cli.id) })} hint={t("reviewModel.projectHint")}>
              <Select value={value.reviewModel ?? ""} disabled={disabled} onChange={(e) => onChange({ ...value, reviewModel: e.target.value || null })}>
                <option value="">{t("reviewModel.projectDefault")}</option>
                {value.reviewModel && !cli.models.some((m) => m.id === value.reviewModel) && (
                  <option value={value.reviewModel}>{value.reviewModel}</option>
                )}
                {cli.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </details>
      )}
    </>
  );
}

/**
 * The project's members and, for owners and admins, its pending invites in the same list. "Invite
 * people" opens the invite form above it.
 */
function Members({ projectId, myRole, organizationId }: { projectId: string; myRole: ProjectRole; organizationId: string | null }) {
  const t = useT();
  const confirm = useConfirm();
  const { user } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // An organization's project takes its people from the organization: the list only shows them.
  const canManage = !organizationId && (myRole === "owner" || myRole === "admin");
  const { data: members = [] } = useQuery(membersQuery(projectId));
  const { data: invites = [] } = useQuery({ ...projectInvitesQuery(projectId), enabled: canManage });
  const [inviting, setInviting] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: membersQuery(projectId).queryKey });
  const refreshInvites = () => queryClient.invalidateQueries({ queryKey: projectInvitesQuery(projectId).queryKey });

  const setRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: ProjectRole }) => api.updateMemberRole(projectId, userId, role),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(projectId, userId),
    onSuccess: async (_, userId) => {
      if (userId !== user.id) return refresh();
      await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      await navigate({ to: "/" });
    },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeInvite(projectId, id), onSuccess: refreshInvites });

  const blocking = useBlockMember(projectId);
  const roleOptions: ProjectRole[] = myRole === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];

  return (
    <Section
      title={t("members.title")}
      description={t("members.description")}
      action={
        canManage && !inviting ? (
          <Button type="button" onClick={() => setInviting(true)}>
            {t("projectInvites.title")}
          </Button>
        ) : undefined
      }
    >
      {organizationId && <OrgManagedNotice organizationId={organizationId} />}
      {inviting && <InviteForm projectId={projectId} onClose={() => setInviting(false)} />}
      <List empty={t("members.empty")}>
        {[
          ...members.map((m) => {
            const isMe = m.id === user.id;
            const editable = canManage && !isMe && (m.role !== "owner" || myRole === "owner");
            return (
              <Row key={m.id}>
                <span
                  aria-hidden="true"
                  className="flex size-8 flex-none items-center justify-center rounded-full bg-hover text-xs font-semibold text-muted"
                >
                  {initials(m.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{m.name}</span>
                    {isMe && <Badge>{t("members.you")}</Badge>}
                    {m.blocked && <Badge>{t("block.blocked")}</Badge>}
                  </div>
                  {m.email && <div className="truncate text-xs text-subtle">{m.email}</div>}
                </div>
                {editable ? (
                  <Select
                    className="w-28"
                    aria-label={t("members.roleOf", { name: m.name })}
                    value={m.role}
                    disabled={setRole.isPending}
                    onChange={(e) => setRole.mutate({ userId: m.id, role: e.target.value as ProjectRole })}
                  >
                    {roleOptions.map((r) => (
                      <option key={r} value={r}>
                        {t(roleKey(r))}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="text-[13px] text-subtle">{t(roleKey(m.role))}</span>
                )}
                {!isMe &&
                  (m.blocked ? (
                    <GhostButton
                      type="button"
                      className="h-8 px-2.5 text-[13px]"
                      aria-label={t("block.unblockLabel", { name: m.name })}
                      disabled={blocking.pending}
                      onClick={() => blocking.unblock(m.id)}
                    >
                      {t("block.unblock")}
                    </GhostButton>
                  ) : (
                    <IconButton
                      type="button"
                      aria-label={t("block.action", { name: m.name })}
                      title={t("block.action", { name: m.name })}
                      disabled={blocking.pending}
                      onClick={() => void blocking.block(m.id, m.name)}
                    >
                      <Ban size={15} />
                    </IconButton>
                  ))}
                {(editable || (isMe && !organizationId)) && (
                  <IconButton
                    type="button"
                    aria-label={isMe ? t("members.leave") : t("members.removeLabel", { name: m.name })}
                    title={isMe ? t("members.leave") : t("members.remove")}
                    disabled={remove.isPending}
                    onClick={async () => {
                      const ok = await confirm({
                        title: isMe ? t("members.leaveConfirm") : t("members.removeConfirm", { name: m.name }),
                        action: isMe ? t("members.leave") : t("members.remove"),
                        danger: true,
                      });
                      if (ok) remove.mutate(m.id);
                    }}
                  >
                    <X size={15} />
                  </IconButton>
                )}
              </Row>
            );
          }),
          ...invites.map((i) => (
            <Row key={`invite-${i.id}`}>
              <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center rounded-full border border-dashed border-edge text-xs text-subtle">
                @
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate">{i.email}</span>
                  <Badge>{t("projectInvites.waiting")}</Badge>
                </div>
                <div className="truncate text-xs text-subtle">{t("projectInvites.pending", { role: t(roleKey(i.role)), name: i.invitedBy })}</div>
              </div>
              <GhostButton type="button" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>
                {t("projectInvites.revoke")}
              </GhostButton>
            </Row>
          )),
        ]}
      </List>
      {(setRole.error || remove.error || blocking.error || revoke.error) && (
        <Notice>{errorMessage(setRole.error ?? remove.error ?? blocking.error ?? revoke.error, t)}</Notice>
      )}
    </Section>
  );
}

/** Invites someone by email as a member or admin; they get an email with a link when the server can send one. */
function InviteForm({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: projectInvitesQuery(projectId).queryKey });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const invite = useMutation({
    mutationFn: () => api.invite(projectId, { email: email.trim(), role }),
    onSuccess: () => {
      setEmail("");
      return refresh();
    },
    // The invite can be saved even when its email fails: show it in the list either way.
    onError: refresh,
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    invite.mutate();
  }

  return (
    <div className="space-y-2 rounded-xl border border-line bg-panel p-3">
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@example.com"
          aria-label={t("projectInvites.email")}
          required
          autoFocus
          className="flex-1"
        />
        <Select className="sm:w-32" value={role} onChange={(e) => setRole(e.target.value as InviteRole)} aria-label={t("projectInvites.role")}>
          <option value="member">{t("role.member")}</option>
          <option value="admin">{t("role.admin")}</option>
        </Select>
        <Button type="submit" disabled={invite.isPending || !email.trim()}>
          {t("projectInvites.invite")}
        </Button>
        <GhostButton type="button" onClick={onClose}>
          {t("projectInvites.close")}
        </GhostButton>
      </form>
      <p className="text-xs text-subtle">{t("projectInvites.description")}</p>
      {invite.error && <Notice>{errorMessage(invite.error, t)}</Notice>}
    </div>
  );
}

/** Owners only: deletes the project for everyone after typing its name. */
function DangerZone({ projectId, name }: { projectId: string; name: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: members = [] } = useQuery(membersQuery(projectId));
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteProject(projectId),
    onSuccess: async () => {
      setConfirming(false);
      queryClient.removeQueries({ queryKey: projectQuery(projectId).queryKey });
      await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      await navigate({ to: "/" });
    },
  });

  return (
    <Section title={t("deleteProject.title")}>
      <div className="flex flex-col gap-3 rounded-xl border border-bad/40 bg-bad/5 px-4 py-3 sm:flex-row sm:items-center">
        <p className="flex-1 text-[13px] text-muted">{t("deleteProject.description")}</p>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="inline-flex h-8 flex-none items-center justify-center rounded-lg border border-bad/50 px-3 text-[13px] font-medium text-bad hover:bg-bad/10"
        >
          {t("deleteProject.button")}
        </button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={t("deleteProject.confirmTitle", { name })}
          body={t("deleteProject.confirmBody", { count: Math.max(1, members.length) })}
          confirmLabel={t("deleteProject.confirm")}
          busyLabel={t("deleteProject.deleting")}
          typeToConfirm={name}
          busy={remove.isPending}
          error={remove.error ? errorMessage(remove.error, t) : undefined}
          onConfirm={() => remove.mutate()}
          onClose={() => {
            setConfirming(false);
            remove.reset();
          }}
        />
      )}
    </Section>
  );
}

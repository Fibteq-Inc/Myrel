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
  type ProjectColor,
  type ProjectIcon,
  type ProjectRole,
  type ProviderId,
  REVIEW_CLIS,
  type RunnerCli,
  type TaskTarget,
  type UpdateProjectSettingsInput,
  type UsageBudget,
} from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { Ban, BookMarked, Folder, FolderGit2, Plug, Settings2, Sparkles, SquareTerminal, Users, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { Connectors } from "./connectors";
import { PersonalInProject } from "./personal-in-project";
import { Skills } from "./skills";
import { SshHosts } from "./ssh-hosts";
import { GithubRepos } from "./github-repos";
import { useBlockMember } from "./moderation";
import { ProjectFolders } from "./project-folders";
import { ProjectLookPicker } from "./project-badge";
import { ConfirmDialog } from "./ui/confirm-dialog";
import { Switch } from "./ui/controls";
import { EvaluatorPicker } from "./evaluator-picker";
import { BudgetInputs } from "./budget-inputs";
import { type CoordinatorDraft, CoordinatorSection, coordinatorChange, coordinatorDraft } from "./coordinator-settings";
import { Badge, Field, List, Notice, Row, Section, Select } from "./settings";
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
} from "../lib/api";
import { cliName, effortName } from "./chat/cli-picker";
import { Button, errorMessage, GhostButton, IconButton, initials, Input } from "../lib/ui";
import { useConfirm } from "./ui/confirm";

export const roleKey = (role: ProjectRole) => `role.${role}` as const;

export type ProjectSettingsTab = "general" | "model" | "folders" | "github" | "connectors" | "ssh" | "skills" | "members";

/**
 * Everything about one project, split into tabs: general (name, where tasks run, delete),
 * models (coordinator, threads on the computer, server and cloud), folders, GitHub, connectors, SSH servers, skills, members and invites. Drawn on the settings page
 * (tabs across the top) and in the project's settings dialog (tabs down the side).
 * A new group of settings gets its own entry in `tabs` below.
 */
export function ProjectSettings({
  projectId,
  github,
  connectorId,
  connectorResult,
  layout = "page",
  initialTab = "general",
}: {
  projectId: string;
  github?: string;
  /** `?connector=` and `?result=` after a connector's OAuth sign-in. */
  connectorId?: string;
  connectorResult?: string;
  /** "dialog" puts the tabs in a side column and leaves the name and role to the dialog's header. */
  layout?: "page" | "dialog";
  /** The tab to open on when no sign-in round trip picks one. */
  initialTab?: ProjectSettingsTab;
}) {
  const t = useT();
  const { data: project } = useSuspenseQuery(projectQuery(projectId));
  const canManage = project.role === "owner" || project.role === "admin";
  // Coming back from a GitHub or connector sign-in opens the tab that started it.
  const [tab, setTab] = useState<ProjectSettingsTab>(
    github ? "github" : connectorId || connectorResult ? "connectors" : initialTab,
  );

  const tabs: { id: ProjectSettingsTab; label: string; icon: ReactNode }[] = [
    { id: "general", label: t("projectSettings.tab.general"), icon: <Settings2 size={15} /> },
    { id: "model", label: t("projectSettings.tab.model"), icon: <Sparkles size={15} /> },
    { id: "folders", label: t("projectSettings.tab.folders"), icon: <Folder size={15} /> },
    { id: "github", label: t("projectSettings.tab.github"), icon: <FolderGit2 size={15} /> },
    { id: "connectors", label: t("projectSettings.tab.connectors"), icon: <Plug size={15} /> },
    { id: "ssh", label: t("projectSettings.tab.ssh"), icon: <SquareTerminal size={15} /> },
    { id: "skills", label: t("settings.skills"), icon: <BookMarked size={15} /> },
    { id: "members", label: t("projectSettings.tab.members"), icon: <Users size={15} /> },
  ];

  const panel = (
    <div role="tabpanel" id={`project-settings-${tab}`} aria-labelledby={`project-settings-tab-${tab}`} className="space-y-10">
      {tab === "general" && (
        <>
          <GeneralForm projectId={projectId} canManage={canManage} />
          {project.role === "owner" && <DangerZone projectId={projectId} name={project.name} />}
        </>
      )}
      {tab === "model" && <ModelForm projectId={projectId} canManage={canManage} />}
      {tab === "folders" && (
        <>
          <ProjectFolders project={project} canManage={canManage} />
          <WorktreeSetting projectId={projectId} canManage={canManage} />
        </>
      )}
      {tab === "github" && <GithubRepos projectId={projectId} canManage={canManage} githubResult={github} />}
      {tab === "connectors" && (
        <>
          <Connectors projectId={projectId} canManage={canManage} result={connectorResult} connectorId={connectorId} />
          <PersonalInProject projectId={projectId} kind="connectors" />
        </>
      )}
      {tab === "ssh" && <SshHosts projectId={projectId} canManage={canManage} />}
      {tab === "skills" && (
        <>
          <Skills projectId={projectId} canManage={canManage} />
          <PersonalInProject projectId={projectId} kind="skills" />
        </>
      )}
      {tab === "members" && (
        <>
          <Members projectId={projectId} myRole={project.role} />
          {canManage && <Invites projectId={projectId} />}
        </>
      )}
    </div>
  );

  if (layout === "dialog") {
    return (
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <TabList tabs={tabs} tab={tab} onChange={setTab} vertical />
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">{panel}</div>
      </div>
    );
  }

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">{project.name}</h1>
        <p className="mt-1 text-[13px] text-subtle">
          {t("projectSettings.youAre", { role: t(roleKey(project.role)) })}{" "}
          <Link to="/projects/$projectId" params={{ projectId }} className="text-accent hover:underline">
            {t("projectSettings.open")}
          </Link>
        </p>
      </div>
      <div className="!mt-5 space-y-8">
        <TabList tabs={tabs} tab={tab} onChange={setTab} />
        {panel}
      </div>
    </>
  );
}

/** The project settings' tabs: a side column in the dialog (a strip on phones), a strip on the page. */
function TabList({
  tabs,
  tab,
  onChange,
  vertical = false,
}: {
  tabs: { id: ProjectSettingsTab; label: string; icon: ReactNode }[];
  tab: ProjectSettingsTab;
  onChange: (tab: ProjectSettingsTab) => void;
  vertical?: boolean;
}) {
  const t = useT();
  // Arrow keys move between tabs, as in any tab list.
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const keys = vertical ? ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] : ["ArrowLeft", "ArrowRight"];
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
      aria-orientation={vertical ? "vertical" : "horizontal"}
      onKeyDown={onKeyDown}
      className={
        vertical
          ? "flex flex-none gap-1 overflow-x-auto border-b border-line px-3 py-2 sm:w-48 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r sm:px-2 sm:py-4"
          : "-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1 pb-2"
      }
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

/** Saves one tab's fields of the project's settings; renaming also refreshes the project lists. */
function useSaveSettings(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateProjectSettingsInput) => api.updateProjectSettings(projectId, input),
    onSuccess: (s) => {
      queryClient.setQueryData(projectSettingsQuery(projectId).queryKey, s);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQuery(projectId).queryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey, exact: true }),
      ]);
    },
  });
}

/**
 * Whether the project's threads work in their own worktree on a computer (the default) or in the
 * project's folder itself (ProjectSettings.worktrees), and there one at a time or side by side
 * (ProjectSettings.folderQueue). A change saves.
 */
function WorktreeSetting({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const save = useSaveSettings(projectId);
  // The project's computer, when it is the viewer's own: an older runner there cannot work in the folder itself.
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  const on = save.isPending && save.variables.worktrees !== undefined ? save.variables.worktrees : settings.worktrees;
  const queue = save.isPending && save.variables.folderQueue !== undefined ? save.variables.folderQueue : settings.folderQueue;
  return (
    <Section title={t("projectFolders.copies")}>
      <label className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium">{t("projectFolders.worktrees")}</span>
          <span className="mt-0.5 block text-xs text-subtle">{t(on ? "projectFolders.worktreesOn" : "projectFolders.worktreesOff")}</span>
        </span>
        <Switch checked={on} disabled={!canManage || save.isPending} onChange={(e) => save.mutate({ worktrees: e.target.checked })} />
      </label>
      {!on && (
        <label className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">{t("projectFolders.folderQueue")}</span>
            <span className="mt-0.5 block text-xs text-subtle">{t(queue ? "projectFolders.folderQueueOn" : "projectFolders.folderQueueOff")}</span>
          </span>
          <Switch checked={queue} disabled={!canManage || save.isPending} onChange={(e) => save.mutate({ folderQueue: e.target.checked })} />
        </label>
      )}
      {!on && computer && !computer.features.includes("shared-folder") && (
        <Notice>{t("projectFolders.worktreesUpdate", { computer: computer.name, command: "npx myrel-runner@latest update" })}</Notice>
      )}
      {save.error && <Notice>{errorMessage(save.error, t)}</Notice>}
    </Section>
  );
}

function GeneralForm({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const [name, setName] = useState(settings.name);
  const [icon, setIcon] = useState<ProjectIcon | null>(settings.icon);
  const [color, setColor] = useState<ProjectColor | null>(settings.color);
  const [taskTarget, setTaskTarget] = useState<TaskTarget>(settings.taskTarget);
  const [visualCheck, setVisualCheck] = useState(settings.visualCheck);
  const [codeReview, setCodeReview] = useState(settings.codeReview);
  const [checkModels, setCheckModels] = useState<CheckModels>(settings.checkModels);
  const [threadBudget, setThreadBudget] = useState<UsageBudget | null>(settings.threadBudget);
  const [goalBudget, setGoalBudget] = useState<UsageBudget | null>(settings.goalBudget);
  // The CLIs of the project's computer, which only its owner's list has.
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const computer = workspace ? runners?.find((r) => r.id === workspace.runnerId) : undefined;
  useEffect(() => {
    setName(settings.name);
    setIcon(settings.icon);
    setColor(settings.color);
    setTaskTarget(settings.taskTarget);
    setVisualCheck(settings.visualCheck);
    setCodeReview(settings.codeReview);
    setCheckModels(settings.checkModels);
    setThreadBudget(settings.threadBudget);
    setGoalBudget(settings.goalBudget);
  }, [settings]);
  const save = useSaveSettings(projectId);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) save.mutate({ name: name.trim(), icon, color, taskTarget, visualCheck, codeReview, checkModels, threadBudget, goalBudget });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-10">
      <Section title={t("projectSettings.general")}>
        <Field label={t("projectSettings.name")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required disabled={!canManage} />
        </Field>
      </Section>

      <Section title={t("projectSettings.look")} description={t("projectSettings.lookDescription")}>
        <ProjectLookPicker
          name={name || settings.name}
          icon={icon}
          color={color}
          onIcon={setIcon}
          onColor={setColor}
          disabled={!canManage}
        />
      </Section>

      <Section title={t("projectSettings.tasks")} description={t("projectSettings.tasksDescription")}>
        <Field label={t("projectSettings.runTasks")}>
          <Select value={taskTarget} onChange={(e) => setTaskTarget(e.target.value as TaskTarget)} disabled={!canManage}>
            <option value="auto">{t("projectSettings.taskTarget.auto")}</option>
            <option value="local">{t("projectSettings.taskTarget.local")}</option>
            <option value="cloud">{t("projectSettings.taskTarget.cloud")}</option>
          </Select>
        </Field>
      </Section>

      <Section title={t("projectSettings.checks")} description={t("projectSettings.checksDescription")}>
        <label className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">{t("projectSettings.visualCheck")}</span>
            <span className="mt-0.5 block text-xs text-subtle">{t("projectSettings.visualCheckHint")}</span>
          </span>
          <Switch checked={visualCheck} disabled={!canManage} onChange={(e) => setVisualCheck(e.target.checked)} />
        </label>
        <label className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">{t("projectSettings.codeReview")}</span>
            <span className="mt-0.5 block text-xs text-subtle">{t("projectSettings.codeReviewHint")}</span>
          </span>
          <Switch checked={codeReview} disabled={!canManage} onChange={(e) => setCodeReview(e.target.checked)} />
        </label>
        {(visualCheck || codeReview) && (
          <div className="space-y-2">
            <p className="text-[13px] font-medium">{t("evaluator.title")}</p>
            <p className="text-xs text-subtle">{t("evaluator.projectHint")}</p>
            <EvaluatorPicker clis={computer?.clis ?? []} value={checkModels} onChange={setCheckModels} disabled={!canManage} />
          </div>
        )}
      </Section>

      <Section title={t("budget.title")} description={t("budget.description")}>
        <BudgetSwitch
          label={t("budget.thread")}
          hint={t("budget.threadHint")}
          value={threadBudget}
          fallback={DEFAULT_THREAD_BUDGET}
          onChange={setThreadBudget}
          disabled={!canManage}
        />
        <BudgetSwitch
          label={t("budget.goal")}
          hint={t("budget.goalHint")}
          value={goalBudget}
          fallback={DEFAULT_GOAL_BUDGET}
          onChange={setGoalBudget}
          disabled={!canManage}
        />
      </Section>

      {canManage && <SaveBar save={save} disabled={!name.trim()} />}
    </form>
  );
}

/** One budget of the project: a switch (off by default), and its two limits while it is on. */
function BudgetSwitch(props: {
  label: string;
  hint: string;
  value: UsageBudget | null;
  fallback: UsageBudget;
  onChange: (budget: UsageBudget | null) => void;
  disabled: boolean;
}) {
  const on = props.value !== null;
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium">{props.label}</span>
          <span className="mt-0.5 block text-xs text-subtle">{props.hint}</span>
        </span>
        <Switch checked={on} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked ? props.fallback : null)} />
      </label>
      {on && <BudgetInputs value={props.value} onChange={props.onChange} disabled={props.disabled} />}
    </div>
  );
}

/**
 * The Models tab, by who works where: the coordinator (on the server or on your computer), the
 * threads on the project's computer (a default per CLI) and the server and cloud (provider, key,
 * the coordinator's model and the cloud's CLI). One form, saved together.
 */
function ModelForm({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const t = useT();
  const { data: settings } = useSuspenseQuery(projectSettingsQuery(projectId));
  const { data: providers } = useQuery(providersQuery);
  const { data: keys = [] } = useQuery(keysQuery);

  const [provider, setProvider] = useState<ProviderId | "">(settings.provider ?? "");
  const [model, setModel] = useState(settings.model ?? "");
  const [keyId, setKeyId] = useState(settings.keyId ?? "");
  const [cloudCli, setCloudCli] = useState<CloudCli>(settings.cloudCli);
  const [cliModels, setCliModels] = useState<CliModelDefaults>(settings.cliModels);
  const [coordinator, setCoordinator] = useState<CoordinatorDraft>(coordinatorDraft(settings.coordinator));
  useEffect(() => {
    setProvider(settings.provider ?? "");
    setModel(settings.model ?? "");
    setKeyId(settings.keyId ?? "");
    setCloudCli(settings.cloudCli);
    setCliModels(settings.cliModels);
    setCoordinator(coordinatorDraft(settings.coordinator));
  }, [settings]);
  const save = useSaveSettings(projectId);

  const effectiveProvider = provider || providers?.serverDefault;
  const providerInfo = providers?.providers.find((p) => p.id === effectiveProvider);
  // A key you cannot see (someone else's) stays selected but is shown as such.
  const usableKeys = keys.filter((k) => k.provider === effectiveProvider);
  const foreignKey = keyId && !keys.some((k) => k.id === keyId);
  const noKey = !keyId && providerInfo && !providerInfo.serverKey;
  // On the server's own provider a cloud turn takes the server's cloud model (RUNNER_MODEL), not this one.
  const onServerProvider = !!providers && effectiveProvider === providers.serverDefault;
  // Fireworks ids are paths ("accounts/fireworks/models/…"): the card names the model by its last part.
  const serverModel = providerInfo ? `${providerInfo.name} · ${(model.trim() || providerInfo.defaultModel).split("/").pop()}` : "";

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Every CLI it ever had a default for goes along, so one set back to its own default is cleared.
    const clis = new Set([...Object.keys(settings.cliModels), ...Object.keys(cliModels)] as CliId[]);
    const nextCliModels = Object.fromEntries([...clis].map((c) => [c, cliModels[c] ?? { model: null, effort: null }]));
    const nextCoordinator = coordinatorChange(settings.coordinator, coordinator);
    save.mutate({
      provider: provider || null,
      model: model.trim() || null,
      keyId: keyId || null,
      cloudCli,
      cliModels: nextCliModels,
      ...(nextCoordinator && { coordinator: nextCoordinator }),
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-10">
      <CoordinatorSection
        projectId={projectId}
        saved={settings.coordinator}
        value={coordinator}
        onChange={setCoordinator}
        disabled={!canManage}
        serverModel={serverModel}
      />

      <CliModels projectId={projectId} value={cliModels} onChange={setCliModels} disabled={!canManage} />

      <Section
        title={t("projectSettings.server")}
        description={
          settings.coordinator.mode === "cli" ? `${t("projectSettings.serverDescription")} ${t("coordinator.modelFallback")}` : t("projectSettings.serverDescription")
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("projectSettings.provider")}>
            <Select
              value={provider}
              disabled={!canManage}
              onChange={(e) => {
                setProvider(e.target.value as ProviderId | "");
                setKeyId("");
                setModel("");
              }}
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
          <Field
            label={t("projectSettings.key")}
            hint={
              <>
                {t("projectSettings.keyHintBefore")}{" "}
                <Link to="/settings/keys" className="text-accent hover:underline">
                  {t("settings.keys")}
                </Link>
                {t("projectSettings.keyHintAfter")}
              </>
            }
          >
            <Select value={keyId} onChange={(e) => setKeyId(e.target.value)} disabled={!canManage}>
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
        {noKey && <Notice>{t("projectSettings.missingKey", { provider: providerInfo.name })}</Notice>}
        <Field
          label={t("projectSettings.coordinatorModel")}
          hint={
            providerInfo
              ? `${t("projectSettings.modelHint", { model: providerInfo.defaultModel })}. ${t(
                  onServerProvider ? "projectSettings.coordinatorModelServer" : "projectSettings.coordinatorModelOwn",
                )}`
              : undefined
          }
        >
          <Input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={providerInfo?.defaultModel ?? t("projectSettings.modelPlaceholder")}
            spellCheck={false}
            disabled={!canManage}
          />
        </Field>
        <Field label={t("projectSettings.cloudCli")} hint={t("projectSettings.cloudCliHint")}>
          <Select value={cloudCli} onChange={(e) => setCloudCli(e.target.value as CloudCli)} disabled={!canManage}>
            <option value="opencode">{t("projectSettings.cloudCli.opencode")}</option>
            <option value="claude">{t("projectSettings.cloudCli.claude")}</option>
            <option value="codex">{t("projectSettings.cloudCli.codex")}</option>
          </Select>
        </Field>
      </Section>

      {canManage && <SaveBar save={save} />}
    </form>
  );
}

type ListingCli = RunnerCli & { models: NonNullable<RunnerCli["models"]> };

/**
 * The project's default model and effort for each CLI on its folder's computer, from the lists the
 * CLIs gave the runner: one line per CLI saying what it runs with, opened to change it. The model
 * that approves commands is tucked under Advanced. Only the computer's owner sees them (only their
 * own computers are listed).
 */
function CliModels({
  projectId,
  value,
  onChange,
  disabled,
}: {
  projectId: string;
  value: CliModelDefaults;
  onChange: (next: CliModelDefaults) => void;
  disabled: boolean;
}) {
  const t = useT();
  const { data: workspace } = useQuery(workspaceQuery(projectId));
  const { data: runners } = useQuery({ ...runnersQuery, enabled: !!workspace });
  const [open, setOpen] = useState<CliId | null>(null);
  const runner = workspace && runners?.find((r) => r.id === workspace.runnerId);
  if (!workspace || !runner || runner.clis.length === 0) return null;
  const listing = runner.clis.filter((c): c is ListingCli => !!c.models?.length);
  return (
    <Section title={t("projectSettings.cliModels")} description={t("projectSettings.cliModelsDescription", { computer: runner.name })}>
      {listing.length === 0 ? (
        <Notice>{t("projectSettings.cliModelsEmpty", { computer: runner.name })}</Notice>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          {listing.map((c) => (
            <CliDefaultRow
              key={c.id}
              cli={c}
              value={value[c.id] ?? { model: null, effort: null }}
              onChange={(next) => onChange({ ...value, [c.id]: next })}
              open={open === c.id}
              onToggle={() => setOpen(open === c.id ? null : c.id)}
              disabled={disabled}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

/** One CLI's project default: a summary line, and its model, effort, login and review model when open. */
function CliDefaultRow({
  cli,
  value,
  onChange,
  open,
  onToggle,
  disabled,
}: {
  cli: ListingCli;
  value: CliModelDefault;
  onChange: (next: CliModelDefault) => void;
  open: boolean;
  onToggle: () => void;
  disabled: boolean;
}) {
  const t = useT();
  const efforts = effortsFor(cli.models, value.model);
  const reviews = (REVIEW_CLIS as readonly CliId[]).includes(cli.id);
  const accounts = cli.accounts ?? [];
  // An effort the model does not take would be dropped when it runs: clear it here instead.
  const set = (model: string | null, effort: string | null) =>
    onChange({ ...value, model, effort: effort && effortsFor(cli.models, model).includes(effort) ? effort : null });
  // The login shows only when it is another than the CLI's own, which is what runs without a pick.
  const login = value.account ? (accounts.find((a) => a.id === value.account)?.name ?? value.account) : null;
  const summary = [
    login,
    value.model ? (cli.models.find((m) => m.id === value.model)?.name ?? value.model) : t("modelPicker.cliDefault"),
    efforts.length > 0 && value.effort ? effortName(value.effort, t) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const panelId = `cli-default-${cli.id}`;

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover"
      >
        <span className="w-28 shrink-0 text-[13px] font-medium text-fg">{cliName(cli.id)}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{summary}</span>
        <span className="shrink-0 text-xs text-accent">{open ? t("projectSettings.cliClose") : t("projectSettings.cliChange")}</span>
      </button>
      {open && (
        <div id={panelId} className="space-y-3 border-t border-line bg-panel px-4 py-4">
          <div className={`grid gap-3 ${accounts.length ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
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
          </div>
          {reviews && (
            <details open={!!value.reviewModel} className="text-[13px]">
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
        </div>
      )}
    </li>
  );
}

function SaveBar({ save, disabled }: { save: ReturnType<typeof useSaveSettings>; disabled?: boolean }) {
  const t = useT();
  return (
    <div className="flex items-center gap-3">
      <Button type="submit" disabled={save.isPending || disabled}>
        {t("settings.saveChanges")}
      </Button>
      {save.isSuccess && !save.isPending && <Notice tone="ok">{t("settings.saved")}</Notice>}
      {save.error && <Notice>{errorMessage(save.error, t)}</Notice>}
    </div>
  );
}

function Members({ projectId, myRole }: { projectId: string; myRole: ProjectRole }) {
  const t = useT();
  const confirm = useConfirm();
  const { user } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: members = [] } = useQuery(membersQuery(projectId));
  const refresh = () => queryClient.invalidateQueries({ queryKey: membersQuery(projectId).queryKey });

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

  const blocking = useBlockMember(projectId);

  const canManage = myRole === "owner" || myRole === "admin";
  const roleOptions: ProjectRole[] = myRole === "owner" ? ["owner", "admin", "member"] : ["admin", "member"];

  return (
    <Section title={t("members.title")} description={t("members.description")}>
      <List empty={t("members.empty")}>
        {members.map((m) => {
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
              {(editable || isMe) && (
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
        })}
      </List>
      {(setRole.error || remove.error || blocking.error) && (
        <Notice>{errorMessage(setRole.error ?? remove.error ?? blocking.error, t)}</Notice>
      )}
    </Section>
  );
}

function Invites({ projectId }: { projectId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: invites = [] } = useQuery(projectInvitesQuery(projectId));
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
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeInvite(projectId, id), onSuccess: refresh });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    invite.mutate();
  }

  return (
    <Section
      title={t("projectInvites.title")}
      description={t("projectInvites.description")}
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@example.com"
          required
          className="flex-1"
        />
        <Select className="sm:w-32" value={role} onChange={(e) => setRole(e.target.value as InviteRole)} aria-label={t("projectInvites.role")}>
          <option value="member">{t("role.member")}</option>
          <option value="admin">{t("role.admin")}</option>
        </Select>
        <Button type="submit" disabled={invite.isPending || !email.trim()}>
          {t("projectInvites.invite")}
        </Button>
      </form>
      {invite.error && <Notice>{errorMessage(invite.error, t)}</Notice>}
      {invites.length > 0 && (
        <List empty="">
          {invites.map((i) => (
            <Row key={i.id}>
              <div className="min-w-0 flex-1">
                <div className="truncate">{i.email}</div>
                <div className="text-xs text-subtle">
                  {t("projectInvites.pending", { role: t(roleKey(i.role)), name: i.invitedBy })}
                </div>
              </div>
              <GhostButton type="button" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>
                {t("projectInvites.revoke")}
              </GhostButton>
            </Row>
          ))}
        </List>
      )}
    </Section>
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

import { DOCS_URL, groupProjects, projectCounts, type SessionUser } from "@myrel/client";
import { LOCALE_NAMES, LOCALES, type MessageKey } from "@myrel/i18n";
import { useI18n } from "@myrel/i18n/react";
import type { LiveThread, Project, ProjectCategory } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  BarChart3,
  BookOpen,
  Blocks,
  Check,
  ChevronRight,
  ChevronsUpDown,
  FolderPlus,
  House,
  Languages,
  LogOut,
  type LucideIcon,
  MonitorSmartphone,
  MoreHorizontal,
  Plus,
  Server,
  Settings,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Organization } from "@myrel/protocol";
import { api, canChooseServer, platform, projectsQuery, runnersQuery, server } from "../../lib/api";
import { type OrgScope, scopeOf, useOrgScope } from "../../lib/org-scope";
import { otherKey, setFolded, useCategoryActions, useFolded, useProjectCategories } from "../../lib/project-categories";
import { cn, errorMessage, MyrelMark, UserAvatar } from "../../lib/ui";
import { NotificationBell } from "../notifications";
import { SidebarArchived } from "../project-archive";
import { ProjectBadge } from "../project-badge";
import { PinButton, usePinProject } from "../project-pin";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../ui/menu";
import { CategorySection, CountMarks, dragProject, NewCategory, ProjectMenu } from "./project-categories";

type NavItem = {
  label: MessageKey;
  icon: LucideIcon;
  to: "/" | "/usage" | "/devices" | "/artifacts";
  /** Path prefixes that light it up. */
  match: string[];
};

/** The app's sections, top to bottom. Add an entry (and its route) to give a new area of the app a place here. */
export const NAV_ITEMS: NavItem[] = [
  { label: "nav.home", icon: House, to: "/", match: ["/"] },
  { label: "rail.artifacts", icon: Blocks, to: "/artifacts", match: ["/artifacts"] },
  { label: "rail.devices", icon: MonitorSmartphone, to: "/devices", match: ["/devices"] },
  { label: "rail.usage", icon: BarChart3, to: "/usage", match: ["/usage"] },
];

const rowClass = "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] text-muted transition-colors hover:bg-hover hover:text-fg";
const activeClass = "bg-selected text-fg [&>svg]:text-accent";

/**
 * The app's one sidebar, on every page: its sections, the person's projects with their open threads, and
 * at the bottom notifications, settings and the account. On phones it slides in as a drawer (AppShell).
 */
export function AppSidebar({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const { t } = useI18n();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isActive = (item: NavItem) => item.match.some((p) => (p === "/" ? pathname === "/" : pathname.startsWith(p)));
  const { data: runners = [] } = useQuery(runnersQuery);
  const online = runners.filter((r) => r.online).length;

  return (
    <nav aria-label={t("rail.main")} className="flex h-full w-[264px] flex-none flex-col border-r border-line bg-rail lg:w-[248px]">
      <SidebarTop pathname={pathname} />

      <div className="flex flex-none flex-col gap-0.5 px-2">
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            aria-current={isActive(item) ? "page" : undefined}
            className={cn(rowClass, isActive(item) && activeClass)}
          >
            <item.icon size={17} strokeWidth={1.8} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{t(item.label)}</span>
            {item.to === "/devices" && runners.length > 0 && (
              <span className="flex flex-none items-center gap-1.5 text-[11.5px] text-subtle">
                <span className={cn("size-1.5 rounded-full", online ? "bg-ok" : "bg-offline")} aria-hidden="true" />
                {t("nav.online", { count: online })}
              </span>
            )}
          </Link>
        ))}
      </div>

      <SidebarProjects pathname={pathname} />

      <div className="flex flex-none flex-col gap-0.5 border-t border-line p-2">
        <NotificationBell variant="row" />
        <Link
          to="/settings"
          aria-current={pathname.startsWith("/settings") ? "page" : undefined}
          className={cn(rowClass, pathname.startsWith("/settings") && activeClass)}
        >
          <Settings size={17} strokeWidth={1.8} aria-hidden="true" />
          {t("rail.settings")}
        </Link>
        <AccountMenu user={user} onSignOut={onSignOut} />
      </div>
    </nav>
  );
}

/**
 * The sidebar's top: Myrel's mark, or for someone in an organization the org switcher, which picks
 * whose projects the app shows: their own or one organization's. Opening a project of another scope
 * (from a notification, a link) switches to it.
 */
function SidebarTop({ pathname }: { pathname: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { scope, org, orgs, setScope } = useOrgScope();
  const { data: projects = [] } = useQuery(projectsQuery);
  const current = pathname.startsWith("/projects/") ? pathname.split("/")[2] : undefined;
  const followed = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Only when the open project changes, so picking another scope while one is open is not undone.
    const project = current ? projects.find((p) => p.id === current) : undefined;
    // Waits for the organizations too: without them there is no scope to switch.
    if (!project || orgs.length === 0 || followed.current === current) return;
    followed.current = current;
    if (scopeOf(project) !== scope) setScope(scopeOf(project));
  }, [current, projects, orgs.length, scope, setScope]);

  if (orgs.length === 0) {
    return (
      <Link to="/" aria-label={t("rail.home")} className="flex h-14 flex-none items-center gap-2.5 px-4">
        <MyrelMark size={28} />
        <span className="text-[15px] font-semibold text-fg">Myrel</span>
      </Link>
    );
  }
  // What waits for the person in the scopes not shown, so switching away does not hide it.
  const waitingIn = (s: OrgScope) => projects.some((p) => scopeOf(p) === s && (p.activity?.waiting ?? 0) > 0);
  const elsewhere = ["personal", ...orgs.map((o) => o.id)].some((s) => s !== scope && waitingIn(s));
  const pick = (next: OrgScope, close: () => void) => {
    close();
    if (next === scope) return;
    setScope(next);
    // A project of the scope left behind would stay open beside the other scope's list.
    if (current) void navigate({ to: "/" });
  };
  const name = org?.name ?? t("orgs.personal");
  return (
    <div className="flex h-14 flex-none items-center px-2 [&>div]:min-w-0 [&>div]:flex-1">
      <Menu
        label={t("orgs.switch")}
        className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-hover"
        panelClassName="w-[232px]"
        trigger={
          <>
            <ProjectBadge name={name} size={26} />
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-fg">{name}</span>
            {elsewhere && <span className="size-1.5 flex-none rounded-full bg-warn" aria-label={t("orgs.waitingElsewhere")} />}
            <ChevronsUpDown size={14} className="flex-none text-subtle" aria-hidden="true" />
          </>
        }
      >
        {(close) => (
          <>
            <MenuItem onSelect={() => pick("personal", close)}>
              <ProjectBadge name={t("orgs.personal")} size={20} />
              <span className="min-w-0 flex-1 truncate">{t("orgs.personal")}</span>
              <ScopeMark current={scope === "personal"} waiting={waitingIn("personal")} />
            </MenuItem>
            {orgs.map((o) => (
              <MenuItem key={o.id} onSelect={() => pick(o.id, close)}>
                <ProjectBadge name={o.name} size={20} />
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                <ScopeMark current={scope === o.id} waiting={waitingIn(o.id)} />
              </MenuItem>
            ))}
            <MenuSeparator />
            {org && (
              <MenuItem
                icon={<Settings size={15} />}
                onSelect={() => {
                  close();
                  void navigate({ to: "/settings/orgs/$orgId", params: { orgId: org.id } });
                }}
              >
                {t("orgs.settingsOf", { name: org.name })}
              </MenuItem>
            )}
            <MenuItem
              icon={<Plus size={15} />}
              onSelect={() => {
                close();
                void navigate({ to: "/settings/orgs" });
              }}
            >
              {t("orgs.new")}
            </MenuItem>
          </>
        )}
      </Menu>
    </div>
  );
}

function ScopeMark({ current, waiting }: { current: boolean; waiting: boolean }) {
  const { t } = useI18n();
  if (current) return <Check size={14} className="flex-none text-accent" aria-label={t("sidebar.current")} />;
  if (waiting) return <span className="size-1.5 flex-none rounded-full bg-warn" aria-label={t("orgs.waiting")} />;
  return null;
}

/**
 * The person's projects, each with its open threads under it: the one open on the page, and any they unfold.
 * Pinned ones come first, in the server's order, set apart from the rest by a line; the rest sit under the
 * person's own categories, if they made any.
 */
function SidebarProjects({ pathname }: { pathname: string }) {
  const { t } = useI18n();
  // Polled so each project's live work stays current; the home page shares the same query.
  const { data: all = [] } = useQuery({ ...projectsQuery, refetchInterval: 15_000 });
  const { inScope, org, scope } = useOrgScope();
  const projects = inScope(all);
  const categories = useProjectCategories(scope);
  const folded = useFolded();
  const { assign } = useCategoryActions();
  const pin = usePinProject();
  const current = pathname.startsWith("/projects/") ? pathname.split("/")[2] : undefined;
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState<"project" | { categoryFor: Project | null } | null>(null);
  const done = () => setCreating(null);
  const addClass = "flex size-6 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg";

  const row = (p: Project) => (
    <SidebarProject
      key={p.id}
      project={p}
      categories={categories}
      current={p.id === current}
      open={unfolded[p.id] ?? p.id === current}
      onToggle={(open) => setUnfolded((u) => ({ ...u, [p.id]: open }))}
      onNewCategory={() => setCreating({ categoryFor: p })}
      pathname={pathname}
    />
  );
  // Dropped on a heading, a project shows there: a pinned one would stay above, so its pin goes.
  const drop = (id: string, category: ProjectCategory | null) => {
    const project = projects.find((p) => p.id === id);
    if (!project) return;
    if (project.pinned) pin.mutate({ id, pinned: false });
    if ((project.categoryId ?? null) !== (category?.id ?? null)) assign.mutate({ projectId: id, categoryId: category?.id ?? null });
  };
  const { pinned, groups } = groupProjects(projects, categories ?? []);
  const line = pinned.length > 0 && groups.length > 0 && <li aria-hidden="true" className="mx-2 my-1.5 border-t border-line" />;

  return (
    <section aria-labelledby="sidebar-projects" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center justify-between pl-4 pr-2.5 pt-3">
        <h2 id="sidebar-projects" className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-subtle">
          {t("rail.projects")}
        </h2>
        {categories ? (
          <Menu label={t("categories.add")} className={addClass} trigger={<Plus size={15} aria-hidden="true" />}>
            {(close) => (
              <>
                <MenuItem
                  icon={<Plus size={15} />}
                  onSelect={() => {
                    close();
                    setCreating("project");
                  }}
                >
                  {t("sidebar.newProject")}
                </MenuItem>
                <MenuItem
                  icon={<FolderPlus size={15} />}
                  onSelect={() => {
                    close();
                    setCreating({ categoryFor: null });
                  }}
                >
                  {t("categories.new")}
                </MenuItem>
              </>
            )}
          </Menu>
        ) : (
          <button
            type="button"
            aria-label={t("sidebar.newProject")}
            title={t("sidebar.newProject")}
            aria-expanded={creating === "project"}
            onClick={() => setCreating(creating ? null : "project")}
            className={addClass}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      {creating === "project" && <NewProject org={org} onDone={done} />}
      {creating && creating !== "project" && (
        <NewCategory key={creating.categoryFor?.id ?? "new"} organizationId={org?.id ?? null} project={creating.categoryFor} onDone={done} />
      )}
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 pt-1">
        {pinned.map(row)}
        {line}
        {!categories?.length
          ? groups.flatMap((g) => g.projects).map(row)
          : groups.map((g) => {
              const key = g.category?.id ?? otherKey(scope);
              return (
                <CategorySection
                  key={key}
                  group={g}
                  siblings={categories}
                  folded={folded.has(key)}
                  onFold={(f) => setFolded(key, f)}
                  current={current}
                  pinnedHere={pinned.some((p) => g.category !== null && p.categoryId === g.category.id)}
                  onDropProject={(id) => drop(id, g.category)}
                >
                  {row}
                </CategorySection>
              );
            })}
        <SidebarArchived current={current} />
      </ul>
    </section>
  );
}

function SidebarProject({
  project,
  categories,
  current,
  open,
  onToggle,
  onNewCategory,
  pathname,
}: {
  project: Project;
  /** The categories it can be put in; null when the server has none to offer. */
  categories: ProjectCategory[] | null;
  current: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
  onNewCategory: () => void;
  pathname: string;
}) {
  const { t } = useI18n();
  const live = project.live ?? [];
  return (
    <li>
      <div
        {...(categories?.length ? dragProject(project) : undefined)}
        className={cn("group flex h-9 items-center rounded-lg pr-1 text-[13.5px] transition-colors hover:bg-hover", current && pathname === `/projects/${project.id}` && "bg-selected")}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(open ? "nav.hideThreads" : "nav.showThreads", { name: project.name })}
          onClick={() => onToggle(!open)}
          className="flex h-full w-6 flex-none items-center justify-center rounded-l-lg text-subtle hover:text-fg"
        >
          <ChevronRight size={13} className={cn("transition-transform", open && "rotate-90")} aria-hidden="true" />
        </button>
        <Link to="/projects/$projectId" params={{ projectId: project.id }} className={cn("flex h-full min-w-0 flex-1 items-center gap-2 pr-1", current ? "text-fg" : "text-muted group-hover:text-fg")}>
          <ProjectBadge name={project.name} icon={project.icon} color={project.color} size={20} />
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
          <CountMarks {...projectCounts(project)} />
        </Link>
        {categories && <ProjectMenu project={project} categories={categories} onNewCategory={onNewCategory} />}
        {/* Without hover both tools would always show; there an unpinned project is pinned from its menu. */}
        <span className={cn("flex flex-none", categories && !project.pinned && "[@media(hover:none)]:hidden")}>
          <PinButton project={project} />
        </span>
      </div>
      {open && (
        <ul className="mb-1 ml-[18px] flex flex-col gap-px border-l border-line pl-2">
          {live.map((thread) => (
            <SidebarThread key={thread.id} projectId={project.id} thread={thread} active={pathname === `/projects/${project.id}/threads/${thread.id}`} />
          ))}
          {live.length === 0 && <li className="px-2 py-1 text-[12.5px] text-subtle">{t("nav.noLive")}</li>}
          <li>
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              search={{ view: "threads" }}
              className="flex h-7 items-center rounded-md px-2 text-[12.5px] text-subtle hover:bg-hover hover:text-fg"
            >
              {t("nav.allThreads")}
            </Link>
          </li>
        </ul>
      )}
    </li>
  );
}

const THREAD_DOT: Record<LiveThread["state"], string> = {
  working: "animate-pulse bg-accent",
  queued: "bg-subtle",
  waiting: "bg-warn",
  failed: "bg-bad",
  replied: "bg-ok",
};

function SidebarThread({ projectId, thread, active }: { projectId: string; thread: LiveThread; active: boolean }) {
  return (
    <li>
      <Link
        to="/projects/$projectId/threads/$threadId"
        params={{ projectId, threadId: thread.id }}
        aria-current={active ? "page" : undefined}
        title={thread.title}
        className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-fg", active && "bg-selected text-fg")}
      >
        <span className={cn("size-1.5 flex-none rounded-full", THREAD_DOT[thread.state])} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
      </Link>
    </li>
  );
}

/** A name, then the new project opens; in the organization chosen in the switcher, if one is. */
function NewProject({ org, onDone }: { org: Organization | null; onDone: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (name: string) => api.createProject({ name, ...(org && { organizationId: org.id }) }),
    onSuccess: async (project) => {
      onDone();
      await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      await navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  }
  return (
    <form onSubmit={submit} className="flex flex-none flex-col gap-1 px-2 pb-1 pt-1">
      <input
        aria-label={t("projects.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onDone()}
        placeholder={t("projects.name")}
        maxLength={120}
        disabled={create.isPending}
        autoFocus
        className="h-8 w-full rounded-lg border border-edge bg-field px-2.5 text-[13px] text-fg outline-none placeholder:text-subtle focus:border-accent"
      />
      {org && <p className="px-1 text-[11.5px] text-subtle">{t("orgs.newProjectIn", { name: org.name })}</p>}
      {create.error && <p className="px-1 text-xs text-bad">{errorMessage(create.error, t)}</p>}
    </form>
  );
}

function AccountMenu({ user, onSignOut }: { user: SessionUser; onSignOut: () => void }) {
  const { t, locale, setLocale } = useI18n();
  return (
    <Menu
      label={t("rail.account")}
      side="top"
      className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left transition-colors hover:bg-hover"
      panelClassName="w-60"
      trigger={
        <>
          <UserAvatar id={user.id} name={user.name} size={26} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{user.name}</span>
          <MoreHorizontal size={15} className="flex-none text-subtle" aria-hidden="true" />
        </>
      }
    >
      {(close) => (
        <>
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <UserAvatar id={user.id} name={user.name} size={32} />
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium text-fg">{user.name}</span>
              <span className="block truncate text-xs text-subtle">{user.email}</span>
            </span>
          </div>
          {canChooseServer && server && (
            <>
              <MenuSeparator />
              <MenuLabel>
                <span className="flex items-center gap-2">
                  <Server size={13} aria-hidden="true" />
                  {new URL(server).host}
                </span>
              </MenuLabel>
            </>
          )}
          <MenuSeparator />
          <MenuLabel>
            <span className="flex items-center gap-2">
              <Languages size={13} aria-hidden="true" />
              {t("common.language")}
            </span>
          </MenuLabel>
          {LOCALES.map((l) => (
            <MenuItem key={l} onSelect={() => setLocale(l)}>
              <span lang={l} className="min-w-0 flex-1">
                {LOCALE_NAMES[l]}
              </span>
              {l === locale && <Check size={14} className="flex-none text-accent" aria-label={t("sidebar.current")} />}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            icon={<BookOpen size={15} />}
            onSelect={() => {
              close();
              if (platform.name === "web") window.open(DOCS_URL, "_blank", "noopener");
              else void platform.openExternal(DOCS_URL);
            }}
          >
            {t("rail.docs")}
          </MenuItem>
          <MenuItem
            icon={<LogOut size={15} />}
            onSelect={() => {
              close();
              onSignOut();
            }}
          >
            {t("rail.signOut")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

import { useT } from "@myrel/i18n/react";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { FolderPlus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { HomeCoordinator } from "../../components/home-coordinator";
import { NavToggle, PaneHeader } from "../../components/shell/shell";
import { api, homeChatQuery, projectsQuery } from "../../lib/api";
import { useOrgScope } from "../../lib/org-scope";
import { MyrelMark, Button, errorMessage, Input } from "../../lib/ui";

/** A thread open in the home page's main area, in place of the home chat. */
type HomeSearch = { project?: string; thread?: string };

export const Route = createFileRoute("/_app/")({
  validateSearch: (s: Record<string, unknown>): HomeSearch =>
    typeof s.project === "string" && typeof s.thread === "string" ? { project: s.project, thread: s.thread } : {},
  // The projects decide between the chat and the first-project form; the chat starts loading alongside.
  loader: async ({ context }) => {
    await Promise.all([context.queryClient.ensureQueryData(projectsQuery), context.queryClient.prefetchQuery(homeChatQuery)]);
  },
  component: HomePage,
});

/**
 * The home page: the home coordinator's chat over the person's projects in the org switcher's scope
 * (which the app sidebar lists). A thread picked in the ongoing list takes the chat's place, with its address in the URL so
 * the browser's back returns to the chat. Someone without projects yet starts their first one here.
 */
function HomePage() {
  const t = useT();
  const { user } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const open = search.project && search.thread ? { projectId: search.project, threadId: search.thread } : null;
  // Polled so live work and waiting cards stay current; the sidebar shares the same query.
  const { data: all } = useSuspenseQuery({ ...projectsQuery, refetchInterval: 15_000 });
  // The org switcher's scope: the person's own projects or one organization's.
  const { inScope, org } = useOrgScope();
  const projects = inScope(all);
  const header = (
    <PaneHeader>
      <NavToggle />
      <h1 className="text-[15px] font-semibold">{t("nav.home")}</h1>
      {projects.length > 0 && <span className="truncate text-[13px] text-subtle max-sm:hidden">{org ? t("orgs.homeSubtitle", { name: org.name }) : t("home.subtitle")}</span>}
    </PaneHeader>
  );
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The chat takes the header into its own column, so the ongoing panel beside it reaches the top bar. */}
      {projects.length > 0 ? (
        <HomeCoordinator
          projects={projects}
          header={header}
          me={user.id}
          open={open}
          onOpen={(projectId, threadId) => void navigate({ search: { project: projectId, thread: threadId } })}
          onClose={() => void navigate({ search: {} })}
        />
      ) : (
        <>
          {header}
          <FirstProject />
        </>
      )}
    </main>
  );
}

function FirstProject() {
  const t = useT();
  const { org } = useOrgScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: (name: string) => api.createProject({ name, ...(org && { organizationId: org.id }) }),
    onSuccess: async (project) => {
      setName("");
      await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
      await navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-5 py-12 sm:py-20">
        <div className="flex flex-col items-center gap-3 text-center">
          <MyrelMark size={44} />
          <h2 className="text-2xl font-semibold tracking-tight">{t("projects.start")}</h2>
          <p className="max-w-md text-[13px] text-subtle">{t("projects.intro")}</p>
        </div>
        <form onSubmit={onSubmit} className="flex gap-2">
          <label htmlFor="project-name" className="sr-only">
            {t("projects.name")}
          </label>
          <Input
            id="project-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("projects.name")}
            maxLength={120}
            className="h-10"
            autoFocus
          />
          <Button type="submit" disabled={create.isPending || !name.trim()} className="h-10">
            <FolderPlus size={16} aria-hidden="true" />
            {t("projects.create")}
          </Button>
        </form>
        {create.error && <p className="text-sm text-bad">{errorMessage(create.error, t)}</p>}
      </div>
    </div>
  );
}

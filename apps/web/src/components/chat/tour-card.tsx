import { useI18n } from "@myrel/i18n/react";
import type { Project, ProjectTour } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Telescope } from "lucide-react";
import { api, tourQuery } from "../../lib/api";
import { Button, errorMessage, GhostButton } from "../../lib/ui";

/**
 * Once per project, after a repository or folder is connected and while it has no instructions or notes:
 * offers a thread that reads the project and proposes both. The server says when it is due.
 */
export function TourCard({ project }: { project: Project }) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const tour = useQuery({ ...tourQuery(project.id), enabled: project.role !== "member" && !project.archivedAt });
  const answered = () => queryClient.setQueryData<ProjectTour>(tourQuery(project.id).queryKey, { due: false });
  // It may have been answered meanwhile, by someone else.
  const onError = () => queryClient.invalidateQueries({ queryKey: tourQuery(project.id).queryKey });
  const start = useMutation({
    mutationFn: () => api.startProjectTour(project.id, { language: locale }),
    onSuccess: async ({ threadId }) => {
      await navigate({ to: "/projects/$projectId/threads/$threadId", params: { projectId: project.id, threadId } });
      answered();
    },
    onError,
  });
  const dismiss = useMutation({ mutationFn: () => api.dismissProjectTour(project.id), onSuccess: answered, onError });
  if (!tour.data?.due) return null;
  const busy = start.isPending || dismiss.isPending;
  const error = start.error ?? dismiss.error;

  return (
    <section aria-label={t("tour.title")} className="flex flex-col gap-3 rounded-xl border border-accent/40 bg-accent-soft/30 p-3.5 text-left text-[13px]">
      <div className="flex items-start gap-2.5">
        <Telescope size={16} className="mt-0.5 flex-none text-accent" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium text-fg">{t("tour.title")}</span>
          <span className="text-muted">{t("tour.body")}</span>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-xs text-bad">
          {errorMessage(error, t)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <GhostButton type="button" disabled={busy} onClick={() => dismiss.mutate()}>
          {t("tour.later")}
        </GhostButton>
        <Button type="button" disabled={busy} onClick={() => start.mutate()} className="h-8 text-[13px]">
          {t(start.isPending ? "tour.starting" : "tour.start")}
        </Button>
      </div>
    </section>
  );
}

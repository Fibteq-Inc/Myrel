import { useT } from "@myrel/i18n/react";
import { type CheckModels, modelsOf, REVIEW_CLIS, type ReviewModels } from "@myrel/protocol";
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { cliName } from "../../../components/chat/cli-picker";
import { EvaluatorPicker, mergeClis } from "../../../components/evaluator-picker";
import { HomeSettingsSections } from "../../../components/home-settings";
import { Notice, Section, Select } from "../../../components/settings";
import { api, meQuery, runnersQuery } from "../../../lib/api";
import { errorMessage } from "../../../lib/ui";

export const Route = createFileRoute("/_app/settings/agents")({
  component: AgentSettings,
});

/**
 * What the person's agents do across their projects: the home page's coordinator and its morning
 * summary, then, folded under Advanced, the defaults that projects without their own fall back on
 * (the CLIs that do checks, the model that approves commands).
 */
function AgentSettings() {
  const t = useT();
  const { data: me } = useSuspenseQuery(meQuery);
  return (
    <>
      <HomeSettingsSections />
      <details className="space-y-10 border-t border-line pt-6">
        <summary className="cursor-pointer text-[13px] text-accent">{t("settings.advanced")}</summary>
        <div className="mt-6 space-y-10">
          <EvaluatorSection value={me.checkModels ?? {}} />
          <ReviewModelSection value={me.reviewModels ?? {}} />
        </div>
      </details>
    </>
  );
}

/**
 * The CLIs that may judge the visual checks of this person's projects that list none (CheckModels),
 * from the CLIs of their computers; each change saves.
 */
function EvaluatorSection({ value }: { value: CheckModels }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: runners = [] } = useQuery(runnersQuery);
  const save = useMutation({
    mutationFn: (next: CheckModels) => api.setCheckModels(next),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  });
  return (
    <Section title={t("evaluator.title")} description={t("evaluator.accountHint")}>
      <EvaluatorPicker
        clis={mergeClis(runners.map((r) => r.clis))}
        value={save.isPending ? (save.variables ?? value) : value}
        onChange={(next) => save.mutate(next)}
        disabled={save.isPending}
      />
      {save.error && <Notice>{errorMessage(save.error, t)}</Notice>}
    </Section>
  );
}

/** The models that judge CLIs' commands at auto access in this person's projects that pick none; each change saves. */
function ReviewModelSection({ value }: { value: ReviewModels }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: runners = [] } = useQuery(runnersQuery);
  const save = useMutation({
    mutationFn: (next: ReviewModels) => api.setReviewModels(next),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  });
  const saved = save.isPending ? (save.variables ?? value) : value;
  return REVIEW_CLIS.map((cli) => {
    const models = modelsOf(cli, runners);
    const picked = saved[cli];
    if (models.length === 0 && !picked) return null;
    const title = t("reviewModel.title", { cli: cliName(cli) });
    return (
      <Section key={cli} title={title} description={t("reviewModel.accountHint")}>
        <div className="max-w-80">
          <Select
            aria-label={title}
            value={picked ?? ""}
            disabled={save.isPending}
            onChange={(e) => {
              const { [cli]: _, ...rest } = saved;
              save.mutate(e.target.value ? { ...rest, [cli]: e.target.value } : rest);
            }}
          >
            <option value="">{t("reviewModel.accountDefault")}</option>
            {/* A pick no computer lists any more stays visible until it is changed. */}
            {picked && !models.some((m) => m.id === picked) && <option value={picked}>{picked}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
        {save.error && <Notice>{errorMessage(save.error, t)}</Notice>}
      </Section>
    );
  });
}


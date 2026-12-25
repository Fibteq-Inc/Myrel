import { ApiError } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import type { ThreadSuggestions } from "@myrel/protocol";
import { Link } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { ChevronRight, CircleCheck, CircleSlash, ListPlus, LoaderCircle, Play } from "lucide-react";
import { useId } from "react";
import { api } from "../../lib/api";
import { Button, cn, errorMessage, GhostButton } from "../../lib/ui";

/**
 * Work Myrel suggests, each line a thread of its own: started one by one or all at once, as the
 * viewer's own ask. The brief is shown whole, since it is what they ask for by starting it.
 */
export function ThreadSuggestionsCard({ card, projectId, messageId }: { card: ThreadSuggestions; projectId: string; messageId: string }) {
  const t = useT();
  const titleId = useId();
  const start = useMutation({ mutationFn: (threads: number[]) => api.startSuggestedThreads(projectId, messageId, threads) });
  const dismiss = useMutation({ mutationFn: () => api.dismissSuggestedThreads(projectId, messageId) });

  const left = card.threads.flatMap((s, i) => (s.threadId ? [] : [i]));
  const open = card.state === "open" && left.length > 0;
  const busy = start.isPending || dismiss.isPending;
  const error = start.error ?? dismiss.error;

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={cn("flex flex-col gap-3 rounded-xl border p-3.5", open ? "border-accent/40 bg-accent-soft/30" : "border-line bg-raised")}
    >
      <div className={cn("flex items-center gap-2 text-xs", open ? "text-accent" : "text-subtle")}>
        {open ? (
          <ListPlus size={14} aria-hidden="true" />
        ) : left.length ? (
          <CircleSlash size={14} aria-hidden="true" />
        ) : (
          <CircleCheck size={14} aria-hidden="true" />
        )}
        {t(open ? "threadSuggestions.title" : left.length ? "threadSuggestions.dismissed" : "threadSuggestions.done")}
      </div>
      <div id={titleId} className="text-[13px] text-body">
        {card.intro}
      </div>

      <ul className="flex flex-col gap-2">
        {card.threads.map((s, i) => {
          const starting = start.isPending && start.variables.includes(i);
          return (
            <li
              key={i}
              className={cn("flex items-start gap-3 rounded-lg border border-edge bg-panel px-3 py-2.5", !open && !s.threadId && "opacity-60")}
            >
              <div className="min-w-0 flex-1">
                <p className="break-words font-medium text-fg">{s.title}</p>
                <p className="whitespace-pre-wrap break-words text-[13px] text-muted">{s.brief}</p>
              </div>
              {s.threadId ? (
                <Link
                  to="/projects/$projectId/threads/$threadId"
                  params={{ projectId, threadId: s.threadId }}
                  aria-label={t("threadSuggestions.openOne", { title: s.title })}
                  className="inline-flex h-8 flex-none items-center gap-1 text-[13px] font-medium text-accent hover:underline"
                >
                  {t("threadSuggestions.open")}
                  <ChevronRight size={14} aria-hidden="true" />
                </Link>
              ) : (
                open && (
                  <GhostButton
                    type="button"
                    className="flex-none"
                    disabled={busy}
                    aria-label={t("threadSuggestions.startOne", { title: s.title })}
                    onClick={() => start.mutate([i])}
                  >
                    {starting ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    {t(starting ? "threadSuggestions.starting" : "threadSuggestions.start")}
                  </GhostButton>
                )
              )}
            </li>
          );
        })}
      </ul>

      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error instanceof ApiError && error.status === 404 ? t("threadSuggestions.answered") : errorMessage(error, t)}
        </p>
      )}
      {open && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-40 flex-1 text-xs text-subtle">{t("threadSuggestions.note")}</p>
          <GhostButton type="button" className="flex-none" disabled={busy} onClick={() => dismiss.mutate()}>
            {t("threadSuggestions.notNow")}
          </GhostButton>
          {left.length > 1 && (
            <Button type="button" className="h-8 flex-none" disabled={busy} onClick={() => start.mutate(left)}>
              {t("threadSuggestions.startAll", { count: left.length })}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

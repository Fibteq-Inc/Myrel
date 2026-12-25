import { ownWorkspaces } from "@myrel/client";
import { useI18n, useT } from "@myrel/i18n/react";
import type { Project } from "@myrel/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { GitBranch, SquareTerminal } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { api, runnersQuery, workspacesQuery } from "../lib/api";
import { Button, cn, errorMessage, GhostButton, Input, useRelativeTime } from "../lib/ui";

/** The project's folders on the viewer's own computers that have Claude Code. */
function useOwnComputers(project: Project) {
  const { data: workspaces = [] } = useQuery(workspacesQuery(project.id));
  const { data: runners = [] } = useQuery(runnersQuery);
  const own = ownWorkspaces(workspaces, runners.map((r) => r.id));
  return runners.filter((r) => own.some((w) => w.runnerId === r.id) && r.clis.some((c) => c.id === "claude"));
}

/** Opens the viewer's own Claude Code sessions, to continue one as a thread. Null without a computer in the project. */
export function CliSessionsButton({ project }: { project: Project }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const computers = useOwnComputers(project);
  if (!computers.length || project.archivedAt) return null;
  return (
    <>
      <GhostButton type="button" onClick={() => setOpen(true)} className="self-start">
        <SquareTerminal size={14} aria-hidden="true" />
        {t("cliSessions.open")}
      </GhostButton>
      {open && <CliSessionsDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

function CliSessionsDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const relativeTime = useRelativeTime();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const computers = useOwnComputers(project);
  const [picked, setPicked] = useState<string | null>(null);
  const runner = computers.find((r) => r.id === picked) ?? computers.find((r) => r.online) ?? computers[0];
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const supported = !!runner?.features.includes("cli-sessions");
  // Read from the computer each time it opens, and dropped with the dialog: it is nobody else's to see.
  const list = useQuery({
    queryKey: ["runners", runner?.id, "cli-sessions", project.id],
    queryFn: () => api.listCliSessions(project.id, runner!.id),
    enabled: !!runner?.online && supported,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const start = useMutation({
    mutationFn: () =>
      api.importCliSession(project.id, { runnerId: runner!.id, sessionId: sessionId!, language: locale, ...(name.trim() && { title: name.trim() }), ...(note.trim() && { note: note.trim() }) }),
    onSuccess: ({ threadId }) => navigate({ to: "/projects/$projectId/threads/$threadId", params: { projectId: project.id, threadId } }),
  });
  const sessions = list.data?.sessions ?? [];
  const chosen = sessions.some((s) => s.id === sessionId);
  const busy = start.isPending;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (chosen && !busy) start.mutate();
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onCancel={(e) => busy && e.preventDefault()}
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
      className="m-auto max-h-[min(720px,calc(100dvh-32px))] w-[min(560px,calc(100vw-32px))] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60"
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1.5">
          <h2 id={`${id}-title`} className="text-[15px] font-semibold">
            {t("cliSessions.title")}
          </h2>
          <p className="text-[13px] text-muted">{t("cliSessions.body")}</p>
        </div>

        {computers.length > 1 && (
          <label className="flex flex-col gap-1.5 text-[13px]">
            <span className="text-muted">{t("cliSessions.computer")}</span>
            <select
              value={runner?.id}
              disabled={busy}
              onChange={(e) => {
                setPicked(e.target.value);
                setSessionId(null);
              }}
              className="ui-select h-9 min-w-0 rounded-lg border border-edge bg-panel px-2.5 text-[13px] text-fg outline-none focus:border-accent"
            >
              {computers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {!runner ? null : !runner.online ? (
          <p className="text-[13px] text-subtle">{t("cliSessions.offline", { computer: runner.name })}</p>
        ) : !supported ? (
          <p className="text-[13px] text-subtle">{t("cliSessions.oldRunner", { computer: runner.name, command: "npx myrel-runner@latest update" })}</p>
        ) : list.isPending ? (
          <p role="status" className="text-[13px] text-subtle">
            {t("cliSessions.loading")}
          </p>
        ) : list.error ? (
          <p role="alert" className="text-[13px] text-bad">
            {errorMessage(list.error, t)}
          </p>
        ) : !sessions.length ? (
          <p className="text-[13px] text-subtle">{t("cliSessions.empty")}</p>
        ) : (
          <>
            <fieldset disabled={busy} className="flex min-w-0 flex-col">
              <legend className="sr-only">{t("cliSessions.pick")}</legend>
              <div className="flex max-h-64 flex-col overflow-y-auto rounded-xl border border-line">
                {sessions.map((s) => (
                  <label
                    key={s.id}
                    className={cn(
                      "flex cursor-pointer items-start gap-2.5 border-line px-3 py-2.5 text-[13px] has-focus-visible:bg-hover [&+&]:border-t",
                      s.id === sessionId ? "bg-accent-soft/30" : "hover:bg-hover",
                    )}
                  >
                    <input type="radio" name={`${id}-session`} checked={s.id === sessionId} onChange={() => setSessionId(s.id)} className="mt-0.5 flex-none accent-accent" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="line-clamp-2 break-words text-fg">{s.title}</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
                        <time dateTime={s.at} className="flex-none">
                          {relativeTime(s.at)}
                        </time>
                        {s.branch && (
                          <>
                            <GitBranch size={12} className="flex-none" aria-hidden="true" />
                            <span className="truncate font-mono">{s.branch}</span>
                          </>
                        )}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex flex-col gap-1.5 text-[13px]">
              <span className="text-muted">{t("cliSessions.name")}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={busy} placeholder={t("cliSessions.namePlaceholder")} autoComplete="off" />
              <span className="text-xs text-subtle">{t("cliSessions.nameHint")}</span>
            </label>
            <label className="flex flex-col gap-1.5 text-[13px]">
              <span className="text-muted">{t("cliSessions.note")}</span>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} disabled={busy} placeholder={t("cliSessions.notePlaceholder")} autoComplete="off" />
            </label>
            <p className="text-xs text-subtle">
              {t("cliSessions.shared")} {t("cliSessions.uncommitted")}
            </p>
          </>
        )}

        {start.error && (
          <p role="alert" className="text-[13px] text-bad">
            {errorMessage(start.error, t)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <GhostButton type="button" className="h-9" onClick={onClose} disabled={busy}>
            {t("deleteProject.cancel")}
          </GhostButton>
          <Button type="submit" disabled={!chosen || busy}>
            {t(busy ? "cliSessions.starting" : "cliSessions.start")}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

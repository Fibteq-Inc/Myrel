import { useI18n, useT } from "@myrel/i18n/react";
import { mayShareThread, sharedThreadUrl, type Thread } from "@myrel/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Link2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, server } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useProjectContext } from "../../lib/project-context";
import { Button, cn, errorMessage, GhostButton, Input } from "../../lib/ui";
import { SharedEntries } from "../shared-entries";

/**
 * The thread's link in the header: for those who may share it a way to do so, and once it is shared a
 * mark every member sees, which says who shared it and when. `roomy`: the mark has room for its word.
 * Older servers send no `share` and have no links.
 */
export function ShareButton({ thread, me, roomy }: { thread: Thread; me: string; roomy: boolean }) {
  const t = useT();
  const { project } = useProjectContext();
  const [open, setOpen] = useState(false);
  const may = mayShareThread(thread, me, project.role);
  if (thread.share === undefined || project.archivedAt || (!thread.share && !may && !open)) return null;
  const shared = !!thread.share;
  const label = t(shared ? "share.sharedTitle" : "share.button");
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
        className={cn(
          "flex h-8 flex-none items-center justify-center gap-1.5 rounded-lg text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent",
          shared ? "bg-accent-soft text-accent hover:bg-hover" : "text-muted hover:bg-hover hover:text-fg",
          shared && roomy ? "px-2" : "w-8",
        )}
      >
        <Link2 size={16} aria-hidden="true" />
        {shared && roomy && <span aria-hidden="true">{t("share.shared")}</span>}
      </button>
      {open && <ShareDialog thread={thread} may={may} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareDialog({ thread, may, onClose }: { thread: Thread; may: boolean; onClose: () => void }) {
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [updating, setUpdating] = useState(false);
  // What the last action did, said once under the link.
  const [note, setNote] = useState<string | null>(null);
  const share = thread.share;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // The sharing ended, here or by someone else: nothing is left to show.
  const was = useRef(share);
  useEffect(() => {
    if (was.current && !share) onClose();
    was.current = share;
  }, [share, onClose]);

  const looking = may && (!share || updating);
  return (
    <dialog
      ref={ref}
      aria-labelledby="share-title"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="m-auto w-[min(620px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-line bg-ground p-0 text-fg shadow-2xl backdrop:bg-black/60"
    >
      <div className="flex max-h-[min(760px,calc(100dvh-48px))] flex-col gap-4 p-5">
        <h2 id="share-title" className="text-[15px] font-semibold">
          {share && updating ? t("share.updateTitle") : t("share.title")}
        </h2>
        {looking ? (
          <Look
            thread={thread}
            onDone={(copied) => {
              setNote(t(share ? "share.updated" : copied ? "share.createdCopied" : "share.created"));
              setUpdating(false);
            }}
            onCancel={() => (share ? setUpdating(false) : onClose())}
          />
        ) : share ? (
          <>
            <Lines>
              <p>{t("share.by", { name: share.byName, time: formatDateTime(share.at, locale) })}</p>
              <p>{t("share.asOf", { time: formatDateTime(share.updatedAt, locale) })}</p>
              <p>{may ? t("share.who") : t("share.memberHint")}</p>
            </Lines>
            {may ? (
              <LinkControls thread={thread} note={note} onNote={setNote} onUpdate={() => setUpdating(true)} onClose={onClose} />
            ) : (
              <div className="flex justify-end">
                <GhostButton type="button" className="h-9" onClick={onClose}>
                  {t("common.close")}
                </GhostButton>
              </div>
            )}
          </>
        ) : null}
      </div>
    </dialog>
  );
}

function Lines({ children }: { children: ReactNode }) {
  return <div className="space-y-1.5 text-[13px] leading-relaxed text-muted">{children}</div>;
}

/** What the link will show, to look over before it is made or updated. */
function Look({ thread, onDone, onCancel }: { thread: Thread; onDone: (copied: boolean) => void; onCancel: () => void }) {
  const t = useT();
  const update = !!thread.share;
  const preview = useQuery({
    queryKey: ["share-preview", server, thread.projectId, thread.id],
    queryFn: () => api.sharePreview(thread.projectId, thread.id),
    // Always what the thread holds now, and still while someone reads it.
    staleTime: Infinity,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (upTo: number) => api.shareThread(thread.projectId, thread.id, { upTo }),
    onSuccess: async (link) => {
      const copied = !update && (await copy(linkUrl(link.token)));
      onDone(copied);
    },
  });
  const entries = preview.data?.entries;
  return (
    <>
      <Lines>
        {update ? (
          <p>{t("share.updateHint")}</p>
        ) : (
          <>
            <p>{t("share.who")}</p>
            <p>{t("share.what")}</p>
          </>
        )}
        <p>{t("share.check")}</p>
      </Lines>
      <section
        aria-label={t("share.preview")}
        // Scrolls by keyboard too.
        tabIndex={0}
        className="min-h-32 flex-1 overflow-y-auto overscroll-contain rounded-xl border border-line bg-sunken p-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {preview.error ? (
          <p role="alert" className="text-[13px] text-bad">
            {errorMessage(preview.error, t)}
          </p>
        ) : preview.data ? (
          <>
            <h3 className="mb-5 text-base font-semibold">{preview.data.title}</h3>
            <SharedEntries entries={preview.data.entries} />
          </>
        ) : (
          <p className="text-[13px] text-muted">{t("common.loading")}</p>
        )}
      </section>
      {save.error && (
        <p role="alert" className="text-[13px] text-bad">
          {errorMessage(save.error, t)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <GhostButton type="button" className="h-9" onClick={onCancel} disabled={save.isPending}>
          {t(update ? "share.back" : "common.cancel")}
        </GhostButton>
        <Button type="button" disabled={!entries?.length || save.isPending} onClick={() => preview.data && save.mutate(preview.data.upTo)}>
          {save.isPending ? t(update ? "share.updating" : "share.creating") : t(update ? "share.updateConfirm" : "share.create")}
        </Button>
      </div>
    </>
  );
}

/** The link of a shared thread: copy it, bring it up to date, or end it. */
function LinkControls({
  thread,
  note,
  onNote,
  onUpdate,
  onClose,
}: {
  thread: Thread;
  note: string | null;
  onNote: (note: string) => void;
  onUpdate: () => void;
  onClose: () => void;
}) {
  const t = useT();
  // Never kept: stopped and shared again, the thread has another link.
  const link = useQuery({
    queryKey: ["thread-share", server, thread.projectId, thread.id],
    queryFn: () => api.threadShareLink(thread.projectId, thread.id),
    staleTime: 0,
    gcTime: 0,
  });
  const stop = useMutation({ mutationFn: () => api.unshareThread(thread.projectId, thread.id), onSuccess: onClose });
  const url = link.data ? linkUrl(link.data.token) : "";
  const error = link.error ?? stop.error;
  return (
    <>
      <div className="flex gap-2">
        <Input readOnly value={url} aria-label={t("share.link")} placeholder={t("common.loading")} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 font-mono !text-xs" />
        <Button type="button" className="flex-none" disabled={!url} onClick={async () => onNote(t((await copy(url)) ? "share.copied" : "share.copyFailed"))}>
          <Copy size={15} aria-hidden="true" />
          {t("share.copy")}
        </Button>
      </div>
      <p role="status" className="min-h-5 text-[13px] text-muted">
        {note}
      </p>
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {errorMessage(error, t)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <p className="text-xs text-subtle max-sm:basis-full sm:flex-1">{t("share.stopHint")}</p>
        <GhostButton type="button" className="h-9 !text-bad" disabled={stop.isPending} onClick={() => stop.mutate()}>
          {t(stop.isPending ? "share.stopping" : "share.stop")}
        </GhostButton>
        <GhostButton type="button" className="h-9" onClick={onUpdate} disabled={stop.isPending}>
          {t("share.update")}
        </GhostButton>
      </div>
    </>
  );
}

const linkUrl = (token: string) => sharedThreadUrl(server || location.origin, token);

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

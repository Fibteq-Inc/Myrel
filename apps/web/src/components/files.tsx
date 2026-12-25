import { useT } from "@myrel/i18n/react";
import { ApiError, codeLanguage, displayName, fileKind, formatFileSize, subtitleFor } from "@myrel/client";
import { type Attachment, MAX_TEXT_FILE_SIZE, type ProjectFile } from "@myrel/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Copy, Download, LoaderCircle, Maximize2, Paperclip, X } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, membersQuery } from "../lib/api";
import { CodeTokens, lineClass, useCodeLines } from "../lib/highlight";
import { nextPreviewText, type PreviewText, previewTextFor } from "../lib/preview-text";
import { cn, IconButton, useRelativeTime } from "../lib/ui";
import { FileIcon } from "./file-previews/file-icon";
import { AudioView, CsvView, DownloadButton, FileCard, HtmlView, useDownloadUrl, useMediaUrl, VideoView, ZipView } from "./file-previews/views";
import { ImageViewer } from "./image-viewer";
import { useProjectIds, useProjectView } from "./project-view";

export { displayName, FileIcon };
export const formatSize = formatFileSize;

/** The PDF viewer brings pdf.js with it, so it loads only when a PDF opens. */
const PdfView = lazy(() => import("./file-previews/pdf-view"));

/** Whether a file shows as a picture: by its type, or by its name when the type says otherwise. */
export function isImageFile(path: string, contentType = "") {
  return fileKind(path, contentType) === "image";
}

/**
 * Files on a message, as chips. A picture opens straight in the full-screen viewer (which leads
 * on to the files tab); other files open in the project's files tab. Outside a project's pages
 * (the home chat), `project` says whose files they are.
 */
export function AttachmentList({ attachments, project }: { attachments?: Attachment[]; project?: string }) {
  const { go } = useProjectView();
  const navigate = useNavigate();
  const ids = useProjectIds();
  const projectId = project ?? ids.projectId;
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const openInFiles = (path: string) =>
    project
      ? void navigate({ to: "/projects/$projectId", params: { projectId: project }, search: { view: "files", item: path } })
      : go("files", { item: path });
  if (!attachments?.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {viewing &&
        projectId &&
        createPortal(
          <ImageFileViewer
            projectId={projectId}
            path={viewing.path}
            contentType={viewing.contentType}
            onClose={() => setViewing(null)}
            onOpenInFiles={() => {
              setViewing(null);
              openInFiles(viewing.path);
            }}
          />,
          document.body,
        )}
      {attachments.map((a) => (
        <button
          type="button"
          key={a.path}
          onClick={() => (projectId && isImageFile(a.path, a.contentType) ? setViewing(a) : openInFiles(a.path))}
          className="flex max-w-[260px] items-center gap-2 rounded-lg border border-edge bg-raised px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-hover"
        >
          <FileIcon path={a.path} contentType={a.contentType} />
          <span className="truncate">{displayName(a.path)}</span>
          <span className="flex-none text-xs text-subtle">{formatSize(a.size)}</span>
        </button>
      ))}
    </div>
  );
}

type PendingItem = { id: string; name: string; file?: ProjectFile; error?: string };

/**
 * Files picked in the composer, before sending. With `onInline`, items that
 * `canInline` (a long paste turned into a file) offer to go back into the
 * message as text.
 */
export function PendingAttachments<T extends PendingItem>({
  items,
  onRemove,
  onInline,
  canInline,
}: {
  items: T[];
  onRemove: (id: string) => void;
  onInline?: (id: string) => void;
  canInline?: (item: T) => boolean;
}) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-1 pb-2">
      {items.map((item) => (
        <span
          key={item.id}
          className={`flex max-w-[320px] items-center gap-2 rounded-lg border bg-panel py-1 pl-2.5 pr-1 text-[13px] ${
            item.error ? "border-bad/60 text-bad" : "border-edge"
          }`}
          title={item.error}
        >
          {item.file ? (
            <Paperclip size={13} className="flex-none text-muted" aria-hidden="true" />
          ) : !item.error ? (
            <LoaderCircle size={13} className="flex-none animate-spin text-muted" aria-hidden="true" />
          ) : null}
          <span className="truncate">{item.name}</span>
          {onInline && canInline?.(item) && (
            <button
              type="button"
              onClick={() => onInline(item.id)}
              className="flex-none rounded px-1 text-xs text-accent hover:bg-hover"
            >
              {t("composer.insertAsText")}
            </button>
          )}
          <button
            type="button"
            onClick={() => onRemove(item.id)}
            aria-label={t("files.remove", { name: item.name })}
            className="rounded p-0.5 text-subtle hover:bg-hover hover:text-fg"
          >
            <X size={13} />
          </button>
        </span>
      ))}
    </div>
  );
}

type FileSource = { projectId: string; path: string; contentType?: string; local?: { threadId?: string } };

/**
 * A file's content, fetched with the API client so bearer-token apps can preview too: a project
 * file, or with `local`, one in the project's folders on a computer (see api.getLocalFile).
 */
function useFileContent({ projectId, path, contentType, local }: FileSource) {
  const blob = useQuery({
    queryKey: local ? ["projects", projectId, "local-file", local.threadId ?? null, path] : ["projects", projectId, "file", path],
    queryFn: () => (local ? api.getLocalFile(projectId, path, local.threadId) : api.getFile(projectId, path)),
    staleTime: 5_000,
    retry: local ? false : undefined,
  });
  const type = contentType ?? blob.data?.type ?? "";
  const data = blob.data;
  const named = fileKind(path, type);
  // Showing tens of megabytes of text would freeze the page; the file is offered as a download.
  const tooLarge = !!data && data.size > MAX_TEXT_FILE_SIZE && TEXT_KINDS.has(named);
  const kind = tooLarge ? "other" : named;
  // For <img>, <video> and <audio>; media stored with another type still plays: it gets its type
  // from the name. Links people can open or save use downloadUrl (see useMediaUrl).
  const url = useMediaUrl(data, path, type);
  const downloadUrl = useDownloadUrl(data);
  return { blob, data, type, kind, tooLarge, url, downloadUrl };
}

function loadError(t: ReturnType<typeof useT>, error: unknown) {
  return error instanceof ApiError && error.status !== 404 && error.status < 500 ? error.message : t("files.loadFailed");
}

/** A picture over the whole screen, loading it first (see ImageViewer). */
export function ImageFileViewer({ onClose, onOpenInFiles, ...source }: FileSource & { onClose: () => void; onOpenInFiles?: () => void }) {
  const t = useT();
  const { blob, url, downloadUrl } = useFileContent(source);
  return (
    <ImageViewer
      url={url}
      downloadUrl={downloadUrl}
      name={displayName(source.path)}
      error={blob.isError ? loadError(t, blob.error) : undefined}
      onClose={onClose}
      onOpenInFiles={onOpenInFiles}
    />
  );
}

const TEXT_KINDS = new Set(["text", "markdown", "csv", "html"]);

/**
 * A file's preview with its own header: the folders above it (clickable with `onFolder`), its name,
 * size, date and who wrote it, a Preview/Code switch for Markdown, CSV and HTML, and copy, full
 * screen, download and close. The files tab adds previous/next (`onStep`, also ← →) and its menu.
 */
export function FilePreview({
  projectId,
  path,
  contentType,
  local,
  onClose,
  file,
  onStep,
  onFolder,
  actions,
  siblings,
}: FileSource & {
  onClose?: () => void;
  /** The file's record in the project: its size, date and author go in the header. */
  file?: ProjectFile;
  onStep?: (dir: 1 | -1) => void;
  onFolder?: (folder: string) => void;
  actions?: ReactNode;
  /** The project's file paths, to find a video's subtitles next to it. */
  siblings?: string[];
}) {
  const t = useT();
  const relative = useRelativeTime();
  const { blob, data, type, kind, tooLarge, url, downloadUrl } = useFileContent({ projectId, path, contentType: contentType ?? file?.contentType, local });
  const members = useQuery({ ...membersQuery(projectId), enabled: !!file && file.updatedByKind === "user" });
  // The text stays on screen while a refetch (on window focus too) reads the file again: clearing it
  // first emptied the preview for a moment and its scroll went back to the top.
  const [loaded, setLoaded] = useState<PreviewText | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [raw, setRaw] = useState(false);
  const [pixels, setPixels] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    setRaw(false);
    setPixels(null);
  }, [path]);
  useEffect(() => {
    if (!blob.data || !TEXT_KINDS.has(kind)) return;
    let live = true;
    void blob.data.text().then((text) => live && setLoaded((old) => nextPreviewText(old, path, text)));
    return () => {
      live = false;
    };
  }, [blob.data, kind, path]);
  const text = TEXT_KINDS.has(kind) ? previewTextFor(loaded, path) : null;

  // ← → step through the folder, unless someone is typing or a window is open over the preview.
  useEffect(() => {
    if (!onStep) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true], [role=tree], dialog[open], video, audio")) return;
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      onStep(e.key === "ArrowRight" ? 1 : -1);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onStep]);

  const name = displayName(path);
  const folders = path.split("/").slice(0, -1);
  const author = file
    ? file.updatedByKind === "user"
      ? t("files.uploadedBy", { name: members.data?.find((m) => m.id === file.updatedBy)?.name ?? t("files.someone") })
      : t("files.writtenByMyrel")
    : null;
  const meta = [
    file ? formatFileSize(file.size) : data ? formatFileSize(data.size) : null,
    pixels ? `${pixels.w} × ${pixels.h}` : null,
    file ? relative(file.updatedAt) : null,
    author,
  ]
    .filter(Boolean)
    .join(" · ");
  const subtitle = kind === "video" && siblings ? subtitleFor(path, siblings) : undefined;
  const download = downloadUrl ? <DownloadButton url={downloadUrl} name={name} label={t("files.download")} /> : null;
  const switchable = text !== null && (kind === "markdown" || kind === "csv" || kind === "html");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 flex-none items-center gap-1 border-b border-line bg-ground py-1.5 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          {folders.length > 0 && (
            <nav aria-label={t("files.folderPath")} className="flex min-w-0 items-center gap-0.5 overflow-hidden whitespace-nowrap text-[11.5px] text-subtle">
              {folders.map((part, i) => {
                const folder = folders.slice(0, i + 1).join("/");
                return (
                  <span key={folder} className="flex min-w-0 items-center gap-0.5">
                    {i > 0 && <ChevronRight size={11} className="flex-none" aria-hidden="true" />}
                    {onFolder ? (
                      <button type="button" onClick={() => onFolder(folder)} className="truncate rounded px-0.5 hover:bg-hover hover:text-fg">
                        {part}
                      </button>
                    ) : (
                      <span className="truncate">{part}</span>
                    )}
                  </span>
                );
              })}
            </nav>
          )}
          <div className="flex min-w-0 items-center gap-2">
            {!folders.length && <FileIcon path={path} contentType={type} />}
            <span className="min-w-0 truncate font-medium text-fg" title={path}>
              {name}
            </span>
          </div>
          {meta && <p className="truncate text-[11.5px] text-subtle">{meta}</p>}
        </div>
        {switchable && (
          <div role="group" aria-label={t("files.viewAs")} className="mr-1 hidden flex-none rounded-lg border border-edge p-0.5 sm:inline-flex">
            {[false, true].map((code) => (
              <button
                key={String(code)}
                type="button"
                aria-pressed={raw === code}
                onClick={() => setRaw(code)}
                className={cn("rounded-md px-2 py-0.5 text-xs", raw === code ? "bg-hover text-fg" : "text-muted hover:text-fg")}
              >
                {code ? (kind === "csv" ? t("files.asText") : t("files.asCode")) : kind === "csv" ? t("files.asTable") : t("files.asPreview")}
              </button>
            ))}
          </div>
        )}
        {text !== null && <CopyFileButton text={text} />}
        {url && kind === "image" && (
          <IconButton type="button" onClick={() => setFullscreen(true)} aria-label={t("files.openFullscreen")} title={t("files.openFullscreen")}>
            <Maximize2 size={16} />
          </IconButton>
        )}
        {downloadUrl && (
          <a
            href={downloadUrl}
            download={name}
            aria-label={t("files.download")}
            title={t("files.download")}
            className="inline-flex size-9 flex-none items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
          >
            <Download size={16} />
          </a>
        )}
        {actions}
        {onClose && (
          <IconButton type="button" onClick={onClose} aria-label={t("files.closePreview")} title={t("files.closePreview")}>
            <X size={16} />
          </IconButton>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className={cn("min-h-0 flex-1", kind === "pdf" && url ? "flex flex-col" : "overflow-auto")}>
          {blob.isPending && <p className="p-5 text-[13px] text-subtle">{t("files.loading")}</p>}
          {blob.isError && <p className="p-5 text-[13px] text-bad">{loadError(t, blob.error)}</p>}
          {url && kind === "image" && (
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              title={t("files.openFullscreen")}
              className="flex min-h-full w-full cursor-zoom-in items-center justify-center p-5"
            >
              <img
                src={url}
                alt={name}
                onLoad={(e) => setPixels({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                className="max-w-full bg-[conic-gradient(var(--color-hover)_25%,transparent_0_50%,var(--color-hover)_0_75%,transparent_0)] bg-[length:16px_16px]"
              />
            </button>
          )}
          {url && kind === "image" && fullscreen && <ImageViewer url={url} downloadUrl={downloadUrl} name={name} onClose={() => setFullscreen(false)} />}
          {data && kind === "pdf" && (
            <Suspense fallback={<p className="p-5 text-[13px] text-subtle">{t("files.loading")}</p>}>
              <PdfView data={data} name={name} />
            </Suspense>
          )}
          {url && kind === "video" && <VideoView url={url} projectId={projectId} subtitle={subtitle} download={download} />}
          {url && kind === "audio" && <AudioView url={url} name={name} meta={meta} download={download} />}
          {text !== null && kind === "markdown" && !raw && (
            <div className="prose-myrel mx-auto max-w-[860px] p-5">
              <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
            </div>
          )}
          {text !== null && kind === "csv" && !raw && <CsvView text={text} />}
          {text !== null && kind === "html" && !raw && <HtmlView text={text} title={name} />}
          {text !== null && (kind === "text" || raw) && <TextView text={text} language={codeLanguage(path)} />}
          {data && kind === "archive" && (
            <ZipView data={data} card={<FileCard path={path} kind={kind} meta={meta} download={download} />} />
          )}
          {data && (kind === "office" || kind === "other") && (
            <div className="mx-auto max-w-xl p-5">
              <FileCard path={path} kind={kind} meta={meta} hint={kind === "office" ? t("files.officeHint") : tooLarge ? t("files.noPreviewLarge") : t("files.noPreviewShort")} download={download} />
            </div>
          )}
        </div>
        {onStep && (kind === "image" || kind === "markdown" || kind === "text") && (
          <div className="absolute bottom-3 right-5 flex gap-1.5">
            <IconButton
              type="button"
              onClick={() => onStep(-1)}
              aria-label={t("files.previous")}
              title={`${t("files.previous")} (←)`}
              className="size-8 border border-edge bg-raised"
            >
              <ChevronLeft size={16} />
            </IconButton>
            <IconButton
              type="button"
              onClick={() => onStep(1)}
              aria-label={t("files.next")}
              title={`${t("files.next")} (→)`}
              className="size-8 border border-edge bg-raised"
            >
              <ChevronRight size={16} />
            </IconButton>
          </div>
        )}
      </div>
    </div>
  );
}

/** Past this many lines a code file is shown without line numbers, like other text. */
const CODE_LINE_LIMIT = 5_000;

/**
 * A text file: code (a known grammar) with syntax colors and line numbers, other text as it is.
 */
function TextView({ text, language }: { text: string; language?: string }) {
  const short = text.split("\n", CODE_LINE_LIMIT + 1).length <= CODE_LINE_LIMIT;
  const lines = useCodeLines(text, short ? language : undefined);
  if (!lines) return <pre className="whitespace-pre-wrap break-words p-5 font-mono text-[12.5px] text-body">{text}</pre>;
  const digits = String(lines.length).length;
  return (
    <pre className="py-4 font-mono text-[12.5px] leading-[1.6] text-body">
      {lines.map((line, i) => (
        <div key={i} className={`flex ${lineClass(line)}`}>
          <span
            aria-hidden="true"
            className="flex-none select-none pl-4 pr-4 text-right text-subtle"
            style={{ width: `${digits + 3}ch` }}
          >
            {i + 1}
          </span>
          <code className="min-h-[1.6em] min-w-0 flex-1 whitespace-pre-wrap break-words pr-5">
            <CodeTokens line={line} />
          </code>
        </div>
      ))}
    </pre>
  );
}

/** Past this, copying the whole file can stall the page and is rarely what people want; they download it. */
const COPY_LIMIT = 2 * 1024 * 1024;

/** Copies a text file's full content, not just what the preview shows. */
function CopyFileButton({ text }: { text: string }) {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed" | "tooLarge">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), state === "copied" ? 1500 : 4000);
    return () => clearTimeout(timer);
  }, [state]);
  const message = state === "copied" ? t("common.copied") : state === "failed" ? t("files.copyFailed") : state === "tooLarge" ? t("files.copyTooLarge") : null;
  return (
    <>
      {message && (
        <span role="status" className={`min-w-0 truncate text-xs ${state === "copied" ? "text-ok" : "text-bad"}`} title={message}>
          {message}
        </span>
      )}
      <IconButton
        type="button"
        aria-label={t("files.copy")}
        title={t("files.copy")}
        onClick={async () => {
          if (text.length > COPY_LIMIT) return setState("tooLarge");
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "copied" ? <Check size={16} className="text-ok" /> : <Copy size={16} />}
      </IconButton>
    </>
  );
}

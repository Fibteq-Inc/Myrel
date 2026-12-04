import { useT } from "@myrel/i18n/react";
import { ApiError, codeLanguage } from "@myrel/client";
import type { Attachment, ProjectFile } from "@myrel/protocol";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download, File, FileCode, FileImage, FileText, LoaderCircle, Maximize2, Paperclip, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "../lib/api";
import { CodeTokens, lineClass, useCodeLines } from "../lib/highlight";
import { nextPreviewText, type PreviewText, previewTextFor } from "../lib/preview-text";
import { IconButton } from "../lib/ui";
import { ImageViewer } from "./image-viewer";
import { useProjectView } from "./project-view";

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Upload names start with a time stamp so they stay unique; people only need the original name. */
export function displayName(path: string) {
  const name = path.split("/").at(-1)!;
  return path.startsWith("uploads/") ? name.replace(/^[0-9a-z]+-/, "") : name;
}

type Kind = "image" | "pdf" | "markdown" | "text" | "other";

/**
 * Pictures by extension. Files stored before uploads were typed by their name can carry a form or
 * octet-stream type (an agent's `curl --data-binary`), so the name decides as well.
 */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};

function imageType(path: string): string | undefined {
  return IMAGE_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ""];
}

function kindOf(path: string, contentType: string): Kind {
  if (contentType.startsWith("image/") || imageType(path)) return "image";
  if (contentType === "application/pdf") return "pdf";
  if (/\.(md|markdown)$/i.test(path) || contentType.startsWith("text/markdown")) return "markdown";
  if (contentType.startsWith("text/") || /json|xml|javascript|yaml|sql/.test(contentType) || codeLanguage(path)) return "text";
  return "other";
}

/** Whether a file shows as a picture: by its type, or by its name when the type says otherwise. */
export function isImageFile(path: string, contentType = "") {
  return kindOf(path, contentType) === "image";
}

export function FileIcon({ path, contentType, size = 15 }: { path: string; contentType: string; size?: number }) {
  const kind = kindOf(path, contentType);
  const Icon = kind === "image" ? FileImage : kind === "markdown" || kind === "pdf" ? FileText : kind === "text" ? FileCode : File;
  return <Icon size={size} className="flex-none text-muted" aria-hidden="true" />;
}

/**
 * Files on a message, as chips. A picture opens straight in the full-screen viewer (which leads
 * on to the files tab); other files open in the project's files tab. Outside a project's pages
 * (the home chat), `project` says whose files they are.
 */
export function AttachmentList({ attachments, project }: { attachments?: Attachment[]; project?: string }) {
  const { go } = useProjectView();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const projectId = project ?? params.projectId;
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
  const kind = kindOf(path, type);
  // A picture stored with another type still shows: the image gets its type from the name.
  const data = useMemo(() => {
    const type = blob.data && kind === "image" && !blob.data.type.startsWith("image/") ? imageType(path) : undefined;
    return type ? new Blob([blob.data!], { type }) : blob.data;
  }, [blob.data, kind, path]);
  const url = useObjectUrl(data);
  return { blob, type, kind, url };
}

function loadError(t: ReturnType<typeof useT>, error: unknown) {
  return error instanceof ApiError && error.status !== 404 && error.status < 500 ? error.message : t("files.loadFailed");
}

/** A picture over the whole screen, loading it first (see ImageViewer). */
export function ImageFileViewer({ onClose, onOpenInFiles, ...source }: FileSource & { onClose: () => void; onOpenInFiles?: () => void }) {
  const t = useT();
  const { blob, url } = useFileContent(source);
  return (
    <ImageViewer
      url={url}
      name={displayName(source.path)}
      error={blob.isError ? loadError(t, blob.error) : undefined}
      onClose={onClose}
      onOpenInFiles={onOpenInFiles}
    />
  );
}

/** A file's preview, with its own header (copy, full screen, download, close). */
export function FilePreview({
  projectId,
  path,
  contentType,
  local,
  onClose,
}: FileSource & { onClose?: () => void }) {
  const t = useT();
  const { blob, type, kind, url } = useFileContent({ projectId, path, contentType, local });
  // The text stays on screen while a refetch (on window focus too) reads the file again: clearing it
  // first emptied the preview for a moment and its scroll went back to the top.
  const [loaded, setLoaded] = useState<PreviewText | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!blob.data || (kind !== "text" && kind !== "markdown")) return;
    let live = true;
    void blob.data.text().then((text) => live && setLoaded((old) => nextPreviewText(old, path, text)));
    return () => {
      live = false;
    };
  }, [blob.data, kind, path]);
  const text = kind === "text" || kind === "markdown" ? previewTextFor(loaded, path) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 flex-none items-center gap-2 border-b border-line px-4">
        <FileIcon path={path} contentType={type} />
        <span className="min-w-0 flex-1 truncate font-medium" title={path}>
          {path}
        </span>
        {text !== null && <CopyFileButton text={text} />}
        {url && kind === "image" && (
          <IconButton type="button" onClick={() => setFullscreen(true)} aria-label={t("files.openFullscreen")} title={t("files.openFullscreen")}>
            <Maximize2 size={16} />
          </IconButton>
        )}
        {url && (
          <a
            href={url}
            download={displayName(path)}
            aria-label={t("files.download")}
            title={t("files.download")}
            className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
          >
            <Download size={16} />
          </a>
        )}
        {onClose && (
          <IconButton type="button" onClick={onClose} aria-label={t("files.closePreview")}>
            <X size={16} />
          </IconButton>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {blob.isPending && <p className="p-5 text-[13px] text-subtle">{t("files.loading")}</p>}
        {blob.isError && (
          <p className="p-5 text-[13px] text-bad">
            {loadError(t, blob.error)}
          </p>
        )}
        {url && kind === "image" && (
          <button type="button" onClick={() => setFullscreen(true)} title={t("files.openFullscreen")} className="block w-full cursor-zoom-in p-5">
            <img src={url} alt={displayName(path)} className="mx-auto max-w-full" />
          </button>
        )}
        {url && kind === "image" && fullscreen && <ImageViewer url={url} name={displayName(path)} onClose={() => setFullscreen(false)} />}
        {url && kind === "pdf" && <iframe src={url} title={path} className="size-full min-h-[70vh] bg-white" />}
        {text !== null && kind === "markdown" && (
          <div className="prose-myrel p-5">
            <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
          </div>
        )}
        {text !== null && kind === "text" && <TextView text={text} language={codeLanguage(path)} />}
        {blob.data && kind === "other" && (
          <p className="p-5 text-[13px] text-subtle">{t("files.noPreview")}</p>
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

function useObjectUrl(blob: Blob | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

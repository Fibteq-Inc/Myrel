import { DOWNLOAD_TYPE, formatFileSize, inertMediaType, isSvgFile, listZip, parseCsv, srtToVtt } from "@myrel/client";
import { useT } from "@myrel/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileArchive, Music } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { FileIcon } from "./file-icon";

/** An object URL for a blob, revoked when the blob changes or the view goes. */
export function useObjectUrl(blob: Blob | undefined | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

/**
 * A URL that shows a file's bytes in <img>, <video> or <audio>. People can open it in a tab of its
 * own, where a blob: URL is a page on the app's origin, so the blob only keeps a type browsers show
 * inertly (see inertMediaType). SVG can carry script: it is shown through a data: URL instead,
 * which a tab opens with an origin of its own (or not at all).
 */
export function useMediaUrl(blob: Blob | undefined | null, path: string, contentType = blob?.type ?? "") {
  const svg = !!blob && isSvgFile(path, contentType);
  const typed = useMemo(() => {
    if (!blob || svg) return null;
    const type = inertMediaType(path, contentType);
    return blob.type === type ? blob : new Blob([blob], { type });
  }, [blob, svg, path, contentType]);
  const objectUrl = useObjectUrl(typed);
  const [dataUrl, setDataUrl] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob || !svg) return;
    let live = true;
    const reader = new FileReader();
    reader.onload = () => live && typeof reader.result === "string" && setDataUrl({ blob, url: reader.result });
    reader.readAsDataURL(new Blob([blob], { type: "image/svg+xml" }));
    return () => {
      live = false;
      reader.abort();
    };
  }, [blob, svg]);
  if (svg) return dataUrl && dataUrl.blob === blob ? dataUrl.url : null;
  return objectUrl;
}

/** A URL for a download link: opened in a tab rather than saved, it still only downloads the bytes. */
export function useDownloadUrl(blob: Blob | undefined | null) {
  const typed = useMemo(() => (blob ? (blob.type === DOWNLOAD_TYPE ? blob : new Blob([blob], { type: DOWNLOAD_TYPE })) : null), [blob]);
  return useObjectUrl(typed);
}

/**
 * A video in the browser's own player. A subtitle file next to it with the same name (`clip.srt`
 * or `clip.vtt`) is added as a track; SubRip is turned into WebVTT first, the only kind browsers take.
 */
export function VideoView({ url, projectId, subtitle, download }: { url: string; projectId: string; subtitle?: string; download: ReactNode }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const track = useQuery({
    queryKey: ["projects", projectId, "file", subtitle, "vtt"],
    queryFn: async () => {
      const text = await (await api.getFile(projectId, subtitle!)).text();
      return new Blob([subtitle!.endsWith(".srt") ? srtToVtt(text) : text], { type: "text/vtt" });
    },
    enabled: !!subtitle,
    staleTime: 60_000,
  });
  const trackUrl = useObjectUrl(track.data);
  if (failed) return <Unplayable message={t("files.videoFailed")} download={download} />;
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-2 p-4 sm:p-6">
      <video
        key={url}
        src={url}
        controls
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        className="max-h-[calc(100%-2rem)] w-full max-w-5xl rounded-lg border border-line bg-console"
      >
        {trackUrl && <track kind="subtitles" src={trackUrl} label={t("files.subtitles")} default />}
      </video>
      {subtitle && <p className="text-xs text-subtle">{t("files.subtitlesFrom", { name: subtitle.split("/").at(-1)! })}</p>}
    </div>
  );
}

/** A sound file: a card with the browser's own audio player. */
export function AudioView({ url, name, meta, download }: { url: string; name: string; meta: string; download: ReactNode }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) return <Unplayable message={t("files.audioFailed")} download={download} />;
  return (
    <div className="flex min-h-full items-center justify-center p-4 sm:p-8">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-edge bg-raised p-5">
        <div className="flex items-center gap-3">
          <span className="grid size-11 flex-none place-items-center rounded-xl bg-accent-soft text-accent">
            <Music size={20} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium text-fg">{name}</p>
            <p className="text-xs text-subtle">{meta}</p>
          </div>
        </div>
        <audio key={url} src={url} controls preload="metadata" onError={() => setFailed(true)} className="w-full" />
      </div>
    </div>
  );
}

function Unplayable({ message, download }: { message: string; download: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="max-w-sm text-[13px] text-subtle">{message}</p>
      {download}
    </div>
  );
}

const NUMBER = /^-?[\d.,\s]+%?$/;

/** A CSV or TSV file as a table: a fixed header row, numbers to the right, the first 2,000 rows. */
export function CsvView({ text }: { text: string }) {
  const t = useT();
  const table = useMemo(() => parseCsv(text), [text]);
  if (table.rows.length === 0) return <p className="p-5 text-[13px] text-subtle">{t("files.csvEmpty")}</p>;
  const [head, ...body] = table.rows as [string[], ...string[][]];
  const numeric = head.map((_, col) => body.length > 0 && body.every((r) => !r[col] || NUMBER.test(r[col]!)));
  const columns = Array.from({ length: table.columns }, (_, i) => i);
  return (
    <div className="min-w-full">
      <table className="w-max min-w-full border-collapse text-[12.5px]">
        <thead>
          <tr>
            <th className="sticky top-0 z-[1] w-px border-b border-edge bg-panel px-3 py-2 text-right font-mono text-[11px] font-normal text-subtle">#</th>
            {columns.map((c) => (
              <th
                key={c}
                className={`sticky top-0 z-[1] whitespace-nowrap border-b border-edge bg-panel px-3 py-2 font-semibold text-fg ${numeric[c] ? "text-right" : "text-left"}`}
              >
                {head[c] ?? ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, r) => (
            <tr key={r} className="hover:bg-hover">
              <td className="border-b border-line px-3 py-1.5 text-right font-mono text-[11px] text-subtle">{r + 1}</td>
              {columns.map((c) => (
                <td
                  key={c}
                  className={`max-w-[28rem] truncate whitespace-nowrap border-b border-line px-3 py-1.5 text-body ${numeric[c] ? "text-right font-mono text-[12px]" : ""}`}
                  title={row[c] && row[c]!.length > 40 ? row[c] : undefined}
                >
                  {row[c] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-3 py-2 text-xs text-subtle">
        {table.total > table.rows.length
          ? t("files.csvTruncated", { shown: String(table.rows.length - 1), total: String(table.total - 1), columns: String(table.columns) })
          : t("files.csvSize", { rows: String(table.total - 1), columns: String(table.columns) })}
      </p>
    </div>
  );
}

/**
 * An HTML file, running. The frame has an opaque origin (sandbox without allow-same-origin), so the
 * page cannot read the app, the session or other files, and it keeps the app's own content policy.
 */
export function HtmlView({ text, title }: { text: string; title: string }) {
  return (
    <iframe
      srcDoc={text}
      title={title}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals"
      referrerPolicy="no-referrer"
      className="block size-full min-h-[60vh] border-0 bg-white"
    />
  );
}

/** What a zip holds: names and sizes, read from its directory without unpacking. */
export function ZipView({ data, card }: { data: Blob; card: ReactNode }) {
  const t = useT();
  const [listing, setListing] = useState<ReturnType<typeof listZip> | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void data.arrayBuffer().then((buf) => live && setListing(listZip(new Uint8Array(buf))));
    return () => {
      live = false;
    };
  }, [data]);
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 p-5">
      {card}
      {listing && (
        <section className="overflow-hidden rounded-xl border border-line">
          <h3 className="border-b border-line bg-panel px-3 py-2 text-xs text-subtle">{t("files.zipContents", { count: String(listing.total) })}</h3>
          <ul className="text-[13px]">
            {listing.entries.map((e) => (
              <li key={e.path} className="flex items-center gap-2 border-b border-line px-3 py-1.5 last:border-b-0">
                <FileIcon path={e.path} contentType="" size={14} />
                <span className="min-w-0 flex-1 truncate" title={e.path}>
                  {e.path}
                </span>
                <span className="flex-none text-xs text-subtle">{formatFileSize(e.size)}</span>
              </li>
            ))}
          </ul>
          {listing.total > listing.entries.length && (
            <p className="px-3 py-2 text-xs text-subtle">{t("files.zipMore", { count: String(listing.total - listing.entries.length) })}</p>
          )}
        </section>
      )}
    </div>
  );
}

/** For files with no preview: what the file is, and the way to get it. */
export function FileCard({ path, kind, meta, hint, download }: { path: string; kind: string; meta: string; hint?: string; download: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-raised px-5 py-8 text-center">
      <span className="grid size-14 place-items-center rounded-2xl border border-edge bg-panel text-muted">
        {kind === "archive" ? <FileArchive size={26} aria-hidden="true" /> : <FileIcon path={path} contentType="" size={26} />}
      </span>
      <p className="max-w-full truncate font-medium text-fg">{path.split("/").at(-1)}</p>
      <p className="text-xs text-subtle">{meta}</p>
      {hint && <p className="max-w-sm text-[13px] text-subtle">{hint}</p>}
      {download}
    </div>
  );
}

export function DownloadButton({ url, name, label }: { url: string; name: string; label: string }) {
  return (
    <a
      href={url}
      download={name}
      className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-ground hover:bg-accent-hover"
    >
      <Download size={15} aria-hidden="true" />
      {label}
    </a>
  );
}

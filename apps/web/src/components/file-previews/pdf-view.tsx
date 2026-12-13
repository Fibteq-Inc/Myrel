import { useT } from "@myrel/i18n/react";
import { Maximize2, Minus, MoveHorizontal, Plus } from "lucide-react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, TextLayer } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "../../lib/ui";

GlobalWorkerOptions.workerSrc = workerUrl;

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
/** Room around a page when it is fit to the width. */
const GUTTER = 32;

type Size = { width: number; height: number };

/**
 * A PDF drawn with pdf.js, the same on every platform (the browsers' own viewers differ, and the
 * desktop app's webview has none on Linux): pages one under another, drawn when they scroll into
 * view, selectable text, a page counter, zoom and fit to width. Loaded only when a PDF opens.
 */
export default function PdfView({ data, name }: { data: Blob; name: string }) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [error, setError] = useState(false);
  // null: fit to the width, following the pane.
  const [zoom, setZoom] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let live = true;
    let task: PDFDocumentLoadingTask | null = null;
    setDoc(null);
    setError(false);
    void (async () => {
      try {
        task = getDocument({ data: new Uint8Array(await data.arrayBuffer()) });
        const loaded = await task.promise;
        // Page sizes up front, so the scroll height is right before any page is drawn.
        const all: Size[] = [];
        for (let i = 1; i <= loaded.numPages; i++) {
          const vp = (await loaded.getPage(i)).getViewport({ scale: 1 });
          all.push({ width: vp.width, height: vp.height });
        }
        if (!live) return void task.destroy();
        setSizes(all);
        setDoc(loaded);
      } catch {
        if (live) setError(true);
      }
    })();
    return () => {
      live = false;
      void task?.destroy();
    };
  }, [data]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const widest = sizes.reduce((w, s) => Math.max(w, s.width), 0);
  const fit = widest && width ? Math.max(0.25, (width - GUTTER) / widest) : 1;
  const scale = zoom ?? fit;

  // The page in the middle of the pane is the one the counter shows.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    const onScroll = () => {
      const middle = el.scrollTop + el.clientHeight / 2;
      let top = 16;
      for (let i = 0; i < sizes.length; i++) {
        top += sizes[i]!.height * scale + 16;
        if (top >= middle) return setPage(i + 1);
      }
      setPage(sizes.length);
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [doc, sizes, scale]);

  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > scale + 0.01) : [...ZOOMS].reverse().find((z) => z < scale - 0.01);
    setZoom(next ?? (dir > 0 ? ZOOMS.at(-1)! : ZOOMS[0]!));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 flex-none items-center justify-center gap-1 border-b border-line bg-ground/90 px-2 text-xs text-muted">
        <IconButton type="button" onClick={() => step(-1)} aria-label={t("files.zoomOut")} title={t("files.zoomOut")} className="size-8">
          <Minus size={15} />
        </IconButton>
        <button
          type="button"
          onClick={() => setZoom(null)}
          aria-pressed={zoom === null}
          title={t("files.fitWidth")}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 tabular-nums ${zoom === null ? "bg-hover text-fg" : "hover:bg-hover hover:text-fg"}`}
        >
          <MoveHorizontal size={14} aria-hidden="true" />
          {Math.round(scale * 100)}%
        </button>
        <IconButton type="button" onClick={() => step(1)} aria-label={t("files.zoomIn")} title={t("files.zoomIn")} className="size-8">
          <Plus size={15} />
        </IconButton>
        {doc && (
          <span className="ml-2 rounded-md border border-edge px-2 py-0.5 font-mono text-[11.5px] text-fg" aria-live="polite">
            {t("files.pdfPage", { page: String(page), pages: String(doc.numPages) })}
          </span>
        )}
        <IconButton
          type="button"
          onClick={() => void scroller.current?.parentElement?.requestFullscreen?.()}
          aria-label={t("files.openFullscreen")}
          title={t("files.openFullscreen")}
          className="ml-1 size-8"
        >
          <Maximize2 size={14} />
        </IconButton>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-sunken" aria-label={name}>
        {error ? (
          <p className="p-5 text-[13px] text-bad">{t("files.pdfFailed")}</p>
        ) : !doc ? (
          <p className="p-5 text-[13px] text-subtle">{t("files.loading")}</p>
        ) : (
          <div className="flex w-max min-w-full flex-col items-center gap-4 p-4">
            {sizes.map((size, i) => (
              <PdfPage key={i} doc={doc} number={i + 1} size={size} scale={scale} root={scroller} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** One page: a placeholder of the right size until it nears the view, then a canvas and its text. */
function PdfPage({
  doc,
  number,
  size,
  scale,
  root,
}: {
  doc: PDFDocumentProxy;
  number: number;
  size: Size;
  scale: number;
  root: React.RefObject<HTMLDivElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => entry && setNear(entry.isIntersecting), {
      root: root.current,
      rootMargin: "600px 0px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near || !canvas.current || !text.current) return;
    let page: PDFPageProxy | null = null;
    let cancelled = false;
    let render: { cancel: () => void } | null = null;
    let layer: TextLayer | null = null;
    void (async () => {
      page = await doc.getPage(number);
      if (cancelled || !canvas.current || !text.current) return;
      const viewport = page.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      const c = canvas.current;
      c.width = Math.floor(viewport.width * ratio);
      c.height = Math.floor(viewport.height * ratio);
      const task = page.render({ canvas: c, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
      render = task;
      try {
        await task.promise;
      } catch {
        return;
      }
      if (cancelled || !text.current) return;
      text.current.replaceChildren();
      layer = new TextLayer({ textContentSource: page.streamTextContent(), container: text.current, viewport });
      await layer.render().catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      render?.cancel();
      layer?.cancel();
    };
  }, [near, doc, number, scale]);

  const width = size.width * scale;
  const height = size.height * scale;
  return (
    <div
      ref={box}
      className="relative flex-none overflow-hidden rounded-sm bg-white shadow-[0_2px_14px_var(--color-shadow)]"
      style={{ width, height, ["--scale-factor" as string]: scale, ["--total-scale-factor" as string]: scale }}
    >
      {near && (
        <>
          <canvas ref={canvas} className="block" style={{ width, height }} />
          <div ref={text} className="textLayer" />
        </>
      )}
    </div>
  );
}

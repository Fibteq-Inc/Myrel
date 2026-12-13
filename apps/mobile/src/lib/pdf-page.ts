/**
 * The page Android's web view draws a PDF with: pdf.js from the Myrel server (`/pdfjs/`, see
 * apps/web/vite.config.ts), the bytes from `window.PDF_BASE64` (injected before it runs), pages
 * fit to the width and drawn as they come near the screen. It posts "failed" when it cannot.
 */
export function pdfPage(server: string, background: string) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<style>html,body{margin:0;background:${background}}canvas{display:block;margin:8px auto;max-width:calc(100% - 16px)}</style>
</head><body><script type="module">
const fail = () => window.ReactNativeWebView.postMessage("failed");
try {
  const pdfjs = await import(${JSON.stringify(`${server}/pdfjs/pdf.min.mjs`)});
  pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(`${server}/pdfjs/pdf.worker.min.mjs`)};
  const bin = atob(window.PDF_BASE64);
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const doc = await pdfjs.getDocument({ data }).promise;
  const width = document.body.clientWidth - 16;
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const canvas = document.createElement("canvas");
    canvas.style.width = width + "px";
    canvas.style.height = (width * vp.height / vp.width) + "px";
    document.body.appendChild(canvas);
    pages.push({ page, canvas, drawn: false });
  }
  // Pages are drawn as they come near the screen, so long documents open fast.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const item = pages.find((p) => p.canvas === entry.target);
      if (!entry.isIntersecting || !item || item.drawn) continue;
      item.drawn = true;
      const vp = item.page.getViewport({ scale: (width / item.page.getViewport({ scale: 1 }).width) * ratio });
      item.canvas.width = vp.width;
      item.canvas.height = vp.height;
      item.page.render({ canvas: item.canvas, viewport: vp });
    }
  }, { rootMargin: "800px 0px" });
  for (const p of pages) observer.observe(p.canvas);
} catch (e) { fail(); }
</script></body></html>`;
}

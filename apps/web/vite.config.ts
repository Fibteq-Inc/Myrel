import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);

/**
 * pdf.js at a fixed address (/pdfjs/…), for the mobile app's PDF viewer on Android: its web view
 * loads it from the Myrel server it is signed in to, so it always matches what that server ships.
 * The web app itself imports pdf.js through the bundle as usual.
 */
function pdfjsForMobile(): Plugin {
  const files = { "pdf.min.mjs": "pdfjs-dist/build/pdf.min.mjs", "pdf.worker.min.mjs": "pdfjs-dist/build/pdf.worker.min.mjs" };
  const read = (name: keyof typeof files) => readFileSync(require.resolve(files[name]));
  return {
    name: "myrel-pdfjs-for-mobile",
    configureServer(server) {
      server.middlewares.use("/pdfjs/", (req, res, next) => {
        const name = req.url?.replace(/^\//, "").split("?")[0] as keyof typeof files;
        if (!(name in files)) return next();
        res.setHeader("Content-Type", "text/javascript");
        res.end(read(name));
      });
    },
    generateBundle() {
      for (const name of Object.keys(files) as (keyof typeof files)[])
        this.emitFile({ type: "asset", fileName: `pdfjs/${name}`, source: read(name) });
    },
  };
}

export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss(), pdfjsForMobile()],
  // Workspace packages (e.g. @myrel/i18n) carry their own react as a devDependency; resolve every
  // react import from this app so the bundle holds exactly one copy (two copies break hooks).
  resolve: { dedupe: ["react", "react-dom"] },
  server: {
    // `pnpm dev` runs wrangler dev on :8787 alongside Vite.
    proxy: { "/api": { target: "http://localhost:8787", ws: true } },
  },
});

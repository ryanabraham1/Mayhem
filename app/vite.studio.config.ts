/** The web Studio (studio.html): only Studio, no suite pages, no desktop code, relative paths so it can be
 * served from any folder (the team site serves it at /studio/). `pnpm build:studio` → dist-studio/. */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { FIELD_MODELS, fieldModels } from "./fieldModels.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** The public files the web Studio needs (the app's public/ also holds suite-only files), and the season
 * field models (ascope/: fetched by the 3D field only when a 3D view is added). */
function studioPublicFiles(): Plugin {
  return {
    name: "studio-public-files",
    apply: "build",
    generateBundle() {
      for (const file of ["icon.svg", "licenses/AdvantageScope-Assets.txt"]) this.emitFile({ type: "asset", fileName: file, source: readFileSync(here(`public/${file}`)) });
      for (const entry of readdirSync(FIELD_MODELS, { recursive: true, withFileTypes: true }))
        if (entry.isFile() && !entry.parentPath.endsWith(".partial")) {
          const path = join(entry.parentPath, entry.name);
          this.emitFile({ type: "asset", fileName: `ascope/${relative(FIELD_MODELS, path).split("\\").join("/")}`, source: readFileSync(path) });
        }
    },
  };
}

/** Serves studio.html as the folder's index.html. */
function asIndex(): Plugin {
  return {
    name: "studio-as-index",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const html = bundle["studio.html"];
      if (html?.type !== "asset") return;
      delete bundle["studio.html"];
      this.emitFile({ type: "asset", fileName: "index.html", source: html.source });
    },
  };
}

/** Prints what a first visit downloads (the entry's JS and CSS, gzipped) and each lazy chunk. */
function sizeReport(): Plugin {
  return {
    name: "studio-size-report",
    apply: "build",
    generateBundle(_options, bundle) {
      const gz = (name: string) => {
        const out = bundle[name];
        return out ? gzipSync(out.type === "chunk" ? out.code : out.source).length : 0;
      };
      const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
      const chunks = Object.values(bundle).filter((o) => o.type === "chunk");
      const entry = chunks.find((c) => c.isEntry)!;
      const initial = new Set<string>();
      const visit = (name: string) => {
        if (initial.has(name)) return;
        initial.add(name);
        const c = bundle[name];
        if (c?.type === "chunk") {
          c.imports.forEach(visit);
          c.viteMetadata?.importedCss.forEach((css) => initial.add(css));
        }
      };
      visit(entry.fileName);
      const total = [...initial].reduce((n, f) => n + gz(f), 0);
      const lines = [`Web Studio first load (JS + CSS, gzipped): ${kb(total)}`];
      for (const c of chunks.filter((c) => !initial.has(c.fileName) && c.isDynamicEntry)) {
        const own = new Set<string>();
        const walk = (n: string) => {
          if (initial.has(n) || own.has(n)) return;
          own.add(n);
          const x = bundle[n];
          if (x?.type === "chunk") x.imports.forEach(walk);
        };
        walk(c.fileName);
        lines.push(`  lazy ${c.name}: ${kb([...own].reduce((n, f) => n + gz(f), 0))}`);
      }
      const workers = Object.keys(bundle).filter((f) => /worker/i.test(f));
      for (const w of workers) lines.push(`  worker ${w}: ${kb(gz(w))}`);
      this.info(`\n${lines.join("\n")}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), fieldModels(), studioPublicFiles(), sizeReport(), asIndex()],
  base: "./",
  publicDir: false,
  clearScreen: false,
  // No Tauri code in the web bundle: suite/native.ts imports this only on the desktop.
  resolve: { alias: [{ find: /^@tauri-apps\/api\/(core|event)$/, replacement: here("src/studio/web/no-desktop.ts") }] },
  define: { __MAYHEM_EXPORTER__: "null" },
  worker: { format: "es" },
  build: {
    target: "es2022",
    outDir: "dist-studio",
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    rollupOptions: { input: here("studio.html") },
  },
});

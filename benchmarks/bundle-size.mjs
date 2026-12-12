import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
import * as esbuild from "esbuild";

const ROOT = resolve(import.meta.dirname, "..");

const TARGETS = [
  { name: "seqloom/core (pure engine)", entry: "src/core/index.ts" },
  { name: "seqloom/parsers (4 formats + .gz)", entry: "src/parsers/index.ts" },
  { name: "seqloom/renderer (Canvas2D + core, base embed)", entry: "src/renderer/index.ts", budgetGzipKiB: 15 },
  { name: "seqloom/worker (lazy Worker chunk)", entry: "src/worker/entry.ts" },
  { name: "seqloom/export (SVG figure exporter, browser)", entry: "src/export/svg.ts" },
  { name: "seqloom/host", entry: "src/viewer/host.ts" },
  { name: "seqloom/headless", entry: "src/viewer/headless.ts" },
  { name: "seqloom/components", entry: "src/viewer/components.ts" },
  { name: "seqloom/matrix", entry: "src/viewer/matrix.ts" },
  { name: "seqloom/workbench", entry: "src/viewer/workbench.ts" },
  { name: "seqloom/studio (advanced tools)", entry: "src/studio/index.ts" },
  { name: "Studio application (without Worker)", entry: "apps/studio/index.ts" },
  { name: "seqloom/viewer (full interactive SDK + Web Component)", entry: "src/viewer/index.ts", budgetGzipKiB: 50 },
];

async function measure(target) {
  const result = await esbuild.build({
    entryPoints: [resolve(ROOT, target.entry)],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
    treeShaking: true,
    external: ["@resvg/resvg-js"],
  });

  const code = result.outputFiles[0].contents;
  const gz = gzipSync(code, { level: 9 });
  const minKiB = code.byteLength / 1024;
  const gzipKiB = gz.byteLength / 1024;
  return {
    name: target.name,
    minBytes: code.byteLength,
    gzipBytes: gz.byteLength,
    minKiB: Number(minKiB.toFixed(2)),
    gzipKiB: Number(gzipKiB.toFixed(2)),
    budgetGzipKiB: target.budgetGzipKiB ?? null,
    withinBudget: target.budgetGzipKiB ? gzipKiB < target.budgetGzipKiB : null,
  };
}

const rows = [];
for (const t of TARGETS) {
  rows.push(await measure(t));
}

// Also measure combined browser bundle (core + parsers + renderer + worker client + SVG export)
const combined = await esbuild.build({
  stdin: {
    contents: `
      export * from "./src/core/index.ts";
      export * from "./src/parsers/index.ts";
      export * from "./src/renderer/index.ts";
      export { AlignmentWorkerClient } from "./src/worker/client.ts";
      export { renderFigureSvg } from "./src/export/svg.ts";
    `,
    resolveDir: ROOT,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  write: false,
  treeShaking: true,
  external: ["@resvg/resvg-js"],
});
const combBytes = combined.outputFiles[0].contents;
const combGz = gzipSync(combBytes, { level: 9 });
rows.push({
  name: "ALL BROWSER COMBINED (core+parsers+renderer+client+svg)",
  minBytes: combBytes.byteLength,
  gzipBytes: combGz.byteLength,
  minKiB: Number((combBytes.byteLength / 1024).toFixed(2)),
  gzipKiB: Number((combGz.byteLength / 1024).toFixed(2)),
  budgetGzipKiB: 35,
  withinBudget: combGz.byteLength / 1024 < 35,
});

console.log("\n=== SeqLoom Browser Bundle Size Audit (esbuild minify + gzip -9) ===");
for (const r of rows) {
  const status =
    r.withinBudget === null
      ? ""
      : r.withinBudget
        ? ` [PASS < ${r.budgetGzipKiB} KiB]`
        : ` [OVER >= ${r.budgetGzipKiB} KiB]`;
  console.log(`- ${r.name}: ${r.minKiB} KiB min | ${r.gzipKiB} KiB gzip${status}`);
}
// The default Viewer loads the Worker separately. Report their transfer sizes
// together as well as separately, without implying that gzip spans both files.
const viewer = rows.find((row) => row.name.startsWith("seqloom/viewer "));
const worker = rows.find((row) => row.name.startsWith("seqloom/worker "));
const viewerWorkerGzipKiB = (viewer.gzipBytes + worker.gzipBytes) / 1024;
console.log(`- Viewer + separately loaded Worker: ${viewerWorkerGzipKiB.toFixed(2)} KiB gzip (sum of individually compressed bundles)`);
if (rows.some((row) => row.withinBudget === false)) process.exitCode = 1;

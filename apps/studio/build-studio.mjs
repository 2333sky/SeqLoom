import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as esbuild from "esbuild";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT_DIR = resolve(ROOT, "dist/studio");
const OUT_FILE = resolve(OUT_DIR, "seqloom-studio.html");

const built = await esbuild.build({
  entryPoints: [resolve(ROOT, "apps/studio/index.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  write: false,
  external: ["@resvg/resvg-js"],
});

const js = built.outputFiles[0].text.replaceAll("</script>", "<\\/script>");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SeqLoom Studio — Offline Scientific MSA Viewer</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f8fafc; }
  #seqloom-studio-root { width: 100%; height: 100%; }
</style>
</head>
<body>
  <div id="seqloom-studio-root"></div>
  <script>${js}</script>
</body>
</html>
`;

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, html, "utf8");
console.log(`Built offline Studio HTML -> ${OUT_FILE} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KiB)`);

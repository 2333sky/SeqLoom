import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import * as esbuild from "esbuild";

const ROOT = resolve(import.meta.dirname, "..");

function collectTsFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectTsFiles(full));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

test("SL-AC12: Dependency boundary audit — browser/core modules have zero Node, React, Zod, or Pi-Science imports", () => {
  const browserDirs = ["src/core", "src/parsers", "src/renderer", "src/worker", "src/viewer"];
  const browserFiles = [
    ...browserDirs.flatMap((d) => collectTsFiles(resolve(ROOT, d))),
    resolve(ROOT, "src/export/svg.ts"),
    resolve(ROOT, "src/export/figure-spec.ts"),
    resolve(ROOT, "src/export/logo-paths.ts"),
  ];

  const forbidden = [
    /from\s+["']node:/,
    /from\s+["']react["']/,
    /from\s+["']zod["']/,
    /pi-science/i,
  ];

  for (const file of browserFiles) {
    const content = readFileSync(file, "utf8");
    for (const pattern of forbidden) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden import matching ${pattern} found in browser-safe module ${file}`,
      );
    }
  }
});

test("SL-AC12: Separate browser bundle budgets (seqloom/renderer < 15 KiB gzip, seqloom/viewer < 50 KiB gzip)", async () => {
  const buildGzipKiB = async (entry) => {
    const built = await esbuild.build({
      entryPoints: [resolve(ROOT, entry)],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      minify: true,
      write: false,
      treeShaking: true,
    });
    return gzipSync(built.outputFiles[0].contents, { level: 9 }).byteLength / 1024;
  };
  const rendererKiB = await buildGzipKiB("src/renderer/index.ts");
  const viewerKiB = await buildGzipKiB("src/viewer/index.ts");
  assert.ok(rendererKiB < 15, `Expected seqloom/renderer gzip (${rendererKiB.toFixed(2)} KiB) < 15 KiB`);
  assert.ok(viewerKiB < 50, `Expected seqloom/viewer gzip (${viewerKiB.toFixed(2)} KiB) < 50 KiB`);
});

test("SL-AC12: Offline Studio HTML has zero external network script/stylesheet URLs", () => {
  const studioHtml = resolve(ROOT, "dist/studio/seqloom-studio.html");
  assert.ok(existsSync(studioHtml), "Offline Studio HTML not built");
  const html = readFileSync(studioHtml, "utf8");
  assert.equal(/<script[^>]+src=["']https?:\/\//i.test(html), false);
  assert.equal(/<link[^>]+href=["']https?:\/\//i.test(html), false);
});

test("SL-AC12: Standalone Python CLI harness example runs cleanly with zero Pi-Science dependency", () => {
  const pyExample = resolve(ROOT, "examples/python_cli_harness.py");
  const res = spawnSync("python3", [pyExample], { encoding: "utf8", timeout: 15_000 });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.inspect.rowCount, 3);
  assert.equal(parsed.col3.consensus, "D");
  assert.deepEqual(parsed.coord.result, { status: "mapped", value: 6 });
});

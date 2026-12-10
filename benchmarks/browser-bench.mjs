/**
 * Real Chromium Canvas2D vs Virtual SVG benchmark for 5k x 2k and 10k x 2k A3M MSAs (SL-AC07).
 * Launches local HTTP server + headless Google Chrome via CDP over WebSocket,
 * executes real Canvas2D (DPR=2) LOD 1 & LOD 2 scroll sweeps + Overlay selection + Virtual SVG baseline,
 * and prints median & P95 frame times, effective FPS, parse time, and JS heap usage.
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";

const ROOT = resolve(import.meta.dirname, "..");

const HARNESS_CODE = `
import {
  parseAlignment,
  createIdentityProjection,
  codeToChar,
  resolveCellColor,
} from "./src/index.ts";
import {
  MatrixCanvasRenderer,
  OverlayCanvasRenderer,
  ViewportGeometry,
} from "./src/renderer/index.ts";
import { computeCompactColumnSummary } from "./src/worker/index.ts";

function buildA3m(rows, width) {
  const base = "ACDEFGHIKLMNPQRSTVWY".repeat(Math.ceil(width / 20)).slice(0, width);
  const alt = "ACDE-GHIKLMNPQRSTVWY".repeat(Math.ceil(width / 20)).slice(0, width);
  const ins = base.slice(0, 80) + "gggg" + base.slice(80);
  const lines = new Array(rows * 2);
  for (let i = 0; i < rows; i++) {
    lines[i * 2] = ">seq_" + i;
    lines[i * 2 + 1] = i % 5 === 0 ? ins : (i % 3 === 0 ? alt : base);
  }
  return lines.join("\\n");
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function measureScrollSweep(fn, frames = 40) {
  // Warmup 5 frames
  for (let i = 0; i < 5; i++) fn(i);
  const times = [];
  for (let i = 0; i < frames; i++) {
    const t0 = performance.now();
    fn(i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const med = percentile(times, 50);
  const p95 = percentile(times, 95);
  return {
    medianMs: Number(med.toFixed(2)),
    p95Ms: Number(p95.toFixed(2)),
    estFps: Number(Math.min(1000 / Math.max(med, 0.01), 1000).toFixed(1)),
  };
}

function renderVirtualSvgFrame(svgEl, model, proj, vp) {
  const range = vp.getVisibleRange();
  const cellW = vp.cellWidth;
  const cellH = vp.cellHeight;
  const parts = [];
  for (let vr = range.rowStart; vr < range.rowEnd; vr++) {
    const origRow = proj.visibleRows[vr];
    const y = vp.rowToViewportY(vr);
    for (let vc = range.colStart; vc < range.colEnd; vc++) {
      const origCol = proj.visibleCols[vc];
      const code = model.codeAtUnchecked(origRow, origCol - 1);
      const col = resolveCellColor("clustal", { code });
      const x = vp.colToViewportX(vc);
      parts.push('<rect x="' + x + '" y="' + y + '" width="' + cellW + '" height="' + cellH + '" fill="' + col.bg + '"/>');
      parts.push('<text x="' + (x + cellW / 2) + '" y="' + (y + cellH / 2) + '" font-size="11" fill="' + col.fg + '">' + codeToChar(code) + '</text>');
    }
  }
  svgEl.innerHTML = parts.join("");
  // Force layout measurement like real browser paint
  void svgEl.getBoundingClientRect();
}

async function runDataset(rows, width) {
  const text = buildA3m(rows, width);
  const t0 = performance.now();
  const model = parseAlignment(text, { format: "a3m" });
  const parseMs = performance.now() - t0;

  const t1 = performance.now();
  const summary = computeCompactColumnSummary(model);
  const summaryMs = performance.now() - t1;

  const proj = createIdentityProjection(model);
  const vw = 1000;
  const vh = 600;
  const dpr = 2;

  const canvas = document.createElement("canvas");
  canvas.width = vw * dpr;
  canvas.height = vh * dpr;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.width = vw * dpr;
  overlayCanvas.height = vh * dpr;
  document.body.appendChild(overlayCanvas);
  const octx = overlayCanvas.getContext("2d");

  const svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svgEl.setAttribute("width", String(vw));
  svgEl.setAttribute("height", String(vh));
  document.body.appendChild(svgEl);

  const renderer = new MatrixCanvasRenderer();
  const overlay = new OverlayCanvasRenderer();

  // LOD 1 (14x18 @ DPR=2, ~72x34 visible cells = ~2,448 cells/frame)
  const vp1 = new ViewportGeometry({ viewportWidth: vw, viewportHeight: vh, cellWidth: 14, cellHeight: 18, dpr });
  vp1.syncProjection(proj);
  const canvasLod1 = measureScrollSweep((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    renderer.render(ctx, { model, projection: proj, viewport: vp1, palette: "clustal", referenceRow: 0, summary });
  }, 40);

  // Overlay selection latency
  const overlayBench = measureScrollSweep((i) => {
    overlay.render(octx, vp1, proj, {
      selection: { kind: "column", column: 1 + (i % 60) },
      hoveredCell: { visibleRow: i % 30, visibleCol: i % 60 },
      focusedCell: { origRow: i % 30, column: 1 + (i % 60) },
    });
  }, 40);

  // LOD 2 (zoomed out: cellWidth=1.5px, cellHeight=2px -> ~667x300 = ~200,000 visible cells/frame!)
  const vp2 = new ViewportGeometry({ viewportWidth: vw, viewportHeight: vh, cellWidth: 1.5, cellHeight: 2, dpr });
  vp2.syncProjection(proj);
  const canvasLod2 = measureScrollSweep((i) => {
    vp2.setScroll((i * 41) % Math.max(1, vp2.maxScrollX), (i * 211) % Math.max(1, vp2.maxScrollY));
    renderer.render(ctx, { model, projection: proj, viewport: vp2, palette: "clustal", referenceRow: 0, summary });
  }, 30);

  // Virtual SVG baseline (same 1000x600 viewport, 14x18 cells)
  const svgBaseline = measureScrollSweep((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    renderVirtualSvgFrame(svgEl, model, proj, vp1);
  }, 15);

  const heapMiB = performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null;

  renderer.dispose();
  canvas.remove();
  overlayCanvas.remove();
  svgEl.remove();

  return {
    dataset: rows + "x" + width,
    slabs: model.slabCount,
    totalInsertions: model.totalInsertions,
    parseMs: Number(parseMs.toFixed(1)),
    summaryMs: Number(summaryMs.toFixed(1)),
    canvasLod1_14x18_dpr2: canvasLod1,
    canvasLod2_pixelOverview: canvasLod2,
    overlaySelect: overlayBench,
    virtualSvgBaseline_14x18: svgBaseline,
    speedupCanvasVsSvg: Number((svgBaseline.medianMs / Math.max(0.01, canvasLod1.medianMs)).toFixed(1)),
    jsHeapMiB: heapMiB,
  };
}

window.__runBench = async () => {
  const results = [];
  results.push(await runDataset(5000, 2000));
  results.push(await runDataset(10000, 2000));
  return results;
};
`;

async function runCdpBenchmark() {
  const built = await esbuild.build({
    stdin: { contents: HARNESS_CODE, resolveDir: ROOT, loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
  });
  const jsBundle = built.outputFiles[0].text;
  const html = `<!doctype html><html><body><script>${jsBundle}</script></body></html>`;

  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  const userDataDir = mkdtempSync(join(tmpdir(), "seqloom-chrome-"));
  const chrome = spawn(
    "/usr/bin/google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      url,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  try {
    // Wait for DevTools WebSocket URL on stderr
    const wsUrl = await new Promise((resolveWs, rejectWs) => {
      let buf = "";
      const timer = setTimeout(() => rejectWs(new Error("Timed out waiting for Chrome DevTools")), 15_000);
      chrome.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolveWs(m[1]);
        }
      });
      chrome.on("exit", (code) => {
        clearTimeout(timer);
        rejectWs(new Error(`Chrome exited early with code ${code}: ${buf}`));
      });
    });

    // Discover the page target WebSocket
    const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
    let pageWsUrl = null;
    for (let attempt = 0; attempt < 20; attempt++) {
      const resp = await fetch(`${httpBase}/json/list`);
      const targets = await resp.json();
      const page = targets.find((t) => t.type === "page" && t.url.startsWith("http://127.0.0.1"));
      if (page?.webSocketDebuggerUrl) {
        pageWsUrl = page.webSocketDebuggerUrl;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!pageWsUrl) throw new Error("Failed to find Chrome page target");

    const ws = new WebSocket(pageWsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    });

    let msgId = 0;
    const sendCdp = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++msgId;
        const onMsg = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id === id) {
            ws.removeEventListener("message", onMsg);
            if (msg.error) rej(new Error(msg.error.message));
            else res(msg.result);
          }
        };
        ws.addEventListener("message", onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    // Wait until window.__runBench is defined
    for (let i = 0; i < 30; i++) {
      const check = await sendCdp("Runtime.evaluate", {
        expression: "typeof window.__runBench",
        returnByValue: true,
      });
      if (check.result?.value === "function") break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const evalRes = await sendCdp("Runtime.evaluate", {
      expression: "window.__runBench()",
      awaitPromise: true,
      returnByValue: true,
    });

    ws.close();

    if (evalRes.exceptionDetails) {
      throw new Error(`Browser benchmark exception: ${JSON.stringify(evalRes.exceptionDetails)}`);
    }

    const results = evalRes.result.value;
    console.log("\n=== SeqLoom Real Headless Chromium Benchmark (1000x600 viewport, DPR=2) ===");
    console.log(JSON.stringify(results, null, 2));
  } finally {
    const exited = new Promise((r) => chrome.once("exit", r));
    chrome.kill("SIGKILL");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    server.close();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Chrome sub-processes may still be flushing temp profile on exit
    }
  }
}

await runCdpBenchmark();

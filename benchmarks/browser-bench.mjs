/**
 * Real Headless Chromium Benchmark (SL-AC07, P1 #11):
 * Explicitly separates:
 *  1. Synchronous Canvas2D draw micro-benchmark (LOD 1 & LOD 2 draw time ms, NOT equated to presented FPS)
 *  2. Real end-to-end `createViewer` + Web Worker load-to-interactive + continuous requestAnimationFrame scroll intervals.
 */
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
import { runSafariBenchmark } from "./safari-runner.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const BROWSER = process.argv.includes("--local-safari") ? "Local Safari" : process.argv.includes("--wkwebview") ? "WKWebView" : process.argv.includes("--safari") ? "Safari" : "Chromium";
const BENCH_DURATION_MS = Number(process.env.SEQLOOM_BENCH_DURATION_MS ?? 10000);
if (!Number.isFinite(BENCH_DURATION_MS) || BENCH_DURATION_MS < 1000) throw new Error("SEQLOOM_BENCH_DURATION_MS must be at least 1000");

const HARNESS_CODE = `
import {
  parseAlignment,
  buildProjection,
  createIdentityProjection,
  codeToChar,
  resolveCellColor,
} from "./src/index.ts";
import {
  MatrixCanvasRenderer,
  MonochromeGlyphAtlas,
  OverlayCanvasRenderer,
  ViewportGeometry,
} from "./src/renderer/index.ts";
import { createViewer } from "./src/viewer/index.ts";
import { mountMsa } from "./src/viewer/host.ts";
import { parseAlignmentStream } from "./src/parsers/index.ts";
const checkHost = ${process.argv.includes("--host")};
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

function measureSyncDraw(fn, frames = 40) {
  for (let i = 0; i < 5; i++) fn(i);
  const times = [];
  for (let i = 0; i < frames; i++) {
    const t0 = performance.now();
    fn(i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return {
    medianDrawMs: Number(percentile(times, 50).toFixed(2)),
    p95DrawMs: Number(percentile(times, 95).toFixed(2)),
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
  void svgEl.getBoundingClientRect();
}

async function runRealViewerRafBench(text, rows) {
  const phase = (name) => fetch("/__bench_phase?dataset=" + rows + "x2000&phase=" + name, {cache:"no-store"});
  const canvasProbes = [];
  const probeCanvasEncoding = async (stage, variant = "detached") => {
    if (variant.startsWith("offscreen") && typeof OffscreenCanvas === "undefined") {
      canvasProbes.push({ stage, variant, available: false });
      return;
    }
    const offscreen = variant.startsWith("offscreen");
    const attached = variant === "attached";
    const canvas = offscreen ? new OffscreenCanvas(142, 68) : document.createElement("canvas");
    canvas.width = 142; canvas.height = 68;
    if (attached) {
      canvas.style.cssText = "position:fixed;left:0;top:0;z-index:9999";
      document.body.appendChild(canvas);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    const context = canvas.getContext("2d", variant.includes("read-often") ? { willReadFrequently: true } : undefined);
    if (context) { context.fillStyle = "#ff0000"; context.fillRect(0, 0, 1, 1); }
    let pixel;
    try { pixel = context ? Array.from(context.getImageData(0, 0, 1, 1).data) : null; }
    catch (error) { pixel = String(error); }
    let blob;
    try { blob = offscreen ? await canvas.convertToBlob({type:"image/png"}) : await new Promise((resolve) => canvas.toBlob(resolve, "image/png")); }
    catch (error) { blob = String(error); }
    let dataUrl;
    try { dataUrl = offscreen ? null : canvas.toDataURL("image/png").slice(0, 24); }
    catch (error) { dataUrl = String(error); }
    canvasProbes.push({ stage, variant, context: Boolean(context), pixel, blob: blob instanceof Blob ? blob.size : blob || null, dataUrl });
    canvas.width = canvas.height = 0;
    if (attached) canvas.remove();
  };
  for (const variant of ["detached", "read-often", "attached", "offscreen", "offscreen-read-often"]) {
    await probeCanvasEncoding("before-viewer", variant);
  }
  const isRed = (probe) => Array.isArray(probe?.pixel) && probe.pixel.join(",") === "255,0,0,255";
  const defaultCanvasWorks = isRed(canvasProbes.find((probe) => probe.variant === "detached"));
  const readbackCanvasWorks = isRed(canvasProbes.find((probe) => probe.variant === "read-often"));
  if (!defaultCanvasWorks && !readbackCanvasWorks) {
    throw new Error("Canvas pixel readback unavailable before viewer initialization; probes=" + JSON.stringify(canvasProbes));
  }
  const host = document.createElement("div");
  host.style.width = "1160px";
  host.style.height = "680px";
  document.body.appendChild(host);

  await phase("before-first-viewer");
  await phase("loading-first-viewer");
  const tStart = performance.now();
  const viewer = checkHost
    ? mountMsa(host, {source:new Blob([text]), format:"a3m", presentation:"embedded"})
    : createViewer(host, { presentation: "studio", theme: "light" });
  if (checkHost) await viewer.ready;
  else await viewer.controller.load(text, { format: "a3m" });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const firstPresentedFrameMs = performance.now() - tStart;
  const workerActive = viewer.controller.workerActive;
  // RAF alone does not prove the matrix was painted. Require actual, varied
  // pixels from the mounted Viewer before accepting performance measurements.
  const matrix = viewer.root.querySelector(".sl-stage canvas");
  let colors;
  let hasDarkGlyph = false;
  let hasColorTile = false;
  let canvasReadbackHint;
  try {
    const ctx = matrix.getContext("2d");
    canvasReadbackHint = ctx.getContextAttributes?.().willReadFrequently === true || (!defaultCanvasWorks && readbackCanvasWorks);
    const data = ctx.getImageData(0, 0, Math.min(100, matrix.width), Math.min(100, matrix.height)).data;
    colors = new Set();
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i+1], b = data[i+2], a = data[i+3];
      if (colors.size < 2) colors.add(r + "," + g + "," + b + "," + a);
      if (a > 200 && r < 70 && g < 70 && b < 70) hasDarkGlyph = true;
      if (a > 200 && Math.max(r, g, b) - Math.min(r, g, b) > 20) hasColorTile = true;
    }
  } catch (error) {
    throw new Error("Viewer canvas pixel readback failed: " + String(error) + "; probes=" + JSON.stringify(canvasProbes));
  }
  if (colors.size < 2 || !hasDarkGlyph || !hasColorTile) {
    throw new Error("Viewer canvas did not contain expected colored tiles and glyphs");
  }
  await probeCanvasEncoding("first-viewer");
  await phase("one-viewer-loaded");

  const secondHost = document.createElement("div");
  secondHost.style.width = "600px"; secondHost.style.height = "360px";
  document.body.appendChild(secondHost);
  const second = createViewer(secondHost, { presentation: "embedded", theme: "light" });
  await phase("loading-second-viewer");
  const multiStart = performance.now();
  await second.controller.load(text, { format: "a3m" });
  const secondLoadMs = performance.now() - multiStart;
  const independentModels = viewer.controller.model !== second.controller.model;
  await probeCanvasEncoding("two-viewers");
  if (!workerActive || !second.controller.workerActive || !independentModels) {
    throw new Error("Both viewers must load independently with an active Worker");
  }
  if (viewer.controller.model.rowCount !== rows || viewer.controller.model.width !== 2000 ||
      viewer.controller.model.getInsertionAt(0, 80) !== "gggg") {
    throw new Error("Unexpected alignment or A3M insertion in browser acceptance");
  }

  const longTasks = [];
  await phase("two-viewers-interacting");
  let observer = null;
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration)));
    observer.observe({ type: "longtask", buffered: false });
  }
  let peakJsHeap = performance.memory?.usedJSHeapSize ?? null;
  const selectionDelays = [];

  // Presented frame intervals while two instances are mounted, scrolling and zooming.
  const rafDeltas = [];
  await new Promise((resolveRaf) => {
    let prev = performance.now();
    let count = 0;
    const start = performance.now();
    let selectionAt = null;
    const step = (now) => {
      if (count > 0) rafDeltas.push(now - prev);
      if (selectionAt !== null) { selectionDelays.push(now - selectionAt); selectionAt = null; }
      prev = now;
      const vp = viewer.controller.viewport;
      viewer.dispatch({
        type: "setScroll",
        x: (count * 173) % Math.max(1, vp.maxScrollX),
        y: (count * 1217) % Math.max(1, vp.maxScrollY),
      });
      if (count % 30 === 0) {
        viewer.dispatch({ type: "setZoom", cellWidth: count % 60 === 0 ? 10 : 14 });
        selectionAt = performance.now();
        viewer.dispatch({ type: "selection.set", target: { kind: "column", column: 1 + (count % 100) } });
      }
      if (performance.memory) peakJsHeap = Math.max(peakJsHeap ?? 0, performance.memory.usedJSHeapSize);
      count++;
      if (now - start < window.__SEQLOOM_BENCH_DURATION_MS__) requestAnimationFrame(step);
      else resolveRaf();
    };
    requestAnimationFrame(step);
  });

  rafDeltas.sort((a, b) => a - b);
  selectionDelays.sort((a, b) => a - b);
  if (observer) { longTasks.push(...observer.takeRecords().map((e) => e.duration)); observer.disconnect(); }
  const elapsed = rafDeltas.reduce((a, b) => a + b, 0);
  const res = {
    workerActive,
    hostAdapter: checkHost,
    renderedCanvasVerified: true,
    canvasReadbackHint,
    firstPresentedFrameMs: Number(firstPresentedFrameMs.toFixed(1)),
    secondLoadMs: Number(secondLoadMs.toFixed(1)), independentModels,
    durationMs: Number(elapsed.toFixed(1)), frameIntervals: rafDeltas.length,
    meanFps: elapsed ? Number((rafDeltas.length * 1000 / elapsed).toFixed(1)) : null,
    rafIntervalMedianMs: Number(percentile(rafDeltas, 50).toFixed(2)),
    rafIntervalP95Ms: Number(percentile(rafDeltas, 95).toFixed(2)),
    selectionToNextFrameP95Ms: Number(percentile(selectionDelays, 95).toFixed(2)),
    longTasks: observer ? { count: longTasks.length, maxMs: Math.max(0, ...longTasks) } : null,
    peakJsHeapMiB: peakJsHeap === null ? null : Number((peakJsHeap / 1048576).toFixed(1)),
  };
  await probeCanvasEncoding("after-interaction");

  // Run functional acceptance after timing, so export and decoding are not
  // counted as interaction frames. Exercise actual browser SVG-to-PNG paths.
  if (rows === 5000) {
    viewer.dispatch({ type: "selection.set", target: { kind: "cell", origRow: 0, column: 81 } });
    const selection = viewer.controller.inspectSelection();
    if (selection?.symbol !== "A" || selection.residuePosition !== 85) {
      throw new Error("Browser selection did not preserve A3M insertion coordinates");
    }
    const selectedFigure = { ...viewer.controller.selectionFigureOptions(), layout: { widthMm: 12 } };
    const selectedSvg = viewer.exportSvg(selectedFigure);
    if (selectedSvg.metadata.renderedRows !== 1 || selectedSvg.metadata.renderedColumns !== 1) throw new Error("Selected cell SVG export used the wrong range");
    const selectedPng = new Uint8Array(await (await viewer.exportPngBlob(300, selectedFigure)).arrayBuffer());
    if (selectedPng.length < 33 || new DataView(selectedPng.buffer, selectedPng.byteOffset, selectedPng.byteLength).getUint32(16) !== Math.round(12 / 25.4 * 300)) throw new Error("Selected cell PNG export has wrong dimensions");
    const figure = {
      rows: { mode: "ids", ids: ["r0", "r1"] },
      columns: { mode: "ranges", ranges: [[1, 3], [8, 10]] },
      tracks: ["logo"], layout: { widthMm: 12 }, theme: "transparent",
    };
    const svg = viewer.exportSvg(figure);
    if (svg.metadata.renderedRows !== 2 || svg.metadata.renderedColumns !== 6 || !svg.svg.includes("<path")) {
      throw new Error("Browser SVG range or vector logo export failed");
    }
    const png = [];
    for (const dpi of [300, 600, 1200]) {
      let blob;
      try {
        blob = await viewer.exportPngBlob(dpi, figure);
      } catch (error) {
        // Distinguish export failure from an environment that cannot encode even
        // a same-size plain canvas (for example, a browser resource limit).
        const probe = document.createElement("canvas");
        probe.width = Math.round(12 / 25.4 * dpi);
        probe.height = Math.max(1, Math.round(svg.heightPx / svg.widthPx * probe.width));
        const probeContext = probe.getContext("2d");
        if (probeContext) probeContext.fillRect(0, 0, 1, 1);
        const probeBlob = await new Promise((resolve) => probe.toBlob(resolve, "image/png"));
        let probeDataUrl;
        try { probeDataUrl = probe.toDataURL("image/png").slice(0, 24); }
        catch (probeError) { probeDataUrl = String(probeError); }
        throw new Error("PNG export at " + dpi + " DPI failed: " + String(error) +
          "; plain canvas " + probe.width + "x" + probe.height + " toBlob=" + Boolean(probeBlob) +
          " toDataURL=" + probeDataUrl + "; probes=" + JSON.stringify(canvasProbes));
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) {
        throw new Error("Browser export did not produce a PNG");
      }
      let pixelsPerMeter = -1;
      for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        if (offset + 12 + length > bytes.length) throw new Error("Malformed PNG chunk");
        if (bytes[offset + 4] === 112 && bytes[offset + 5] === 72 && bytes[offset + 6] === 89 && bytes[offset + 7] === 115 && length === 9) {
          pixelsPerMeter = view.getUint32(offset + 8);
          break;
        }
        offset += length + 12;
      }
      const width = view.getUint32(16);
      if (width !== Math.round(12 / 25.4 * dpi) || pixelsPerMeter !== Math.round(dpi / 0.0254)) {
        throw new Error("Browser PNG size or resolution metadata is incorrect at " + dpi + " DPI");
      }
      const url = URL.createObjectURL(blob);
      try {
        const image = await new Promise((resolve, reject) => {
          const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = url;
        });
        const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext("2d", {willReadFrequently:true}); context.drawImage(image, 0, 0);
        if (context.getImageData(0, 0, 1, 1).data[3] !== 0) throw new Error("Browser PNG transparency was lost");
      } finally { URL.revokeObjectURL(url); }
      png.push({ dpi, width, pixelsPerMeter, transparent: true });
    }
    res.functionalAcceptance = { a3mInsertionResidue: selection.residuePosition, svgRows: 2, svgColumns: 6, vectorLogo: true, png, canvasProbes };
  }

  second.dispose(); secondHost.remove();
  viewer.dispose();
  host.remove();
  await phase("after-disposal");
  return res;
}

function verifySoftwareGlyphs() {
  const model = parseAlignment(">a\\n-ACDEFGHIKLMNPQRSTVWYUOBZJX*\\n>b\\n-VCDEFGHIKLMNPQRSTVWYUOBZJX*\\n", {format:"fasta"});
  const projection = buildProjection(model, {columnRanges:[[1,6],[9,19],[23,28]]});
  const viewport = new ViewportGeometry({viewportWidth:400,viewportHeight:45,cellWidth:14,cellHeight:18,dpr:2});
  viewport.syncProjection(projection); viewport.setScroll(3, 2);
  const opts = {willReadFrequently:true};
  const results = [];
  for (const palette of ["clustal", "identity"]) {
    const canvases = [document.createElement("canvas"), document.createElement("canvas")];
    canvases.forEach((canvas) => { canvas.width = 800; canvas.height = 90; });
    const contexts = canvases.map((canvas) => canvas.getContext("2d", opts));
    const renderers = [new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, opts)),
      new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, opts), true)];
    const metrics = contexts.map((context, i) => renderers[i].render(context,
      {model,projection,viewport,palette,referenceRow:0,backgroundColor:"#ffffff"}));
    const baseline = contexts[0].getImageData(0,0,800,90).data;
    const batched = contexts[1].getImageData(0,0,800,90).data;
    let totalDifference = 0, changedComponents = 0;
    for (let i = 0; i < baseline.length; i++) {
      const delta = Math.abs(baseline[i] - batched[i]);
      totalDifference += delta; if (delta > 8) changedComponents++;
    }
    const meanDifference = totalDifference / baseline.length;
    const changedFraction = changedComponents / baseline.length;
    if (meanDifference > 0.3 || changedFraction > 0.002) {
      throw new Error("Batched glyph pixels differ from atlas in " + palette + ": " + meanDifference + "/" + changedFraction);
    }
    results.push({palette, batched:metrics[1].drawCalls < metrics[0].drawCalls, meanDifference, changedFraction});
    renderers.forEach((renderer) => renderer.dispose());
    canvases.forEach((canvas) => { canvas.width = canvas.height = 0; });
  }
  return results;
}

async function runDataset(rows, width) {
  const dataset = rows + "x" + width;
  await fetch("/__bench_phase?dataset=" + encodeURIComponent(dataset), { cache: "no-store" });
  const text = buildA3m(rows, width);
  const realViewerE2E = await runRealViewerRafBench(text, rows);
  const softwareGlyphValidation = verifySoftwareGlyphs();
  await fetch("/__bench_phase?dataset=", { cache: "no-store" });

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
  const contextOptions = realViewerE2E.canvasReadbackHint ? {willReadFrequently:true} : undefined;

  const canvas = document.createElement("canvas");
  canvas.width = vw * dpr;
  canvas.height = vh * dpr;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d", contextOptions);

  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.width = vw * dpr;
  overlayCanvas.height = vh * dpr;
  document.body.appendChild(overlayCanvas);
  const octx = overlayCanvas.getContext("2d", contextOptions);

  const svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svgEl.setAttribute("width", String(vw));
  svgEl.setAttribute("height", String(vh));
  document.body.appendChild(svgEl);

  const renderer = new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, contextOptions), contextOptions?.willReadFrequently === true);
  const overlay = new OverlayCanvasRenderer();

  const vp1 = new ViewportGeometry({ viewportWidth: vw, viewportHeight: vh, cellWidth: 14, cellHeight: 18, dpr });
  vp1.syncProjection(proj);
  const drawLod1 = measureSyncDraw((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    renderer.render(ctx, { model, projection: proj, viewport: vp1, palette: "clustal", referenceRow: 0, summary });
  }, 35);

  // Diagnostic comparisons isolate atlas source and glyph compositing costs. These
  // are synchronous drawing measurements, not end-to-end frame-rate claims.
  const htmlAtlas = new MonochromeGlyphAtlas((w, h) => {
    const source = document.createElement("canvas");
    source.width = w; source.height = h;
    return source;
  }, contextOptions);
  const htmlRenderer = new MatrixCanvasRenderer(htmlAtlas, contextOptions?.willReadFrequently === true);
  const backgroundOnlyRenderer = new MatrixCanvasRenderer(new MonochromeGlyphAtlas(() => null, contextOptions));
  const drawHtmlAtlas = measureSyncDraw((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    htmlRenderer.render(ctx, { model, projection: proj, viewport: vp1, palette: "clustal", referenceRow: 0, summary });
  }, 15);
  const drawWithoutGlyphs = measureSyncDraw((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    backgroundOnlyRenderer.render(ctx, { model, projection: proj, viewport: vp1, palette: "clustal", referenceRow: 0, summary });
  }, 15);

  const overlayBench = measureSyncDraw((i) => {
    overlay.render(octx, vp1, proj, {
      selection: { kind: "column", column: 1 + (i % 60) },
      hoveredCell: { visibleRow: i % 30, visibleCol: i % 60 },
      focusedCell: { origRow: i % 30, column: 1 + (i % 60) },
    });
  }, 35);

  const vp2 = new ViewportGeometry({ viewportWidth: vw, viewportHeight: vh, cellWidth: 1.5, cellHeight: 2, dpr });
  vp2.syncProjection(proj);
  const drawLod2 = measureSyncDraw((i) => {
    vp2.setScroll((i * 41) % Math.max(1, vp2.maxScrollX), (i * 211) % Math.max(1, vp2.maxScrollY));
    renderer.render(ctx, { model, projection: proj, viewport: vp2, palette: "clustal", referenceRow: 0, summary });
  }, 25);

  const svgBaseline = measureSyncDraw((i) => {
    vp1.setScroll((i * 197) % Math.max(1, vp1.maxScrollX), (i * 1733) % Math.max(1, vp1.maxScrollY));
    renderVirtualSvgFrame(svgEl, model, proj, vp1);
  }, 12);

  const heapMiB = performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null;

  renderer.dispose();
  htmlRenderer.dispose();
  backgroundOnlyRenderer.dispose();
  canvas.remove();
  overlayCanvas.remove();
  svgEl.remove();

  return {
    dataset,
    environment: { userAgent: navigator.userAgent, platform: navigator.platform, hardwareConcurrency: navigator.hardwareConcurrency, devicePixelRatio: window.devicePixelRatio, drawDpr: dpr, viewport: [innerWidth, innerHeight] },
    slabs: model.slabCount,
    totalInsertions: model.totalInsertions,
    syncParseMs: Number(parseMs.toFixed(1)),
    syncSummaryMs: Number(summaryMs.toFixed(1)),
    realViewerWorkerE2E: realViewerE2E,
    drawMicrobench: {
      softwareGlyphValidation,
      canvasLod1_14x18_dpr2: drawLod1,
      canvasLod1HtmlAtlas_14x18_dpr2: drawHtmlAtlas,
      canvasLod1WithoutGlyphs_14x18_dpr2: drawWithoutGlyphs,
      canvasLod2_pixelOverview: drawLod2,
      overlaySelect: overlayBench,
      virtualSvgBaseline_14x18: svgBaseline,
      drawSpeedupCanvasVsSvg: Number((svgBaseline.medianDrawMs / Math.max(0.01, drawLod1.medianDrawMs)).toFixed(1)),
    },
    jsHeapMiB: heapMiB,
  };
}

async function runRealProteinFixture() {
  const dataset = "pfam-pf02294-stockholm";
  await fetch("/__bench_phase?dataset=" + dataset, { cache: "no-store" });
  const text = await (await fetch("/__fixture/pfam", {cache:"no-store"})).text();
  const host = document.createElement("div");
  host.style.width = "1160px"; host.style.height = "680px";
  document.body.appendChild(host);
  const viewer = createViewer(host, { presentation:"studio", theme:"light" });
  try {
    const start = performance.now();
    await viewer.controller.load(text, {format:"stockholm"});
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const firstPresentedFrameMs = performance.now() - start;
    const model = viewer.controller.model;
    if (!viewer.controller.workerActive || !model.embeddedTracks.some((t) => t.id === "stockholm:SS_cons")) throw new Error("Pfam fixture did not load with Worker and SS_cons");
    const intervals = [];
    await new Promise((resolve) => {
      let previous = null, first = null, n = 0;
      const frame = (now) => {
        if (first === null) first = now;
        if (previous !== null) intervals.push(now - previous);
        previous = now;
        const vp = viewer.controller.viewport;
        viewer.dispatch({type:"setScroll", x:(n * 173) % Math.max(1,vp.maxScrollX), y:(n * 211) % Math.max(1,vp.maxScrollY)});
        n++;
        if (now - first < window.__SEQLOOM_BENCH_DURATION_MS__) requestAnimationFrame(frame); else resolve();
      };
      requestAnimationFrame(frame);
    });
    intervals.sort((a,b) => a-b);
    return {dataset, provenance:"Biopython Tests/Stockholm/pfam2.seed.txt; Pfam PF02294; see tests/fixtures/README.md", rows:model.rowCount, width:model.width, embeddedTracks:model.embeddedTracks.length, workerActive:true, firstPresentedFrameMs:Number(firstPresentedFrameMs.toFixed(1)), rafIntervalP95Ms:Number(percentile(intervals,95).toFixed(2)), frameIntervals:intervals.length};
  } finally { viewer.dispose(); host.remove(); await fetch("/__bench_phase?dataset=", {cache:"no-store"}); }
}

window.__runBench = async () => {
  // Exercise the reader-only fallback even on browsers with native async iteration.
  const stream = new Blob([buildA3m(2,100)]).stream();
  const check = await parseAlignmentStream({ getReader: () => stream.getReader() }, {format:"a3m"});
  if (stream.locked || check.width!==100 || check.rowCount!==2) throw Error("Reader cleanup failed");
  const results = [];
  results.push(await runDataset(5000, 2000));
  results.push(await runDataset(10000, 2000));
  results.push(await runRealProteinFixture());
  return results;
};
`;

/** Sample Chromium + child RSS, including renderers that host Web Workers.
 * RSS is summed across processes and may count shared pages more than once. */
function sampleProcessTree(rootPid, includePss = false) {
  if (!["darwin","linux"].includes(process.platform) || !rootPid) return null;
  const output = spawnSync("ps", ["-e", "-o", "pid=,ppid=,rss="], { encoding: "utf8" });
  if (output.status !== 0) return null;
  const processes = output.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, ppid] of processes) {
      if (descendants.has(ppid) && !descendants.has(pid)) { descendants.add(pid); changed = true; }
    }
  }
  const included = processes.filter(([pid]) => descendants.has(pid));
  if (!included.some(([pid]) => pid === rootPid)) return null;
  let pssKiB = null;
  if (includePss && process.platform === "linux") {
    try {
      pssKiB = included.reduce((sum, [pid]) => {
        const match = /^Pss:\s+(\d+)\s+kB$/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"));
        if (!match) throw new Error("PSS unavailable");
        return sum + Number(match[1]);
      }, 0);
    } catch { pssKiB = null; }
  }
  return { rssKiB: included.reduce((sum, [, , rss]) => sum + rss, 0), pssKiB, processes: included.length };
}

async function runChromiumBenchmark(url, onSpawn) {
  const userDataDir = mkdtempSync(join(tmpdir(), "seqloom-chrome-"));
  const chrome = spawn(
    process.env.CHROME_PATH ?? (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : "/usr/bin/chromium"),
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--window-size=1280,800",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      url,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  onSpawn(chrome);

  try {
    const wsUrl = await new Promise((resolveWs, rejectWs) => {
      let buf = "";
      const timer = setTimeout(() => rejectWs(new Error("Timed out waiting for Chrome DevTools")), 15_000);
      chrome.once("error", (err) => { clearTimeout(timer); rejectWs(err); });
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

    return evalRes.result.value;
  } finally {
    const exited = new Promise((resolve) => {
      if (chrome.exitCode !== null || chrome.signalCode !== null) resolve();
      else chrome.once("exit", resolve);
    });
    chrome.kill("SIGKILL");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  }
}

async function runBrowserBenchmark() {
  const workerBuilt = await esbuild.build({
    entryPoints: [resolve(ROOT, "src/worker/entry.ts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
  });
  const built = await esbuild.build({
    stdin: { contents: HARNESS_CODE, resolveDir: ROOT, loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false,
  });

  const workerLiteral = JSON.stringify(workerBuilt.outputFiles[0].text).replaceAll("</script>", "<\\/script>");
  const jsBundle = built.outputFiles[0].text.replaceAll("</script>", "<\\/script>");
  const html = `<!doctype html><html><body><script>window.__SEQLOOM_WORKER_SRC__=${workerLiteral};window.__SEQLOOM_BENCH_DURATION_MS__=${BENCH_DURATION_MS};</script><script>${jsBundle}</script></body></html>`;

  let activeDataset = "";
  let activePhase = "";
  const memorySamples = new Map();
  const phaseSamples = new Map();
  let chrome;
  const sample = () => {
    if (!activeDataset) return;
    const current = sampleProcessTree(chrome?.pid);
    if (!current) return;
    const previous = memorySamples.get(activeDataset) ?? { rssKiB: 0, processes: 0, samples: 0 };
    memorySamples.set(activeDataset, {
      rssKiB: Math.max(previous.rssKiB, current.rssKiB),
      processes: Math.max(previous.processes, current.processes),
      samples: previous.samples + 1,
    });
    if (activePhase) {
      const key = activeDataset + "/" + activePhase;
      const phase = phaseSamples.get(key) ?? { peakRssKiB: 0, samples: 0 };
      phase.peakRssKiB = Math.max(phase.peakRssKiB, current.rssKiB);
      phase.samples++;
      phaseSamples.set(key, phase);
    }
  };
  const channel = crypto.randomUUID();
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const server = createServer((req, res) => {
    if (BROWSER === "Local Safari" && req.url === "/" + channel && req.method === "POST") {
      let json = "";
      req.on("data", chunk => { if (json.length < 65536) json += chunk; });
      req.on("end", () => { res.end("OK"); finish(json); });
      return;
    }
    if (req.url === "/__fixture/pfam") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(readFileSync(resolve(ROOT, "tests/fixtures/biopython/pfam2.seed.txt")));
      return;
    }
    if (req.url?.startsWith("/__bench_phase?")) {
      const params = new URL(req.url, "http://localhost").searchParams;
      activeDataset = params.get("dataset") ?? "";
      activePhase = params.get("phase") ?? "";
      sample();
      if (activeDataset && activePhase) {
        const snapshot = sampleProcessTree(chrome?.pid, true);
        const phase = phaseSamples.get(activeDataset + "/" + activePhase);
        if (phase && snapshot) { phase.startRssKiB = snapshot.rssKiB; phase.startPssKiB = snapshot.pssKiB; }
      }
      res.writeHead(204); res.end(); return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(BROWSER === "Local Safari" && req.url === "/" + channel
      ? html + `<script>window.__runBench().catch(e=>({error:String(e)})).then(async results=>{
        await fetch(location.pathname,{method:"POST",body:JSON.stringify(results)});
        document.body.textContent="SeqLoom benchmark complete. You can close this tab.";
      })</script>` : html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  const sampler = setInterval(sample, 250);
  try {
    const results = BROWSER === "Local Safari"
      ? await (async () => {
          if (spawnSync("open", ["-a", "Safari", url + channel]).status !== 0) throw Error("Cannot open Safari");
          let timer;
          try {
            const result = JSON.parse(await Promise.race([response, new Promise((_, reject) => {
              timer = setTimeout(() => reject(Error("Safari timeout")), 240000);
            })]));
            if (!Array.isArray(result)) throw Error(result.error);
            return result;
          } finally { clearTimeout(timer); }
        })()
      : BROWSER === "WKWebView"
      ? await new Promise((resolveResults, reject) => {
          const temp = mkdtempSync(join(tmpdir(), "seqloom-wk-"));
          const executable = join(temp, "bench");
          const build = spawnSync("clang", ["-fobjc-arc", "-framework", "Cocoa", "-framework", "WebKit",
            resolve(ROOT, "benchmarks/wkwebview.m"), "-o", executable], { stdio: "inherit" });
          if (build.status !== 0) {
            rmSync(temp, { recursive: true, force: true });
            return reject(Error("WKWebView build failed"));
          }
          const runner = spawn(executable, [url], { timeout: 300000 });
          let body = "";
          runner.stdout.on("data", chunk => { body += chunk; });
          runner.stderr.pipe(process.stderr);
          runner.on("error", reject);
          runner.on("close", code => {
            rmSync(temp, { recursive: true, force: true });
            if (code !== 0) return reject(Error("WKWebView exited " + code));
            try { resolveResults(JSON.parse(body)); } catch (error) { reject(error); }
          });
        })
      : BROWSER === "Safari"
      ? await runSafariBenchmark(url)
      : await runChromiumBenchmark(url, (child) => { chrome = child; });
    for (const result of results) {
      const peak = memorySamples.get(result.dataset);
      result.browserProcessTreeMemory = peak ? {
        peakSummedRssMiB: Number((peak.rssKiB / 1024).toFixed(1)),
        maxProcesses: peak.processes, samples: peak.samples, intervalMs: 250,
      } : null;
      result.browserProcessTreeMemoryPhases = Object.fromEntries(
        [...phaseSamples].filter(([key]) => key.startsWith(result.dataset + "/")).map(([key, value]) => [key.slice(result.dataset.length + 1), value]),
      );
      result.collector = {
        platform: process.platform, kernel: release(), cpuModel: cpus()[0]?.model ?? null,
        logicalCpus: cpus().length, totalMemoryMiB: Math.round(totalmem() / 1048576), node: process.version,
        graphicsConfig: process.env.SEQLOOM_BENCH_GRAPHICS_CONFIG ?? "browser default",
      };
    }
    if (process.env.SEQLOOM_BENCH_OUTPUT) writeFileSync(resolve(process.env.SEQLOOM_BENCH_OUTPUT), JSON.stringify(results, null, 2) + "\n");
    console.log(`\n=== SeqLoom ${BROWSER} E2E + Draw Micro-Benchmark ===`);
    console.log(JSON.stringify(results, null, 2));
  } finally {
    clearInterval(sampler);
    server.close();
  }
}

await runBrowserBenchmark();

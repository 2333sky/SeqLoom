import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { parseAlignmentAsync } from "../src/index.ts";
import {
  ViewerController,
  resolveI18n,
  resolvePresentationForWidth,
} from "../src/viewer/index.ts";

const ROOT = resolve(import.meta.dirname, "..");

test("SL-AC09: Presentation breakpoints, keyboard focus, i18n, and non-reloading layout switch", async () => {
  assert.equal(resolvePresentationForWidth("auto", 1200), "studio");
  assert.equal(resolvePresentationForWidth("auto", 900), "embedded");
  assert.equal(resolvePresentationForWidth("auto", 640), "compact");
  assert.equal(resolvePresentationForWidth("compact", 1400), "compact");

  const zh = resolveI18n("zh", { title: "CustomSeqLoom" });
  assert.equal(zh.title, "CustomSeqLoom");
  assert.equal(zh.inspector, "位点详情");

  const ctrl = new ViewerController({ presentation: "auto", viewportWidth: 1200, viewportHeight: 400 });
  const a3m = ">WT\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n";
  await ctrl.load(a3m, { format: "a3m", computeSha256: true });
  assert.equal(ctrl.generation, 1);
  assert.equal(ctrl.resolvedPresentation, "studio");

  // Select a cell, then resize through embedded -> compact -> studio: model must NOT reload and selection persists
  ctrl.selectFromUser({ kind: "cell", origRow: 1, column: 3 });
  ctrl.setContainerSize(820, 600, 400);
  assert.equal(ctrl.resolvedPresentation, "embedded");
  assert.equal(ctrl.generation, 1);
  assert.deepEqual(ctrl.selection, { kind: "cell", origRow: 1, column: 3 });

  ctrl.setContainerSize(540, 400, 300);
  assert.equal(ctrl.resolvedPresentation, "compact");
  assert.equal(ctrl.generation, 1);
  assert.deepEqual(ctrl.selection, { kind: "cell", origRow: 1, column: 3 });

  // Keyboard navigation moves focus & updates selection
  ctrl.moveFocus(0, 1);
  assert.deepEqual(ctrl.focusedCell, { origRow: 1, column: 4 });
  assert.deepEqual(ctrl.selection, { kind: "cell", origRow: 1, column: 4 });

  // Site Inspector includes exact coordinates, stats, and A3M insertion list at boundary 2
  ctrl.selectFromUser({ kind: "insertion-boundary", afterMatchColumn: 2, origRow: 1 });
  const snap = ctrl.inspectSelection();
  assert.ok(snap !== null);
  assert.equal(snap.insertionBoundary, 2);
  assert.equal(snap.totalInsertionEntries, 1);
  assert.deepEqual(snap.insertionEntries[0], { rowId: "r1", rowName: "hit1", sequence: "ggg" });

  ctrl.dispose();
});

test("SL-AC10: Programmatic selection defaults emit:false (no loop), ViewState@1 restore diagnostics, and multi-instance isolation", async () => {
  const modelA = await parseAlignmentAsync(">WT\nACDEFG\n>hit1\nACgggDEFG\n", {
    format: "a3m",
    computeSha256: true,
  });
  const modelB = await parseAlignmentAsync(">Other\nMKLP\n>Other2\nMK-P\n", {
    format: "fasta",
    computeSha256: true,
  });

  const v1 = new ViewerController();
  const v2 = new ViewerController();
  const v1Events = [];
  const v2Events = [];
  v1.subscribe((e) => v1Events.push(e));
  v2.subscribe((e) => v2Events.push(e));

  // Share the same immutable AlignmentModel across two independent ViewerControllers
  await v1.load(modelA);
  await v2.load(modelA);

  // Programmatic selection.set defaults to emit: false -> MUST NOT fire selection.changed
  v1.dispatch({ type: "selection.set", target: { kind: "column", column: 4 }, focus: true });
  assert.deepEqual(v1.selection, { kind: "column", column: 4 });
  assert.equal(v1Events.filter((e) => e.type === "selection.changed").length, 0);
  // v2 remains completely isolated
  assert.equal(v2.selection, null);

  // Explicit emit: true emits origin: "api"; user selection emits origin: "user"
  v1.dispatch({ type: "selection.set", target: { kind: "column", column: 5 }, emit: true });
  v2.selectFromUser({ kind: "cell", origRow: 1, column: 2 });
  assert.equal(v1Events.filter((e) => e.type === "selection.changed" && e.origin === "api").length, 1);
  assert.equal(v2Events.filter((e) => e.type === "selection.changed" && e.origin === "user").length, 1);

  // Export ViewState@1 (pure JSON, no path/token)
  v1.dispatch({ type: "setPalette", palette: "blosum62" });
  v1.dispatch({ type: "setReference", rowId: "r1" });
  const state = v1.exportState();
  const serialized = JSON.stringify(state);
  assert.equal(state.schemaVersion, 1);
  assert.equal(serialized.includes("token"), false);

  // Restore onto same source -> applied cleanly
  const sameReport = v2.restoreState(state);
  assert.ok(sameReport.applied.includes("selection"));
  assert.ok(sameReport.applied.includes("referenceRowId"));
  assert.equal(sameReport.skipped.length, 0);
  assert.equal(v2.palette, "blosum62");
  assert.equal(v2.referenceRowId, "r1");

  // Restore onto DIFFERENT source -> refuses stale selection & referenceRowId with explicit skipped diagnostics
  await v2.load(modelB);
  const diffReport = v2.restoreState(state);
  assert.ok(diffReport.skipped.some((s) => s.field === "selection" && s.reason === "source-identity-changed"));
  assert.ok(diffReport.skipped.some((s) => s.field === "referenceRowId" && s.reason === "source-identity-changed"));
  assert.equal(v2.selection, null); // stale selection NOT applied!

  // Disposing v1 does not corrupt shared modelA still usable independently
  v1.dispose();
  assert.equal(modelA.at(1, 3), "D");
  assert.equal(modelA.columnToResidue(1, 3), 6);
  v2.dispose();
});

test("SL-AC09: Built offline Studio HTML renders in real Headless Chromium with zero errors and interactive layout switching", async () => {
  const studioHtmlPath = resolve(ROOT, "dist/studio/seqloom-studio.html");
  assert.ok(existsSync(studioHtmlPath), "Run npm run build:studio before running browser viewer test");
  const html = readFileSync(studioHtmlPath, "utf8");

  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  const userDataDir = mkdtempSync(join(tmpdir(), "seqloom-studio-test-"));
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

  try {
    const wsUrl = await new Promise((resolveWs, rejectWs) => {
      let buf = "";
      const timer = setTimeout(() => rejectWs(new Error("Chrome DevTools timeout")), 15_000);
      chrome.once("error", (err) => { clearTimeout(timer); rejectWs(err); });
      chrome.once("exit", (code) => { clearTimeout(timer); rejectWs(new Error(`Chrome exited before DevTools started (${code}): ${buf}`)); });
      chrome.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolveWs(m[1]);
        }
      });
    });

    const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
    let pageWsUrl = null;
    for (let i = 0; i < 20; i++) {
      const targets = await (await fetch(`${httpBase}/json/list`)).json();
      const page = targets.find((t) => t.type === "page" && t.url.startsWith("http://127.0.0.1"));
      if (page?.webSocketDebuggerUrl) {
        pageWsUrl = page.webSocketDebuggerUrl;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(pageWsUrl, "Chrome page target not found");

    const ws = new WebSocket(pageWsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", rej, { once: true });
    });

    let id = 0;
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const cur = ++id;
        const onMsg = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id === cur) {
            ws.removeEventListener("message", onMsg);
            if (msg.error) rej(new Error(msg.error.message));
            else res(msg.result);
          }
        };
        ws.addEventListener("message", onMsg);
        ws.send(JSON.stringify({ id: cur, method, params }));
      });

    // Wait for __seqloomStudio model to finish loading
    let ready = false;
    for (let i = 0; i < 30; i++) {
      const check = await send("Runtime.evaluate", {
        expression: "Boolean(window.__seqloomStudio && window.__seqloomStudio.controller.model)",
        returnByValue: true,
      });
      if (check.result?.value === true) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, "Studio demo model failed to load in Chromium");

    const audit = await send("Runtime.evaluate", {
      expression: `(() => {
        const v = window.__seqloomStudio;
        const m = v.controller.model;
        v.controller.selectFromUser({ kind: "cell", origRow: 1, column: 12 });
        const snap = v.controller.inspectSelection();
        v.dispatch({ type: "setPresentation", presentation: "compact" });
        const compactPres = v.root.dataset.presentation;
        v.dispatch({ type: "setPresentation", presentation: "studio" });
        const studioPres = v.root.dataset.presentation;
        const svg = v.exportSvg();
        return {
          workerActive: v.controller.workerActive,
          rowCount: m.rowCount,
          width: m.width,
          tracksCount: v.controller.externalTracks.length,
          generation: v.controller.generation,
          inspectedResiduePos: snap?.residuePosition,
          compactPres,
          studioPres,
          svgStartsWithSvg: svg.svg.startsWith("<svg "),
          hasCanvas: v.root.querySelectorAll("canvas").length >= 4,
        };
      })()`,
      returnByValue: true,
    });

    ws.close();
    assert.equal(audit.exceptionDetails, undefined);
    const val = audit.result.value;
    assert.equal(val.workerActive, true);
    assert.equal(val.rowCount, 8);
    assert.equal(val.width, 28);
    assert.equal(val.tracksCount, 3);
    assert.equal(val.generation, 1); // layout switches did not reload model
    assert.equal(val.inspectedResiduePos, 14); // hit1 has "gg" insertion after col 11 -> col 12 is residue 14!
    assert.equal(val.compactPres, "compact");
    assert.equal(val.studioPres, "studio");
    assert.equal(val.svgStartsWithSvg, true);
    assert.equal(val.hasCanvas, true);
  } finally {
    const exited = new Promise((r) => chrome.once("exit", r));
    chrome.kill("SIGKILL");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    server.close();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {}
  }
});

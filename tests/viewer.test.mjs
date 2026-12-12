import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parseAlignmentAsync } from "../src/index.ts";
import {
  ViewerController,
  resolveI18n,
  resolvePresentationForWidth,
} from "../src/viewer/index.ts";

const ROOT = resolve(import.meta.dirname, "..");

test("selection export uses visible rows and non-contiguous columns", async () => {
  const ctrl = new ViewerController();
  await ctrl.load(">a\nACDEFG\n>b\nACDEFG\n", { format: "fasta" });
  ctrl.dispatch({ type: "setFilter", filter: { columnRanges: [[1, 2], [5, 6]] } });
  assert.throws(() => ctrl.selectionFigureOptions(), /Select a row/);
  ctrl.selectFromUser({ kind: "row", origRow: 1 });
  let result = ctrl.exportSvg(ctrl.selectionFigureOptions());
  assert.equal(result.metadata.renderedRows, 1);
  assert.equal(result.metadata.renderedColumns, 4);
  ctrl.selectFromUser({ kind: "cell", origRow: 1, column: 5 });
  result = ctrl.exportSvg(ctrl.selectionFigureOptions());
  assert.equal(result.metadata.renderedRows, 1);
  assert.equal(result.metadata.renderedColumns, 1);
  ctrl.selectFromUser({ kind: "column", column: 3 });
  assert.throws(() => ctrl.selectionFigureOptions(), /hidden/);
  ctrl.selectFromUser({ kind: "insertion-boundary", afterMatchColumn: 2 });
  assert.throws(() => ctrl.selectionFigureOptions(), /cannot be exported/);
  ctrl.dispose();
});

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
      "--accept-lang=en-US", // Studio follows navigator.language; assertions use English labels.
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
        const insertionHiddenByDefault = !v.controller.builtInTracks.includes("insertion");
        v.dispatch({ type: "track.setBuiltIn", id: "insertion", visible: true });
        const insertionCanBeEnabled = v.controller.builtInTracks.includes("insertion");
        v.controller.selectFromUser({ kind: "insertion-boundary", afterMatchColumn: 11, origRow: 1 });
        const insertionDetails = v.controller.inspectSelection()?.insertionEntries.some((entry) => entry.sequence === "gg");
        v.dispatch({ type: "setPresentation", presentation: "compact" });
        const compactPres = v.root.dataset.presentation;
        const compactSidebarHidden = v.root.querySelector(".sl-sidebar").hidden;
        v.dispatch({ type: "setPresentation", presentation: "embedded" });
        const embeddedPres = v.root.dataset.presentation;
        v.dispatch({ type: "setPresentation", presentation: "studio" });
        const studioPres = v.root.dataset.presentation;
        const studioThreeColumn = !v.root.querySelector(".sl-sidebar").hidden && !v.root.querySelector(".sl-inspector").hidden && Boolean(v.root.querySelector(".sl-stage"));
        const svg = v.exportSvg();
        return {
          workerActive: v.controller.workerActive,
          rowCount: m.rowCount,
          width: m.width,
          tracksCount: v.controller.externalTracks.length,
          generation: v.controller.generation,
          inspectedResiduePos: snap?.residuePosition,
          insertionHiddenByDefault,
          insertionCanBeEnabled,
          insertionDetails,
          compactPres,
          compactSidebarHidden,
          embeddedPres,
          studioPres,
          studioThreeColumn,
          svgStartsWithSvg: svg.svg.startsWith("<svg "),
          hasCanvas: v.root.querySelectorAll("canvas").length >= 4,
        };
      })()`,
      returnByValue: true,
    });

    assert.equal(audit.exceptionDetails, undefined);
    const val = audit.result.value;
    assert.equal(val.workerActive, true);
    assert.equal(val.rowCount, 8);
    assert.equal(val.width, 28);
    assert.equal(val.tracksCount, 3);
    assert.equal(val.generation, 1); // layout switches did not reload model
    assert.equal(val.inspectedResiduePos, 14); // hit1 has "gg" insertion after col 11 -> col 12 is residue 14!
    assert.equal(val.insertionHiddenByDefault, true);
    assert.equal(val.insertionCanBeEnabled, true);
    assert.equal(val.insertionDetails, true);
    assert.equal(val.compactPres, "compact");
    assert.equal(val.compactSidebarHidden, true);
    assert.equal(val.embeddedPres, "embedded");
    assert.equal(val.studioPres, "studio");
    assert.equal(val.studioThreeColumn, true);
    assert.equal(val.svgStartsWithSvg, true);
    assert.equal(val.hasCanvas, true);

    const pickAudit = await send("Runtime.evaluate", {
      expression: `(async () => {
        const v = window.__seqloomStudio, c = v.controller, vp = c.viewport;
        const find = selector => v.root.querySelector(selector);
        const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const ruler = find(".sl-ruler canvas"), stage = find(".sl-stage"), tracks = find(".sl-tracks canvas");
        const field = find(".sl-column-filter input");
        const [apply, reset] = v.root.querySelectorAll(".sl-column-filter button");
        const inspect = [...v.root.querySelectorAll(".sl-toggle")].find(b => b.textContent.trim() === "Inspector");
        const click = (target, i, keys = {}) => {
          const rect = target.getBoundingClientRect();
          target.dispatchEvent(new MouseEvent("click", {bubbles:true,
            clientX:rect.left + vp.colToViewportX(i-1) + vp.cellWidth/2,
            clientY:rect.top + (target === tracks ? rect.height - 13 : 6), ...keys}));
        };
        const geometry = () => [stage.clientWidth,stage.querySelector("canvas").width,ruler.width,tracks.width,vp.viewportWidth,vp.scrollX];
        const toggles = [];
        for (const presentation of ["embedded","studio"]) {
          v.dispatch({type:"setPresentation",presentation});
          await frame();
          const before = JSON.stringify(geometry());
          inspect.click();
          await frame();
          const hidden = getComputedStyle(find(".sl-inspector")).visibility === "hidden";
          const same = before === JSON.stringify(geometry());
          inspect.click();
          await frame();
          toggles.push(hidden && same && before === JSON.stringify(geometry()) &&
            getComputedStyle(find(".sl-inspector")).visibility === "visible");
        }
        click(tracks,6);
        await frame();
        const details = find(".sl-inspector").textContent;
        const variants = ["D6N","D6A","-3.2","-2.9"].every(label => details.includes(label));
        click(ruler,2);
        click(ruler,4,{shiftKey:true});
        click(ruler,8,{ctrlKey:true});
        click(ruler,9,{metaKey:true});
        click(ruler,9,{metaKey:true});
        const draft = field.value, beforeApply = c.projection.visibleCols.length;
        apply.click();
        await frame();
        const visible = [...c.projection.visibleCols];
        reset.click();
        const cleared = field.value;
        click(stage,5,{ctrlKey:true});
        click(stage,7,{shiftKey:true});
        const fromMatrix = field.value;
        reset.click();
        v.dispatch({type:"setPresentation",presentation:"embedded"});
        await frame();
        click(ruler,3);
        click(ruler,6,{ctrlKey:true});
        const quick = find(".sl-pick-actions");
        const quickText = quick.hidden ? null : quick.querySelector("output").textContent;
        quick.querySelector("button").click();
        const quickCols = [...c.projection.visibleCols];
        quick.querySelectorAll("button")[1].click();
        v.dispatch({type:"setPresentation",presentation:"studio"});
        await frame();
        return {toggles,variants,draft,beforeApply,visible,cleared,fromMatrix,quickText,quickCols};
      })()`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(pickAudit.exceptionDetails,undefined,JSON.stringify(pickAudit.exceptionDetails));
    assert.deepEqual(pickAudit.result.value,{
      toggles:[true,true],variants:true,draft:"2-4,8",beforeApply:28,visible:[2,3,4,8],cleared:"",fromMatrix:"5-7",quickText:"Columns 3,6",quickCols:[3,6],
    });

    const filterAudit = await send("Runtime.evaluate", {
      expression: `(async () => {
        const v = window.__seqloomStudio;
        const panel = v.root.querySelector('.sl-column-filter');
        const field = panel.querySelector("input");
        const [apply, reset] = panel.querySelectorAll("button");
        field.value = "2-4,8,12-14";
        apply.click();
        await new Promise(requestAnimationFrame);
        const cols = [...v.controller.projection.visibleCols];
        const breaks = v.controller.projection.columnBreaks;
        const svg = v.exportSvg().metadata.renderedColumns;
        const actual = await v.exportPngBlob(300);
        const expected = await v.exportPngBlob(300, {columns:{mode:"ranges",ranges:[[2,4],[8,8],[12,14]]}});
        const bytes = new Uint8Array(await actual.arrayBuffer());
        const ref = new Uint8Array(await expected.arrayBuffer());
        const samePng = bytes.length === ref.length && bytes.every((b,i) => b === ref[i]);
        reset.click();
        return {cols, breaks, svg, samePng, restored:v.controller.projection.visibleCols.length};
      })()`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(filterAudit.exceptionDetails, undefined, JSON.stringify(filterAudit.exceptionDetails));
    assert.deepEqual(filterAudit.result.value, {
      cols: [2,3,4,8,12,13,14], breaks: [3,4], svg: 7, samePng: true, restored: 28,
    });

    const exportAudit = await send("Runtime.evaluate", {
      expression: `(async () => {
        const v = window.__seqloomStudio;
        const root = v.root;
        const control = (name) => root.querySelector('[aria-label="' + name + '"]');
        control("Figure width (mm)").value = "12";
        control("Export row IDs").value = "r1,r2";
        control("Export match columns").value = "1-3,8-10";
        control("Figure background").value = "transparent";
        control("PNG DPI").value = "1200";
        const options = { layout: { widthMm: 12 }, rows: { mode: "ids", ids: ["r1", "r2"] }, columns: { mode: "ranges", ranges: [[1,3],[8,10]] }, theme: "transparent" };
        const expectedSvg = v.exportSvg(options).svg;
        let captured;
        const originalUrl = URL.createObjectURL;
        const originalClick = HTMLAnchorElement.prototype.click;
        URL.createObjectURL = function(blob) { captured = blob; return originalUrl.call(this, blob); };
        HTMLAnchorElement.prototype.click = function() {};
        const buttons = [...root.querySelectorAll('.sl-export button')];
        const svgButton = buttons.find((button) => button.textContent.trim() === "SVG");
        try {
          svgButton.click();
          const uiSvg = await captured.text();
          control("Figure width (mm)").value = "-1";
          svgButton.click();
          const invalidWidthReported = !root.querySelector('.sl-error-banner').hidden;
          control("Figure width (mm)").value = "12";
          const images = [];
          for (const dpi of [600, 1200]) {
            const blob = await v.exportPngBlob(dpi, options);
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const view = new DataView(bytes.buffer);
            const tag = bytes.findIndex((_, i) => bytes[i] === 112 && bytes[i+1] === 72 && bytes[i+2] === 89 && bytes[i+3] === 115);
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
            const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0);
            const alpha = context.getImageData(0, 0, 1, 1).data[3]; bitmap.close();
            images.push({dpi, width:view.getUint32(16), ppm:view.getUint32(tag + 4), alpha});
          }
          let oversized;
          try { await v.exportPngBlob(1200, {layout:{widthMm:1000}}); } catch (error) { oversized = error.code; }
          return { matchesUi: uiSvg === expectedSvg, invalidWidthReported, images, oversized };
        } finally { URL.createObjectURL = originalUrl; HTMLAnchorElement.prototype.click = originalClick; }
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    assert.equal(exportAudit.exceptionDetails, undefined, JSON.stringify(exportAudit.exceptionDetails));
    const exp = exportAudit.result.value;
    assert.equal(exp.matchesUi, true);
    assert.equal(exp.invalidWidthReported, true);
    assert.equal(exp.oversized, "LIMIT_EXCEEDED");
    for (const image of exp.images) {
      assert.equal(image.width, Math.round(12 / 25.4 * image.dpi));
      assert.equal(image.ppm, Math.round(image.dpi / 0.0254));
      assert.equal(image.alpha, 0);
    }

    const workbench = await send("Runtime.evaluate", {
      expression: `(async()=>{
        const viewer=window.__seqloomStudio, root=viewer.root;
        const press=(host,text)=>{
          const button=[...host.querySelectorAll("button")].find(b=>b.textContent.trim()===text);
          if(!button) throw Error("Missing "+text);
          button.click();
        };
        const d=root.querySelector(".sl-tools");
        press(root,"Workbench");
        const page=name=>{press(d.querySelector("nav"),name);return d.querySelector("fieldset:not([hidden])");};
        const a=page("Annotations");
        press(a,"TSV example");
        press(a,"Import");
        const imported=viewer.controller.externalTracks.some(t=>t.id==="notes");
        const s=page("Sites");
        s.querySelector("input").value="2-4,8";
        press(s,"Show selected");
        const cols=[...viewer.controller.projection.visibleCols];
        const f=page("Figure");
        f.querySelectorAll("input")[1].value="Panel audit";
        press(f,"Preview");
        const img=f.querySelector("img");
        await img.decode();
        const svg=await (await fetch(img.src)).text();
        const layout=page("Layout");
        const tabbed=layout.querySelector("input[type=checkbox]");
        tabbed.click();
        const tabCount=root.querySelectorAll(".sl-panel-tabs button").length;
        if(tabCount!==3) throw Error("Left tabs "+tabCount);
        const side=layout.querySelector("select");
        side.selectedIndex=1;
        side.dispatchEvent(new Event("change"));
        const moved=!!root.querySelector(".sl-side-stack .sl-column-filter");
        const grip=root.querySelector(".sl-name-resize");
        grip.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight"}));
        const savedWidth=grip.getAttribute("aria-valuenow");
        const project=page("Project").querySelector(".sl-project");
        const originalClick=HTMLAnchorElement.prototype.click;
        let download;
        HTMLAnchorElement.prototype.click=function(){download=fetch(this.href).then(r=>r.blob())};
        try {
          press(project,"Save project");
          for(let i=0;!download&&i<100;i++)await new Promise(r=>setTimeout(r,10));
          if(!download)throw Error(project.querySelector("output").textContent);
        } finally { HTMLAnchorElement.prototype.click=originalClick; }
        const file=new File([await download],"analysis.seqloom");
        press(layout,"Reset layout");
        await viewer.controller.load(">x"+String.fromCharCode(10)+"AAAA",{format:"fasta"});
        f.querySelectorAll("input")[1].value="changed";
        const transfer=new DataTransfer();
        transfer.items.add(file);
        root.dispatchEvent(new DragEvent("drop",{dataTransfer:transfer,bubbles:true,cancelable:true}));
        const status=project.querySelector("output");
        for(let i=0;!status.textContent.includes("Restored")&&i<150;i++)await new Promise(r=>setTimeout(r,10));
        if(grip.getAttribute("aria-valuenow")!==savedWidth)throw Error("Project lost name width");
        if(!status.textContent.includes("Restored")||!viewer.controller.externalTracks.some(t=>t.id==="notes")||
           !root.querySelector(".sl-side-stack .sl-column-filter")||
           f.querySelectorAll("input")[1].value!=="Panel audit"||
           [...viewer.controller.projection.visibleCols].join(",")!=="2,3,4,8")throw Error("Project restore: "+status.textContent);
        press(layout,"Reset layout");
        press(s,"Reset columns");
        viewer.dispatch({type:"track.remove",trackId:"notes"});
        press(d,"Close");
        return {imported,cols,figure:svg.includes("Panel audit")&&svg.includes("Site A"),moved,reset:!!root.querySelector(".sl-sidebar .sl-column-filter")};
      })()`,
      awaitPromise:true, returnByValue:true,
    });
    assert.equal(workbench.exceptionDetails,undefined,JSON.stringify(workbench.exceptionDetails));
    assert.deepEqual(workbench.result.value,{imported:true,cols:[2,3,4,8],figure:true,moved:true,reset:true});

    const handle=await send("Runtime.evaluate",{
      expression:`(()=>{
        const v=window.__seqloomStudio;
        v.dispatch({type:"setPresentation",presentation:"studio"});
        const rect=v.root.querySelector(".sl-name-resize").getBoundingClientRect();
        return {x:rect.left+4,y:rect.top+rect.height/2};
      })()`,returnByValue:true,
    });
    const {x,y}=handle.result.value;
    for(const [type,offset,buttons] of [["mouseMoved",0,0],["mousePressed",0,1],["mouseMoved",75,1],["mouseReleased",75,0]]){
      await send("Input.dispatchMouseEvent",{type,x:x+offset,y,buttons,button:"left",clickCount:1});
    }
    const nameAudit=await send("Runtime.evaluate",{
      expression:`(async()=>{
        const v=window.__seqloomStudio,root=v.root,c=v.controller;
        const frame=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const names=root.querySelector(".sl-matrix .sl-gutter canvas");
        const bar=root.querySelector(".sl-name-resize");
        await frame();
        const width=names.clientWidth;
        if(width<250||width>260)throw Error("Drag width "+width);
        bar.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight"}));
        await frame();
        if(names.clientWidth!==width+16)throw Error("Keyboard resize");
        const edges=[".sl-stage",".sl-tracks canvas",".sl-ruler canvas"].map(sel=>root.querySelector(sel).getBoundingClientRect().left);
        if(Math.max(...edges)-Math.min(...edges)>1)throw Error("Gutters diverged");
        const data=Array.from({length:160},(_,i)=>">sample_"+i+"_"+"abc".repeat(32)+" description\\nACDE").join("\\n");
        await c.load(data,{format:"fasta"});
        v.dispatch({type:"setFilter",filter:{includeRows:Array.from({length:80},(_,i)=>i*2)}});
        v.dispatch({type:"setSort",sort:"name-desc"});
        v.dispatch({type:"setScroll",x:0,y:400});
        await frame();
        const row=c.projection.visibleRows[Math.floor((c.viewport.scrollY+8)/c.viewport.cellHeight)];
        const expected=c.model.rows[row].name;
        let copied;
        Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async name=>copied=name}});
        const rect=names.getBoundingClientRect();
        names.dispatchEvent(new MouseEvent("contextmenu",{clientX:rect.left+5,clientY:rect.top+8,cancelable:true}));
        delete navigator.clipboard;
        if(copied!==expected)throw Error("Context row "+copied+" vs "+expected);
        v.dispatch({type:"selection.set",target:{kind:"cell",origRow:row,column:1}});
        await frame();
        const title=root.querySelector(".sl-spec strong");
        if(title.textContent!==expected || title.scrollWidth>title.clientWidth+1 || title.clientHeight<28)throw Error("Clipped inspector name");
        bar.dispatchEvent(new MouseEvent("dblclick"));
        await frame();
        return names.clientWidth;
      })()`,awaitPromise:true,returnByValue:true
    });
    assert.equal(nameAudit.exceptionDetails,undefined,JSON.stringify(nameAudit.exceptionDetails));
    assert.equal(nameAudit.result.value,180);

    // API scrolling should retain the current canvas until the next paint, then
    // draw the new viewport. Focused selections must still update the inspector.
    const interactionAudit = await send("Runtime.evaluate", {
      expression: `(async () => {
        const v = window.__seqloomStudio;
        const fasta = Array.from({length:120}, (_, row) =>
          ">seq_" + row + "\\n" + (row < 50 ? "A".repeat(300) : "D".repeat(300))
        ).join("\\n");
        await v.controller.load(fasta, {format:"fasta"});
        const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await frame();
        const canvas = v.root.querySelector(".sl-stage canvas");
        const previous = canvas.toDataURL();
        const themeIcon = v.root.querySelector('[aria-label="Toggle theme"] svg');
        const trackLabel = v.root.querySelector(".sl-tracks .sl-gutter div");
        v.dispatch({type:"setScroll", x:600, y:1200});
        const retainedUntilPaint = canvas.toDataURL() === previous;
        const stableChrome = themeIcon === v.root.querySelector('[aria-label="Toggle theme"] svg') &&
          trackLabel === v.root.querySelector(".sl-tracks .sl-gutter div");
        await frame();
        const repainted = canvas.toDataURL() !== previous && v.controller.viewport.scrollY > 0;
        v.dispatch({type:"selection.set", target:{kind:"cell", origRow:90, column:75}, focus:true});
        await frame();
        const inspectorUpdated = v.root.querySelector(".sl-inspector").textContent.includes("seq_90");
        const statusUpdated = v.root.querySelector(".sl-status").textContent.includes("Col 75");
        v.dispatch({type:"setZoom", cellWidth:10});
        const zoomUpdated = v.root.querySelector(".sl-zoom").textContent === "71%";
        return {retainedUntilPaint, stableChrome, repainted, inspectorUpdated, statusUpdated, zoomUpdated};
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    assert.equal(interactionAudit.exceptionDetails, undefined, JSON.stringify(interactionAudit.exceptionDetails));
    assert.deepEqual(interactionAudit.result.value, {
      retainedUntilPaint: true, stableChrome: true, repainted: true,
      inspectorUpdated: true, statusUpdated: true, zoomUpdated: true,
    });

    await send("Network.enable");
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await send("Page.navigate", { url: pathToFileURL(studioHtmlPath).href });
    let offlineResult;
    for (let i = 0; i < 100 && !offlineResult; i++) {
      try {
        const result = await send("Runtime.evaluate", {
          expression: `location.protocol === "file:" && window.__seqloomStudio?.controller.model ? ({rows:window.__seqloomStudio.controller.model.rowCount, worker:window.__seqloomStudio.controller.workerActive, svg:window.__seqloomStudio.exportSvg().svg.startsWith("<svg ")}) : null`,
          returnByValue: true,
        });
        offlineResult = result.result?.value;
      } catch { /* navigation may temporarily replace the execution context */ }
      if (!offlineResult) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.deepEqual(offlineResult, { rows: 8, worker: true, svg: true }, "offline file:// Studio must load, use its Worker and export");

    const example = pathToFileURL(resolve(ROOT, "dist/studio/shared-views.html")).href;
    await send("Page.navigate", { url: example });
    let counts;
    for (let i = 0; i < 50 && !counts; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const check = await send("Runtime.evaluate", {
        expression: `(() => {
          const panels = [...document.querySelectorAll("section:has(.matrix canvas)")];
          if (panels.length !== 2) return null;
          const read = () => panels.map(panel => panel.querySelector("output").textContent);
          const before = read();
          panels[0].querySelector("input").value = "2,4,7";
          panels[0].querySelector("button").click();
          return [before, read()];
        })()`,
        returnByValue: true,
      });
      counts = check.result?.value;
    }
    ws.close();
    assert.deepEqual(counts, [["36/36", "19/36"], ["3/36", "19/36"]]);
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

import type { SeqLoomViewerInstance } from "./dom-viewer.ts";
import { axisExtras } from "./axes.ts";
import { sizeCanvas, chooseCanvasContextOptions } from "./matrix-surface.ts";
import { rowPairwiseStatistics } from "../core/statistics.ts";
import type { AlignmentModel } from "../core/model.ts";

/** The extra scale is separate from match column numbers. Never renumber the alignment. */
export function mountReferenceBand(viewer: SeqLoomViewerInstance, zh: boolean) {
  const { controller: c, root } = viewer;
  const vp = c.viewport;
  const doc = root.ownerDocument;
  const band = doc.createElement("div"),
    label = doc.createElement("div"),
    canvas = doc.createElement("canvas");
  band.className = "sl-row sl-reference-band";
  band.style.flexShrink = "0";
  label.className = "sl-gutter sl-muted";
  label.style.paddingLeft = "14px";
  canvas.style.cursor = "pointer";
  canvas.style.height = "20px";
  const ctx = canvas.getContext("2d", chooseCanvasContextOptions(doc))!;
  band.append(label, canvas);
  root.querySelector(".sl-ruler")!.before(band);
  let last: AlignmentModel | undefined,
    ref = -1;
  let counts = new Uint32Array(0);
  const rows = new Map<number, { name: string; coverage: number }>();
  const hits: { x: number; width: number; boundary: number }[] = [];
  function sync(model: AlignmentModel) {
    if (last !== model) {
      counts = new Uint32Array(model.width + 1);
      for (const boundary of model.borrowInsertionStoreUnsafe().afterCol) counts[boundary]++;
      last = model;
      ref = -1;
    }
    if (ref !== c.referenceRow) {
      ref = c.referenceRow;
      rows.clear();
      label.textContent = (zh ? "参考位点 " : "Reference ") + model.rows[ref].id;
    }
  }
  axisExtras.set(c, {
    row(nctx, i, y, width) {
      const m = c.model!;
      sync(m);
      let info = rows.get(i);
      if (!info) {
        const { name, description } = m.rows[i];
        const species = description.match(/(?:^|\s)OS=(.+?)(?=\s[A-Z]{2}=|$)/)?.[1];
        const coverage =
          c.refStats?.referenceRow === ref
            ? c.refStats.coverage[i]
            : rowPairwiseStatistics(m, ref, i).coverage;
        info = { name: species ? name + " · " + species : name, coverage: coverage ?? NaN };
        if (rows.size >= 4096) rows.clear();
        rows.set(i, info);
      }
      if (vp.cellHeight >= 15 && Number.isFinite(info.coverage)) {
        nctx.save();
        nctx.fillStyle = "#29998a";
        nctx.fillRect(14, y + vp.cellHeight - 2, (width - 28) * info.coverage, 2);
        nctx.restore();
      }
      return info.name;
    },
    ruler() {
      const m = c.model!;
      sync(m);
      const height = m.totalInsertions ? 38 : 20;
      sizeCanvas(canvas, vp.viewportWidth, height, vp.dpr);
      ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);
      ctx.clearRect(0, 0, vp.viewportWidth, height);
      ctx.font = "11px monospace";
      ctx.textAlign = "center";
      const { colStart, colEnd } = vp.getVisibleRange();
      const cols = c.projection!.visibleCols;
      const ink = getComputedStyle(label).color;
      let right = -Infinity;
      hits.length = 0;
      function badge(boundary: number, x: number) {
        const n = counts[boundary];
        if (!n) return;
        const width = Math.max(16, 8 + String(n).length * 7);
        x = Math.max(width / 2, Math.min(x, vp.viewportWidth - width / 2));
        if (hits.length && x - width / 2 < hits.at(-1)!.x + hits.at(-1)!.width / 2) return;
        hits.push({ boundary, x, width });
        ctx.fillStyle = "#a5460b";
        ctx.fillRect(x - width / 2, 20, width, 16);
        ctx.fillStyle = "#fff";
        ctx.fillText(String(n), x, 32);
      }
      if (cols[colStart] === 1 && vp.scrollX === 0) badge(0, 0);
      for (let v = colStart; v < colEnd; v++) {
        const col = cols[v],
          x = vp.colToViewportX(v),
          cx = x + vp.cellWidth / 2;
        const pos = m.resolveColumnToResidue(ref, col);
        if (pos.status === "mapped" && (pos.value === 1 || pos.value % 5 === 0 || vp.cellWidth >= 30)) {
          const text = String(pos.value),
            half = text.length * 3.5;
          if (cx - half > right) {
            ctx.fillStyle = ink;
            ctx.fillText(text, cx, 14);
            right = cx + half + 4;
          }
        }
        if (x + vp.cellWidth <= vp.viewportWidth) badge(col, x + vp.cellWidth);
      }
    },
  });
  canvas.title = zh
    ? "参考序列位置。点击插入计数查看详情"
    : "Reference positions. Click an insertion count for details";
  canvas.onclick = (e) => {
    if (!c.model || !c.projection) return;
    if (e.offsetY >= 20) {
      const hit = hits.find((h) => Math.abs(h.x - e.offsetX) <= h.width / 2);
      if (hit) {
        const button = root.querySelector<HTMLButtonElement>(".sl-toolbar [aria-expanded=false]");
        button?.click();
        c.selectFromUser({ kind: "insertion-boundary", afterMatchColumn: hit.boundary });
      }
    } else {
      const hit = vp.pointToCell(e.offsetX, 0, c.model, c.projection);
      if (hit) c.selectFromUser({ kind: "column", column: hit.origCol });
    }
  };
  const off = c.subscribe((e) => {
    if (e.type === "model.ready") canvas.style.height = c.model?.totalInsertions ? "38px" : "20px";
    if (e.type === "disposed") {
      off();
      axisExtras.delete(c);
      band.remove();
      last = undefined;
      rows.clear();
    }
  });
}

// Shift-drag frames a horizontal interval without changing the column filter.
export function mountOverviewRange(viewer: SeqLoomViewerInstance, signal: AbortSignal, zh: boolean) {
  const map = viewer.root.querySelector<HTMLCanvasElement>(".sl-minimap canvas")!;
  const c = viewer.controller,
    vp = c.viewport;
  const box = map.ownerDocument.createElement("div");
  box.style.cssText =
    "position:absolute;pointer-events:none;top:4px;bottom:4px;border:1px solid var(--sl-accent);background:var(--sl-accent);opacity:.35";
  box.hidden = true;
  map.parentElement!.style.position = "relative";
  map.after(box);
  map.title = zh ? "按住 Shift 拖动，缩放到框选区域" : "Shift-drag to zoom to columns";
  let start: number | undefined;
  const x = (e: PointerEvent) =>
    Math.min(map.clientWidth, Math.max(0, e.clientX - map.getBoundingClientRect().left));
  map.addEventListener(
    "mousedown",
    (e) => {
      if (start !== undefined) e.stopImmediatePropagation();
    },
    { capture: true, signal },
  );
  map.addEventListener(
    "pointerdown",
    (e) => {
      if (!e.shiftKey || e.button || !c.projection) return;
      start = x(e);
      map.setPointerCapture(e.pointerId);
    },
    { signal },
  );
  map.addEventListener(
    "pointermove",
    (e) => {
      if (start === undefined) return;
      box.hidden = false;
      box.style.left = map.offsetLeft + Math.min(start, x(e)) + "px";
      box.style.width = Math.abs(start - x(e)) + "px";
    },
    { signal },
  );
  function clear() {
    start = undefined;
    box.hidden = true;
  }
  map.addEventListener("lostpointercapture", clear, { signal });
  map.addEventListener(
    "pointerup",
    (e) => {
      if (start === undefined) return;
      const left = Math.min(x(e), start),
        width = Math.abs(x(e) - start);
      clear();
      if (width < 4) return;
      const center = (left + width / 2) / map.clientWidth;
      const cellWidth = (vp.cellWidth * vp.viewportWidth * map.clientWidth) / (width * vp.totalWidth);
      c.dispatch({ type: "setZoom", cellWidth });
      c.dispatch({ type: "setScroll", x: center * vp.totalWidth - vp.viewportWidth / 2, y: vp.scrollY });
    },
    { signal },
  );
}

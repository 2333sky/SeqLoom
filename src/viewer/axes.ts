import type { ViewerController } from "./controller.ts";
import type { TrackBandRenderSpec } from "../renderer/tracks-canvas.ts";
export const GUTTER_W = 180;
export const RULER_H = 28;
export const SANS = '-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue","Liberation Sans","PingFang SC","Noto Sans CJK SC",sans-serif';
export const MONO = 'ui-monospace,"SF Mono","Liberation Mono","DejaVu Sans Mono",monospace';

export const PALETTES =
  "Clustal,ClustalX,Taylor,Zappo,Hydrophobicity,Charge,Polarity,Conservation,Identity,BLOSUM62,Monochrome,Nucleotide".split(",");

// Canvas2D palette tuples: [bg, trackBg, text, muted, tick, border, accent, wash, selFill, hoverFill, rowHover, ins]
const mkCanvas = (bg: string, text: string, muted: string, border: string, acc: string, ins: string, dark: boolean): readonly string[] => [
  bg, bg, text, muted, dark ? "rgba(235,235,245,0.22)" : "rgba(60,60,67,0.22)", border,
  acc, `${acc}${dark ? "28" : "18"}`, `${acc}${dark ? "38" : "24"}`, `${acc}${dark ? "14" : "0b"}`, dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.035)", ins,
];
export const CANVAS_LIGHT = mkCanvas("#ffffff", "#1d1d1f", "#515155", "rgba(60,60,67,0.07)", "#007aff", "#ff9500", false);
export const CANVAS_DARK = mkCanvas("#1c1c1e", "#f5f5f7", "#98989f", "rgba(255,255,255,0.06)", "#0a84ff", "#ff9f0a", true);
type CanvasColors = readonly string[];

export function activeBands(controller: ViewerController): TrackBandRenderSpec[] {
    if (!controller.model) return [];
    const bands: TrackBandRenderSpec[] = [];
    for (const id of controller.builtInTracks) {
      if (id === "insertion" && controller.model.source.format !== "a3m") continue;
      bands.push({ id, kind: id, height: id === "logo" ? 56 : id === "conservation" ? 26 : 20 });
    }
    for (const t of controller.model.embeddedTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 20, track: t });
    }
    for (const t of controller.externalTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 26, track: t });
    }
    return bands;
  }

const fillRR = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void => {
  if (ctx.roundRect) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  } else ctx.fillRect(x, y, w, h);
};

export const axisExtras = new WeakMap<ViewerController, {
  row(ctx: CanvasRenderingContext2D, index: number, y: number, width: number): string;
  ruler(): void;
}>();

export function drawAxes(controller: ViewerController, c: CanvasColors, nctx?: CanvasRenderingContext2D | null, rctx?: CanvasRenderingContext2D | null): void {
  const vp = controller.viewport;
  const model = controller.model;
  const proj = controller.projection;
  if (!model || !proj) return;
  const dpr = vp.dpr;
  const isDark = c === CANVAS_DARK;
  const sel = controller.selection;
  const selRow = sel && (sel.kind === "cell" || sel.kind === "row") ? sel.origRow : -1;
  const selCol = sel && (sel.kind === "cell" || sel.kind === "column") ? sel.column : -1;
  const hovRow = controller.hoveredCell?.visibleRow ?? -1;
  const hovCol = controller.hoveredCell !== null ? (proj.visibleCols[controller.hoveredCell.visibleCol] ?? -1) : -1;
  const range = vp.getVisibleRange();
  const extras = axisExtras.get(controller);


  if (nctx) {
    const nameWidth = nctx.canvas.width / dpr;
    nctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    nctx.clearRect(0, 0, nameWidth, vp.viewportHeight);
    nctx.textBaseline = "middle";
    for (let vr = range.rowStart; vr < range.rowEnd; vr++) {
      const origRow = proj.visibleRows[vr];
      const top = vp.rowToViewportY(vr);
      const cy = top + vp.cellHeight / 2;
      const isRef = origRow === controller.referenceRow;
      const isSel = origRow === selRow;

      if (isSel) {
        nctx.fillStyle = c[7];
        fillRR(nctx, 6, top + 1, nameWidth - 12, Math.max(4, vp.cellHeight - 2), 7);
      } else if (vr === hovRow) {
        nctx.fillStyle = c[10];
        fillRR(nctx, 6, top + 1, nameWidth - 12, Math.max(4, vp.cellHeight - 2), 7);
      }

      const maxCh = Math.max(2, Math.floor((nameWidth - (isRef ? 54 : 26)) / 6.7));
      nctx.font = `${isRef || isSel ? 600 : 400} 11px ${MONO}`;
      nctx.fillStyle = isSel ? (isDark ? "#4da3ff" : "#0062ce") : c[2];
      const raw = extras?.row(nctx, origRow, top, nameWidth) ?? model.rows[origRow].name;
      nctx.fillText(raw.length > maxCh ? `${raw.slice(0, maxCh - 1)}…` : raw, 14, cy, nameWidth - (isRef ? 50 : 24));

      if (isRef) {
        const rx = nameWidth - 36;
        nctx.fillStyle = c[7];
        fillRR(nctx, rx, cy - 7, 26, 14, 7);
        nctx.fillStyle = isDark ? "#4da3ff" : "#0062ce";
        nctx.font = `600 9.5px ${SANS}`;
        nctx.textAlign = "center";
        nctx.fillText("Ref", rx + 13, cy + 0.5);
        nctx.textAlign = "left";
      }
    }
  }


  if (rctx) {
    extras?.ruler();
    rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rctx.clearRect(0, 0, vp.viewportWidth, RULER_H);
    const step = vp.cellWidth >= 14 ? 5 : vp.cellWidth >= 6 ? 10 : 50;
    rctx.textAlign = "center";
    rctx.textBaseline = "middle";
    rctx.lineWidth = 1;
    for (let vc = range.colStart; vc < range.colEnd; vc++) {
      const origCol = proj.visibleCols[vc];
      const x = vp.colToViewportX(vc);
      const cx = x + vp.cellWidth / 2;
      const isSel = origCol === selCol;
      const active = isSel || origCol === hovCol;
      const nearSel = selCol > 0 && Math.abs(origCol - selCol) === 1 && vp.cellWidth < 28;
      const major = ((origCol === 1 || origCol % step === 0) && !nearSel) || active;
      if (isSel) {
        const pw = Math.max(22, Math.min(vp.cellWidth + 4, 28));
        rctx.fillStyle = isDark ? "#0a84ff" : "#0071ec";
        fillRR(rctx, cx - pw / 2, 5, pw, 18, 9);
        rctx.fillStyle = "#ffffff";
        rctx.font = `600 10.5px ${MONO}`;
        rctx.fillText(String(origCol), cx, 14.5);
        continue;
      }
      if (major) {
        rctx.fillStyle = active ? c[6] : c[3];
        rctx.font = `${active ? 600 : 400} 10px ${MONO}`;
        rctx.fillText(String(origCol), cx, 12);
      }
      if (major || vp.cellWidth >= 10) {
        rctx.strokeStyle = active ? c[6] : c[4];
        rctx.beginPath();
        rctx.moveTo(cx, major ? 21 : 23);
        rctx.lineTo(cx, RULER_H);
        rctx.stroke();
      }
    }
  }
}

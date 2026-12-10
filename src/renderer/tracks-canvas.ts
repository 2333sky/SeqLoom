import { LOG2_20 } from "../core/alphabet.ts";
import type { AlignmentModel } from "../core/model.ts";
import { logoLetterColor, type PaletteName } from "../core/palettes.ts";
import type { Projection } from "../core/projection.ts";
import { columnStatistics, type LogoHeightMode } from "../core/statistics.ts";
import { projectTrack, type TrackSpec } from "../core/tracks.ts";
import { LOGO_GLYPH_PATHS } from "../export/logo-paths.ts";
import type { CompactColumnSummary } from "../worker/protocol.ts";
import type { ViewportGeometry } from "./viewport.ts";

export interface TrackBandRenderSpec {
  readonly id: string;
  readonly kind: "logo" | "conservation" | "coverage" | "insertion" | "external";
  readonly height: number;
  readonly track?: TrackSpec;
}

export interface TracksRenderOptions {
  readonly model: AlignmentModel;
  readonly projection: Projection;
  readonly viewport: ViewportGeometry;
  readonly bands: readonly TrackBandRenderSpec[];
  readonly summary?: CompactColumnSummary | null;
  readonly palette?: PaletteName;
  readonly logoMode?: LogoHeightMode;
  readonly backgroundColor?: string;
  readonly accentColor?: string;
  readonly borderColor?: string;
  readonly mutedColor?: string;
  readonly isDark?: boolean;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function strokeSeg(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/**
 * Viewport-clipped Canvas2D Tracks renderer sharing exact X coordinates with MatrixCanvasRenderer.
 * Uses Path2D built from LOGO_GLYPH_PATHS for crisp geometric Sequence Logos matching SVG exports.
 */
export class TracksCanvasRenderer {
  #path2dCache: Map<string, Path2D> | null = null;

  #getLogoPath2D(residue: string): Path2D | null {
    if (typeof Path2D === "undefined") return null;
    if (!this.#path2dCache) {
      this.#path2dCache = new Map();
      for (const [aa, d] of Object.entries(LOGO_GLYPH_PATHS)) this.#path2dCache.set(aa, new Path2D(d));
    }
    return this.#path2dCache.get(residue) ?? null;
  }

  render(ctx: CanvasRenderingContext2D, opts: TracksRenderOptions): number {
    const { viewport, model, projection, bands, summary } = opts;
    const dpr = viewport.dpr;
    const vw = viewport.viewportWidth;
    const totalH = bands.reduce((acc, b) => acc + b.height, 0);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, totalH);

    const { colStart, colEnd } = viewport.getVisibleRange();
    if (colEnd <= colStart) return 0;

    const cellW = viewport.cellWidth;
    const palette = opts.palette ?? "clustal";
    const logoMode = opts.logoMode ?? "occupancy-weighted";
    const isDark = opts.isDark === true;
    const trackBg = opts.backgroundColor ?? (isDark ? "#141415" : "#fafaf9");
    const border = opts.borderColor ?? (isDark ? "rgba(237,237,237,.08)" : "rgba(23,23,23,.08)");
    const accent = opts.accentColor ?? (isDark ? "#2dd4bf" : "#0f766e");
    const covColor = opts.mutedColor ?? (isDark ? "rgba(161,161,166,.42)" : "rgba(82,82,82,.34)");
    const insColor = isDark ? "#f59e0b" : "#d97706";
    const inset = cellW >= 8 ? 1.5 : 0.5;
    const barW = Math.max(1, cellW - inset * 2);

    const boundaryX = (boundary: number): number | null => {
      const vc = projection.colToVisible[boundary === 0 ? 1 : boundary];
      return vc !== undefined && vc >= colStart && vc < colEnd
        ? viewport.colToViewportX(vc) + (boundary === 0 ? 0 : cellW)
        : null;
    };

    let cursorY = 0;
    let drawCalls = 0;

    for (const band of bands) {
      const y = cursorY;
      const h = band.height;
      cursorY += h;

      ctx.fillStyle = trackBg;
      ctx.fillRect(0, y, vw, h);
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      strokeSeg(ctx, 0, y + h - 0.5, vw, y + h - 0.5);
      drawCalls += 2;

      if (band.kind === "logo") {
        const usableH = h - 4;
        for (let vc = colStart; vc < colEnd; vc++) {
          const stats = columnStatistics(model, projection.visibleCols[vc], { logoMode });
          if (stats.logo.length === 0) continue;
          const x = viewport.colToViewportX(vc);
          let stackBottom = y + h - 2;
          for (const letter of stats.logo) {
            const letterH = (letter.height / LOG2_20) * usableH;
            if (letterH < 0.75) continue;
            const yTop = stackBottom - letterH;
            ctx.fillStyle = logoLetterColor(letter.residue, palette);
            const path2d = this.#getLogoPath2D(letter.residue);
            if (path2d && cellW >= 3) {
              ctx.save();
              ctx.translate(x + 0.75, yTop);
              ctx.scale((cellW - 1.5) / 100, letterH / 100);
              ctx.fill(path2d, "evenodd");
              ctx.restore();
            } else {
              ctx.fillRect(x, yTop, Math.max(1, cellW - 0.5), letterH);
            }
            drawCalls++;
            stackBottom = yTop;
          }
        }
      } else if (band.kind === "conservation" || band.kind === "coverage") {
        const isCons = band.kind === "conservation";
        const arr = isCons ? summary?.conservation : summary?.nonGapCoverage;
        ctx.fillStyle = isCons ? accent : covColor;
        for (let vc = colStart; vc < colEnd; vc++) {
          const origCol = projection.visibleCols[vc];
          const val = arr ? arr[origCol - 1] : isCons ? columnStatistics(model, origCol).conservation : columnStatistics(model, origCol).nonGapCoverage;
          const barH = clamp01(val) * (h - 5);
          if (barH < 0.5) continue;
          ctx.fillRect(viewport.colToViewportX(vc) + inset, y + h - 2 - barH, barW, barH);
          drawCalls++;
        }
      } else if (band.kind === "insertion" && summary?.insertionFrequency) {
        ctx.fillStyle = insColor;
        for (let vc = colStart; vc < colEnd; vc++) {
          const freq = summary.insertionFrequency[projection.visibleCols[vc]];
          if (freq <= 0) continue;
          const barH = Math.max(3, freq * (h - 5));
          ctx.fillRect(viewport.colToViewportX(vc) + cellW - 1.5, y + h - 2 - barH, 3, barH);
          drawCalls++;
        }
      } else if (band.kind === "external" && band.track) {
        const projected = projectTrack(model, projection, band.track);
        if (projected.kind === "scalar" && projected.domain) {
          const [lo, hi] = projected.domain;
          const span = hi - lo;
          if (projected.coordinate === "insertion-boundary") {
            ctx.fillStyle = insColor;
            for (const pt of projected.scalarBoundaryPoints) {
              const bx = boundaryX(pt.boundary);
              if (bx === null) continue;
              const barH = Math.max(2, clamp01((pt.value - lo) / span) * (h - 5));
              ctx.fillRect(bx - 1.5, y + h - 2 - barH, 3, barH);
              drawCalls++;
            }
          } else if (projected.display === "line") {
            ctx.strokeStyle = border;
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 3]);
            strokeSeg(ctx, 0, y + h / 2, vw, y + h / 2);
            ctx.setLineDash([]);

            const runs: [number, number][][] = [];
            let cur: [number, number][] = [];
            let prevVc = -2;
            for (const pt of projected.scalarMatchPoints) {
              if (pt.visibleCol < colStart || pt.visibleCol >= colEnd) continue;
              const px = viewport.colToViewportX(pt.visibleCol) + cellW / 2;
              const py = y + h - 3 - clamp01((pt.value - lo) / span) * (h - 6);
              if (pt.visibleCol !== prevVc + 1 && cur.length) {
                runs.push(cur);
                cur = [];
              }
              cur.push([px, py]);
              prevVc = pt.visibleCol;
            }
            if (cur.length) runs.push(cur);

            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.5;
            ctx.lineJoin = ctx.lineCap = "round";
            for (const run of runs) {
              if (run.length >= 2) {
                ctx.fillStyle = accent;
                ctx.globalAlpha = isDark ? 0.14 : 0.11;
                ctx.beginPath();
                ctx.moveTo(run[0][0], y + h - 2);
                for (const [px, py] of run) ctx.lineTo(px, py);
                ctx.lineTo(run[run.length - 1][0], y + h - 2);
                ctx.fill();
                ctx.globalAlpha = 1;
              }
              ctx.beginPath();
              run.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
              ctx.stroke();
              drawCalls += 2;
            }
          } else {
            ctx.fillStyle = accent;
            for (const pt of projected.scalarMatchPoints) {
              if (pt.visibleCol < colStart || pt.visibleCol >= colEnd) continue;
              const barH = Math.max(1, clamp01((pt.value - lo) / span) * (h - 5));
              ctx.fillRect(viewport.colToViewportX(pt.visibleCol) + inset, y + h - 2 - barH, barW, barH);
              drawCalls++;
            }
          }
        } else if (projected.kind === "interval") {
          ctx.font = "600 9.5px system-ui,sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          for (const seg of projected.intervalSegments) {
            if (seg.endVisibleCol < colStart || seg.startVisibleCol >= colEnd) continue;
            const sx = viewport.colToViewportX(Math.max(colStart, seg.startVisibleCol)) + 1;
            const sw = Math.max(2, viewport.colToViewportX(Math.min(colEnd - 1, seg.endVisibleCol)) + cellW - sx - 1);
            const sy = y + 3;
            const sh = Math.max(4, h - 6);
            ctx.fillStyle = seg.color ?? accent;
            if (typeof ctx.roundRect === "function" && sw >= 6) {
              ctx.beginPath();
              ctx.roundRect(sx, sy, sw, sh, Math.min(3, sh / 2));
              ctx.fill();
            } else {
              ctx.fillRect(sx, sy, sw, sh);
            }
            if (seg.label && sw >= 22 && sh >= 10) {
              ctx.fillStyle = "#fff";
              ctx.fillText(seg.label, sx + sw / 2, sy + sh / 2 + 0.5, sw - 6);
            }
            drawCalls++;
          }
        } else if (projected.kind === "marker") {
          const counts = new Map<string, number>();
          for (const mp of projected.markerPoints) {
            let cx: number | null = null;
            let key: string;
            if (mp.kind === "boundary" && mp.boundary !== undefined) {
              cx = boundaryX(mp.boundary);
              key = `b:${mp.boundary}`;
            } else if (mp.visibleCol !== undefined && mp.visibleCol >= colStart && mp.visibleCol < colEnd) {
              cx = viewport.colToViewportX(mp.visibleCol) + cellW / 2;
              key = `c:${mp.visibleCol}`;
            } else {
              continue;
            }
            if (cx === null) continue;
            const idx = counts.get(key) ?? 0;
            counts.set(key, idx + 1);
            const cy = Math.max(y + 5, y + h - 6 - idx * 7);
            const col = mp.item.color ?? (mp.kind === "boundary" ? "#d97706" : "#dc2626");
            if (idx === 0) {
              ctx.strokeStyle = col;
              ctx.lineWidth = 1;
              strokeSeg(ctx, cx, y + h - 2, cx, cy);
            }
            ctx.fillStyle = col;
            ctx.strokeStyle = trackBg;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            drawCalls++;
          }
        }
      }
    }

    return drawCalls;
  }
}

import { LOG2_20 } from "../core/alphabet.ts";
import type { AlignmentModel } from "../core/model.ts";
import { logoLetterColor, type PaletteName } from "../core/palettes.ts";
import type { Projection } from "../core/projection.ts";
import { columnStatistics, type ColumnStatistics, type LogoHeightMode } from "../core/statistics.ts";
import { contiguousScalarRuns, projectTrack, type TrackSpec } from "../core/tracks.ts";
import { LOGO_GLYPH_PATHS } from "../export/logo-paths.ts";
import type { CompactColumnSummary } from "../worker/protocol.ts";
import { mixTileHex } from "./matrix-canvas.ts";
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

function fillPill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  if (typeof ctx.roundRect === "function" && w >= 4 && h >= 4) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    ctx.fill();
  } else {
    ctx.fillRect(x, y, w, h);
  }
}

/**
 * Viewport-clipped Canvas2D Tracks renderer sharing exact X coordinates with MatrixCanvasRenderer.
 * Uses Path2D built from LOGO_GLYPH_PATHS for crisp geometric Sequence Logos matching SVG exports.
 */
export class TracksCanvasRenderer {
  #path2dCache: Map<string, Path2D> | null = null;
  #logoModel: AlignmentModel | null = null;
  #logoMode: LogoHeightMode | null = null;
  readonly #logoCache = new Map<number, ColumnStatistics>();

  #logoStatistics(model: AlignmentModel, column: number, mode: LogoHeightMode): ColumnStatistics {
    if (this.#logoModel !== model || this.#logoMode !== mode) {
      this.#logoCache.clear();
      this.#logoModel = model;
      this.#logoMode = mode;
    }
    let stats = this.#logoCache.get(column);
    if (stats) {
      this.#logoCache.delete(column);
    } else {
      stats = columnStatistics(model, column, { logoMode: mode });
    }
    this.#logoCache.set(column, stats);
    if (this.#logoCache.size > 256) this.#logoCache.delete(this.#logoCache.keys().next().value!);
    return stats;
  }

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
    if (this.#logoModel && this.#logoModel !== model) {
      this.#logoCache.clear();
      this.#logoModel = null;
      this.#logoMode = null;
    }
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
    const trackBg = opts.backgroundColor ?? (isDark ? "#1c1c1e" : "#ffffff");
    const border = opts.borderColor ?? (isDark ? "rgba(255,255,255,0.06)" : "rgba(60,60,67,0.07)");
    const accent = opts.accentColor ?? (isDark ? "#0a84ff" : "#007aff");
    const covColor = opts.mutedColor ?? (isDark ? "rgba(142,142,147,0.34)" : "rgba(142,142,147,0.28)");
    const insColor = isDark ? "#ff9f0a" : "#ff9500";
    const inset = cellW >= 10 ? 2.5 : cellW >= 6 ? 1.5 : 0.5;
    const barW = Math.max(1, cellW - inset * 2);

    const boundaryX = (boundary: number): number | null => {
      const vc = projection.colToVisible[boundary === 0 ? 1 : boundary];
      return vc !== undefined && vc >= colStart && vc < colEnd
        ? viewport.colToViewportX(vc) + (boundary === 0 ? 0 : cellW)
        : null;
    };

    let cursorY = 0;
    let drawCalls = 0;

    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi];
      const y = cursorY;
      const h = band.height;
      cursorY += h;

      ctx.fillStyle = trackBg;
      ctx.fillRect(0, y, vw, h);
      if (bi < bands.length - 1) {
        ctx.strokeStyle = border;
        ctx.lineWidth = 1;
        strokeSeg(ctx, 0, y + h - 0.5, vw, y + h - 0.5);
      }
      drawCalls += 2;

      if (band.kind === "logo") {
        const usableH = h - 10;
        for (let vc = colStart; vc < colEnd; vc++) {
          const stats = this.#logoStatistics(model, projection.visibleCols[vc], logoMode);
          if (stats.logo.length === 0) continue;
          const x = viewport.colToViewportX(vc);
          let stackBottom = y + h - 5;
          for (const letter of stats.logo) {
            const letterH = (letter.height / LOG2_20) * usableH;
            if (letterH < 0.75) continue;
            const yTop = stackBottom - letterH;
            ctx.fillStyle = logoLetterColor(letter.residue, palette);
            const path2d = this.#getLogoPath2D(letter.residue);
            if (path2d && cellW >= 4) {
              ctx.save();
              ctx.translate(x + 1.75, yTop);
              ctx.scale((cellW - 3.5) / 100, letterH / 100);
              ctx.fill(path2d, "evenodd");
              ctx.restore();
            } else {
              ctx.fillRect(x + 0.5, yTop, Math.max(1, cellW - 1), letterH);
            }
            drawCalls++;
            stackBottom = yTop;
          }
        }
      } else if (band.kind === "conservation" || band.kind === "coverage") {
        const isCons = band.kind === "conservation";
        const arr = isCons ? summary?.conservation : summary?.nonGapCoverage;
        ctx.fillStyle = isCons ? accent : covColor;
        if (isCons) ctx.globalAlpha = isDark ? 0.85 : 0.78;
        for (let vc = colStart; vc < colEnd; vc++) {
          const origCol = projection.visibleCols[vc];
          const val = arr ? arr[origCol - 1] : isCons ? columnStatistics(model, origCol).conservation : columnStatistics(model, origCol).nonGapCoverage;
          const barH = clamp01(val) * (h - 7);
          if (barH < 0.5) continue;
          fillPill(ctx, viewport.colToViewportX(vc) + inset, y + h - 3 - barH, barW, barH, 3);
          drawCalls++;
        }
        ctx.globalAlpha = 1;
      } else if (band.kind === "insertion" && summary?.insertionFrequency) {
        ctx.fillStyle = insColor;
        for (let vc = colStart; vc < colEnd; vc++) {
          const freq = summary.insertionFrequency[projection.visibleCols[vc]];
          if (freq <= 0) continue;
          const barH = Math.max(4, freq * (h - 6));
          fillPill(ctx, viewport.colToViewportX(vc) + cellW - 2, y + h - 3 - barH, 3.5, barH, 2);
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
              const barH = Math.max(3, clamp01((pt.value - lo) / span) * (h - 6));
              fillPill(ctx, bx - 1.75, y + h - 3 - barH, 3.5, barH, 2);
              drawCalls++;
            }
          } else if (projected.display === "line") {
            const points = projected.scalarMatchPoints.filter((pt) => pt.visibleCol >= colStart && pt.visibleCol < colEnd);
            const runs = contiguousScalarRuns(points).map((run) => run.map((pt): [number, number] => [
              viewport.colToViewportX(pt.visibleCol) + cellW / 2,
              y + h - 4 - clamp01((pt.value - lo) / span) * (h - 9),
            ]));

            ctx.strokeStyle = accent;
            ctx.lineWidth = 1.8;
            ctx.lineJoin = ctx.lineCap = "round";
            const trace = (pts: [number, number][], move: boolean) => {
              pts.forEach(([px, py], i) => (move && !i ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
            };
            for (const run of runs) {
              if (run.length === 1) {
                ctx.fillStyle = accent;
                ctx.beginPath();
                ctx.arc(run[0][0], run[0][1], 2, 0, Math.PI * 2);
                ctx.fill();
                drawCalls++;
                continue;
              }
              if (run.length >= 2) {
                ctx.fillStyle = isDark ? "rgba(10,132,255,0.14)" : "rgba(0,122,255,0.09)";
                ctx.beginPath();
                ctx.moveTo(run[0][0], y + h - 2);
                trace(run, false);
                ctx.lineTo(run[run.length - 1][0], y + h - 2);
                ctx.fill();
              }
              ctx.beginPath();
              trace(run, true);
              ctx.stroke();
              drawCalls += 2;
            }
          } else {
            ctx.fillStyle = accent;
            for (const pt of projected.scalarMatchPoints) {
              if (pt.visibleCol < colStart || pt.visibleCol >= colEnd) continue;
              const barH = Math.max(1, clamp01((pt.value - lo) / span) * (h - 7));
              fillPill(ctx, viewport.colToViewportX(pt.visibleCol) + inset, y + h - 3 - barH, barW, barH, 3);
              drawCalls++;
            }
          }
        } else if (projected.kind === "interval") {
          for (const seg of projected.intervalSegments) {
            if (seg.endVisibleCol < colStart || seg.startVisibleCol >= colEnd) continue;
            const sx = viewport.colToViewportX(Math.max(colStart, seg.startVisibleCol)) + 1.5;
            const sw = Math.max(4, viewport.colToViewportX(Math.min(colEnd - 1, seg.endVisibleCol)) + cellW - sx - 1.5);
            ctx.fillStyle = mixTileHex(seg.color ?? accent, isDark, false);
            fillPill(ctx, sx, y + 3, sw, Math.max(6, h - 6), 6);
            drawCalls++;
          }
        } else if (projected.kind === "marker") {
          // Draw presence once per site. The inspector keeps all records at that site.
          const seen = new Set<number>();
          const radius = Math.min(3.5, h / 3, Math.max(1, cellW / 3));
          for (const point of projected.markerPoints) {
            const vc = point.visibleCol;
            const x = point.kind === "boundary" && point.boundary !== undefined
              ? boundaryX(point.boundary)
              : vc !== undefined && vc >= colStart && vc < colEnd
                ? viewport.colToViewportX(vc) + cellW / 2
                : null;
            if (x === null || seen.has(x)) continue;
            seen.add(x);
            ctx.fillStyle = point.item.color ?? (point.kind === "boundary" ? insColor : "#ff3b30");
            ctx.beginPath();
            ctx.arc(x, y + h / 2, radius, 0, Math.PI * 2);
            ctx.fill();
            drawCalls++;
          }
        }
      }
    }

    return drawCalls;
  }

  dispose(): void {
    this.#logoCache.clear();
    this.#logoModel = null;
    this.#logoMode = null;
    this.#path2dCache = null;
  }
}

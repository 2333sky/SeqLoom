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
      for (const [aa, d] of Object.entries(LOGO_GLYPH_PATHS)) {
        this.#path2dCache.set(aa, new Path2D(d));
      }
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

    const range = viewport.getVisibleRange();
    if (range.colEnd <= range.colStart) return 0;

    const cellW = viewport.cellWidth;
    const palette = opts.palette ?? "clustal";
    const logoMode = opts.logoMode ?? "occupancy-weighted";
    const trackBg = opts.backgroundColor ?? "#f8fafc";
    const border = opts.borderColor ?? "#cbd5e1";
    const accent = opts.accentColor ?? "#2563eb";

    let cursorY = 0;
    let drawCalls = 0;

    for (const band of bands) {
      const y = cursorY;
      const h = band.height;
      cursorY += h;

      ctx.fillStyle = trackBg;
      ctx.fillRect(0, y, vw, h);
      ctx.strokeStyle = border;
      ctx.lineWidth = 0.5;
      ctx.strokeRect(0, y + 0.25, vw, h - 0.5);
      drawCalls += 2;

      if (band.kind === "logo") {
        const usableH = h - 2;
        for (let vc = range.colStart; vc < range.colEnd; vc++) {
          const origCol = projection.visibleCols[vc];
          const stats = columnStatistics(model, origCol, { logoMode });
          if (stats.logo.length === 0) continue;
          const x = viewport.colToViewportX(vc);
          let stackBottom = y + h - 1;
          for (const letter of stats.logo) {
            const letterH = (letter.height / LOG2_20) * usableH;
            if (letterH < 0.75) continue;
            const yTop = stackBottom - letterH;
            ctx.fillStyle = logoLetterColor(letter.residue, palette);
            const path2d = this.#getLogoPath2D(letter.residue);
            if (path2d && cellW >= 3) {
              ctx.save();
              ctx.translate(x + 0.5, yTop);
              ctx.scale((cellW - 1) / 100, letterH / 100);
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
        const arr = band.kind === "conservation" ? summary?.conservation : summary?.nonGapCoverage;
        ctx.fillStyle = band.kind === "conservation" ? accent : "#0d9488";
        for (let vc = range.colStart; vc < range.colEnd; vc++) {
          const origCol = projection.visibleCols[vc];
          const val = arr
            ? arr[origCol - 1]
            : band.kind === "conservation"
              ? columnStatistics(model, origCol).conservation
              : columnStatistics(model, origCol).nonGapCoverage;
          const barH = Math.max(0, Math.min(1, val)) * (h - 2);
          if (barH < 0.5) continue;
          const x = viewport.colToViewportX(vc);
          ctx.fillRect(x + 0.5, y + h - 1 - barH, Math.max(1, cellW - 1), barH);
          drawCalls++;
        }
      } else if (band.kind === "insertion" && summary?.insertionFrequency) {
        const insFreq = summary.insertionFrequency;
        ctx.fillStyle = "#ea580c";
        for (let vc = range.colStart; vc < range.colEnd; vc++) {
          const origCol = projection.visibleCols[vc];
          const freq = insFreq[origCol];
          if (freq <= 0) continue;
          const barH = Math.max(1.5, freq * (h - 2));
          const x = viewport.colToViewportX(vc) + cellW - 1.5;
          ctx.fillRect(x, y + h - 1 - barH, 3, barH);
          drawCalls++;
        }
      } else if (band.kind === "external" && band.track) {
        drawCalls += this.#renderExternal(ctx, model, projection, viewport, band.track, range.colStart, range.colEnd, y, h, accent);
      }
    }

    return drawCalls;
  }

  #renderExternal(
    ctx: CanvasRenderingContext2D,
    model: AlignmentModel,
    projection: Projection,
    viewport: ViewportGeometry,
    track: TrackSpec,
    colStart: number,
    colEnd: number,
    y: number,
    h: number,
    accent: string,
  ): number {
    let drawCalls = 0;
    const cellW = viewport.cellWidth;
    const projected = projectTrack(model, projection, track);

    const boundaryToViewportX = (boundary: number): number | null => {
      if (boundary === 0) {
        const vc = projection.colToVisible[1];
        return vc !== undefined && vc >= colStart && vc < colEnd ? viewport.colToViewportX(vc) : null;
      }
      const vc = projection.colToVisible[boundary];
      if (vc !== undefined && vc >= colStart && vc < colEnd) {
        return viewport.colToViewportX(vc) + cellW;
      }
      return null;
    };

    if (projected.kind === "scalar" && projected.domain) {
      const [lo, hi] = projected.domain;
      const span = hi - lo;

      if (projected.coordinate === "insertion-boundary") {
        ctx.fillStyle = "#ea580c";
        for (const pt of projected.scalarBoundaryPoints) {
          const bx = boundaryToViewportX(pt.boundary);
          if (bx === null) continue;
          const norm = Math.max(0, Math.min(1, (pt.value - lo) / span));
          const barH = Math.max(1, norm * (h - 2));
          ctx.fillRect(bx - 1.5, y + h - 1 - barH, 3, barH);
          drawCalls++;
        }
      } else if (projected.display === "line") {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let prevVc = -2;
        for (const pt of projected.scalarMatchPoints) {
          if (pt.visibleCol < colStart || pt.visibleCol >= colEnd) continue;
          const norm = Math.max(0, Math.min(1, (pt.value - lo) / span));
          const px = viewport.colToViewportX(pt.visibleCol) + cellW / 2;
          const py = y + h - 2 - norm * (h - 4);
          if (pt.visibleCol !== prevVc + 1) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          prevVc = pt.visibleCol;
        }
        ctx.stroke();
        drawCalls++;
      } else {
        ctx.fillStyle = accent;
        for (const pt of projected.scalarMatchPoints) {
          if (pt.visibleCol < colStart || pt.visibleCol >= colEnd) continue;
          const norm = Math.max(0, Math.min(1, (pt.value - lo) / span));
          const barH = Math.max(0.5, norm * (h - 2));
          ctx.fillRect(viewport.colToViewportX(pt.visibleCol) + 0.5, y + h - 1 - barH, Math.max(1, cellW - 1), barH);
          drawCalls++;
        }
      }
    } else if (projected.kind === "interval") {
      for (const seg of projected.intervalSegments) {
        if (seg.endVisibleCol < colStart || seg.startVisibleCol >= colEnd) continue;
        const clampedStart = Math.max(colStart, seg.startVisibleCol);
        const clampedEnd = Math.min(colEnd - 1, seg.endVisibleCol);
        const sx = viewport.colToViewportX(clampedStart);
        const ex = viewport.colToViewportX(clampedEnd) + cellW;
        ctx.fillStyle = seg.color ?? "#6366f1";
        ctx.fillRect(sx, y + 2, Math.max(1, ex - sx), Math.max(2, h - 4));
        drawCalls++;
      }
    } else if (projected.kind === "marker") {
      const countsByKey = new Map<string, number>();
      for (const mp of projected.markerPoints) {
        let cx: number | null = null;
        let stackKey: string;
        if (mp.kind === "boundary" && mp.boundary !== undefined) {
          cx = boundaryToViewportX(mp.boundary);
          stackKey = `b:${mp.boundary}`;
        } else if (mp.visibleCol !== undefined && mp.visibleCol >= colStart && mp.visibleCol < colEnd) {
          cx = viewport.colToViewportX(mp.visibleCol) + cellW / 2;
          stackKey = `c:${mp.visibleCol}`;
        } else {
          continue;
        }
        if (cx === null) continue;
        const idx = countsByKey.get(stackKey) ?? 0;
        countsByKey.set(stackKey, idx + 1);
        const cy = Math.max(y + 4, y + h - 5 - idx * 6);
        ctx.fillStyle = mp.item.color ?? (mp.kind === "boundary" ? "#ea580c" : "#dc2626");
        ctx.beginPath();
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
        drawCalls++;
      }
    }

    return drawCalls;
  }
}

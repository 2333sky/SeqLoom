import { LOG2_20 } from "../core/alphabet.ts";
import type { AlignmentModel } from "../core/model.ts";
import { logoLetterColor, type PaletteName } from "../core/palettes.ts";
import type { Projection } from "../core/projection.ts";
import { columnStatistics, type LogoHeightMode } from "../core/statistics.ts";
import { resolveScalarTrackToMatchColumns, type TrackSpec } from "../core/tracks.ts";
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

    if (track.data.kind === "scalar") {
      const { values } = resolveScalarTrackToMatchColumns(model, track);
      let lo = track.data.domain ? track.data.domain[0] : Infinity;
      let hi = track.data.domain ? track.data.domain[1] : -Infinity;
      if (!track.data.domain) {
        for (const v of values) {
          if (v !== null) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
        if (lo === hi) {
          lo -= 1;
          hi += 1;
        }
      }
      const span = hi - lo;
      if (track.data.display === "line") {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (let vc = colStart; vc < colEnd; vc++) {
          const v = values[projection.visibleCols[vc] - 1];
          if (v === null) {
            started = false;
            continue;
          }
          const norm = Math.max(0, Math.min(1, (v - lo) / span));
          const px = viewport.colToViewportX(vc) + cellW / 2;
          const py = y + h - 2 - norm * (h - 4);
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        drawCalls++;
      } else {
        ctx.fillStyle = accent;
        for (let vc = colStart; vc < colEnd; vc++) {
          const v = values[projection.visibleCols[vc] - 1];
          if (v === null) continue;
          const norm = Math.max(0, Math.min(1, (v - lo) / span));
          const barH = Math.max(0.5, norm * (h - 2));
          ctx.fillRect(viewport.colToViewportX(vc) + 0.5, y + h - 1 - barH, Math.max(1, cellW - 1), barH);
          drawCalls++;
        }
      }
    } else if (track.data.kind === "interval") {
      const rowIdx =
        track.binding.coordinate === "residue" && track.binding.rowId
          ? model.findRowById(track.binding.rowId)
          : null;
      for (const sp of track.data.spans) {
        let startCol = sp.start;
        let endCol = sp.end;
        if (track.binding.coordinate === "residue" && rowIdx !== null) {
          const s = model.resolveResidueToLocal(rowIdx, sp.start);
          const e = model.resolveResidueToLocal(rowIdx, sp.end);
          if (s.status !== "mapped" || e.status !== "mapped") continue;
          startCol = s.value.kind === "match" ? s.value.column : s.value.afterMatchColumn + 1;
          endCol = e.value.kind === "match" ? e.value.column : e.value.afterMatchColumn;
        }
        const vcStart = projection.colToVisible[startCol];
        const vcEnd = projection.colToVisible[endCol];
        if (vcStart === undefined || vcEnd === undefined || vcStart < 0 || vcEnd < 0) continue;
        if (vcEnd < colStart || vcStart >= colEnd) continue;
        const sx = viewport.colToViewportX(Math.max(colStart, vcStart));
        const ex = viewport.colToViewportX(Math.min(colEnd - 1, vcEnd)) + cellW;
        ctx.fillStyle = sp.color ?? "#6366f1";
        ctx.fillRect(sx, y + 2, Math.max(1, ex - sx), Math.max(2, h - 4));
        drawCalls++;
      }
    } else if (track.data.kind === "marker") {
      const rowIdx =
        track.binding.coordinate === "residue" && track.binding.rowId
          ? model.findRowById(track.binding.rowId)
          : null;
      const countsByVc = new Map<number, number>();
      for (const item of track.data.items) {
        let col = item.position;
        if (track.binding.coordinate === "residue" && rowIdx !== null) {
          const local = model.resolveResidueToLocal(rowIdx, item.position);
          if (local.status !== "mapped" || local.value.kind !== "match") continue;
          col = local.value.column;
        }
        const vc = projection.colToVisible[col];
        if (vc === undefined || vc < colStart || vc >= colEnd) continue;
        const idx = countsByVc.get(vc) ?? 0;
        countsByVc.set(vc, idx + 1);
        const cx = viewport.colToViewportX(vc) + cellW / 2;
        const cy = Math.max(y + 4, y + h - 5 - idx * 6);
        ctx.fillStyle = item.color ?? "#dc2626";
        ctx.beginPath();
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
        drawCalls++;
      }
    }

    return drawCalls;
  }
}

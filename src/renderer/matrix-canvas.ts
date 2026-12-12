import { ALPHABET_CHARS } from "../core/alphabet.ts";
import type { AlignmentModel } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import type { Projection } from "../core/projection.ts";
import { columnStatistics, type ColumnStatistics } from "../core/statistics.ts";
import type { CompactColumnSummary } from "../worker/protocol.ts";
import { PaletteColorLUT, packRgba } from "./color-lut.ts";
import { MonochromeGlyphAtlas } from "./glyph-atlas.ts";
import type { LodMode, ViewportGeometry } from "./viewport.ts";

export interface MatrixRenderOptions {
  readonly model: AlignmentModel;
  readonly projection: Projection;
  readonly viewport: ViewportGeometry;
  readonly palette: PaletteName;
  readonly referenceRow: number;
  readonly summary?: CompactColumnSummary | null;
  readonly fontFamily?: string;
  readonly backgroundColor?: string;
  readonly breakLineColor?: string;
  readonly isDark?: boolean;
}

export interface RenderFrameMetrics {
  readonly lod: LodMode;
  readonly visibleRows: number;
  readonly visibleCols: number;
  readonly drawCalls: number;
  readonly durationMs: number;
}

export interface Canvas2DContextLike {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(
    image: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  createImageData(w: number, h: number): ImageData;
  putImageData(imageData: ImageData, dx: number, dy: number): void;
  save(): void;
  restore(): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
}

const DEFAULT_FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** Blends a semantic hex hue into a clean Apple Light (#fff) or Dark (#1c1c1e) residue tile tone. */
export function mixTileHex(hex: string, isDark: boolean, isBorder: boolean): string {
  if (!hex.startsWith("#") || hex.length !== 7) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const br = isDark ? 28 : 255;
  const bg = isDark ? 28 : 255;
  const bb = isDark ? 30 : 255;
  const a = isDark ? (isBorder ? 0.42 : 0.3) : isBorder ? 0.34 : 0.2;
  return `rgb(${Math.round(br + (r - br) * a)},${Math.round(bg + (g - bg) * a)},${Math.round(bb + (b - bb) * a)})`;
}

/**
 * Dual-LOD Canvas2D matrix renderer:
 * - LOD 1 (cellWidth >= 4px): color-batched fillRect + MonochromeGlyphAtlas (56 glyphs).
 * - LOD 2 (cellWidth < 4px): reusable Uint32Array ImageData direct pixel buffer (1 putImageData blit).
 */
export class MatrixCanvasRenderer {
  readonly #atlas: MonochromeGlyphAtlas;
  #lut: PaletteColorLUT | null = null;
  #pixelBuffer: ImageData | null = null;
  #pixelU32: Uint32Array | null = null;
  #pixelW = 0;
  #pixelH = 0;
  readonly #batchSoftwareText: boolean;
  #textLayoutKey = "";
  #textLayout: { font: string; spacing: string; offset: number } | null = null;

  // Reusable color -> flat [x, y, x, y, ...] batch map to reduce GC pressure across frames
  readonly #batches = new Map<string, number[]>();
  // Cached visible column stats for ClustalX (keyed by orig 1-based col)
  readonly #colStatsCache = new Map<number, ColumnStatistics>();
  #colStatsModel: AlignmentModel | null = null;

  constructor(atlas?: MonochromeGlyphAtlas, batchSoftwareText = false) {
    this.#atlas = atlas ?? new MonochromeGlyphAtlas();
    this.#batchSoftwareText = batchSoftwareText;
  }

  get atlas(): MonochromeGlyphAtlas {
    return this.#atlas;
  }

  #getLut(palette: PaletteName): PaletteColorLUT {
    if (!this.#lut || this.#lut.palette !== palette) {
      this.#lut = new PaletteColorLUT(palette);
    }
    return this.#lut;
  }

  #getColStats(model: AlignmentModel, origCol: number): ColumnStatistics {
    if (this.#colStatsModel !== model) {
      this.#colStatsCache.clear();
      this.#colStatsModel = model;
    }
    let stats = this.#colStatsCache.get(origCol);
    if (stats) {
      this.#colStatsCache.delete(origCol);
    } else {
      stats = columnStatistics(model, origCol);
    }
    this.#colStatsCache.set(origCol, stats);
    if (this.#colStatsCache.size > 256) this.#colStatsCache.delete(this.#colStatsCache.keys().next().value!);
    return stats;
  }

  /** Batch adjacent monospace glyphs only when they can be placed on the same
   * cell grid as the atlas. Gaps, contrasting tones and projection breaks start
   * separate runs. Return null when text metrics require the atlas fallback. */
  #renderSoftwareText(
    ctx: Canvas2DContextLike,
    glyphs: readonly number[],
    cellW: number,
    cellH: number,
    dpr: number,
    fontFamily: string,
  ): number | null {
    if (!this.#batchSoftwareText || Math.abs(cellW * dpr - Math.round(cellW * dpr)) > 0.001 ||
        Math.abs(cellH * dpr - Math.round(cellH * dpr)) > 0.001) return null;
    const text = ctx as unknown as CanvasRenderingContext2D;
    if (!("letterSpacing" in text) || typeof text.measureText !== "function" || typeof text.fillText !== "function") return null;
    const key = `${cellW}|${cellH}|${dpr}|${fontFamily}`;
    text.save();
    try {
      text.textAlign = "left";
      text.textBaseline = "middle";
      if ("fontKerning" in text) text.fontKerning = "none";
      if (key !== this.#textLayoutKey) {
        this.#textLayoutKey = key;
        this.#textLayout = null;
        const cw = Math.round(cellW * dpr);
        const ch = Math.round(cellH * dpr);
        const font = `600 ${Math.max(7, Math.floor(Math.min(cw * 0.82, ch * 0.72))) / dpr}px ${fontFamily}`;
        text.font = font;
        text.letterSpacing = "0px";
        const advance = text.measureText("M").width;
        const offset = (cellW - advance) / 2;
        if (!(advance > 0) || offset < 0) return null;
        for (const char of ALPHABET_CHARS) {
          const metrics = text.measureText(char);
          if (Math.abs(metrics.width - advance) > 0.05 ||
              !Number.isFinite(metrics.actualBoundingBoxLeft) || !Number.isFinite(metrics.actualBoundingBoxRight) ||
              offset - metrics.actualBoundingBoxLeft < -0.01 ||
              offset + metrics.actualBoundingBoxRight > cellW + 0.01) return null;
        }
        const spacing = `${cellW - advance}px`;
        text.letterSpacing = spacing;
        if (Math.abs((text.measureText("AAAA").width - text.measureText("AAA").width) - cellW) > 0.05) return null;
        this.#textLayout = { font, spacing, offset };
      }
      const layout = this.#textLayout;
      if (!layout) return null;
      text.font = layout.font;
      text.letterSpacing = layout.spacing;
      let run = "", runX = 0, runY = 0, previousX = 0, tone = 0, gap = false, calls = 0;
      const flush = (): void => {
        if (!run) return;
        text.fillStyle = tone === 0 ? "#171717" : "#f5f5f5";
        text.globalAlpha = gap ? 0.32 : 1;
        text.fillText(run, runX + layout.offset, runY + cellH / 2 + 0.5 / dpr);
        run = "";
        calls++;
      };
      for (let i = 0; i < glyphs.length; i += 4) {
        const code = glyphs[i], nextTone = glyphs[i + 1], x = glyphs[i + 2], y = glyphs[i + 3];
        const nextGap = code === 0;
        if (run && (y !== runY || Math.abs(x - previousX - cellW) > 0.01 || nextTone !== tone || nextGap !== gap)) flush();
        if (!run) { runX = x; runY = y; tone = nextTone; gap = nextGap; }
        run += ALPHABET_CHARS[code] ?? "?";
        previousX = x;
      }
      flush();
      return calls;
    } finally {
      text.restore();
    }
  }

  render(ctx: Canvas2DContextLike, opts: MatrixRenderOptions): RenderFrameMetrics {
    const t0 = performance.now();
    const { viewport, model, projection, palette, referenceRow, summary } = opts;
    if (this.#colStatsModel && this.#colStatsModel !== model) {
      this.#colStatsCache.clear();
      this.#colStatsModel = null;
    }
    const dpr = viewport.dpr;
    const vw = viewport.viewportWidth;
    const vh = viewport.viewportHeight;
    const lod = viewport.getLodMode();

    const range = viewport.getVisibleRange();
    const visRows = Math.max(0, range.rowEnd - range.rowStart);
    const visCols = Math.max(0, range.colEnd - range.colStart);

    if (lod === "pixel") {
      const drawCalls = this.#renderPixelLod(ctx, opts, range.rowStart, range.rowEnd, range.colStart, range.colEnd);
      return {
        lod,
        visibleRows: visRows,
        visibleCols: visCols,
        drawCalls,
        durationMs: performance.now() - t0,
      };
    }

    // LOD 1: Glyph mode (logical CSS coordinates scaled by DPR)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (opts.backgroundColor) {
      ctx.fillStyle = opts.backgroundColor;
      ctx.fillRect(0, 0, vw, vh);
    } else {
      ctx.clearRect(0, 0, vw, vh);
    }

    if (visRows === 0 || visCols === 0) {
      return { lod, visibleRows: 0, visibleCols: 0, drawCalls: 1, durationMs: performance.now() - t0 };
    }

    const lut = this.#getLut(palette);
    const cellW = viewport.cellWidth;
    const cellH = viewport.cellHeight;
    const drawGlyphs = cellW >= 7 && cellH >= 9;
    const fontFamily = opts.fontFamily ?? DEFAULT_FONT;
    const atlasReady = drawGlyphs
      ? this.#atlas.ensure({ cellWidth: cellW, cellHeight: cellH, dpr, fontFamily })
      : false;

    const needsClustalX = palette === "clustalx";
    const needsRef = palette === "identity" || palette === "blosum62";
    const conservationArr = summary?.conservation ?? null;

    // Reset reusable batch lists without discarding array allocations
    for (const arr of this.#batches.values()) arr.length = 0;

    // Pre-compute visible column X positions and optional ClustalX stats once per column
    const colXs = new Float64Array(visCols);
    const colOrigZero = new Uint32Array(visCols);
    const colCons = new Float32Array(visCols);
    const colStatsArr: (ColumnStatistics | undefined)[] | null = needsClustalX ? new Array(visCols) : null;
    const refCodes = needsRef ? new Uint8Array(visCols) : null;

    for (let i = 0; i < visCols; i++) {
      const vc = range.colStart + i;
      const origCol = projection.visibleCols[vc];
      const origColZero = origCol - 1;
      colXs[i] = viewport.colToViewportX(vc);
      colOrigZero[i] = origColZero;
      if (conservationArr) {
        colCons[i] = conservationArr[origColZero];
      } else if (palette === "conservation") {
        colCons[i] = this.#getColStats(model, origCol).conservation;
      }
      if (colStatsArr) {
        colStatsArr[i] = this.#getColStats(model, origCol);
      }
      if (refCodes) {
        refCodes[i] = model.codeAtUnchecked(referenceRow, origColZero);
      }
    }

    const tileMode = cellW >= 12 && cellH >= 14;
    const isDark = opts.isDark === true;
    const tintPalette = tileMode && palette !== "conservation" && palette !== "identity" && palette !== "blosum62" && palette !== "monochrome";
    const darkTone = isDark ? 1 : 0;

    // Store glyph draw specs flat if atlas is active: [code, fgTone, x, y]
    const glyphQueue: number[] = [];

    for (let vr = range.rowStart; vr < range.rowEnd; vr++) {
      const origRow = projection.visibleRows[vr];
      const y = viewport.rowToViewportY(vr);
      for (let i = 0; i < visCols; i++) {
        const code = model.codeAtUnchecked(origRow, colOrigZero[i]);
        const color = lut.resolve(code, refCodes ? refCodes[i] : 0, colCons[i], colStatsArr?.[i]);
        const x = colXs[i];
        if (color.bgCss !== "transparent") {
          let batch = this.#batches.get(color.bgCss);
          if (!batch) this.#batches.set(color.bgCss, (batch = []));
          batch.push(x, y);
        }
        if (atlasReady) {
          glyphQueue.push(code, color.bgCss === "transparent" || tintPalette ? darkTone : color.fgTone, x, y);
        }
      }
    }

    let drawCalls = 1; // background clear/fill

    // Pass 1: Color-batched borderless Apple rounded tiles (zoomed) or seamless rects (dense)
    const canRound = tileMode && typeof (ctx as unknown as { roundRect?: unknown }).roundRect === "function";
    const pad = tileMode ? 1.5 : 0;
    const rectW = tileMode ? Math.max(2, cellW - pad * 2) : cellW + 0.35;
    const rectH = tileMode ? Math.max(2, cellH - pad * 2) : cellH + 0.35;
    const rad = Math.min(5.5, rectW * 0.28, rectH * 0.28);
    for (const [bg, coords] of this.#batches) {
      if (coords.length === 0) continue;
      const fill = tintPalette ? mixTileHex(bg, isDark, false) : bg;
      ctx.fillStyle = fill;
      if (canRound) {
        const rctx = ctx as unknown as CanvasRenderingContext2D;
        rctx.beginPath();
        for (let k = 0; k < coords.length; k += 2) rctx.roundRect(coords[k] + pad, coords[k + 1] + pad, rectW, rectH, rad);
        rctx.fill();
        drawCalls++;
      } else {
        for (let k = 0; k < coords.length; k += 2) {
          ctx.fillRect(coords[k] + pad, coords[k + 1] + pad, rectW, rectH);
          drawCalls++;
        }
      }
    }

    // Pass 2: Composite monochrome glyphs from 56-glyph atlas (gaps rendered softly muted)
    if (atlasReady && this.#atlas.canvas) {
      const atlasCanvas = this.#atlas.canvas;
      const gw = this.#atlas.glyphPhysicalWidth;
      const gh = this.#atlas.glyphPhysicalHeight;
      const gctx = ctx as unknown as CanvasRenderingContext2D;
      const textCalls = opts.fontFamily === undefined
        ? this.#renderSoftwareText(ctx, glyphQueue, cellW, cellH, dpr, fontFamily)
        : null;
      if (textCalls !== null) {
        drawCalls += textCalls;
      } else {
        let prevGap = false;
        for (let k = 0; k < glyphQueue.length; k += 4) {
          const code = glyphQueue[k];
          const isGap = code === 0;
          if (isGap !== prevGap) {
            gctx.globalAlpha = isGap ? 0.32 : 1;
            prevGap = isGap;
          }
          ctx.drawImage(atlasCanvas, code * gw, glyphQueue[k + 1] * gh, gw, gh, glyphQueue[k + 2], glyphQueue[k + 3], cellW, cellH);
          drawCalls++;
        }
        if (prevGap) gctx.globalAlpha = 1;
      }
    }

    // Pass 3: Non-contiguous column break markers
    if (viewport.columnBreaks.length > 0 && viewport.breakGapPx > 0) {
      ctx.save();
      ctx.strokeStyle = opts.breakLineColor ?? "#94a3b8";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      const topY = Math.max(0, viewport.rowToViewportY(range.rowStart));
      const botY = Math.min(vh, viewport.rowToViewportY(range.rowEnd));
      for (const breakVc of viewport.columnBreaks) {
        if (breakVc < range.colStart || breakVc > range.colEnd) continue;
        const bx = viewport.colToViewportX(breakVc) - viewport.breakGapPx / 2;
        if (bx < 0 || bx > vw) continue;
        ctx.moveTo(bx, topY);
        ctx.lineTo(bx, botY);
      }
      ctx.stroke();
      ctx.restore();
      drawCalls++;
    }

    return {
      lod,
      visibleRows: visRows,
      visibleCols: visCols,
      drawCalls,
      durationMs: performance.now() - t0,
    };
  }

  /**
   * LOD 2 (cellWidth < 4px): direct Uint32Array pixel write into reusable ImageData.
   * Renders thousands of visible columns/rows in a single putImageData blit (< 2 ms).
   */
  #renderPixelLod(
    ctx: Canvas2DContextLike,
    opts: MatrixRenderOptions,
    rowStart: number,
    rowEnd: number,
    colStart: number,
    colEnd: number,
  ): number {
    const { viewport, model, projection, palette, referenceRow, summary } = opts;
    const pw = Math.max(1, Math.floor(viewport.viewportWidth));
    const ph = Math.max(1, Math.floor(viewport.viewportHeight));

    if (!this.#pixelBuffer || this.#pixelW !== pw || this.#pixelH !== ph) {
      this.#pixelBuffer = ctx.createImageData(pw, ph);
      this.#pixelU32 = new Uint32Array(this.#pixelBuffer.data.buffer);
      this.#pixelW = pw;
      this.#pixelH = ph;
    }

    const u32 = this.#pixelU32!;
    const bgAbgr = packRgba(255, 255, 255, 255);
    u32.fill(bgAbgr);

    if (rowEnd <= rowStart || colEnd <= colStart) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(this.#pixelBuffer, 0, 0);
      return 1;
    }

    const lut = this.#getLut(palette);
    const needsClustalX = palette === "clustalx";
    const needsRef = palette === "identity" || palette === "blosum62";
    const conservationArr = summary?.conservation ?? null;

    // Pre-map every viewport X pixel -> orig 0-based col (or -1 if break gap / out of bounds)
    const xToOrigColZero = new Int32Array(pw).fill(-1);
    const xCons = new Float32Array(pw);
    const xRefCode = needsRef ? new Uint8Array(pw) : null;
    const xColStats: (ColumnStatistics | undefined)[] | null = needsClustalX ? new Array(pw) : null;

    for (let px = 0; px < pw; px++) {
      const vx = viewport.scrollX + px;
      if (vx >= viewport.totalWidth) break;
      const vc = viewport.virtualXToColFloor(vx);
      const colLeft = viewport.colToVirtualX(vc);
      if (vx < colLeft || vx >= colLeft + viewport.cellWidth) continue; // inside break gap
      const origCol = projection.visibleCols[vc];
      const origColZero = origCol - 1;
      xToOrigColZero[px] = origColZero;
      if (conservationArr) xCons[px] = conservationArr[origColZero];
      else if (palette === "conservation") xCons[px] = this.#getColStats(model, origCol).conservation;
      if (xRefCode) xRefCode[px] = model.codeAtUnchecked(referenceRow, origColZero);
      if (xColStats) xColStats[px] = this.#getColStats(model, origCol);
    }

    // Write rows directly into ABGR Uint32Array (with row-repeat copyWithin + static LUT fast path)
    const totalHeight = viewport.totalHeight;
    const cellH = viewport.cellHeight;
    const numRows = projection.visibleRows.length;
    const isStatic = lut.isStatic;
    const staticAbgr = lut.bgAbgr;
    let prevVr = -1;

    for (let py = 0; py < ph; py++) {
      const vy = viewport.scrollY + py;
      if (vy >= totalHeight) break;
      const vr = Math.floor(vy / cellH);
      if (vr < 0 || vr >= numRows) continue;
      const rowOff = py * pw;

      // Reuse identical scanline when cellHeight > 1px (instant typed-array memcpy)
      if (vr === prevVr) {
        u32.copyWithin(rowOff, rowOff - pw, rowOff);
        continue;
      }
      prevVr = vr;

      const origRow = projection.visibleRows[vr];
      if (isStatic) {
        for (let px = 0; px < pw; px++) {
          const origColZero = xToOrigColZero[px];
          if (origColZero < 0) continue;
          u32[rowOff + px] = staticAbgr[model.codeAtUnchecked(origRow, origColZero)];
        }
      } else {
        for (let px = 0; px < pw; px++) {
          const origColZero = xToOrigColZero[px];
          if (origColZero < 0) continue;
          const code = model.codeAtUnchecked(origRow, origColZero);
          const refCode = xRefCode ? xRefCode[px] : 0;
          const color = lut.resolve(
            code,
            refCode,
            xCons[px],
            xColStats ? xColStats[px] : undefined,
          );
          u32[rowOff + px] = color.abgr;
        }
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(this.#pixelBuffer, 0, 0);
    return 1;
  }

  dispose(): void {
    this.#atlas.dispose();
    this.#batches.clear();
    this.#colStatsCache.clear();
    this.#colStatsModel = null;
    this.#textLayout = null;
    this.#textLayoutKey = "";
    this.#pixelBuffer = null;
    this.#pixelU32 = null;
  }
}

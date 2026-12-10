import type { AlignmentModel } from "../core/model.ts";
import type { Projection } from "../core/projection.ts";

export type LodMode = "glyph" | "pixel";

export interface VisibleRange {
  /** 0-based inclusive visible row start. */
  readonly rowStart: number;
  /** 0-based exclusive visible row end. */
  readonly rowEnd: number;
  /** 0-based inclusive visible column start. */
  readonly colStart: number;
  /** 0-based exclusive visible column end. */
  readonly colEnd: number;
}

export interface CellHit {
  readonly visibleRow: number;
  readonly visibleCol: number;
  readonly origRow: number;
  /** 1-based original match column. */
  readonly origCol: number;
  readonly rowId: string;
}

export interface ViewportConfig {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly cellWidth?: number;
  readonly cellHeight?: number;
  readonly dpr?: number;
  readonly breakGapPx?: number;
}

export const MIN_CELL_WIDTH = 0.5;
export const MAX_CELL_WIDTH = 40;
export const MIN_CELL_HEIGHT = 1;
export const MAX_CELL_HEIGHT = 40;
export const LOD_GLYPH_THRESHOLD_PX = 4;
export const MAX_SAFE_CSS_SCROLL_PX = 10_000_000;

/**
 * Pure, DOM-free viewport geometry engine shared by Matrix, Tracks, Overlay, and Minimap renderers.
 * Supports non-contiguous column breaks, focal-point zoom, LOD switching, and huge virtual height scaling.
 */
export class ViewportGeometry {
  #numRows = 0;
  #numCols = 0;
  #columnBreaks: readonly number[] = [];
  #breakPrefix: Uint32Array = new Uint32Array(0);

  viewportWidth: number;
  viewportHeight: number;
  cellWidth: number;
  cellHeight: number;
  dpr: number;
  breakGapPx: number;
  scrollX = 0;
  scrollY = 0;

  constructor(config: ViewportConfig) {
    this.viewportWidth = Math.max(1, config.viewportWidth);
    this.viewportHeight = Math.max(1, config.viewportHeight);
    this.cellWidth = clamp(config.cellWidth ?? 14, MIN_CELL_WIDTH, MAX_CELL_WIDTH);
    this.cellHeight = clamp(config.cellHeight ?? 18, MIN_CELL_HEIGHT, MAX_CELL_HEIGHT);
    this.dpr = Math.max(1, config.dpr ?? 1);
    this.breakGapPx = Math.max(0, config.breakGapPx ?? 10);
  }

  get numRows(): number {
    return this.#numRows;
  }

  get numCols(): number {
    return this.#numCols;
  }

  get columnBreaks(): readonly number[] {
    return this.#columnBreaks;
  }

  setDimensions(numRows: number, numCols: number, columnBreaks: readonly number[] = []): void {
    this.#numRows = Math.max(0, numRows);
    this.#numCols = Math.max(0, numCols);
    this.#columnBreaks = columnBreaks;
    this.#breakPrefix = new Uint32Array(this.#numCols);
    let breakIdx = 0;
    let count = 0;
    for (let c = 0; c < this.#numCols; c++) {
      while (breakIdx < columnBreaks.length && columnBreaks[breakIdx] === c) {
        count++;
        breakIdx++;
      }
      this.#breakPrefix[c] = count;
    }
    this.clampScroll();
  }

  syncProjection(projection: Projection): void {
    this.setDimensions(
      projection.visibleRows.length,
      projection.visibleCols.length,
      projection.columnBreaks,
    );
  }

  get totalWidth(): number {
    if (this.#numCols === 0) return 0;
    return this.#numCols * this.cellWidth + this.#columnBreaks.length * this.breakGapPx;
  }

  get totalHeight(): number {
    return this.#numRows * this.cellHeight;
  }

  get maxScrollX(): number {
    return Math.max(0, this.totalWidth - this.viewportWidth);
  }

  get maxScrollY(): number {
    return Math.max(0, this.totalHeight - this.viewportHeight);
  }

  getLodMode(): LodMode {
    return this.cellWidth >= LOD_GLYPH_THRESHOLD_PX ? "glyph" : "pixel";
  }

  clampScroll(): void {
    this.scrollX = clamp(this.scrollX, 0, this.maxScrollX);
    this.scrollY = clamp(this.scrollY, 0, this.maxScrollY);
  }

  setScroll(x: number, y: number): void {
    this.scrollX = clamp(x, 0, this.maxScrollX);
    this.scrollY = clamp(y, 0, this.maxScrollY);
  }

  resize(viewportWidth: number, viewportHeight: number, dpr?: number): void {
    this.viewportWidth = Math.max(1, viewportWidth);
    this.viewportHeight = Math.max(1, viewportHeight);
    if (dpr !== undefined) this.dpr = Math.max(1, dpr);
    this.clampScroll();
  }

  /** Virtual X coordinate (before subtracting scrollX) of 0-based visible column `vc`. */
  colToVirtualX(vc: number): number {
    if (vc <= 0) return 0;
    const idx = Math.min(vc, this.#numCols - 1);
    const breaksBefore = this.#breakPrefix.length > 0 ? this.#breakPrefix[idx] : 0;
    return vc * this.cellWidth + breaksBefore * this.breakGapPx;
  }

  /** Viewport X coordinate of 0-based visible column `vc`. */
  colToViewportX(vc: number): number {
    return this.colToVirtualX(vc) - this.scrollX;
  }

  /** Viewport Y coordinate of 0-based visible row `vr`. */
  rowToViewportY(vr: number): number {
    return vr * this.cellHeight - this.scrollY;
  }

  /** Binary searches the first visible column whose right edge exceeds `vx`. */
  virtualXToColFloor(vx: number): number {
    if (this.#numCols === 0 || vx <= 0) return 0;
    if (this.#columnBreaks.length === 0) {
      return Math.min(this.#numCols - 1, Math.floor(vx / this.cellWidth));
    }
    let lo = 0;
    let hi = this.#numCols - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const right = this.colToVirtualX(mid) + this.cellWidth;
      if (right <= vx) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Returns exact visible row/column slice intersecting [0..viewportWidth, 0..viewportHeight]. */
  getVisibleRange(): VisibleRange {
    if (this.#numRows === 0 || this.#numCols === 0) {
      return { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 0 };
    }
    const rowStart = Math.max(0, Math.floor(this.scrollY / this.cellHeight));
    const rowEnd = Math.min(
      this.#numRows,
      Math.ceil((this.scrollY + this.viewportHeight) / this.cellHeight),
    );

    const colStart = this.virtualXToColFloor(this.scrollX);
    let colEnd = colStart;
    const rightLimit = this.scrollX + this.viewportWidth;
    if (this.#columnBreaks.length === 0) {
      colEnd = Math.min(this.#numCols, Math.ceil(rightLimit / this.cellWidth));
    } else {
      // Binary search first column starting at or beyond rightLimit
      let lo = colStart;
      let hi = this.#numCols;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.colToVirtualX(mid) < rightLimit) lo = mid + 1;
        else hi = mid;
      }
      colEnd = lo;
    }

    return { rowStart, rowEnd, colStart, colEnd };
  }

  /** Hit-tests a viewport pixel coordinate (x, y); returns null if outside matrix or inside a break gap. */
  pointToCell(
    x: number,
    y: number,
    model: AlignmentModel,
    projection: Projection,
  ): CellHit | null {
    if (x < 0 || y < 0 || x >= this.viewportWidth || y >= this.viewportHeight) return null;
    if (this.#numRows === 0 || this.#numCols === 0) return null;

    const vy = this.scrollY + y;
    const vr = Math.floor(vy / this.cellHeight);
    if (vr < 0 || vr >= this.#numRows) return null;

    const vx = this.scrollX + x;
    const vc = this.virtualXToColFloor(vx);
    if (vc < 0 || vc >= this.#numCols) return null;

    const colLeft = this.colToVirtualX(vc);
    if (vx < colLeft || vx >= colLeft + this.cellWidth) {
      return null; // Inside a non-contiguous column break gap or past right edge
    }

    const origRow = projection.visibleRows[vr];
    const origCol = projection.visibleCols[vc];
    return {
      visibleRow: vr,
      visibleCol: vc,
      origRow,
      origCol,
      rowId: model.rows[origRow].id,
    };
  }

  /** Zooms cellWidth/cellHeight while keeping the residue under (focalX, focalY) anchored. */
  zoomAt(scaleX: number, scaleY: number, focalX: number, focalY: number): void {
    const oldCellW = this.cellWidth;
    const oldCellH = this.cellHeight;
    const newCellW = clamp(oldCellW * scaleX, MIN_CELL_WIDTH, MAX_CELL_WIDTH);
    const newCellH = clamp(oldCellH * scaleY, MIN_CELL_HEIGHT, MAX_CELL_HEIGHT);
    if (newCellW === oldCellW && newCellH === oldCellH) return;

    const anchorRowF = (this.scrollY + focalY) / oldCellH;
    const anchorColF = (this.scrollX + focalX) / oldCellW;

    this.cellWidth = newCellW;
    this.cellHeight = newCellH;
    this.scrollX = anchorColF * newCellW - focalX;
    this.scrollY = anchorRowF * newCellH - focalY;
    this.clampScroll();
  }

  /** Safe CSS scroll spacer height (scales linearly if totalHeight exceeds browser ~10M px limit). */
  getCssScrollHeight(): number {
    return Math.min(this.totalHeight, MAX_SAFE_CSS_SCROLL_PX);
  }

  cssScrollTopToVirtualY(cssScrollTop: number): number {
    const maxCss = Math.max(1, this.getCssScrollHeight() - this.viewportHeight);
    if (this.totalHeight <= MAX_SAFE_CSS_SCROLL_PX) return clamp(cssScrollTop, 0, this.maxScrollY);
    return clamp((cssScrollTop / maxCss) * this.maxScrollY, 0, this.maxScrollY);
  }

  virtualYToCssScrollTop(virtualY: number): number {
    if (this.totalHeight <= MAX_SAFE_CSS_SCROLL_PX) return clamp(virtualY, 0, this.maxScrollY);
    const maxCss = Math.max(0, this.getCssScrollHeight() - this.viewportHeight);
    return this.maxScrollY > 0 ? (clamp(virtualY, 0, this.maxScrollY) / this.maxScrollY) * maxCss : 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

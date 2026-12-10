import type { Projection } from "../core/projection.ts";
import type { Canvas2DContextLike } from "./matrix-canvas.ts";
import type { ViewportGeometry } from "./viewport.ts";

export type SelectionTarget =
  | { readonly kind: "column"; readonly column: number }
  | { readonly kind: "row"; readonly origRow: number }
  | { readonly kind: "cell"; readonly origRow: number; readonly column: number }
  | { readonly kind: "insertion-boundary"; readonly afterMatchColumn: number; readonly origRow?: number };

export interface OverlayState {
  readonly selection?: SelectionTarget | null;
  readonly focusedCell?: { readonly origRow: number; readonly column: number } | null;
  readonly hoveredCell?: { readonly visibleRow: number; readonly visibleCol: number } | null;
}

export interface OverlayTheme {
  readonly selectionFill?: string;
  readonly selectionStroke?: string;
  readonly focusStroke?: string;
  readonly hoverFill?: string;
  readonly insertionStroke?: string;
}

export interface OverlayCanvasContextLike extends Canvas2DContextLike {
  strokeRect(x: number, y: number, w: number, h: number): void;
}

/**
 * Independent Layer-3 Overlay Canvas renderer (selection, focus ring, hover crosshair, insertion boundary).
 * Updates in < 0.2 ms without redrawing the main alignment matrix.
 */
export class OverlayCanvasRenderer {
  render(
    ctx: OverlayCanvasContextLike,
    viewport: ViewportGeometry,
    projection: Projection,
    state: OverlayState,
    theme: OverlayTheme = {},
  ): number {
    const dpr = viewport.dpr;
    const vw = viewport.viewportWidth;
    const vh = viewport.viewportHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);

    let drawCalls = 1;
    const cellW = viewport.cellWidth;
    const cellH = viewport.cellHeight;

    // 1. Hover crosshair (subtle row/column guide)
    if (state.hoveredCell) {
      const { visibleRow, visibleCol } = state.hoveredCell;
      const hx = viewport.colToViewportX(visibleCol);
      const hy = viewport.rowToViewportY(visibleRow);
      ctx.fillStyle = theme.hoverFill ?? "rgba(37, 99, 235, 0.08)";
      if (hx + cellW >= 0 && hx <= vw) {
        ctx.fillRect(hx, 0, cellW, vh);
        drawCalls++;
      }
      if (hy + cellH >= 0 && hy <= vh) {
        ctx.fillRect(0, hy, vw, cellH);
        drawCalls++;
      }
    }

    // 2. Selection highlight
    const sel = state.selection;
    if (sel) {
      const selFill = theme.selectionFill ?? "rgba(37, 99, 235, 0.16)";
      const selStroke = theme.selectionStroke ?? "#2563eb";
      if (sel.kind === "column") {
        const vc = projection.colToVisible[sel.column];
        if (vc !== undefined && vc >= 0) {
          const sx = viewport.colToViewportX(vc);
          if (sx + cellW >= 0 && sx <= vw) {
            ctx.fillStyle = selFill;
            ctx.fillRect(sx, 0, cellW, vh);
            ctx.strokeStyle = selStroke;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(sx + 0.5, 0.5, cellW - 1, vh - 1);
            drawCalls += 2;
          }
        }
      } else if (sel.kind === "row") {
        const vr = findVisibleRow(projection, sel.origRow);
        if (vr >= 0) {
          const sy = viewport.rowToViewportY(vr);
          if (sy + cellH >= 0 && sy <= vh) {
            ctx.fillStyle = selFill;
            ctx.fillRect(0, sy, vw, cellH);
            ctx.strokeStyle = selStroke;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(0.5, sy + 0.5, vw - 1, cellH - 1);
            drawCalls += 2;
          }
        }
      } else if (sel.kind === "cell") {
        const vc = projection.colToVisible[sel.column];
        const vr = findVisibleRow(projection, sel.origRow);
        if (vc !== undefined && vc >= 0 && vr >= 0) {
          const sx = viewport.colToViewportX(vc);
          const sy = viewport.rowToViewportY(vr);
          ctx.fillStyle = selFill;
          ctx.fillRect(sx, sy, cellW, cellH);
          ctx.strokeStyle = selStroke;
          ctx.lineWidth = 2;
          ctx.strokeRect(sx + 1, sy + 1, Math.max(1, cellW - 2), Math.max(1, cellH - 2));
          drawCalls += 2;
        }
      } else if (sel.kind === "insertion-boundary") {
        // Highlight boundary between afterMatchColumn and afterMatchColumn + 1 without faking a match column
        const bx = this.#resolveBoundaryX(viewport, projection, sel.afterMatchColumn);
        if (bx !== null && bx >= 0 && bx <= vw) {
          ctx.strokeStyle = theme.insertionStroke ?? "#ea580c";
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (sel.origRow !== undefined) {
            const vr = findVisibleRow(projection, sel.origRow);
            if (vr >= 0) {
              const sy = viewport.rowToViewportY(vr);
              ctx.moveTo(bx, sy);
              ctx.lineTo(bx, sy + cellH);
            }
          } else {
            ctx.moveTo(bx, 0);
            ctx.lineTo(bx, vh);
          }
          ctx.stroke();
          drawCalls++;
        }
      }
    }

    // 3. Keyboard focus ring
    if (state.focusedCell) {
      const vc = projection.colToVisible[state.focusedCell.column];
      const vr = findVisibleRow(projection, state.focusedCell.origRow);
      if (vc !== undefined && vc >= 0 && vr >= 0) {
        const fx = viewport.colToViewportX(vc);
        const fy = viewport.rowToViewportY(vr);
        ctx.strokeStyle = theme.focusStroke ?? "#0f172a";
        ctx.lineWidth = 2;
        ctx.strokeRect(fx + 1, fy + 1, Math.max(1, cellW - 2), Math.max(1, cellH - 2));
        drawCalls++;
      }
    }

    return drawCalls;
  }

  #resolveBoundaryX(viewport: ViewportGeometry, projection: Projection, boundary: number): number | null {
    if (boundary === 0) {
      const vc = projection.colToVisible[1];
      return vc !== undefined && vc >= 0 ? viewport.colToViewportX(vc) : null;
    }
    const vc = projection.colToVisible[boundary];
    if (vc !== undefined && vc >= 0) {
      return viewport.colToViewportX(vc) + viewport.cellWidth;
    }
    return null;
  }
}

function findVisibleRow(projection: Projection, origRow: number): number {
  const rows = projection.visibleRows;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i] === origRow) return i;
  }
  return -1;
}

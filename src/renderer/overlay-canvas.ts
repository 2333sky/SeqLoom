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
    const contentW = Math.max(0, Math.min(vw, viewport.totalWidth - viewport.scrollX));
    const contentH = Math.max(0, Math.min(vh, viewport.totalHeight - viewport.scrollY));
    const canRound = cellW >= 12 && cellH >= 14 && typeof (ctx as unknown as { roundRect?: unknown }).roundRect === "function";

    // 1. Hover crosshair (strictly clamped to active alignment matrix bounds)
    if (state.hoveredCell) {
      const { visibleRow, visibleCol } = state.hoveredCell;
      const hx = viewport.colToViewportX(visibleCol);
      const hy = viewport.rowToViewportY(visibleRow);
      ctx.fillStyle = theme.hoverFill ?? "#0f766e14";
      if (hx + cellW >= 0 && hx <= contentW) {
        ctx.fillRect(hx, 0, cellW, contentH);
        drawCalls++;
      }
      if (hy + cellH >= 0 && hy <= contentH) {
        ctx.fillRect(0, hy, contentW, cellH);
        drawCalls++;
      }
    }

    // 2. Selection highlight
    const sel = state.selection;
    if (sel) {
      const selFill = theme.selectionFill ?? "#0f766e24";
      const selStroke = theme.selectionStroke ?? "#0f766e";
      if (sel.kind === "column") {
        const vc = projection.colToVisible[sel.column];
        if (vc !== undefined && vc >= 0) {
          const sx = viewport.colToViewportX(vc);
          if (sx + cellW >= 0 && sx <= contentW) {
            ctx.fillStyle = selFill;
            ctx.fillRect(sx, 0, cellW, contentH);
            ctx.strokeStyle = selStroke;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(sx + 0.5, 0.5, cellW - 1, Math.max(1, contentH - 1));
            drawCalls += 2;
          }
        }
      } else if (sel.kind === "row") {
        const vr = projection.visibleRows.indexOf(sel.origRow);
        if (vr >= 0) {
          const sy = viewport.rowToViewportY(vr);
          if (sy + cellH >= 0 && sy <= contentH) {
            ctx.fillStyle = selFill;
            ctx.fillRect(0, sy, contentW, cellH);
            ctx.strokeStyle = selStroke;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(0.5, sy + 0.5, Math.max(1, contentW - 1), cellH - 1);
            drawCalls += 2;
          }
        }
      } else if (sel.kind === "cell") {
        const vc = projection.colToVisible[sel.column];
        const vr = projection.visibleRows.indexOf(sel.origRow);
        if (vc !== undefined && vc >= 0 && vr >= 0) {
          const sx = viewport.colToViewportX(vc);
          const sy = viewport.rowToViewportY(vr);
          // Subtle row/col crosshair wash strictly bounded to alignment matrix
          ctx.fillStyle = theme.hoverFill ?? "#0f766e0f";
          ctx.fillRect(sx, 0, cellW, contentH);
          ctx.fillRect(0, sy, contentW, cellH);
          if (canRound) {
            const rctx = ctx as unknown as CanvasRenderingContext2D;
            const rad = Math.min(5, cellW / 4, cellH / 4);
            rctx.save();
            rctx.strokeStyle = selStroke;
            rctx.globalAlpha = 0.24;
            rctx.lineWidth = 4.5;
            rctx.beginPath();
            rctx.roundRect(sx + 0.5, sy + 0.5, cellW - 1, cellH - 1, rad + 1);
            rctx.stroke();
            rctx.globalAlpha = 1;
            rctx.lineWidth = 2;
            rctx.beginPath();
            rctx.roundRect(sx + 1, sy + 1, cellW - 2, cellH - 2, rad);
            rctx.stroke();
            rctx.restore();
          } else {
            ctx.strokeStyle = selStroke;
            ctx.lineWidth = 2;
            ctx.strokeRect(sx + 0.75, sy + 0.75, Math.max(1, cellW - 1.5), Math.max(1, cellH - 1.5));
          }
          drawCalls += 4;
        }
      } else if (sel.kind === "insertion-boundary") {
        const b = sel.afterMatchColumn;
        const vc = projection.colToVisible[b === 0 ? 1 : b];
        const bx = vc !== undefined && vc >= 0 ? viewport.colToViewportX(vc) + (b === 0 ? 0 : cellW) : null;
        if (bx !== null && bx >= 0 && bx <= vw) {
          ctx.strokeStyle = theme.insertionStroke ?? "#d97706";
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (sel.origRow !== undefined) {
            const vr = projection.visibleRows.indexOf(sel.origRow);
            if (vr >= 0) {
              const sy = viewport.rowToViewportY(vr);
              ctx.moveTo(bx, sy);
              ctx.lineTo(bx, sy + cellH);
            }
          } else {
            ctx.moveTo(bx, 0);
            ctx.lineTo(bx, contentH || vh);
          }
          ctx.stroke();
          drawCalls++;
        }
      }
    }

    // 3. Keyboard focus ring (only when distinct from active cell selection)
    if (
      state.focusedCell &&
      !(
        sel?.kind === "cell" &&
        sel.origRow === state.focusedCell.origRow &&
        sel.column === state.focusedCell.column
      )
    ) {
      const vc = projection.colToVisible[state.focusedCell.column];
      const vr = projection.visibleRows.indexOf(state.focusedCell.origRow);
      if (vc !== undefined && vc >= 0 && vr >= 0) {
        ctx.strokeStyle = theme.focusStroke ?? "#171717";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(
          viewport.colToViewportX(vc) + 1,
          viewport.rowToViewportY(vr) + 1,
          Math.max(1, cellW - 2),
          Math.max(1, cellH - 2),
        );
        drawCalls++;
      }
    }

    return drawCalls;
  }
}

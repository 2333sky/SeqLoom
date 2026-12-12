import { SeqLoomError } from "../core/errors.ts";
import type { ViewerController } from "./controller.ts";
import { MatrixCanvasRenderer } from "../renderer/matrix-canvas.ts";
import type { OverlayTheme } from "../renderer/overlay-canvas.ts";
import { MonochromeGlyphAtlas } from "../renderer/glyph-atlas.ts";
import { OverlayCanvasRenderer } from "../renderer/overlay-canvas.ts";

const KEY_MOVES: Record<string, readonly [number, number]> = {
  ArrowRight: [0, 1],
  ArrowLeft: [0, -1],
  ArrowDown: [1, 0],
  ArrowUp: [-1, 0],
  PageDown: [15, 0],
  PageUp: [-15, 0],
  Home: [0, -1e5],
  End: [0, 1e5],
};

export function sizeCanvas(c: HTMLCanvasElement, w: number, h: number, dpr: number, setStyle = true): void {
  const physicalWidth = Math.round(w * dpr);
  const physicalHeight = Math.round(h * dpr);
  // Reassigning either dimension clears the canvas and resets the context even
  // when the value is unchanged. Avoid that expensive work on routine updates.
  if (c.width !== physicalWidth) c.width = physicalWidth;
  if (c.height !== physicalHeight) c.height = physicalHeight;
  if (setStyle) {
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
}

/** Some virtual GPU drivers cannot read or encode an accelerated 2D canvas.
 * Switch only when a normal 1-pixel canvas fails and the readback hint works.
 * If neither is readable (for example, privacy restrictions), retain defaults.
 */
export function chooseCanvasContextOptions(doc: Document = document): CanvasRenderingContext2DSettings | undefined {
  const readable = (options?: CanvasRenderingContext2DSettings): boolean => {
    const canvas = doc.createElement("canvas");
    canvas.width = canvas.height = 1;
    try {
      const context = canvas.getContext("2d", options);
      if (!context) return false;
      context.fillStyle = "#ff0000";
      context.fillRect(0, 0, 1, 1);
      const pixel = context.getImageData(0, 0, 1, 1).data;
      return pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 0 && pixel[3] === 255;
    } catch {
      return false;
    } finally {
      canvas.width = canvas.height = 0;
    }
  };
  if (readable()) return undefined;
  const readback = { willReadFrequently: true };
  return readable(readback) ? readback : undefined;
}

const mounted = new WeakSet<ViewerController>();

/** Shared by the standalone matrix and Studio. The owner schedules paints. */
export function createMatrixSurface(
  doc: Document, controller: ViewerController, canvasOptions: CanvasRenderingContext2DSettings | undefined,
  onHover: () => void,
) {
  const vp = controller.viewport;
  if (mounted.has(controller)) throw new SeqLoomError("INVALID_ARGUMENT", "Each matrix needs its own controller");
  const events = new (doc.defaultView?.AbortController ?? AbortController)();
  const signal = events.signal;
  const matrixRenderer = new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, canvasOptions), canvasOptions?.willReadFrequently === true);
  const overlayRenderer = new OverlayCanvasRenderer();
  const stage = doc.createElement("div");
  stage.className = "sl-stage";
  stage.tabIndex = 0;
  stage.setAttribute("role", "grid");
  stage.setAttribute("aria-label", "Multiple Sequence Alignment Matrix");

  const matrixCanvas = doc.createElement("canvas");
  const overlayCanvas = doc.createElement("canvas");
  mounted.add(controller);
  stage.append(matrixCanvas, overlayCanvas);
  const hitAt = (e: MouseEvent) => {
    if (!controller.model || !controller.projection) return null;
    const rect = stage.getBoundingClientRect();
    return vp.pointToCell(e.clientX - rect.left, e.clientY - rect.top, controller.model, controller.projection);
  };

  stage.addEventListener(
    "wheel",
    (e) => {
      if (!controller.model) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = stage.getBoundingClientRect();
        const f = e.deltaY < 0 ? 1.15 : 0.87;
        controller.dispatch({ type: "zoomAt", factor: f, x: e.clientX - rect.left, y: e.clientY - rect.top });
      } else {
        controller.dispatch({ type: "setScroll", x: vp.scrollX + e.deltaX, y: vp.scrollY + e.deltaY });
      }
    },
    { passive: false, signal },
  );

  stage.addEventListener("mousemove", (e) => {
    const hit = hitAt(e);
    if (!controller.model) return;
    controller.setHoveredCell(hit ? { visibleRow: hit.visibleRow, visibleCol: hit.visibleCol } : null);
    onHover();
  }, { signal });

  stage.addEventListener("mouseleave", () => {
    controller.setHoveredCell(null);
    onHover();
  }, { signal });

  stage.addEventListener("click", (e) => {
    const hit = hitAt(e);
    if (!hit) return;
    stage.focus();
    controller.selectFromUser({ kind: "cell", origRow: hit.origRow, column: hit.origCol });
  }, { signal });

  stage.addEventListener("keydown", (e) => {
    if (!controller.model) return;
    if (e.key === "Escape") {
      e.preventDefault();
      controller.selectFromUser(null);
      return;
    }
    const d = KEY_MOVES[e.key];
    if (d) {
      e.preventDefault();
      controller.moveFocus(d[0], d[1]);
    }
  }, { signal });

  return {
    stage,
    resize() {
      for (const canvas of [matrixCanvas, overlayCanvas]) {
        sizeCanvas(canvas, vp.viewportWidth, vp.viewportHeight, vp.dpr, false);
      }
    },
    paint(backgroundColor: string, isDark: boolean) {
      const { model, projection, palette, referenceRow, summary } = controller;
      const ctx = matrixCanvas.getContext("2d", canvasOptions);
      if (ctx && model && projection) {
        matrixRenderer.render(ctx, { model, projection, viewport: vp, palette, referenceRow, summary, backgroundColor, isDark });
      }
    },
    overlay(theme?: OverlayTheme) {
      const ctx = overlayCanvas.getContext("2d", canvasOptions);
      const { projection, selection, focusedCell, hoveredCell } = controller;
      if (ctx && projection) overlayRenderer.render(ctx, vp, projection, { selection, focusedCell, hoveredCell }, theme);
    },
    dispose() {
      mounted.delete(controller);
      events.abort();
      matrixRenderer.dispose();
      matrixCanvas.width = overlayCanvas.width = 0;
      stage.remove();
    },
  };
}

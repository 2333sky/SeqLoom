import type { MinimapBitmap } from "../worker/protocol.ts";
import type { ViewportGeometry } from "./viewport.ts";

export interface MinimapViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Pure geometry helper computing the viewport indicator rectangle on a Minimap canvas.
 */
export function computeMinimapViewportRect(
  viewport: ViewportGeometry,
  canvasWidth: number,
  canvasHeight: number,
): MinimapViewportRect {
  const totalW = Math.max(1, viewport.totalWidth);
  const totalH = Math.max(1, viewport.totalHeight);
  const x = (viewport.scrollX / totalW) * canvasWidth;
  const y = (viewport.scrollY / totalH) * canvasHeight;
  const width = Math.max(4, Math.min(canvasWidth - x, (viewport.viewportWidth / totalW) * canvasWidth));
  const height = Math.max(4, Math.min(canvasHeight - y, (viewport.viewportHeight / totalH) * canvasHeight));
  return { x, y, width, height };
}

/**
 * Converts a pointer coordinate on the Minimap into centered target scroll coordinates.
 */
export function minimapPointToScroll(
  px: number,
  py: number,
  canvasWidth: number,
  canvasHeight: number,
  viewport: ViewportGeometry,
): { scrollX: number; scrollY: number } {
  const fracX = Math.max(0, Math.min(1, px / Math.max(1, canvasWidth)));
  const fracY = Math.max(0, Math.min(1, py / Math.max(1, canvasHeight)));
  const targetX = fracX * viewport.totalWidth - viewport.viewportWidth / 2;
  const targetY = fracY * viewport.totalHeight - viewport.viewportHeight / 2;
  return {
    scrollX: Math.max(0, Math.min(viewport.maxScrollX, targetX)),
    scrollY: Math.max(0, Math.min(viewport.maxScrollY, targetY)),
  };
}

/**
 * Canvas2D Minimap renderer displaying the Worker-downsampled RGBA heatmap + live viewport frame.
 */
export class MinimapCanvasRenderer {
  #bitmapCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  #lastBitmap: MinimapBitmap | null = null;
  readonly #contextOptions: CanvasRenderingContext2DSettings | undefined;

  constructor(contextOptions?: CanvasRenderingContext2DSettings) {
    this.#contextOptions = contextOptions;
  }

  render(
    ctx: CanvasRenderingContext2D,
    bitmap: MinimapBitmap,
    viewport: ViewportGeometry,
    canvasWidth: number,
    canvasHeight: number,
    accentColor = "#0f766e",
  ): void {
    if (this.#lastBitmap !== bitmap) {
      this.#lastBitmap = bitmap;
      if (typeof OffscreenCanvas !== "undefined") {
        this.#bitmapCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      } else if (typeof document !== "undefined") {
        const el = document.createElement("canvas");
        el.width = bitmap.width;
        el.height = bitmap.height;
        this.#bitmapCanvas = el;
      }
      const bctx = this.#bitmapCanvas?.getContext("2d", this.#contextOptions) as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (bctx) {
        const img = bctx.createImageData(bitmap.width, bitmap.height);
        img.data.set(bitmap.rgba);
        bctx.putImageData(img, 0, 0);
      }
    }

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    if (this.#bitmapCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.36;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.#bitmapCanvas, 0, 0, canvasWidth, canvasHeight);
      ctx.restore();
    }

    const rect = computeMinimapViewportRect(viewport, canvasWidth, canvasHeight);
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rect.x + 0.75, rect.y + 0.75, Math.max(4, rect.width - 1.5), Math.max(4, rect.height - 1.5));
  }

  dispose(): void {
    this.#bitmapCanvas = null;
    this.#lastBitmap = null;
  }
}

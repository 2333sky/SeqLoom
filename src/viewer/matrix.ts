import { SeqLoomError } from "../core/errors.ts";
import type { ViewerController } from "./controller.ts";
import { chooseCanvasContextOptions, createMatrixSurface } from "./matrix-surface.ts";

export interface AlignmentMatrixOptions {
  readonly controller: ViewerController;
  readonly ariaLabel?: string;
}

/** Mount one viewport per controller. The host supplies the width and height. */
export function mountAlignmentMatrix(host: HTMLElement, { controller, ariaLabel }: AlignmentMatrixOptions) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  if (!win || controller.isDisposed) throw new SeqLoomError("INVALID_ARGUMENT", "Matrix needs a live document and controller");
  const view = win;
  let frame = 0;
  let dirty = true;
  let disposed = false;
  const surface = createMatrixSurface(doc, controller, chooseCanvasContextOptions(doc), () => schedule(false));
  const { stage } = surface;
  if (ariaLabel) stage.setAttribute("aria-label", ariaLabel);
  stage.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden;cursor:crosshair";
  for (const canvas of Array.from(stage.querySelectorAll("canvas"))) {
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
  }
  host.append(stage);
  const scheme = view.matchMedia("(prefers-color-scheme: dark)");

  function schedule(matrix = true) {
    if (disposed) return;
    dirty ||= matrix;
    if (!frame) frame = view.requestAnimationFrame(paint);
  }

  function paint() {
    frame = 0;
    if (!controller.model || disposed) return;
    if (dirty) {
      const dark = controller.theme === "dark" || (controller.theme === "auto" && scheme.matches);
      surface.paint(dark ? "#1c1c1e" : "#ffffff", dark);
      dirty = false;
    }
    surface.overlay();
  }

  function resize() {
    if (disposed) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height) return;
    const dpr = view.devicePixelRatio || 1;
    const vp = controller.viewport;
    if (vp.viewportWidth !== width || vp.viewportHeight !== height || vp.dpr !== dpr) {
      controller.setContainerSize(width, width, height, dpr);
    }
    surface.resize();
    schedule();
  }

  const unsubscribe = controller.subscribe(event => {
    if (event.type === "disposed") dispose();
    else if (event.type === "selection.changed") schedule(false);
    else if (event.type === "model.ready" || event.type === "view.changed") schedule();
  });
  const observer = new view.ResizeObserver(resize);
  observer.observe(stage);
  view.addEventListener("resize", resize);
  scheme.addEventListener("change", resize);
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    observer.disconnect();
    view.removeEventListener("resize", resize);
    scheme.removeEventListener("change", resize);
    if (frame) view.cancelAnimationFrame(frame);
    controller.setHoveredCell(null);
    surface.dispose();
  }
  resize();
  return { element: stage, resize, dispose };
}

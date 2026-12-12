import { nameControls } from "./names.ts";
import type { ViewerController } from "./controller.ts";
import { GUTTER_W, RULER_H, CANVAS_DARK, CANVAS_LIGHT, drawAxes, activeBands } from "./axes.ts";
import { sizeCanvas, chooseCanvasContextOptions } from "./matrix-surface.ts";
import { TracksCanvasRenderer } from "../renderer/tracks-canvas.ts";
import { MinimapCanvasRenderer, minimapPointToScroll } from "../renderer/minimap-canvas.ts";

type Panel = "ruler" | "rows" | "tracks" | "minimap";
interface PanelOptions {
  controller: ViewerController;
  trackIds?: readonly string[];
  locale?: "zh" | "en";
  nameWidth?: number;
}

function panel(kind: Panel) {
  return (host: HTMLElement, { controller: c, trackIds, locale, nameWidth }: PanelOptions) => {
    if (c.isDisposed) throw Error("Controller disposed");
    const doc = host.ownerDocument;
    const view = doc.defaultView!;
    const canvas = doc.createElement("canvas");
    const options = chooseCanvasContextOptions(doc);
    const ctx = canvas.getContext("2d", options);
    if (!ctx) throw Error("Canvas unavailable");
    const tracks = kind === "tracks" ? new TracksCanvasRenderer() : null;
    const mini = kind === "minimap" ? new MinimapCanvasRenderer(options) : null;
    const vp = c.viewport;
    const wrapper = kind === "rows" ? doc.createElement("div") : null;
    if (wrapper) {
      wrapper.style.cssText = "position:relative;width:fit-content;line-height:0";
      wrapper.append(canvas);
      host.append(wrapper);
    } else host.append(canvas);
    let frame = 0;
    const paint = () => {
      frame = 0;
      const { model, projection, palette, summary, logoMode } = c;
      if (!model || !projection) return;
      const isDark =
        c.theme === "dark" || (c.theme === "auto" && view.matchMedia("(prefers-color-scheme: dark)").matches);
      const colors = isDark ? CANVAS_DARK : CANVAS_LIGHT;
      const bands = tracks ? activeBands(c).filter((band) => !trackIds || trackIds.includes(band.id)) : [];
      const height = tracks
        ? bands.reduce((h, b) => h + b.height, 0)
        : mini
          ? 50
          : kind === "rows"
            ? vp.viewportHeight
            : RULER_H;
      sizeCanvas(canvas, names?.width ?? vp.viewportWidth, height, vp.dpr);
      if (tracks && height)
        tracks.render(ctx, {
          model,
          projection,
          viewport: vp,
          bands,
          palette,
          summary,
          logoMode,
          isDark,
          backgroundColor: colors[1],
          borderColor: colors[5],
          accentColor: colors[6],
        });
      if (mini && c.minimap) mini.render(ctx, c.minimap, vp, canvas.width, canvas.height, colors[6]);
      if (!tracks && !mini) drawAxes(c, colors, kind === "rows" ? ctx : null, kind === "ruler" ? ctx : null);
    };
    const names = wrapper ? nameControls(canvas, wrapper, c, locale === "zh", paint) : null;
    names?.resize(nameWidth ?? GUTTER_W);
    canvas.onclick = (event) => {
      if (!c.model || !c.projection) return;
      const x = event.offsetX,
        y = event.offsetY;
      if (mini) {
        const pos = minimapPointToScroll(x, y, canvas.clientWidth, canvas.clientHeight, vp);
        c.dispatch({ type: "setScroll", x: pos.scrollX, y: pos.scrollY });
      } else if (kind === "rows") {
        const origRow = c.projection.visibleRows[Math.floor((y + vp.scrollY) / vp.cellHeight)];
        if (origRow !== undefined) c.selectFromUser({ kind: "row", origRow });
      } else {
        const hit = vp.pointToCell(x, 0, c.model, c.projection);
        if (hit) c.selectFromUser({ kind: "column", column: hit.origCol });
      }
    };
    const off = c.subscribe((event) => {
      if (event.type === "disposed") return dispose();
      if (event.type === "model.ready") tracks?.dispose();
      if (!frame) frame = view.requestAnimationFrame(paint);
    });
    function dispose() {
      off();
      if (frame) view.cancelAnimationFrame(frame);
      canvas.onclick = null;
      tracks?.dispose();
      mini?.dispose();
      names?.dispose();
      wrapper?.remove();
      canvas.remove();
    }
    paint();
    return { dispose, element: canvas, names };
  };
}
export const mountColumnRuler = panel("ruler");
export const mountSequenceList = panel("rows");
export const mountTracks = panel("tracks");
export const mountMinimap = panel("minimap");

import type { ViewerController } from "./controller.ts";
import { GUTTER_W } from "./axes.ts";

export function nameControls(
  canvas: HTMLCanvasElement,
  container: HTMLElement,
  c: ViewerController,
  zh: boolean,
  standalone?: () => void,
) {
  const doc = canvas.ownerDocument;
  const bar = doc.createElement("div");
  bar.className = "sl-name-resize";
  bar.tabIndex = 0;
  bar.role = "separator";
  bar.setAttribute("aria-orientation", "vertical");
  bar.setAttribute("aria-valuemin", "96");
  bar.setAttribute("aria-valuemax", "1200");
  bar.title = zh ? "拖动调整名称列宽度，双击重置" : "Drag to resize names, double-click to reset";
  bar.setAttribute("aria-label", bar.title);
  bar.style.cssText =
    "position:absolute;top:0;bottom:0;width:8px;cursor:col-resize;touch-action:none;z-index:2;background:linear-gradient(90deg,transparent 3px,var(--sl-border,#bbb) 3px 4px,transparent 4px)";
  const grip = doc.createElement("i");
  grip.style.cssText =
    "position:absolute;left:2px;top:45%;width:3px;height:32px;border-radius:3px;background:var(--sl-muted,#777);opacity:.5";
  bar.append(grip);
  if (!standalone) {
    bar.style.bottom = "30px";
    bar.style.top = "24px";
  }
  container.append(bar);
  let width = GUTTER_W;
  function resize(value: number) {
    if (!Number.isFinite(value)) throw Error("Invalid width");
    width = Math.min(1200, Math.max(96, Math.round(value)));
    container.style.setProperty("--sl-names", width + "px");
    bar.style.left = standalone ? "calc(var(--sl-names) - 5px)" : "calc(min(var(--sl-names), 70%) - 4px)";
    standalone?.();
    bar.setAttribute("aria-valuenow", String(width));
  }
  if (!standalone) resize(width);
  bar.onpointerdown = (e) => {
    if (!e.button) bar.setPointerCapture(e.pointerId);
  };
  bar.onpointermove = (e) => {
    if (bar.hasPointerCapture(e.pointerId)) resize(e.clientX - container.getBoundingClientRect().left);
  };
  bar.ondblclick = () => resize(GUTTER_W);
  bar.onkeydown = (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      resize(canvas.clientWidth + (e.key === "ArrowRight" ? 16 : -16));
    }
  };
  const hint = zh ? "右键复制完整序列名称" : "Right-click to copy full sequence name";
  canvas.title = hint;
  function nameAt(y: number) {
    const row = c.projection?.visibleRows[Math.floor((c.viewport.scrollY + y) / c.viewport.cellHeight)];
    return row === undefined ? undefined : c.model?.rows[row].name;
  }
  canvas.onmousemove = (e) => {
    canvas.title = [nameAt(e.offsetY), hint].filter(Boolean).join("\n");
  };
  canvas.oncontextmenu = async (e) => {
    const name = nameAt(e.offsetY);
    if (!name) return;
    e.preventDefault();

    try {
      await doc.defaultView!.navigator.clipboard.writeText(name);
      const note = doc.createElement("output");
      note.style.cssText =
        "position:absolute;left:8px;bottom:8px;line-height:1.4;background:#222;color:white;padding:5px 10px;border-radius:6px;pointer-events:none";
      note.textContent = zh ? "名称已复制" : "Name copied";
      container.append(note);
      setTimeout(() => note.remove(), 1300);
    } catch {
      doc.defaultView?.prompt(hint, name);
    }
  };
  const off = c.subscribe((event) => {
    if (event.type === "disposed") dispose();
  });
  function dispose() {
    off();
    bar.remove();
    canvas.onmousemove = null;
    canvas.oncontextmenu = null;
    canvas.title = "";
    container.style.removeProperty("--sl-names");
  }
  return {
    get width() {
      return width;
    },
    resize,
    dispose,
  };
}

export function mountNameControls(
  viewer: { root: HTMLElement; controller: ViewerController },
  locale: "zh" | "en" = "en",
) {
  const { root, controller } = viewer;
  const center = root.querySelector<HTMLElement>(".sl-center");
  const canvas = center?.querySelector<HTMLCanvasElement>(".sl-matrix .sl-gutter canvas");
  if (!canvas || controller.isDisposed || center!.querySelector(".sl-name-resize"))
    throw Error("Expected a live viewer without name controls");
  return nameControls(canvas, center!, controller, locale === "zh");
}

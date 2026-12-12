import { mountColumnFilter, parseColumnRanges } from "./column-filter.ts";
import { logoLetterColor, resolveCellColor, type PaletteName } from "../core/palettes.ts";
import type { RowSortMode } from "../core/projection.ts";
import { projectTrack } from "../core/tracks.ts";
import { SeqLoomError } from "../core/errors.ts";
import { DEFAULT_EXPORT_LIMITS, type FigureSpec } from "../export/figure-spec.ts";
import { injectPngPhysChunk } from "../export/png.ts";
import type { SvgExportResult } from "../export/svg.ts";
import { MatrixCanvasRenderer, mixTileHex } from "../renderer/matrix-canvas.ts";
import { MonochromeGlyphAtlas } from "../renderer/glyph-atlas.ts";
import { MinimapCanvasRenderer, minimapPointToScroll } from "../renderer/minimap-canvas.ts";
import { OverlayCanvasRenderer } from "../renderer/overlay-canvas.ts";
import { TracksCanvasRenderer, type TrackBandRenderSpec } from "../renderer/tracks-canvas.ts";
import type { WorkerPortLike } from "../worker/protocol.ts";
import { ViewerController } from "./controller.ts";
import { resolveI18n, type I18nDictionary } from "./i18n.ts";
import {
  resolvePresentationForWidth,
  type CreateViewerOptions,
  type PresentationMode,
  type StateRestoreReport,
  type ThemeMode,
  type ThemeTokens,
  type ViewStateV1,
  type ViewerAction,
  type ViewerFeatures,
  type ViewerListener,
} from "./types.ts";

export interface SeqLoomViewerInstance {
  readonly controller: ViewerController;
  readonly root: HTMLElement;
  dispatch(action: ViewerAction): void | Promise<unknown>;
  subscribe(listener: ViewerListener): () => void;
  setThemeTokens(tokens: ThemeTokens): void;
  exportState(): ViewStateV1;
  restoreState(snapshot: ViewStateV1): StateRestoreReport;
  exportSvg(overrides?: Partial<FigureSpec>): SvgExportResult;
  exportPngBlob(dpi?: 300 | 600 | 1200, overrides?: Partial<FigureSpec>): Promise<Blob>;
  dispose(): void;
}

const GUTTER_W = 180;
const RULER_H = 28;
const SANS = '-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue","Liberation Sans","PingFang SC","Noto Sans CJK SC",sans-serif';
const MONO = 'ui-monospace,"SF Mono","Liberation Mono","DejaVu Sans Mono",monospace';

const PALETTES =
  "Clustal,ClustalX,Taylor,Zappo,Hydrophobicity,Charge,Polarity,Conservation,Identity,BLOSUM62,Monochrome".split(",");

const TRACK_IDS = ["logo", "conservation", "coverage", "insertion"] as const;

const SORTS: readonly [RowSortMode, string][] = [
  ["original", "Original order"],
  ["identity-desc", "Identity (high first)"],
  ["coverage-desc", "Coverage (high first)"],
  ["name-asc", "Name (A to Z)"],
];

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

// Crisp integer-grid 16x16 linear SVG icons (zero external assets)
const TRAY = "M3 11v2h10v-2M8 3v6";
const BOX = "M2 3h12v10H2Z";
const I_OPEN = `${TRAY}M5 6l3-3 3 3`;
const I_MINUS = "M4 8h8";
const I_PLUS = "M8 4v8M4 8h8";
const I_MOON = "M12 10A5 5 0 1 1 6 4a4 4 0 0 0 6 6Z";
const I_SUN = "M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5";
const I_PANELL = `${BOX}M6 3v10`;
const I_PANELR = `${BOX}M10 3v10`;
const I_DL = `${TRAY}M5 7l3 3 3-3`;
const I_FIND = "M7 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM13 13l-3-3";
const CHEV_BG = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%238e8e93' stroke-width='1.5'/%3E%3C/svg%3E")`;

function icon(d: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  const p = document.createElementNS(ns, "path");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", d);
  s.append(p);
  return s;
}

// Canvas2D palette tuples: [bg, trackBg, text, muted, tick, border, accent, wash, selFill, hoverFill, rowHover, ins]
const mkCanvas = (bg: string, text: string, muted: string, border: string, acc: string, ins: string, dark: boolean): readonly string[] => [
  bg, bg, text, muted, dark ? "rgba(235,235,245,0.22)" : "rgba(60,60,67,0.22)", border,
  acc, `${acc}${dark ? "28" : "18"}`, `${acc}${dark ? "38" : "24"}`, `${acc}${dark ? "14" : "0b"}`, dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.035)", ins,
];
const CANVAS_LIGHT = mkCanvas("#ffffff", "#1d1d1f", "#515155", "rgba(60,60,67,0.07)", "#007aff", "#ff9500", false);
const CANVAS_DARK = mkCanvas("#1c1c1e", "#f5f5f7", "#98989f", "rgba(255,255,255,0.06)", "#0a84ff", "#ff9f0a", true);
type CanvasColors = readonly string[];

const VIEWER_STYLES =
  `:host,.sl-root{--sl-bg:#fff;--sl-surface:#f2f2f7;--sl-text:#1d1d1f;--sl-muted:#515155;--sl-border:rgba(60,60,67,.1);--sl-accent:#007aff;--af:#0071ec;--at:#0062ce;--c:#fff;--f:rgba(120,120,128,.1);--fh:rgba(120,120,128,.16);--sw:#d8d8de;--g:rgba(246,246,249,.78);--sh:0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(0,0,0,.035);--sc:0 .5px 1px rgba(0,0,0,.05),0 2px 8px rgba(0,0,0,.025);--e:cubic-bezier(.32,.72,0,1);--sl-font-sans:${SANS};--sl-font-mono:${MONO};color-scheme:light;display:flex;flex-direction:column;width:100%;height:100%;background:var(--sl-surface);color:var(--sl-text);font:13px/1.45 var(--sl-font-sans);font-variant-numeric:tabular-nums;overflow:hidden;user-select:none}` +
  `.sl-root[data-theme=dark]{color-scheme:dark;--sl-bg:#1c1c1e;--sl-surface:#141416;--sl-text:#f5f5f7;--sl-muted:#98989f;--sl-border:rgba(255,255,255,.08);--sl-accent:#0a84ff;--af:#0974df;--at:#4da3ff;--c:#242426;--f:rgba(120,120,128,.22);--fh:rgba(120,120,128,.32);--sw:#39393d;--g:rgba(28,28,30,.78);--sh:0 4px 20px rgba(0,0,0,.35);--sc:0 2px 10px rgba(0,0,0,.22)}` +
  `.sl-root *{box-sizing:border-box}.sl-root [hidden]{display:none!important}.sl-root svg{width:14px;height:14px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}.sl-seg svg,.sl-search svg,.sl-export svg{width:13px;height:13px}` +
  `.sl-col{display:flex;flex-direction:column}.sl-row{display:flex;align-items:center}.sl-bb{border-bottom:1px solid var(--sl-border)}.sl-mono,.sl-ins>code{font-family:var(--sl-font-mono)}.sl-cut{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sl-muted{color:var(--sl-muted);font-size:11.5px}` +
  `.sl-toolbar{gap:10px;min-height:52px;padding:0 16px;flex-wrap:wrap;background:var(--g);backdrop-filter:blur(20px) saturate(180%);border-bottom:1px solid var(--sl-border)}` +
  `.sl-brand{gap:8px;font:600 15px/1 var(--sl-font-sans)}` +
  `.sl-meta,.sl-tag{border-radius:999px;font-weight:600;flex-shrink:0}.sl-meta{padding:3px 9px;background:var(--f);color:var(--sl-muted);font-size:11.5px;font-weight:500}.sl-spacer{flex:1}` +
  `.sl-btn,.sl-root select,.sl-root input[type=text]{height:30px;background:var(--f);color:var(--sl-text);border:0;border-radius:8px;font:inherit;font-size:12.5px;font-weight:500;transition:background .15s}` +
  `.sl-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 12px;cursor:pointer;white-space:nowrap}.sl-btn:hover{background:var(--fh)}` +
  `.sl-btn:focus-visible,.sl-root select:focus-visible,.sl-root input:focus-visible,.sl-stage:focus-visible{outline:0;box-shadow:0 0 0 3px rgba(0,122,255,.3)}` +
  `.sl-icon,.sl-toggle{background:0;color:var(--sl-muted)}.sl-icon{width:30px;padding:0}.sl-icon:hover,.sl-toggle[data-active=true]{background:var(--f);color:var(--sl-text)}` +
  `.sl-primary{border-radius:999px;padding:0 14px;background:var(--af);color:#fff}` +
  `.sl-seg{height:30px;padding:2px;border-radius:9px;background:var(--f);gap:2px}.sl-seg .sl-btn{height:26px;border-radius:7px;background:0}` +
  `.sl-zoom{min-width:48px;padding:0 8px;background:var(--c)!important;font-size:12px}` +
  `.sl-root select,.sl-root input[type=text]{padding:0 10px;font-weight:400}.sl-root select{cursor:pointer;appearance:none;padding-right:28px;background:var(--f) ${CHEV_BG} no-repeat right 10px center/10px 6px}` +
  `.sl-search{position:relative}.sl-search svg{position:absolute;left:9px;color:var(--sl-muted);pointer-events:none}.sl-root .sl-search input{width:100%;padding-left:29px}` +
  `.sl-body,.sl-matrix{flex:1;min-height:0;display:flex;position:relative;overflow:hidden}` +
  `.sl-sidebar,.sl-inspector{flex-shrink:0;padding:10px 12px 12px;overflow-y:auto;gap:10px}.sl-sidebar{width:236px}.sl-inspector{width:280px;user-select:text}` +
  `.sl-card{background:var(--c);border-radius:12px;padding:12px;box-shadow:var(--sc)}` +
  `.sl-column-filter .sl-row{gap:4px;flex-wrap:wrap}.sl-column-filter output{margin-left:auto}` +
  `.sl-sidebar section{gap:10px}.sl-sidebar h3,.sl-stitle{margin:0;font-size:12px;font-weight:600;letter-spacing:-.01em}.sl-sidebar .sl-col{gap:4px}.sl-sidebar label{font-size:11.5px;font-weight:500;color:var(--sl-muted)}.sl-sidebar select,.sl-sidebar input[type=text]{width:100%}` +
  `.sl-check{justify-content:space-between;gap:8px;height:28px;padding:0 2px;cursor:pointer;font-size:12.5px!important;font-weight:400!important;color:var(--sl-text)!important}` +
  `.sl-check input{appearance:none;position:relative;width:32px;height:18px;margin:0;border-radius:999px;background:var(--sw);cursor:pointer;flex-shrink:0;transition:background .22s var(--e)}` +
  `.sl-check input::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:transform .22s var(--e)}` +
  `.sl-check input:checked{background:var(--af)}.sl-check input:checked::after{transform:translateX(14px)}` +
  `.sl-export{margin-top:auto}.sl-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}` +
  `.sl-center{flex:1;min-width:0;position:relative;overflow:hidden;margin:10px 0 12px;border-radius:14px;background:var(--sl-bg);box-shadow:var(--sh);border:.5px solid var(--sl-border)}` +
  `.sl-minimap{height:24px;padding:5px 12px}.sl-minimap canvas{width:100%;height:14px;cursor:pointer}` +
  `.sl-tracks,.sl-ruler{display:flex}.sl-ruler{height:${RULER_H}px}.sl-gutter{width:${GUTTER_W}px;flex-shrink:0}` +
  `.sl-tracks .sl-gutter>div{justify-content:flex-end;padding:0 14px 0 8px;font-size:11.5px;color:var(--sl-muted)}.sl-ruler .sl-gutter{padding:0 14px;font-size:11.5px;font-weight:600;color:var(--sl-muted)}` +
  `.sl-tracks>div:last-child,.sl-ruler>div:last-child,.sl-stage{flex:1;min-width:0;overflow:hidden}.sl-tracks canvas{cursor:pointer}.sl-matrix .sl-gutter{overflow:hidden;position:relative}.sl-stage{position:relative;outline:0;cursor:crosshair}` +
  `.sl-stage canvas{position:absolute;inset:0;width:100%;height:100%}.sl-stage canvas:nth-child(2){pointer-events:none}` +
  `.sl-empty{position:absolute;inset:0;align-items:center;justify-content:center;gap:6px;padding:24px;text-align:center;background:var(--sl-bg)}.sl-empty strong{font-size:15px;color:var(--sl-text)}` +
  `.sl-status{height:30px;flex-shrink:0;justify-content:space-between;gap:12px;padding:0 14px;border-top:1px solid var(--sl-border);background:var(--sl-bg)}.sl-status>span:last-child{flex-shrink:0}` +
  `` +
  `.sl-head,.sl-ins,.sl-ann,.sl-mhead{justify-content:space-between;gap:8px}.sl-inspector p{margin:4px 0 0}` +
  `.sl-spec{gap:12px}.sl-swatch{background:var(--f);width:46px;height:46px;flex-shrink:0;justify-content:center;border-radius:12px;font:700 22px/1 var(--sl-font-sans);letter-spacing:-.02em}.sl-spec>div:last-child{min-width:0;flex:1;gap:2px}.sl-spec strong{font-size:13.5px}` +
  `.sl-mrow{gap:5px}.sl-mhead,.sl-ann{font-size:12px}` +
  `.sl-bar{height:4px;border-radius:999px;background:var(--f);overflow:hidden}.sl-bar>i{display:block;height:100%;border-radius:999px;background:var(--sl-accent)}` +
  `.sl-legend{gap:10px;flex-wrap:wrap}.sl-leg{gap:5px;font-size:11.5px;color:var(--sl-muted)}.sl-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}` +
  `.sl-ann{padding:5px 0}` +
  `.sl-tag{padding:2px 8px;font-size:11px}` +
  `.sl-ins{padding:4px 0;font-size:11.5px}.sl-ins>span:first-child{color:var(--sl-muted);min-width:0}.sl-ins>code{flex-shrink:0;font-size:11px;font-weight:600;color:var(--at)}` +
  `@media(prefers-reduced-motion:reduce){.sl-root *{transition:none!important}}` +
  `[data-presentation=compact] .sl-body{flex-direction:column}[data-presentation=compact] .sl-center{margin:8px}[data-presentation=compact] .sl-sidebar,[data-presentation=compact] .sl-status>span:last-child,[data-presentation=embedded] .sl-sidebar{display:none}[data-presentation=embedded] .sl-center{margin-left:10px}[data-presentation=compact] .sl-inspector{width:100%;max-height:240px;padding-top:0}` +
  `.sl-error-banner{background:#fee2e2;color:#991b1b;padding:7px 16px;font-size:12px}`;

const TOKEN_PAIRS = "bg,surface,text,muted,border,accent,fontMono:font-mono,fontSans:font-sans".split(",");

function applyThemeTokens(node: HTMLElement, tokens?: ThemeTokens): void {
  if (!tokens) return;
  for (const entry of TOKEN_PAIRS) {
    const [k, css] = entry.split(":");
    const v = tokens[k as keyof ThemeTokens];
    if (v) node.style.setProperty(`--sl-${css ?? k}`, v);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function mkBtn(
  cls: string,
  ic: string | null,
  label: string | null,
  title: string | null,
  onClick: () => void,
): HTMLButtonElement {
  const b = el("button", cls);
  b.type = "button";
  if (title) {
    b.title = title;
    if (!label) b.setAttribute("aria-label", title);
  }
  if (ic) b.append(icon(ic));
  if (label) b.append(label);
  b.addEventListener("click", onClick);
  return b;
}

function mkField(label: string, control: HTMLElement): HTMLDivElement {
  const f = el("div", "sl-col");
  f.append(el("label", "", label), control);
  return f;
}

function sizeCanvas(c: HTMLCanvasElement, w: number, h: number, dpr: number, setStyle = true): void {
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
function chooseCanvasContextOptions(): CanvasRenderingContext2DSettings | undefined {
  const readable = (options?: CanvasRenderingContext2DSettings): boolean => {
    const canvas = document.createElement("canvas");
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

function fillSelect(sel: HTMLSelectElement, entries: readonly (readonly [string, string])[]): void {
  sel.textContent = "";
  for (const [v, l] of entries) {
    const o = el("option", "", l);
    o.value = v;
    sel.append(o);
  }
}

/**
 * Mounts an interactive, framework-agnostic SeqLoom Viewer into `container`.
 * Supports Studio 3-column, Embedded, Compact, and Auto layouts on a single Controller.
 */
export function createViewer(
  container: HTMLElement,
  options: CreateViewerOptions = {},
): SeqLoomViewerInstance {
  const dict: I18nDictionary = resolveI18n(options.locale ?? "en", options.i18n);
  const isZh = options.locale === "zh";
  const features: Required<ViewerFeatures> = {
    filePicker: options.features?.filePicker ?? true,
    sidebar: options.features?.sidebar ?? true,
    inspector: options.features?.inspector ?? true,
    export: options.features?.export ?? true,
    minimap: options.features?.minimap ?? true,
    tracks: options.features?.tracks ?? true,
  };

  let workerPort: WorkerPortLike | null = null;
  let ownsWorker = true;
  let workerBlobUrl: string | null = null;

  if (options.worker === "none") {
    workerPort = null;
  } else if (typeof options.worker === "function") {
    workerPort = options.worker();
  } else if (options.worker !== undefined) {
    workerPort = options.worker;
    ownsWorker = false;
  } else if (typeof Worker !== "undefined") {
    const embeddedSrc = (globalThis as unknown as { __SEQLOOM_WORKER_SRC__?: string }).__SEQLOOM_WORKER_SRC__;
    if (typeof embeddedSrc === "string" && embeddedSrc.length > 0 && typeof Blob !== "undefined") {
      try {
        workerBlobUrl = URL.createObjectURL(new Blob([embeddedSrc], { type: "text/javascript" }));
        workerPort = new Worker(workerBlobUrl) as unknown as WorkerPortLike;
      } catch {
        if (workerBlobUrl) URL.revokeObjectURL(workerBlobUrl);
        workerBlobUrl = null;
        workerPort = null;
      }
    } else {
      try {
        workerPort = new Worker(new URL("../worker/entry.js", import.meta.url), {
          type: "module",
        }) as unknown as WorkerPortLike;
      } catch {
        workerPort = null;
      }
    }
  }

  const controller = new ViewerController({
    workerPort,
    ownsWorker,
    presentation: options.presentation ?? "auto",
    theme: options.theme ?? "light",
    palette: options.palette ?? "clustal",
    logoMode: options.logoMode ?? "occupancy-weighted",
    dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
  });

  const vp = controller.viewport;
  const disp = (a: ViewerAction) => controller.dispatch(a);
  const canvasOptions = chooseCanvasContextOptions();
  const context2d = (canvas: HTMLCanvasElement) => canvas.getContext("2d", canvasOptions);
  const matrixRenderer = new MatrixCanvasRenderer(new MonochromeGlyphAtlas(undefined, canvasOptions), canvasOptions?.willReadFrequently === true);
  const overlayRenderer = new OverlayCanvasRenderer();
  const tracksRenderer = new TracksCanvasRenderer();
  const minimapRenderer = new MinimapCanvasRenderer(canvasOptions);

  const styleEl = el("style", "", VIEWER_STYLES);
  const root = el("div", "sl-root");
  root.setAttribute("lang", isZh ? "zh-Hans" : "en");
  applyThemeTokens(root, options.themeTokens);

  const errorBanner = el("div", "sl-error-banner");
  errorBanner.hidden = true;

  // Toolbar
  const toolbar = el("div", "sl-row sl-toolbar");
  const brand = el("span", "sl-row sl-brand");
  brand.append(dict.title);
  const statsBadge = el("span", "sl-meta", dict.noAlignment);
  toolbar.append(brand, statsBadge);

  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".a3m,.fasta,.fa,.afa,.aln,.clustal,.sto,.stockholm,.gz";
  fileInput.hidden = true;
  if (features.filePicker) {
    toolbar.append(mkBtn("sl-btn sl-primary", I_OPEN, dict.importFile, null, () => fileInput.click()), fileInput);
  }

  const paletteSelect = el("select");
  paletteSelect.setAttribute("aria-label", dict.palette);
  fillSelect(paletteSelect, PALETTES.map((l) => [l.toLowerCase(), l] as const));
  paletteSelect.value = controller.palette;
  paletteSelect.addEventListener("change", () => disp({ type: "setPalette", palette: paletteSelect.value as PaletteName }));
  toolbar.append(paletteSelect);

  let defaultCellW = 14;
  let defaultCellH = 18;
  const zoomSeg = el("div", "sl-row sl-seg");
  const resetZoomBtn = mkBtn("sl-btn sl-zoom", null, "100%", dict.resetZoom, () => {
    disp({ type: "setZoom", cellWidth: defaultCellW, cellHeight: defaultCellH });
  });
  const updateZoom = (): void => {
    resetZoomBtn.textContent = `${Math.round((vp.cellWidth / defaultCellW) * 100)}%`;
  };
  const zoomBy = (fx: number, fy: number): void => {
    vp.zoomAt(fx, fy, vp.viewportWidth / 2, vp.viewportHeight / 2);
    updateZoom();
    syncCanvasSizes();
    scheduleRender();
  };
  zoomSeg.append(
    mkBtn("sl-btn sl-icon", I_MINUS, null, dict.zoomOut, () => zoomBy(0.78, 0.85)),
    resetZoomBtn,
    mkBtn("sl-btn sl-icon", I_PLUS, null, dict.zoomIn, () => zoomBy(1.28, 1.18)),
  );
  toolbar.append(zoomSeg, el("span", "sl-spacer"));

  const themeBtn = mkBtn("sl-btn sl-icon", I_MOON, null, dict.theme, () => {
    disp({ type: "setTheme", theme: resolveTheme() === "dark" ? "light" : "dark" });
  });
  toolbar.append(themeBtn);

  let sidebarCollapsed = !features.sidebar;
  let inspectorCollapsed = !features.inspector;
  const toggleSidebarBtn = mkBtn("sl-btn sl-toggle", I_PANELL, dict.controls, null, () => {
    sidebarCollapsed = !sidebarCollapsed;
    syncChrome();
  });
  const toggleInspectorBtn = mkBtn("sl-btn sl-toggle", I_PANELR, dict.inspector, null, () => {
    inspectorCollapsed = !inspectorCollapsed;
    syncChrome();
  });
  if (features.sidebar) toolbar.append(toggleSidebarBtn);
  if (features.inspector) toolbar.append(toggleInspectorBtn);

  // Body: macOS grouped rails + elevated content stage
  const body = el("div", "sl-body");
  const sidebar = el("aside", "sl-col sl-sidebar");
  const filterSec = el("section", "sl-col sl-card");

  const searchWrap = el("div", "sl-row sl-search");
  const searchInput = el("input");
  searchInput.type = "text";
  searchInput.placeholder = dict.searchPlaceholder;
  searchInput.addEventListener("input", () => {
    disp({ type: "setFilter", filter: { ...controller.filter, nameQuery: searchInput.value.trim() || undefined } });
  });
  searchWrap.append(icon(I_FIND), searchInput);

  const sortSelect = el("select");
  fillSelect(sortSelect, SORTS);
  sortSelect.addEventListener("change", () => disp({ type: "setSort", sort: sortSelect.value as RowSortMode }));

  const refSelect = el("select");
  refSelect.addEventListener("change", () => {
    if (refSelect.value) disp({ type: "setReference", rowId: refSelect.value });
  });
  filterSec.append(
    mkField(dict.rowsLabel, searchWrap),
    mkField(dict.sort, sortSelect),
    mkField(dict.reference, refSelect),
  );

  const columnFilter = mountColumnFilter(filterSec, { controller, locale: options.locale });

  const trackLabels: Record<string, string> = {
    logo: isZh ? "序列 Logo" : "Sequence Logo",
    conservation: dict.conservation,
    coverage: dict.coverage,
    insertion: dict.insertions,
  };
  const trackLabel = (id: string): string => trackLabels[id] ?? id;

  const tracksSec = el("section", "sl-col sl-card");
  tracksSec.append(el("h3", "", dict.tracks));
  const builtInChecks = new Map<string, HTMLInputElement>();
  for (const tid of TRACK_IDS) {
    const row = el("label", "sl-row sl-check");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = controller.builtInTracks.includes(tid);
    cb.addEventListener("change", () => disp({ type: "track.setBuiltIn", id: tid, visible: cb.checked }));
    builtInChecks.set(tid, cb);
    row.append(el("span", "sl-cut", trackLabel(tid)), cb);
    tracksSec.append(row);
  }
  sidebar.append(filterSec, tracksSec);

  if (features.export) {
    const expSec = el("section", "sl-col sl-card sl-export");
    expSec.append(el("h3", "", isZh ? "导出图像" : "Export figure"));
    const dpiSelect = el("select");
    dpiSelect.setAttribute("aria-label", "PNG DPI");
    fillSelect(dpiSelect, [["300", "300 DPI"], ["600", "600 DPI"], ["1200", "1200 DPI"]]);
    const figureTheme = el("select");
    figureTheme.setAttribute("aria-label", isZh ? "图像背景" : "Figure background");
    fillSelect(figureTheme, [["publication-light", isZh ? "白色" : "White"], ["transparent", isZh ? "透明" : "Transparent"], ["dark", isZh ? "深色" : "Dark"]]);
    const widthInput = el("input");
    widthInput.type = "text"; widthInput.inputMode = "decimal"; widthInput.placeholder = "85";
    widthInput.setAttribute("aria-label", isZh ? "图像宽度 (mm)" : "Figure width (mm)");
    const rowsInput = el("input");
    rowsInput.type = "text"; rowsInput.placeholder = "r0,r1";
    rowsInput.setAttribute("aria-label", isZh ? "导出行 ID" : "Export row IDs");
    const columnsInput = el("input");
    columnsInput.type = "text"; columnsInput.placeholder = "1-20,35-40";
    columnsInput.setAttribute("aria-label", isZh ? "导出匹配列" : "Export match columns");
    const selectionInput = el("input");
    selectionInput.type = "checkbox";
    const selectionLabel = el("label", "sl-row sl-check");
    selectionLabel.append(el("span", "", isZh ? "导出当前选择" : "Export current selection"), selectionInput);
    const figureOptions = (): Partial<FigureSpec> => {
      let options: Partial<FigureSpec> = { theme: figureTheme.value as FigureSpec["theme"] };
      const width = widthInput.value.trim();
      if (width) {
        const widthMm = Number(width);
        if (!Number.isFinite(widthMm) || widthMm <= 0) throw new SeqLoomError("INVALID_ARGUMENT", "Figure width must be a positive number");
        options = { ...options, layout: { widthMm } };
      }
      const rows = rowsInput.value.trim();
      if (selectionInput.checked && (rows || columnsInput.value.trim())) throw new SeqLoomError("INVALID_ARGUMENT", "Clear explicit row and column fields when exporting the selection");
      if (selectionInput.checked) options = { ...options, ...controller.selectionFigureOptions() };
      if (rows) options = { ...options, rows: { mode: "ids", ids: rows.split(/[\s,]+/).filter(Boolean) } };
      const columns = columnsInput.value.trim();
      if (columns) {
        const ranges = parseColumnRanges(columns, controller.model!.width);
        options = { ...options, columns: { mode: "ranges", ranges } };
      }
      return options;
    };
    const showExportError = (err: unknown): void => {
      errorBanner.textContent = err instanceof Error ? err.message : String(err);
      errorBanner.hidden = false;
    };
    const expRow = el("div", "sl-grid2");
    expRow.append(
      mkBtn("sl-btn", I_DL, dict.exportSvg, dict.exportSvg, () => {
        if (!controller.model) return;
        try {
          triggerDownload(new Blob([controller.exportSvg(figureOptions()).svg], { type: "image/svg+xml" }), "seqloom-figure.svg");
          errorBanner.hidden = true;
        } catch (err) { showExportError(err); }
      }),
      mkBtn("sl-btn", I_DL, dict.exportPng, dict.exportPng, async () => {
        if (!controller.model) return;
        try {
          const dpi = Number(dpiSelect.value) as 300 | 600 | 1200;
          triggerDownload(await exportPngBlob(dpi, figureOptions()), `seqloom-figure-${dpi}dpi.png`);
          errorBanner.hidden = true;
        } catch (err) { showExportError(err); }
      }),
    );
    expSec.append(
      mkField("PNG DPI", dpiSelect), mkField(isZh ? "背景" : "Background", figureTheme),
      mkField(isZh ? "宽度 (mm，可选)" : "Width (mm, optional)", widthInput),
      mkField(isZh ? "行 ID（可选）" : "Row IDs (optional)", rowsInput),
      mkField(isZh ? "匹配列（可选）" : "Match columns (optional)", columnsInput), selectionLabel, expRow,
    );
    sidebar.append(expSec);
  }

  // Center Workspace (elevated Apple content well)
  const center = el("div", "sl-col sl-center");
  const minimapBar = el("div", "sl-row sl-minimap");
  const minimapCanvas = el("canvas");
  minimapBar.append(minimapCanvas);
  minimapBar.hidden = true;

  const tracksRow = el("div", "sl-bb sl-tracks");
  const tracksLabels = el("div", "sl-col sl-gutter");
  const tracksWrap = el("div");
  const tracksCanvas = el("canvas");
  tracksWrap.append(tracksCanvas);
  tracksRow.append(tracksLabels, tracksWrap);

  const rulerRow = el("div", "sl-bb sl-ruler");
  const rulerWrap = el("div");
  const rulerCanvas = el("canvas");
  rulerWrap.append(rulerCanvas);
  rulerRow.append(el("div", "sl-row sl-gutter", dict.rowsLabel), rulerWrap);

  const matrixRow = el("div", "sl-matrix");
  const seqNamesCanvas = el("canvas");
  const seqNamesWrap = el("div", "sl-gutter");
  seqNamesWrap.append(seqNamesCanvas);

  const stage = el("div", "sl-stage");
  stage.tabIndex = 0;
  stage.setAttribute("role", "grid");
  stage.setAttribute("aria-label", "Multiple Sequence Alignment Matrix");

  const matrixCanvas = el("canvas");
  const overlayCanvas = el("canvas");
  const emptyPrompt = el("div", "sl-col sl-muted sl-empty");
  emptyPrompt.append(el("strong", "", dict.noAlignment), el("span", "", dict.dropPrompt));
  stage.append(matrixCanvas, overlayCanvas, emptyPrompt);
  matrixRow.append(seqNamesWrap, stage);

  const statusBar = el("div", "sl-row sl-muted sl-status");
  const statusCoord = el("span", "sl-cut", dict.noSelection);
  const statusHints = el("span");
  statusHints.textContent = "Arrows Move · ⌘+Scroll Zoom · Esc Clear";
  statusBar.append(statusCoord, statusHints);
  center.append(minimapBar, tracksRow, rulerRow, matrixRow, statusBar);

  const inspector = el("aside", "sl-col sl-inspector");
  inspector.setAttribute("aria-label", dict.inspector);

  body.append(sidebar, center, inspector);
  root.append(toolbar, errorBanner, body);
  container.append(styleEl, root);

  const loadLocalFile = async (file: File): Promise<void> => {
    const e = file.name.toLowerCase().match(/\.(a3m|fa|fasta|afa|aln|clustal|sto|stockholm)(?:\.gz)?$/)?.[1];
    const format = e === "a3m" ? "a3m" : e === "aln" || e === "clustal" ? "clustal" : e === "sto" || e === "stockholm" ? "stockholm" : e ? "fasta" : "auto";
    try {
      await controller.load(file, { format });
    } catch {
      // Reported via controller "error" event
    }
  };

  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) void loadLocalFile(f);
    fileInput.value = "";
  });
  root.addEventListener("dragover", (e) => {
    if (features.filePicker) e.preventDefault();
  });
  root.addEventListener("drop", (e) => {
    if (!features.filePicker) return;
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) void loadLocalFile(f);
  });

  let rafId = 0;
  let dirtyMatrix = true;
  let dirtyOverlay = true;
  let dirtyInspector = true;

  function scheduleRender(matrix = true, overlay = true, inspect = false): void {
    if (matrix) dirtyMatrix = true;
    if (overlay) dirtyOverlay = true;
    if (inspect) dirtyInspector = true;
    if (rafId !== 0 || controller.isDisposed) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      paintNow();
    });
  }

  function resolveTheme(): "light" | "dark" {
    if (controller.theme === "dark" || controller.theme === "light") return controller.theme;
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function syncChrome(): void {
    const resolved = controller.resolvedPresentation;
    const isDark = resolveTheme() === "dark";
    root.dataset.presentation = resolved;
    root.dataset.theme = isDark ? "dark" : "light";
    themeBtn.textContent = "";
    themeBtn.append(icon(isDark ? I_SUN : I_MOON));
    sidebar.hidden = sidebarCollapsed || resolved !== "studio" || !features.sidebar;
    inspector.hidden = inspectorCollapsed || !features.inspector;
    toggleSidebarBtn.dataset.active = String(!sidebar.hidden);
    toggleInspectorBtn.dataset.active = String(!inspector.hidden);
    updateZoom();
    syncCanvasSizes();
    scheduleRender(true, true, true);
  }

  function getActiveTrackBands(): TrackBandRenderSpec[] {
    if (!features.tracks || !controller.model) return [];
    const bands: TrackBandRenderSpec[] = [];
    for (const id of controller.builtInTracks) {
      if (id === "insertion" && controller.model.source.format !== "a3m") continue;
      bands.push({ id, kind: id, height: id === "logo" ? 56 : id === "conservation" ? 26 : 20 });
    }
    for (const t of controller.model.embeddedTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 20, track: t });
    }
    for (const t of controller.externalTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 26, track: t });
    }
    return bands;
  }

  function syncCanvasSizes(): void {
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const rect = stage.getBoundingClientRect();
    const vw = Math.max(1, Math.floor(rect.width));
    const vh = Math.max(1, Math.floor(rect.height));
    const rootW = Math.max(1, Math.floor(root.getBoundingClientRect().width));

    controller.viewport.resize(vw, vh, dpr);
    if (root.dataset.presentation !== resolvePresentationForWidth(controller.presentation, rootW)) {
      controller.setContainerSize(rootW, vw, vh, dpr);
    }

    const needsOverview = Boolean(controller.model && (vp.totalWidth > vw + 2 || vp.totalHeight > vh + 2));
    minimapBar.hidden = !features.minimap || !needsOverview;

    sizeCanvas(matrixCanvas, vw, vh, dpr, false);
    sizeCanvas(overlayCanvas, vw, vh, dpr, false);
    sizeCanvas(seqNamesCanvas, GUTTER_W, vh, dpr);
    sizeCanvas(rulerCanvas, vw, RULER_H, dpr);

    const bands = getActiveTrackBands();
    const tracksH = bands.reduce((s, b) => s + b.height, 0);
    tracksRow.hidden = tracksH === 0;
    if (tracksH > 0) {
      sizeCanvas(tracksCanvas, vw, tracksH, dpr);
      tracksLabels.textContent = "";
      for (const b of bands) {
        const lbl = el("div", "sl-row sl-cut", b.track?.label ?? trackLabel(b.id));
        lbl.style.height = `${b.height}px`;
        tracksLabels.append(lbl);
      }
    }

    if (!minimapBar.hidden) {
      const mmRect = minimapCanvas.getBoundingClientRect();
      if (mmRect.width > 0 && mmRect.height > 0) {
        const mmWidth = Math.max(1, Math.floor(mmRect.width));
        const mmHeight = Math.max(1, Math.floor(mmRect.height));
        if (minimapCanvas.width !== mmWidth) minimapCanvas.width = mmWidth;
        if (minimapCanvas.height !== mmHeight) minimapCanvas.height = mmHeight;
      }
    }
  }

  function updateStatusBar(): void {
    const model = controller.model;
    const proj = controller.projection;
    if (!model || !proj) {
      statusCoord.textContent = dict.noSelection;
      return;
    }
    const fmt = (r: number, c: number): string => {
      const res = model.resolveColumnToResidue(r, c);
      return `${model.rows[r].id} ${model.rows[r].name}  ·  Col ${c}  ·  ${model.at(r, c)} (${res.status === "mapped" ? `Res ${res.value}` : "Gap"})`;
    };
    const hov = controller.hoveredCell;
    if (hov && hov.visibleRow < proj.visibleRows.length && hov.visibleCol < proj.visibleCols.length) {
      statusCoord.textContent = fmt(proj.visibleRows[hov.visibleRow], proj.visibleCols[hov.visibleCol]);
    } else if (controller.selection?.kind === "cell") {
      statusCoord.textContent = fmt(controller.selection.origRow, controller.selection.column);
    } else {
      statusCoord.textContent = `${model.source.format.toUpperCase()}  ·  ${proj.visibleRows.length}/${model.rowCount} sequences  ·  ${proj.visibleCols.length}/${model.width} columns`;
    }
  }

  const fillRR = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void => {
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
    } else ctx.fillRect(x, y, w, h);
  };

  function renderGutterAndRuler(c: CanvasColors): void {
    const model = controller.model;
    const proj = controller.projection;
    if (!model || !proj) return;
    const dpr = vp.dpr;
    const isDark = resolveTheme() === "dark";
    const sel = controller.selection;
    const selRow = sel && (sel.kind === "cell" || sel.kind === "row") ? sel.origRow : -1;
    const selCol = sel && (sel.kind === "cell" || sel.kind === "column") ? sel.column : -1;
    const hovRow = controller.hoveredCell?.visibleRow ?? -1;
    const hovCol = controller.hoveredCell !== null ? (proj.visibleCols[controller.hoveredCell.visibleCol] ?? -1) : -1;
    const range = vp.getVisibleRange();

    const nctx = context2d(seqNamesCanvas);
    if (nctx) {
      nctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      nctx.clearRect(0, 0, GUTTER_W, vp.viewportHeight);
      nctx.textBaseline = "middle";
      for (let vr = range.rowStart; vr < range.rowEnd; vr++) {
        const origRow = proj.visibleRows[vr];
        const top = vp.rowToViewportY(vr);
        const cy = top + vp.cellHeight / 2;
        const isRef = origRow === controller.referenceRow;
        const isSel = origRow === selRow;

        if (isSel) {
          nctx.fillStyle = c[7];
          fillRR(nctx, 6, top + 1, GUTTER_W - 12, Math.max(4, vp.cellHeight - 2), 7);
        } else if (vr === hovRow) {
          nctx.fillStyle = c[10];
          fillRR(nctx, 6, top + 1, GUTTER_W - 12, Math.max(4, vp.cellHeight - 2), 7);
        }

        const maxCh = isRef ? 18 : 22;
        nctx.font = `${isRef || isSel ? 600 : 400} 11px ${MONO}`;
        nctx.fillStyle = isSel ? (isDark ? "#4da3ff" : "#0062ce") : c[2];
        const raw = model.rows[origRow].name;
        nctx.fillText(raw.length > maxCh ? `${raw.slice(0, maxCh - 1)}…` : raw, 14, cy, GUTTER_W - (isRef ? 50 : 24));

        if (isRef) {
          const rx = GUTTER_W - 36;
          nctx.fillStyle = c[7];
          fillRR(nctx, rx, cy - 7, 26, 14, 7);
          nctx.fillStyle = isDark ? "#4da3ff" : "#0062ce";
          nctx.font = `600 9.5px ${SANS}`;
          nctx.textAlign = "center";
          nctx.fillText("Ref", rx + 13, cy + 0.5);
          nctx.textAlign = "left";
        }
      }
    }

    const rctx = context2d(rulerCanvas);
    if (rctx) {
      rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rctx.clearRect(0, 0, vp.viewportWidth, RULER_H);
      const step = vp.cellWidth >= 14 ? 5 : vp.cellWidth >= 6 ? 10 : 50;
      rctx.textAlign = "center";
      rctx.textBaseline = "middle";
      rctx.lineWidth = 1;
      for (let vc = range.colStart; vc < range.colEnd; vc++) {
        const origCol = proj.visibleCols[vc];
        const x = vp.colToViewportX(vc);
        const cx = x + vp.cellWidth / 2;
        const isSel = origCol === selCol;
        const active = isSel || origCol === hovCol;
        const nearSel = selCol > 0 && Math.abs(origCol - selCol) === 1 && vp.cellWidth < 28;
        const major = ((origCol === 1 || origCol % step === 0) && !nearSel) || active;
        if (isSel) {
          const pw = Math.max(22, Math.min(vp.cellWidth + 4, 28));
          rctx.fillStyle = isDark ? "#0a84ff" : "#0071ec";
          fillRR(rctx, cx - pw / 2, 5, pw, 18, 9);
          rctx.fillStyle = "#ffffff";
          rctx.font = `600 10.5px ${MONO}`;
          rctx.fillText(String(origCol), cx, 14.5);
          continue;
        }
        if (major) {
          rctx.fillStyle = active ? c[6] : c[3];
          rctx.font = `${active ? 600 : 400} 10px ${MONO}`;
          rctx.fillText(String(origCol), cx, 12);
        }
        if (major || vp.cellWidth >= 10) {
          rctx.strokeStyle = active ? c[6] : c[4];
          rctx.beginPath();
          rctx.moveTo(cx, major ? 21 : 23);
          rctx.lineTo(cx, RULER_H);
          rctx.stroke();
        }
      }
    }
  }

  function renderInspector(): void {
    inspector.textContent = "";
    const isDark = resolveTheme() === "dark";
    const model = controller.model;
    const proj = controller.projection;
    const snap = controller.inspectSelection(20, 0);

    if (!snap) {
      const sec = el("div", "sl-col sl-card");
      sec.append(el("strong", "sl-stitle", dict.inspector), el("p", "sl-muted", dict.noSelection));
      inspector.append(sec);
      return;
    }

    // 1. Specimen Hero Card
    const specCard = el("div", "sl-col sl-card");
    const spec = el("div", "sl-row sl-spec");
    const swatch = el("div", "sl-row sl-swatch", snap.symbol ?? "–");
    if (model && snap.origRow !== null && snap.column !== null) {
      const cc = resolveCellColor(controller.palette, {
        code: model.codeAt(snap.origRow, snap.column),
        referenceCode: model.codeAt(controller.referenceRow, snap.column),
        columnStats: snap.columnStats ?? undefined,
      });
      if (cc.bg !== "transparent") {
        swatch.style.background = mixTileHex(cc.bg, isDark, false);
      }
    }
    const sInfo = el("div", "sl-col");
    const nameEl = el("strong", "sl-cut", snap.rowName ?? (snap.column !== null ? `Column ${snap.column}` : "Site"));
    if (snap.rowName) nameEl.title = snap.rowName;
    const coordParts: string[] = [];
    if (snap.column !== null) coordParts.push(`Col ${snap.column}`);
    if (snap.residuePosition !== null) coordParts.push(`Res ${snap.residuePosition}`);
    else if (snap.residueReason) coordParts.push(snap.residueReason);
    if (snap.rowId) coordParts.push(snap.rowId);
    sInfo.append(nameEl);
    if (coordParts.length > 0) sInfo.append(el("span", "sl-muted", coordParts.join(" · ")));
    spec.append(swatch, sInfo);
    specCard.append(spec);
    inspector.append(specCard);

    // 2. Site Annotations Card (pLDDT, Secondary structure, DMS variants with concrete data)
    const mkTag = (text: string, col: string, cls = "sl-tag") => {
      const tag = el("span", cls, text);
      tag.style.background = mixTileHex(col, isDark, false);
      tag.style.color = isDark ? "#f5f5f7" : col;
      return tag;
    };
    const activeTracks = [...(model?.embeddedTracks ?? []), ...controller.externalTracks].filter((t) => t.visible !== false);
    if (model && proj && snap.column !== null && activeTracks.length > 0) {
      const annCard = el("div", "sl-col sl-card");
      annCard.style.gap = "6px";
      annCard.append(el("h3", "sl-stitle", isZh ? "位点注释与变异" : "Annotations"));
      let added = 0;

      for (const t of activeTracks) {
        const pt = projectTrack(model, proj, t);
        if (pt.kind === "scalar") {
          const hit = pt.scalarMatchPoints.find((p) => p.origCol === snap.column);
          if (hit) {
            const row = el("div", "sl-row sl-ann");
            const right = el("strong", "", hit.value.toFixed(1));
            row.append(el("span", "sl-muted", t.label), right);
            annCard.append(row);
            added++;
          }
        } else if (pt.kind === "marker") {
          const here = pt.markerPoints.filter((m) => m.kind === "match" && m.origCol === snap.column);
          const unit = t.provenance?.units ? ` ${t.provenance.units}` : "";
          
          const head = el("div", "sl-row sl-head");
          head.append(el("span", "sl-muted", t.label), el("span", "sl-muted", `${here.length}/${pt.markerPoints.length}`));
          annCard.append(head);
          if (here.length > 0) {
            for (const m of here) {
              const row = el("div", "sl-row sl-ann");
              const col = m.item.color ?? "#d70015";
              const left = el("strong", "sl-cut", m.item.label ?? `${m.item.residue ?? ""}${m.item.position}${m.item.alt ?? ""}`);
              const mv = m.item.value;
              const valStr = typeof mv === "number" ? `${mv > 0 ? "+" : ""}${mv.toFixed(1)}${unit}` : mv !== undefined ? `${mv}${unit}` : "hit";
              row.append(left, mkTag(valStr, col, "sl-tag sl-mono"));
              annCard.append(row);
            }
          }
          added++;
        }
      }
      if (added > 0) inspector.append(annCard);
    }

    // 3. Site Statistics & Composition Card
    if (snap.columnStats) {
      const cs = snap.columnStats;
      const statsCard = el("div", "sl-col sl-card");
      statsCard.style.gap = "10px";
      for (const [label, ratio] of [
        [dict.conservation, cs.conservation],
        [dict.coverage, cs.nonGapCoverage],
      ] as const) {
        const mrow = el("div", "sl-col sl-mrow");
        const mhead = el("div", "sl-row sl-mhead");
        const pct = Math.max(0, Math.min(100, ratio * 100));
        mhead.append(el("span", "sl-muted", label), el("strong", "", `${pct.toFixed(1)}%`));
        const bar = el("div", "sl-bar");
        const fill = el("i");
        fill.style.width = `${pct.toFixed(1)}%`;
        bar.append(fill);
        mrow.append(mhead, bar);
        statsCard.append(mrow);
      }

      const sorted = Object.entries(cs.counts)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && cs.valid > 0) {
        const cHead = el("div", "sl-row sl-head");
        cHead.append(
          el("span", "sl-stitle", isZh ? "位点组成" : "Composition"),
          el("span", "sl-muted", isZh ? `${cs.valid} 残基` : `${cs.valid} residues`),
        );
        const legend = el("div", "sl-row sl-legend");
        for (const [aa, count] of sorted.slice(0, 6)) {
          const pct = (count / cs.valid) * 100;
          const hue = logoLetterColor(aa, controller.palette);
          const leg = el("span", "sl-row sl-leg");
          const dot = el("i", "sl-dot");
          dot.style.background = hue;
          leg.append(dot, `${aa} ${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`);
          legend.append(leg);
        }
        statsCard.append(cHead, legend);
      }

      statsCard.append(
        el("span", "sl-muted", `${dict.consensus} ${cs.consensus ?? "–"} · ${dict.entropy} ${cs.entropy !== null ? `${cs.entropy.toFixed(2)} bits` : "–"}`),
      );
      inspector.append(statsCard);
    }

    // 4. A3M Insertions Card
    if (snap.insertionStats?.available && snap.insertionStats.affected > 0) {
      const sec = el("div", "sl-col sl-card");
      sec.style.gap = "6px";
      const iHead = el("div", "sl-row sl-head");
      iHead.append(
        el("h3", "sl-stitle", dict.insertions),
        el("span", "sl-muted", `${snap.insertionStats.affected}/${snap.insertionStats.total} (max ${snap.insertionStats.maxLength})`),
      );
      const list = el("div", "sl-col");
      for (const e of snap.insertionEntries) {
        const item = el("div", "sl-row sl-ins");
        const rName = el("span", "sl-cut", e.rowName);
        rName.title = `${e.rowId} (${e.rowName})`;
        item.append(rName, el("code", "", e.sequence));
        list.append(item);
      }
      if (snap.totalInsertionEntries > snap.insertionEntries.length) {
        list.append(el("span", "sl-muted", `+${snap.totalInsertionEntries - snap.insertionEntries.length} more`));
      }
      sec.append(iHead, list);
      inspector.append(sec);
    }
  }

  function paintNow(): void {
    const model = controller.model;
    const proj = controller.projection;
    const isDark = resolveTheme() === "dark";
    const c = isDark ? CANVAS_DARK : CANVAS_LIGHT;
    emptyPrompt.hidden = model !== null;

    if (!model || !proj) {
      updateStatusBar();
      if (dirtyInspector) {
        renderInspector();
        dirtyInspector = false;
      }
      return;
    }

    const needChrome = dirtyMatrix || dirtyOverlay;
    if (dirtyMatrix) {
      const mctx = context2d(matrixCanvas);
      if (mctx) {
        matrixRenderer.render(mctx, {
          model,
          projection: proj,
          viewport: vp,
          palette: controller.palette,
          referenceRow: controller.referenceRow,
          summary: controller.summary,
          backgroundColor: c[0],
          isDark,
        });
      }

      const bands = getActiveTrackBands();
      if (bands.length > 0) {
        const tctx = context2d(tracksCanvas);
        if (tctx) {
          tracksRenderer.render(tctx, {
            model,
            projection: proj,
            viewport: vp,
            bands,
            summary: controller.summary,
            palette: controller.palette,
            logoMode: controller.logoMode,
            backgroundColor: c[1],
            borderColor: c[5],
            accentColor: c[6],
            isDark,
          });
        }
      }

      if (!minimapBar.hidden && controller.minimap) {
        const mmCtx = context2d(minimapCanvas);
        if (mmCtx) minimapRenderer.render(mmCtx, controller.minimap, vp, minimapCanvas.width, minimapCanvas.height, c[6]);
      }
      dirtyMatrix = false;
    }

    if (dirtyOverlay) {
      const octx = context2d(overlayCanvas);
      if (octx) {
        overlayRenderer.render(
          octx,
          vp,
          proj,
          { selection: controller.selection, focusedCell: controller.focusedCell, hoveredCell: controller.hoveredCell },
          { selectionStroke: c[6], selectionFill: c[8], hoverFill: c[9], focusStroke: c[2], insertionStroke: c[11] },
        );
      }
      updateStatusBar();
      dirtyOverlay = false;
    }

    if (needChrome) renderGutterAndRuler(c);

    if (dirtyInspector) {
      renderInspector();
      dirtyInspector = false;
    }
  }

  const hitAt = (e: MouseEvent) => {
    if (!controller.model || !controller.projection) return null;
    const rect = stage.getBoundingClientRect();
    return vp.pointToCell(e.clientX - rect.left, e.clientY - rect.top, controller.model, controller.projection);
  };

  tracksCanvas.addEventListener("click", (e) => {
    if (!controller.model || !controller.projection) return;
    const hit = vp.pointToCell(e.clientX - tracksCanvas.getBoundingClientRect().left, 0, controller.model, controller.projection);
    if (!hit) return;
    const r = controller.selection?.kind === "cell" ? controller.selection.origRow : controller.referenceRow;
    controller.selectFromUser({ kind: "cell", origRow: r, column: hit.origCol });
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      if (!controller.model) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = stage.getBoundingClientRect();
        const f = e.deltaY < 0 ? 1.15 : 0.87;
        vp.zoomAt(f, f, e.clientX - rect.left, e.clientY - rect.top);
        updateZoom();
        syncCanvasSizes();
      } else {
        vp.setScroll(vp.scrollX + e.deltaX, vp.scrollY + e.deltaY);
      }
      scheduleRender(true, true, false);
    },
    { passive: false },
  );

  stage.addEventListener("mousemove", (e) => {
    const hit = hitAt(e);
    if (!controller.model) return;
    controller.setHoveredCell(hit ? { visibleRow: hit.visibleRow, visibleCol: hit.visibleCol } : null);
    scheduleRender(false, true, false);
  });

  stage.addEventListener("mouseleave", () => {
    controller.setHoveredCell(null);
    scheduleRender(false, true, false);
  });

  stage.addEventListener("click", (e) => {
    const hit = hitAt(e);
    if (!hit) return;
    stage.focus();
    controller.selectFromUser({ kind: "cell", origRow: hit.origRow, column: hit.origCol });
  });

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
  });

  let draggingMinimap = false;
  const navMinimap = (e: MouseEvent): void => {
    const rect = minimapCanvas.getBoundingClientRect();
    const t = minimapPointToScroll(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, vp);
    vp.setScroll(t.scrollX, t.scrollY);
    scheduleRender(true, true, false);
  };
  minimapCanvas.addEventListener("mousedown", (e) => {
    draggingMinimap = true;
    navMinimap(e);
  });
  const onWindowMove = (e: MouseEvent) => {
    if (draggingMinimap) navMinimap(e);
  };
  const onWindowUp = () => {
    draggingMinimap = false;
  };
  window.addEventListener("mousemove", onWindowMove);
  window.addEventListener("mouseup", onWindowUp);

  const unsub = controller.subscribe((ev) => {
    if (ev.type === "error") {
      errorBanner.textContent = `[${ev.code}] ${ev.message}`;
      errorBanner.hidden = false;
    } else if (ev.type === "model.ready") {
      // Drop any old model retained by logo statistics even when tracks are hidden.
      tracksRenderer.dispose();
      errorBanner.hidden = true;
      statsBadge.textContent = `${ev.format.toUpperCase()} (${ev.rowCount} × ${ev.width})`;
      const compact = ev.width <= 48 && ev.rowCount <= 32;
      vp.cellWidth = defaultCellW = compact ? 22 : 14;
      vp.cellHeight = defaultCellH = compact ? 26 : 18;
      updateZoom();
      const model = controller.model!;
      const cap = Math.min(model.rowCount, 200);
      fillSelect(
        refSelect,
        Array.from({ length: cap }, (_, i) => [model.rows[i].id, `${model.rows[i].id}: ${model.rows[i].name}`] as const),
      );
      for (const [tid, cb] of builtInChecks) {
        cb.checked = controller.builtInTracks.includes(tid as (typeof TRACK_IDS)[number]);
      }
      syncCanvasSizes();
      scheduleRender(true, true, true);
    } else if (ev.type === "selection.changed") {
      scheduleRender(false, true, true);
    } else if (ev.type === "view.changed" && (ev.reason === "scroll" || ev.reason === "focus")) {
      // Scrolling and keyboard focus do not change layout, track bands or theme.
      // Reflowing and resizing every canvas here made continuous API scrolling
      // substantially more expensive and discarded its rendered bitmap.
      scheduleRender(true, true, false);
    } else if (ev.type === "view.changed" && (ev.reason === "selection" || ev.reason === "selection.clear")) {
      // A focused programmatic selection can scroll the viewport as well.
      scheduleRender(true, true, true);
    } else if (ev.type === "view.changed" || ev.type === "tracks.changed") {
      paletteSelect.value = controller.palette;
      syncChrome();
    }
  });

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => syncChrome());
    resizeObserver.observe(root);
  }

  async function exportPngBlob(dpi: 300 | 600 | 1200 = 300, overrides?: Partial<FigureSpec>): Promise<Blob> {
    if (dpi !== 300 && dpi !== 600 && dpi !== 1200) throw new SeqLoomError("INVALID_ARGUMENT", "PNG DPI must be 300, 600, or 1200");
    const svgRes = controller.exportSvg(overrides);
    const outW = svgRes.widthMm !== undefined
      ? Math.max(1, Math.round(svgRes.widthMm * dpi / 25.4))
      : Math.max(1, Math.round(svgRes.widthPx * dpi / 96));
    const outH = Math.max(1, Math.round(svgRes.heightPx / svgRes.widthPx * outW));
    if (outW > DEFAULT_EXPORT_LIMITS.maxPngSide || outH > DEFAULT_EXPORT_LIMITS.maxPngSide || outW * outH > DEFAULT_EXPORT_LIMITS.maxPngPixels) {
      throw new SeqLoomError("LIMIT_EXCEEDED", `PNG dimensions ${outW}×${outH} exceed export limits`);
    }
    const url = URL.createObjectURL(new Blob([svgRes.svg], { type: "image/svg+xml" }));
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error("SVG rasterize failed"));
        i.src = url;
      });
      const c = el("canvas");
      c.width = outW;
      c.height = outH;
      const pngContext = c.getContext("2d", { willReadFrequently: true });
      if (!pngContext) throw new Error("PNG canvas context unavailable");
      pngContext.drawImage(img, 0, 0, outW, outH);
      const rawBlob = await new Promise<Blob>((resolve, reject) => {
        c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png");
      });
      const withPhys = injectPngPhysChunk(new Uint8Array(await rawBlob.arrayBuffer()), dpi);
      return new Blob([withPhys.buffer as ArrayBuffer], { type: "image/png" });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  syncChrome();
  if (options.source !== undefined) {
    void controller
      .load(options.source, { format: options.format ?? "auto" })
      .then((loadedModel) => {
        if (options.tracks && controller.model === loadedModel && !controller.isLoading) {
          for (const t of options.tracks) disp({ type: "track.add", track: t });
        }
      })
      .catch(() => {
        // Error banner & subscribers notified via controller "error" event
      });
  }

  return {
    controller,
    root,
    dispatch: disp,
    subscribe: (listener) => controller.subscribe(listener),
    setThemeTokens: (tokens) => applyThemeTokens(root, tokens),
    exportState: () => controller.exportState(),
    restoreState: (snapshot) => controller.restoreState(snapshot),
    exportSvg: (overrides) => controller.exportSvg(overrides),
    exportPngBlob,
    dispose() {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      rafId = 0;
      resizeObserver?.disconnect();
      window.removeEventListener("mousemove", onWindowMove);
      window.removeEventListener("mouseup", onWindowUp);
      unsub();
      columnFilter.dispose();
      matrixRenderer.dispose();
      minimapRenderer.dispose();
      tracksRenderer.dispose();
      controller.dispose();
      if (workerBlobUrl) {
        URL.revokeObjectURL(workerBlobUrl);
        workerBlobUrl = null;
      }
      root.remove();
      styleEl.remove();
    },
  };
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type { PresentationMode };

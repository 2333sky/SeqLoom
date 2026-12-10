import { logoLetterColor, resolveCellColor, type PaletteName } from "../core/palettes.ts";
import type { RowSortMode } from "../core/projection.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { injectPngPhysChunk } from "../export/png.ts";
import type { SvgExportResult } from "../export/svg.ts";
import { MatrixCanvasRenderer, mixTileHex } from "../renderer/matrix-canvas.ts";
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
  exportPngBlob(dpi?: 300 | 600, overrides?: Partial<FigureSpec>): Promise<Blob>;
  dispose(): void;
}

const GUTTER_W = 180;
const RULER_H = 26;
const SERIF = 'Charter,"Bitstream Charter",Georgia,"Noto Serif CJK SC",serif';
const SANS = '"Helvetica Neue","Liberation Sans","PingFang SC","Noto Sans CJK SC",sans-serif';
const MONO = '"SF Mono","Liberation Mono","DejaVu Sans Mono",monospace';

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
const CHEV_BG = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%237b8ba3' stroke-width='1.5'/%3E%3C/svg%3E")`;
const CHK_BG = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.2L5 8.8 9.6 3.5' fill='none' stroke='%23fff' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`;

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
  bg, bg, text, muted, `${muted}66`, border,
  acc, `${acc}${dark ? "22" : "14"}`, `${acc}${dark ? "24" : "18"}`, `${acc}${dark ? "14" : "0d"}`, `${text}0a`, ins,
];
const CANVAS_LIGHT = mkCanvas("#ffffff", "#0f172a", "#526075", "#dce2ea", "#1d4ed8", "#d97706", false);
const CANVAS_DARK = mkCanvas("#0f141e", "#eef2f7", "#8b99b0", "#243044", "#60a5fa", "#fb923c", true);
type CanvasColors = readonly string[];

const VIEWER_STYLES =
  `:host,.sl-root{--sl-bg:#fff;--sl-surface:#f3f5f8;--sl-text:#0f172a;--sl-muted:#526075;--sl-border:#dce2ea;--sl-accent:#1d4ed8;--r:#fff;--h:#e8edf4;--t2:#334155;--bs:#c7d1de;--as:#1d4ed814;--sl-font-sans:${SANS};--sl-font-mono:${MONO};color-scheme:light;display:flex;flex-direction:column;width:100%;height:100%;background:var(--sl-bg);color:var(--sl-text);font:12.5px/1.45 var(--sl-font-sans);font-variant-numeric:tabular-nums;border:1px solid var(--sl-border);overflow:hidden;user-select:none}` +
  `.sl-root[data-theme=dark]{color-scheme:dark;--sl-bg:#0f141e;--sl-surface:#151c28;--sl-text:#eef2f7;--sl-muted:#8b99b0;--sl-border:#243044;--sl-accent:#60a5fa;--r:#1b2434;--h:#232f44;--t2:#cbd5e1;--bs:#2f3f58;--as:#60a5fa1f}` +
  `.sl-root *{box-sizing:border-box}.sl-root [hidden]{display:none!important}.sl-root svg{width:14px;height:14px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}` +
  `.sl-seg svg,.sl-search svg,.sl-export svg{width:13px;height:13px}` +
  `.sl-col{display:flex;flex-direction:column}.sl-row{display:flex;align-items:center}.sl-surf{background:var(--sl-surface)}.sl-bb{border-bottom:1px solid var(--sl-border)}` +
  `.sl-mono,.sl-ins>code{font-family:var(--sl-font-mono)}` +
  `.sl-cut{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sl-muted{color:var(--sl-muted);font-size:11.5px}` +
  `.sl-toolbar{gap:10px;min-height:46px;padding:0 14px;flex-wrap:wrap}` +
  `.sl-brand{gap:9px;font:700 17px/1 ${SERIF};letter-spacing:-.02em;color:var(--sl-text);padding-right:12px;border-right:1px solid var(--sl-border)}` +
  `.sl-brand::before{content:"";width:2.5px;height:15px;background:var(--sl-accent);border-radius:1px}` +
  `.sl-meta{color:var(--sl-muted);font-size:12px;margin-right:4px}.sl-spacer{flex:1}` +
  `.sl-btn,.sl-seg,.sl-root select,.sl-root input[type=text]{height:28px;background:var(--r);color:var(--sl-text);border:1px solid var(--bs);border-radius:4px;font:inherit;font-weight:500}` +
  `.sl-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 10px;cursor:pointer;white-space:nowrap}.sl-btn:hover,.sl-check:hover{background:var(--h)}` +
  `.sl-btn:focus-visible,.sl-root select:focus-visible,.sl-root input:focus-visible,.sl-stage:focus-visible{outline:2px solid var(--sl-accent);outline-offset:-1px}` +
  `.sl-icon{width:28px;padding:0;color:var(--t2)}.sl-icon:hover{color:var(--sl-text)}.sl-btn[data-active=true]{background:var(--h);border-color:var(--bs);color:var(--sl-text)}` +
  `.sl-primary{background:var(--sl-accent);color:#fff;border-color:var(--sl-accent)}.sl-primary:hover{filter:brightness(1.08);background:var(--sl-accent)}` +
  `[data-theme=dark] .sl-primary{color:#0b1120}` +
  `.sl-seg{overflow:hidden}.sl-seg .sl-btn{height:26px;border:0;border-radius:0;background:0}.sl-seg .sl-btn+.sl-btn{border-left:1px solid var(--sl-border)}.sl-zoom{min-width:46px;padding:0 6px;color:var(--t2);font-size:11.5px}` +
  `.sl-root select,.sl-root input[type=text]{padding:0 9px;font-weight:400}.sl-root select{cursor:pointer;appearance:none;padding-right:26px;background:var(--r) ${CHEV_BG} no-repeat right 9px center/10px 6px}` +
  `.sl-root select:hover,.sl-root input[type=text]:hover{border-color:var(--sl-muted)}` +
  `.sl-search{position:relative}.sl-search svg{position:absolute;left:9px;color:var(--sl-muted);pointer-events:none}.sl-root .sl-search input{width:100%;padding-left:28px}` +
  `.sl-body,.sl-matrix{flex:1;min-height:0;display:flex;position:relative;overflow:hidden}` +
  `.sl-sidebar{width:224px;flex-shrink:0;border-right:1px solid var(--sl-border);padding:16px 14px;overflow-y:auto;gap:18px}` +
  `.sl-sidebar section{gap:9px}.sl-sidebar h3{margin:0;font-size:12px;font-weight:600;color:var(--sl-text)}.sl-sidebar .sl-col{gap:4px}.sl-sidebar label{font-size:11.5px;font-weight:500;color:var(--t2)}.sl-sidebar select,.sl-sidebar input[type=text]{width:100%}` +
  `.sl-check{gap:9px;height:26px;padding:0 4px;border-radius:4px;cursor:pointer;font-size:12.5px!important;font-weight:400!important;color:var(--sl-text)!important}` +
  `.sl-check input{appearance:none;width:14px;height:14px;margin:0;border:1.5px solid var(--bs);border-radius:3px;background:var(--r);cursor:pointer;flex-shrink:0}` +
  `.sl-check input:checked{background:var(--sl-accent) ${CHK_BG} center/10px 10px no-repeat;border-color:var(--sl-accent)}` +
  `.sl-export{margin-top:auto;padding-top:14px;border-top:1px solid var(--sl-border)}.sl-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}` +
  `.sl-center{flex:1;min-width:0;position:relative;overflow:hidden;background:var(--sl-bg)}` +
  `.sl-minimap{height:24px;padding:5px 12px}.sl-minimap canvas{width:100%;height:14px;cursor:pointer;border:1px solid var(--sl-border);background:var(--sl-bg)}` +
  `.sl-tracks,.sl-ruler{display:flex}.sl-ruler{height:${RULER_H}px}.sl-gutter{width:${GUTTER_W}px;flex-shrink:0;border-right:1px solid var(--sl-border)}` +
  `.sl-tracks .sl-gutter>div{justify-content:flex-end;padding:0 12px 0 8px;font-size:11.5px;color:var(--sl-muted)}.sl-tracks .sl-gutter>div:last-child,.sl-kv:last-child,.sl-ins:last-child{border-bottom:0}.sl-ruler .sl-gutter{padding:0 12px;font-size:11.5px;font-weight:500;color:var(--sl-muted)}` +
  `.sl-tracks>div:last-child,.sl-ruler>div:last-child,.sl-stage{flex:1;min-width:0;overflow:hidden}.sl-matrix .sl-gutter{overflow:hidden;position:relative}.sl-stage{position:relative;outline:none;cursor:crosshair}` +
  `.sl-stage canvas{position:absolute;inset:0;width:100%;height:100%}.sl-stage canvas:nth-child(2){pointer-events:none}` +
  `.sl-empty{position:absolute;inset:0;align-items:center;justify-content:center;gap:6px;padding:24px;text-align:center;background:var(--sl-bg)}.sl-empty strong{font-size:14px;font-family:${SERIF};color:var(--sl-text)}` +
  `.sl-status{height:26px;flex-shrink:0;justify-content:space-between;gap:12px;padding:0 12px;border-top:1px solid var(--sl-border)}.sl-status>span:first-child{color:var(--t2)}.sl-status>span:last-child{display:inline-flex;flex-shrink:0;gap:12px}` +
  `.sl-status kbd{font:500 10.5px/1 var(--sl-font-sans);padding:2px 5px;border-radius:3px;background:var(--r);border:1px solid var(--bs);color:var(--t2);margin-right:5px}` +
  `.sl-inspector{width:264px;flex-shrink:0;border-left:1px solid var(--sl-border);padding:16px 15px;overflow-y:auto;gap:0;user-select:text}` +
  `.sl-isec{padding:12px 0;border-bottom:1px solid var(--sl-border);gap:10px}.sl-isec:first-child{padding-top:0}.sl-isec:last-child{border-bottom:0}` +
  `.sl-head,.sl-ins{justify-content:space-between;gap:8px}.sl-inspector p{margin:8px 0 0}` +
  `.sl-spec{gap:12px;align-items:flex-start}.sl-swatch{width:48px;height:48px;flex-shrink:0;justify-content:center;border-radius:3px;border:1px solid var(--sl-border);font:700 26px/1 ${SERIF}}.sl-spec>div:last-child{min-width:0;flex:1;gap:3px}.sl-spec strong{font:600 13.5px/1.3 ${SERIF};color:var(--sl-text)}` +
  `.sl-mrow{gap:5px}.sl-mhead{justify-content:space-between;font-size:12px}.sl-mhead strong{font-weight:600}` +
  `.sl-bar{height:3px;background:var(--sl-border);overflow:hidden}.sl-bar>i{display:block;height:100%;background:var(--sl-accent)}` +
  `.sl-stack{height:7px;overflow:hidden;gap:1.5px}.sl-stack>i{display:block;height:100%;border-radius:1px}.sl-legend{gap:10px;flex-wrap:wrap}.sl-leg{gap:5px;font-size:11.5px;color:var(--t2)}.sl-dot{width:7px;height:7px;border-radius:2px;flex-shrink:0}` +
  `.sl-kv{justify-content:space-between;gap:8px;padding:3px 0;font-size:12px}.sl-kv>span:last-child{font-weight:600}` +
  `.sl-ins{padding:5px 0;border-bottom:1px solid var(--sl-border);font-size:11.5px}.sl-ins>span:first-child{color:var(--t2);min-width:0}.sl-ins>code{flex-shrink:0;font-size:11.5px;font-weight:600;color:var(--sl-accent);background:var(--as);padding:1px 6px;border-radius:3px}` +
  `[data-presentation=compact] .sl-body{flex-direction:column}[data-presentation=compact] .sl-sidebar,[data-presentation=compact] .sl-status>span:last-child,[data-presentation=embedded] .sl-sidebar{display:none}` +
  `[data-presentation=compact] .sl-inspector{width:100%;max-height:220px;border-left:0;border-top:1px solid var(--sl-border)}` +
  `.sl-error-banner{background:#fef2f2;color:#991b1b;border-bottom:1px solid #fecaca;padding:6px 14px}[data-theme=dark] .sl-error-banner{background:#dc262624;color:#fca5a5;border-bottom-color:#dc262640}`;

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
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  if (setStyle) {
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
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
  const matrixRenderer = new MatrixCanvasRenderer();
  const overlayRenderer = new OverlayCanvasRenderer();
  const tracksRenderer = new TracksCanvasRenderer();
  const minimapRenderer = new MinimapCanvasRenderer();

  const styleEl = el("style", "", VIEWER_STYLES);
  const root = el("div", "sl-root");
  root.setAttribute("lang", isZh ? "zh-Hans" : "en");
  applyThemeTokens(root, options.themeTokens);

  const errorBanner = el("div", "sl-error-banner");
  errorBanner.hidden = true;

  // Toolbar
  const toolbar = el("div", "sl-row sl-surf sl-bb sl-toolbar");
  const brand = el("span", "sl-row sl-brand", dict.title);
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
  const toggleSidebarBtn = mkBtn("sl-btn", I_PANELL, dict.controls, null, () => {
    sidebarCollapsed = !sidebarCollapsed;
    syncChrome();
  });
  const toggleInspectorBtn = mkBtn("sl-btn", I_PANELR, dict.inspector, null, () => {
    inspectorCollapsed = !inspectorCollapsed;
    syncChrome();
  });
  if (features.sidebar) toolbar.append(toggleSidebarBtn);
  if (features.inspector) toolbar.append(toggleInspectorBtn);

  // Body: Flush architectural 3-plane layout separated by crisp 1px hairlines
  const body = el("div", "sl-body");
  const sidebar = el("aside", "sl-col sl-surf sl-sidebar");
  const filterSec = el("section", "sl-col");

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

  const trackLabels: Record<string, string> = {
    logo: isZh ? "序列 Logo" : "Sequence Logo",
    conservation: dict.conservation,
    coverage: dict.coverage,
    insertion: dict.insertions,
  };
  const trackLabel = (id: string): string => trackLabels[id] ?? id;

  const tracksSec = el("section", "sl-col");
  tracksSec.append(el("h3", "", dict.tracks));
  const builtInChecks = new Map<string, HTMLInputElement>();
  for (const tid of TRACK_IDS) {
    const row = el("label", "sl-row sl-check");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = controller.builtInTracks.includes(tid);
    cb.addEventListener("change", () => disp({ type: "track.setBuiltIn", id: tid, visible: cb.checked }));
    builtInChecks.set(tid, cb);
    row.append(cb, el("span", "sl-cut", trackLabel(tid)));
    tracksSec.append(row);
  }
  sidebar.append(filterSec, tracksSec);

  if (features.export) {
    const expSec = el("section", "sl-col sl-export");
    expSec.append(el("h3", "", isZh ? "导出图像 (300 DPI)" : "Export (300 DPI)"));
    const expRow = el("div", "sl-grid2");
    expRow.append(
      mkBtn("sl-btn", I_DL, dict.exportSvg, dict.exportSvg, () => {
        if (controller.model) triggerDownload(new Blob([controller.exportSvg().svg], { type: "image/svg+xml" }), "seqloom-figure.svg");
      }),
      mkBtn("sl-btn", I_DL, dict.exportPng, `${dict.exportPng} (300 DPI)`, async () => {
        if (controller.model) triggerDownload(await exportPngBlob(300), "seqloom-figure-300dpi.png");
      }),
    );
    expSec.append(expRow);
    sidebar.append(expSec);
  }

  // Center Workspace
  const center = el("div", "sl-col sl-center");
  const minimapBar = el("div", "sl-row sl-surf sl-bb sl-minimap");
  const minimapCanvas = el("canvas");
  minimapBar.append(minimapCanvas);
  if (!features.minimap) minimapBar.hidden = true;

  const tracksRow = el("div", "sl-bb sl-tracks");
  const tracksLabels = el("div", "sl-col sl-surf sl-gutter");
  const tracksWrap = el("div");
  const tracksCanvas = el("canvas");
  tracksWrap.append(tracksCanvas);
  tracksRow.append(tracksLabels, tracksWrap);

  const rulerRow = el("div", "sl-surf sl-bb sl-ruler");
  const rulerWrap = el("div");
  const rulerCanvas = el("canvas");
  rulerWrap.append(rulerCanvas);
  rulerRow.append(el("div", "sl-row sl-gutter", dict.rowsLabel), rulerWrap);

  const matrixRow = el("div", "sl-matrix");
  const seqNamesCanvas = el("canvas");
  const seqNamesWrap = el("div", "sl-surf sl-gutter");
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

  const statusBar = el("div", "sl-row sl-surf sl-muted sl-status");
  const statusCoord = el("span", "sl-cut", dict.noSelection);
  const statusHints = el("span");
  for (const [k, l] of [
    ["Arrows", "Move"],
    ["⌘+Scroll", "Zoom"],
    ["Esc", "Clear"],
  ] as const) {
    const w = el("span");
    w.append(el("kbd", "", k), l);
    statusHints.append(w);
  }
  statusBar.append(statusCoord, statusHints);
  center.append(minimapBar, tracksRow, rulerRow, matrixRow, statusBar);

  const inspector = el("aside", "sl-col sl-surf sl-inspector");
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
        const lbl = el("div", "sl-row sl-bb sl-cut", b.track?.label ?? trackLabel(b.id));
        lbl.style.height = `${b.height}px`;
        tracksLabels.append(lbl);
      }
    }

    const mmRect = minimapCanvas.getBoundingClientRect();
    if (mmRect.width > 0 && mmRect.height > 0) {
      minimapCanvas.width = Math.max(1, Math.floor(mmRect.width));
      minimapCanvas.height = Math.max(1, Math.floor(mmRect.height));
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
      return `${model.rows[r].id} ${model.rows[r].name}, column ${c}, ${model.at(r, c)} (${res.status === "mapped" ? `residue ${res.value}` : "gap"})`;
    };
    const hov = controller.hoveredCell;
    if (hov && hov.visibleRow < proj.visibleRows.length && hov.visibleCol < proj.visibleCols.length) {
      statusCoord.textContent = fmt(proj.visibleRows[hov.visibleRow], proj.visibleCols[hov.visibleCol]);
    } else if (controller.selection?.kind === "cell") {
      statusCoord.textContent = fmt(controller.selection.origRow, controller.selection.column);
    } else {
      statusCoord.textContent = `${model.source.format.toUpperCase()}, ${proj.visibleRows.length}/${model.rowCount} sequences, ${proj.visibleCols.length}/${model.width} columns`;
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

    const nctx = seqNamesCanvas.getContext("2d");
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
          nctx.fillRect(0, top, GUTTER_W, vp.cellHeight);
          nctx.fillStyle = c[6];
          nctx.fillRect(0, top, 2.5, vp.cellHeight);
        } else if (vr === hovRow) {
          nctx.fillStyle = c[10];
          nctx.fillRect(0, top, GUTTER_W, vp.cellHeight);
        }

        const maxCh = isRef ? 19 : 23;
        nctx.font = `${isRef || isSel ? 600 : 400} 11px ${MONO}`;
        nctx.fillStyle = isSel ? c[6] : c[2];
        const raw = model.rows[origRow].name;
        nctx.fillText(raw.length > maxCh ? `${raw.slice(0, maxCh - 1)}…` : raw, 12, cy, GUTTER_W - (isRef ? 46 : 20));

        if (isRef) {
          const rx = GUTTER_W - 34;
          nctx.strokeStyle = c[6];
          nctx.lineWidth = 1;
          nctx.strokeRect(rx + 0.5, cy - 6.5, 25, 13);
          nctx.fillStyle = c[6];
          nctx.font = `600 9px ${SANS}`;
          nctx.textAlign = "center";
          nctx.fillText("Ref", rx + 13, cy + 0.5);
          nctx.textAlign = "left";
        }
      }
    }

    const rctx = rulerCanvas.getContext("2d");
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
          const pw = Math.max(20, Math.min(vp.cellWidth + 2, 26));
          rctx.fillStyle = c[6];
          fillRR(rctx, cx - pw / 2, 4, pw, 16, 3);
          rctx.fillStyle = isDark ? "#0b1120" : "#ffffff";
          rctx.font = `700 10px ${MONO}`;
          rctx.fillText(String(origCol), cx, 12.5);
          continue;
        }
        if (major) {
          rctx.fillStyle = active ? c[6] : c[3];
          rctx.font = `${active ? 600 : 400} 10px ${MONO}`;
          rctx.fillText(String(origCol), cx, 11);
        }
        if (major || vp.cellWidth >= 10) {
          rctx.strokeStyle = active ? c[6] : c[4];
          rctx.beginPath();
          rctx.moveTo(cx, major ? 19 : 21);
          rctx.lineTo(cx, RULER_H);
          rctx.stroke();
        }
      }
    }
  }

  function renderInspector(): void {
    inspector.textContent = "";
    const isDark = resolveTheme() === "dark";
    const snap = controller.inspectSelection(20, 0);

    if (!snap) {
      const sec = el("div", "sl-col sl-isec");
      sec.append(el("strong", "", dict.inspector), el("p", "sl-muted", dict.noSelection));
      inspector.append(sec);
      return;
    }

    const specSec = el("div", "sl-col sl-isec");
    const spec = el("div", "sl-row sl-spec");
    const swatch = el("div", "sl-row sl-swatch", snap.symbol ?? "–");
    if (controller.model && snap.origRow !== null && snap.column !== null) {
      const cc = resolveCellColor(controller.palette, {
        code: controller.model.codeAt(snap.origRow, snap.column),
        referenceCode: controller.model.codeAt(controller.referenceRow, snap.column),
        columnStats: snap.columnStats ?? undefined,
      });
      if (cc.bg !== "transparent") {
        swatch.style.background = mixTileHex(cc.bg, isDark, false);
        swatch.style.borderColor = mixTileHex(cc.bg, isDark, true);
        swatch.style.color = isDark ? "#eef2f7" : "#0f172a";
      }
    }
    const sInfo = el("div", "sl-col");
    const nameEl = el("strong", "sl-cut", snap.rowName ?? (snap.column !== null ? `Column ${snap.column}` : "Site"));
    if (snap.rowName) nameEl.title = snap.rowName;
    const coordParts: string[] = [];
    if (snap.column !== null) coordParts.push(`Column ${snap.column}`);
    if (snap.residuePosition !== null) coordParts.push(`residue ${snap.residuePosition}`);
    else if (snap.residueReason) coordParts.push(snap.residueReason);
    sInfo.append(nameEl);
    if (coordParts.length > 0) sInfo.append(el("span", "sl-muted", coordParts.join(", ")));
    if (snap.rowId) sInfo.append(el("span", "sl-muted", `Row ${snap.rowId}`));
    spec.append(swatch, sInfo);
    specSec.append(spec);
    inspector.append(specSec);

    if (snap.columnStats) {
      const cs = snap.columnStats;
      const metricsSec = el("div", "sl-col sl-isec");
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
        metricsSec.append(mrow);
      }
      inspector.append(metricsSec);

      const sorted = Object.entries(cs.counts)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && cs.valid > 0) {
        const comp = el("div", "sl-col sl-isec");
        const cHead = el("div", "sl-row sl-head");
        cHead.append(
          el("span", "", isZh ? "位点组成" : "Composition"),
          el("span", "sl-muted", isZh ? `${cs.valid} 残基` : `${cs.valid} residues`),
        );
        const stack = el("div", "sl-row sl-stack");
        const legend = el("div", "sl-row sl-legend");
        const seenHue = new Map<string, number>();
        for (const [aa, count] of sorted.slice(0, 6)) {
          const pct = (count / cs.valid) * 100;
          const hue = logoLetterColor(aa, controller.palette);
          const dup = seenHue.get(hue) ?? 0;
          seenHue.set(hue, dup + 1);
          const op = dup > 0 ? String(Math.max(0.45, 1 - dup * 0.28)) : "";
          const seg = el("i");
          seg.style.flex = `${count} 0 0`;
          seg.style.background = hue;
          if (op) seg.style.opacity = op;
          stack.append(seg);
          const leg = el("span", "sl-row sl-leg");
          const dot = el("i", "sl-dot");
          dot.style.background = hue;
          if (op) dot.style.opacity = op;
          leg.append(dot, `${aa} ${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`);
          legend.append(leg);
        }
        comp.append(cHead, stack, legend);
        inspector.append(comp);
      }

      const kvSec = el("div", "sl-col sl-isec");
      for (const [k, v] of [
        [dict.consensus, cs.consensus ?? "–"],
        [dict.entropy, cs.entropy !== null ? `${cs.entropy.toFixed(2)} bits` : "–"],
      ] as const) {
        const row = el("div", "sl-row sl-kv");
        row.append(el("span", "sl-muted", k), el("span", "", v));
        kvSec.append(row);
      }
      inspector.append(kvSec);
    }

    if (snap.insertionStats?.available && snap.insertionStats.affected > 0) {
      const sec = el("div", "sl-col sl-isec");
      const iHead = el("div", "sl-row sl-head");
      iHead.append(
        el("span", "", dict.insertions),
        el("span", "sl-muted", `${snap.insertionStats.affected} of ${snap.insertionStats.total} (max ${snap.insertionStats.maxLength})`),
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
      const mctx = matrixCanvas.getContext("2d");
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
        const tctx = tracksCanvas.getContext("2d");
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

      if (features.minimap && controller.minimap) {
        const mmCtx = minimapCanvas.getContext("2d");
        if (mmCtx) minimapRenderer.render(mmCtx, controller.minimap, vp, minimapCanvas.width, minimapCanvas.height, c[6]);
      }
      dirtyMatrix = false;
    }

    if (dirtyOverlay) {
      const octx = overlayCanvas.getContext("2d");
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
  window.addEventListener("mousemove", (e) => {
    if (draggingMinimap) navMinimap(e);
  });
  window.addEventListener("mouseup", () => {
    draggingMinimap = false;
  });

  const unsub = controller.subscribe((ev) => {
    if (ev.type === "error") {
      errorBanner.textContent = `[${ev.code}] ${ev.message}`;
      errorBanner.hidden = false;
    } else if (ev.type === "model.ready") {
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

  async function exportPngBlob(dpi: 300 | 600 = 300, overrides?: Partial<FigureSpec>): Promise<Blob> {
    const svgRes = controller.exportSvg(overrides);
    const scale = dpi / 96;
    const outW = Math.min(16_384, Math.max(1, Math.round(svgRes.widthPx * scale)));
    const outH = Math.min(16_384, Math.max(1, Math.round(svgRes.heightPx * scale)));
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
      c.getContext("2d")!.drawImage(img, 0, 0, outW, outH);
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
      .then(() => {
        if (options.tracks) {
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
      unsub();
      matrixRenderer.dispose();
      minimapRenderer.dispose();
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

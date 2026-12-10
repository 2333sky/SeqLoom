import type { PaletteName } from "../core/palettes.ts";
import type { RowSortMode } from "../core/projection.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { injectPngPhysChunk } from "../export/png.ts";
import type { SvgExportResult } from "../export/svg.ts";
import { MatrixCanvasRenderer } from "../renderer/matrix-canvas.ts";
import { MinimapCanvasRenderer, minimapPointToScroll } from "../renderer/minimap-canvas.ts";
import { OverlayCanvasRenderer } from "../renderer/overlay-canvas.ts";
import { TracksCanvasRenderer, type TrackBandRenderSpec } from "../renderer/tracks-canvas.ts";
import type { WorkerPortLike } from "../worker/protocol.ts";
import { ViewerController } from "./controller.ts";
import { resolveI18n, type I18nDictionary } from "./i18n.ts";
import type {
  CreateViewerOptions,
  PresentationMode,
  StateRestoreReport,
  ThemeMode,
  ThemeTokens,
  ViewStateV1,
  ViewerAction,
  ViewerFeatures,
  ViewerListener,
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

const PALETTES: readonly PaletteName[] = [
  "clustal",
  "clustalx",
  "taylor",
  "zappo",
  "hydrophobicity",
  "charge",
  "polarity",
  "conservation",
  "identity",
  "blosum62",
  "monochrome",
];

const SORTS: readonly { value: RowSortMode; label: string }[] = [
  { value: "original", label: "Original" },
  { value: "identity-desc", label: "Identity ↓" },
  { value: "coverage-desc", label: "Coverage ↓" },
  { value: "name-asc", label: "Name A–Z" },
];

const VIEWER_STYLES = `
:host, .sl-root {
  --sl-bg: #ffffff;
  --sl-surface: #f8fafc;
  --sl-text: #0f172a;
  --sl-muted: #475569;
  --sl-border: #cbd5e1;
  --sl-accent: #2563eb;
  --sl-font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --sl-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 320px;
  background: var(--sl-bg);
  color: var(--sl-text);
  font-family: var(--sl-font-sans);
  font-size: 12px;
  box-sizing: border-box;
  border: 1px solid var(--sl-border);
  border-radius: 6px;
  overflow: hidden;
  user-select: none;
}
.sl-root[data-theme="dark"] {
  --sl-bg: #0f172a;
  --sl-surface: #1e293b;
  --sl-text: #f8fafc;
  --sl-muted: #94a3b8;
  --sl-border: #334155;
  --sl-accent: #60a5fa;
}
.sl-root * { box-sizing: border-box; }
.sl-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: var(--sl-surface);
  border-bottom: 1px solid var(--sl-border);
  flex-wrap: wrap;
}
.sl-brand { font-weight: 700; font-size: 13px; letter-spacing: -0.01em; margin-right: 4px; }
.sl-badge {
  font-family: var(--sl-font-mono);
  font-size: 11px;
  color: var(--sl-muted);
  padding: 2px 6px;
  border: 1px solid var(--sl-border);
  border-radius: 4px;
}
.sl-spacer { flex: 1; }
.sl-btn {
  background: var(--sl-bg);
  color: var(--sl-text);
  border: 1px solid var(--sl-border);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}
.sl-btn:hover { border-color: var(--sl-accent); }
.sl-btn-primary { background: var(--sl-accent); color: #ffffff; border-color: var(--sl-accent); }
.sl-select, .sl-input {
  background: var(--sl-bg);
  color: var(--sl-text);
  border: 1px solid var(--sl-border);
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 11px;
}
.sl-body {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
  overflow: hidden;
}
.sl-sidebar {
  width: 224px;
  flex-shrink: 0;
  background: var(--sl-surface);
  border-right: 1px solid var(--sl-border);
  padding: 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sl-sidebar[hidden] { display: none; }
.sl-field { display: flex; flex-direction: column; gap: 4px; }
.sl-field label { font-size: 11px; font-weight: 600; color: var(--sl-muted); }
.sl-check-row { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.sl-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
.sl-minimap-bar {
  height: 34px;
  border-bottom: 1px solid var(--sl-border);
  background: var(--sl-surface);
  padding: 3px 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.sl-minimap-bar[hidden] { display: none; }
.sl-minimap-canvas { width: 100%; height: 26px; cursor: pointer; border-radius: 3px; border: 1px solid var(--sl-border); }
.sl-tracks-row {
  display: flex;
  border-bottom: 1px solid var(--sl-border);
  background: var(--sl-surface);
}
.sl-tracks-labels {
  width: 148px;
  flex-shrink: 0;
  border-right: 1px solid var(--sl-border);
  font-size: 10px;
  color: var(--sl-muted);
  display: flex;
  flex-direction: column;
}
.sl-track-label-item {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 8px;
  border-bottom: 1px solid var(--sl-border);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sl-tracks-canvas-wrap { flex: 1; min-width: 0; overflow: hidden; }
.sl-ruler-row {
  height: 20px;
  display: flex;
  border-bottom: 1px solid var(--sl-border);
  background: var(--sl-surface);
}
.sl-ruler-corner {
  width: 148px;
  flex-shrink: 0;
  border-right: 1px solid var(--sl-border);
  font-size: 10px;
  color: var(--sl-muted);
  display: flex;
  align-items: center;
  padding-left: 8px;
  font-weight: 600;
}
.sl-ruler-canvas-wrap { flex: 1; min-width: 0; overflow: hidden; }
.sl-matrix-row {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
  overflow: hidden;
}
.sl-seq-names {
  width: 148px;
  flex-shrink: 0;
  border-right: 1px solid var(--sl-border);
  background: var(--sl-surface);
  overflow: hidden;
  position: relative;
}
.sl-viewport-stage {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow: hidden;
  outline: none;
  cursor: crosshair;
}
.sl-viewport-stage:focus-visible { box-shadow: inset 0 0 0 2px var(--sl-accent); }
.sl-canvas-layer { position: absolute; top: 0; left: 0; width: 100%; height: 100%; }
.sl-overlay-layer { pointer-events: none; }
.sl-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--sl-muted);
  padding: 24px;
  text-align: center;
}
.sl-inspector {
  width: 256px;
  flex-shrink: 0;
  background: var(--sl-surface);
  border-left: 1px solid var(--sl-border);
  padding: 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  user-select: text;
}
.sl-inspector[hidden] { display: none; }
.sl-root[data-presentation="compact"] .sl-body { flex-direction: column; }
.sl-root[data-presentation="compact"] .sl-sidebar { display: none; }
.sl-root[data-presentation="compact"] .sl-inspector {
  width: 100%;
  max-height: 190px;
  border-left: none;
  border-top: 1px solid var(--sl-border);
}
.sl-root[data-presentation="embedded"] .sl-sidebar { display: none; }
.sl-kv { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; padding: 2px 0; border-bottom: 1px dashed var(--sl-border); }
.sl-kv-k { color: var(--sl-muted); }
.sl-kv-v { font-family: var(--sl-font-mono); font-weight: 600; word-break: break-all; }
.sl-ins-list { display: flex; flex-direction: column; gap: 3px; font-family: var(--sl-font-mono); font-size: 11px; }
.sl-ins-item { padding: 3px 5px; border: 1px solid var(--sl-border); border-radius: 3px; background: var(--sl-bg); word-break: break-all; }
.sl-error-banner {
  background: #fef2f2;
  color: #991b1b;
  border-bottom: 1px solid #fecaca;
  padding: 5px 10px;
  font-size: 11px;
}
.sl-error-banner[hidden] { display: none; }
`;

function applyThemeTokens(el: HTMLElement, tokens?: ThemeTokens): void {
  if (!tokens) return;
  if (tokens.bg) el.style.setProperty("--sl-bg", tokens.bg);
  if (tokens.surface) el.style.setProperty("--sl-surface", tokens.surface);
  if (tokens.text) el.style.setProperty("--sl-text", tokens.text);
  if (tokens.muted) el.style.setProperty("--sl-muted", tokens.muted);
  if (tokens.border) el.style.setProperty("--sl-border", tokens.border);
  if (tokens.accent) el.style.setProperty("--sl-accent", tokens.accent);
  if (tokens.fontMono) el.style.setProperty("--sl-font-mono", tokens.fontMono);
  if (tokens.fontSans) el.style.setProperty("--sl-font-sans", tokens.fontSans);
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

/**
 * Mounts an interactive, framework-agnostic SeqLoom Viewer into `container`.
 * Supports Studio 3-column, Embedded, Compact, and Auto layouts on a single Controller.
 */
export function createViewer(
  container: HTMLElement,
  options: CreateViewerOptions = {},
): SeqLoomViewerInstance {
  const dict: I18nDictionary = resolveI18n(options.locale ?? "en", options.i18n);
  const features: Required<ViewerFeatures> = {
    filePicker: options.features?.filePicker ?? true,
    sidebar: options.features?.sidebar ?? true,
    inspector: options.features?.inspector ?? true,
    export: options.features?.export ?? true,
    minimap: options.features?.minimap ?? true,
    tracks: options.features?.tracks ?? true,
  };

  // Resolve real Web Worker (P0 #4): supports injected port/factory, embedded offline Studio blob worker,
  // module worker, or explicit "none" / CSP fallback (controller.workerActive reflects truth).
  let workerPort: WorkerPortLike | null = null;
  let ownsWorker = true;
  let workerBlobUrl: string | null = null;

  if (options.worker === "none") {
    workerPort = null;
  } else if (typeof options.worker === "function") {
    workerPort = options.worker();
    ownsWorker = true;
  } else if (options.worker !== undefined) {
    workerPort = options.worker;
    ownsWorker = false;
  } else if (typeof Worker !== "undefined") {
    const embeddedSrc = (globalThis as unknown as { __SEQLOOM_WORKER_SRC__?: string }).__SEQLOOM_WORKER_SRC__;
    if (typeof embeddedSrc === "string" && embeddedSrc.length > 0 && typeof Blob !== "undefined") {
      try {
        workerBlobUrl = URL.createObjectURL(new Blob([embeddedSrc], { type: "text/javascript" }));
        workerPort = new Worker(workerBlobUrl) as unknown as WorkerPortLike;
        ownsWorker = true;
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
        ownsWorker = true;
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

  const matrixRenderer = new MatrixCanvasRenderer();
  const overlayRenderer = new OverlayCanvasRenderer();
  const tracksRenderer = new TracksCanvasRenderer();
  const minimapRenderer = new MinimapCanvasRenderer();

  // Style injection (scoped once inside container or ShadowRoot)
  const styleEl = document.createElement("style");
  styleEl.textContent = VIEWER_STYLES;

  const root = el("div", "sl-root");
  applyThemeTokens(root, options.themeTokens);

  // Error banner
  const errorBanner = el("div", "sl-error-banner");
  errorBanner.hidden = true;

  // Toolbar
  const toolbar = el("div", "sl-toolbar");
  const brand = el("span", "sl-brand", dict.title);
  const statsBadge = el("span", "sl-badge", dict.noAlignment);
  toolbar.append(brand, statsBadge);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".a3m,.fasta,.fa,.afa,.aln,.clustal,.sto,.stockholm,.gz";
  fileInput.hidden = true;

  const openBtn = el("button", "sl-btn sl-btn-primary", dict.importFile);
  openBtn.type = "button";
  if (features.filePicker) {
    openBtn.addEventListener("click", () => fileInput.click());
    toolbar.append(openBtn, fileInput);
  }

  const paletteSelect = el("select", "sl-select");
  paletteSelect.setAttribute("aria-label", dict.palette);
  for (const p of PALETTES) {
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = p;
    paletteSelect.appendChild(opt);
  }
  paletteSelect.value = controller.palette;
  paletteSelect.addEventListener("change", () => {
    controller.dispatch({ type: "setPalette", palette: paletteSelect.value as PaletteName });
  });
  toolbar.append(paletteSelect);

  const zoomOutBtn = el("button", "sl-btn", "−");
  zoomOutBtn.title = dict.zoomOut;
  zoomOutBtn.addEventListener("click", () => {
    controller.viewport.zoomAt(0.75, 0.85, controller.viewport.viewportWidth / 2, controller.viewport.viewportHeight / 2);
    scheduleRender();
  });
  const zoomInBtn = el("button", "sl-btn", "+");
  zoomInBtn.title = dict.zoomIn;
  zoomInBtn.addEventListener("click", () => {
    controller.viewport.zoomAt(1.33, 1.18, controller.viewport.viewportWidth / 2, controller.viewport.viewportHeight / 2);
    scheduleRender();
  });
  const resetZoomBtn = el("button", "sl-btn", dict.resetZoom);
  resetZoomBtn.addEventListener("click", () => {
    controller.dispatch({ type: "setZoom", cellWidth: 14, cellHeight: 18 });
  });
  toolbar.append(zoomOutBtn, zoomInBtn, resetZoomBtn);

  toolbar.append(el("span", "sl-spacer"));

  const themeBtn = el("button", "sl-btn", "◐");
  themeBtn.title = dict.theme;
  themeBtn.addEventListener("click", () => {
    const next: ThemeMode = controller.theme === "dark" ? "light" : "dark";
    controller.dispatch({ type: "setTheme", theme: next });
  });
  toolbar.append(themeBtn);

  let sidebarCollapsed = !features.sidebar;
  let inspectorCollapsed = !features.inspector;

  const toggleSidebarBtn = el("button", "sl-btn", dict.controls);
  toggleSidebarBtn.addEventListener("click", () => {
    sidebarCollapsed = !sidebarCollapsed;
    syncLayoutChrome();
  });
  const toggleInspectorBtn = el("button", "sl-btn", dict.inspector);
  toggleInspectorBtn.addEventListener("click", () => {
    inspectorCollapsed = !inspectorCollapsed;
    syncLayoutChrome();
  });
  if (features.sidebar) toolbar.append(toggleSidebarBtn);
  if (features.inspector) toolbar.append(toggleInspectorBtn);

  // Body: Sidebar + Center + Inspector
  const body = el("div", "sl-body");

  // Left Sidebar
  const sidebar = el("aside", "sl-sidebar");
  const searchField = el("div", "sl-field");
  searchField.append(el("label", "", dict.searchPlaceholder));
  const searchInput = el("input", "sl-input");
  searchInput.placeholder = dict.searchPlaceholder;
  searchInput.addEventListener("input", () => {
    const val = searchInput.value.trim();
    controller.dispatch({
      type: "setFilter",
      filter: { ...controller.filter, nameQuery: val || undefined },
    });
  });
  searchField.append(searchInput);

  const sortField = el("div", "sl-field");
  sortField.append(el("label", "", dict.sort));
  const sortSelect = el("select", "sl-select");
  for (const s of SORTS) {
    const opt = document.createElement("option");
    opt.value = s.value;
    opt.textContent = s.label;
    sortSelect.appendChild(opt);
  }
  sortSelect.addEventListener("change", () => {
    controller.dispatch({ type: "setSort", sort: sortSelect.value as RowSortMode });
  });
  sortField.append(sortSelect);

  const refField = el("div", "sl-field");
  refField.append(el("label", "", dict.reference));
  const refSelect = el("select", "sl-select");
  refSelect.addEventListener("change", () => {
    if (refSelect.value) controller.dispatch({ type: "setReference", rowId: refSelect.value });
  });
  refField.append(refSelect);

  const tracksField = el("div", "sl-field");
  tracksField.append(el("label", "", dict.tracks));
  const builtInChecks = new Map<string, HTMLInputElement>();
  for (const tid of ["logo", "conservation", "coverage", "insertion"] as const) {
    const row = el("label", "sl-check-row");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = controller.builtInTracks.includes(tid);
    cb.addEventListener("change", () => {
      controller.dispatch({ type: "track.setBuiltIn", id: tid, visible: cb.checked });
    });
    builtInChecks.set(tid, cb);
    row.append(cb, document.createTextNode(tid));
    tracksField.append(row);
  }

  sidebar.append(searchField, sortField, refField, tracksField);

  if (features.export) {
    const expField = el("div", "sl-field");
    const expSvgBtn = el("button", "sl-btn", dict.exportSvg);
    expSvgBtn.addEventListener("click", () => {
      if (!controller.model) return;
      const res = controller.exportSvg();
      triggerDownload(new Blob([res.svg], { type: "image/svg+xml" }), "seqloom-figure.svg");
    });
    const expPngBtn = el("button", "sl-btn", `${dict.exportPng} (300 DPI)`);
    expPngBtn.addEventListener("click", async () => {
      if (!controller.model) return;
      const blob = await exportPngBlob(300);
      triggerDownload(blob, "seqloom-figure-300dpi.png");
    });
    expField.append(expSvgBtn, expPngBtn);
    sidebar.append(expField);
  }

  // Center Workspace
  const center = el("div", "sl-center");

  // Minimap bar
  const minimapBar = el("div", "sl-minimap-bar");
  const minimapCanvas = el("canvas", "sl-minimap-canvas");
  minimapBar.append(minimapCanvas);
  if (!features.minimap) minimapBar.hidden = true;

  // Tracks band
  const tracksRow = el("div", "sl-tracks-row");
  const tracksLabels = el("div", "sl-tracks-labels");
  const tracksCanvasWrap = el("div", "sl-tracks-canvas-wrap");
  const tracksCanvas = document.createElement("canvas");
  tracksCanvasWrap.append(tracksCanvas);
  tracksRow.append(tracksLabels, tracksCanvasWrap);

  // Ruler row
  const rulerRow = el("div", "sl-ruler-row");
  const rulerCorner = el("div", "sl-ruler-corner", dict.rowsLabel);
  const rulerCanvasWrap = el("div", "sl-ruler-canvas-wrap");
  const rulerCanvas = document.createElement("canvas");
  rulerCanvasWrap.append(rulerCanvas);
  rulerRow.append(rulerCorner, rulerCanvasWrap);

  // Matrix row: Frozen Sequence Names + Dual Canvas Stage
  const matrixRow = el("div", "sl-matrix-row");
  const seqNamesCanvas = document.createElement("canvas");
  const seqNamesWrap = el("div", "sl-seq-names");
  seqNamesWrap.append(seqNamesCanvas);

  const stage = el("div", "sl-viewport-stage");
  stage.tabIndex = 0;
  stage.setAttribute("role", "grid");
  stage.setAttribute("aria-label", "Multiple Sequence Alignment Matrix");

  const matrixCanvas = el("canvas", "sl-canvas-layer");
  const overlayCanvas = el("canvas", "sl-canvas-layer sl-overlay-layer");
  const emptyPrompt = el("div", "sl-empty");
  emptyPrompt.append(el("strong", "", dict.noAlignment), el("span", "", dict.dropPrompt));
  stage.append(matrixCanvas, overlayCanvas, emptyPrompt);

  matrixRow.append(seqNamesWrap, stage);
  center.append(minimapBar, tracksRow, rulerRow, matrixRow);

  // Right Site Inspector
  const inspector = el("aside", "sl-inspector");
  inspector.setAttribute("aria-label", dict.inspector);

  body.append(sidebar, center, inspector);
  root.append(toolbar, errorBanner, body);
  container.append(styleEl, root);

  // File load handler (FilePicker & Drag-and-drop)
  const loadLocalFile = async (file: File): Promise<void> => {
    const ext = file.name.toLowerCase();
    const format =
      ext.endsWith(".a3m") || ext.endsWith(".a3m.gz")
        ? "a3m"
        : ext.endsWith(".fa") || ext.endsWith(".fasta") || ext.endsWith(".afa") || ext.endsWith(".fasta.gz")
          ? "fasta"
          : ext.endsWith(".aln") || ext.endsWith(".clustal")
            ? "clustal"
            : ext.endsWith(".sto") || ext.endsWith(".stockholm")
              ? "stockholm"
              : "auto";
    try {
      await controller.load(file, { format });
    } catch {
      // Error banner is updated via controller "error" event
    }
  };

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void loadLocalFile(file);
    fileInput.value = "";
  });

  root.addEventListener("dragover", (e) => {
    if (!features.filePicker) return;
    e.preventDefault();
  });
  root.addEventListener("drop", (e) => {
    if (!features.filePicker) return;
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) void loadLocalFile(file);
  });

  // Rendering scheduler (rAF coalesced)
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

  function resolveEffectiveTheme(): "light" | "dark" {
    if (controller.theme === "dark") return "dark";
    if (controller.theme === "light") return "light";
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function syncLayoutChrome(): void {
    const resolved = controller.resolvedPresentation;
    root.dataset.presentation = resolved;
    root.dataset.theme = resolveEffectiveTheme();
    sidebar.hidden = sidebarCollapsed || resolved !== "studio" || !features.sidebar;
    inspector.hidden = inspectorCollapsed || !features.inspector;
    syncCanvasSizes();
    scheduleRender(true, true, true);
  }

  function getActiveTrackBands(): TrackBandRenderSpec[] {
    if (!features.tracks || !controller.model) return [];
    const bands: TrackBandRenderSpec[] = [];
    for (const id of controller.builtInTracks) {
      if (id === "insertion" && controller.model.source.format !== "a3m") continue;
      bands.push({ id, kind: id, height: id === "logo" ? 44 : 22 });
    }
    for (const t of controller.model.embeddedTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 18, track: t });
    }
    for (const t of controller.externalTracks) {
      if (t.visible !== false) bands.push({ id: t.id, kind: "external", height: t.height ?? 22, track: t });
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
    const prevPres = root.dataset.presentation;
    const nextPres = controller.presentation === "auto"
      ? (rootW >= 1100 ? "studio" : rootW >= 760 ? "embedded" : "compact")
      : controller.presentation;
    if (prevPres !== nextPres) {
      controller.setContainerSize(rootW, vw, vh, dpr);
    }

    matrixCanvas.width = Math.round(vw * dpr);
    matrixCanvas.height = Math.round(vh * dpr);
    overlayCanvas.width = Math.round(vw * dpr);
    overlayCanvas.height = Math.round(vh * dpr);

    seqNamesCanvas.width = Math.round(148 * dpr);
    seqNamesCanvas.height = Math.round(vh * dpr);
    seqNamesCanvas.style.width = "148px";
    seqNamesCanvas.style.height = `${vh}px`;

    rulerCanvas.width = Math.round(vw * dpr);
    rulerCanvas.height = Math.round(20 * dpr);
    rulerCanvas.style.width = `${vw}px`;
    rulerCanvas.style.height = "20px";

    const bands = getActiveTrackBands();
    const tracksH = bands.reduce((sum, b) => sum + b.height, 0);
    tracksRow.hidden = tracksH === 0;
    if (tracksH > 0) {
      tracksCanvas.width = Math.round(vw * dpr);
      tracksCanvas.height = Math.round(tracksH * dpr);
      tracksCanvas.style.width = `${vw}px`;
      tracksCanvas.style.height = `${tracksH}px`;
      tracksLabels.textContent = "";
      for (const b of bands) {
        const lbl = el("div", "sl-track-label-item", b.track?.label ?? b.id);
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

  function renderSeqNamesAndRuler(): void {
    const model = controller.model;
    const proj = controller.projection;
    if (!model || !proj) return;
    const vp = controller.viewport;
    const dpr = vp.dpr;
    const isDark = resolveEffectiveTheme() === "dark";
    const textCol = isDark ? "#f8fafc" : "#0f172a";
    const mutedCol = isDark ? "#94a3b8" : "#475569";

    // Frozen Sequence Names
    const nctx = seqNamesCanvas.getContext("2d");
    if (nctx) {
      nctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      nctx.clearRect(0, 0, 148, vp.viewportHeight);
      const range = vp.getVisibleRange();
      nctx.font = `11px ui-monospace, SFMono-Regular, Menlo, monospace`;
      nctx.textBaseline = "middle";
      for (let vr = range.rowStart; vr < range.rowEnd; vr++) {
        const origRow = proj.visibleRows[vr];
        const y = vp.rowToViewportY(vr) + vp.cellHeight / 2;
        const isRef = origRow === controller.referenceRow;
        nctx.fillStyle = isRef ? (isDark ? "#60a5fa" : "#2563eb") : textCol;
        const name = model.rows[origRow].name;
        const label = name.length > 18 ? `${name.slice(0, 17)}…` : name;
        nctx.fillText(label, 8, y);
      }
    }

    // Ruler
    const rctx = rulerCanvas.getContext("2d");
    if (rctx) {
      rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rctx.clearRect(0, 0, vp.viewportWidth, 20);
      const range = vp.getVisibleRange();
      const step = vp.cellWidth >= 12 ? 5 : vp.cellWidth >= 5 ? 10 : 50;
      rctx.fillStyle = mutedCol;
      rctx.strokeStyle = mutedCol;
      rctx.font = `10px ui-monospace, SFMono-Regular, Menlo, monospace`;
      rctx.textAlign = "center";
      for (let vc = range.colStart; vc < range.colEnd; vc++) {
        const origCol = proj.visibleCols[vc];
        if (origCol === 1 || origCol % step === 0) {
          const cx = vp.colToViewportX(vc) + vp.cellWidth / 2;
          rctx.fillText(String(origCol), cx, 12);
          rctx.beginPath();
          rctx.moveTo(cx, 15);
          rctx.lineTo(cx, 20);
          rctx.stroke();
        }
      }
    }
  }

  function renderInspector(): void {
    inspector.textContent = "";
    const heading = el("strong", "", dict.inspector);
    inspector.append(heading);
    const snap = controller.inspectSelection(20, 0);
    if (!snap) {
      inspector.append(el("p", "", dict.noSelection));
      return;
    }

    const addKv = (k: string, v: string): void => {
      const row = el("div", "sl-kv");
      row.append(el("span", "sl-kv-k", k), el("span", "sl-kv-v", v));
      inspector.append(row);
    };

    if (snap.rowId) addKv("Row", `${snap.rowId} (${snap.rowName})`);
    if (snap.column !== null) addKv(dict.matchColumn, String(snap.column));
    if (snap.symbol !== null) addKv("Symbol", snap.symbol);
    if (snap.residuePosition !== null) addKv(dict.residuePosition, String(snap.residuePosition));
    else if (snap.residueReason) addKv(dict.residuePosition, `unmapped (${snap.residueReason})`);

    if (snap.columnStats) {
      const cs = snap.columnStats;
      addKv(dict.consensus, cs.consensus ?? "—");
      addKv(dict.conservation, `${(cs.conservation * 100).toFixed(1)}%`);
      addKv(dict.coverage, `${(cs.nonGapCoverage * 100).toFixed(1)}%`);
      addKv(dict.entropy, cs.entropy !== null ? `${cs.entropy.toFixed(2)} bits` : "unavailable");
    }

    if (snap.insertionStats?.available && snap.insertionStats.affected > 0) {
      addKv(
        dict.insertions,
        `${snap.insertionStats.affected}/${snap.insertionStats.total} (mean ${snap.insertionStats.meanLength?.toFixed(1)}, max ${snap.insertionStats.maxLength})`,
      );
      const list = el("div", "sl-ins-list");
      for (const entry of snap.insertionEntries) {
        list.append(el("div", "sl-ins-item", `${entry.rowId} (${entry.rowName}): ${entry.sequence}`));
      }
      if (snap.totalInsertionEntries > snap.insertionEntries.length) {
        list.append(el("span", "sl-kv-k", `+ ${snap.totalInsertionEntries - snap.insertionEntries.length} more rows`));
      }
      inspector.append(list);
    }
  }

  function paintNow(): void {
    const model = controller.model;
    const proj = controller.projection;
    emptyPrompt.hidden = model !== null;

    if (!model || !proj) {
      if (dirtyInspector) {
        renderInspector();
        dirtyInspector = false;
      }
      return;
    }

    if (dirtyMatrix) {
      const mctx = matrixCanvas.getContext("2d");
      if (mctx) {
        matrixRenderer.render(mctx, {
          model,
          projection: proj,
          viewport: controller.viewport,
          palette: controller.palette,
          referenceRow: controller.referenceRow,
          summary: controller.summary,
          backgroundColor: resolveEffectiveTheme() === "dark" ? "#0f172a" : "#ffffff",
        });
      }

      renderSeqNamesAndRuler();

      const bands = getActiveTrackBands();
      if (bands.length > 0) {
        const tctx = tracksCanvas.getContext("2d");
        if (tctx) {
          tracksRenderer.render(tctx, {
            model,
            projection: proj,
            viewport: controller.viewport,
            bands,
            summary: controller.summary,
            palette: controller.palette,
            logoMode: controller.logoMode,
            backgroundColor: resolveEffectiveTheme() === "dark" ? "#1e293b" : "#f8fafc",
            borderColor: resolveEffectiveTheme() === "dark" ? "#334155" : "#cbd5e1",
          });
        }
      }

      if (features.minimap && controller.minimap) {
        const mmCtx = minimapCanvas.getContext("2d");
        if (mmCtx) {
          minimapRenderer.render(
            mmCtx,
            controller.minimap,
            controller.viewport,
            minimapCanvas.width,
            minimapCanvas.height,
          );
        }
      }
      dirtyMatrix = false;
    }

    if (dirtyOverlay) {
      const octx = overlayCanvas.getContext("2d");
      if (octx) {
        overlayRenderer.render(octx, controller.viewport, proj, {
          selection: controller.selection,
          focusedCell: controller.focusedCell,
          hoveredCell: controller.hoveredCell,
        });
      }
      dirtyOverlay = false;
    }

    if (dirtyInspector) {
      renderInspector();
      dirtyInspector = false;
    }
  }

  // Stage pointer & wheel interactions
  stage.addEventListener("wheel", (e) => {
    if (!controller.model) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rect = stage.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      controller.viewport.zoomAt(factor, factor, e.clientX - rect.left, e.clientY - rect.top);
    } else {
      controller.viewport.setScroll(
        controller.viewport.scrollX + e.deltaX,
        controller.viewport.scrollY + e.deltaY,
      );
    }
    scheduleRender(true, true, false);
  }, { passive: false });

  stage.addEventListener("mousemove", (e) => {
    if (!controller.model || !controller.projection) return;
    const rect = stage.getBoundingClientRect();
    const hit = controller.viewport.pointToCell(
      e.clientX - rect.left,
      e.clientY - rect.top,
      controller.model,
      controller.projection,
    );
    controller.setHoveredCell(hit ? { visibleRow: hit.visibleRow, visibleCol: hit.visibleCol } : null);
    // Hover updates ONLY the overlay layer — 0 main matrix redraws!
    scheduleRender(false, true, false);
  });

  stage.addEventListener("mouseleave", () => {
    controller.setHoveredCell(null);
    scheduleRender(false, true, false);
  });

  stage.addEventListener("click", (e) => {
    if (!controller.model || !controller.projection) return;
    stage.focus();
    const rect = stage.getBoundingClientRect();
    const hit = controller.viewport.pointToCell(
      e.clientX - rect.left,
      e.clientY - rect.top,
      controller.model,
      controller.projection,
    );
    if (hit) {
      controller.selectFromUser({ kind: "cell", origRow: hit.origRow, column: hit.origCol });
    }
  });

  // Keyboard navigation
  stage.addEventListener("keydown", (e) => {
    if (!controller.model) return;
    switch (e.key) {
      case "ArrowRight":
        e.preventDefault();
        controller.moveFocus(0, 1);
        break;
      case "ArrowLeft":
        e.preventDefault();
        controller.moveFocus(0, -1);
        break;
      case "ArrowDown":
        e.preventDefault();
        controller.moveFocus(1, 0);
        break;
      case "ArrowUp":
        e.preventDefault();
        controller.moveFocus(-1, 0);
        break;
      case "PageDown":
        e.preventDefault();
        controller.moveFocus(15, 0);
        break;
      case "PageUp":
        e.preventDefault();
        controller.moveFocus(-15, 0);
        break;
      case "Home":
        e.preventDefault();
        controller.moveFocus(0, -100000);
        break;
      case "End":
        e.preventDefault();
        controller.moveFocus(0, 100000);
        break;
      case "Escape":
        e.preventDefault();
        controller.selectFromUser(null);
        break;
    }
  });

  // Minimap click/drag navigation
  let draggingMinimap = false;
  const navigateMinimap = (e: MouseEvent): void => {
    const rect = minimapCanvas.getBoundingClientRect();
    const target = minimapPointToScroll(
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width,
      rect.height,
      controller.viewport,
    );
    controller.viewport.setScroll(target.scrollX, target.scrollY);
    scheduleRender(true, true, false);
  };
  minimapCanvas.addEventListener("mousedown", (e) => {
    draggingMinimap = true;
    navigateMinimap(e);
  });
  window.addEventListener("mousemove", (e) => {
    if (draggingMinimap) navigateMinimap(e);
  });
  window.addEventListener("mouseup", () => {
    draggingMinimap = false;
  });

  // Subscribe to controller events
  const unsub = controller.subscribe((ev) => {
    if (ev.type === "error") {
      errorBanner.textContent = `[${ev.code}] ${ev.message}`;
      errorBanner.hidden = false;
    } else if (ev.type === "model.ready") {
      errorBanner.hidden = true;
      statsBadge.textContent = `${ev.format.toUpperCase()} · ${ev.rowCount} × ${ev.width}`;
      // Populate reference selector (bounded to first 200 rows for snappy DOM)
      refSelect.textContent = "";
      const model = controller.model!;
      const cap = Math.min(model.rowCount, 200);
      for (let i = 0; i < cap; i++) {
        const opt = document.createElement("option");
        opt.value = model.rows[i].id;
        opt.textContent = `${model.rows[i].id}: ${model.rows[i].name}`;
        refSelect.appendChild(opt);
      }
      for (const [tid, cb] of builtInChecks) {
        cb.checked = controller.builtInTracks.includes(tid as "logo" | "conservation" | "coverage" | "insertion");
      }
      syncCanvasSizes();
      scheduleRender(true, true, true);
    } else if (ev.type === "selection.changed") {
      scheduleRender(false, true, true);
    } else if (ev.type === "view.changed" || ev.type === "tracks.changed") {
      paletteSelect.value = controller.palette;
      syncLayoutChrome();
    }
  });

  // Observe container resize for responsive Auto presentation
  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      syncLayoutChrome();
    });
    resizeObserver.observe(root);
  }

  // Browser-side PNG export (renders SVG onto Canvas + injects exact pHYs DPI chunk!)
  async function exportPngBlob(dpi: 300 | 600 = 300, overrides?: Partial<FigureSpec>): Promise<Blob> {
    const svgRes = controller.exportSvg(overrides);
    const scale = dpi / 96;
    const outW = Math.min(16_384, Math.max(1, Math.round(svgRes.widthPx * scale)));
    const outH = Math.min(16_384, Math.max(1, Math.round(svgRes.heightPx * scale)));

    const svgBlob = new Blob([svgRes.svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error("Failed to rasterize SVG in browser"));
        i.src = url;
      });
      const c = document.createElement("canvas");
      c.width = outW;
      c.height = outH;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, outW, outH);
      const rawBlob = await new Promise<Blob>((resolve, reject) => {
        c.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas toBlob failed"))), "image/png");
      });
      const buf = new Uint8Array(await rawBlob.arrayBuffer());
      const withPhys = injectPngPhysChunk(buf, dpi);
      return new Blob([withPhys.buffer as ArrayBuffer], { type: "image/png" });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Initial sync & optional immediate load
  syncLayoutChrome();
  if (options.source !== undefined) {
    void controller
      .load(options.source, { format: options.format ?? "auto" })
      .then(() => {
        if (options.tracks) {
          for (const t of options.tracks) controller.dispatch({ type: "track.add", track: t });
        }
      })
      .catch(() => {
        // Error banner & subscribers are notified by controller's "error" event
      });
  }

  return {
    controller,
    root,
    dispatch: (action) => controller.dispatch(action),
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

import { originals } from "./original.ts";
import { SeqLoomError } from "../core/errors.ts";
import { AlignmentModel, PARSED_IDENTITY_VERSION, type Format } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import {
  buildProjection,
  createIdentityProjection,
  type Projection,
  type RowSortMode,
} from "../core/projection.ts";
import {
  columnStatistics,
  insertionStatistics,
  type ColumnStatistics,
  type InsertionBoundaryStatistics,
  type LogoHeightMode,
} from "../core/statistics.ts";
import { validateTrack, type TrackSpec } from "../core/tracks.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { renderFigureSvg, type SvgExportResult } from "../export/svg.ts";
import type { ParseOptions } from "../parsers/limits.ts";
import type { SelectionTarget } from "../renderer/overlay-canvas.ts";
import { ViewportGeometry } from "../renderer/viewport.ts";
import { AlignmentWorkerClient } from "../worker/client.ts";
import { computeCompactColumnSummary, computeMinimapBitmap } from "../worker/compute.ts";
import type {
  CompactColumnSummary,
  CompactReferenceStats,
  MinimapBitmap,
  WorkerPortLike,
} from "../worker/protocol.ts";
import {
  resolvePresentationForWidth,
  type PresentationMode,
  type ResolvedPresentation,
  type StateRestoreReport,
  type ThemeMode,
  type ViewStateV1,
  type ViewerAction,
  type ViewerEvent,
  type ViewerFilterState,
  type ViewerListener,
  type ViewerSourceInput,
} from "./types.ts";

export interface SiteInspectionSnapshot {
  readonly origRow: number | null;
  readonly rowId: string | null;
  readonly rowName: string | null;
  readonly column: number | null;
  readonly symbol: string | null;
  readonly residuePosition: number | null;
  readonly residueReason?: string;
  readonly columnStats: ColumnStatistics | null;
  readonly insertionBoundary: number | null;
  readonly insertionStats: InsertionBoundaryStatistics | null;
  /** Paginated actual A3M insertion strings at the inspected boundary. */
  readonly insertionEntries: readonly { readonly rowId: string; readonly rowName: string; readonly sequence: string }[];
  readonly totalInsertionEntries: number;
}

export interface ControllerOptions {
  readonly workerPort?: WorkerPortLike | null;
  readonly ownsWorker?: boolean;
  readonly presentation?: PresentationMode;
  readonly theme?: ThemeMode;
  readonly palette?: PaletteName;
  readonly logoMode?: LogoHeightMode;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
  readonly dpr?: number;
}

type BuiltInTrackId = "logo" | "conservation" | "coverage" | "insertion";

// Keep the canonical arrays private. Each view receives its own transferable snapshot.
const summaries = new WeakMap<AlignmentModel, CompactColumnSummary>();

/**
 * Pure, DOM-free ViewerController owning reactive ViewState, ViewportGeometry,
 * Projection, Tracks, Selection, Keyboard Navigation, and ViewState@1 persistence.
 * Layout switches and resizes NEVER reload the model or reset user state.
 */
export class ViewerController {
  readonly viewport: ViewportGeometry;

  readonly #workerClient: AlignmentWorkerClient;
  readonly #listeners = new Set<ViewerListener>();

  #model: AlignmentModel | null = null;
  #borrowedModel = false;
  #projection: Projection | null = null;
  #summary: CompactColumnSummary | null = null;
  #minimap: MinimapBitmap | null = null;
  #refStats: CompactReferenceStats | null = null;

  #generation = 0;
  #loading = false;
  #disposed = false;

  #presentation: PresentationMode;
  #containerWidth: number;
  #theme: ThemeMode;
  #palette: PaletteName;
  #logoMode: LogoHeightMode;
  #referenceRow = 0;
  #sort: RowSortMode = "original";
  #filter: ViewerFilterState = {};

  #builtInTracks = new Set<BuiltInTrackId>(["logo", "conservation", "coverage"]);
  #externalTracks: TrackSpec[] = [];

  #selection: SelectionTarget | null = null;
  #focusedCell: { origRow: number; column: number } | null = null;
  #hoveredCell: { visibleRow: number; visibleCol: number } | null = null;

  constructor(options: ControllerOptions = {}) {
    this.#workerClient = new AlignmentWorkerClient(
      options.workerPort ?? null,
      options.ownsWorker ?? true,
    );
    this.#presentation = options.presentation ?? "auto";
    this.#containerWidth = options.viewportWidth ?? 1200;
    this.#theme = options.theme ?? "light";
    this.#palette = options.palette ?? "clustal";
    this.#logoMode = options.logoMode ?? "occupancy-weighted";
    this.viewport = new ViewportGeometry({
      viewportWidth: options.viewportWidth ?? 900,
      viewportHeight: options.viewportHeight ?? 520,
      cellWidth: 14,
      cellHeight: 18,
      dpr: options.dpr ?? 1,
    });
  }

  get workerActive(): boolean {
    return this.#workerClient.workerActive;
  }

  get model(): AlignmentModel | null {
    return this.#model;
  }

  get projection(): Projection | null {
    return this.#projection;
  }

  get summary(): CompactColumnSummary | null {
    return this.#summary;
  }

  get minimap(): MinimapBitmap | null {
    return this.#minimap;
  }

  get refStats(): CompactReferenceStats | null {
    return this.#refStats;
  }

  get generation(): number {
    return this.#generation;
  }

  get isLoading(): boolean {
    return this.#loading;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  get presentation(): PresentationMode {
    return this.#presentation;
  }

  get resolvedPresentation(): ResolvedPresentation {
    return resolvePresentationForWidth(this.#presentation, this.#containerWidth);
  }

  get theme(): ThemeMode {
    return this.#theme;
  }

  get palette(): PaletteName {
    return this.#palette;
  }

  get logoMode(): LogoHeightMode {
    return this.#logoMode;
  }

  get referenceRow(): number {
    return this.#referenceRow;
  }

  get referenceRowId(): string | null {
    return this.#model ? this.#model.rows[this.#referenceRow]?.id ?? null : null;
  }

  get sort(): RowSortMode {
    return this.#sort;
  }

  get filter(): ViewerFilterState {
    return this.#filter;
  }

  get selection(): SelectionTarget | null {
    return this.#selection;
  }

  get focusedCell(): { readonly origRow: number; readonly column: number } | null {
    return this.#focusedCell;
  }

  get hoveredCell(): { readonly visibleRow: number; readonly visibleCol: number } | null {
    return this.#hoveredCell;
  }

  get builtInTracks(): readonly BuiltInTrackId[] {
    return Array.from(this.#builtInTracks);
  }

  get externalTracks(): readonly TrackSpec[] {
    return [...this.#externalTracks];
  }

  subscribe(listener: ViewerListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emit(event: ViewerEvent): void {
    for (const fn of this.#listeners) fn(event);
  }

  #emitView(reason: string): void {
    this.#emit({ type: "view.changed", reason });
  }

  #emitSelection(origin: "user" | "api"): void {
    this.#emit({
      type: "selection.changed",
      origin,
      selection: this.#selection,
      sourceFormat: this.#model?.source.format ?? null,
      sourceSha256: this.#model?.source.sha256,
    });
  }

  #refreshMinimap(): void {
    if (this.#model) {
      this.#minimap = computeMinimapBitmap(this.#model, this.#projection, 220, 100, this.#palette);
    }
  }

  #rebuildProjection(f = this.#filter): void {
    if (!this.#model) {
      this.#projection = null;
      this.viewport.setDimensions(0, 0, []);
      return;
    }
    const hasFilter =
      this.#sort !== "original" ||
      f.includeRows !== undefined ||
      f.nameQuery !== undefined ||
      f.minIdentity !== undefined ||
      f.minCoverage !== undefined ||
      f.maxGapFraction !== undefined ||
      f.columnRanges !== undefined ||
      f.pinReferenceRow === true;

    this.#projection = hasFilter
      ? buildProjection(this.#model, {
          ...f,
          referenceRow: this.#referenceRow,
          sort: this.#sort,
        })
      : createIdentityProjection(this.#model);

    this.viewport.syncProjection(this.#projection);
    this.#refreshMinimap();
  }

  async load(
    source: ViewerSourceInput,
    options: Omit<ParseOptions, "signal"> = {},
  ): Promise<AlignmentModel> {
    if (this.#disposed) {
      throw new SeqLoomError("CANCELLED", "ViewerController has been disposed");
    }

    const gen = ++this.#generation;
    this.#loading = true;
    this.#emit({ type: "model.loading", generation: gen });

    try {
      let model: AlignmentModel;
      let summary: CompactColumnSummary | null;
      let minimap: MinimapBitmap | null;
      let refZeroStats: CompactReferenceStats | null = null;

      const requestedPalette = this.#palette;
      if (source instanceof AlignmentModel) {
        model = source;
        this.#borrowedModel = true;
        const cached = summaries.get(model) ?? computeCompactColumnSummary(model);
        summaries.set(model, cached);
        summary = structuredClone(cached);
        minimap = computeMinimapBitmap(model, null, 220, 100, this.#palette);
      } else {
        this.#borrowedModel = false;
        const loaded = await this.#workerClient.load(source, {
          ...options,
          computeSummary: true,
          computeRefZeroStats: true,
          minimap: { width: 220, height: 100, palette: this.#palette },
        });
        if (this.#disposed || gen !== this.#generation) {
          throw new SeqLoomError("CANCELLED", "Superseded by newer load");
        }
        model = loaded.model;
        if (typeof source === "string" || source instanceof Blob) originals.set(model, source);
        summary = loaded.summary;
        if (summary) summaries.set(model, structuredClone(summary));
        minimap = loaded.minimap;
        refZeroStats = loaded.refZeroStats;
      }

      this.#model = model;
      this.#summary = summary;
      this.#minimap = requestedPalette === this.#palette ? minimap : null;
      this.#refStats = refZeroStats;
      this.#referenceRow = 0;
      this.#selection = null;
      this.#focusedCell = { origRow: 0, column: 1 };
      this.#hoveredCell = null;
      this.#externalTracks = [];
      this.#filter = {};
      this.#sort = "original";

      // The initial view always uses the original row and column order.
      this.#projection = createIdentityProjection(model);
      this.viewport.syncProjection(this.#projection);
      if (!this.#minimap) this.#refreshMinimap();
      this.viewport.setScroll(0, 0);
      this.#loading = false;

      this.#emit({
        type: "model.ready",
        generation: gen,
        rowCount: model.rowCount,
        width: model.width,
        format: model.source.format,
      });
      this.#emitView("model.ready");
      return model;
    } catch (err) {
      if (gen === this.#generation) this.#loading = false;
      if (gen === this.#generation && !(err instanceof SeqLoomError && err.code === "CANCELLED")) {
        this.#emit({
          type: "error",
          code: err instanceof SeqLoomError ? err.code : "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  }

  /** Cancel a pending load without disposing the viewer or replacing its current model. */
  cancelPendingLoad(): void {
    if (this.#disposed || !this.#loading) return;
    this.#generation++;
    this.#loading = false;
    this.#workerClient.cancel();
  }

  /** Updates container width without reloading the alignment or losing ViewState. */
  setContainerSize(containerWidth: number, viewportWidth: number, viewportHeight: number, dpr?: number): void {
    const prevResolved = this.resolvedPresentation;
    this.#containerWidth = Math.max(1, containerWidth);
    this.viewport.resize(viewportWidth, viewportHeight, dpr);
    this.#emitView(prevResolved !== this.resolvedPresentation ? "presentation.breakpoint" : "resize");
  }

  setHoveredCell(cell: { visibleRow: number; visibleCol: number } | null): void {
    if (
      this.#hoveredCell?.visibleRow === cell?.visibleRow &&
      this.#hoveredCell?.visibleCol === cell?.visibleCol
    ) {
      return;
    }
    this.#hoveredCell = cell;
  }

  /** User-initiated click/keyboard selection (always emits selection.changed with origin: "user"). */
  selectFromUser(target: SelectionTarget | null): void {
    this.#selection = target;
    if (target?.kind === "cell") {
      this.#focusedCell = { origRow: target.origRow, column: target.column };
    }
    this.#emitSelection("user");
  }

  /** Keyboard navigation across visible cells (Arrow keys, Home/End, PageUp/PageDown). */
  moveFocus(deltaRow: number, deltaCol: number, select = true): void {
    if (!this.#model || !this.#projection) return;
    const { visibleRows: rows, visibleCols: cols, colToVisible } = this.#projection;
    if (rows.length === 0 || cols.length === 0) return;

    let vr = 0;
    let vc = 0;
    if (this.#focusedCell) {
      const foundRow = rows.indexOf(this.#focusedCell.origRow);
      if (foundRow >= 0) vr = foundRow;
      const foundCol = colToVisible[this.#focusedCell.column];
      if (foundCol !== undefined && foundCol >= 0) vc = foundCol;
    }

    const nextVr = Math.max(0, Math.min(rows.length - 1, vr + deltaRow));
    const nextVc = Math.max(0, Math.min(cols.length - 1, vc + deltaCol));
    const origRow = rows[nextVr];
    const column = cols[nextVc];
    this.#focusedCell = { origRow, column };

    const vp = this.viewport;
    const cx = vp.colToVirtualX(nextVc);
    const cy = nextVr * vp.cellHeight;
    let sx = vp.scrollX;
    let sy = vp.scrollY;
    if (cx < sx) sx = cx;
    else if (cx + vp.cellWidth > sx + vp.viewportWidth) sx = cx + vp.cellWidth - vp.viewportWidth;
    if (cy < sy) sy = cy;
    else if (cy + vp.cellHeight > sy + vp.viewportHeight) sy = cy + vp.cellHeight - vp.viewportHeight;
    vp.setScroll(sx, sy);

    if (select) this.selectFromUser({ kind: "cell", origRow, column });
    this.#emitView("focus");
  }

  #setZoomValues(cellWidth: number, cellHeight?: number): void {
    this.viewport.cellWidth = Math.max(0.5, Math.min(40, cellWidth));
    if (cellHeight !== undefined) this.viewport.cellHeight = Math.max(1, Math.min(40, cellHeight));
  }

  #emitTracks(reason: string): void {
    this.#emit({ type: "tracks.changed", trackIds: this.#externalTracks.map((t) => t.id) });
    this.#emitView(reason);
  }

  /**
   * Executes a serializable ViewerAction.
   * Programmatic `selection.set` defaults to `emit: false` to prevent cross-view event loops.
   */
  dispatch(action: ViewerAction): void | Promise<AlignmentModel> {
    if (this.#disposed) return;

    switch (action.type) {
      case "load":
        return this.load(action.source, action.options);

      case "setReference": {
        if (!this.#model) return;
        const resolved = this.#model.resolveRow(action.rowId);
        if (resolved.status !== "mapped") {
          throw new SeqLoomError("IDENTITY_MISMATCH", `Cannot set reference row '${action.rowId}': ${resolved.status}`);
        }
        this.#referenceRow = resolved.value;
        this.#rebuildProjection();
        return this.#emitView("reference");
      }

      case "setPalette":
        this.#palette = action.palette;
        if (this.#projection) this.#refreshMinimap();
        return this.#emitView("palette");

      case "setPresentation":
        this.#presentation = action.presentation;
        return this.#emitView("presentation");

      case "setTheme":
        this.#theme = action.theme;
        return this.#emitView("theme");

      case "setLogoMode":
        this.#logoMode = action.logoMode;
        return this.#emitView("logoMode");

      case "setSort":
        this.#sort = action.sort;
        this.#rebuildProjection();
        return this.#emitView("sort");

      case "setFilter":
        this.#rebuildProjection(action.filter);
        this.#filter = { ...action.filter };
        return this.#emitView("filter");

      case "setZoom":
        this.#setZoomValues(action.cellWidth, action.cellHeight);
        this.viewport.clampScroll();
        return this.#emitView("zoom");

      case "zoomAt":
        this.viewport.zoomAt(action.factor, action.factor, action.x, action.y);
        return this.#emitView("zoom");

      case "setScroll":
        this.viewport.setScroll(action.x, action.y);
        return this.#emitView("scroll");

      case "selection.set": {
        this.#selection = action.target;
        if (action.focus && action.target && this.#projection) {
          const vp = this.viewport;
          if (action.target.kind === "column" || action.target.kind === "cell") {
            const vc = this.#projection.colToVisible[action.target.column];
            if (action.target.kind === "column") {
              if (vc !== undefined && vc >= 0) vp.setScroll(Math.max(0, vp.colToVirtualX(vc) - vp.viewportWidth / 2), vp.scrollY);
            } else {
              this.#focusedCell = { origRow: action.target.origRow, column: action.target.column };
              const vr = this.#projection.visibleRows.indexOf(action.target.origRow);
              if (vc !== undefined && vc >= 0 && vr >= 0) {
                vp.setScroll(
                  Math.max(0, vp.colToVirtualX(vc) - vp.viewportWidth / 2),
                  Math.max(0, vr * vp.cellHeight - vp.viewportHeight / 2),
                );
              }
            }
          }
        }
        if (action.emit === true) this.#emitSelection("api");
        return this.#emitView("selection");
      }

      case "selection.clear":
        this.#selection = null;
        if (action.emit === true) this.#emitSelection("api");
        return this.#emitView("selection.clear");

      case "track.add": {
        if (!this.#model) throw new SeqLoomError("INVALID_ARGUMENT", "Cannot add track before an alignment is loaded");
        const check = validateTrack(this.#model, action.track);
        if (!check.valid) {
          throw new SeqLoomError(check.errors[0].code, check.errors[0].message, { trackId: action.track.id, errors: check.errors });
        }
        const idx = this.#externalTracks.findIndex((t) => t.id === action.track.id);
        if (idx >= 0) this.#externalTracks[idx] = action.track;
        else this.#externalTracks.push(action.track);
        return this.#emitTracks("track.add");
      }

      case "track.remove":
        this.#externalTracks = this.#externalTracks.filter((t) => t.id !== action.trackId);
        return this.#emitTracks("track.remove");

      case "track.setBuiltIn":
        if (action.visible) this.#builtInTracks.add(action.id);
        else this.#builtInTracks.delete(action.id);
        return this.#emitView("track.setBuiltIn");
    }
  }

  /** Builds a complete inspection snapshot for the Site Inspector panel (including A3M insertion pagination). */
  inspectSelection(insertionLimit = 25, insertionOffset = 0): SiteInspectionSnapshot | null {
    if (!this.#model || !this.#selection) return null;
    const model = this.#model;
    const sel = this.#selection;

    let origRow: number | null = null;
    let column: number | null = null;
    let insertionBoundary: number | null = null;

    if (sel.kind === "cell") {
      origRow = sel.origRow;
      column = insertionBoundary = sel.column;
    } else if (sel.kind === "column") {
      column = insertionBoundary = sel.column;
    } else if (sel.kind === "row") {
      origRow = sel.origRow;
    } else if (sel.kind === "insertion-boundary") {
      insertionBoundary = sel.afterMatchColumn;
      origRow = sel.origRow ?? null;
    }

    let residuePosition: number | null = null;
    let residueReason: string | undefined;
    let symbol: string | null = null;
    if (origRow !== null && column !== null) {
      symbol = model.at(origRow, column);
      const res = model.resolveColumnToResidue(origRow, column);
      if (res.status === "mapped") residuePosition = res.value;
      else if (res.status === "unmapped") residueReason = res.reason;
    }

    const colStats = column !== null ? columnStatistics(model, column, { logoMode: this.#logoMode }) : null;
    const insStats = insertionBoundary !== null ? insertionStatistics(model, insertionBoundary) : null;

    const insertionEntries: { rowId: string; rowName: string; sequence: string }[] = [];
    let totalInsertionEntries = 0;
    if (insertionBoundary !== null && model.source.format === "a3m" && insStats?.affected) {
      for (let r = 0; r < model.rowCount; r++) {
        const seq = model.getInsertionAt(r, insertionBoundary);
        if (seq === null) continue;
        if (totalInsertionEntries >= insertionOffset && insertionEntries.length < insertionLimit) {
          insertionEntries.push({ rowId: model.rows[r].id, rowName: model.rows[r].name, sequence: seq });
        }
        totalInsertionEntries++;
      }
    }

    return {
      origRow,
      rowId: origRow !== null ? model.rows[origRow].id : null,
      rowName: origRow !== null ? model.rows[origRow].name : null,
      column,
      symbol,
      residuePosition,
      residueReason,
      columnStats: colStats,
      insertionBoundary,
      insertionStats: insStats,
      insertionEntries,
      totalInsertionEntries,
    };
  }

  /** Exports pure JSON ViewState@1 (contains no tokens, paths, or DOM references). */
  exportState(): ViewStateV1 {
    const m = this.#model;
    return {
      schemaVersion: 1,
      source: m
        ? {
            format: m.source.format,
            sha256: m.source.sha256,
            parsedIdentityVersion: m.source.parsedIdentityVersion,
            parsedSha256: m.source.parsedSha256,
            blockIndex: m.source.blockIndex,
            rowCount: m.rowCount,
            width: m.width,
          }
        : null,
      referenceRowId: this.referenceRowId,
      palette: this.#palette,
      presentation: this.#presentation,
      theme: this.#theme,
      logoMode: this.#logoMode,
      sort: this.#sort,
      filter: { ...this.#filter },
      zoom: { cellWidth: this.viewport.cellWidth, cellHeight: this.viewport.cellHeight },
      scroll: { x: this.viewport.scrollX, y: this.viewport.scrollY },
      tracks: {
        builtInVisible: Array.from(this.#builtInTracks),
        external: [...this.#externalTracks],
      },
      selection: this.#selection ? { ...this.#selection } : null,
    };
  }

  /**
   * Restores a ViewState@1 snapshot against the currently loaded model, returning
   * precise applied / skipped / invalid diagnostics (v0.3 P0-1 & P0-2).
   */
  restoreState(snapshot: ViewStateV1): StateRestoreReport {
    const applied: string[] = [];
    const skipped: { field: string; reason: string }[] = [];
    const invalid: { field: string; code: "INVALID_ARGUMENT" | "IDENTITY_MISMATCH"; message: string }[] = [];
    const skip = (field: string, reason: string) => skipped.push({ field, reason });
    const bad = (field: string, code: "INVALID_ARGUMENT" | "IDENTITY_MISMATCH", message: string) =>
      invalid.push({ field, code, message });

    if (!snapshot || snapshot.schemaVersion !== 1) {
      bad("schemaVersion", "INVALID_ARGUMENT", `Unsupported ViewState schemaVersion: ${String((snapshot as { schemaVersion?: unknown })?.schemaVersion)}`);
      return { applied, skipped, invalid };
    }

    this.#palette = snapshot.palette;
    this.#presentation = snapshot.presentation;
    this.#theme = snapshot.theme;
    this.#logoMode = snapshot.logoMode;
    this.#sort = snapshot.sort;

    this.#builtInTracks = new Set(snapshot.tracks.builtInVisible);
    applied.push("palette", "presentation", "theme", "logoMode", "sort", "tracks.builtInVisible");

    if (!this.#model) {
      if (snapshot.selection) skip("selection", "no-model-loaded");
      if (snapshot.referenceRowId) skip("referenceRowId", "no-model-loaded");
      if (snapshot.tracks.external.length > 0) skip("tracks.external", "no-model-loaded");
      return { applied, skipped, invalid };
    }

    const m = this.#model;
    const src = snapshot.source;
    const metaMismatch =
      !!src &&
      (src.format !== m.source.format ||
        src.rowCount !== m.rowCount ||
        src.width !== m.width ||
        (src.blockIndex !== undefined && src.blockIndex !== m.source.blockIndex));

    let reason: string | null = null;
    if (!src) {
      reason = "identity-unverified";
    } else if (src.parsedSha256) {
      if (src.parsedIdentityVersion !== PARSED_IDENTITY_VERSION) reason = "identity-version-mismatch";
      else if (src.parsedSha256.toLowerCase() !== m.source.parsedSha256.toLowerCase()) reason = "source-identity-changed";
      else if (metaMismatch) reason = "identity-conflict";
    } else if (src.sha256 && m.source.sha256) {
      if (src.blockIndex === undefined) {
        reason = "identity-unverified";
      } else {
        const sameContract =
          src.sha256.toLowerCase() === m.source.sha256.toLowerCase() &&
          src.format === m.source.format &&
          src.blockIndex === m.source.blockIndex;
        if (!sameContract) reason = "source-identity-changed";
        else if (src.rowCount !== m.rowCount || src.width !== m.width) reason = "identity-conflict";
      }
    } else {
      reason = metaMismatch ? "source-identity-changed" : "identity-unverified";
    }

    if (reason !== null) {
      skip("filter", reason);
      if (snapshot.referenceRowId) skip("referenceRowId", reason);
      if (snapshot.selection) skip("selection", reason);
      if (snapshot.tracks.external.length > 0) {
        const kept: TrackSpec[] = [];
        for (const track of snapshot.tracks.external) {
          const b = track.binding;
          if (
            b.coordinate === "residue" &&
            typeof b.sequenceSha256 === "string" &&
            b.mode !== "model-local" &&
            b.mode !== "source-bound" &&
            validateTrack(m, track).valid
          ) kept.push(track);
          else skip(`tracks.external[${track.id}]`, reason);
        }
        this.#externalTracks = kept;
        if (kept.length > 0) applied.push("tracks.external");
      }
    } else {
      this.#filter = { ...snapshot.filter };
      applied.push("filter");
      if (!snapshot.selection) this.#selection = null;
      if (snapshot.referenceRowId) {
        const idx = m.findRowById(snapshot.referenceRowId);
        if (idx !== null) {
          this.#referenceRow = idx;
          applied.push("referenceRowId");
        } else {
          bad("referenceRowId", "IDENTITY_MISMATCH", `Reference row '${snapshot.referenceRowId}' not found`);
        }
      }

      this.#externalTracks = [];
      for (const track of snapshot.tracks.external) {
        const check = validateTrack(m, track);
        if (check.valid) this.#externalTracks.push(track);
        else bad(`tracks.external[${track.id}]`, "IDENTITY_MISMATCH", check.errors[0].message);
      }
      if (this.#externalTracks.length > 0) applied.push("tracks.external");

      if (snapshot.selection) {
        const selErr = validateSelectionTarget(m, snapshot.selection);
        if (selErr) bad("selection", "INVALID_ARGUMENT", selErr);
        else {
          this.#selection = snapshot.selection;
          applied.push("selection");
        }
      }
    }

    this.#rebuildProjection();
    this.#setZoomValues(snapshot.zoom.cellWidth, snapshot.zoom.cellHeight);
    this.viewport.setScroll(snapshot.scroll.x, snapshot.scroll.y);
    applied.push("zoom", "scroll");

    this.#emitView("state.restore");
    return { applied, skipped, invalid };
  }

  /** Figure overrides for the current selection, intersected with the visible projection. */
  selectionFigureOptions(): Partial<FigureSpec> {
    const model = this.#model, projection = this.#projection, selection = this.#selection;
    if (!model || !projection || !selection) throw new SeqLoomError("INVALID_ARGUMENT", "Select a row, column, or cell before exporting the selection");
    if (selection.kind === "insertion-boundary") throw new SeqLoomError("INVALID_ARGUMENT", "Insertion boundaries cannot be exported as match columns");
    const options: { rows?: FigureSpec["rows"]; columns?: FigureSpec["columns"] } = {};
    if (selection.kind === "row" || selection.kind === "cell") {
      if (!projection.visibleRows.includes(selection.origRow)) throw new SeqLoomError("INVALID_ARGUMENT", "Selected row is hidden by the current filter");
      options.rows = { mode: "ids", ids: [model.rows[selection.origRow].id] };
    }
    if (selection.kind === "column" || selection.kind === "cell") {
      if (!projection.visibleCols.includes(selection.column)) throw new SeqLoomError("INVALID_ARGUMENT", "Selected column is hidden by the current filter");
      options.columns = { mode: "ranges", ranges: [[selection.column, selection.column]] };
    }
    return options;
  }

  /** Exports publication-quality SVG matching current ViewState & visible tracks. */
  exportSvg(overrides: Partial<FigureSpec> = {}): SvgExportResult {
    if (!this.#model || !this.#projection) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Cannot export SVG before an alignment is loaded");
    }
    const trackOrder: string[] = [
      ...Array.from(this.#builtInTracks),
      ...this.#model.embeddedTracks.filter((t) => t.exportVisible !== false).map((t) => t.id),
      ...this.#externalTracks.filter((t) => t.exportVisible !== false).map((t) => t.id),
    ];
    return renderFigureSvg(
      this.#model,
      {
        schemaVersion: 1,
        rows: {
          mode: "ids",
          ids: Array.from(this.#projection.visibleRows, (r) => this.#model!.rows[r].id),
        },
        columns: visibleColumns(this.#projection, this.#model.width),
        referenceRowId: this.referenceRowId ?? undefined,
        palette: this.#palette,
        tracks: trackOrder,
        logoHeightMode: this.#logoMode,
        theme: this.#theme === "dark" ? "dark" : "publication-light",
        ...overrides,
      },
      this.#externalTracks,
    );
  }

  /** Idempotent cleanup. If the AlignmentModel was borrowed, it is NOT destroyed. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#workerClient.dispose();
    this.#model = null;
    this.#projection = null;
    this.#summary = null;
    this.#minimap = null;
    this.#refStats = null;
    this.#emit({ type: "disposed" });
    this.#listeners.clear();
  }
}

function checkBounds(n: number, lo: number, hi: number, label: string): string | null {
  return !Number.isInteger(n) || n < lo || n > hi ? `Selection ${label} ${n} out of bounds [${lo}, ${hi}]` : null;
}

function validateSelectionTarget(model: AlignmentModel, sel: SelectionTarget): string | null {
  switch (sel.kind) {
    case "column":
      return checkBounds(sel.column, 1, model.width, "column");
    case "row":
      return checkBounds(sel.origRow, 0, model.rowCount - 1, "row");
    case "cell":
      return checkBounds(sel.origRow, 0, model.rowCount - 1, "cell row") ?? checkBounds(sel.column, 1, model.width, "cell column");
    case "insertion-boundary":
      return (
        checkBounds(sel.afterMatchColumn, 0, model.width, "boundary") ??
        (sel.origRow !== undefined ? checkBounds(sel.origRow, 0, model.rowCount - 1, "boundary row") : null)
      );
    default:
      return "Unknown selection target kind";
  }
}

/** Projection breaks are indices of the first visible column after each gap. */
function visibleColumns({ visibleCols, columnBreaks }: Projection, width: number): FigureSpec["columns"] {
  const length = visibleCols.length;
  if (length === width) return { mode: "all" };
  const ranges: [number, number][] = [];
  let start = 0;
  for (const end of columnBreaks) {
    ranges.push([visibleCols[start], visibleCols[end - 1]]);
    start = end;
  }
  if (start < length) ranges.push([visibleCols[start], visibleCols[length - 1]]);
  return { mode: "ranges", ranges };
}

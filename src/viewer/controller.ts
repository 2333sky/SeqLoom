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
import {
  AlignmentWorkerClient,
  computeCompactColumnSummary,
  computeMinimapBitmap,
  type CompactColumnSummary,
  type CompactReferenceStats,
  type MinimapBitmap,
  type WorkerPortLike,
} from "../worker/index.ts";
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
    return this.#externalTracks;
  }

  subscribe(listener: ViewerListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emit(event: ViewerEvent): void {
    for (const fn of this.#listeners) {
      fn(event);
    }
  }

  #rebuildProjection(): void {
    if (!this.#model) {
      this.#projection = null;
      this.viewport.setDimensions(0, 0, []);
      return;
    }
    const hasFilter =
      this.#sort !== "original" ||
      this.#filter.nameQuery !== undefined ||
      this.#filter.minIdentity !== undefined ||
      this.#filter.minCoverage !== undefined ||
      this.#filter.maxGapFraction !== undefined ||
      this.#filter.columnRanges !== undefined ||
      this.#filter.pinReferenceRow === true;

    this.#projection = hasFilter
      ? buildProjection(this.#model, {
          referenceRow: this.#referenceRow,
          pinReferenceRow: this.#filter.pinReferenceRow,
          nameQuery: this.#filter.nameQuery,
          minIdentity: this.#filter.minIdentity,
          minCoverage: this.#filter.minCoverage,
          maxGapFraction: this.#filter.maxGapFraction,
          columnRanges: this.#filter.columnRanges,
          sort: this.#sort,
        })
      : createIdentityProjection(this.#model);

    this.viewport.syncProjection(this.#projection);
    this.#minimap = computeMinimapBitmap(this.#model, this.#projection, 220, 100, this.#palette);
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

      if (source instanceof AlignmentModel) {
        model = source;
        this.#borrowedModel = true;
        summary = computeCompactColumnSummary(model);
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
        summary = loaded.summary;
        minimap = loaded.minimap;
        refZeroStats = loaded.refZeroStats;
      }

      this.#model = model;
      this.#summary = summary;
      this.#minimap = minimap;
      this.#refStats = refZeroStats;
      this.#referenceRow = 0;
      this.#selection = null;
      this.#focusedCell = { origRow: 0, column: 1 };
      this.#hoveredCell = null;
      this.#externalTracks = [];
      this.#filter = {};
      this.#sort = "original";

      if (model.source.format === "a3m" && model.totalInsertions > 0) {
        this.#builtInTracks.add("insertion");
      } else {
        this.#builtInTracks.delete("insertion");
      }

      this.#rebuildProjection();
      this.viewport.setScroll(0, 0);
      this.#loading = false;

      this.#emit({
        type: "model.ready",
        generation: gen,
        rowCount: model.rowCount,
        width: model.width,
        format: model.source.format,
      });
      this.#emit({ type: "view.changed", reason: "model.ready" });
      return model;
    } catch (err) {
      this.#loading = false;
      if (!(err instanceof SeqLoomError && err.code === "CANCELLED")) {
        this.#emit({
          type: "error",
          code: err instanceof SeqLoomError ? err.code : "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  }

  /** Updates container width without reloading the alignment or losing ViewState. */
  setContainerSize(containerWidth: number, viewportWidth: number, viewportHeight: number, dpr?: number): void {
    const prevResolved = this.resolvedPresentation;
    this.#containerWidth = Math.max(1, containerWidth);
    this.viewport.resize(viewportWidth, viewportHeight, dpr);
    const nextResolved = this.resolvedPresentation;
    if (prevResolved !== nextResolved) {
      this.#emit({ type: "view.changed", reason: "presentation.breakpoint" });
    } else {
      this.#emit({ type: "view.changed", reason: "resize" });
    }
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
    this.#emit({
      type: "selection.changed",
      origin: "user",
      selection: this.#selection,
      sourceFormat: this.#model?.source.format ?? null,
      sourceSha256: this.#model?.source.sha256,
    });
  }

  /** Keyboard navigation across visible cells (Arrow keys, Home/End, PageUp/PageDown). */
  moveFocus(deltaRow: number, deltaCol: number, select = true): void {
    if (!this.#model || !this.#projection) return;
    const rows = this.#projection.visibleRows;
    const cols = this.#projection.visibleCols;
    if (rows.length === 0 || cols.length === 0) return;

    let vr = 0;
    let vc = 0;
    if (this.#focusedCell) {
      const foundRow = rows.indexOf(this.#focusedCell.origRow);
      if (foundRow >= 0) vr = foundRow;
      const foundCol = this.#projection.colToVisible[this.#focusedCell.column];
      if (foundCol !== undefined && foundCol >= 0) vc = foundCol;
    }

    const nextVr = Math.max(0, Math.min(rows.length - 1, vr + deltaRow));
    const nextVc = Math.max(0, Math.min(cols.length - 1, vc + deltaCol));
    const origRow = rows[nextVr];
    const column = cols[nextVc];
    this.#focusedCell = { origRow, column };

    // Keep focused cell within viewport
    const cx = this.viewport.colToVirtualX(nextVc);
    const cy = nextVr * this.viewport.cellHeight;
    let sx = this.viewport.scrollX;
    let sy = this.viewport.scrollY;
    if (cx < sx) sx = cx;
    else if (cx + this.viewport.cellWidth > sx + this.viewport.viewportWidth) {
      sx = cx + this.viewport.cellWidth - this.viewport.viewportWidth;
    }
    if (cy < sy) sy = cy;
    else if (cy + this.viewport.cellHeight > sy + this.viewport.viewportHeight) {
      sy = cy + this.viewport.cellHeight - this.viewport.viewportHeight;
    }
    this.viewport.setScroll(sx, sy);

    if (select) {
      this.selectFromUser({ kind: "cell", origRow, column });
    }
    this.#emit({ type: "view.changed", reason: "focus" });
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
        this.#emit({ type: "view.changed", reason: "reference" });
        return;
      }

      case "setPalette": {
        this.#palette = action.palette;
        if (this.#model && this.#projection) {
          this.#minimap = computeMinimapBitmap(this.#model, this.#projection, 220, 100, this.#palette);
        }
        this.#emit({ type: "view.changed", reason: "palette" });
        return;
      }

      case "setPresentation": {
        this.#presentation = action.presentation;
        this.#emit({ type: "view.changed", reason: "presentation" });
        return;
      }

      case "setTheme": {
        this.#theme = action.theme;
        this.#emit({ type: "view.changed", reason: "theme" });
        return;
      }

      case "setLogoMode": {
        this.#logoMode = action.logoMode;
        this.#emit({ type: "view.changed", reason: "logoMode" });
        return;
      }

      case "setSort": {
        this.#sort = action.sort;
        this.#rebuildProjection();
        this.#emit({ type: "view.changed", reason: "sort" });
        return;
      }

      case "setFilter": {
        this.#filter = { ...action.filter };
        this.#rebuildProjection();
        this.#emit({ type: "view.changed", reason: "filter" });
        return;
      }

      case "setZoom": {
        this.viewport.cellWidth = Math.max(0.5, Math.min(40, action.cellWidth));
        if (action.cellHeight !== undefined) {
          this.viewport.cellHeight = Math.max(1, Math.min(40, action.cellHeight));
        }
        this.viewport.clampScroll();
        this.#emit({ type: "view.changed", reason: "zoom" });
        return;
      }

      case "setScroll": {
        this.viewport.setScroll(action.x, action.y);
        this.#emit({ type: "view.changed", reason: "scroll" });
        return;
      }

      case "selection.set": {
        this.#selection = action.target;
        if (action.focus && action.target && this.#projection) {
          if (action.target.kind === "column") {
            const vc = this.#projection.colToVisible[action.target.column];
            if (vc !== undefined && vc >= 0) {
              const targetX = Math.max(0, this.viewport.colToVirtualX(vc) - this.viewport.viewportWidth / 2);
              this.viewport.setScroll(targetX, this.viewport.scrollY);
            }
          } else if (action.target.kind === "cell") {
            this.#focusedCell = { origRow: action.target.origRow, column: action.target.column };
            const vc = this.#projection.colToVisible[action.target.column];
            const vr = this.#projection.visibleRows.indexOf(action.target.origRow);
            if (vc !== undefined && vc >= 0 && vr >= 0) {
              this.viewport.setScroll(
                Math.max(0, this.viewport.colToVirtualX(vc) - this.viewport.viewportWidth / 2),
                Math.max(0, vr * this.viewport.cellHeight - this.viewport.viewportHeight / 2),
              );
            }
          }
        }
        // Programmatic selection defaults to emit: false!
        if (action.emit === true) {
          this.#emit({
            type: "selection.changed",
            origin: "api",
            selection: this.#selection,
            sourceFormat: this.#model?.source.format ?? null,
            sourceSha256: this.#model?.source.sha256,
          });
        }
        this.#emit({ type: "view.changed", reason: "selection" });
        return;
      }

      case "selection.clear": {
        this.#selection = null;
        if (action.emit === true) {
          this.#emit({
            type: "selection.changed",
            origin: "api",
            selection: null,
            sourceFormat: this.#model?.source.format ?? null,
            sourceSha256: this.#model?.source.sha256,
          });
        }
        this.#emit({ type: "view.changed", reason: "selection.clear" });
        return;
      }

      case "track.add": {
        if (!this.#model) {
          throw new SeqLoomError("INVALID_ARGUMENT", "Cannot add track before an alignment is loaded");
        }
        const check = validateTrack(this.#model, action.track);
        if (!check.valid) {
          throw new SeqLoomError(check.errors[0].code, check.errors[0].message, {
            trackId: action.track.id,
            errors: check.errors,
          });
        }
        const idx = this.#externalTracks.findIndex((t) => t.id === action.track.id);
        if (idx >= 0) this.#externalTracks[idx] = action.track;
        else this.#externalTracks.push(action.track);
        this.#emit({ type: "tracks.changed", trackIds: this.#externalTracks.map((t) => t.id) });
        this.#emit({ type: "view.changed", reason: "track.add" });
        return;
      }

      case "track.remove": {
        this.#externalTracks = this.#externalTracks.filter((t) => t.id !== action.trackId);
        this.#emit({ type: "tracks.changed", trackIds: this.#externalTracks.map((t) => t.id) });
        this.#emit({ type: "view.changed", reason: "track.remove" });
        return;
      }

      case "track.setBuiltIn": {
        if (action.visible) this.#builtInTracks.add(action.id);
        else this.#builtInTracks.delete(action.id);
        this.#emit({ type: "view.changed", reason: "track.setBuiltIn" });
        return;
      }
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
      column = sel.column;
      insertionBoundary = sel.column;
    } else if (sel.kind === "column") {
      column = sel.column;
      insertionBoundary = sel.column;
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
    const insStats =
      insertionBoundary !== null ? insertionStatistics(model, insertionBoundary) : null;

    const insertionEntries: { rowId: string; rowName: string; sequence: string }[] = [];
    let totalInsertionEntries = 0;
    if (insertionBoundary !== null && model.source.format === "a3m" && insStats?.affected) {
      for (let r = 0; r < model.rowCount; r++) {
        const seq = model.getInsertionAt(r, insertionBoundary);
        if (seq === null) continue;
        if (totalInsertionEntries >= insertionOffset && insertionEntries.length < insertionLimit) {
          insertionEntries.push({
            rowId: model.rows[r].id,
            rowName: model.rows[r].name,
            sequence: seq,
          });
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
    return {
      schemaVersion: 1,
      source: this.#model
        ? {
            format: this.#model.source.format,
            sha256: this.#model.source.sha256,
            parsedIdentityVersion: this.#model.source.parsedIdentityVersion,
            parsedSha256: this.#model.source.parsedSha256,
            blockIndex: this.#model.source.blockIndex,
            rowCount: this.#model.rowCount,
            width: this.#model.width,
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
   * precise applied / skipped / invalid diagnostics (v0.3 P0-1 & P0-2):
   * - Visual preferences always apply safely.
   * - Scientific selection, referenceRowId, and record-bound tracks REQUIRE verified
   *   `seqloom-record@2` identity (`parsedIdentityVersion === 2` + `parsedSha256`, or complete raw
   *   contract `sha256 + format + blockIndex` with zero metadata conflict).
   * - Old/missing digest versions report `identity-version-mismatch`; conflicting metadata reports
   *   `identity-conflict`; missing digests report `identity-unverified`.
   * - Across different alignments, ONLY `sequence-bound` `residue`-coordinate tracks passing
   *   `validateTrack()` are eligible for reuse.
   */
  restoreState(snapshot: ViewStateV1): StateRestoreReport {
    const applied: string[] = [];
    const skipped: { field: string; reason: string }[] = [];
    const invalid: { field: string; code: "INVALID_ARGUMENT" | "IDENTITY_MISMATCH"; message: string }[] = [];

    if (!snapshot || snapshot.schemaVersion !== 1) {
      invalid.push({
        field: "schemaVersion",
        code: "INVALID_ARGUMENT",
        message: `Unsupported ViewState schemaVersion: ${String((snapshot as { schemaVersion?: unknown })?.schemaVersion)}`,
      });
      return { applied, skipped, invalid };
    }

    // Visual preferences always apply safely
    this.#palette = snapshot.palette;
    this.#presentation = snapshot.presentation;
    this.#theme = snapshot.theme;
    this.#logoMode = snapshot.logoMode;
    this.#sort = snapshot.sort;
    this.#filter = { ...snapshot.filter };
    this.#builtInTracks = new Set(snapshot.tracks.builtInVisible);
    applied.push("palette", "presentation", "theme", "logoMode", "sort", "filter", "tracks.builtInVisible");

    if (!this.#model) {
      if (snapshot.selection) skipped.push({ field: "selection", reason: "no-model-loaded" });
      if (snapshot.referenceRowId) skipped.push({ field: "referenceRowId", reason: "no-model-loaded" });
      if (snapshot.tracks.external.length > 0) {
        skipped.push({ field: "tracks.external", reason: "no-model-loaded" });
      }
      return { applied, skipped, invalid };
    }

    const m = this.#model;
    let identityStatus:
      | "verified"
      | "changed"
      | "unverified"
      | "version-mismatch"
      | "conflict";

    if (!snapshot.source) {
      identityStatus = "unverified";
    } else if (snapshot.source.parsedSha256) {
      if (snapshot.source.parsedIdentityVersion !== PARSED_IDENTITY_VERSION) {
        identityStatus = "version-mismatch";
      } else if (snapshot.source.parsedSha256.toLowerCase() !== m.source.parsedSha256.toLowerCase()) {
        identityStatus = "changed";
      } else {
        // parsedSha256 (seqloom-record@2) matches — verify declared metadata does not contradict it
        const metaConflict =
          snapshot.source.format !== m.source.format ||
          snapshot.source.rowCount !== m.rowCount ||
          snapshot.source.width !== m.width ||
          (snapshot.source.blockIndex !== undefined && snapshot.source.blockIndex !== m.source.blockIndex);
        identityStatus = metaConflict ? "conflict" : "verified";
      }
    } else if (snapshot.source.sha256 && m.source.sha256) {
      if (snapshot.source.blockIndex === undefined) {
        // Raw sha256 without blockIndex cannot distinguish multi-block files
        identityStatus = "unverified";
      } else {
        const sameRaw = snapshot.source.sha256.toLowerCase() === m.source.sha256.toLowerCase();
        const sameFormat = snapshot.source.format === m.source.format;
        const sameBlock = snapshot.source.blockIndex === m.source.blockIndex;
        const sameDims = snapshot.source.rowCount === m.rowCount && snapshot.source.width === m.width;
        if (sameRaw && sameFormat && sameBlock && !sameDims) {
          identityStatus = "conflict";
        } else {
          identityStatus = sameRaw && sameFormat && sameBlock ? "verified" : "changed";
        }
      }
    } else if (
      snapshot.source.format !== m.source.format ||
      snapshot.source.rowCount !== m.rowCount ||
      snapshot.source.width !== m.width ||
      (snapshot.source.blockIndex !== undefined && snapshot.source.blockIndex !== m.source.blockIndex)
    ) {
      identityStatus = "changed";
    } else {
      identityStatus = "unverified";
    }

    if (identityStatus !== "verified") {
      const reasonMap: Record<Exclude<typeof identityStatus, "verified">, string> = {
        changed: "source-identity-changed",
        unverified: "identity-unverified",
        "version-mismatch": "identity-version-mismatch",
        conflict: "identity-conflict",
      };
      const reason = reasonMap[identityStatus];
      if (snapshot.referenceRowId) skipped.push({ field: "referenceRowId", reason });
      if (snapshot.selection) skipped.push({ field: "selection", reason });
      if (snapshot.tracks.external.length > 0) {
        // Cross-source restore: ONLY sequence-bound residue tracks with verified sequenceSha256 are eligible (P0-2)
        let appliedAnyTrack = false;
        const kept: TrackSpec[] = [];
        for (const track of snapshot.tracks.external) {
          const isPortableSeqResidue =
            track.binding.coordinate === "residue" &&
            typeof track.binding.sequenceSha256 === "string" &&
            track.binding.mode !== "model-local" &&
            track.binding.mode !== "source-bound";
          if (isPortableSeqResidue) {
            const check = validateTrack(m, track);
            if (check.valid) {
              kept.push(track);
              appliedAnyTrack = true;
              continue;
            }
          }
          skipped.push({ field: `tracks.external[${track.id}]`, reason });
        }
        this.#externalTracks = kept;
        if (appliedAnyTrack) applied.push("tracks.external");
      }
    } else {
      if (snapshot.referenceRowId) {
        const idx = m.findRowById(snapshot.referenceRowId);
        if (idx !== null) {
          this.#referenceRow = idx;
          applied.push("referenceRowId");
        } else {
          invalid.push({
            field: "referenceRowId",
            code: "IDENTITY_MISMATCH",
            message: `Reference row '${snapshot.referenceRowId}' not found`,
          });
        }
      }

      this.#externalTracks = [];
      for (const track of snapshot.tracks.external) {
        const check = validateTrack(m, track);
        if (check.valid) {
          this.#externalTracks.push(track);
        } else {
          invalid.push({
            field: `tracks.external[${track.id}]`,
            code: "IDENTITY_MISMATCH",
            message: check.errors[0].message,
          });
        }
      }
      if (this.#externalTracks.length > 0) applied.push("tracks.external");

      if (snapshot.selection) {
        const selErr = validateSelectionTarget(m, snapshot.selection);
        if (selErr) {
          invalid.push({ field: "selection", code: "INVALID_ARGUMENT", message: selErr });
        } else {
          this.#selection = snapshot.selection;
          applied.push("selection");
        }
      }
    }

    this.#rebuildProjection();
    this.viewport.cellWidth = Math.max(0.5, Math.min(40, snapshot.zoom.cellWidth));
    this.viewport.cellHeight = Math.max(1, Math.min(40, snapshot.zoom.cellHeight));
    this.viewport.setScroll(snapshot.scroll.x, snapshot.scroll.y);
    applied.push("zoom", "scroll");

    this.#emit({ type: "view.changed", reason: "state.restore" });
    return { applied, skipped, invalid };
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
    const spec: FigureSpec = {
      schemaVersion: 1,
      rows: {
        mode: "ids",
        ids: Array.from(this.#projection.visibleRows, (r) => this.#model!.rows[r].id),
      },
      columns:
        this.#filter.columnRanges !== undefined
          ? { mode: "ranges", ranges: this.#filter.columnRanges }
          : { mode: "all" },
      referenceRowId: this.referenceRowId ?? undefined,
      palette: this.#palette,
      tracks: trackOrder,
      logoHeightMode: this.#logoMode,
      theme: this.#theme === "dark" ? "dark" : "publication-light",
      ...overrides,
    };
    return renderFigureSvg(this.#model, spec, this.#externalTracks);
  }

  /** Idempotent cleanup. If the AlignmentModel was borrowed, it is NOT destroyed. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#workerClient.dispose();
    if (!this.#borrowedModel) {
      this.#model = null;
    } else {
      this.#model = null;
    }
    this.#projection = null;
    this.#summary = null;
    this.#minimap = null;
    this.#refStats = null;
    this.#emit({ type: "disposed" });
    this.#listeners.clear();
  }
}

function validateSelectionTarget(model: AlignmentModel, sel: SelectionTarget): string | null {
  switch (sel.kind) {
    case "column":
      if (!Number.isInteger(sel.column) || sel.column < 1 || sel.column > model.width) {
        return `Selection column ${sel.column} out of bounds [1, ${model.width}]`;
      }
      return null;
    case "row":
      if (!Number.isInteger(sel.origRow) || sel.origRow < 0 || sel.origRow >= model.rowCount) {
        return `Selection row ${sel.origRow} out of bounds [0, ${model.rowCount - 1}]`;
      }
      return null;
    case "cell":
      if (!Number.isInteger(sel.origRow) || sel.origRow < 0 || sel.origRow >= model.rowCount) {
        return `Selection cell row ${sel.origRow} out of bounds [0, ${model.rowCount - 1}]`;
      }
      if (!Number.isInteger(sel.column) || sel.column < 1 || sel.column > model.width) {
        return `Selection cell column ${sel.column} out of bounds [1, ${model.width}]`;
      }
      return null;
    case "insertion-boundary":
      if (!Number.isInteger(sel.afterMatchColumn) || sel.afterMatchColumn < 0 || sel.afterMatchColumn > model.width) {
        return `Selection boundary ${sel.afterMatchColumn} out of bounds [0, ${model.width}]`;
      }
      if (
        sel.origRow !== undefined &&
        (!Number.isInteger(sel.origRow) || sel.origRow < 0 || sel.origRow >= model.rowCount)
      ) {
        return `Selection boundary row ${sel.origRow} out of bounds [0, ${model.rowCount - 1}]`;
      }
      return null;
    default:
      return "Unknown selection target kind";
  }
}

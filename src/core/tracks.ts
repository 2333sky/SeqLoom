import { PARSED_IDENTITY_VERSION, type AlignmentModel, type Format } from "./model.ts";
import type { SeqLoomErrorCode } from "./errors.ts";
import type { Projection } from "./projection.ts";

export type TrackBindingMode = "model-local" | "source-bound" | "sequence-bound";

export interface TrackBinding {
  readonly coordinate: "match" | "residue" | "insertion-boundary";
  /**
   * Binding semantics (v0.3 P0-2):
   * - "model-local": ephemeral local track bound to current loaded model only.
   * - "source-bound": requires exact parsed alignment identity (`parsedSha256` v2, or `sourceSha256` + `sourceFormat` + `blockIndex`).
   * - "sequence-bound": for `residue` coordinates, requires `sequenceSha256` (`protein-ungapped@1`);
   *   for `match` or `insertion-boundary`, ALSO requires verified alignment identity.
   */
  readonly mode?: TrackBindingMode;
  /** Required when coordinate === "residue" unless sequenceSha256 uniquely resolves a row in sequence-bound mode. */
  readonly rowId?: string;
  readonly sourceSha256?: string;
  readonly sourceFormat?: Format;
  readonly blockIndex?: number;
  readonly parsedIdentityVersion?: number;
  readonly parsedSha256?: string;
  readonly sequenceSha256?: string;
  readonly sequenceNormalization?: "protein-ungapped@1";
}

export interface TrackProvenance {
  readonly source: string;
  readonly method?: string;
  readonly units?: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface ScalarPoint {
  readonly position: number;
  readonly value: number;
  readonly residue?: string;
}

export interface IntervalSpan {
  readonly start: number;
  readonly end: number;
  readonly category: string;
  readonly label?: string;
  readonly color?: string;
}

export interface MarkerItem {
  readonly position: number;
  readonly residue?: string;
  readonly alt?: string;
  readonly value?: number | string;
  readonly label?: string;
  readonly color?: string;
}

export type TrackData =
  | {
      readonly kind: "scalar";
      readonly values?: Float32Array | readonly (number | null)[];
      readonly points?: readonly ScalarPoint[];
      readonly domain?: readonly [number, number];
      readonly display?: "bar" | "line" | "heatmap";
    }
  | {
      readonly kind: "interval";
      readonly spans: readonly IntervalSpan[];
    }
  | {
      readonly kind: "marker";
      /** Multiple records at the same position are explicitly preserved (e.g. multi-mutation DMS data). */
      readonly items: readonly MarkerItem[];
    };

export interface TrackSpec {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly label: string;
  readonly binding: TrackBinding;
  readonly provenance: TrackProvenance;
  readonly data: TrackData;
  readonly visible?: boolean;
  readonly height?: number;
  readonly exportVisible?: boolean;
}

export interface TrackValidationIssue {
  readonly code: SeqLoomErrorCode;
  readonly message: string;
  readonly path?: string;
}

export interface TrackValidationResult {
  readonly valid: boolean;
  readonly errors: readonly TrackValidationIssue[];
  readonly warnings: readonly TrackValidationIssue[];
  readonly resolvedRowIndex: number | null;
}

export interface ProjectedScalarMatchPoint {
  readonly visibleCol: number;
  readonly origCol: number;
  readonly value: number;
}

/** Keep sparse or non-contiguous match columns in separate line segments. */
export function contiguousScalarRuns(points: readonly ProjectedScalarMatchPoint[]): ProjectedScalarMatchPoint[][] {
  const runs: ProjectedScalarMatchPoint[][] = [];
  for (const point of [...points].sort((a, b) => a.visibleCol - b.visibleCol)) {
    let run = runs[runs.length - 1];
    const previous = run?.[run.length - 1];
    if (!previous || point.visibleCol !== previous.visibleCol + 1 || point.origCol !== previous.origCol + 1) {
      runs.push((run = []));
    }
    run.push(point);
  }
  return runs;
}

export interface ProjectedScalarBoundaryPoint {
  /** Insertion boundary in 0..width. */
  readonly boundary: number;
  readonly value: number;
}

export interface ProjectedIntervalSegment {
  readonly startVisibleCol: number;
  readonly endVisibleCol: number;
  readonly origStartCol: number;
  readonly origEndCol: number;
  readonly category: string;
  readonly label?: string;
  readonly color?: string;
}

export interface ProjectedMarkerPoint {
  readonly kind: "match" | "boundary";
  /** For kind === "match": visibleCol index; for kind === "boundary": boundary 0..width. */
  readonly visibleCol?: number;
  readonly origCol?: number;
  readonly boundary?: number;
  readonly item: MarkerItem;
}

export interface UnmappedTrackRecord {
  readonly reason: "insertion-local" | "filtered-out" | "row-not-found" | "gap";
  readonly position: number;
  readonly endPosition?: number;
  readonly label?: string;
}

/**
 * Shared Track Projection consumed identically by Canvas2D, SVG export, and Site Inspector (v0.3 P0 #3).
 * Never conflates insertion boundary `b` with match column `b` and never silently drops unmapped records.
 */
export interface ProjectedTrack {
  readonly trackId: string;
  readonly kind: TrackData["kind"];
  readonly coordinate: TrackBinding["coordinate"];
  readonly display?: "bar" | "line" | "heatmap";
  readonly domain: readonly [number, number] | null;
  readonly scalarMatchPoints: readonly ProjectedScalarMatchPoint[];
  readonly scalarBoundaryPoints: readonly ProjectedScalarBoundaryPoint[];
  readonly intervalSegments: readonly ProjectedIntervalSegment[];
  readonly markerPoints: readonly ProjectedMarkerPoint[];
  readonly unmapped: readonly UnmappedTrackRecord[];
}

export function validateTrack(
  model: AlignmentModel,
  track: TrackSpec,
): TrackValidationResult {
  const errors: TrackValidationIssue[] = [];
  const warnings: TrackValidationIssue[] = [];
  const err = (code: SeqLoomErrorCode, message: string, path?: string) => errors.push({ code, message, path });
  const warn = (code: SeqLoomErrorCode, message: string, path?: string) => warnings.push({ code, message, path });

  if (track.schemaVersion !== 1) err("INVALID_ARGUMENT", `Unsupported schemaVersion: ${String(track.schemaVersion)}`, "schemaVersion");
  if (!track.id || typeof track.id !== "string") err("INVALID_ARGUMENT", "Track id required", "id");
  if (!track.label || typeof track.label !== "string") err("INVALID_ARGUMENT", "Track label required", "label");
  if (!track.provenance?.source) err("INVALID_ARGUMENT", "provenance.source required", "provenance.source");

  const binding = track.binding;
  const coord = binding.coordinate;
  if (coord !== "match" && coord !== "residue" && coord !== "insertion-boundary") {
    err("INVALID_ARGUMENT", `Unsupported coordinate: ${String(coord)}`, "binding.coordinate");
  }
  if (binding.mode !== undefined && binding.mode !== "model-local" && binding.mode !== "source-bound" && binding.mode !== "sequence-bound") {
    err("INVALID_ARGUMENT", `Unsupported mode: ${String(binding.mode)}`, "binding.mode");
  }
  const mode: TrackBindingMode =
    binding.mode ?? (binding.sequenceSha256 ? "sequence-bound" : binding.sourceSha256 || binding.parsedSha256 ? "source-bound" : "model-local");

  if (binding.sequenceNormalization !== undefined && binding.sequenceNormalization !== "protein-ungapped@1") {
    err("INVALID_ARGUMENT", `Unsupported sequenceNormalization: ${String(binding.sequenceNormalization)}`, "binding.sequenceNormalization");
  }

  let alignmentIdentityVerified = false;
  let alignmentIdentityError = false;

  if (binding.parsedIdentityVersion !== undefined && binding.parsedIdentityVersion !== PARSED_IDENTITY_VERSION) {
    alignmentIdentityError = true;
    err("IDENTITY_MISMATCH", `Unsupported parsedIdentityVersion ${binding.parsedIdentityVersion}`, "binding.parsedIdentityVersion");
  }
  if (binding.parsedSha256 !== undefined) {
    if (binding.parsedSha256.toLowerCase() !== model.source.parsedSha256.toLowerCase()) {
      alignmentIdentityError = true;
      err("IDENTITY_MISMATCH", "parsedSha256 mismatch", "binding.parsedSha256");
    } else if (!alignmentIdentityError) {
      alignmentIdentityVerified = true;
    }
  }
  if (binding.sourceFormat !== undefined && binding.sourceFormat !== model.source.format) {
    alignmentIdentityError = true;
    err("IDENTITY_MISMATCH", `sourceFormat mismatch (${binding.sourceFormat} vs ${model.source.format})`, "binding.sourceFormat");
  }
  if (binding.blockIndex !== undefined && binding.blockIndex !== model.source.blockIndex) {
    alignmentIdentityError = true;
    err("IDENTITY_MISMATCH", `blockIndex mismatch (${binding.blockIndex} vs ${model.source.blockIndex})`, "binding.blockIndex");
  }
  if (binding.sourceSha256 !== undefined) {
    if (!model.source.sha256 || binding.sourceSha256.toLowerCase() !== model.source.sha256.toLowerCase()) {
      alignmentIdentityError = true;
      err("IDENTITY_MISMATCH", "sourceSha256 mismatch or missing model digest", "binding.sourceSha256");
    } else if (!alignmentIdentityError && binding.sourceFormat !== undefined && binding.blockIndex !== undefined) {
      alignmentIdentityVerified = true;
    }
  }

  if (alignmentIdentityError) alignmentIdentityVerified = false;

  if (mode === "source-bound") {
    if (!alignmentIdentityVerified && !alignmentIdentityError) {
      err("IDENTITY_MISMATCH", "source-bound requires parsedSha256 or sourceSha256+sourceFormat+blockIndex", "binding");
    }
  } else if (mode === "sequence-bound") {
    if (!binding.sequenceSha256) err("IDENTITY_MISMATCH", "sequence-bound requires sequenceSha256", "binding.sequenceSha256");
    if ((coord === "match" || coord === "insertion-boundary") && !alignmentIdentityVerified && !alignmentIdentityError) {
      err("IDENTITY_MISMATCH", `sequence-bound '${coord}' requires alignment identity`, "binding.coordinate");
    }
  }

  let resolvedRowIndex: number | null = null;
  if (binding.rowId !== undefined) {
    const idx = model.findRowById(binding.rowId);
    if (idx === null) err("IDENTITY_MISMATCH", `rowId not found: ${binding.rowId}`, "binding.rowId");
    else resolvedRowIndex = idx;
  }

  if (binding.sequenceSha256 !== undefined) {
    const expectedSeqSha = binding.sequenceSha256.toLowerCase();
    if (resolvedRowIndex !== null) {
      if (model.getRowSequenceIdentity(resolvedRowIndex).sha256 !== expectedSeqSha) {
        err("IDENTITY_MISMATCH", `sequenceSha256 mismatch for ${binding.rowId}`, "binding.sequenceSha256");
      }
    } else {
      const matches = model.findRowsBySequenceSha256(expectedSeqSha);
      if (matches.length === 1) resolvedRowIndex = matches[0];
      else err("IDENTITY_MISMATCH", matches.length === 0 ? "No row matches sequenceSha256" : `Ambiguous sequenceSha256 (${matches.length} rows); specify rowId`, "binding.sequenceSha256");
    }
  }

  if (coord === "residue" && resolvedRowIndex === null && errors.length === 0) {
    err("INVALID_ARGUMENT", "residue track requires rowId or unique sequenceSha256", "binding.rowId");
  }
  if (coord === "insertion-boundary" && track.data.kind === "interval") {
    err("INVALID_ARGUMENT", "insertion-boundary cannot use interval", "data.kind");
  }
  if (coord === "insertion-boundary" && model.source.format !== "a3m") {
    warn("INVALID_ARGUMENT", `insertion-boundary on non-A3M (${model.source.format})`, "binding.coordinate");
  }

  const minPos = coord === "insertion-boundary" ? 0 : 1;
  const maxPos = coord === "match" || coord === "insertion-boundary" ? model.width : resolvedRowIndex !== null ? model.rows[resolvedRowIndex].residueLength : 0;

  const checkPosition = (pos: number, path: string): boolean => {
    if (!Number.isInteger(pos) || pos < minPos || (maxPos > 0 && pos > maxPos)) {
      err("INVALID_ARGUMENT", `Position ${pos} out of bounds [${minPos}, ${maxPos}]`, path);
      return false;
    }
    return true;
  };

  let warnedUnverifiableWt = false;
  const checkWtResidue = (pos: number, residue: string | undefined, path: string): void => {
    if (residue === undefined) return;
    const expected = residue.toUpperCase();
    if (coord === "match") {
      if (resolvedRowIndex === null) {
        if (!warnedUnverifiableWt) {
          warnedUnverifiableWt = true;
          warn("IDENTITY_MISMATCH", "WT residue on unbound match track is unverifiable", path);
        }
        return;
      }
      const actual = model.at(resolvedRowIndex, pos);
      if (actual !== expected) err("IDENTITY_MISMATCH", `WT mismatch at col ${pos}: ${expected} vs ${actual}`, path);
    } else if (coord === "residue" && resolvedRowIndex !== null) {
      const local = model.resolveResidueToLocal(resolvedRowIndex, pos);
      if (local.status !== "mapped") {
        err("IDENTITY_MISMATCH", `Unmapped WT residue at ${pos}: ${local.status}`, path);
        return;
      }
      const actual =
        local.value.kind === "match"
          ? model.at(resolvedRowIndex, local.value.column)
          : (model.getInsertionAt(resolvedRowIndex, local.value.afterMatchColumn)?.[local.value.offset - 1].toUpperCase() ?? "?");
      if (actual !== expected) err("IDENTITY_MISMATCH", `WT mismatch at res ${pos}: ${expected} vs ${actual}`, path);
    }
  };

  const data = track.data;
  if (data.kind === "scalar") {
    if (!data.values && !data.points) err("INVALID_ARGUMENT", "Scalar track must provide either 'values' or 'points'", "data");
    if (data.values && data.points) err("INVALID_ARGUMENT", "Scalar track cannot specify both 'values' and 'points'", "data");
    if (data.domain) {
      const [lo, hi] = data.domain;
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) err("INVALID_ARGUMENT", `Invalid scalar domain [${lo}, ${hi}]`, "data.domain");
    }
    if (data.values) {
      const expectedLen = coord === "insertion-boundary" ? model.width + 1 : maxPos;
      if (maxPos > 0 && data.values.length !== expectedLen) {
        err("INVALID_ARGUMENT", `Dense scalar values length (${data.values.length}) does not match coordinate length (${expectedLen})`, "data.values");
      }
      for (let i = 0; i < data.values.length; i++) {
        const v = data.values[i];
        if (v !== null && !Number.isFinite(v)) {
          err("INVALID_ARGUMENT", `Non-finite scalar value at index ${i}`, `data.values[${i}]`);
          break;
        }
      }
    }
    if (data.points) {
      const seenPositions = new Set<number>();
      for (let i = 0; i < data.points.length; i++) {
        const pt = data.points[i];
        const okPos = checkPosition(pt.position, `data.points[${i}].position`);
        if (seenPositions.has(pt.position)) {
          err("INVALID_ARGUMENT", `Duplicate position ${pt.position} in scalar track (use 'marker' track for multi-record sites)`, `data.points[${i}].position`);
        }
        seenPositions.add(pt.position);
        if (!Number.isFinite(pt.value)) err("INVALID_ARGUMENT", `Non-finite value at scalar point ${i}`, `data.points[${i}].value`);
        if (okPos) checkWtResidue(pt.position, pt.residue, `data.points[${i}].residue`);
      }
    }
  } else if (data.kind === "interval") {
    for (let i = 0; i < data.spans.length; i++) {
      const span = data.spans[i];
      const okStart = checkPosition(span.start, `data.spans[${i}].start`);
      const okEnd = checkPosition(span.end, `data.spans[${i}].end`);
      if (okStart && okEnd && span.start > span.end) err("INVALID_ARGUMENT", `Interval start (${span.start}) exceeds end (${span.end})`, `data.spans[${i}]`);
      if (!span.category) err("INVALID_ARGUMENT", `Interval span ${i} requires a non-empty category`, `data.spans[${i}].category`);
    }
  } else if (data.kind === "marker") {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (checkPosition(item.position, `data.items[${i}].position`)) checkWtResidue(item.position, item.residue, `data.items[${i}].residue`);
    }
  }

  return { valid: errors.length === 0, errors, warnings, resolvedRowIndex };
}

/**
 * Resolves the 0-based row index bound to a track (via rowId or unique sequenceSha256).
 */
export function resolveTrackRowIndex(model: AlignmentModel, track: TrackSpec): number | null {
  if (track.binding.rowId !== undefined) return model.findRowById(track.binding.rowId);
  if (track.binding.sequenceSha256 !== undefined) {
    const matches = model.findRowsBySequenceSha256(track.binding.sequenceSha256);
    return matches.length === 1 ? matches[0] : null;
  }
  return null;
}

/**
 * Unified Core Track Projection (v0.3 P0 #3) shared by Canvas2D, SVG export, and Site Inspector.
 * - Handles `match`, `residue`, and `insertion-boundary` coordinate spaces cleanly.
 * - Properly projects residue intervals even when endpoints lie inside A3M insertions or filtered-out columns.
 * - Preserves unmapped insertion-local / filtered-out records in `unmapped` diagnostics.
 */
export function projectTrack(
  model: AlignmentModel,
  projection: Projection,
  track: TrackSpec,
): ProjectedTrack {
  const coord = track.binding.coordinate;
  const rowIdx = coord === "residue" ? resolveTrackRowIndex(model, track) : null;

  const scalarMatchPoints: ProjectedScalarMatchPoint[] = [];
  const scalarBoundaryPoints: ProjectedScalarBoundaryPoint[] = [];
  const intervalSegments: ProjectedIntervalSegment[] = [];
  const markerPoints: ProjectedMarkerPoint[] = [];
  const unmapped: UnmappedTrackRecord[] = [];
  let domain: readonly [number, number] | null = null;

  const addUnmapped = (reason: UnmappedTrackRecord["reason"], position: number, endPosition?: number, label?: string) => {
    const rec: UnmappedTrackRecord = {
      reason,
      position,
      ...(endPosition !== undefined ? { endPosition } : {}),
      ...(label !== undefined ? { label } : {}),
    };
    unmapped.push(rec);
  };

  const resolveResToCol = (pos: number, label?: string): number | null => {
    if (rowIdx === null) {
      addUnmapped("row-not-found", pos, undefined, label);
      return null;
    }
    const local = model.resolveResidueToLocal(rowIdx, pos);
    if (local.status !== "mapped") {
      addUnmapped("gap", pos, undefined, label);
      return null;
    }
    if (local.value.kind === "insertion") {
      addUnmapped("insertion-local", pos, undefined, label);
      return null;
    }
    return local.value.column;
  };

  if (track.data.kind === "scalar") {
    let minVal = Infinity;
    let maxVal = -Infinity;
    const recordRange = (v: number): void => {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    };

    const feedScalar = (fn: (pos: number, v: number) => void, maxLen?: number) => {
      if (track.data.kind !== "scalar") return;
      if (track.data.values) {
        const len = maxLen !== undefined ? Math.min(maxLen, track.data.values.length) : track.data.values.length;
        const base = coord === "insertion-boundary" ? 0 : 1;
        for (let i = 0; i < len; i++) {
          const v = track.data.values[i];
          if (v !== null && Number.isFinite(v)) fn(i + base, v);
        }
      } else if (track.data.points) {
        for (const pt of track.data.points) if (Number.isFinite(pt.value)) fn(pt.position, pt.value);
      }
    };

    if (coord === "insertion-boundary") {
      feedScalar((b, v) => {
        if (b < 0 || b > model.width) return;
        recordRange(v);
        scalarBoundaryPoints.push({ boundary: b, value: v });
      }, model.width + 1);
    } else if (coord === "match") {
      feedScalar((col, v) => {
        if (col < 1 || col > model.width) return;
        recordRange(v);
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) scalarMatchPoints.push({ visibleCol: vc, origCol: col, value: v });
        else addUnmapped("filtered-out", col);
      }, model.width);
    } else if (coord === "residue") {
      feedScalar((resPos, v) => {
        if (rowIdx !== null) recordRange(v);
        const col = resolveResToCol(resPos);
        if (col === null) return;
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) scalarMatchPoints.push({ visibleCol: vc, origCol: col, value: v });
        else addUnmapped("filtered-out", resPos);
      });
    }

    if (track.data.domain) domain = track.data.domain;
    else if (Number.isFinite(minVal) && Number.isFinite(maxVal)) domain = minVal === maxVal ? [minVal - 1, maxVal + 1] : [minVal, maxVal];
  } else if (track.data.kind === "interval") {
    for (const span of track.data.spans) {
      let matchStart = span.start;
      let matchEnd = span.end;

      if (coord === "residue") {
        if (rowIdx === null) {
          addUnmapped("row-not-found", span.start, span.end, span.label);
          continue;
        }
        const s = model.resolveResidueToLocal(rowIdx, span.start);
        const e = model.resolveResidueToLocal(rowIdx, span.end);
        if (s.status !== "mapped" || e.status !== "mapped") {
          addUnmapped("gap", span.start, span.end, span.label);
          continue;
        }
        matchStart = s.value.kind === "match" ? s.value.column : s.value.afterMatchColumn + 1;
        matchEnd = e.value.kind === "match" ? e.value.column : e.value.afterMatchColumn;
        if (matchStart > matchEnd) {
          addUnmapped("insertion-local", span.start, span.end, span.label);
          continue;
        }
      }

      let segStartVc = -1;
      let segStartOrig = -1;
      let prevVc = -1;
      let prevOrig = -1;
      let emittedAny = false;
      const flushSeg = () => {
        intervalSegments.push({
          startVisibleCol: segStartVc,
          endVisibleCol: prevVc,
          origStartCol: segStartOrig,
          origEndCol: prevOrig,
          category: span.category,
          label: span.label,
          color: span.color,
        });
        emittedAny = true;
      };

      for (let col = Math.max(1, matchStart); col <= Math.min(model.width, matchEnd); col++) {
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) {
          if (segStartVc === -1 || col !== prevOrig + 1 || vc !== prevVc + 1) {
            if (segStartVc !== -1) flushSeg();
            segStartVc = vc;
            segStartOrig = col;
          }
          prevVc = vc;
          prevOrig = col;
        }
      }
      if (segStartVc !== -1) flushSeg();
      if (!emittedAny) addUnmapped("filtered-out", span.start, span.end, span.label);
    }
  } else if (track.data.kind === "marker") {
    for (const item of track.data.items) {
      if (coord === "insertion-boundary") {
        if (item.position >= 0 && item.position <= model.width) markerPoints.push({ kind: "boundary", boundary: item.position, item });
        continue;
      }
      const col = coord === "residue" ? resolveResToCol(item.position, item.label) : item.position;
      if (col === null) continue;
      const vc = projection.colToVisible[col];
      if (vc !== undefined && vc >= 0) markerPoints.push({ kind: "match", visibleCol: vc, origCol: col, item });
      else addUnmapped("filtered-out", item.position, undefined, item.label);
    }
  }

  return {
    trackId: track.id,
    kind: track.data.kind,
    coordinate: coord,
    display: track.data.kind === "scalar" ? (track.data.display ?? "bar") : undefined,
    domain,
    scalarMatchPoints,
    scalarBoundaryPoints,
    intervalSegments,
    markerPoints,
    unmapped,
  };
}

/**
 * Convenience helper for scalar match-column array extraction (backwards compatible).
 */
export function resolveScalarTrackToMatchColumns(
  model: AlignmentModel,
  track: TrackSpec,
): { values: (number | null)[]; unmappedInsertionCount: number } {
  const out: (number | null)[] = new Array(model.width).fill(null);
  let unmappedInsertionCount = 0;
  if (track.data.kind !== "scalar" || track.binding.coordinate === "insertion-boundary") {
    return { values: out, unmappedInsertionCount };
  }
  const identityColToVis = new Int32Array(model.width + 1);
  for (let c = 1; c <= model.width; c++) identityColToVis[c] = c - 1;
  const dummyProj: Projection = {
    visibleRows: new Uint32Array(0),
    visibleCols: new Uint32Array(0),
    colToVisible: identityColToVis,
    columnBreaks: [],
  };
  const projected = projectTrack(model, dummyProj, track);
  for (const pt of projected.scalarMatchPoints) {
    out[pt.origCol - 1] = pt.value;
  }
  for (const u of projected.unmapped) {
    if (u.reason === "insertion-local") unmappedInsertionCount++;
  }
  return { values: out, unmappedInsertionCount };
}

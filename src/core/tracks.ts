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

  if (track.schemaVersion !== 1) {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: `Unsupported TrackSpec schemaVersion: ${String(track.schemaVersion)}`,
      path: "schemaVersion",
    });
  }
  if (!track.id || typeof track.id !== "string") {
    errors.push({ code: "INVALID_ARGUMENT", message: "Track id must be a non-empty string", path: "id" });
  }
  if (!track.label || typeof track.label !== "string") {
    errors.push({ code: "INVALID_ARGUMENT", message: "Track label must be a non-empty string", path: "label" });
  }
  if (!track.provenance?.source) {
    errors.push({ code: "INVALID_ARGUMENT", message: "Track provenance.source is required", path: "provenance.source" });
  }

  const binding = track.binding;
  const coord = binding.coordinate;
  if (coord !== "match" && coord !== "residue" && coord !== "insertion-boundary") {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: `Unsupported binding.coordinate: ${String(coord)}`,
      path: "binding.coordinate",
    });
  }
  if (
    binding.mode !== undefined &&
    binding.mode !== "model-local" &&
    binding.mode !== "source-bound" &&
    binding.mode !== "sequence-bound"
  ) {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: `Unsupported binding.mode: ${String(binding.mode)}`,
      path: "binding.mode",
    });
  }
  const mode: TrackBindingMode =
    binding.mode ??
    (binding.sequenceSha256
      ? "sequence-bound"
      : binding.sourceSha256 || binding.parsedSha256
        ? "source-bound"
        : "model-local");

  if (
    binding.sequenceNormalization !== undefined &&
    binding.sequenceNormalization !== "protein-ungapped@1"
  ) {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: `Unsupported sequenceNormalization: ${String(binding.sequenceNormalization)}`,
      path: "binding.sequenceNormalization",
    });
  }

  // Verify any declared alignment identity fields (and determine whether exact alignment identity is verified)
  let alignmentIdentityVerified = false;
  let alignmentIdentityError = false;

  if (
    binding.parsedIdentityVersion !== undefined &&
    binding.parsedIdentityVersion !== PARSED_IDENTITY_VERSION
  ) {
    alignmentIdentityError = true;
    errors.push({
      code: "IDENTITY_MISMATCH",
      message: `Unsupported Track parsedIdentityVersion ${binding.parsedIdentityVersion}; expected ${PARSED_IDENTITY_VERSION}`,
      path: "binding.parsedIdentityVersion",
    });
  }

  if (binding.parsedSha256 !== undefined) {
    if (binding.parsedSha256.toLowerCase() !== model.source.parsedSha256.toLowerCase()) {
      alignmentIdentityError = true;
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `Track parsedSha256 (${binding.parsedSha256}) does not match model (${model.source.parsedSha256})`,
        path: "binding.parsedSha256",
      });
    } else if (!alignmentIdentityError) {
      alignmentIdentityVerified = true;
    }
  }

  if (binding.sourceFormat !== undefined && binding.sourceFormat !== model.source.format) {
    alignmentIdentityError = true;
    errors.push({
      code: "IDENTITY_MISMATCH",
      message: `Track sourceFormat (${binding.sourceFormat}) does not match model format (${model.source.format})`,
      path: "binding.sourceFormat",
    });
  }

  if (binding.blockIndex !== undefined && binding.blockIndex !== model.source.blockIndex) {
    alignmentIdentityError = true;
    errors.push({
      code: "IDENTITY_MISMATCH",
      message: `Track blockIndex (${binding.blockIndex}) does not match model blockIndex (${model.source.blockIndex})`,
      path: "binding.blockIndex",
    });
  }

  if (binding.sourceSha256 !== undefined) {
    if (!model.source.sha256) {
      alignmentIdentityError = true;
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: "Track declares sourceSha256, but loaded model has no verified raw sha256 digest",
        path: "binding.sourceSha256",
      });
    } else if (binding.sourceSha256.toLowerCase() !== model.source.sha256.toLowerCase()) {
      alignmentIdentityError = true;
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `Track sourceSha256 (${binding.sourceSha256}) does not match model (${model.source.sha256})`,
        path: "binding.sourceSha256",
      });
    } else if (
      !alignmentIdentityError &&
      binding.sourceFormat !== undefined &&
      binding.blockIndex !== undefined
    ) {
      // Complete raw contract (raw sha256 + format + blockIndex) verifies alignment identity
      alignmentIdentityVerified = true;
    }
  }

  if (alignmentIdentityError) {
    alignmentIdentityVerified = false;
  }

  // Enforce binding mode x coordinate space compatibility (P0-2)
  if (mode === "source-bound") {
    if (!alignmentIdentityVerified && !alignmentIdentityError) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message:
          "source-bound track requires exact alignment identity: supply binding.parsedSha256 (seqloom-record@2) or complete raw contract (sourceSha256 + sourceFormat + blockIndex); raw sourceSha256 alone cannot distinguish multi-block or format interpretations",
        path: "binding",
      });
    }
  } else if (mode === "sequence-bound") {
    if (!binding.sequenceSha256) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: "sequence-bound track must declare binding.sequenceSha256",
        path: "binding.sequenceSha256",
      });
    }
    if ((coord === "match" || coord === "insertion-boundary") && !alignmentIdentityVerified && !alignmentIdentityError) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `sequence-bound track with '${coord}' coordinates requires an exact alignment identity (parsedSha256 or sourceSha256 + sourceFormat + blockIndex); matching biological sequences do not imply identical alignment columns`,
        path: "binding.coordinate",
      });
    }
  }

  // Resolve bound row via rowId and/or canonical protein-ungapped@1 sequenceSha256
  let resolvedRowIndex: number | null = null;
  if (binding.rowId !== undefined) {
    const idx = model.findRowById(binding.rowId);
    if (idx === null) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `Bound rowId not found in alignment: ${binding.rowId}`,
        path: "binding.rowId",
      });
    } else {
      resolvedRowIndex = idx;
    }
  }

  if (binding.sequenceSha256 !== undefined) {
    const expectedSeqSha = binding.sequenceSha256.toLowerCase();
    if (resolvedRowIndex !== null) {
      const actualSeqId = model.getRowSequenceIdentity(resolvedRowIndex);
      if (actualSeqId.sha256 !== expectedSeqSha) {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `Track sequenceSha256 (${expectedSeqSha}) does not match row ${binding.rowId} (${actualSeqId.sha256}, protein-ungapped@1)`,
          path: "binding.sequenceSha256",
        });
      }
    } else {
      const matches = model.findRowsBySequenceSha256(expectedSeqSha);
      if (matches.length === 1) {
        resolvedRowIndex = matches[0];
      } else if (matches.length === 0) {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `No row in alignment matches binding.sequenceSha256 (${expectedSeqSha})`,
          path: "binding.sequenceSha256",
        });
      } else {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `binding.sequenceSha256 (${expectedSeqSha}) matches ${matches.length} rows (${matches.map((r) => `r${r}`).join(", ")}); specify binding.rowId to disambiguate`,
          path: "binding.sequenceSha256",
        });
      }
    }
  }

  if (coord === "residue" && resolvedRowIndex === null && errors.length === 0) {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: "Residue-coordinate track requires binding.rowId or a uniquely matching binding.sequenceSha256",
      path: "binding.rowId",
    });
  }

  // Reject unsupported coordinate x kind combinations explicitly (v0.3 P0 #3)
  if (coord === "insertion-boundary" && track.data.kind === "interval") {
    errors.push({
      code: "INVALID_ARGUMENT",
      message: "Unsupported track combination: coordinate 'insertion-boundary' cannot use data.kind 'interval'",
      path: "data.kind",
    });
  }
  if (coord === "insertion-boundary" && model.source.format !== "a3m") {
    warnings.push({
      code: "INVALID_ARGUMENT",
      message: `Track binds to insertion-boundary on non-A3M format (${model.source.format})`,
      path: "binding.coordinate",
    });
  }

  const minPos = coord === "insertion-boundary" ? 0 : 1;
  const maxPos =
    coord === "match" || coord === "insertion-boundary"
      ? model.width
      : resolvedRowIndex !== null
        ? model.rows[resolvedRowIndex].residueLength
        : 0;

  const checkPosition = (pos: number, path: string): boolean => {
    if (!Number.isInteger(pos) || pos < minPos || (maxPos > 0 && pos > maxPos)) {
      errors.push({
        code: "INVALID_ARGUMENT",
        message: `Position ${pos} is out of bounds [${minPos}, ${maxPos}] for coordinate '${coord}'`,
        path,
      });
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
          warnings.push({
            code: "IDENTITY_MISMATCH",
            message: "WT residue declared on match-coordinate track without bound rowId/sequenceSha256; WT identity is unverifiable",
            path,
          });
        }
        return;
      }
      const actual = model.at(resolvedRowIndex, pos);
      if (actual !== expected) {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `WT residue mismatch at row r${resolvedRowIndex} match column ${pos}: expected '${expected}', found '${actual}'`,
          path,
        });
      }
    } else if (coord === "residue" && resolvedRowIndex !== null) {
      const local = model.resolveResidueToLocal(resolvedRowIndex, pos);
      if (local.status !== "mapped") {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `Cannot verify WT residue at position ${pos}: ${local.status}`,
          path,
        });
        return;
      }
      let actual: string;
      if (local.value.kind === "match") {
        actual = model.at(resolvedRowIndex, local.value.column);
      } else {
        const ins = model.getInsertionAt(resolvedRowIndex, local.value.afterMatchColumn);
        actual = ins ? ins[local.value.offset - 1].toUpperCase() : "?";
      }
      if (actual !== expected) {
        errors.push({
          code: "IDENTITY_MISMATCH",
          message: `WT residue mismatch at row r${resolvedRowIndex} residue ${pos}: expected '${expected}', found '${actual}'`,
          path,
        });
      }
    }
  };

  const data = track.data;
  if (data.kind === "scalar") {
    if (!data.values && !data.points) {
      errors.push({
        code: "INVALID_ARGUMENT",
        message: "Scalar track must provide either 'values' or 'points'",
        path: "data",
      });
    }
    if (data.values && data.points) {
      errors.push({
        code: "INVALID_ARGUMENT",
        message: "Scalar track cannot specify both 'values' and 'points'",
        path: "data",
      });
    }
    if (data.domain) {
      const [lo, hi] = data.domain;
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) {
        errors.push({
          code: "INVALID_ARGUMENT",
          message: `Invalid scalar domain [${lo}, ${hi}]`,
          path: "data.domain",
        });
      }
    }
    if (data.values) {
      const expectedLen = coord === "insertion-boundary" ? model.width + 1 : maxPos;
      if (maxPos > 0 && data.values.length !== expectedLen) {
        errors.push({
          code: "INVALID_ARGUMENT",
          message: `Dense scalar values length (${data.values.length}) does not match coordinate length (${expectedLen})`,
          path: "data.values",
        });
      }
      for (let i = 0; i < data.values.length; i++) {
        const v = data.values[i];
        if (v !== null && !Number.isFinite(v)) {
          errors.push({
            code: "INVALID_ARGUMENT",
            message: `Non-finite scalar value at index ${i}`,
            path: `data.values[${i}]`,
          });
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
          errors.push({
            code: "INVALID_ARGUMENT",
            message: `Duplicate position ${pt.position} in scalar track (use 'marker' track for multi-record sites)`,
            path: `data.points[${i}].position`,
          });
        }
        seenPositions.add(pt.position);
        if (!Number.isFinite(pt.value)) {
          errors.push({
            code: "INVALID_ARGUMENT",
            message: `Non-finite value at scalar point ${i}`,
            path: `data.points[${i}].value`,
          });
        }
        if (okPos) checkWtResidue(pt.position, pt.residue, `data.points[${i}].residue`);
      }
    }
  } else if (data.kind === "interval") {
    for (let i = 0; i < data.spans.length; i++) {
      const span = data.spans[i];
      const okStart = checkPosition(span.start, `data.spans[${i}].start`);
      const okEnd = checkPosition(span.end, `data.spans[${i}].end`);
      if (okStart && okEnd && span.start > span.end) {
        errors.push({
          code: "INVALID_ARGUMENT",
          message: `Interval start (${span.start}) exceeds end (${span.end})`,
          path: `data.spans[${i}]`,
        });
      }
      if (!span.category) {
        errors.push({
          code: "INVALID_ARGUMENT",
          message: `Interval span ${i} requires a non-empty category`,
          path: `data.spans[${i}].category`,
        });
      }
    }
  } else if (data.kind === "marker") {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      const okPos = checkPosition(item.position, `data.items[${i}].position`);
      if (okPos) checkWtResidue(item.position, item.residue, `data.items[${i}].residue`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    resolvedRowIndex,
  };
}

/**
 * Resolves the 0-based row index bound to a track (via rowId or unique sequenceSha256).
 */
export function resolveTrackRowIndex(model: AlignmentModel, track: TrackSpec): number | null {
  if (track.binding.rowId !== undefined) {
    return model.findRowById(track.binding.rowId);
  }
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

  if (track.data.kind === "scalar") {
    let minVal = Infinity;
    let maxVal = -Infinity;
    const recordRange = (v: number): void => {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    };

    if (coord === "insertion-boundary") {
      if (track.data.values) {
        const len = Math.min(model.width + 1, track.data.values.length);
        for (let b = 0; b < len; b++) {
          const v = track.data.values[b];
          if (v === null || !Number.isFinite(v)) continue;
          recordRange(v);
          scalarBoundaryPoints.push({ boundary: b, value: v });
        }
      } else if (track.data.points) {
        for (const pt of track.data.points) {
          if (pt.position < 0 || pt.position > model.width || !Number.isFinite(pt.value)) continue;
          recordRange(pt.value);
          scalarBoundaryPoints.push({ boundary: pt.position, value: pt.value });
        }
      }
    } else if (coord === "match") {
      const addMatch = (col: number, v: number): void => {
        recordRange(v);
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) {
          scalarMatchPoints.push({ visibleCol: vc, origCol: col, value: v });
        } else {
          unmapped.push({ reason: "filtered-out", position: col });
        }
      };
      if (track.data.values) {
        const len = Math.min(model.width, track.data.values.length);
        for (let i = 0; i < len; i++) {
          const v = track.data.values[i];
          if (v !== null && Number.isFinite(v)) addMatch(i + 1, v);
        }
      } else if (track.data.points) {
        for (const pt of track.data.points) {
          if (pt.position >= 1 && pt.position <= model.width && Number.isFinite(pt.value)) {
            addMatch(pt.position, pt.value);
          }
        }
      }
    } else if (coord === "residue") {
      const addResidue = (resPos: number, v: number): void => {
        if (rowIdx === null) {
          unmapped.push({ reason: "row-not-found", position: resPos });
          return;
        }
        recordRange(v);
        const local = model.resolveResidueToLocal(rowIdx, resPos);
        if (local.status !== "mapped") {
          unmapped.push({ reason: "gap", position: resPos });
          return;
        }
        if (local.value.kind === "insertion") {
          unmapped.push({ reason: "insertion-local", position: resPos });
          return;
        }
        const col = local.value.column;
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) {
          scalarMatchPoints.push({ visibleCol: vc, origCol: col, value: v });
        } else {
          unmapped.push({ reason: "filtered-out", position: resPos });
        }
      };
      if (track.data.values) {
        for (let i = 0; i < track.data.values.length; i++) {
          const v = track.data.values[i];
          if (v !== null && Number.isFinite(v)) addResidue(i + 1, v);
        }
      } else if (track.data.points) {
        for (const pt of track.data.points) {
          if (Number.isFinite(pt.value)) addResidue(pt.position, pt.value);
        }
      }
    }

    if (track.data.domain) {
      domain = track.data.domain;
    } else if (Number.isFinite(minVal) && Number.isFinite(maxVal)) {
      domain = minVal === maxVal ? [minVal - 1, maxVal + 1] : [minVal, maxVal];
    }
  } else if (track.data.kind === "interval") {
    for (const span of track.data.spans) {
      let matchStart = span.start;
      let matchEnd = span.end;

      if (coord === "residue") {
        if (rowIdx === null) {
          unmapped.push({ reason: "row-not-found", position: span.start, endPosition: span.end, label: span.label });
          continue;
        }
        const s = model.resolveResidueToLocal(rowIdx, span.start);
        const e = model.resolveResidueToLocal(rowIdx, span.end);
        if (s.status !== "mapped" || e.status !== "mapped") {
          unmapped.push({ reason: "gap", position: span.start, endPosition: span.end, label: span.label });
          continue;
        }
        // First match column >= span.start (if start is in insertion after col k, first interior match col is k + 1)
        matchStart = s.value.kind === "match" ? s.value.column : s.value.afterMatchColumn + 1;
        // Last match column <= span.end (if end is in insertion after col k, last interior match col is k)
        matchEnd = e.value.kind === "match" ? e.value.column : e.value.afterMatchColumn;

        if (matchStart > matchEnd) {
          // Entire interval lies strictly inside a single insertion segment
          unmapped.push({
            reason: "insertion-local",
            position: span.start,
            endPosition: span.end,
            label: span.label,
          });
          continue;
        }
      }

      // Emit contiguous visible match segments even when endpoints are filtered out by non-contiguous column selection!
      let segStartVc = -1;
      let segStartOrig = -1;
      let prevVc = -1;
      let prevOrig = -1;
      let emittedAny = false;

      for (let col = Math.max(1, matchStart); col <= Math.min(model.width, matchEnd); col++) {
        const vc = projection.colToVisible[col];
        if (vc !== undefined && vc >= 0) {
          if (segStartVc === -1) {
            segStartVc = vc;
            segStartOrig = col;
          } else if (col !== prevOrig + 1 || vc !== prevVc + 1) {
            // Break in original or visible columns -> flush previous segment and start a new one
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
            segStartVc = vc;
            segStartOrig = col;
          }
          prevVc = vc;
          prevOrig = col;
        }
      }
      if (segStartVc !== -1) {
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
      }
      if (!emittedAny) {
        unmapped.push({
          reason: "filtered-out",
          position: span.start,
          endPosition: span.end,
          label: span.label,
        });
      }
    }
  } else if (track.data.kind === "marker") {
    for (const item of track.data.items) {
      if (coord === "insertion-boundary") {
        if (item.position >= 0 && item.position <= model.width) {
          markerPoints.push({ kind: "boundary", boundary: item.position, item });
        }
        continue;
      }
      let col = item.position;
      if (coord === "residue") {
        if (rowIdx === null) {
          unmapped.push({ reason: "row-not-found", position: item.position, label: item.label });
          continue;
        }
        const local = model.resolveResidueToLocal(rowIdx, item.position);
        if (local.status !== "mapped") {
          unmapped.push({ reason: "gap", position: item.position, label: item.label });
          continue;
        }
        if (local.value.kind === "insertion") {
          unmapped.push({ reason: "insertion-local", position: item.position, label: item.label });
          continue;
        }
        col = local.value.column;
      }
      const vc = projection.colToVisible[col];
      if (vc !== undefined && vc >= 0) {
        markerPoints.push({ kind: "match", visibleCol: vc, origCol: col, item });
      } else {
        unmapped.push({ reason: "filtered-out", position: item.position, label: item.label });
      }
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

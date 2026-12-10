import type { AlignmentModel } from "./model.ts";
import type { SeqLoomErrorCode } from "./errors.ts";

export interface TrackBinding {
  readonly coordinate: "match" | "residue" | "insertion-boundary";
  /** Required when coordinate === "residue". Accepts deterministic rowId (e.g. "r0"). */
  readonly rowId?: string;
  readonly sourceSha256?: string;
  readonly sequenceSha256?: string;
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

  // Verify source digest if declared on track
  if (track.binding.sourceSha256 !== undefined) {
    if (!model.source.sha256) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: "Track declares sourceSha256, but loaded model has no verified sha256 digest",
        path: "binding.sourceSha256",
      });
    } else if (track.binding.sourceSha256.toLowerCase() !== model.source.sha256.toLowerCase()) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `Track sourceSha256 (${track.binding.sourceSha256}) does not match model (${model.source.sha256})`,
        path: "binding.sourceSha256",
      });
    }
  }

  // Resolve bound row if provided or required
  let resolvedRowIndex: number | null = null;
  if (track.binding.coordinate === "residue") {
    if (!track.binding.rowId) {
      errors.push({
        code: "INVALID_ARGUMENT",
        message: "Residue-coordinate track requires binding.rowId",
        path: "binding.rowId",
      });
    }
  }
  if (track.binding.rowId !== undefined) {
    const idx = model.findRowById(track.binding.rowId);
    if (idx === null) {
      errors.push({
        code: "IDENTITY_MISMATCH",
        message: `Bound rowId not found in alignment: ${track.binding.rowId}`,
        path: "binding.rowId",
      });
    } else {
      resolvedRowIndex = idx;
    }
  }

  const coord = track.binding.coordinate;
  if (coord === "insertion-boundary" && model.source.format !== "a3m") {
    warnings.push({
      code: "INVALID_ARGUMENT",
      message: `Track binds to insertion-boundary on non-A3M format (${model.source.format})`,
      path: "binding.coordinate",
    });
  }

  // Determine valid position bounds for the track's coordinate space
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

  const checkWtResidue = (pos: number, residue: string | undefined, path: string): void => {
    if (residue === undefined) return;
    const expected = residue.toUpperCase();
    if (coord === "match") {
      if (resolvedRowIndex !== null) {
        const actual = model.at(resolvedRowIndex, pos);
        if (actual !== expected) {
          errors.push({
            code: "IDENTITY_MISMATCH",
            message: `WT residue mismatch at row ${track.binding.rowId} match column ${pos}: expected '${expected}', found '${actual}'`,
            path,
          });
        }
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
          message: `WT residue mismatch at row ${track.binding.rowId} residue ${pos}: expected '${expected}', found '${actual}'`,
          path,
        });
      }
    }
  };

  // Data-kind-specific checks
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
 * Helper to project a validated scalar track into a 1-based match-column array (length = model.width, index = col - 1).
 * Entries that fall inside A3M insertions are counted in `unmappedInsertionCount` instead of silently overwriting match columns.
 */
export function resolveScalarTrackToMatchColumns(
  model: AlignmentModel,
  track: TrackSpec,
): { values: (number | null)[]; unmappedInsertionCount: number } {
  const out: (number | null)[] = new Array(model.width).fill(null);
  let unmappedInsertionCount = 0;
  if (track.data.kind !== "scalar") return { values: out, unmappedInsertionCount };

  const coord = track.binding.coordinate;
  if (coord === "match") {
    if (track.data.values) {
      for (let i = 0; i < Math.min(model.width, track.data.values.length); i++) {
        const v = track.data.values[i];
        out[i] = v === null || !Number.isFinite(v) ? null : v;
      }
    } else if (track.data.points) {
      for (const pt of track.data.points) {
        if (pt.position >= 1 && pt.position <= model.width) out[pt.position - 1] = pt.value;
      }
    }
    return { values: out, unmappedInsertionCount };
  }

  if (coord === "residue" && track.binding.rowId) {
    const rowIdx = model.findRowById(track.binding.rowId);
    if (rowIdx === null) return { values: out, unmappedInsertionCount };
    const place = (resPos: number, val: number | null): void => {
      if (val === null || !Number.isFinite(val)) return;
      const local = model.resolveResidueToLocal(rowIdx, resPos);
      if (local.status === "mapped") {
        if (local.value.kind === "match") {
          out[local.value.column - 1] = val;
        } else {
          unmappedInsertionCount++;
        }
      }
    };
    if (track.data.values) {
      for (let i = 0; i < track.data.values.length; i++) place(i + 1, track.data.values[i]);
    } else if (track.data.points) {
      for (const pt of track.data.points) place(pt.position, pt.value);
    }
  }

  return { values: out, unmappedInsertionCount };
}

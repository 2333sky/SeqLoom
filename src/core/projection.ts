import { CODE_GAP } from "./alphabet.ts";
import { SeqLoomError } from "./errors.ts";
import { AlignmentModel } from "./model.ts";
import { rowPairwiseStatistics } from "./statistics.ts";

export type RowSortMode =
  | "original"
  | "name-asc"
  | "name-desc"
  | "identity-desc"
  | "identity-asc"
  | "coverage-desc"
  | "coverage-asc";

export interface ProjectionOptions {
  /** 0-based reference row index used for identity/coverage filters and sorting. Defaults to 0. */
  readonly referenceRow?: number;
  /** Pin reference row to the first visible position regardless of sort order. */
  readonly pinReferenceRow?: boolean;
  /** Case-insensitive substring or regex pattern matched against row name & description. */
  readonly nameQuery?: string | RegExp;
  /** Explicit 0-based row indices to keep (applied before other filters if given). */
  readonly includeRows?: readonly number[];
  /** Keep rows with identity >= minIdentity (0..1). */
  readonly minIdentity?: number;
  /** Keep rows with coverage >= minCoverage (0..1). */
  readonly minCoverage?: number;
  /** Row sort mode. Defaults to "original". */
  readonly sort?: RowSortMode;
  /** Keep match columns with gapFraction <= maxGapFraction (0..1). */
  readonly maxGapFraction?: number;
  /** Explicit 1-based inclusive column ranges to include (may be non-contiguous). */
  readonly columnRanges?: readonly (readonly [number, number])[];
}

/**
 * Copy-free view projection onto an immutable AlignmentModel.
 * Never alters original 0-based row indices, deterministic row IDs, or 1-based match column numbers.
 */
export interface Projection {
  /** 0-based original row indices in display order. */
  readonly visibleRows: Uint32Array;
  /** 1-based original match columns in display order (strictly ascending). */
  readonly visibleCols: Uint32Array;
  /** Original 1-based match column -> 0-based visible column index, or -1 if filtered out. */
  readonly colToVisible: Int32Array;
  /** Indices into visibleCols where a non-contiguous gap precedes visibleCols[i]. */
  readonly columnBreaks: readonly number[];
}

export function createIdentityProjection(model: AlignmentModel): Projection {
  const visibleRows = new Uint32Array(model.rowCount);
  for (let r = 0; r < model.rowCount; r++) visibleRows[r] = r;
  const visibleCols = new Uint32Array(model.width);
  const colToVisible = new Int32Array(model.width + 1).fill(-1);
  for (let c = 1; c <= model.width; c++) {
    visibleCols[c - 1] = c;
    colToVisible[c] = c - 1;
  }
  return { visibleRows, visibleCols, colToVisible, columnBreaks: [] };
}

export function buildProjection(
  model: AlignmentModel,
  options: ProjectionOptions = {},
): Projection {
  const refRow = options.referenceRow ?? 0;
  if (!Number.isInteger(refRow) || refRow < 0 || refRow >= model.rowCount) {
    throw new SeqLoomError("INVALID_ARGUMENT", `Invalid reference row index: ${refRow}`);
  }

  // 1. Candidate rows
  let rowCandidates: number[];
  if (options.includeRows) {
    const seen = new Set<number>();
    rowCandidates = [];
    for (const r of options.includeRows) {
      if (!Number.isInteger(r) || r < 0 || r >= model.rowCount) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Row index out of range: ${r}`);
      }
      if (!seen.has(r)) {
        seen.add(r);
        rowCandidates.push(r);
      }
    }
  } else {
    rowCandidates = new Array(model.rowCount);
    for (let r = 0; r < model.rowCount; r++) rowCandidates[r] = r;
  }

  // Filter by name query
  if (options.nameQuery !== undefined) {
    const q = options.nameQuery;
    if (typeof q === "string") {
      const needle = q.toLowerCase();
      rowCandidates = rowCandidates.filter(
        (r) =>
          model.rows[r].name.toLowerCase().includes(needle) ||
          model.rows[r].description.toLowerCase().includes(needle) ||
          model.rows[r].id.toLowerCase() === needle,
      );
    } else {
      rowCandidates = rowCandidates.filter(
        (r) => q.test(model.rows[r].name) || q.test(model.rows[r].description),
      );
    }
  }

  const sort = options.sort ?? "original";
  const needsPairwise =
    options.minIdentity !== undefined ||
    options.minCoverage !== undefined ||
    sort === "identity-desc" ||
    sort === "identity-asc" ||
    sort === "coverage-desc" ||
    sort === "coverage-asc";

  const identityMap = needsPairwise ? new Float64Array(model.rowCount).fill(-1) : null;
  const coverageMap = needsPairwise ? new Float64Array(model.rowCount).fill(-1) : null;

  if (needsPairwise && identityMap && coverageMap) {
    for (const r of rowCandidates) {
      const pair = rowPairwiseStatistics(model, refRow, r);
      identityMap[r] = pair.identity ?? -1;
      coverageMap[r] = pair.coverage ?? -1;
    }
    if (options.minIdentity !== undefined) {
      const minId = options.minIdentity;
      rowCandidates = rowCandidates.filter((r) => r === refRow && options.pinReferenceRow ? true : identityMap[r] >= minId);
    }
    if (options.minCoverage !== undefined) {
      const minCov = options.minCoverage;
      rowCandidates = rowCandidates.filter((r) => r === refRow && options.pinReferenceRow ? true : coverageMap[r] >= minCov);
    }
  }

  // Sort rows deterministically
  if (sort !== "original") {
    rowCandidates.sort((a, b) => {
      if (options.pinReferenceRow) {
        if (a === refRow && b !== refRow) return -1;
        if (b === refRow && a !== refRow) return 1;
      }
      switch (sort) {
        case "name-asc":
          return model.rows[a].name.localeCompare(model.rows[b].name) || a - b;
        case "name-desc":
          return model.rows[b].name.localeCompare(model.rows[a].name) || a - b;
        case "identity-desc":
          return (identityMap![b] - identityMap![a]) || a - b;
        case "identity-asc":
          return (identityMap![a] - identityMap![b]) || a - b;
        case "coverage-desc":
          return (coverageMap![b] - coverageMap![a]) || a - b;
        case "coverage-asc":
          return (coverageMap![a] - coverageMap![b]) || a - b;
      }
    });
  } else if (options.pinReferenceRow) {
    const idx = rowCandidates.indexOf(refRow);
    if (idx > 0) {
      rowCandidates.splice(idx, 1);
      rowCandidates.unshift(refRow);
    }
  }

  // 2. Candidate columns (1-based)
  const colMask = new Uint8Array(model.width + 1);
  if (options.columnRanges) {
    for (const [start, end] of options.columnRanges) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > model.width || start > end) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Invalid column range [${start}, ${end}] for width ${model.width}`);
      }
      for (let c = start; c <= end; c++) colMask[c] = 1;
    }
  } else {
    colMask.fill(1, 1);
  }

  if (options.maxGapFraction !== undefined) {
    const maxGap = options.maxGapFraction;
    const total = model.rowCount;
    for (let c = 1; c <= model.width; c++) {
      if (!colMask[c]) continue;
      let gaps = 0;
      for (let r = 0; r < total; r++) {
        if (model.codeAtUnchecked(r, c - 1) === CODE_GAP) gaps++;
      }
      if (gaps / total > maxGap) colMask[c] = 0;
    }
  }

  let colCount = 0;
  for (let c = 1; c <= model.width; c++) if (colMask[c]) colCount++;

  const visibleCols = new Uint32Array(colCount);
  const colToVisible = new Int32Array(model.width + 1).fill(-1);
  const columnBreaks: number[] = [];
  let vi = 0;
  for (let c = 1; c <= model.width; c++) {
    if (!colMask[c]) continue;
    if (vi > 0 && visibleCols[vi - 1] !== c - 1) {
      columnBreaks.push(vi);
    }
    visibleCols[vi] = c;
    colToVisible[c] = vi;
    vi++;
  }

  return {
    visibleRows: Uint32Array.from(rowCandidates),
    visibleCols,
    colToVisible,
    columnBreaks,
  };
}

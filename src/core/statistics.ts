import {
  CODE_GAP,
  CODE_STANDARD_MAX,
  CODE_STANDARD_MIN,
  CODE_STOP,
  LOG2_20,
  STANDARD_AA_CHARS,
  isResidueCode,
  isStandardCode,
} from "./alphabet.ts";
import { AlignmentModel } from "./model.ts";

export type LogoHeightMode = "occupancy-weighted" | "information-only";

export interface StatisticsOptions {
  readonly logoMode?: LogoHeightMode;
}

export interface LogoLetter {
  readonly residue: string;
  readonly count: number;
  readonly frequency: number;
  /** Active height according to the requested logoMode. */
  readonly height: number;
  /** p_a * validFraction * R */
  readonly occupancyHeight: number;
  /** p_a * R */
  readonly rawHeight: number;
}

export interface ColumnStatistics {
  readonly column: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly valid: number;
  readonly gaps: number;
  readonly nonStandard: number;
  readonly stops: number;
  readonly total: number;
  readonly validFraction: number;
  readonly nonGapCoverage: number;
  readonly gapFraction: number;
  readonly nonStandardFraction: number;
  readonly stopFraction: number;
  /** Shannon entropy in bits over the 20 standard AAs; null if valid === 0. */
  readonly entropy: number | null;
  /** Raw information content R = log2(20) - H in bits; null if valid === 0. */
  readonly information: number | null;
  /** Occupancy-weighted information validFraction * R (0 if valid === 0). */
  readonly occupancyInformation: number;
  /** Normalized occupancy-weighted conservation in [0, 1]. */
  readonly conservation: number;
  readonly consensus: string | null;
  readonly ties: readonly string[];
  /** Sorted ascending by height (bottom-to-top for stacked Sequence Logo rendering). */
  readonly logo: readonly LogoLetter[];
  readonly metadata: {
    readonly method: "unweighted";
    readonly denominator: number;
    readonly alphabet: "protein-20";
    readonly logoMode: LogoHeightMode;
  };
}

export interface InsertionBoundaryStatistics {
  readonly boundary: number;
  readonly available: boolean;
  readonly reason?: "format-has-no-insertions";
  readonly affected: number;
  readonly total: number;
  readonly frequency: number | null;
  readonly meanLength: number | null;
  readonly maxLength: number;
}

export interface RowPairwiseStatistics {
  readonly rowIndex: number;
  readonly rowId: string;
  readonly referenceRowIndex: number;
  readonly referenceRowId: string;
  /** Identical / sharedValid across columns where both rows have a standard 20 AA; null if sharedValid === 0. */
  readonly identity: number | null;
  readonly identicalPairs: number;
  readonly sharedValidPairs: number;
  /** Fraction of reference non-gap match columns where target also has a biological residue; null if refNonGap === 0. */
  readonly coverage: number | null;
  readonly coveredRefPositions: number;
  readonly refNonGapPositions: number;
  readonly formula: {
    readonly identity: "identical-over-shared-standard-aa-match-columns";
    readonly coverage: "target-residue-over-reference-non-gap-match-columns";
  };
}

export function columnStatistics(
  model: AlignmentModel,
  column: number,
  options?: StatisticsOptions,
): ColumnStatistics {
  if (!Number.isInteger(column) || column < 1 || column > model.width) {
    throw new RangeError(`Invalid 1-based match column: ${column}`);
  }
  const logoMode: LogoHeightMode = options?.logoMode ?? "occupancy-weighted";
  const colIdx = column - 1;
  const total = model.rowCount;
  const aaCounts = new Uint32Array(20);
  let valid = 0;
  let gaps = 0;
  let nonStandard = 0;
  let stops = 0;

  for (let r = 0; r < total; r++) {
    const code = model.codeAtUnchecked(r, colIdx);
    if (code === CODE_GAP) {
      gaps++;
    } else if (code >= CODE_STANDARD_MIN && code <= CODE_STANDARD_MAX) {
      valid++;
      aaCounts[code - 1]++;
    } else if (code === CODE_STOP) {
      stops++;
    } else {
      nonStandard++;
    }
  }

  const counts: Record<string, number> = {};
  let entropy = 0;
  let maxCount = 0;
  const ties: string[] = [];

  for (let i = 0; i < 20; i++) {
    const c = aaCounts[i];
    if (c === 0) continue;
    const ch = STANDARD_AA_CHARS[i];
    counts[ch] = c;
    const p = c / valid;
    entropy -= p * Math.log2(p);
    if (c > maxCount) {
      maxCount = c;
      ties.length = 0;
      ties.push(ch);
    } else if (c === maxCount) {
      ties.push(ch);
    }
  }

  // Guard tiny floating point negative zero or > LOG2_20 drift
  if (entropy < 0) entropy = 0;
  const validFraction = valid / total;
  const nonGapCoverage = (valid + nonStandard) / total;
  const information = valid > 0 ? Math.max(0, LOG2_20 - entropy) : null;
  const occupancyInformation = information !== null ? validFraction * information : 0;
  const conservation = occupancyInformation / LOG2_20;

  const logo: LogoLetter[] = [];
  if (valid > 0 && information !== null) {
    for (let i = 0; i < 20; i++) {
      const c = aaCounts[i];
      if (c === 0) continue;
      const frequency = c / valid;
      const rawHeight = frequency * information;
      const occupancyHeight = frequency * occupancyInformation;
      const height = logoMode === "occupancy-weighted" ? occupancyHeight : rawHeight;
      logo.push({
        residue: STANDARD_AA_CHARS[i],
        count: c,
        frequency,
        height,
        occupancyHeight,
        rawHeight,
      });
    }
    logo.sort((a, b) => a.height - b.height || a.residue.localeCompare(b.residue));
  }

  return {
    column,
    counts,
    valid,
    gaps,
    nonStandard,
    stops,
    total,
    validFraction,
    nonGapCoverage,
    gapFraction: gaps / total,
    nonStandardFraction: nonStandard / total,
    stopFraction: stops / total,
    entropy: valid > 0 ? entropy : null,
    information,
    occupancyInformation,
    conservation,
    consensus: ties[0] ?? null,
    ties,
    logo,
    metadata: {
      method: "unweighted",
      denominator: total,
      alphabet: "protein-20",
      logoMode,
    },
  };
}

export function columnsStatistics(
  model: AlignmentModel,
  columns: readonly number[],
  options?: StatisticsOptions,
): ColumnStatistics[] {
  return columns.map((col) => columnStatistics(model, col, options));
}

export function allColumnsStatistics(
  model: AlignmentModel,
  options?: StatisticsOptions,
): ColumnStatistics[] {
  const out: ColumnStatistics[] = new Array(model.width);
  for (let c = 1; c <= model.width; c++) {
    out[c - 1] = columnStatistics(model, c, options);
  }
  return out;
}

export function insertionStatistics(
  model: AlignmentModel,
  boundary: number,
): InsertionBoundaryStatistics {
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > model.width) {
    throw new RangeError(`Invalid insertion boundary: ${boundary}`);
  }
  const total = model.rowCount;
  if (model.source.format !== "a3m") {
    return {
      boundary,
      available: false,
      reason: "format-has-no-insertions",
      affected: 0,
      total,
      frequency: null,
      meanLength: null,
      maxLength: 0,
    };
  }

  const { rowPtr, afterCol, strOffset } = model.insertionStore;
  let affected = 0;
  let totalLen = 0;
  let maxLength = 0;

  for (let r = 0; r < total; r++) {
    let lo = rowPtr[r];
    let hi = rowPtr[r + 1] - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const b = afterCol[mid];
      if (b === boundary) {
        const len = strOffset[mid + 1] - strOffset[mid];
        affected++;
        totalLen += len;
        if (len > maxLength) maxLength = len;
        break;
      }
      if (b < boundary) lo = mid + 1;
      else hi = mid - 1;
    }
  }

  return {
    boundary,
    available: true,
    affected,
    total,
    frequency: affected / total,
    meanLength: affected > 0 ? totalLen / affected : null,
    maxLength,
  };
}

/** Single O(totalInsertions) pass over CSR arrays to compute all boundary insertion stats. */
export function allInsertionStatistics(model: AlignmentModel): InsertionBoundaryStatistics[] {
  const total = model.rowCount;
  const count = model.width + 1;
  if (model.source.format !== "a3m") {
    const out: InsertionBoundaryStatistics[] = new Array(count);
    for (let b = 0; b < count; b++) {
      out[b] = {
        boundary: b,
        available: false,
        reason: "format-has-no-insertions",
        affected: 0,
        total,
        frequency: null,
        meanLength: null,
        maxLength: 0,
      };
    }
    return out;
  }

  const affected = new Uint32Array(count);
  const sumLen = new Float64Array(count);
  const maxLen = new Uint32Array(count);
  const { afterCol, strOffset, totalInsertions } = model.insertionStore;

  for (let i = 0; i < totalInsertions; i++) {
    const b = afterCol[i];
    const len = strOffset[i + 1] - strOffset[i];
    affected[b]++;
    sumLen[b] += len;
    if (len > maxLen[b]) maxLen[b] = len;
  }

  const out: InsertionBoundaryStatistics[] = new Array(count);
  for (let b = 0; b < count; b++) {
    const aff = affected[b];
    out[b] = {
      boundary: b,
      available: true,
      affected: aff,
      total,
      frequency: aff / total,
      meanLength: aff > 0 ? sumLen[b] / aff : null,
      maxLength: maxLen[b],
    };
  }
  return out;
}

export function rowPairwiseStatistics(
  model: AlignmentModel,
  referenceRow: number,
  targetRow: number,
): RowPairwiseStatistics {
  if (!Number.isInteger(referenceRow) || referenceRow < 0 || referenceRow >= model.rowCount) {
    throw new RangeError(`Invalid reference row index: ${referenceRow}`);
  }
  if (!Number.isInteger(targetRow) || targetRow < 0 || targetRow >= model.rowCount) {
    throw new RangeError(`Invalid target row index: ${targetRow}`);
  }

  let sharedValidPairs = 0;
  let identicalPairs = 0;
  let refNonGapPositions = 0;
  let coveredRefPositions = 0;

  for (let c = 0; c < model.width; c++) {
    const rc = model.codeAtUnchecked(referenceRow, c);
    const tc = model.codeAtUnchecked(targetRow, c);
    if (isStandardCode(rc) && isStandardCode(tc)) {
      sharedValidPairs++;
      if (rc === tc) identicalPairs++;
    }
    if (isResidueCode(rc)) {
      refNonGapPositions++;
      if (isResidueCode(tc)) coveredRefPositions++;
    }
  }

  return {
    rowIndex: targetRow,
    rowId: model.rows[targetRow].id,
    referenceRowIndex: referenceRow,
    referenceRowId: model.rows[referenceRow].id,
    identity: sharedValidPairs > 0 ? identicalPairs / sharedValidPairs : null,
    identicalPairs,
    sharedValidPairs,
    coverage: refNonGapPositions > 0 ? coveredRefPositions / refNonGapPositions : null,
    coveredRefPositions,
    refNonGapPositions,
    formula: {
      identity: "identical-over-shared-standard-aa-match-columns",
      coverage: "target-residue-over-reference-non-gap-match-columns",
    },
  };
}

export function allRowsToReference(
  model: AlignmentModel,
  referenceRow: number,
): RowPairwiseStatistics[] {
  const out: RowPairwiseStatistics[] = new Array(model.rowCount);
  for (let r = 0; r < model.rowCount; r++) {
    out[r] = rowPairwiseStatistics(model, referenceRow, r);
  }
  return out;
}

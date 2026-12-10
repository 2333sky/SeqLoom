import {
  CODE_GAP,
  CODE_STANDARD_MAX,
  CODE_STANDARD_MIN,
  CODE_STOP,
  LOG2_20,
  isResidueCode,
  isStandardCode,
} from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import { resolveCellColor, type PaletteName } from "../core/palettes.ts";
import type { Projection } from "../core/projection.ts";
import type {
  CompactColumnSummary,
  CompactReferenceStats,
  MinimapBitmap,
} from "./protocol.ts";

/**
 * Computes compact TypedArray column summaries (conservation, coverage, validFraction,
 * consensusCode, A3M insertionFrequency) in a single pass with zero per-column JS objects.
 */
export function computeCompactColumnSummary(model: AlignmentModel): CompactColumnSummary {
  const width = model.width;
  const total = model.rowCount;
  const conservation = new Float32Array(width);
  const nonGapCoverage = new Float32Array(width);
  const validFraction = new Float32Array(width);
  const consensusCode = new Uint8Array(width);

  // Reusable 20-bin AA histogram
  const counts = new Uint32Array(20);

  for (let c = 0; c < width; c++) {
    counts.fill(0);
    let valid = 0;
    let nonGap = 0;
    for (let r = 0; r < total; r++) {
      const code = model.codeAtUnchecked(r, c);
      if (code === CODE_GAP || code === CODE_STOP) continue;
      nonGap++;
      if (code >= CODE_STANDARD_MIN && code <= CODE_STANDARD_MAX) {
        valid++;
        counts[code - 1]++;
      }
    }

    const vf = valid / total;
    validFraction[c] = vf;
    nonGapCoverage[c] = nonGap / total;

    if (valid > 0) {
      let entropy = 0;
      let bestCode = 0;
      let bestCount = 0;
      for (let i = 0; i < 20; i++) {
        const cnt = counts[i];
        if (cnt === 0) continue;
        const p = cnt / valid;
        entropy -= p * Math.log2(p);
        if (cnt > bestCount) {
          bestCount = cnt;
          bestCode = i + 1;
        }
      }
      if (entropy < 0) entropy = 0;
      const info = Math.max(0, LOG2_20 - entropy);
      conservation[c] = (vf * info) / LOG2_20;
      consensusCode[c] = bestCode;
    } else {
      conservation[c] = 0;
      consensusCode[c] = 0;
    }
  }

  let insertionFrequency: Float32Array | null = null;
  if (model.source.format === "a3m") {
    insertionFrequency = new Float32Array(width + 1);
    const { afterCol, totalInsertions } = model.insertionStore;
    const invTotal = 1 / total;
    for (let i = 0; i < totalInsertions; i++) {
      insertionFrequency[afterCol[i]] += invTotal;
    }
  }

  return {
    width,
    conservation,
    nonGapCoverage,
    validFraction,
    consensusCode,
    insertionFrequency,
  };
}

function parseHexRgb(hex: string): [number, number, number] {
  if (!hex.startsWith("#") || hex.length !== 7) return [148, 163, 184];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

/**
 * Downsamples an alignment (or active projection) into a compact RGBA Minimap bitmap.
 * Uses strided representative sampling per output pixel so even 10k x 2k completes in < 10 ms.
 */
export function computeMinimapBitmap(
  model: AlignmentModel,
  projection: Projection | null,
  targetWidth = 240,
  targetHeight = 120,
  palette: PaletteName = "clustal",
): MinimapBitmap {
  const numRows = projection ? projection.visibleRows.length : model.rowCount;
  const numCols = projection ? projection.visibleCols.length : model.width;
  const w = Math.max(1, Math.min(targetWidth, numCols));
  const h = Math.max(1, Math.min(targetHeight, numRows));
  const rgba = new Uint8ClampedArray(w * h * 4);

  if (numRows === 0 || numCols === 0) {
    return { width: w, height: h, rgba };
  }

  // Pre-build 28-entry static RGB LUT for fast minimap coloring
  const lutR = new Uint8Array(28);
  const lutG = new Uint8Array(28);
  const lutB = new Uint8Array(28);
  const effectivePalette: PaletteName =
    palette === "clustalx" || palette === "conservation" || palette === "identity" || palette === "blosum62"
      ? "clustal"
      : palette;

  for (let code = 0; code < 28; code++) {
    const color = resolveCellColor(effectivePalette, { code });
    if (color.bg === "transparent") {
      lutR[code] = 241;
      lutG[code] = 245;
      lutB[code] = 249;
    } else {
      const [r, g, b] = parseHexRgb(color.bg);
      lutR[code] = r;
      lutG[code] = g;
      lutB[code] = b;
    }
  }

  const rowStep = numRows / h;
  const colStep = numCols / w;

  for (let py = 0; py < h; py++) {
    const vr = Math.min(numRows - 1, Math.floor((py + 0.5) * rowStep));
    const origRow = projection ? projection.visibleRows[vr] : vr;
    const rowOff = py * w * 4;

    for (let px = 0; px < w; px++) {
      const vc = Math.min(numCols - 1, Math.floor((px + 0.5) * colStep));
      const origColZero = projection ? projection.visibleCols[vc] - 1 : vc;
      const code = model.codeAtUnchecked(origRow, origColZero);
      const dst = rowOff + px * 4;
      if (code === CODE_GAP) {
        rgba[dst] = 241;
        rgba[dst + 1] = 245;
        rgba[dst + 2] = 249;
        rgba[dst + 3] = 255;
      } else {
        rgba[dst] = lutR[code];
        rgba[dst + 1] = lutG[code];
        rgba[dst + 2] = lutB[code];
        rgba[dst + 3] = 255;
      }
    }
  }

  return { width: w, height: h, rgba };
}

/**
 * Synchronous compact reference identity & coverage calculation (for Worker execution).
 * Unavailable values are encoded as NaN.
 */
export function computeReferenceStatsSync(
  model: AlignmentModel,
  referenceRow: number,
): CompactReferenceStats {
  const rowCount = model.rowCount;
  const width = model.width;
  const identity = new Float32Array(rowCount);
  const coverage = new Float32Array(rowCount);

  const refCodes = model.copyRowCodes(referenceRow);
  let refNonGap = 0;
  for (let c = 0; c < width; c++) {
    if (isResidueCode(refCodes[c])) refNonGap++;
  }

  for (let r = 0; r < rowCount; r++) {
    let sharedValid = 0;
    let identical = 0;
    let covered = 0;
    for (let c = 0; c < width; c++) {
      const rc = refCodes[c];
      const tc = model.codeAtUnchecked(r, c);
      if (isStandardCode(rc) && isStandardCode(tc)) {
        sharedValid++;
        if (rc === tc) identical++;
      }
      if (isResidueCode(rc) && isResidueCode(tc)) {
        covered++;
      }
    }
    identity[r] = sharedValid > 0 ? identical / sharedValid : Number.NaN;
    coverage[r] = refNonGap > 0 ? covered / refNonGap : Number.NaN;
  }

  return { referenceRow, identity, coverage };
}

/**
 * Time-sliced / cancellable reference stats calculation for main-thread Display Reference switches.
 * Yields between row chunks so interactive scrolling stays responsive and stale switches abort cleanly.
 */
export async function computeReferenceStatsChunked(
  model: AlignmentModel,
  referenceRow: number,
  options: {
    readonly chunkRows?: number;
    readonly signal?: AbortSignal;
    readonly onProgress?: (completedRows: number, totalRows: number) => void;
  } = {},
): Promise<CompactReferenceStats> {
  const chunkRows = options.chunkRows ?? 512;
  const signal = options.signal;
  if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Reference stats cancelled");

  const rowCount = model.rowCount;
  const width = model.width;
  const identity = new Float32Array(rowCount);
  const coverage = new Float32Array(rowCount);

  const refCodes = model.copyRowCodes(referenceRow);
  let refNonGap = 0;
  for (let c = 0; c < width; c++) {
    if (isResidueCode(refCodes[c])) refNonGap++;
  }

  for (let start = 0; start < rowCount; start += chunkRows) {
    if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Reference stats cancelled");
    const end = Math.min(rowCount, start + chunkRows);
    for (let r = start; r < end; r++) {
      let sharedValid = 0;
      let identical = 0;
      let covered = 0;
      for (let c = 0; c < width; c++) {
        const rc = refCodes[c];
        const tc = model.codeAtUnchecked(r, c);
        if (isStandardCode(rc) && isStandardCode(tc)) {
          sharedValid++;
          if (rc === tc) identical++;
        }
        if (isResidueCode(rc) && isResidueCode(tc)) {
          covered++;
        }
      }
      identity[r] = sharedValid > 0 ? identical / sharedValid : Number.NaN;
      coverage[r] = refNonGap > 0 ? covered / refNonGap : Number.NaN;
    }
    options.onProgress?.(end, rowCount);
    if (end < rowCount) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  return { referenceRow, identity, coverage };
}

export function collectSummaryTransferables(
  summary: CompactColumnSummary | null,
  minimap: MinimapBitmap | null,
  refStats: CompactReferenceStats | null,
): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const seen = new Set<ArrayBuffer>();
  const add = (buf: ArrayBufferLike | undefined): void => {
    if (buf instanceof ArrayBuffer && !seen.has(buf)) {
      seen.add(buf);
      out.push(buf);
    }
  };
  if (summary) {
    add(summary.conservation.buffer);
    add(summary.nonGapCoverage.buffer);
    add(summary.validFraction.buffer);
    add(summary.consensusCode.buffer);
    if (summary.insertionFrequency) add(summary.insertionFrequency.buffer);
  }
  if (minimap) {
    add(minimap.rgba.buffer);
  }
  if (refStats) {
    add(refStats.identity.buffer);
    add(refStats.coverage.buffer);
  }
  return out;
}

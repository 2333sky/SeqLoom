import {
  CODE_GAP,
  CODE_STOP,
  codeToChar,
  isResidueCode,
} from "./alphabet.ts";
import { SeqLoomError, type Diagnostic } from "./errors.ts";
import type { TrackSpec } from "./tracks.ts";

export const SLAB_ROWS = 1024;
export const SLAB_SHIFT = 10;
export const SLAB_MASK = SLAB_ROWS - 1;

export type Format = "a3m" | "fasta" | "clustal" | "stockholm";

export interface SourceMeta {
  readonly format: Format;
  readonly sha256?: string;
  readonly byteLength: number;
  readonly chainLengths?: readonly number[];
  readonly blockCount?: number;
}

export interface RowMeta {
  /** Deterministic unique ID within this model version (e.g. "r0", "r1", ...). */
  readonly id: string;
  /** Original sequence identifier from the input header. Duplicate names are preserved without overwriting. */
  readonly name: string;
  /** Full header description string. */
  readonly description: string;
  /** Count of biological residues in this row (includes A3M insertions & non-standard residues, excludes gaps and stops). */
  readonly residueLength: number;
}

export interface InsertionRecord {
  /** 0 = before first match column; width = after last match column. */
  readonly afterMatchColumn: number;
  /** Original lowercase insertion sequence. */
  readonly sequence: string;
}

/**
 * CSR (Compressed Sparse Row) TypedArray insertion storage.
 * Zero per-insertion JS objects; 100% transferable across Web Worker boundaries.
 */
export interface InsertionStore {
  /** Length = rowCount + 1. Row r's insertions occupy indices [rowPtr[r], rowPtr[r + 1]). */
  readonly rowPtr: Uint32Array;
  /** Length = totalInsertions. Boundary index in 0..width. */
  readonly afterCol: Uint32Array;
  /** Length = totalInsertions + 1. Byte offsets into seqBytes. */
  readonly strOffset: Uint32Array;
  /** Compact ASCII bytes of all insertion strings. */
  readonly seqBytes: Uint8Array;
  readonly totalInsertions: number;
}

export type LocalPosition =
  | { readonly kind: "match"; readonly column: number }
  | { readonly kind: "insertion"; readonly afterMatchColumn: number; readonly offset: number };

export type UnmappedReason =
  | "gap"
  | "stop"
  | "out-of-range"
  | "filtered-out"
  | "row-not-found";

export type CoordinateResult<T> =
  | { readonly status: "mapped"; readonly value: T }
  | { readonly status: "unmapped"; readonly reason: UnmappedReason }
  | { readonly status: "ambiguous"; readonly candidates: readonly T[] };

export interface TransferableAlignmentData {
  readonly source: SourceMeta;
  readonly rowCount: number;
  readonly width: number;
  readonly rows: readonly RowMeta[];
  readonly slabs: readonly Uint8Array[];
  readonly insertions: InsertionStore;
  readonly embeddedTracks: readonly TrackSpec[];
  readonly diagnostics: readonly Diagnostic[];
}

interface CachedRowIndex {
  /** Length = width. 1-based residuePosition, or 0 for gap/stop. */
  readonly colToRes: Int32Array;
  /**
   * Length = residueLength.
   * Positive value c => match column c (1-based).
   * Negative value -(localInsIdx + 1) => insertion index relative to rowPtr[row].
   */
  readonly resToTarget: Int32Array;
  /** Length = row insertion count. 1-based starting residue position of each insertion. */
  readonly insStartRes: Uint32Array;
}

const DEFAULT_COORD_LRU_CAPACITY = 64;

export function createEmptyInsertionStore(rowCount: number): InsertionStore {
  return {
    rowPtr: new Uint32Array(rowCount + 1),
    afterCol: new Uint32Array(0),
    strOffset: new Uint32Array(1),
    seqBytes: new Uint8Array(0),
    totalInsertions: 0,
  };
}

export class AlignmentModel {
  readonly source: SourceMeta;
  readonly rowCount: number;
  readonly width: number;
  readonly rows: readonly RowMeta[];
  readonly embeddedTracks: readonly TrackSpec[];
  readonly diagnostics: readonly Diagnostic[];

  readonly #slabs: readonly Uint8Array[];
  readonly #insertions: InsertionStore;
  readonly #idToIndex: Map<string, number>;
  readonly #nameToIndices: Map<string, number[]>;
  readonly #coordCache: Map<number, CachedRowIndex>;
  readonly #coordCacheCapacity: number;

  constructor(data: TransferableAlignmentData, coordCacheCapacity = DEFAULT_COORD_LRU_CAPACITY) {
    if (data.rowCount <= 0 || data.width <= 0) {
      throw new SeqLoomError("PARSE_ERROR", "Alignment must contain at least one row and one match column");
    }
    if (data.rows.length !== data.rowCount) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Row metadata length does not match rowCount");
    }
    if (data.insertions.rowPtr.length !== data.rowCount + 1) {
      throw new SeqLoomError("INVALID_ARGUMENT", "InsertionStore rowPtr length mismatch");
    }

    this.source = Object.freeze({
      ...data.source,
      chainLengths: data.source.chainLengths ? Object.freeze([...data.source.chainLengths]) : undefined,
    });
    this.rowCount = data.rowCount;
    this.width = data.width;
    this.rows = Object.freeze(data.rows.map((r) => Object.freeze({ ...r })));
    this.embeddedTracks = Object.freeze([...data.embeddedTracks]);
    this.diagnostics = Object.freeze(data.diagnostics.map((d) => Object.freeze({ ...d })));
    this.#slabs = data.slabs;
    this.#insertions = data.insertions;
    this.#coordCache = new Map();
    this.#coordCacheCapacity = Math.max(1, coordCacheCapacity);

    this.#idToIndex = new Map();
    this.#nameToIndices = new Map();
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      this.#idToIndex.set(row.id, i);
      let list = this.#nameToIndices.get(row.name);
      if (!list) {
        list = [];
        this.#nameToIndices.set(row.name, list);
      }
      list.push(i);
    }
  }

  /** Number of slabs holding the row-major matrix. */
  get slabCount(): number {
    return this.#slabs.length;
  }

  /** Total number of insertion runs across all rows. */
  get totalInsertions(): number {
    return this.#insertions.totalInsertions;
  }

  /** Read-only access to CSR insertion buffers (for statistics/renderers). */
  get insertionStore(): InsertionStore {
    return this.#insertions;
  }

  /** Current number of cached row coordinate tables (for diagnostics/tests). */
  get coordCacheSize(): number {
    return this.#coordCache.size;
  }

  #assertRow(row: number): void {
    if (!Number.isInteger(row) || row < 0 || row >= this.rowCount) {
      throw new RangeError(`Invalid row index: ${row}`);
    }
  }

  #assertColumn(column: number): void {
    if (!Number.isInteger(column) || column < 1 || column > this.width) {
      throw new RangeError(`Invalid 1-based match column: ${column}`);
    }
  }

  /** Fast internal numeric code access (0-based row, 1-based match column). */
  codeAt(row: number, column: number): number {
    this.#assertRow(row);
    this.#assertColumn(column);
    return this.#slabs[row >> SLAB_SHIFT][(row & SLAB_MASK) * this.width + (column - 1)];
  }

  /** Fast unchecked numeric code access for tight inner loops (0-based row and 0-based col). */
  codeAtUnchecked(row: number, colZeroBased: number): number {
    return this.#slabs[row >> SLAB_SHIFT][(row & SLAB_MASK) * this.width + colZeroBased];
  }

  /** Character at 0-based row and 1-based match column. */
  at(row: number, column: number): string {
    return codeToChar(this.codeAt(row, column));
  }

  /** Returns a copy of a row's match-column codes (read-only isolation). */
  copyRowCodes(row: number): Uint8Array {
    this.#assertRow(row);
    const slab = this.#slabs[row >> SLAB_SHIFT];
    const start = (row & SLAB_MASK) * this.width;
    return slab.slice(start, start + this.width);
  }

  /** Returns the deterministic row index for an exact row ID ("r0"), or null if absent. */
  findRowById(id: string): number | null {
    return this.#idToIndex.get(id) ?? null;
  }

  /** Returns all 0-based row indices whose original header name matches. */
  findRowsByName(name: string): readonly number[] {
    return this.#nameToIndices.get(name) ?? [];
  }

  /**
   * Resolves a user/CLI row reference: 0-based integer, exact rowId ("r0"), or unique sequence name.
   * Returns `ambiguous` when multiple rows share the same sequence name.
   */
  resolveRow(ref: string | number): CoordinateResult<number> {
    if (typeof ref === "number") {
      if (Number.isInteger(ref) && ref >= 0 && ref < this.rowCount) {
        return { status: "mapped", value: ref };
      }
      return { status: "unmapped", reason: "row-not-found" };
    }
    const byId = this.#idToIndex.get(ref);
    if (byId !== undefined) {
      return { status: "mapped", value: byId };
    }
    const byName = this.#nameToIndices.get(ref);
    if (byName && byName.length === 1) {
      return { status: "mapped", value: byName[0] };
    }
    if (byName && byName.length > 1) {
      return { status: "ambiguous", candidates: [...byName] };
    }
    return { status: "unmapped", reason: "row-not-found" };
  }

  /** Returns all insertions in a 0-based row, ordered by afterMatchColumn. */
  getRowInsertions(row: number): InsertionRecord[] {
    this.#assertRow(row);
    const { rowPtr, afterCol, strOffset, seqBytes } = this.#insertions;
    const start = rowPtr[row];
    const end = rowPtr[row + 1];
    if (start === end) return [];
    const result: InsertionRecord[] = new Array(end - start);
    for (let i = start; i < end; i++) {
      result[i - start] = {
        afterMatchColumn: afterCol[i],
        sequence: decodeAscii(seqBytes, strOffset[i], strOffset[i + 1]),
      };
    }
    return result;
  }

  /** Returns the insertion string at (row, afterMatchColumn), or null if none. */
  getInsertionAt(row: number, afterMatchColumn: number): string | null {
    this.#assertRow(row);
    if (!Number.isInteger(afterMatchColumn) || afterMatchColumn < 0 || afterMatchColumn > this.width) {
      throw new RangeError(`Invalid insertion boundary: ${afterMatchColumn}`);
    }
    const { rowPtr, afterCol, strOffset, seqBytes } = this.#insertions;
    let lo = rowPtr[row];
    let hi = rowPtr[row + 1] - 1;
    // Binary search on strictly ascending afterCol within the row
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const boundary = afterCol[mid];
      if (boundary === afterMatchColumn) {
        return decodeAscii(seqBytes, strOffset[mid], strOffset[mid + 1]);
      }
      if (boundary < afterMatchColumn) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  /** Reconstructs the full unaligned biological residue sequence (uppercase match + lowercase insertions, no gaps/stops). */
  getRowSequence(row: number): string {
    this.#assertRow(row);
    const slab = this.#slabs[row >> SLAB_SHIFT];
    const offset = (row & SLAB_MASK) * this.width;
    const { rowPtr, afterCol, strOffset, seqBytes } = this.#insertions;
    let insIdx = rowPtr[row];
    const insEnd = rowPtr[row + 1];
    const parts: string[] = [];

    for (let boundary = 0; boundary <= this.width; boundary++) {
      if (insIdx < insEnd && afterCol[insIdx] === boundary) {
        parts.push(decodeAscii(seqBytes, strOffset[insIdx], strOffset[insIdx + 1]));
        insIdx++;
      }
      if (boundary < this.width) {
        const code = slab[offset + boundary];
        if (isResidueCode(code)) {
          parts.push(codeToChar(code));
        }
      }
    }
    return parts.join("");
  }

  #getRowCoordIndex(row: number): CachedRowIndex {
    const existing = this.#coordCache.get(row);
    if (existing) {
      // Refresh LRU recency
      this.#coordCache.delete(row);
      this.#coordCache.set(row, existing);
      return existing;
    }

    const slab = this.#slabs[row >> SLAB_SHIFT];
    const rowOffset = (row & SLAB_MASK) * this.width;
    const { rowPtr, afterCol, strOffset } = this.#insertions;
    const insStart = rowPtr[row];
    const insEnd = rowPtr[row + 1];
    const insCount = insEnd - insStart;
    const resLen = this.rows[row].residueLength;

    const colToRes = new Int32Array(this.width);
    const resToTarget = new Int32Array(resLen);
    const insStartRes = new Uint32Array(insCount);

    let resPos = 0; // 1-based counter as we increment
    let localIns = 0;

    for (let boundary = 0; boundary <= this.width; boundary++) {
      if (localIns < insCount && afterCol[insStart + localIns] === boundary) {
        const globalIns = insStart + localIns;
        const len = strOffset[globalIns + 1] - strOffset[globalIns];
        insStartRes[localIns] = resPos + 1;
        const encodedIns = -(localIns + 1);
        for (let k = 0; k < len; k++) {
          resToTarget[resPos] = encodedIns;
          resPos++;
        }
        localIns++;
      }
      if (boundary < this.width) {
        const code = slab[rowOffset + boundary];
        if (isResidueCode(code)) {
          resPos++;
          colToRes[boundary] = resPos;
          resToTarget[resPos - 1] = boundary + 1; // 1-based match column
        }
      }
    }

    const index: CachedRowIndex = { colToRes, resToTarget, insStartRes };
    if (this.#coordCache.size >= this.#coordCacheCapacity) {
      const oldestKey = this.#coordCache.keys().next().value;
      if (oldestKey !== undefined) this.#coordCache.delete(oldestKey);
    }
    this.#coordCache.set(row, index);
    return index;
  }

  /** Structured coordinate resolution: 1-based match column -> 1-based biological residuePosition. */
  resolveColumnToResidue(row: number, column: number): CoordinateResult<number> {
    if (!Number.isInteger(row) || row < 0 || row >= this.rowCount) {
      return { status: "unmapped", reason: "row-not-found" };
    }
    if (!Number.isInteger(column) || column < 1 || column > this.width) {
      return { status: "unmapped", reason: "out-of-range" };
    }
    const code = this.codeAtUnchecked(row, column - 1);
    if (code === CODE_GAP) return { status: "unmapped", reason: "gap" };
    if (code === CODE_STOP) return { status: "unmapped", reason: "stop" };
    const index = this.#getRowCoordIndex(row);
    return { status: "mapped", value: index.colToRes[column - 1] };
  }

  /** Convenience nullable wrapper for 1-based match column -> 1-based biological residuePosition. */
  columnToResidue(row: number, column: number): number | null {
    this.#assertRow(row);
    this.#assertColumn(column);
    const res = this.resolveColumnToResidue(row, column);
    return res.status === "mapped" ? res.value : null;
  }

  /** Structured coordinate resolution: 1-based biological residuePosition -> LocalPosition (match or insertion). */
  resolveResidueToLocal(row: number, position: number): CoordinateResult<LocalPosition> {
    if (!Number.isInteger(row) || row < 0 || row >= this.rowCount) {
      return { status: "unmapped", reason: "row-not-found" };
    }
    if (!Number.isInteger(position) || position < 1 || position > this.rows[row].residueLength) {
      return { status: "unmapped", reason: "out-of-range" };
    }
    const index = this.#getRowCoordIndex(row);
    const target = index.resToTarget[position - 1];
    if (target > 0) {
      return { status: "mapped", value: { kind: "match", column: target } };
    }
    const localIns = -target - 1;
    const globalIns = this.#insertions.rowPtr[row] + localIns;
    return {
      status: "mapped",
      value: {
        kind: "insertion",
        afterMatchColumn: this.#insertions.afterCol[globalIns],
        offset: position - index.insStartRes[localIns] + 1,
      },
    };
  }

  /** Convenience nullable wrapper for 1-based biological residuePosition -> LocalPosition. */
  residueToLocal(row: number, position: number): LocalPosition | null {
    this.#assertRow(row);
    if (!Number.isInteger(position) || position < 1) {
      throw new RangeError(`Invalid 1-based residue position: ${position}`);
    }
    const res = this.resolveResidueToLocal(row, position);
    return res.status === "mapped" ? res.value : null;
  }

  /**
   * Produces a payload + Transferable ArrayBuffer list for zero-copy Web Worker postMessage.
   * Warning: transferring the returned ArrayBuffers detaches them from the current thread.
   */
  toTransferable(): { data: TransferableAlignmentData; transferables: ArrayBuffer[] } {
    const seen = new Set<ArrayBuffer>();
    const transferables: ArrayBuffer[] = [];
    const add = (buf: ArrayBufferLike): void => {
      if (buf instanceof ArrayBuffer && !seen.has(buf)) {
        seen.add(buf);
        transferables.push(buf);
      }
    };
    for (const slab of this.#slabs) add(slab.buffer);
    add(this.#insertions.rowPtr.buffer);
    add(this.#insertions.afterCol.buffer);
    add(this.#insertions.strOffset.buffer);
    add(this.#insertions.seqBytes.buffer);

    return {
      data: {
        source: this.source,
        rowCount: this.rowCount,
        width: this.width,
        rows: this.rows,
        slabs: this.#slabs,
        insertions: this.#insertions,
        embeddedTracks: this.embeddedTracks,
        diagnostics: this.diagnostics,
      },
      transferables,
    };
  }

  static fromTransferable(data: TransferableAlignmentData): AlignmentModel {
    return new AlignmentModel(data);
  }
}

function decodeAscii(bytes: Uint8Array, start: number, end: number): string {
  const len = end - start;
  if (len <= 0) return "";
  // Chunked String.fromCharCode avoids call stack overflow on very long insertions
  if (len <= 8192) {
    let out = "";
    for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }
  const chunks: string[] = [];
  for (let i = start; i < end; i += 8192) {
    const limit = Math.min(i + 8192, end);
    let part = "";
    for (let j = i; j < limit; j++) part += String.fromCharCode(bytes[j]);
    chunks.push(part);
  }
  return chunks.join("");
}

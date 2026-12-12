import {
  CODE_GAP,
  CODE_STOP,
  codeToChar,
  isResidueCode,
} from "./alphabet.ts";
import { SeqLoomError, type Diagnostic } from "./errors.ts";
import { sha256String } from "./sha256.ts";
import type { TrackSpec } from "./tracks.ts";

export const MAX_SLAB_ROWS = 1024;
export const SLAB_ROWS = MAX_SLAB_ROWS;
export const SLAB_SHIFT = 10;
export const SLAB_MASK = SLAB_ROWS - 1;
export const TARGET_SLAB_BYTES = 2 * 1024 * 1024; // ~2 MiB per slab cap for shallow-wide MSAs

/**
 * Selects an optimal power-of-2 slab row count based on match width so shallow-wide
 * alignments (e.g. 1 x 100,000) never allocate 98 MiB for a single slab, while deep
 * alignments (width <= 2,048) still use full 1024-row slabs with O(1) bitshift indexing.
 */
export function chooseSlabShift(width: number): number {
  if (width <= 0) return 10;
  const maxRowsForBudget = Math.max(1, Math.floor(TARGET_SLAB_BYTES / width));
  const clamped = Math.min(MAX_SLAB_ROWS, maxRowsForBudget);
  return Math.floor(Math.log2(clamped));
}

export type Format = "a3m" | "fasta" | "clustal" | "stockholm";
export type ChainMetadataStatus = "absent" | "unverified" | "valid" | "invalid";

/**
 * Canonical biological sequence identity (v0.3 P0 #2):
 * Normalization `protein-ungapped@1` includes all uppercase biological match residues
 * (standard 20 AA + U/O/B/Z/J/X) and uppercased A3M insertion residues, excluding '-' gaps and '*' stops.
 */
export interface SequenceIdentity {
  readonly algorithm: "sha256";
  readonly normalization: "protein-ungapped@1";
  readonly sha256: string;
  readonly length: number;
}

export const PARSED_IDENTITY_VERSION = 2 as const;

export interface SourceMeta {
  readonly format: Format;
  /** Raw input byte SHA-256 digest (when computed or provided). */
  readonly sha256?: string;
  /** Schema version of `parsedSha256` canonical record identity (currently 2: `seqloom-record@2`). */
  readonly parsedIdentityVersion: typeof PARSED_IDENTITY_VERSION;
  /**
   * Always-available deterministic SHA-256 of the complete parsed scientific record identity
   * (`seqloom-record@2`: format, blockIndex, dimensions, ordered row id/name/description,
   * ColabFold chainLengths/chainCardinality, embeddedTracks, match matrix slabs, and CSR insertions).
   */
  readonly parsedSha256: string;
  /** 0-based parsed alignment block index (relevant for MMseqs2 \0 multi-block A3M). */
  readonly blockIndex: number;
  readonly byteLength: number;
  readonly chainLengths?: readonly number[];
  readonly chainCardinality?: readonly number[];
  /** Only `valid` metadata may be used as a chain-level mapping; validity is structural, not biological. */
  readonly chainMetadataStatus: ChainMetadataStatus;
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
  readonly slabShift?: number;
  readonly rows: readonly RowMeta[];
  readonly slabs: readonly Uint8Array[];
  readonly insertions: InsertionStore;
  readonly embeddedTracks: readonly TrackSpec[];
  readonly diagnostics: readonly Diagnostic[];
}

interface CachedRowIndex {
  readonly colToRes: Int32Array;
  readonly resToTarget: Int32Array;
  readonly insStartRes: Uint32Array;
}

const DEFAULT_COORD_LRU_CAPACITY = 64;
export const MAX_COORD_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_SEQUENCE_IDENTITY_CACHE_ENTRIES = 1024;

/** Typed-array metadata is copied to frozen number arrays (the canonical JSON representation). */
function freezeMetadata<T>(value: T, seen = new WeakSet<object>()): T {
  if (!value || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) {
    if (value instanceof DataView || typeof (value as unknown as { length?: unknown }).length !== "number") {
      throw new SeqLoomError("INVALID_ARGUMENT", "Metadata requires JSON-compatible arrays");
    }
    return Object.freeze(Array.from(value as unknown as ArrayLike<number>)) as unknown as T;
  }
  if (value instanceof ArrayBuffer || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) {
    throw new SeqLoomError("INVALID_ARGUMENT", "Metadata requires JSON-compatible objects");
  }
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (i in value) value[i] = freezeMetadata(value[i], seen);
  } else {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = freezeMetadata(record[key], seen);
  }
  return Object.freeze(value);
}

// Take ownership by moving the backing buffers, not by copying a large matrix.
function takeAlignmentOwnership(data: TransferableAlignmentData): TransferableAlignmentData {
  const buffers = new Set<ArrayBuffer>();
  for (const view of [...data.slabs, data.insertions.rowPtr, data.insertions.afterCol, data.insertions.strOffset, data.insertions.seqBytes]) {
    if (!(view.buffer instanceof ArrayBuffer)) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Alignment buffers must be transferable ArrayBuffers");
    }
    buffers.add(view.buffer);
  }
  return structuredClone(data, { transfer: [...buffers] });
}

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
  readonly slabShift: number;
  readonly slabRows: number;
  readonly rows: readonly RowMeta[];
  readonly embeddedTracks: readonly TrackSpec[];
  readonly diagnostics: readonly Diagnostic[];

  readonly #slabMask: number;
  readonly #slabs: readonly Uint8Array[];
  readonly #insertions: InsertionStore;
  readonly #idToIndex: Map<string, number>;
  readonly #nameToIndices: Map<string, number[]>;
  readonly #coordCache: Map<number, CachedRowIndex>;
  readonly #coordCacheCapacity: number;
  readonly #seqIdentityCache = new Map<number, SequenceIdentity>();
  #coordCacheBytes = 0;
  #moved = false;
  #gapCounts?: Uint32Array;

  /** Takes ownership of data's ArrayBuffers, detaching the caller's views without copying the matrix. */
  constructor(data: TransferableAlignmentData, coordCacheCapacity = DEFAULT_COORD_LRU_CAPACITY) {
    if (data.rowCount <= 0 || data.width <= 0) throw new SeqLoomError("PARSE_ERROR", "Empty alignment");
    if (data.rows.length !== data.rowCount) throw new SeqLoomError("INVALID_ARGUMENT", "Row metadata length mismatch");
    if (data.insertions.rowPtr.length !== data.rowCount + 1) throw new SeqLoomError("INVALID_ARGUMENT", "rowPtr length mismatch");

    data = takeAlignmentOwnership(data);

    this.slabShift = data.slabShift ?? SLAB_SHIFT;
    this.slabRows = 1 << this.slabShift;
    this.#slabMask = this.slabRows - 1;

    this.source = Object.freeze({
      ...data.source,
      chainMetadataStatus: data.source.chainMetadataStatus ??
        (data.source.chainLengths || data.source.chainCardinality ? "unverified" : "absent"),
      chainLengths: data.source.chainLengths ? Object.freeze([...data.source.chainLengths]) : undefined,
      chainCardinality: data.source.chainCardinality
        ? Object.freeze([...data.source.chainCardinality])
        : undefined,
    });
    this.rowCount = data.rowCount;
    this.width = data.width;
    this.rows = Object.freeze(data.rows.map((r) => Object.freeze({ ...r })));
    this.embeddedTracks = freezeMetadata(data.embeddedTracks);
    this.diagnostics = freezeMetadata(data.diagnostics);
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

  get slabCount(): number {
    this.#assertLive();
    return this.#slabs.length;
  }

  /** Actual allocated bytes across slabs + CSR arrays (for accurate memory budgeting/caching). */
  get allocatedBytes(): number {
    this.#assertLive();
    let bytes = 0;
    for (const s of this.#slabs) bytes += s.byteLength;
    bytes +=
      this.#insertions.rowPtr.byteLength +
      this.#insertions.afterCol.byteLength +
      this.#insertions.strOffset.byteLength +
      this.#insertions.seqBytes.byteLength;
    return bytes;
  }

  get totalInsertions(): number {
    this.#assertLive();
    return this.#insertions.totalInsertions;
  }

  /** A snapshot. Mutating or transferring its arrays never modifies this model. */
  get insertionStore(): InsertionStore {
    this.#assertLive();
    const s = this.#insertions;
    return { rowPtr: s.rowPtr.slice(), afterCol: s.afterCol.slice(), strOffset: s.strOffset.slice(), seqBytes: s.seqBytes.slice(), totalInsertions: s.totalInsertions };
  }

  /**
   * Advanced zero-copy borrowed view, for trusted internal algorithms only.
   * Never mutate or transfer these buffers and never retain them beyond this model's lifetime.
   * Violating this contract invalidates scientific results and caches.
   */
  borrowInsertionStoreUnsafe(): InsertionStore {
    this.#assertLive();
    return this.#insertions;
  }

  get coordCacheSize(): number {
    this.#assertLive();
    return this.#coordCache.size;
  }

  get coordCacheBytes(): number { this.#assertLive(); return this.#coordCacheBytes; }

  #assertLive(): void {
    if (this.#moved) throw new SeqLoomError("INVALID_ARGUMENT", "AlignmentModel buffers have been transferred; this model is no longer usable");
  }

  #assertRow(row: number): void {
    this.#assertLive();
    if (!Number.isInteger(row) || row < 0 || row >= this.rowCount) {
      throw new RangeError(`Invalid row index: ${row}`);
    }
  }

  #assertColumn(column: number): void {
    if (!Number.isInteger(column) || column < 1 || column > this.width) {
      throw new RangeError(`Invalid 1-based match column: ${column}`);
    }
  }

  /** Exact count across all original rows. A stop symbol is not a gap. */
  gapCount(column: number): number {
    this.#assertLive();
    this.#assertColumn(column);
    // Store count + 1 so zero marks columns that have never been queried.
    const counts = this.#gapCounts ??= new Uint32Array(this.width);
    const index = column - 1;
    if (!counts[index]) {
      let gaps = 0;
      for (let r = 0; r < this.rowCount; r++) {
        if (this.codeAtUnchecked(r, index) === CODE_GAP) gaps++;
      }
      counts[index] = gaps + 1;
    }
    return counts[index] - 1;
  }

  codeAt(row: number, column: number): number {
    this.#assertRow(row);
    this.#assertColumn(column);
    return this.#slabs[row >> this.slabShift][(row & this.#slabMask) * this.width + (column - 1)];
  }

  codeAtUnchecked(row: number, colZeroBased: number): number {
    this.#assertLive();
    return this.#slabs[row >> this.slabShift][(row & this.#slabMask) * this.width + colZeroBased];
  }

  at(row: number, column: number): string {
    return codeToChar(this.codeAt(row, column));
  }

  copyRowCodes(row: number): Uint8Array {
    this.#assertRow(row);
    const slab = this.#slabs[row >> this.slabShift];
    const start = (row & this.#slabMask) * this.width;
    return slab.slice(start, start + this.width);
  }

  findRowById(id: string): number | null {
    this.#assertLive();
    return this.#idToIndex.get(id) ?? null;
  }

  findRowsByName(name: string): readonly number[] {
    this.#assertLive();
    return [...(this.#nameToIndices.get(name) ?? [])];
  }

  resolveRow(ref: string | number): CoordinateResult<number> {
    this.#assertLive();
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

  getInsertionAt(row: number, afterMatchColumn: number): string | null {
    this.#assertRow(row);
    if (!Number.isInteger(afterMatchColumn) || afterMatchColumn < 0 || afterMatchColumn > this.width) {
      throw new RangeError(`Invalid insertion boundary: ${afterMatchColumn}`);
    }
    const { rowPtr, afterCol, strOffset, seqBytes } = this.#insertions;
    let lo = rowPtr[row];
    let hi = rowPtr[row + 1] - 1;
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
    const slab = this.#slabs[row >> this.slabShift];
    const offset = (row & this.#slabMask) * this.width;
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

  /**
   * Computes (and caches) the canonical `protein-ungapped@1` SequenceIdentity for a row:
   * uppercase biological residues including A3M insertions & U/O/B/Z/J/X, excluding '-' gaps and '*' stops.
   */
  getRowSequenceIdentity(row: number): SequenceIdentity {
    this.#assertRow(row);
    const cached = this.#seqIdentityCache.get(row);
    if (cached) {
      this.#seqIdentityCache.delete(row);
      this.#seqIdentityCache.set(row, cached);
      return cached;
    }
    const normalized = this.getRowSequence(row).toUpperCase();
    const id: SequenceIdentity = Object.freeze({
      algorithm: "sha256",
      normalization: "protein-ungapped@1",
      sha256: sha256String(normalized),
      length: normalized.length,
    });
    if (this.#seqIdentityCache.size >= MAX_SEQUENCE_IDENTITY_CACHE_ENTRIES) {
      const oldest = this.#seqIdentityCache.keys().next().value;
      if (oldest !== undefined) this.#seqIdentityCache.delete(oldest);
    }
    this.#seqIdentityCache.set(row, id);
    return id;
  }

  /** Finds all 0-based row indices matching a canonical `protein-ungapped@1` sequenceSha256. */
  findRowsBySequenceSha256(sequenceSha256: string): number[] {
    const target = sequenceSha256.toLowerCase();
    const matches: number[] = [];
    for (let r = 0; r < this.rowCount; r++) {
      if (this.getRowSequenceIdentity(r).sha256 === target) {
        matches.push(r);
      }
    }
    return matches;
  }

  #getRowCoordIndex(row: number): CachedRowIndex {
    const existing = this.#coordCache.get(row);
    if (existing) {
      this.#coordCache.delete(row);
      this.#coordCache.set(row, existing);
      return existing;
    }

    const slab = this.#slabs[row >> this.slabShift];
    const rowOffset = (row & this.#slabMask) * this.width;
    const { rowPtr, afterCol, strOffset } = this.#insertions;
    const insStart = rowPtr[row];
    const insEnd = rowPtr[row + 1];
    const insCount = insEnd - insStart;
    const resLen = this.rows[row].residueLength;

    const colToRes = new Int32Array(this.width);
    const resToTarget = new Int32Array(resLen);
    const insStartRes = new Uint32Array(insCount);

    let resPos = 0;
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
          resToTarget[resPos - 1] = boundary + 1;
        }
      }
    }

    const index: CachedRowIndex = { colToRes, resToTarget, insStartRes };
    const bytes = colToRes.byteLength + resToTarget.byteLength + insStartRes.byteLength;
    while (this.#coordCache.size > 0 && (this.#coordCache.size >= this.#coordCacheCapacity || this.#coordCacheBytes + bytes > MAX_COORD_CACHE_BYTES)) {
      const oldestKey = this.#coordCache.keys().next().value;
      if (oldestKey === undefined) break;
      const old = this.#coordCache.get(oldestKey)!;
      this.#coordCacheBytes -= old.colToRes.byteLength + old.resToTarget.byteLength + old.insStartRes.byteLength;
      this.#coordCache.delete(oldestKey);
    }
    if (bytes <= MAX_COORD_CACHE_BYTES) {
      this.#coordCache.set(row, index);
      this.#coordCacheBytes += bytes;
    }
    return index;
  }

  resolveColumnToResidue(row: number, column: number): CoordinateResult<number> {
    this.#assertLive();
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

  columnToResidue(row: number, column: number): number | null {
    this.#assertRow(row);
    this.#assertColumn(column);
    const res = this.resolveColumnToResidue(row, column);
    return res.status === "mapped" ? res.value : null;
  }

  resolveResidueToLocal(row: number, position: number): CoordinateResult<LocalPosition> {
    this.#assertLive();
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

  residueToLocal(row: number, position: number): LocalPosition | null {
    this.#assertRow(row);
    if (!Number.isInteger(position) || position < 1) {
      throw new RangeError(`Invalid 1-based residue position: ${position}`);
    }
    const res = this.resolveResidueToLocal(row, position);
    return res.status === "mapped" ? res.value : null;
  }

  /** Moves ownership out of this model; scientific queries fail from this point onward. */
  toTransferable(): { data: TransferableAlignmentData; transferables: ArrayBuffer[] } {
    this.#assertLive();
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

    this.#gapCounts = undefined;
    this.#moved = true;
    this.#coordCache.clear();
    this.#coordCacheBytes = 0;
    this.#seqIdentityCache.clear();

    return {
      data: {
        source: this.source,
        rowCount: this.rowCount,
        width: this.width,
        slabShift: this.slabShift,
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
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

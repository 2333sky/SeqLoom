import { isResidueCode } from "../core/alphabet.ts";
import { SeqLoomError, type Diagnostic } from "../core/errors.ts";
import {
  AlignmentModel,
  SLAB_MASK,
  SLAB_ROWS,
  SLAB_SHIFT,
  type Format,
  type InsertionStore,
  type RowMeta,
} from "../core/model.ts";
import type { TrackSpec } from "../core/tracks.ts";
import type { DuplicateNamePolicy, ParseLimits } from "./limits.ts";

export interface RawInsertionInput {
  readonly afterMatchColumn: number;
  readonly bytes: Uint8Array;
}

/**
 * Single-pass Row-Slab + CSR TypedArray builder.
 * Allocates fixed 1024-row Uint8Array slabs as rows arrive — zero matrix reallocations,
 * works identically for sync strings, local files, gzip streams, and stdin pipes.
 */
export class AlignmentBuilder {
  readonly #format: Format;
  readonly #limits: ParseLimits;
  readonly #duplicatePolicy: DuplicateNamePolicy;

  #width = 0;
  #rowCount = 0;
  #slabs: Uint8Array[] = [];
  #rows: RowMeta[] = [];
  #seenNames = new Set<string>();
  #duplicateNameCount = 0;
  #diagnostics: Diagnostic[] = [];
  #embeddedTracks: TrackSpec[] = [];

  // Dynamic CSR buffers (grown geometrically, trimmed on finish)
  #rowPtr: Uint32Array = new Uint32Array(256);
  #afterCol: Uint32Array = new Uint32Array(256);
  #strOffset: Uint32Array = new Uint32Array(256);
  #seqBytes: Uint8Array = new Uint8Array(1024);
  #insCount = 0;
  #seqByteLen = 0;

  #byteLength = 0;
  #sha256?: string;
  #chainLengths?: readonly number[];
  #blockCount?: number;

  constructor(format: Format, limits: ParseLimits, duplicatePolicy: DuplicateNamePolicy = "allow") {
    this.#format = format;
    this.#limits = limits;
    this.#duplicatePolicy = duplicatePolicy;
    this.#rowPtr[0] = 0;
    this.#strOffset[0] = 0;
  }

  get width(): number {
    return this.#width;
  }

  get rowCount(): number {
    return this.#rowCount;
  }

  setSourceInfo(info: {
    byteLength?: number;
    sha256?: string;
    chainLengths?: readonly number[];
    blockCount?: number;
  }): void {
    if (info.byteLength !== undefined) this.#byteLength = info.byteLength;
    if (info.sha256 !== undefined) this.#sha256 = info.sha256;
    if (info.chainLengths !== undefined) this.#chainLengths = info.chainLengths;
    if (info.blockCount !== undefined) this.#blockCount = info.blockCount;
  }

  addDiagnostic(diag: Diagnostic): void {
    this.#diagnostics.push(diag);
  }

  addEmbeddedTrack(track: TrackSpec): void {
    this.#embeddedTracks.push(track);
  }

  #ensureRowPtrCapacity(needed: number): void {
    if (needed <= this.#rowPtr.length) return;
    let nextCap = this.#rowPtr.length;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint32Array(nextCap);
    next.set(this.#rowPtr);
    this.#rowPtr = next;
  }

  #ensureInsCapacity(needed: number): void {
    if (needed <= this.#afterCol.length) return;
    let nextCap = this.#afterCol.length;
    while (nextCap < needed) nextCap *= 2;
    const nextAfter = new Uint32Array(nextCap);
    nextAfter.set(this.#afterCol.subarray(0, this.#insCount));
    this.#afterCol = nextAfter;

    const nextOff = new Uint32Array(nextCap + 1);
    nextOff.set(this.#strOffset.subarray(0, this.#insCount + 1));
    this.#strOffset = nextOff;
  }

  #ensureSeqBytesCapacity(needed: number): void {
    if (needed <= this.#seqBytes.length) return;
    let nextCap = this.#seqBytes.length;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.#seqBytes.subarray(0, this.#seqByteLen));
    this.#seqBytes = next;
  }

  /**
   * Appends one validated row into the current Row-Slab and CSR insertion store.
   * `matchCodes` must contain valid alphabet codes (0..27) of exact match width.
   */
  addRow(
    name: string,
    description: string,
    matchCodes: Uint8Array,
    insertions?: readonly RawInsertionInput[],
  ): void {
    if (!name) {
      throw new SeqLoomError("PARSE_ERROR", `Empty sequence identifier at row ${this.#rowCount}`);
    }
    if (this.#seenNames.has(name)) {
      if (this.#duplicatePolicy === "reject") {
        throw new SeqLoomError("PARSE_ERROR", `Duplicate sequence identifier: ${name}`, {
          row: this.#rowCount,
          name,
        });
      }
      this.#duplicateNameCount++;
    } else {
      this.#seenNames.add(name);
    }

    const rowWidth = matchCodes.length;
    if (rowWidth === 0) {
      throw new SeqLoomError("PARSE_ERROR", `Empty match sequence for '${name}' at row ${this.#rowCount}`);
    }
    if (this.#rowCount === 0) {
      if (rowWidth > this.#limits.maxWidth) {
        throw new SeqLoomError(
          "LIMIT_EXCEEDED",
          `Alignment match width ${rowWidth} exceeds maxWidth limit ${this.#limits.maxWidth}`,
          { width: rowWidth, maxWidth: this.#limits.maxWidth },
        );
      }
      if (!Number.isSafeInteger(SLAB_ROWS * rowWidth)) {
        throw new SeqLoomError("LIMIT_EXCEEDED", "Slab byte allocation overflows safe integer");
      }
      this.#width = rowWidth;
    } else if (rowWidth !== this.#width) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Unequal match width for '${name}' at row ${this.#rowCount}: expected ${this.#width}, got ${rowWidth}`,
        { row: this.#rowCount, name, expected: this.#width, actual: rowWidth },
      );
    }

    const nextRowCount = this.#rowCount + 1;
    if (nextRowCount > this.#limits.maxRows) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Row count exceeds maxRows limit ${this.#limits.maxRows}`,
        { maxRows: this.#limits.maxRows },
      );
    }
    const nextCells = nextRowCount * this.#width;
    if (!Number.isSafeInteger(nextCells) || nextCells > this.#limits.maxCells) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Alignment cell count (${nextCells}) exceeds maxCells limit ${this.#limits.maxCells}`,
        { cells: nextCells, maxCells: this.#limits.maxCells },
      );
    }

    const slabIndex = this.#rowCount >> SLAB_SHIFT;
    const rowInSlab = this.#rowCount & SLAB_MASK;
    if (slabIndex >= this.#slabs.length) {
      this.#slabs.push(new Uint8Array(SLAB_ROWS * this.#width));
    }
    const slab = this.#slabs[slabIndex];
    slab.set(matchCodes, rowInSlab * this.#width);

    // Count biological residues from match columns
    let residueLength = 0;
    for (let c = 0; c < this.#width; c++) {
      if (isResidueCode(matchCodes[c])) residueLength++;
    }

    // Append CSR insertions (if any)
    if (insertions && insertions.length > 0) {
      if (this.#format !== "a3m") {
        throw new SeqLoomError("PARSE_ERROR", `Insertions are only permitted for A3M format, got ${this.#format}`);
      }
      let prevBoundary = -1;
      for (const ins of insertions) {
        if (
          !Number.isInteger(ins.afterMatchColumn) ||
          ins.afterMatchColumn <= prevBoundary ||
          ins.afterMatchColumn > this.#width ||
          ins.bytes.length === 0
        ) {
          throw new SeqLoomError("PARSE_ERROR", `Invalid insertion boundary ${ins.afterMatchColumn} in row ${this.#rowCount}`);
        }
        prevBoundary = ins.afterMatchColumn;
        const nextInsCount = this.#insCount + 1;
        if (nextInsCount > this.#limits.maxInsertions) {
          throw new SeqLoomError(
            "LIMIT_EXCEEDED",
            `Insertion count exceeds maxInsertions limit ${this.#limits.maxInsertions}`,
            { maxInsertions: this.#limits.maxInsertions },
          );
        }
        const nextSeqByteLen = this.#seqByteLen + ins.bytes.length;
        if (nextSeqByteLen > this.#limits.maxInsertionBytes) {
          throw new SeqLoomError(
            "LIMIT_EXCEEDED",
            `Insertion bytes (${nextSeqByteLen}) exceed maxInsertionBytes limit ${this.#limits.maxInsertionBytes}`,
            { maxInsertionBytes: this.#limits.maxInsertionBytes },
          );
        }
        this.#ensureInsCapacity(nextInsCount);
        this.#ensureSeqBytesCapacity(nextSeqByteLen);
        this.#afterCol[this.#insCount] = ins.afterMatchColumn;
        this.#seqBytes.set(ins.bytes, this.#seqByteLen);
        this.#insCount = nextInsCount;
        this.#seqByteLen = nextSeqByteLen;
        this.#strOffset[this.#insCount] = this.#seqByteLen;
        residueLength += ins.bytes.length;
      }
    }

    this.#ensureRowPtrCapacity(nextRowCount + 1);
    this.#rowPtr[nextRowCount] = this.#insCount;

    this.#rows.push({
      id: `r${this.#rowCount}`,
      name,
      description,
      residueLength,
    });
    this.#rowCount = nextRowCount;
  }

  finish(): AlignmentModel {
    if (this.#rowCount === 0 || this.#width === 0) {
      throw new SeqLoomError("PARSE_ERROR", "Alignment contains no sequences");
    }

    if (this.#duplicateNameCount > 0) {
      this.#diagnostics.push({
        level: "warning",
        code: "DUPLICATE_SEQUENCE_NAMES",
        message: `Input contains ${this.#duplicateNameCount} duplicate sequence name(s); all records were preserved with deterministic row IDs (r0..r${this.#rowCount - 1}).`,
        details: { duplicateCount: this.#duplicateNameCount },
      });
    }

    // Trim the final slab so small alignments do not retain an oversized 1024-row buffer
    const lastRows = this.#rowCount & SLAB_MASK;
    if (lastRows > 0 && this.#slabs.length > 0) {
      const lastIdx = this.#slabs.length - 1;
      const trimmedLen = lastRows * this.#width;
      if (this.#slabs[lastIdx].length !== trimmedLen) {
        this.#slabs[lastIdx] = this.#slabs[lastIdx].slice(0, trimmedLen);
      }
    }

    // Trim CSR buffers to exact size for minimal memory and clean Transferable buffers
    const insertions: InsertionStore = {
      rowPtr: this.#rowPtr.slice(0, this.#rowCount + 1),
      afterCol: this.#afterCol.slice(0, this.#insCount),
      strOffset: this.#strOffset.slice(0, this.#insCount + 1),
      seqBytes: this.#seqBytes.slice(0, this.#seqByteLen),
      totalInsertions: this.#insCount,
    };

    return new AlignmentModel({
      source: {
        format: this.#format,
        sha256: this.#sha256,
        byteLength: this.#byteLength,
        chainLengths: this.#chainLengths,
        blockCount: this.#blockCount,
      },
      rowCount: this.#rowCount,
      width: this.#width,
      rows: this.#rows,
      slabs: this.#slabs,
      insertions,
      embeddedTracks: this.#embeddedTracks,
      diagnostics: this.#diagnostics,
    });
  }
}

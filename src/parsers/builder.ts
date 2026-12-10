import { isResidueCode } from "../core/alphabet.ts";
import { SeqLoomError, type Diagnostic } from "../core/errors.ts";
import {
  AlignmentModel,
  PARSED_IDENTITY_VERSION,
  chooseSlabShift,
  type Format,
  type InsertionStore,
  type RowMeta,
} from "../core/model.ts";
import { Sha256 } from "../core/sha256.ts";
import type { TrackSpec } from "../core/tracks.ts";
import type { DuplicateNamePolicy, ParseLimits } from "./limits.ts";

export interface RawInsertionInput {
  readonly afterMatchColumn: number;
  readonly bytes: Uint8Array;
}

/**
 * Single-pass Row-Slab + CSR TypedArray builder.
 * Dynamically selects power-of-2 slab rows via `chooseSlabShift(width)` (~2 MiB cap per slab)
 * so shallow-wide alignments (e.g. 1 x 100,000) never waste 98 MiB, while deep alignments
 * keep full 1,024-row slabs and O(1) bitshift indexing.
 */
export class AlignmentBuilder {
  readonly #format: Format;
  readonly #limits: ParseLimits;
  readonly #duplicatePolicy: DuplicateNamePolicy;

  #width = 0;
  #slabShift = 10;
  #slabRows = 1024;
  #slabMask = 1023;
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
  #blockIndex = 0;
  #chainLengths?: readonly number[];
  #chainCardinality?: readonly number[];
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
    blockIndex?: number;
    chainLengths?: readonly number[];
    chainCardinality?: readonly number[];
    blockCount?: number;
  }): void {
    if (info.byteLength !== undefined) this.#byteLength = info.byteLength;
    if (info.sha256 !== undefined) this.#sha256 = info.sha256;
    if (info.blockIndex !== undefined) this.#blockIndex = info.blockIndex;
    if (info.chainLengths !== undefined) this.#chainLengths = info.chainLengths;
    if (info.chainCardinality !== undefined) this.#chainCardinality = info.chainCardinality;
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
      this.#slabShift = chooseSlabShift(rowWidth);
      this.#slabRows = 1 << this.#slabShift;
      this.#slabMask = this.#slabRows - 1;
      if (!Number.isSafeInteger(this.#slabRows * rowWidth)) {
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

    const slabIndex = this.#rowCount >> this.#slabShift;
    const rowInSlab = this.#rowCount & this.#slabMask;
    if (slabIndex >= this.#slabs.length) {
      this.#slabs.push(new Uint8Array(this.#slabRows * this.#width));
    }
    const slab = this.#slabs[slabIndex];
    slab.set(matchCodes, rowInSlab * this.#width);

    let residueLength = 0;
    for (let c = 0; c < this.#width; c++) {
      if (isResidueCode(matchCodes[c])) residueLength++;
    }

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

    // Trim the final slab to exact row count so shallow alignments never retain padding
    const lastRows = this.#rowCount & this.#slabMask;
    if (lastRows > 0 && this.#slabs.length > 0) {
      const lastIdx = this.#slabs.length - 1;
      const trimmedLen = lastRows * this.#width;
      if (this.#slabs[lastIdx].length !== trimmedLen) {
        this.#slabs[lastIdx] = this.#slabs[lastIdx].slice(0, trimmedLen);
      }
    }

    const insertions: InsertionStore = {
      rowPtr: this.#rowPtr.slice(0, this.#rowCount + 1),
      afterCol: this.#afterCol.slice(0, this.#insCount),
      strOffset: this.#strOffset.slice(0, this.#insCount + 1),
      seqBytes: this.#seqBytes.slice(0, this.#seqByteLen),
      totalInsertions: this.#insCount,
    };

    // Compute deterministic `seqloom-record@2` ParsedAlignmentIdentity SHA-256 (P0-1):
    // Covers format, blockIndex, dimensions, ordered row id/name/description, ColabFold chainLengths
    // & chainCardinality, canonical embeddedTracks, match matrix slabs, and CSR insertions.
    const hasher = new Sha256();
    const feedStr = (s: string): void => {
      hasher.updateString(`${s.length}:${s}|`);
    };
    hasher.updateString(
      `seqloom-record@${PARSED_IDENTITY_VERSION}|${this.#format}|b${this.#blockIndex}|${this.#rowCount}x${this.#width}|ins${this.#insCount}|`,
    );
    // Ordered scientific row identities (length-prefixed to prevent delimiter collision)
    for (let i = 0; i < this.#rows.length; i++) {
      const r = this.#rows[i];
      feedStr(r.id);
      feedStr(r.name);
      feedStr(r.description);
    }
    // Multimer chain metadata
    feedStr(this.#chainLengths ? this.#chainLengths.join(",") : "");
    feedStr(this.#chainCardinality ? this.#chainCardinality.join(",") : "");
    // Embedded tracks (e.g., Stockholm SS_cons / GR SS)
    hasher.updateString(`tracks:${this.#embeddedTracks.length}|`);
    for (const track of this.#embeddedTracks) {
      feedStr(canonicalJson(track));
    }
    // Match matrix slabs + CSR insertion store
    for (const slab of this.#slabs) hasher.update(slab);
    hasher.update(new Uint8Array(insertions.rowPtr.buffer, insertions.rowPtr.byteOffset, insertions.rowPtr.byteLength));
    hasher.update(new Uint8Array(insertions.afterCol.buffer, insertions.afterCol.byteOffset, insertions.afterCol.byteLength));
    hasher.update(new Uint8Array(insertions.strOffset.buffer, insertions.strOffset.byteOffset, insertions.strOffset.byteLength));
    hasher.update(insertions.seqBytes);
    const parsedSha256 = hasher.digestHex();

    return new AlignmentModel({
      source: {
        format: this.#format,
        sha256: this.#sha256,
        parsedIdentityVersion: PARSED_IDENTITY_VERSION,
        parsedSha256,
        blockIndex: this.#blockIndex,
        byteLength: this.#byteLength,
        chainLengths: this.#chainLengths,
        chainCardinality: this.#chainCardinality,
        blockCount: this.#blockCount,
      },
      rowCount: this.#rowCount,
      width: this.#width,
      slabShift: this.#slabShift,
      rows: this.#rows,
      slabs: this.#slabs,
      insertions,
      embeddedTracks: this.#embeddedTracks,
      diagnostics: this.#diagnostics,
    });
  }
}

/** Deterministic key-sorted JSON serialization for hashing embedded TrackSpecs. */
function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (ArrayBuffer.isView(val)) {
    return JSON.stringify(Array.from(val as unknown as ArrayLike<number>));
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const k of keys) {
    if (obj[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  }
  return `{${parts.join(",")}}`;
}

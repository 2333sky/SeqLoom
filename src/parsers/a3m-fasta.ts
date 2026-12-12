import {
  ANYCASE_MATCH_CODE,
  CODE_INVALID,
  LOWER_INSERTION_VALID,
  UPPER_MATCH_CODE,
} from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, ChainMetadataStatus } from "../core/model.ts";
import { AlignmentBuilder, type RawInsertionInput } from "./builder.ts";
import type { DuplicateNamePolicy, ParseLimits } from "./limits.ts";

const COLABFOLD_HEADER_RE = /^#(\d+(?:,\d+)*)\t(\d+(?:,\d+)*)\s*$/;

export interface A3mFastaParserOptions {
  readonly format: "a3m" | "fasta";
  readonly limits: ParseLimits;
  readonly duplicateNames: DuplicateNamePolicy;
  readonly blockIndex: number;
  readonly sha256?: string;
}

/**
 * Streaming line-oriented parser for A3M and Aligned FASTA.
 * Handles ColabFold #len1,len2 headers, MMseqs2 \0 multi-block files,
 * CRLF, BOM, and multi-line split A3M insertions without buffering the whole text.
 */
export class A3mFastaStreamParser {
  readonly #format: "a3m" | "fasta";
  readonly #builder: AlignmentBuilder;
  readonly #limits: ParseLimits;
  readonly #targetBlockIndex: number;

  #currentBlockIndex = 0;
  #nonEmptyBlocks = 0;
  #currentBlockHasData = false;
  #lineNumber = 0;
  #byteLength = 0;

  // Per-record accumulation buffers
  #header: string | null = null;
  #name = "";
  #matchCodes: number[] = [];
  #insertions: RawInsertionInput[] = [];
  #activeInsBytes: number[] = [];

  #chainLengths?: number[];
  #chainCardinality?: number[];
  #ignoredA3mDots = 0;
  #sawColabfoldHeader = false;
  #invalidColabfoldHeader = false;
  #doneTargetBlock = false;

  constructor(options: A3mFastaParserOptions) {
    this.#format = options.format;
    this.#limits = options.limits;
    this.#targetBlockIndex = options.blockIndex;
    this.#builder = new AlignmentBuilder(options.format, options.limits, options.duplicateNames);
    this.#builder.setSourceInfo({ sha256: options.sha256, blockIndex: options.blockIndex });
  }

  setSha256(sha256: string): void {
    this.#builder.setSourceInfo({ sha256 });
  }

  addByteCount(bytes: number): void {
    this.#byteLength += bytes;
    if (this.#byteLength > this.#limits.maxBytes) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Input size (${this.#byteLength} bytes) exceeds maxBytes limit ${this.#limits.maxBytes}`,
        { byteLength: this.#byteLength, maxBytes: this.#limits.maxBytes },
      );
    }
  }

  /** Called when an MMseqs2 null-byte (\0) block boundary is encountered. */
  onNullSeparator(): void {
    if (this.#currentBlockHasData) {
      this.#nonEmptyBlocks++;
      if (this.#currentBlockIndex === this.#targetBlockIndex) {
        this.#flushRecord();
        this.#doneTargetBlock = true;
      }
      this.#currentBlockIndex++;
      this.#currentBlockHasData = false;
    }
  }

  #parseErr(msg: string, details?: Record<string, unknown>): never {
    throw new SeqLoomError("PARSE_ERROR", msg, details);
  }

  #flushIns(): void {
    if (this.#activeInsBytes.length > 0) {
      this.#insertions.push({ afterMatchColumn: this.#matchCodes.length, bytes: Uint8Array.from(this.#activeInsBytes) });
      this.#activeInsBytes.length = 0;
    }
  }

  feedLine(rawLine: string): void {
    this.#lineNumber++;
    const trimmed = (this.#lineNumber === 1 && rawLine.charCodeAt(0) === 0xfeff ? rawLine.slice(1) : rawLine).trim();
    if (!trimmed) return;

    this.#currentBlockHasData = true;
    if (this.#currentBlockIndex !== this.#targetBlockIndex || this.#doneTargetBlock) return;

    if (this.#header === null && trimmed.startsWith("#")) {
      if (this.#format === "a3m") {
        const match = COLABFOLD_HEADER_RE.exec(trimmed);
        if (this.#sawColabfoldHeader) this.#invalidColabfoldHeader = true;
        this.#sawColabfoldHeader = true;
        if (match) {
          this.#chainLengths = match[1].split(",").map((s) => Number.parseInt(s, 10));
          this.#chainCardinality = match[2].split(",").map((s) => Number.parseInt(s, 10));
          this.#builder.addDiagnostic({
            level: "info",
            code: "COLABFOLD_MULTIMER_HEADER",
            message: `ColabFold multimer header [${this.#chainLengths.join(",")}] x [${this.#chainCardinality.join(",")}]`,
            details: { chainLengths: this.#chainLengths, cardinality: this.#chainCardinality },
          });
          return;
        }
        // Preserve the alignment even when a prospective multimer header is malformed.
        this.#invalidColabfoldHeader = true;
        this.#builder.addDiagnostic({ level: "warning", code: "COLABFOLD_INVALID_HEADER", message: `Invalid ColabFold header at line ${this.#lineNumber}` });
        return;
      }
      this.#parseErr(`Unexpected comment at line ${this.#lineNumber}`, { line: this.#lineNumber });
    }

    if (trimmed.startsWith(">")) {
      this.#flushRecord();
      const header = trimmed.slice(1).trim();
      if (!header) this.#parseErr(`Empty FASTA header at line ${this.#lineNumber}`, { line: this.#lineNumber });
      const spaceIdx = header.search(/\s/);
      this.#header = header;
      this.#name = spaceIdx === -1 ? header : header.slice(0, spaceIdx);
      this.#matchCodes.length = this.#insertions.length = this.#activeInsBytes.length = 0;
      return;
    }

    if (this.#header === null) this.#parseErr(`Sequence before '>' at line ${this.#lineNumber}`, { line: this.#lineNumber });

    const isFasta = this.#format === "fasta";
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed.charCodeAt(i);
      if (ch === 32 || ch === 9) continue;
      if (!isFasta) {
        if (ch === 46) {
          this.#ignoredA3mDots++;
          continue;
        }
        if (ch < 128 && LOWER_INSERTION_VALID[ch] === 1) {
          this.#activeInsBytes.push(ch);
          continue;
        }
      }
      const code = ch < 128 ? (isFasta ? ANYCASE_MATCH_CODE : UPPER_MATCH_CODE)[ch] : CODE_INVALID;
      if (code === CODE_INVALID) {
        this.#parseErr(`Unsupported symbol '${trimmed[i]}' in '${this.#name}' at line ${this.#lineNumber}`, { line: this.#lineNumber, name: this.#name, char: trimmed[i] });
      }
      if (!isFasta) this.#flushIns();
      this.#matchCodes.push(code);
    }
  }

  #flushRecord(): void {
    if (this.#header === null) return;
    this.#flushIns();
    if (this.#matchCodes.length === 0) this.#parseErr(`Record '${this.#name}' has zero match columns`, { name: this.#name });
    this.#builder.addRow(
      this.#name,
      this.#header,
      Uint8Array.from(this.#matchCodes),
      this.#format === "a3m" ? this.#insertions : undefined,
    );
    this.#header = null;
    this.#name = "";
    this.#matchCodes.length = this.#insertions.length = 0;
  }

  finish(): AlignmentModel {
    if (this.#currentBlockHasData) {
      this.#nonEmptyBlocks++;
      if (this.#currentBlockIndex === this.#targetBlockIndex && !this.#doneTargetBlock) {
        this.#flushRecord();
        this.#doneTargetBlock = true;
      }
    }

    if (!this.#doneTargetBlock) {
      this.#parseErr(
        this.#nonEmptyBlocks === 0 ? "Empty alignment input" : `blockIndex ${this.#targetBlockIndex} out of range (${this.#nonEmptyBlocks})`,
        { blockIndex: this.#targetBlockIndex, blockCount: this.#nonEmptyBlocks },
      );
    }

    if (this.#ignoredA3mDots > 0) {
      this.#builder.addDiagnostic({
        level: "warning",
        code: "A3M_DOTS_IGNORED",
        message: `Ignored ${this.#ignoredA3mDots} '.' in A3M`,
        details: { count: this.#ignoredA3mDots },
      });
    }

    if (this.#nonEmptyBlocks > 1) {
      this.#builder.addDiagnostic({
        level: "warning",
        code: "MULTI_BLOCK_A3M",
        message: `${this.#nonEmptyBlocks} A3M blocks; parsed #${this.#targetBlockIndex}`,
        details: { blockCount: this.#nonEmptyBlocks, parsedBlock: this.#targetBlockIndex },
      });
    }

    let chainMetadataStatus: ChainMetadataStatus = this.#sawColabfoldHeader ? "invalid" : "absent";
    if (this.#sawColabfoldHeader && this.#chainLengths && this.#chainCardinality) {
      const sum = this.#chainLengths.reduce((acc, n) => acc + n, 0);
      const validNumbers = [...this.#chainLengths, ...this.#chainCardinality].every(
        (n) => Number.isSafeInteger(n) && n > 0 && n <= this.#limits.maxWidth,
      );
      const valid = !this.#invalidColabfoldHeader && validNumbers &&
        this.#chainLengths.length === this.#chainCardinality.length &&
        Number.isSafeInteger(sum) && sum === this.#builder.width;
      chainMetadataStatus = valid ? "valid" : "invalid";
      if (!valid) this.#builder.addDiagnostic({
        level: "warning", code: "COLABFOLD_INVALID_METADATA",
        message: "Multimer chain metadata is invalid; do not use it for chain mapping",
        details: { chainLengths: this.#chainLengths, cardinality: this.#chainCardinality, width: this.#builder.width },
      });
      if (sum !== this.#builder.width) {
        this.#builder.addDiagnostic({
          level: "warning",
          code: "COLABFOLD_CHAIN_LENGTH_MISMATCH",
          message: `chainLengths sum (${sum}) != width (${this.#builder.width})`,
          details: { chainLengths: this.#chainLengths, sum, width: this.#builder.width },
        });
      }
    }

    this.#builder.setSourceInfo({
      byteLength: this.#byteLength,
      blockIndex: this.#targetBlockIndex,
      chainLengths: this.#sawColabfoldHeader ? this.#chainLengths : undefined,
      chainCardinality: this.#sawColabfoldHeader ? this.#chainCardinality : undefined,
      chainMetadataStatus,
      blockCount: this.#nonEmptyBlocks > 1 ? this.#nonEmptyBlocks : undefined,
    });

    return this.#builder.finish();
  }
}

export function isColabFoldHeader(line: string): boolean {
  return /^#\s*\d/.test(line.trim());
}

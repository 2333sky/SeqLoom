import {
  ANYCASE_MATCH_CODE,
  CODE_INVALID,
  LOWER_INSERTION_VALID,
  UPPER_MATCH_CODE,
} from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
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

  feedLine(rawLine: string): void {
    this.#lineNumber++;
    let line = rawLine;
    if (this.#lineNumber === 1 && line.charCodeAt(0) === 0xfeff) {
      line = line.slice(1);
    }
    const trimmed = line.trim();
    if (!trimmed) return;

    this.#currentBlockHasData = true;
    if (this.#currentBlockIndex !== this.#targetBlockIndex || this.#doneTargetBlock) {
      // Skip non-target blocks while still counting non-empty blocks
      return;
    }

    // Handle ColabFold multimer metadata line before the first '>' record in A3M
    if (this.#header === null && trimmed.startsWith("#")) {
      if (this.#format === "a3m") {
        const match = COLABFOLD_HEADER_RE.exec(trimmed);
        if (match) {
          this.#sawColabfoldHeader = true;
          this.#chainLengths = match[1].split(",").map((s) => Number.parseInt(s, 10));
          this.#chainCardinality = match[2].split(",").map((s) => Number.parseInt(s, 10));
          this.#builder.addDiagnostic({
            level: "info",
            code: "COLABFOLD_MULTIMER_HEADER",
            message: `Parsed ColabFold multimer header with chain lengths [${this.#chainLengths.join(", ")}] and cardinality [${this.#chainCardinality.join(", ")}].`,
            details: { chainLengths: this.#chainLengths, cardinality: this.#chainCardinality },
          });
          return;
        }
      }
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Unexpected comment line before first FASTA header at line ${this.#lineNumber}`,
        { line: this.#lineNumber },
      );
    }

    if (trimmed.startsWith(">")) {
      this.#flushRecord();
      const header = trimmed.slice(1).trim();
      if (!header) {
        throw new SeqLoomError("PARSE_ERROR", `Empty FASTA header at line ${this.#lineNumber}`, {
          line: this.#lineNumber,
        });
      }
      const spaceIdx = header.search(/\s/);
      this.#header = header;
      this.#name = spaceIdx === -1 ? header : header.slice(0, spaceIdx);
      this.#matchCodes.length = 0;
      this.#insertions.length = 0;
      this.#activeInsBytes.length = 0;
      return;
    }

    if (this.#header === null) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Sequence data encountered before first '>' header at line ${this.#lineNumber}`,
        { line: this.#lineNumber },
      );
    }

    // Parse sequence characters in tight ASCII loop
    if (this.#format === "fasta") {
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed.charCodeAt(i);
        if (ch === 32 || ch === 9) continue; // ignore internal whitespace
        const code = ch < 128 ? ANYCASE_MATCH_CODE[ch] : CODE_INVALID;
        if (code === CODE_INVALID) {
          throw new SeqLoomError(
            "PARSE_ERROR",
            `Unsupported residue '${trimmed[i]}' in FASTA sequence '${this.#name}' at line ${this.#lineNumber}`,
            { line: this.#lineNumber, name: this.#name, char: trimmed[i] },
          );
        }
        this.#matchCodes.push(code);
      }
    } else {
      // A3M mode: uppercase & '-' & '*' are match columns; lowercase [a-z] are insertions; '.' is ignored with diagnostic
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed.charCodeAt(i);
        if (ch === 32 || ch === 9) continue;
        if (ch === 46 /* '.' */) {
          this.#ignoredA3mDots++;
          continue;
        }
        if (ch < 128 && LOWER_INSERTION_VALID[ch] === 1) {
          this.#activeInsBytes.push(ch);
          continue;
        }
        const code = ch < 128 ? UPPER_MATCH_CODE[ch] : CODE_INVALID;
        if (code === CODE_INVALID) {
          throw new SeqLoomError(
            "PARSE_ERROR",
            `Unsupported symbol '${trimmed[i]}' in A3M sequence '${this.#name}' at line ${this.#lineNumber}`,
            { line: this.#lineNumber, name: this.#name, char: trimmed[i] },
          );
        }
        if (this.#activeInsBytes.length > 0) {
          this.#insertions.push({
            afterMatchColumn: this.#matchCodes.length,
            bytes: Uint8Array.from(this.#activeInsBytes),
          });
          this.#activeInsBytes.length = 0;
        }
        this.#matchCodes.push(code);
      }
    }
  }

  #flushRecord(): void {
    if (this.#header === null) return;
    if (this.#activeInsBytes.length > 0) {
      this.#insertions.push({
        afterMatchColumn: this.#matchCodes.length,
        bytes: Uint8Array.from(this.#activeInsBytes),
      });
      this.#activeInsBytes.length = 0;
    }
    if (this.#matchCodes.length === 0) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Record '${this.#name}' has zero match columns`,
        { name: this.#name },
      );
    }
    this.#builder.addRow(
      this.#name,
      this.#header,
      Uint8Array.from(this.#matchCodes),
      this.#format === "a3m" ? this.#insertions : undefined,
    );
    this.#header = null;
    this.#name = "";
    this.#matchCodes.length = 0;
    this.#insertions.length = 0;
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
      throw new SeqLoomError(
        "PARSE_ERROR",
        this.#nonEmptyBlocks === 0
          ? "Empty alignment input"
          : `Requested blockIndex ${this.#targetBlockIndex} does not exist (found ${this.#nonEmptyBlocks} block(s))`,
        { blockIndex: this.#targetBlockIndex, blockCount: this.#nonEmptyBlocks },
      );
    }

    if (this.#ignoredA3mDots > 0) {
      this.#builder.addDiagnostic({
        level: "warning",
        code: "A3M_DOTS_IGNORED",
        message: `Ignored ${this.#ignoredA3mDots} '.' character(s) in A3M input; dots are not added to match columns.`,
        details: { count: this.#ignoredA3mDots },
      });
    }

    if (this.#nonEmptyBlocks > 1) {
      this.#builder.addDiagnostic({
        level: "warning",
        code: "MULTI_BLOCK_A3M",
        message: `Detected ${this.#nonEmptyBlocks} null-separated alignment blocks (MMseqs2/ColabFold format); parsed block ${this.#targetBlockIndex}.`,
        details: { blockCount: this.#nonEmptyBlocks, parsedBlock: this.#targetBlockIndex },
      });
    }

    if (this.#sawColabfoldHeader && this.#chainLengths) {
      const sum = this.#chainLengths.reduce((acc, n) => acc + n, 0);
      if (sum !== this.#builder.width) {
        this.#builder.addDiagnostic({
          level: "warning",
          code: "COLABFOLD_CHAIN_LENGTH_MISMATCH",
          message: `ColabFold header chainLengths sum (${sum}) does not equal alignment match width (${this.#builder.width}).`,
          details: { chainLengths: this.#chainLengths, sum, width: this.#builder.width },
        });
      }
    }

    this.#builder.setSourceInfo({
      byteLength: this.#byteLength,
      blockIndex: this.#targetBlockIndex,
      chainLengths: this.#sawColabfoldHeader ? this.#chainLengths : undefined,
      chainCardinality: this.#sawColabfoldHeader ? this.#chainCardinality : undefined,
      blockCount: this.#nonEmptyBlocks > 1 ? this.#nonEmptyBlocks : undefined,
    });

    return this.#builder.finish();
  }
}

export function isColabFoldHeader(line: string): boolean {
  return COLABFOLD_HEADER_RE.test(line.trim());
}

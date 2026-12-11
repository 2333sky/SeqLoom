import { SeqLoomError } from "../core/errors.ts";
import type { Format } from "../core/model.ts";

export interface ParseLimits {
  /** Maximum uncompressed input bytes (default: 512 MiB). */
  readonly maxBytes: number;
  /** Maximum number of sequences (default: 250,000). */
  readonly maxRows: number;
  /** Maximum match width L (default: 100,000). */
  readonly maxWidth: number;
  /** Maximum total match matrix cells rowCount * width (default: 200,000,000 ≈ 190 MiB). */
  readonly maxCells: number;
  /** Maximum total number of A3M insertion runs (default: 20,000,000). */
  readonly maxInsertions: number;
  /** Maximum total A3M insertion bytes (default: 256 MiB). */
  readonly maxInsertionBytes: number;
  /** Maximum characters in one input line (default: 16 Mi characters). */
  readonly maxLineLength: number;
}

export const DEFAULT_PARSE_LIMITS: ParseLimits = Object.freeze({
  maxBytes: 512 * 1024 * 1024,
  maxRows: 250_000,
  maxWidth: 100_000,
  maxCells: 200_000_000,
  maxInsertions: 20_000_000,
  maxInsertionBytes: 256 * 1024 * 1024,
  maxLineLength: 16 * 1024 * 1024,
});

export type DuplicateNamePolicy = "allow" | "reject";

export interface ParseOptions {
  /** Format to parse, or "auto" (default). Explicit "a3m" or "fasta" is required for mixed-case FASTA-like input. */
  readonly format?: Format | "auto";
  /** How duplicate sequence header names are handled. Default "allow" preserves all rows with unique r0, r1... IDs. */
  readonly duplicateNames?: DuplicateNamePolicy;
  /** For MMseqs2 null-byte delimited multi-block A3M files, which 0-based block to parse (default 0). */
  readonly blockIndex?: number;
  /** Resource safety limits; merged with DEFAULT_PARSE_LIMITS. */
  readonly limits?: Partial<ParseLimits>;
  /** Optional pre-computed raw byte SHA-256 digest (hex). */
  readonly sha256?: string;
  /** Whether async parsers should compute SHA-256 over raw input bytes (default false). */
  readonly computeSha256?: boolean;
  /** Optional cancellation signal for streaming/async parsing. */
  readonly signal?: AbortSignal;
}

export function resolveLimits(partial?: Partial<ParseLimits>): ParseLimits {
  if (!partial) return DEFAULT_PARSE_LIMITS;
  const merged: ParseLimits = {
    maxBytes: partial.maxBytes ?? DEFAULT_PARSE_LIMITS.maxBytes,
    maxRows: partial.maxRows ?? DEFAULT_PARSE_LIMITS.maxRows,
    maxWidth: partial.maxWidth ?? DEFAULT_PARSE_LIMITS.maxWidth,
    maxCells: partial.maxCells ?? DEFAULT_PARSE_LIMITS.maxCells,
    maxInsertions: partial.maxInsertions ?? DEFAULT_PARSE_LIMITS.maxInsertions,
    maxInsertionBytes: partial.maxInsertionBytes ?? DEFAULT_PARSE_LIMITS.maxInsertionBytes,
    maxLineLength: partial.maxLineLength ?? DEFAULT_PARSE_LIMITS.maxLineLength,
  };
  for (const [k, v] of Object.entries(merged)) {
    if (!Number.isSafeInteger(v) || v <= 0) {
      throw new SeqLoomError("INVALID_ARGUMENT", `Limit ${k} must be a positive safe integer, got ${v}`);
    }
  }
  return merged;
}

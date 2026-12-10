import { ANYCASE_MATCH_CODE, CODE_INVALID } from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import { AlignmentBuilder } from "./builder.ts";
import type { DuplicateNamePolicy, ParseLimits } from "./limits.ts";

const CLUSTAL_HEADER_RE = /^(?:CLUSTAL|MUSCLE)(?:\b|\s|$)/i;
const CLUSTAL_SEQ_LINE_RE = /^(\S+)\s+([^\s]+)(?:\s+\d+)?\s*$/;

export interface ClustalParserOptions {
  readonly limits: ParseLimits;
  readonly duplicateNames: DuplicateNamePolicy;
  readonly sha256?: string;
}

/**
 * Clustal / MUSCLE interleaved block alignment parser.
 * Validates header, skips conservation consensus lines, strips optional trailing
 * residue counters, and checks block/width consistency across all interleaved blocks.
 */
export function parseClustal(
  text: string,
  options: ClustalParserOptions,
  byteLength?: number,
): AlignmentModel {
  const actualBytes = byteLength ?? new TextEncoder().encode(text).byteLength;
  if (actualBytes > options.limits.maxBytes) {
    throw new SeqLoomError("LIMIT_EXCEEDED", `Input size (${actualBytes} bytes) exceeds maxBytes limit`);
  }

  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let lineIdx = 0;

  // Find first non-empty line -> must be CLUSTAL / MUSCLE header
  while (lineIdx < lines.length && lines[lineIdx].trim() === "") lineIdx++;
  if (lineIdx >= lines.length || !CLUSTAL_HEADER_RE.test(lines[lineIdx].trim())) {
    throw new SeqLoomError("PARSE_ERROR", "Missing CLUSTAL or MUSCLE header line", { line: lineIdx + 1 });
  }
  lineIdx++;

  const names: string[] = [];
  const chunks: number[][] = [];
  let inBlock = false;
  let blockIndex = 0;
  let rowInBlock = 0;
  let expectedBlockChunkWidth = -1;

  const finishBlock = (): void => {
    if (!inBlock) return;
    if (blockIndex > 0 && rowInBlock !== names.length) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Incomplete Clustal block ${blockIndex + 1}: expected ${names.length} sequences, got ${rowInBlock}`,
        { block: blockIndex + 1, expected: names.length, actual: rowInBlock },
      );
    }
    inBlock = false;
    blockIndex++;
    rowInBlock = 0;
    expectedBlockChunkWidth = -1;
  };

  for (; lineIdx < lines.length; lineIdx++) {
    const raw = lines[lineIdx];
    const trimmed = raw.trim();
    if (!trimmed) {
      finishBlock();
      continue;
    }

    // Consensus line starts with leading whitespace and contains only *, :, ., or space
    if (/^\s/.test(raw)) {
      if (/^[\s*:.]+$/.test(raw)) {
        continue;
      }
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Unexpected indented line in Clustal block at line ${lineIdx + 1}`,
        { line: lineIdx + 1 },
      );
    }

    const match = CLUSTAL_SEQ_LINE_RE.exec(raw);
    if (!match) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Malformed Clustal sequence line at line ${lineIdx + 1}`,
        { line: lineIdx + 1 },
      );
    }

    inBlock = true;
    const seqName = match[1];
    const seqChunk = match[2];

    if (expectedBlockChunkWidth === -1) {
      expectedBlockChunkWidth = seqChunk.length;
    } else if (seqChunk.length !== expectedBlockChunkWidth) {
      throw new SeqLoomError(
        "PARSE_ERROR",
        `Unequal Clustal block width for '${seqName}' at line ${lineIdx + 1}: expected ${expectedBlockChunkWidth}, got ${seqChunk.length}`,
        { line: lineIdx + 1, name: seqName, expected: expectedBlockChunkWidth, actual: seqChunk.length },
      );
    }

    let targetCodes: number[];
    if (blockIndex === 0) {
      names.push(seqName);
      targetCodes = [];
      chunks.push(targetCodes);
    } else {
      if (rowInBlock >= names.length) {
        throw new SeqLoomError(
          "PARSE_ERROR",
          `Extra sequence '${seqName}' in Clustal block ${blockIndex + 1} at line ${lineIdx + 1}`,
          { line: lineIdx + 1, name: seqName },
        );
      }
      if (names[rowInBlock] !== seqName) {
        throw new SeqLoomError(
          "PARSE_ERROR",
          `Clustal block ${blockIndex + 1} sequence order mismatch at line ${lineIdx + 1}: expected '${names[rowInBlock]}', got '${seqName}'`,
          { line: lineIdx + 1, expected: names[rowInBlock], actual: seqName },
        );
      }
      targetCodes = chunks[rowInBlock];
    }

    for (let i = 0; i < seqChunk.length; i++) {
      const ch = seqChunk.charCodeAt(i);
      const code = ch < 128 ? ANYCASE_MATCH_CODE[ch] : CODE_INVALID;
      if (code === CODE_INVALID) {
        throw new SeqLoomError(
          "PARSE_ERROR",
          `Unsupported residue '${seqChunk[i]}' in Clustal sequence '${seqName}' at line ${lineIdx + 1}`,
          { line: lineIdx + 1, name: seqName, char: seqChunk[i] },
        );
      }
      targetCodes.push(code);
    }

    rowInBlock++;
  }

  finishBlock();

  if (names.length === 0) {
    throw new SeqLoomError("PARSE_ERROR", "Clustal alignment contains no sequences");
  }

  const builder = new AlignmentBuilder("clustal", options.limits, options.duplicateNames);
  builder.setSourceInfo({ byteLength: actualBytes, sha256: options.sha256 });
  for (let i = 0; i < names.length; i++) {
    builder.addRow(names[i], names[i], Uint8Array.from(chunks[i]));
  }
  return builder.finish();
}

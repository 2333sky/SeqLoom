import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
import { Sha256, sha256Bytes } from "../core/sha256.ts";
import { A3mFastaStreamParser, isColabFoldHeader } from "./a3m-fasta.ts";
import { parseClustal } from "./clustal.ts";
import {
  DEFAULT_PARSE_LIMITS,
  resolveLimits,
  type DuplicateNamePolicy,
  type ParseLimits,
  type ParseOptions,
} from "./limits.ts";
import { parseStockholm } from "./stockholm.ts";

export {
  DEFAULT_PARSE_LIMITS,
  resolveLimits,
  type DuplicateNamePolicy,
  type ParseLimits,
  type ParseOptions,
};

/** Checks standard gzip magic bytes (0x1f 0x8b). */
export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Inspects non-empty lines to determine alignment format when format === "auto".
 * Strictly rejects ambiguous mixed-case FASTA-like input with FORMAT_AMBIGUOUS
 * so lowercase FASTA is never silently misclassified as A3M insertions.
 */
export function detectFormat(text: string): Format {
  const clean = text.replace(/^\uFEFF/, "");
  const lines = clean.split(/\r?\n/);
  let firstNonEmpty = "";
  let firstIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t) {
      firstNonEmpty = t;
      firstIdx = i;
      break;
    }
  }
  if (!firstNonEmpty) {
    throw new SeqLoomError("PARSE_ERROR", "Empty alignment input");
  }

  if (/^#\s*STOCKHOLM\s+1\.\d+/.test(firstNonEmpty)) return "stockholm";
  if (/^(?:CLUSTAL|MUSCLE)(?:\b|\s|$)/i.test(firstNonEmpty)) return "clustal";
  if (isColabFoldHeader(firstNonEmpty)) return "a3m";

  if (firstNonEmpty.startsWith(">")) {
    let sawLower = false;
    let sawDot = false;
    for (let i = firstIdx + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith(">")) continue;
      if (t.includes("\0")) break;
      if (/[a-z]/.test(t)) {
        sawLower = true;
        break;
      }
      if (t.includes(".")) sawDot = true;
    }
    if (sawLower || sawDot) {
      throw new SeqLoomError(
        "FORMAT_AMBIGUOUS",
        "Input contains lowercase letters or dots in FASTA-like records; specify explicit format ('a3m' or 'fasta') to avoid misinterpreting lowercase characters.",
        { candidates: ["a3m", "fasta"] },
      );
    }
    return "fasta";
  }

  throw new SeqLoomError(
    "PARSE_ERROR",
    "Unrecognized alignment format; expected A3M, Aligned FASTA, Clustal/MUSCLE, or Stockholm 1.0.",
  );
}

function feedTextToA3mFasta(parser: A3mFastaStreamParser, text: string): void {
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const atEnd = i === text.length;
    const ch = atEnd ? 0 : text.charCodeAt(i);
    if (atEnd || ch === 10 /* '\n' */ || ch === 0 /* '\0' */) {
      let end = i;
      if (end > start && text.charCodeAt(end - 1) === 13 /* '\r' */) {
        end--;
      }
      if (end > start) {
        parser.feedLine(text.slice(start, end));
      }
      if (!atEnd && ch === 0) {
        parser.onNullSeparator();
      }
      start = i + 1;
    }
  }
}

/**
 * Synchronous alignment parser for uncompressed string or Uint8Array inputs.
 * For gzipped inputs (.gz) or streams, use `parseAlignmentAsync` or `parseAlignmentStream`.
 */
export function parseAlignment(
  input: string | Uint8Array,
  options: ParseOptions = {},
): AlignmentModel {
  const limits = resolveLimits(options.limits);
  const duplicateNames: DuplicateNamePolicy = options.duplicateNames ?? "allow";
  const blockIndex = options.blockIndex ?? 0;

  let text: string;
  let byteLength: number;
  let rawBytes: Uint8Array;
  if (typeof input === "string") {
    rawBytes = new TextEncoder().encode(input);
    byteLength = rawBytes.byteLength;
    if (byteLength > limits.maxBytes) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Input size (${byteLength} bytes) exceeds maxBytes limit ${limits.maxBytes}`,
        { byteLength, maxBytes: limits.maxBytes },
      );
    }
    text = input;
  } else {
    if (isGzipBytes(input)) {
      throw new SeqLoomError(
        "INVALID_ARGUMENT",
        "Gzip-compressed input cannot be parsed synchronously; use parseAlignmentAsync() or parseAlignmentStream().",
      );
    }
    rawBytes = input;
    byteLength = input.byteLength;
    if (byteLength > limits.maxBytes) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Input size (${byteLength} bytes) exceeds maxBytes limit ${limits.maxBytes}`,
        { byteLength, maxBytes: limits.maxBytes },
      );
    }
    text = new TextDecoder("utf-8", { fatal: false }).decode(input);
  }

  const sha256 = options.sha256 ?? (options.computeSha256 ? sha256Bytes(rawBytes) : undefined);

  const format: Format =
    options.format && options.format !== "auto" ? options.format : detectFormat(text);

  if (format === "clustal") {
    return parseClustal(text, { limits, duplicateNames, sha256 }, byteLength);
  }
  if (format === "stockholm") {
    return parseStockholm(text, { limits, duplicateNames, sha256 }, byteLength);
  }

  const parser = new A3mFastaStreamParser({
    format,
    limits,
    duplicateNames,
    blockIndex,
    sha256,
  });
  parser.addByteCount(byteLength);
  feedTextToA3mFasta(parser, text);
  return parser.finish();
}

async function toAsyncIterable(
  stream: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
): Promise<AsyncIterable<Uint8Array>> {
  if (Symbol.asyncIterator in stream) {
    return stream;
  }
  const reader = (stream as ReadableStream<Uint8Array>).getReader();
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          const { done, value } = await reader.read();
          if (done) {
            reader.releaseLock();
            return { done: true, value: undefined };
          }
          return { done: false, value };
        },
        async return() {
          try {
            await reader.cancel();
          } finally {
            reader.releaseLock();
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/**
 * Wraps an AsyncIterable<Uint8Array> with cross-chunk prefix-buffered gzip detection (handles 1-byte chunks!).
 * Uses Web Streams DecompressionStream('gzip') — works identically in Browser, Worker, and Node 22+.
 */
async function* maybeGunzipStream(
  source: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const iter = source[Symbol.asyncIterator]();
  const prefixChunks: Uint8Array[] = [];
  let prefixLen = 0;

  // Buffer across chunks until at least 2 bytes are inspected or EOF
  while (prefixLen < 2) {
    if (signal?.aborted) {
      await iter.return?.();
      throw new SeqLoomError("CANCELLED", "Parsing cancelled");
    }
    const next = await iter.next();
    if (next.done) break;
    if (next.value.byteLength === 0) continue;
    prefixChunks.push(next.value);
    prefixLen += next.value.byteLength;
  }

  if (prefixLen === 0) return;

  // Inspect first 2 bytes across prefixChunks
  const magic = new Uint8Array(Math.min(2, prefixLen));
  let mOff = 0;
  for (const c of prefixChunks) {
    const take = Math.min(2 - mOff, c.byteLength);
    magic.set(c.subarray(0, take), mOff);
    mOff += take;
    if (mOff >= 2) break;
  }

  if (!isGzipBytes(magic)) {
    for (const c of prefixChunks) yield c;
    try {
      while (true) {
        if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
        const next = await iter.next();
        if (next.done) break;
        yield next.value;
      }
    } finally {
      if (signal?.aborted) await iter.return?.();
    }
    return;
  }

  let prefixIdx = 0;
  const rawReadable = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal?.aborted) {
        await iter.return?.();
        controller.error(new SeqLoomError("CANCELLED", "Parsing cancelled"));
        return;
      }
      if (prefixIdx < prefixChunks.length) {
        controller.enqueue(prefixChunks[prefixIdx++]);
        return;
      }
      const next = await iter.next();
      if (next.done) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    async cancel() {
      await iter.return?.();
    },
  });

  const gunzipped = rawReadable.pipeThrough(
    new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>,
  );
  const reader = gunzipped.getReader();
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        throw new SeqLoomError("CANCELLED", "Parsing cancelled");
      }
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
  } catch (err) {
    if (err instanceof SeqLoomError) throw err;
    throw new SeqLoomError(
      "PARSE_ERROR",
      `Failed to decompress gzip stream: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    reader.releaseLock();
  }
}

/**
 * Streaming alignment parser supporting arbitrary-chunk `.gz` decompression (including 1-byte chunks),
 * O(1)-memory incremental SHA-256 hashing, AbortSignal cancellation, and strict byte/row/cell limits.
 * - Explicit `a3m` / `fasta`: true single-pass line streaming (even with `computeSha256: true`).
 * - `auto` / `clustal` / `stockholm`: bounded-memory streaming input (capped by `limits.maxBytes`).
 */
export async function parseAlignmentStream(
  input: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
  options: ParseOptions = {},
): Promise<AlignmentModel> {
  const limits = resolveLimits(options.limits);
  const duplicateNames: DuplicateNamePolicy = options.duplicateNames ?? "allow";
  const blockIndex = options.blockIndex ?? 0;
  const signal = options.signal;

  if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");

  const asyncIter = await toAsyncIterable(input);
  const rawHasher = options.computeSha256 && !options.sha256 ? new Sha256() : null;
  let rawTotalBytes = 0;

  async function* tapRaw(src: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of src) {
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
      rawTotalBytes += chunk.byteLength;
      if (rawTotalBytes > limits.maxBytes) {
        throw new SeqLoomError(
          "LIMIT_EXCEEDED",
          `Raw input size (${rawTotalBytes} bytes) exceeds maxBytes limit ${limits.maxBytes}`,
          { byteLength: rawTotalBytes, maxBytes: limits.maxBytes },
        );
      }
      if (rawHasher) rawHasher.update(chunk);
      yield chunk;
    }
  }

  const decompressed = maybeGunzipStream(tapRaw(asyncIter), signal);

  // True single-pass line streaming for explicit A3M or FASTA (now works with computeSha256: true too!)
  if (options.format === "a3m" || options.format === "fasta") {
    const parser = new A3mFastaStreamParser({
      format: options.format,
      limits,
      duplicateNames,
      blockIndex,
      sha256: options.sha256,
    });
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let pending = "";

    for await (const chunk of decompressed) {
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
      parser.addByteCount(chunk.byteLength);
      const piece = decoder.decode(chunk, { stream: true });
      const combined = pending + piece;
      let start = 0;
      for (let i = 0; i < combined.length; i++) {
        const ch = combined.charCodeAt(i);
        if (ch === 10 /* '\n' */ || ch === 0 /* '\0' */) {
          let end = i;
          if (end > start && combined.charCodeAt(end - 1) === 13 /* '\r' */) end--;
          if (end > start) parser.feedLine(combined.slice(start, end));
          if (ch === 0) parser.onNullSeparator();
          start = i + 1;
        }
      }
      pending = combined.slice(start);
    }
    const tail = pending + decoder.decode();
    if (tail.length > 0) {
      const cleanTail = tail.endsWith("\r") ? tail.slice(0, -1) : tail;
      if (cleanTail.length > 0) parser.feedLine(cleanTail);
    }
    if (rawHasher) {
      parser.setSha256(rawHasher.digestHex());
    }
    return parser.finish();
  }

  // Bounded-memory path for auto-detect, Clustal, and Stockholm
  const chunks: Uint8Array[] = [];
  let totalDecompressed = 0;
  for await (const chunk of decompressed) {
    if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
    totalDecompressed += chunk.byteLength;
    if (totalDecompressed > limits.maxBytes) {
      throw new SeqLoomError(
        "LIMIT_EXCEEDED",
        `Decompressed input size (${totalDecompressed} bytes) exceeds maxBytes limit ${limits.maxBytes}`,
        { byteLength: totalDecompressed, maxBytes: limits.maxBytes },
      );
    }
    chunks.push(chunk);
  }

  const all = new Uint8Array(totalDecompressed);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }

  const sha256 = options.sha256 ?? (rawHasher ? rawHasher.digestHex() : undefined);
  return parseAlignment(all, { ...options, sha256, computeSha256: false });
}

export async function parseAlignmentAsync(
  input: string | Uint8Array | Blob | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  options: ParseOptions = {},
): Promise<AlignmentModel> {
  if (typeof input === "string") {
    const bytes = new TextEncoder().encode(input);
    return parseAlignmentStream(
      (async function* () {
        yield bytes;
      })(),
      options,
    );
  }
  if (input instanceof Uint8Array) {
    return parseAlignmentStream(
      (async function* () {
        yield input;
      })(),
      options,
    );
  }
  if (input instanceof Blob) {
    return parseAlignmentStream(input.stream() as unknown as ReadableStream<Uint8Array>, options);
  }
  return parseAlignmentStream(input, options);
}

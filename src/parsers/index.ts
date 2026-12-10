import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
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
    // Check if any sequence line contains lowercase letters or '.' -> ambiguous between A3M and FASTA
    let sawLower = false;
    let sawDot = false;
    for (let i = firstIdx + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t || t.startsWith(">")) continue;
      if (t.includes("\0")) break; // stop at first MMseqs2 block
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
  // Handle MMseqs2 null-byte block boundaries cleanly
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
  if (typeof input === "string") {
    byteLength = new TextEncoder().encode(input).byteLength;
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

  const format: Format =
    options.format && options.format !== "auto" ? options.format : detectFormat(text);

  if (format === "clustal") {
    return parseClustal(text, { limits, duplicateNames, sha256: options.sha256 }, byteLength);
  }
  if (format === "stockholm") {
    return parseStockholm(text, { limits, duplicateNames, sha256: options.sha256 }, byteLength);
  }

  const parser = new A3mFastaStreamParser({
    format,
    limits,
    duplicateNames,
    blockIndex,
    sha256: options.sha256,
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

async function computeSha256Hex(chunks: readonly Uint8Array[], totalBytes: number): Promise<string> {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", combined);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Wraps an AsyncIterable<Uint8Array> with automatic gzip decompression if the first two bytes are 0x1f 0x8b.
 * Uses Web Streams DecompressionStream('gzip') — works identically in Browser, Worker, and Node 22+.
 */
async function* maybeGunzipStream(
  source: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const iter = source[Symbol.asyncIterator]();
  const first = await iter.next();
  if (first.done) return;
  if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");

  const firstChunk = first.value;
  if (!isGzipBytes(firstChunk)) {
    yield firstChunk;
    while (true) {
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
      const next = await iter.next();
      if (next.done) break;
      yield next.value;
    }
    return;
  }

  // Pipe raw chunks through standard Web DecompressionStream('gzip')
  const rawReadable = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(firstChunk);
    },
    async pull(controller) {
      if (signal?.aborted) {
        controller.error(new SeqLoomError("CANCELLED", "Parsing cancelled"));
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
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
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
 * True single-pass streaming alignment parser supporting gzipped streams,
 * AbortSignal cancellation, resource limits, and optional SHA-256 verification.
 * For A3M/FASTA with explicit format, lines are streamed directly into Row-Slab + CSR buffers
 * without ever holding the full raw text in memory.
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

  // If SHA-256 is requested over raw input bytes, collect raw chunks while respecting maxBytes
  let rawChunksForHash: Uint8Array[] | null = options.computeSha256 ? [] : null;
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
      if (rawChunksForHash) rawChunksForHash.push(chunk);
      yield chunk;
    }
  }

  const decompressed = maybeGunzipStream(tapRaw(asyncIter), signal);

  // Fast true-streaming path for explicit A3M or FASTA (zero full-text buffer!)
  if ((options.format === "a3m" || options.format === "fasta") && !options.computeSha256) {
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
    return parser.finish();
  }

  // Buffered decompressed path for auto-detect, Clustal, Stockholm, or SHA-256 verification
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

  const sha256 =
    options.sha256 ??
    (rawChunksForHash ? await computeSha256Hex(rawChunksForHash, rawTotalBytes) : undefined);

  return parseAlignment(all, { ...options, sha256 });
}

/**
 * Convenience async parser accepting string, Uint8Array (plain or .gz), Blob/File,
 * ReadableStream<Uint8Array>, or AsyncIterable<Uint8Array>.
 */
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

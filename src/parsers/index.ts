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
      throw new SeqLoomError("FORMAT_AMBIGUOUS", "Ambiguous lowercase/dots; specify 'a3m' or 'fasta'", { candidates: ["a3m", "fasta"] });
    }
    return "fasta";
  }

  throw new SeqLoomError("PARSE_ERROR", "Unrecognized alignment format");
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
}

function checkMaxBytes(byteLength: number, maxBytes: number, prefix: string): void {
  if (byteLength > maxBytes) {
    throw new SeqLoomError("LIMIT_EXCEEDED", `${prefix} (${byteLength} bytes) exceeds maxBytes limit ${maxBytes}`, { byteLength, maxBytes });
  }
}

function feedDelimited(parser: A3mFastaStreamParser, text: string, flush: boolean, maxLineLength: number): string {
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10 || ch === 0) {
      if (i - start > maxLineLength) throw new SeqLoomError("LIMIT_EXCEEDED", "Input line exceeds maxLineLength");
      let end = i;
      if (end > start && text.charCodeAt(end - 1) === 13) end--;
      if (end > start) parser.feedLine(text.slice(start, end));
      if (ch === 0) parser.onNullSeparator();
      start = i + 1;
    }
  }
  const rest = text.slice(start);
  if (rest.length > maxLineLength) throw new SeqLoomError("LIMIT_EXCEEDED", "Input line exceeds maxLineLength");
  if (flush && rest.length > 0) {
    const clean = rest.endsWith("\r") ? rest.slice(0, -1) : rest;
    if (clean.length > 0) parser.feedLine(clean);
    return "";
  }
  return rest;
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
  let rawBytes: Uint8Array;
  if (typeof input === "string") {
    rawBytes = new TextEncoder().encode(input);
    text = input;
  } else {
    if (isGzipBytes(input)) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Gzip requires parseAlignmentAsync/Stream");
    }
    rawBytes = input;
    text = new TextDecoder("utf-8", { fatal: false }).decode(input);
  }
  const byteLength = rawBytes.byteLength;
  checkMaxBytes(byteLength, limits.maxBytes, "Input size");

  const sha256 = options.sha256 ?? (options.computeSha256 ? sha256Bytes(rawBytes) : undefined);
  const format: Format = options.format && options.format !== "auto" ? options.format : detectFormat(text);

  if (format === "clustal") return parseClustal(text, { limits, duplicateNames, sha256 }, byteLength);
  if (format === "stockholm") return parseStockholm(text, { limits, duplicateNames, sha256 }, byteLength);

  const parser = new A3mFastaStreamParser({ format, limits, duplicateNames, blockIndex, sha256 });
  parser.addByteCount(byteLength);
  feedDelimited(parser, text, true, limits.maxLineLength);
  return parser.finish();
}

function toAsyncIterable(
  stream: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  if (Symbol.asyncIterator in stream) return stream;
  const reader = (stream as ReadableStream<Uint8Array>).getReader();
  // abortableInput closes its iterator even after next() reaches EOF.
  // Claim cleanup before awaiting cancellation so a pending read cannot
  // release the lock while return() is still cleaning up.
  let closed = false;
  function finishRead(): void {
    if (closed) return;
    closed = true;
    reader.releaseLock();
  }

  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (closed) return { done: true, value: undefined };
          try {
            const { done, value } = await reader.read();
            if (done) {
              finishRead();
              return { done: true, value: undefined };
            }
            return { done: false, value };
          } catch (error) {
            finishRead();
            throw error;
          }
        },
        async return() {
          if (!closed) {
            closed = true;
            try {
              await reader.cancel();
            } finally {
              reader.releaseLock();
            }
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/** Abort even while a source is waiting for its next chunk. Source cleanup is best effort. */
async function* abortableInput(source: AsyncIterable<Uint8Array>, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    while (true) {
      checkAborted(signal);
      const next = signal ? await new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
        const abort = () => reject(new SeqLoomError("CANCELLED", "Parsing cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        iterator.next().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
        if (signal.aborted) abort();
      }) : await iterator.next();
      if (next.done) break;
      yield next.value;
    }
  } finally {
    if (signal?.aborted) void Promise.resolve(iterator.return?.()).catch(() => {});
    else await iterator.return?.();
  }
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

  while (prefixLen < 2) {
    if (signal?.aborted) {
      await iter.return?.();
      checkAborted(signal);
    }
    const next = await iter.next();
    if (next.done) break;
    if (next.value.byteLength === 0) continue;
    prefixChunks.push(next.value);
    prefixLen += next.value.byteLength;
  }

  if (prefixLen === 0) return;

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
        checkAborted(signal);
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
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iter.return?.();
    },
  });

  const reader = rawReadable
    .pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>)
    .getReader();
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        checkAborted(signal);
      }
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
  } catch (err) {
    if (err instanceof SeqLoomError) throw err;
    throw new SeqLoomError("PARSE_ERROR", `Failed to decompress gzip stream: ${err instanceof Error ? err.message : String(err)}`);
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
  checkAborted(signal);

  const rawHasher = options.computeSha256 && !options.sha256 ? new Sha256() : null;
  let rawTotalBytes = 0;

  async function* tapRaw(src: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of src) {
      checkAborted(signal);
      rawTotalBytes += chunk.byteLength;
      checkMaxBytes(rawTotalBytes, limits.maxBytes, "Raw input size");
      rawHasher?.update(chunk);
      yield chunk;
    }
  }

  const decompressed = maybeGunzipStream(tapRaw(abortableInput(toAsyncIterable(input), signal)), signal);

  if (options.format === "a3m" || options.format === "fasta") {
    const parser = new A3mFastaStreamParser({ format: options.format, limits, duplicateNames, blockIndex, sha256: options.sha256 });
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let pending = "";
    for await (const chunk of decompressed) {
      checkAborted(signal);
      parser.addByteCount(chunk.byteLength);
      pending = feedDelimited(parser, pending + decoder.decode(chunk, { stream: true }), false, limits.maxLineLength);
    }
    feedDelimited(parser, pending + decoder.decode(), true, limits.maxLineLength);
    if (rawHasher) parser.setSha256(rawHasher.digestHex());
    return parser.finish();
  }

  const chunks: Uint8Array[] = [];
  let totalDecompressed = 0;
  for await (const chunk of decompressed) {
    checkAborted(signal);
    totalDecompressed += chunk.byteLength;
    checkMaxBytes(totalDecompressed, limits.maxBytes, "Decompressed input size");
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
  if (typeof input === "string" || input instanceof Uint8Array) {
    const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
    return parseAlignmentStream((async function* () { yield bytes; })(), options);
  }
  return parseAlignmentStream(
    input instanceof Blob ? (input.stream() as unknown as ReadableStream<Uint8Array>) : input,
    options,
  );
}

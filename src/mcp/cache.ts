import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { SeqLoomError } from "../core/errors.ts";
import { MAX_COORD_CACHE_BYTES, type AlignmentModel, type Format } from "../core/model.ts";
import { DEFAULT_PARSE_LIMITS, parseAlignmentStream } from "../parsers/index.ts";
import type { DirectorySandbox } from "./sandbox.ts";

interface CacheEntry {
  readonly key: string;
  readonly model: AlignmentModel;
  readonly estimatedBytes: number;
}

export interface ModelCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  /** Maximum raw file bytes, checked before and during hashing. */
  readonly maxRawBytes?: number;
}

export interface CacheLoadOptions {
  readonly format?: Format | "auto";
  readonly blockIndex?: number;
  readonly expectedSourceSha256?: string;
  readonly signal?: AbortSignal;
}

export interface CacheLoadResult {
  readonly model: AlignmentModel;
  readonly cacheHit: boolean;
  readonly rawSha256: string;
}

const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

function estimateMetadataBytes(value: unknown, seen = new WeakSet<object>()): number {
  if (typeof value === "string") return value.length * 2;
  if (!value || typeof value !== "object" || seen.has(value)) return 8;
  seen.add(value);
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (Array.isArray(value)) {
    let bytes = 64 + value.length * 8;
    for (const child of value) bytes += estimateMetadataBytes(child, seen);
    return bytes;
  }
  let bytes = 64;
  for (const [key, child] of Object.entries(value)) bytes += 16 + key.length * 2 + estimateMetadataBytes(child, seen);
  return bytes;
}

/**
 * Content-verified read-only LRU cache keyed strictly by (rawSha256, format, blockIndex) (v0.3 P0 #5).
 * NEVER relies on mtimeMs + size alone as a strong version verifier: even equal-length replacements
 * with restored mtimeMs compute a different rawSha256 and cleanly invalidate stale cache entries.
 */
export class ReadOnlyModelCache {
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  readonly #maxRawBytes: number;
  readonly #entries = new Map<string, CacheEntry>();

  #usedBytes = 0;
  #hits = 0;
  #misses = 0;

  constructor(options: ModelCacheOptions = {}) {
    this.#maxEntries = Math.max(1, options.maxEntries ?? 16);
    this.#maxBytes = Math.max(1024 * 1024, options.maxBytes ?? 256 * 1024 * 1024);
    this.#maxRawBytes = options.maxRawBytes ?? DEFAULT_PARSE_LIMITS.maxBytes;
    if (!Number.isSafeInteger(this.#maxRawBytes) || this.#maxRawBytes <= 0) throw new SeqLoomError("INVALID_ARGUMENT", "maxRawBytes must be a positive safe integer");
  }

  get hits(): number {
    return this.#hits;
  }

  get misses(): number {
    return this.#misses;
  }

  get size(): number {
    return this.#entries.size;
  }

  get usedBytes(): number {
    return this.#usedBytes;
  }

  async #hashFileHandle(fh: FileHandle, signal?: AbortSignal): Promise<{ sha256: string; bytes: number }> {
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(64 * 1024);
    let offset = 0;
    while (true) {
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "File hashing cancelled");
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
      offset += bytesRead;
      if (offset > this.#maxRawBytes) throw new SeqLoomError("LIMIT_EXCEEDED", "Raw input exceeds maxRawBytes");
    }
    return { sha256: hash.digest("hex"), bytes: offset };
  }

  async getOrLoad(
    rawPath: string,
    optionsOrFormat: CacheLoadOptions | Format | "auto" = {},
    sandbox?: DirectorySandbox,
  ): Promise<CacheLoadResult> {
    const opts: CacheLoadOptions =
      typeof optionsOrFormat === "string" ? { format: optionsOrFormat } : optionsOrFormat;
    const format: Format | "auto" = opts.format ?? "auto";
    const blockIndex = opts.blockIndex ?? 0;
    const signal = opts.signal;

    if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Operation cancelled");

    let fh: FileHandle;
    let initialSize: number;
    let initialMtimeMs: number;
    if (sandbox) {
      const opened = await sandbox.openSafeReadHandle(rawPath);
      fh = opened.handle;
      initialSize = opened.size;
      initialMtimeMs = opened.mtimeMs;
    } else {
      fh = await open(rawPath, fsConstants.O_RDONLY | O_NOFOLLOW);
      const st = await fh.stat();
      if (!st.isFile()) {
        await fh.close();
        throw new SeqLoomError("ACCESS_DENIED", "Target is not a regular file");
      }
      initialSize = st.size;
      initialMtimeMs = st.mtimeMs;
    }

    try {
      if (initialSize > this.#maxRawBytes) throw new SeqLoomError("LIMIT_EXCEEDED", "Raw input exceeds maxRawBytes");
      // 1. Compute real cryptographic content digest over the opened FD (strong identity!)
      const { sha256: rawSha256 } = await this.#hashFileHandle(fh, signal);

      if (opts.expectedSourceSha256 !== undefined) {
        if (opts.expectedSourceSha256.toLowerCase() !== rawSha256) {
          throw new SeqLoomError(
            "IDENTITY_MISMATCH",
            `Source file SHA-256 (${rawSha256}) does not match expectedSourceSha256 (${opts.expectedSourceSha256})`,
            { expected: opts.expectedSourceSha256, actual: rawSha256 },
          );
        }
      }

      const key = `${rawSha256}|${format}|b${blockIndex}`;
      const existing = this.#entries.get(key);
      if (existing) {
        this.#entries.delete(key);
        this.#entries.set(key, existing);
        this.#hits++;
        return { model: existing.model, cacheHit: true, rawSha256 };
      }

      // 2. Cache miss: stream parse directly from the SAME opened file descriptor from offset 0
      this.#misses++;
      const readHash = createHash("sha256");
      const maxRawBytes = this.#maxRawBytes;
      async function* fdChunks(): AsyncGenerator<Uint8Array> {
        const chunkBuf = Buffer.allocUnsafe(64 * 1024);
        let pos = 0;
        while (true) {
          if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Parsing cancelled");
          const { bytesRead } = await fh.read(chunkBuf, 0, chunkBuf.length, pos);
          if (bytesRead === 0) break;
          const slice = new Uint8Array(bytesRead);
          slice.set(chunkBuf.subarray(0, bytesRead));
          readHash.update(slice);
          pos += bytesRead;
          if (pos > maxRawBytes) throw new SeqLoomError("LIMIT_EXCEEDED", "Raw input exceeds maxRawBytes");
          yield slice;
        }
      }

      const model = await parseAlignmentStream(fdChunks(), {
        format,
        blockIndex,
        sha256: rawSha256,
        signal,
      });

      // Verify content did not mutate concurrently during read
      const finalDigest = readHash.digest("hex");
      const postStat = await fh.stat();
      if (finalDigest !== rawSha256 || postStat.size !== initialSize || postStat.mtimeMs !== initialMtimeMs) {
        throw new SeqLoomError(
          "IDENTITY_MISMATCH",
          "Source file changed concurrently while reading; retry with a stable snapshot",
          { initialSha256: rawSha256, finalSha256: finalDigest },
        );
      }

      // Another concurrent load may have populated the same content key while this one parsed.
      const raced = this.#entries.get(key);
      if (raced) {
        this.#entries.delete(key);
        this.#entries.set(key, raced);
        return { model: raced.model, cacheHit: true, rawSha256 };
      }

      // Accurate memory accounting: actual slab bytes + CSR bytes + row metadata overhead
      const rowMetaEstimate = model.rows.reduce((sum, row) => sum + 256 + 2 * (row.id.length + row.name.length + row.description.length), 0);
      // Reserve space for the model's bounded coordinate and sequence identity caches.
      const estimatedBytes = model.allocatedBytes + rowMetaEstimate + estimateMetadataBytes(model.embeddedTracks) + estimateMetadataBytes(model.diagnostics) + MAX_COORD_CACHE_BYTES + 256 * 1024;

      while (
        this.#entries.size >= this.#maxEntries ||
        (this.#usedBytes + estimatedBytes > this.#maxBytes && this.#entries.size > 0)
      ) {
        const oldestKey = this.#entries.keys().next().value;
        if (oldestKey === undefined) break;
        const victim = this.#entries.get(oldestKey)!;
        this.#entries.delete(oldestKey);
        this.#usedBytes -= victim.estimatedBytes;
      }

      if (estimatedBytes <= this.#maxBytes) {
        this.#entries.set(key, { key, model, estimatedBytes });
        this.#usedBytes += estimatedBytes;
      }

      return { model, cacheHit: false, rawSha256 };
    } finally {
      await fh.close().catch(() => {});
    }
  }

  clear(): void {
    this.#entries.clear();
    this.#usedBytes = 0;
  }
}

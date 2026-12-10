import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
import { parseAlignmentStream } from "../parsers/index.ts";
import type { DirectorySandbox } from "./sandbox.ts";

interface CacheEntry {
  readonly key: string;
  readonly model: AlignmentModel;
  readonly estimatedBytes: number;
}

export interface ModelCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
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

/**
 * Content-verified read-only LRU cache keyed strictly by (rawSha256, format, blockIndex) (v0.3 P0 #5).
 * NEVER relies on mtimeMs + size alone as a strong version verifier: even equal-length replacements
 * with restored mtimeMs compute a different rawSha256 and cleanly invalidate stale cache entries.
 */
export class ReadOnlyModelCache {
  readonly #maxEntries: number;
  readonly #maxBytes: number;
  readonly #entries = new Map<string, CacheEntry>();

  #usedBytes = 0;
  #hits = 0;
  #misses = 0;

  constructor(options: ModelCacheOptions = {}) {
    this.#maxEntries = Math.max(1, options.maxEntries ?? 16);
    this.#maxBytes = Math.max(1024 * 1024, options.maxBytes ?? 256 * 1024 * 1024);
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

      // Accurate memory accounting: actual slab bytes + CSR bytes + row metadata overhead
      const rowMetaEstimate = model.rowCount * 96;
      const estimatedBytes = model.allocatedBytes + rowMetaEstimate + 8192;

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

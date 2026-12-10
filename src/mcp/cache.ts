import { createReadStream, statSync } from "node:fs";
import type { AlignmentModel, Format } from "../core/model.ts";
import { parseAlignmentStream } from "../parsers/index.ts";

interface CacheEntry {
  readonly key: string;
  readonly model: AlignmentModel;
  readonly estimatedBytes: number;
}

export interface ModelCacheOptions {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

/**
 * Transparent read-only LRU cache keyed by (realpath, mtimeMs, size, format, blockIndex).
 * Eliminates stateful sessionId/revision handshakes while avoiding redundant parsing of large MSAs.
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

  async getOrLoad(
    realPath: string,
    format: Format | "auto" = "auto",
    computeSha256 = false,
    blockIndex = 0,
  ): Promise<{ model: AlignmentModel; cacheHit: boolean }> {
    const st = statSync(realPath);
    const key = `${realPath}|${st.mtimeMs}|${st.size}|${format}|${computeSha256 ? "sha" : "nosha"}|b${blockIndex}`;
    const existing = this.#entries.get(key);
    if (existing) {
      // Refresh LRU order
      this.#entries.delete(key);
      this.#entries.set(key, existing);
      this.#hits++;
      return { model: existing.model, cacheHit: true };
    }

    this.#misses++;
    const stream = createReadStream(realPath);
    async function* toChunks(): AsyncGenerator<Uint8Array> {
      for await (const c of stream) {
        yield c instanceof Uint8Array ? c : Buffer.from(c);
      }
    }
    const model = await parseAlignmentStream(toChunks(), { format, computeSha256, blockIndex });
    const estimatedBytes =
      model.rowCount * model.width +
      model.insertionStore.seqBytes.byteLength +
      model.insertionStore.afterCol.byteLength +
      model.insertionStore.strOffset.byteLength +
      model.insertionStore.rowPtr.byteLength +
      4096;

    // Evict oldest entries if over entry or memory budget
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

    return { model, cacheHit: false };
  }

  clear(): void {
    this.#entries.clear();
    this.#usedBytes = 0;
  }
}

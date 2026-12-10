import { SeqLoomError } from "../core/errors.ts";
import { AlignmentModel } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import { parseAlignmentAsync } from "../parsers/index.ts";
import type { ParseOptions } from "../parsers/limits.ts";
import {
  computeCompactColumnSummary,
  computeMinimapBitmap,
  computeReferenceStatsSync,
} from "./compute.ts";
import type {
  CompactColumnSummary,
  CompactReferenceStats,
  MinimapBitmap,
  WorkerParseInput,
  WorkerParseRequest,
  WorkerPortLike,
  WorkerResponse,
} from "./protocol.ts";

export interface LoadAlignmentOptions extends Omit<ParseOptions, "signal"> {
  readonly signal?: AbortSignal;
  readonly computeSummary?: boolean;
  readonly computeRefZeroStats?: boolean;
  readonly minimap?: {
    readonly width: number;
    readonly height: number;
    readonly palette?: PaletteName;
  };
}

export interface LoadAlignmentResult {
  readonly generation: number;
  readonly model: AlignmentModel;
  readonly summary: CompactColumnSummary | null;
  readonly minimap: MinimapBitmap | null;
  readonly refZeroStats: CompactReferenceStats | null;
  readonly parseMs: number;
}

interface PendingJob {
  readonly requestId: string;
  readonly generation: number;
  readonly resolve: (result: LoadAlignmentResult) => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Main-thread client managing a SeqLoom Worker with generation monotonicity,
 * automatic cancellation of superseded loads, stale-response rejection, and idempotent dispose().
 * Falls back cleanly to in-process async parsing if no Worker port is provided.
 */
export class AlignmentWorkerClient {
  readonly #port: WorkerPortLike | null;
  readonly #ownsPort: boolean;
  readonly #onMessage: (ev: { data?: unknown }) => void;
  readonly #onError: (ev: { message?: string }) => void;

  #generation = 0;
  #seq = 0;
  #disposed = false;
  #activeJob: PendingJob | null = null;
  #inProcessController: AbortController | null = null;

  constructor(port: WorkerPortLike | null = null, ownsPort = true) {
    this.#port = port;
    this.#ownsPort = ownsPort;
    this.#onMessage = (ev) => this.#handleWorkerMessage(ev.data as WorkerResponse);
    this.#onError = (ev) => {
      const job = this.#activeJob;
      if (job) {
        this.#activeJob = null;
        job.reject(new SeqLoomError("PARSE_ERROR", ev.message ?? "Worker execution error"));
      }
    };
    if (this.#port) {
      this.#port.addEventListener("message", this.#onMessage);
      this.#port.addEventListener("error", this.#onError);
    }
  }

  get workerActive(): boolean {
    return this.#port !== null && !this.#disposed;
  }

  get currentGeneration(): number {
    return this.#generation;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  #cancelActive(reason: string): void {
    if (this.#inProcessController) {
      this.#inProcessController.abort();
      this.#inProcessController = null;
    }
    const job = this.#activeJob;
    if (job) {
      this.#activeJob = null;
      if (this.#port) {
        this.#port.postMessage({ type: "cancel", requestId: job.requestId });
      }
      job.reject(new SeqLoomError("CANCELLED", reason));
    }
  }

  #handleWorkerMessage(resp: WorkerResponse): void {
    if (!resp || typeof resp !== "object" || this.#disposed) return;
    const job = this.#activeJob;
    // Ignore stale/late responses from superseded generations or cancelled jobs
    if (!job || resp.requestId !== job.requestId || resp.generation !== this.#generation) {
      return;
    }
    this.#activeJob = null;

    if (resp.type === "error") {
      const code = resp.error.code === "INTERNAL_ERROR" ? "PARSE_ERROR" : resp.error.code;
      job.reject(new SeqLoomError(code, resp.error.message, resp.error.details));
      return;
    }

    const model = AlignmentModel.fromTransferable(resp.alignment);
    job.resolve({
      generation: resp.generation,
      model,
      summary: resp.summary,
      minimap: resp.minimap,
      refZeroStats: resp.refZeroStats,
      parseMs: resp.parseMs,
    });
  }

  /**
   * Starts loading an alignment. Any previously in-flight load is immediately cancelled
   * and its late responses are guaranteed never to overwrite the newer generation.
   */
  async load(
    input: WorkerParseInput,
    options: LoadAlignmentOptions = {},
  ): Promise<LoadAlignmentResult> {
    if (this.#disposed) {
      throw new SeqLoomError("CANCELLED", "AlignmentWorkerClient has been disposed");
    }
    if (options.signal?.aborted) {
      throw new SeqLoomError("CANCELLED", "Load aborted before start");
    }

    this.#cancelActive("Superseded by newer alignment load");
    const generation = ++this.#generation;
    const requestId = `req-${++this.#seq}`;

    // In-process fallback when no Worker port is attached
    if (!this.#port) {
      const ctrl = new AbortController();
      this.#inProcessController = ctrl;
      const onAbort = (): void => ctrl.abort();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const t0 = performance.now();
      try {
        const model = await parseAlignmentAsync(input, { ...options, signal: ctrl.signal });
        if (this.#disposed || generation !== this.#generation || ctrl.signal.aborted) {
          throw new SeqLoomError("CANCELLED", "Load cancelled or superseded");
        }
        const summary = options.computeSummary === false ? null : computeCompactColumnSummary(model);
        const minimap =
          options.minimap !== undefined
            ? computeMinimapBitmap(
                model,
                null,
                options.minimap.width,
                options.minimap.height,
                options.minimap.palette ?? "clustal",
              )
            : null;
        const refZeroStats =
          options.computeRefZeroStats === false ? null : computeReferenceStatsSync(model, 0);
        return {
          generation,
          model,
          summary,
          minimap,
          refZeroStats,
          parseMs: performance.now() - t0,
        };
      } finally {
        options.signal?.removeEventListener("abort", onAbort);
        if (this.#inProcessController === ctrl) this.#inProcessController = null;
      }
    }

    // Worker path
    return new Promise<LoadAlignmentResult>((resolve, reject) => {
      const job: PendingJob = { requestId, generation, resolve, reject };
      this.#activeJob = job;

      const onAbort = (): void => {
        if (this.#activeJob === job) {
          this.#cancelActive("Load aborted by caller");
        }
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const cleanResolve = (res: LoadAlignmentResult): void => {
        options.signal?.removeEventListener("abort", onAbort);
        resolve(res);
      };
      const cleanReject = (err: unknown): void => {
        options.signal?.removeEventListener("abort", onAbort);
        reject(err);
      };
      this.#activeJob = { requestId, generation, resolve: cleanResolve, reject: cleanReject };

      const { signal: _sig, computeSummary, computeRefZeroStats, minimap, ...parseOpts } = options;
      const req: WorkerParseRequest = {
        type: "parse",
        requestId,
        generation,
        input,
        options: parseOpts,
        computeSummary,
        computeRefZeroStats,
        minimap,
      };
      // Note: we do not transfer input Uint8Array here so caller retains ownership of its buffer
      this.#port!.postMessage(req);
    });
  }

  /** Idempotent cleanup: cancels active job, detaches listeners, and terminates the Worker. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelActive("Client disposed");
    if (this.#port) {
      this.#port.removeEventListener("message", this.#onMessage);
      this.#port.removeEventListener("error", this.#onError);
      if (this.#ownsPort) {
        this.#port.terminate?.();
      }
    }
  }
}

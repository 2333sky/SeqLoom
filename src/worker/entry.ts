import { SeqLoomError } from "../core/errors.ts";
import { parseAlignmentAsync } from "../parsers/index.ts";
import {
  collectSummaryTransferables,
  computeCompactColumnSummary,
  computeMinimapBitmap,
  computeReferenceStatsSync,
} from "./compute.ts";
import type {
  WorkerErrorResponse,
  WorkerParseSuccessResponse,
  WorkerPortLike,
  WorkerRequest,
} from "./protocol.ts";

/**
 * Binds SeqLoom's zero-copy parse/compute handler to any Worker scope or MessagePortLike.
 */
export function bindWorkerScope(scope: WorkerPortLike): () => void {
  const activeControllers = new Map<string, AbortController>();

  const onMessage = async (ev: { data?: unknown }): Promise<void> => {
    const req = ev.data as WorkerRequest | undefined;
    if (!req || typeof req !== "object") return;

    if (req.type === "cancel") {
      const ctrl = activeControllers.get(req.requestId);
      if (ctrl) {
        ctrl.abort();
        activeControllers.delete(req.requestId);
      }
      return;
    }

    if (req.type === "parse") {
      const ctrl = new AbortController();
      activeControllers.set(req.requestId, ctrl);
      const t0 = performance.now();

      try {
        const model = await parseAlignmentAsync(req.input, {
          ...req.options,
          signal: ctrl.signal,
        });

        if (ctrl.signal.aborted) {
          throw new SeqLoomError("CANCELLED", "Parsing cancelled");
        }

        const summary = req.computeSummary === false ? null : computeCompactColumnSummary(model);
        const minimap =
          req.minimap !== undefined
            ? computeMinimapBitmap(
                model,
                null,
                req.minimap.width,
                req.minimap.height,
                req.minimap.palette ?? "clustal",
              )
            : null;
        const refZeroStats =
          req.computeRefZeroStats === false ? null : computeReferenceStatsSync(model, 0);

        const { data: alignment, transferables } = model.toTransferable();
        const extraBuffers = collectSummaryTransferables(summary, minimap, refZeroStats);
        const allTransfers: Transferable[] = [...transferables, ...extraBuffers];

        const response: WorkerParseSuccessResponse = {
          type: "parse.ok",
          requestId: req.requestId,
          generation: req.generation,
          alignment,
          summary,
          minimap,
          refZeroStats,
          parseMs: performance.now() - t0,
        };
        scope.postMessage(response, allTransfers);
      } catch (err) {
        const errorPayload: WorkerErrorResponse["error"] =
          err instanceof SeqLoomError
            ? err.toJSON()
            : {
                code: "INTERNAL_ERROR",
                message: err instanceof Error ? err.message : String(err),
              };
        const response: WorkerErrorResponse = {
          type: "error",
          requestId: req.requestId,
          generation: req.generation,
          error: errorPayload,
        };
        scope.postMessage(response);
      } finally {
        activeControllers.delete(req.requestId);
      }
    }
  };

  scope.addEventListener("message", onMessage);
  return () => {
    for (const ctrl of activeControllers.values()) ctrl.abort();
    activeControllers.clear();
    scope.removeEventListener("message", onMessage);
  };
}

// Auto-bind when executed directly as a dedicated Web Worker script
const maybeSelf = globalThis as unknown as {
  self?: WorkerPortLike;
  document?: unknown;
};
if (typeof maybeSelf.self !== "undefined" && typeof maybeSelf.document === "undefined" && typeof maybeSelf.self.postMessage === "function") {
  bindWorkerScope(maybeSelf.self);
}

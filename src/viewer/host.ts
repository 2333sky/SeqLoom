import { mountReferenceBand, mountOverviewRange } from "./reference-band.ts";
import { createViewer } from "./dom-viewer.ts";
import { mountNameControls } from "./names.ts";
import { bindReference, type ReferenceBinding, type ReferenceContext } from "./anchors.ts";
import type { CreateViewerOptions, ViewStateV1 } from "./types.ts";
import { restoreSession } from "../studio/state.ts";
export * from "./anchors.ts";

export interface MsaHostOptions extends Omit<CreateViewerOptions, "source"> {
  source: ArrayBuffer | Uint8Array | Blob | ((signal: AbortSignal) => Promise<ArrayBuffer>);
  blockIndex?: number;
  signal?: AbortSignal;
  link?: ReferenceBinding & ReferenceContext;
  ephemeralState?: { view: ViewStateV1; nameWidth: number };
  reportStatus?: (status: { state: "loading" | "ready" | "error"; message?: string }) => void;
}

/** One mount owns its view and worker. The host owns file access and link groups. */
export function mountMsa(host: HTMLElement, options: MsaHostOptions) {
  options.signal?.throwIfAborted();
  const { source, signal, blockIndex, link, ephemeralState, reportStatus, tracks, projection, ...display } =
    options;
  const viewer = createViewer(host, {
    presentation: "embedded",
    ...display,
    features: { ...display.features, filePicker: false },
  });
  const c = viewer.controller;
  const names = mountNameControls(viewer, options.locale);
  mountReferenceBand(viewer, options.locale === "zh");
  const abort = new AbortController();
  mountOverviewRange(viewer, abort.signal, options.locale === "zh");
  const ruler = viewer.root.querySelector<HTMLCanvasElement>(".sl-ruler canvas")!;
  ruler.addEventListener(
    "click",
    (event) => {
      if (!c.model || !c.projection || viewer.root.querySelector(".sl-tools")) return;
      const hit = c.viewport.pointToCell(event.offsetX, 0, c.model, c.projection);
      if (hit) c.selectFromUser({ kind: "column", column: hit.origCol });
    },
    { signal: abort.signal },
  );
  function dispose() {
    if (abort.signal.aborted) return;
    abort.abort();
    signal?.removeEventListener("abort", dispose);
    viewer.dispose();
  }
  signal?.addEventListener("abort", dispose, { once: true });
  async function load() {
    try {
      reportStatus?.({ state: "loading" });
      const data = typeof source === "function" ? await source(abort.signal) : source;
      abort.signal.throwIfAborted();
      const model = await c.load(data instanceof ArrayBuffer ? new Uint8Array(data) : data, {
        format: options.format ?? "auto",
        blockIndex: blockIndex ?? link?.blockIndex,
        computeSha256: true,
      });
      abort.signal.throwIfAborted();
      if (ephemeralState) {
        restoreSession(c, ephemeralState.view);
        names.resize(ephemeralState.nameWidth);
      } else {
        const row = link ? model.findRowById(link.rowId) : projection?.referenceRow;
        if (row != null && row !== c.referenceRow && model.rows[row])
          c.dispatch({ type: "setReference", rowId: model.rows[row].id });
        if (projection) {
          const { referenceRow, sort, nameQuery, ...filter } = projection;
          if (nameQuery instanceof RegExp) throw Error("Use a text search for a serializable projection");
          c.dispatch({ type: "setFilter", filter: { ...filter, nameQuery } });
          if (sort) c.dispatch({ type: "setSort", sort });
        }
        for (const track of tracks ?? []) c.dispatch({ type: "track.add", track });
      }
      if (link) bindReference(c, link, link);
      reportStatus?.({ state: "ready" });
      return model;
    } catch (error) {
      if (!abort.signal.aborted) reportStatus?.({ state: "error", message: String(error) });
      throw error;
    }
  }
  const ready = load();
  return {
    ...viewer,
    names,
    ready,
    snapshot: () => ({ view: c.exportState(), nameWidth: names.width }),
    dispose,
  };
}

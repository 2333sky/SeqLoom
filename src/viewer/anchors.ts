import type { ViewerController } from "./controller.ts";

export const referenceSpace = "bio.seq.ref@1";
export interface ReferenceEvent {
  anchorSpace: string;
  /** 1-based positions on the bound ungapped sequence, including A3M insertions. */
  keys: readonly unknown[];
  intent: "select" | "focus" | "clear";
}
export interface ReferenceBinding {
  sourceSha256: string;
  anchorSha256: string;
  rowId: string;
  blockIndex?: number;
}
export interface MappingResult {
  status: "mapped" | "partial" | "unmapped" | "ambiguous" | "stale";
  columns: number[];
  reasons: string[];
}
export interface ReferenceContext {
  emitAnchorSelection(event: ReferenceEvent): void;
  subscribeMappedSelection(listener: (event: ReferenceEvent) => void): () => void;
  reportMapping?(result: MappingResult): void;
}

/** The host scopes events to a single link group. A display reference change
 * never silently moves the group's coordinate system to another sequence. */
export function bindReference(c: ViewerController, binding: ReferenceBinding, context: ReferenceContext) {
  const model = c.model;
  if (!model || c.isDisposed || c.isLoading) throw Error("Load a model before binding");
  const row = model.findRowById(binding.rowId);
  const valid =
    row !== null &&
    model.source.sha256 !== undefined &&
    model.source.sha256 === binding.sourceSha256 &&
    (model.source.blockIndex ?? 0) === (binding.blockIndex ?? 0) &&
    model.getRowSequenceIdentity(row).sha256 === binding.anchorSha256;
  let disposed = false;
  const current = () => !disposed && valid && c.model === model && !c.isLoading && c.referenceRow === row;
  function report(status: MappingResult["status"], columns: number[] = [], reasons: string[] = []) {
    const result = { status, columns, reasons };
    context.reportMapping?.(result);
    return result;
  }
  const stale = () => report("stale", [], ["source-or-reference-changed"]);
  function receive(event: ReferenceEvent): MappingResult {
    if (!current()) return stale();
    if (event.anchorSpace !== referenceSpace) return report("unmapped", [], ["anchor-space"]);
    if (event.intent === "clear") {
      c.dispatch({ type: "selection.clear" });
      return report("mapped");
    }
    const columns = new Set<number>();
    const reasons: string[] = [];
    for (const key of event.keys) {
      if (typeof key !== "number" || !Number.isSafeInteger(key)) {
        reasons.push("invalid-position");
        continue;
      }
      const resolved = model!.resolveResidueToLocal(row!, key);
      if (resolved.status === "ambiguous") return report("ambiguous");
      if (resolved.status === "unmapped") reasons.push(resolved.reason);
      else if (resolved.value.kind === "insertion") reasons.push("insertion-only");
      else if (c.projection!.colToVisible[resolved.value.column] < 0) reasons.push("filtered-out");
      else columns.add(resolved.value.column);
    }
    const matches = [...columns];
    // A single-focus viewer must not silently pick one of several candidates.
    if (matches.length > 1) return report("ambiguous", matches, reasons);
    if (!matches.length) return report("unmapped", [], reasons);
    c.dispatch({
      type: "selection.set",
      target: { kind: "column", column: matches[0] },
      focus: event.intent === "focus",
    });
    return report(reasons.length ? "partial" : "mapped", matches, reasons);
  }
  const unsubscribe = context.subscribeMappedSelection(receive);
  const off = c.subscribe((event) => {
    if (event.type === "disposed") return dispose();
    if (
      event.type === "model.ready" ||
      (event.type === "view.changed" && ["reference", "state.restore"].includes(event.reason))
    ) {
      if (!current()) stale();
      else report("mapped");
      return;
    }
    if (event.type !== "selection.changed" || event.origin !== "user") return;
    if (!current()) {
      stale();
      return;
    }
    const target = event.selection;
    if (!target) {
      context.emitAnchorSelection({ anchorSpace: referenceSpace, keys: [], intent: "clear" });
      return;
    }
    if (target.kind !== "cell" && target.kind !== "column") {
      report("unmapped", [], [target.kind]);
      return;
    }
    const pos = model.resolveColumnToResidue(row!, target.column);
    if (pos.status !== "mapped") {
      report(pos.status, [], [pos.status === "unmapped" ? pos.reason : "ambiguous"]);
      return;
    }
    context.emitAnchorSelection({ anchorSpace: referenceSpace, keys: [pos.value], intent: "select" });
    report("mapped", [target.column]);
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    off();
    unsubscribe();
  }
  if (!current()) stale();
  return { receive, dispose };
}

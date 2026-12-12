import { test } from "node:test";
import assert from "node:assert/strict";
import { ViewerController } from "../src/viewer/headless.ts";
import { bindReference, referenceSpace } from "../src/viewer/anchors.ts";
import { resolveCellColor } from "../src/core/palettes.ts";
import { ALPHABET_CHARS } from "../src/core/alphabet.ts";

async function setup() {
  const controller = new ViewerController({ viewportWidth: 25, viewportHeight: 40 });
  const model = await controller.load(">ref\nACgg-D\n>second\nACED\n", {
    format: "a3m",
    computeSha256: true,
  });
  const binding = {
    sourceSha256: model.source.sha256,
    anchorSha256: model.getRowSequenceIdentity(0).sha256,
    rowId: "r0",
  };
  const sent = [],
    reports = [];
  let handler;
  const context = {
    emitAnchorSelection: (event) => sent.push(event),
    subscribeMappedSelection: (fn) => {
      handler = fn;
      return () => {
        handler = null;
      };
    },
    reportMapping: (r) => reports.push(r),
  };
  return {
    controller,
    model,
    binding,
    sent,
    reports,
    context,
    receive: (...keys) => handler?.({ anchorSpace: referenceSpace, intent: "focus", keys }),
  };
}
test("reference link maps a non-reference click, gaps and inserted residues without feedback", async () => {
  const { controller: c, binding, sent, reports, context, receive } = await setup();
  const link = bindReference(c, binding, context);
  c.selectFromUser({ kind: "cell", origRow: 1, column: 4 });
  assert.deepEqual(sent, [{ anchorSpace: referenceSpace, intent: "select", keys: [5] }]);
  c.selectFromUser({ kind: "cell", origRow: 1, column: 3 });
  assert.equal(reports.at(-1).reasons[0], "gap");
  assert.equal(receive(3).reasons[0], "insertion-only");
  assert.equal(receive(1, 2).status, "ambiguous");
  assert.equal(receive(3, 5).status, "partial");
  assert.equal(c.selection.column, 4);
  assert.ok(c.viewport.scrollX > 0);
  assert.equal(sent.length, 1);
  c.dispatch({ type: "setFilter", filter: { columnRanges: [[1, 2]] } });
  assert.equal(receive(5).reasons[0], "filtered-out");
  assert.equal(receive(2).status, "mapped");
  assert.equal(c.selection.column, 2);
  link.receive({ anchorSpace: referenceSpace, intent: "clear", keys: [] });
  assert.equal(c.selection, null);
  assert.equal(sent.length, 1);
  c.selectFromUser(null);
  assert.equal(sent.at(-1).intent, "clear");
  c.dispose();
  assert.equal(receive(2), undefined);
});
test("raw file, reference, block, and source generation mismatches cannot be silently remapped", async () => {
  const { controller: c, binding, sent, context, receive } = await setup();
  for (const patch of [
    { sourceSha256: "a".repeat(64) },
    { anchorSha256: "b".repeat(64) },
    { blockIndex: 1 },
    { rowId: "r9" },
  ]) {
    const link = bindReference(c, { ...binding, ...patch }, context);
    assert.equal(receive(1).status, "stale");
    link.dispose();
  }
  bindReference(c, binding, context);
  c.dispatch({ type: "setReference", rowId: "r1" });
  assert.equal(receive(1).status, "stale");
  c.selectFromUser({ kind: "column", column: 1 });
  assert.deepEqual(sent, []);
  await c.load(">ref\nACgg-D\n>second\nACDD\n", { format: "a3m", computeSha256: true });
  assert.equal(receive(1).status, "stale");
  c.dispose();
});
test("nucleotide colors distinguish bases, with U and T sharing a color", () => {
  const colors = [..."ACGTU"].map(
    (ch) => resolveCellColor("nucleotide", { code: ALPHABET_CHARS.indexOf(ch) }).bg,
  );
  assert.equal(new Set(colors).size, 4);
  assert.equal(colors[3], colors[4]);
});

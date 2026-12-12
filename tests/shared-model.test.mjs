import test from "node:test";
import assert from "node:assert/strict";
import { buildProjection, parseAlignment } from "../src/index.ts";
import { ViewerController } from "../src/viewer/headless.ts";
import { computeMinimapBitmap } from "../src/worker/compute.ts";

const data = ">a\nAC-DE\n>b\nA*D-E\n>c\nACD-E\n";

test("gap counts cache only queried columns, preserve exact thresholds and expire on transfer", () => {
  const model = parseAlignment(data, { format: "fasta" });
  const read = model.codeAtUnchecked.bind(model);
  let reads = 0;
  model.codeAtUnchecked = (row, col) => { reads++; return read(row, col); };
  const project = opts => [...buildProjection(model, opts).visibleCols];
  assert.deepEqual(project({ maxGapFraction: 0, columnRanges: [[2,3]] }), [2]);
  assert.equal(reads, 6);
  assert.deepEqual(project({ maxGapFraction: 1/3, nameQuery: "a" }), [1,2,3,5]);
  assert.equal(reads, 15);
  assert.deepEqual(project({ maxGapFraction: 1/3 - Number.EPSILON }), [1,2,5]);
  assert.equal(reads, 15);
  model.toTransferable();
  assert.throws(() => model.gapCount(3), /transferred/);
});

test("sharing an alignment skips duplicate summary scans and keeps typed arrays local", async () => {
  const model = parseAlignment(data, { format: "fasta" });
  const read = model.codeAtUnchecked.bind(model);
  let reads = 0;
  model.codeAtUnchecked = (row, col) => { reads++; return read(row, col); };
  const a = new ViewerController(), b = new ViewerController();
  await a.load(model);
  assert.equal(reads, 30); // one summary and one minimap
  a.summary.consensusCode.fill(0);
  await b.load(model);
  assert.equal(reads, 45); // only a minimap for the second view
  assert.notEqual(b.summary.consensusCode[0], 0);
  a.dispatch({ type: "setFilter", filter: { maxGapFraction: 0 } });
  assert.equal(b.projection.visibleCols.length, 5);
  a.dispose();
  assert.equal(b.exportSvg().metadata.renderedColumns, 5);
  b.dispose();
});

test("palette changes during load invalidate the precomputed minimap", async () => {
  const controller = new ViewerController();
  const pending = controller.load(data, { format: "fasta" });
  controller.dispatch({ type: "setPalette", palette: "zappo" });
  const model = await pending;
  assert.deepEqual(controller.minimap, computeMinimapBitmap(model, null, 220, 100, "zappo"));
  controller.dispose();
});

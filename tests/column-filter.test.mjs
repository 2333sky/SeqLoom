import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { ViewerController } from "../src/viewer/headless.ts";
import { mountColumnFilter } from "../src/viewer/components.ts";

const fasta = ">alpha\nACDEFG\n>beta\nA-D-FG\n";

test("default exports follow gap filtering, including empty and disjoint projections", async () => {
  const controller = new ViewerController();
  await controller.load(fasta, { format: "fasta" });
  const set = filter => controller.dispatch({ type: "setFilter", filter });
  set({ maxGapFraction: 0 });
  const result = controller.exportSvg();
  assert.equal(result.metadata.renderedColumns, 4);
  assert.equal(result.svg.match(/stroke-dasharray="3 3"/g).length, 2);
  assert.equal(controller.exportSvg({ columns: { mode: "all" } }).metadata.renderedColumns, 6);
  set({ columnRanges: [[2, 2]], maxGapFraction: 0 });
  assert.throws(() => controller.exportSvg(), /empty/);
  assert.throws(() => set({ columnRanges: [[1, 99]] }), /Invalid column/);
  assert.deepEqual(controller.filter.columnRanges, [[2, 2]]);
  controller.dispose();
});

test("borrowed controls sync, validate before applying, preserve row filters and release independently", async () => {
  const controller = new ViewerController();
  const doc = new JSDOM("<main></main><aside></aside>").window.document;
  const host = doc.querySelector("main");
  const a = mountColumnFilter(host, { controller });
  mountColumnFilter(doc.querySelector("aside"), { controller, locale: "zh" });
  const [input, gap] = host.querySelectorAll("input");
  const [apply, reset] = host.querySelectorAll("button");
  const other = doc.querySelector("aside input");
  assert.ok(apply.disabled);
  await controller.load(fasta, { format: "fasta" });
  controller.dispatch({ type: "setFilter", filter: { nameQuery: "alpha" } });
  input.value = "5-6,2-3,3";
  gap.value = "0";
  apply.click();
  assert.deepEqual([...controller.projection.visibleCols], [3, 5, 6]);
  assert.equal(controller.exportSvg().metadata.renderedColumns, 3);
  assert.equal(other.value, input.value);
  assert.equal(host.querySelector("output").textContent, "3/6");
  const saved = controller.exportState();
  for (const invalid of ["0", "7", "3-2", "1,", "a", "1.5"]) {
    input.value = invalid;
    apply.click();
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.deepEqual(controller.filter, saved.filter);
  }
  gap.value = "1.2";
  apply.click();
  assert.equal(gap.getAttribute("aria-invalid"), "true");
  reset.click();
  assert.equal(controller.projection.visibleCols.length, 6);
  assert.equal(controller.projection.visibleRows.length, 1);
  controller.restoreState(saved);
  assert.equal(other.value, "5-6,2-3,3");
  a.dispose();
  a.dispose();
  assert.equal(host.childElementCount, 0);
  await controller.load(fasta, { format: "fasta" });
  assert.equal(other.value, "");
  controller.dispose();
  assert.equal(doc.querySelector("aside").childElementCount, 0);
});

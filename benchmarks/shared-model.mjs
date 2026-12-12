import { parseAlignment, buildProjection } from "../src/index.ts";
import { ViewerController } from "../src/viewer/headless.ts";
import assert from "node:assert/strict";

const rows = 5000, width = 2000;
const pattern = "AC-DEFGHIKLMNPQRSTVW".repeat(101);
const model = parseAlignment(Array.from({ length: rows }, (_, i) =>
  ">row" + i + "\n" + pattern.slice(i % 20, i % 20 + width)).join("\n"), { format: "fasta" });
const first = new ViewerController(), second = new ViewerController();
const start = performance.now();
await first.load(model);
const loaded = performance.now();
await second.load(model);
const shared = performance.now();
assert.equal(first.model, second.model);
const project = nameQuery => buildProjection(model, { maxGapFraction: 0.05, nameQuery });
assert.equal(project("row").visibleCols.length, width);
const warm = performance.now();
for (let i = 0; i < 10; i++) assert.equal(project("row" + i).visibleCols.length, width);
const end = performance.now();
console.log({ rows, width, firstLoadMs: loaded - start, secondLoadMs: shared - loaded,
  firstProjectionMs: warm - shared, tenWarmProjectionsMs: end - warm });
first.dispose();
second.dispose();

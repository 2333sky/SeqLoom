import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AlignmentModel,
  buildProjection,
  parseAlignment,
} from "../src/index.ts";

test("SL-AC02: Bidirectional coordinates report exact unmapped reasons for gap, stop, and out-of-range", () => {
  const a3m = [
    ">WT",
    "A--CD*",
    ">hit",
    "qAxx-UCD-tt",
  ].join("\n");

  const model = parseAlignment(a3m, { format: "a3m" });
  assert.equal(model.width, 6);

  // Row 0: A(1), -(gap), -(gap), C(2), D(3), *(stop)
  assert.deepEqual(model.resolveColumnToResidue(0, 1), { status: "mapped", value: 1 });
  assert.deepEqual(model.resolveColumnToResidue(0, 2), { status: "unmapped", reason: "gap" });
  assert.deepEqual(model.resolveColumnToResidue(0, 6), { status: "unmapped", reason: "stop" });
  assert.deepEqual(model.resolveColumnToResidue(0, 7), { status: "unmapped", reason: "out-of-range" });
  assert.deepEqual(model.resolveColumnToResidue(99, 1), { status: "unmapped", reason: "row-not-found" });
});

test("SL-AC02: Exact round-trip on valid width-6 alignment with stops and insertions", () => {
  const a3m = [
    ">WT",
    "A--CD*",
    ">hit",
    "qAxx-UCD-tt",
  ].join("\n");

  const model = parseAlignment(a3m, { format: "a3m" });
  assert.equal(model.width, 6);
  // Row 1 match columns: 1:A, 2:-, 3:U, 4:C, 5:D, 6:-
  // Insertions: boundary 0 -> "q" (res 1), boundary 1 -> "xx" (res 3,4), boundary 6 -> "tt" (res 8,9)
  assert.equal(model.rows[1].residueLength, 9);
  assert.equal(model.columnToResidue(1, 1), 2);
  assert.equal(model.columnToResidue(1, 2), null);
  assert.equal(model.columnToResidue(1, 3), 5); // U occupies biological position 5
  assert.equal(model.columnToResidue(1, 4), 6);
  assert.equal(model.columnToResidue(1, 5), 7);
  assert.equal(model.columnToResidue(1, 6), null);

  assert.deepEqual(model.residueToLocal(1, 1), { kind: "insertion", afterMatchColumn: 0, offset: 1 });
  assert.deepEqual(model.residueToLocal(1, 2), { kind: "match", column: 1 });
  assert.deepEqual(model.residueToLocal(1, 3), { kind: "insertion", afterMatchColumn: 1, offset: 1 });
  assert.deepEqual(model.residueToLocal(1, 4), { kind: "insertion", afterMatchColumn: 1, offset: 2 });
  assert.deepEqual(model.residueToLocal(1, 5), { kind: "match", column: 3 });
  assert.deepEqual(model.residueToLocal(1, 8), { kind: "insertion", afterMatchColumn: 6, offset: 1 });
  assert.deepEqual(model.residueToLocal(1, 9), { kind: "insertion", afterMatchColumn: 6, offset: 2 });
  assert.equal(model.residueToLocal(1, 10), null);

  // Full round-trip over every match column in all rows
  for (let r = 0; r < model.rowCount; r++) {
    for (let c = 1; c <= model.width; c++) {
      const res = model.columnToResidue(r, c);
      if (res !== null) {
        assert.deepEqual(model.residueToLocal(r, res), { kind: "match", column: c });
      }
    }
  }
});

test("SL-AC02: Coordinate LRU cache stays bounded at 64 rows", () => {
  const lines = [];
  for (let i = 0; i < 120; i++) lines.push(`>s${i}\nACDEFGHIKL`);
  const model = parseAlignment(lines.join("\n"), { format: "fasta" });

  for (let r = 0; r < 120; r++) {
    assert.equal(model.columnToResidue(r, 5), 5);
  }
  assert.equal(model.coordCacheSize, 64);
});

test("SL-AC02: Projection filtering, sorting, and non-contiguous column breaks preserve original coordinates", () => {
  const fasta = [
    ">ref",
    "ACDEFGH",
    ">close",
    "ACDE-GH",
    ">distant",
    "WWWW-WW",
    ">gappy",
    "----F--",
  ].join("\n");

  const model = parseAlignment(fasta, { format: "fasta" });
  const proj = buildProjection(model, {
    referenceRow: 0,
    pinReferenceRow: true,
    sort: "identity-desc",
    minCoverage: 0.5,
    columnRanges: [
      [1, 3],
      [6, 7],
    ],
  });

  // gappy filtered out (coverage 1/7 < 0.5); ref pinned first, then close (100% id), then distant (0% id)
  assert.deepEqual(Array.from(proj.visibleRows), [0, 1, 2]);
  assert.deepEqual(Array.from(proj.visibleCols), [1, 2, 3, 6, 7]);
  assert.deepEqual(proj.columnBreaks, [3]); // break between col 3 and col 6 at visible index 3
  assert.equal(proj.colToVisible[4], -1);
  assert.equal(proj.colToVisible[6], 3);

  // Underlying model coordinates untouched
  assert.equal(model.columnToResidue(1, 6), 5);
});

test("SL-AC02 / SL-AC06: Worker Transferable serialization round-trips slabs and CSR InsertionStore", () => {
  const a3m = ">WT\nACDEFG\n>hit\nqqACgggDEFGtt\n";
  const orig = parseAlignment(a3m, { format: "a3m" });
  const { data, transferables } = orig.toTransferable();

  // 1 slab buffer + 4 CSR buffers = 5 unique ArrayBuffers
  assert.equal(transferables.length, 5);

  const restored = AlignmentModel.fromTransferable(data);
  assert.equal(restored.rowCount, orig.rowCount);
  assert.equal(restored.width, orig.width);
  assert.equal(restored.getInsertionAt(1, 0), "qq");
  assert.equal(restored.getInsertionAt(1, 2), "ggg");
  assert.equal(restored.getInsertionAt(1, 6), "tt");
  assert.equal(restored.columnToResidue(1, 3), 8);
});

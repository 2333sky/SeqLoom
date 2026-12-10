import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAlignment, columnStatistics, insertionStatistics } from "../src/index.ts";

test("A3M insertion does not change match width but changes biological position", () => {
  const a = parseAlignment(">WT\nACDEFG\n>hit\nACgggDEFG\n>gap\nAC-EFG", "a3m");
  assert.equal(a.width, 6);
  assert.equal(a.at(1, 3), "D");
  assert.equal(a.columnToResidue(1, 3), 6);
  assert.equal(a.columnToResidue(2, 3), null);
  assert.deepEqual(a.residueToLocal(1, 5), { kind: "insertion", afterMatchColumn: 2, offset: 3 });
  assert.deepEqual(a.residueToLocal(1, 6), { kind: "match", column: 3 });
  assert.equal(a.residueToLocal(1, 10), null);
  assert.deepEqual(insertionStatistics(a, 2), { affected: 1, frequency: 1/3, meanLength: 3, maxLength: 3 });
});
test("leading and trailing insertion coordinates and multiline input", () => {
  const a = parseAlignment(">ref\nAC\n>hit description\nqqA\nCtt", "a3m");
  assert.equal(a.columnToResidue(1, 1), 3);
  assert.deepEqual(a.residueToLocal(1, 1), { kind: "insertion", afterMatchColumn: 0, offset: 1 });
  assert.deepEqual(a.residueToLocal(1, 6), { kind: "insertion", afterMatchColumn: 2, offset: 2 });
});
test("aligned FASTA lowercase is a match, not an insertion", () => {
  const a = parseAlignment(">a\nAcD\n>b\nAC-", "fasta");
  assert.equal(a.at(0, 2), "C");
  assert.equal(a.width, 3);
  assert.deepEqual(a.rows[0].insertions, []);
});
test("reject malformed, duplicate and unequal records", () => {
  for (const text of ["", "AC", ">\nAC", ">a\nAC\n>a\nAC", ">a\nAC\n>b\nA", ">a\nA.", ">a\nA*", ">a\n"]) {
    assert.throws(() => parseAlignment(text, "fasta"));
  }
  assert.throws(() => parseAlignment(">a\nac", "a3m"));
});
test("coverage and entropy use explicit denominators", () => {
  const a = parseAlignment(">a\nA\n>b\nA\n>c\nG\n>d\n-\n>e\nX", "fasta");
  const s = columnStatistics(a, 1);
  assert.deepEqual(s.counts, { A: 2, G: 1 });
  assert.equal(s.validCoverage, 0.6);
  assert.equal(s.nonGapCoverage, 0.8);
  assert.ok(Math.abs(s.entropy - 0.9182958340544896) < 1e-12);
  assert.equal(s.consensus, "A");
});
test("no valid residues is missing entropy, not perfect conservation", () => {
  const a = parseAlignment(">a\nX\n>b\n-", "fasta");
  assert.equal(columnStatistics(a, 1).entropy, null);
  assert.equal(columnStatistics(a, 1).consensus, null);
  assert.equal(insertionStatistics(a, 0).meanLength, null);
});
test("round trips across gaps and insertion boundaries", () => {
  const a = parseAlignment(">a\nA--CD\n>b\nqAxx-GCDtt", "a3m");
  for (let row = 0; row < a.rows.length; row++) {
    for (let col = 1; col <= a.width; col++) {
      const pos = a.columnToResidue(row, col);
      if (pos !== null) assert.deepEqual(a.residueToLocal(row, pos), { kind: "match", column: col });
    }
  }
});

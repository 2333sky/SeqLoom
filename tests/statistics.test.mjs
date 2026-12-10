import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LOG2_20,
  allInsertionStatistics,
  columnStatistics,
  insertionStatistics,
  parseAlignment,
  rowPairwiseStatistics,
} from "../src/index.ts";

test("SL-AC03: Hand-calculated frequencies, entropy, information, and denominators", () => {
  const model = parseAlignment(">a\nA\n>b\nA\n>c\nG\n>d\n-\n>e\nX\n>f\n*", { format: "fasta" });
  const s = columnStatistics(model, 1);

  assert.deepEqual(s.counts, { A: 2, G: 1 });
  assert.equal(s.valid, 3);
  assert.equal(s.gaps, 1);
  assert.equal(s.nonStandard, 1);
  assert.equal(s.stops, 1);
  assert.equal(s.total, 6);
  assert.ok(Math.abs(s.validFraction - 3 / 6) < 1e-12);
  // nonGapCoverage = (valid + nonStandard) / total = 4/6 (stop excluded)
  assert.ok(Math.abs(s.nonGapCoverage - 4 / 6) < 1e-12);
  assert.ok(Math.abs(s.gapFraction - 1 / 6) < 1e-12);
  assert.ok(Math.abs(s.nonStandardFraction - 1 / 6) < 1e-12);
  assert.ok(Math.abs(s.stopFraction - 1 / 6) < 1e-12);

  const expectedH = -(2 / 3) * Math.log2(2 / 3) - (1 / 3) * Math.log2(1 / 3);
  const expectedR = LOG2_20 - expectedH;
  assert.ok(Math.abs((s.entropy ?? 0) - expectedH) < 1e-12);
  assert.ok(Math.abs((s.information ?? 0) - expectedR) < 1e-12);
  assert.ok(Math.abs(s.occupancyInformation - 0.5 * expectedR) < 1e-12);
  assert.equal(s.consensus, "A");
  assert.deepEqual(s.ties, ["A"]);
});

test("SL-AC03: 99.9% gap column does NOT produce a giant 4.32-bit logo under default occupancy-weighted mode", () => {
  const lines = [">r0\nW"];
  for (let i = 1; i < 1000; i++) lines.push(`>r${i}\n-`);
  const model = parseAlignment(lines.join("\n"), { format: "fasta" });

  const occ = columnStatistics(model, 1, { logoMode: "occupancy-weighted" });
  const raw = columnStatistics(model, 1, { logoMode: "information-only" });

  assert.equal(occ.valid, 1);
  assert.equal(occ.validFraction, 0.001);
  assert.equal(occ.entropy, 0);
  assert.ok(Math.abs((occ.information ?? 0) - LOG2_20) < 1e-12);
  assert.ok(Math.abs(occ.logo[0].height - 0.001 * LOG2_20) < 1e-12);
  assert.ok(occ.logo[0].height < 0.01); // tiny occupancy-weighted height!
  assert.ok(Math.abs(raw.logo[0].height - LOG2_20) < 1e-12); // raw mode explicitly available
});

test("SL-AC03: Zero valid residues column reports null entropy and zero conservation (never full conservation)", () => {
  const model = parseAlignment(">a\nX\n>b\n-\n>c\n*", { format: "fasta" });
  const s = columnStatistics(model, 1);
  assert.equal(s.valid, 0);
  assert.equal(s.entropy, null);
  assert.equal(s.information, null);
  assert.equal(s.occupancyInformation, 0);
  assert.equal(s.conservation, 0);
  assert.equal(s.consensus, null);
  assert.deepEqual(s.logo, []);
});

test("SL-AC03: Pairwise identity & coverage and A3M vs non-A3M insertion statistics", () => {
  const a3m = [
    ">ref",
    "ACDE-F",
    ">half_match",
    "AC--GF",
    ">no_overlap",
    "----W-",
  ].join("\n");
  const model = parseAlignment(a3m, { format: "a3m" });

  // ref has 5 non-gap match cols (1,2,3,4,6). half_match matches at cols 1(A), 2(C), 6(F) -> 3/3 shared valid = 1.0 identity; 3/5 = 0.6 coverage
  const p1 = rowPairwiseStatistics(model, 0, 1);
  assert.equal(p1.identity, 1);
  assert.equal(p1.sharedValidPairs, 3);
  assert.equal(p1.coverage, 3 / 5);

  // no_overlap has W only where ref has '-' -> 0 shared valid pairs => identity null, coverage 0
  const p2 = rowPairwiseStatistics(model, 0, 2);
  assert.equal(p2.identity, null);
  assert.equal(p2.coverage, 0);

  // Insertion stats on FASTA report unavailable
  const fasta = parseAlignment(">a\nACD\n>b\nAC-", { format: "fasta" });
  const nonA3mIns = insertionStatistics(fasta, 1);
  assert.equal(nonA3mIns.available, false);
  assert.equal(nonA3mIns.reason, "format-has-no-insertions");
  assert.equal(nonA3mIns.frequency, null);

  // Insertion stats on A3M
  const withIns = parseAlignment(">a\nACD\n>b\nAxxCD\n>c\nAyyyyCD", { format: "a3m" });
  const allIns = allInsertionStatistics(withIns);
  assert.equal(allIns[1].available, true);
  assert.equal(allIns[1].affected, 2);
  assert.ok(Math.abs((allIns[1].frequency ?? 0) - 2 / 3) < 1e-12);
  assert.equal(allIns[1].meanLength, 3); // (2 + 4) / 2
  assert.equal(allIns[1].maxLength, 4);
  assert.deepEqual(insertionStatistics(withIns, 1), allIns[1]);
});

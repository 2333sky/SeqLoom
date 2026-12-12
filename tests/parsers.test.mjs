import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import {
  SLAB_ROWS,
  SeqLoomError,
  parseAlignment,
  parseAlignmentAsync,
  parseAlignmentStream,
} from "../src/index.ts";

test("SL-AC01: A3M parses insertions (leading, middle, trailing, multiline) and dots with diagnostics", () => {
  const input = [
    "\uFEFF>WT wild type",
    "ACDEFG",
    ">hit1",
    "qqACgg",
    "g.DEFGtt",
    ">gap_and_special",
    "AC-UX*",
  ].join("\r\n");

  const model = parseAlignment(input, { format: "a3m" });
  assert.equal(model.source.format, "a3m");
  assert.equal(model.rowCount, 3);
  assert.equal(model.width, 6);
  assert.equal(model.rows[0].id, "r0");
  assert.equal(model.rows[0].name, "WT");
  assert.equal(model.rows[0].description, "WT wild type");
  assert.equal(model.rows[1].residueLength, 6 + 2 + 3 + 2);
  // Stop '*' does not count as biological residue, while U and X do
  assert.equal(model.rows[2].residueLength, 4);

  // Multiline insertion 'gg\ng' merged cleanly at boundary 2
  assert.deepEqual(model.getRowInsertions(1), [
    { afterMatchColumn: 0, sequence: "qq" },
    { afterMatchColumn: 2, sequence: "ggg" },
    { afterMatchColumn: 6, sequence: "tt" },
  ]);
  assert.equal(model.getInsertionAt(1, 2), "ggg");
  assert.equal(model.getInsertionAt(1, 3), null);
  assert.equal(model.getRowSequence(1), "qqACgggDEFGtt");
  assert.equal(model.getRowSequence(2), "ACUX");

  // Dot in A3M was ignored with a warning diagnostic
  assert.ok(model.diagnostics.some((d) => d.code === "A3M_DOTS_IGNORED"));
});

test("SL-AC01: ColabFold multimer header and MMseqs2 null-byte multi-block A3M", () => {
  const block0 = "#3,3\t1,1\n>101\t102\nACDEFG\n>hitA\nACaaDEFG";
  const block1 = ">second_query\nMKLP\n>second_hit\nMK-P";
  const combined = `${block0}\0${block1}\0`;

  const m0 = parseAlignment(combined, { format: "auto" });
  assert.equal(m0.source.format, "a3m");
  assert.deepEqual(m0.source.chainLengths, [3, 3]);
  assert.equal(m0.source.blockCount, 2);
  assert.equal(m0.width, 6);
  assert.equal(m0.rowCount, 2);
  assert.ok(m0.diagnostics.some((d) => d.code === "COLABFOLD_MULTIMER_HEADER"));
  assert.ok(m0.diagnostics.some((d) => d.code === "MULTI_BLOCK_A3M"));

  const m1 = parseAlignment(combined, { format: "a3m", blockIndex: 1 });
  assert.equal(m1.width, 4);
  assert.equal(m1.rows[0].name, "second_query");
});

test("SL-AC01: Aligned FASTA treats lowercase as match, and auto-detect rejects ambiguous mixed case", () => {
  const mixed = ">a\nAcD\n>b\nAC-";
  assert.throws(
    () => parseAlignment(mixed, { format: "auto" }),
    (err) => err instanceof SeqLoomError && err.code === "FORMAT_AMBIGUOUS",
  );

  const fasta = parseAlignment(mixed, { format: "fasta" });
  assert.equal(fasta.source.format, "fasta");
  assert.equal(fasta.width, 3);
  assert.equal(fasta.at(0, 2), "C");
  assert.equal(fasta.totalInsertions, 0);

  // Pure uppercase FASTA auto-detects cleanly
  const upper = parseAlignment(">a\nACD\n>b\nAC-", { format: "auto" });
  assert.equal(upper.source.format, "fasta");
});

test("SL-AC01: Clustal / MUSCLE interleaved blocks with consensus and residue counters", () => {
  const clustal = [
    "CLUSTAL W (1.83) multiple sequence alignment",
    "",
    "seqA      ACDE-F 5",
    "seqB      ACDEGF 6",
    "          **** *",
    "",
    "seqA      GHIK 9",
    "seqB      GH-K 9",
    "          ** *",
    "",
  ].join("\n");

  const model = parseAlignment(clustal, { format: "auto" });
  assert.equal(model.source.format, "clustal");
  assert.equal(model.rowCount, 2);
  assert.equal(model.width, 10);
  assert.equal(model.at(0, 5), "-");
  assert.equal(model.at(1, 5), "G");
  assert.equal(model.getRowSequence(0), "ACDEFGHIK");
  assert.equal(model.getRowSequence(1), "ACDEGFGHK");

  // Misaligned block order fails
  const badClustal = "CLUSTAL\n\nseqA AC\nseqB AC\n\nseqB DE\nseqA DE\n";
  assert.throws(
    () => parseAlignment(badClustal, { format: "clustal" }),
    (err) => err instanceof SeqLoomError && err.code === "PARSE_ERROR",
  );
});

test("SL-AC01: Stockholm 1.0 interleaved sequences and #=GC SS_cons / #=GR SS extraction", () => {
  const sto = [
    "# STOCKHOLM 1.0",
    "#=GF ID TestFam",
    "seq1          AC..DE",
    "seq2          ACFGDE",
    "#=GR seq1 SS  HH..EE",
    "#=GC SS_cons  HH..EE",
    "",
    "seq1          GHIK",
    "seq2          GH-K",
    "#=GR seq1 SS  EE.H",
    "#=GC SS_cons  EE.H",
    "//",
  ].join("\n");

  const model = parseAlignment(sto, { format: "auto" });
  assert.equal(model.source.format, "stockholm");
  assert.equal(model.rowCount, 2);
  assert.equal(model.width, 10);
  assert.equal(model.at(0, 3), "-"); // '.' normalized to gap
  assert.equal(model.at(1, 9), "-");
  assert.equal(model.embeddedTracks.length, 2);

  const ssCons = model.embeddedTracks.find((t) => t.id === "stockholm:SS_cons");
  assert.ok(ssCons && ssCons.data.kind === "interval");
  assert.deepEqual(
    ssCons.data.spans.map((s) => ({ start: s.start, end: s.end, category: s.category })),
    [
      { start: 1, end: 2, category: "H" },
      { start: 5, end: 8, category: "E" },
      { start: 10, end: 10, category: "H" },
    ],
  );
});

test("SL-AC01: Streaming gzip decompression across tiny chunks, SHA-256, and AbortSignal", async () => {
  const a3m = ">WT\nACDEFG\n>hit\nACgggDEFG\n";
  const gz = new Uint8Array(gzipSync(Buffer.from(a3m, "utf8")));

  // Feed 3 bytes at a time to test arbitrary chunk boundaries
  async function* chunked3(bytes) {
    for (let i = 0; i < bytes.length; i += 3) {
      yield bytes.subarray(i, Math.min(i + 3, bytes.length));
    }
  }

  const streamed = await parseAlignmentStream(chunked3(gz), {
    format: "a3m",
    computeSha256: true,
  });
  assert.equal(streamed.rowCount, 2);
  assert.equal(streamed.width, 6);
  assert.equal(streamed.getInsertionAt(1, 2), "ggg");
  assert.match(streamed.source.sha256 ?? "", /^[0-9a-f]{64}$/);

  // Synchronous parser clearly rejects raw gzip
  assert.throws(
    () => parseAlignment(gz, { format: "a3m" }),
    (err) => err instanceof SeqLoomError && err.code === "INVALID_ARGUMENT",
  );

  // AbortSignal cancels cleanly
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => parseAlignmentAsync(gz, { format: "a3m", signal: controller.signal }),
    (err) => err instanceof SeqLoomError && err.code === "CANCELLED",
  );
});

test("SL-AC01: Duplicate names policy, malformed inputs, limits, and multi-slab (>1024 rows)", () => {
  const dup = ">dup\nACDE\n>dup\nAC-E";
  const allowed = parseAlignment(dup, { format: "fasta" });
  assert.equal(allowed.rowCount, 2);
  assert.equal(allowed.rows[0].id, "r0");
  assert.equal(allowed.rows[1].id, "r1");
  assert.deepEqual(allowed.resolveRow("dup"), { status: "ambiguous", candidates: [0, 1] });
  assert.ok(allowed.diagnostics.some((d) => d.code === "DUPLICATE_SEQUENCE_NAMES"));

  assert.throws(
    () => parseAlignment(dup, { format: "fasta", duplicateNames: "reject" }),
    (err) => err instanceof SeqLoomError && err.code === "PARSE_ERROR",
  );

  // Malformed inputs rejected
  for (const bad of ["", "ACDE", ">\nACDE", ">a\nAC\n>b\nA", ">a\nA1C", ">a\n"]) {
    assert.throws(() => parseAlignment(bad, { format: "fasta" }));
  }
  assert.throws(() => parseAlignment(">a\nac", { format: "a3m" }));

  // Limit enforcement
  assert.throws(
    () => parseAlignment(">a\nACDEFG\n>b\nACDEFG", { format: "fasta", limits: { maxCells: 10 } }),
    (err) => err instanceof SeqLoomError && err.code === "LIMIT_EXCEEDED",
  );

  // Multi-slab verification (> 2 full slabs = 2100 rows)
  const lines = [];
  for (let i = 0; i < SLAB_ROWS * 2 + 52; i++) {
    lines.push(`>seq_${i}\nACDE`);
  }
  const big = parseAlignment(lines.join("\n"), { format: "fasta" });
  assert.equal(big.rowCount, SLAB_ROWS * 2 + 52);
  assert.equal(big.slabCount, 3);
  assert.equal(big.at(0, 1), "A");
  assert.equal(big.at(SLAB_ROWS, 2), "C");
  assert.equal(big.at(SLAB_ROWS * 2 + 51, 4), "E");
});


// A reader-only facade forces the fallback used by browsers without
// ReadableStream.prototype[Symbol.asyncIterator], while retaining real
// Web Streams reader semantics (including errors after releaseLock()).
function readerOnly(stream) {
  return { getReader: () => stream.getReader() };
}

test("Reader-only streams reach EOF without cancelling a released reader", async () => {
  for (const format of ["a3m", "fasta", "auto"]) {
    let cancelCalls = 0;
    const input = format === "a3m"
      ? ">query\nACDE\n>hit\nACggDE\n"
      : ">query\nACDE\n>hit\nAC-E\n";
    const bytes = new TextEncoder().encode(input);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 5));
        controller.enqueue(bytes.subarray(5));
        controller.close();
      },
      cancel() { cancelCalls++; },
    });

    const model = await parseAlignmentStream(readerOnly(stream), { format });
    assert.equal(model.rowCount, 2);
    assert.equal(model.width, 4);
    if (format === "a3m") assert.equal(model.getInsertionAt(1, 2), "gg");
    assert.equal(cancelCalls, 0);
    assert.equal(stream.locked, false);
  }
});

test("Reader-only streams preserve a read error and release the lock", async () => {
  const failure = new Error("source read failed");
  const stream = new ReadableStream({
    start(controller) { controller.error(failure); },
  });
  await assert.rejects(
    () => parseAlignmentStream(readerOnly(stream), { format: "a3m" }),
    (error) => error === failure,
  );
  assert.equal(stream.locked, false);
});

test("Aborting a pending reader-only stream cancels and releases it once", async () => {
  let cancelCalls = 0;
  const stream = new ReadableStream({
    cancel() { cancelCalls++; },
  });
  const controller = new AbortController();
  const parsing = parseAlignmentStream(readerOnly(stream), {
    format: "a3m",
    signal: controller.signal,
  });
  setImmediate(() => controller.abort());
  await assert.rejects(
    parsing,
    (error) => error instanceof SeqLoomError && error.code === "CANCELLED",
  );
  // The abort path deliberately performs source cleanup asynchronously.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelCalls, 1);
  assert.equal(stream.locked, false);
});

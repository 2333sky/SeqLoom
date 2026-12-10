import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import {
  SeqLoomError,
  allInsertionStatistics,
  columnStatistics,
  parseAlignment,
} from "../src/index.ts";
import {
  AlignmentWorkerClient,
  bindWorkerScope,
  computeCompactColumnSummary,
  computeMinimapBitmap,
  computeReferenceStatsChunked,
} from "../src/worker/index.ts";

/** Creates a paired async MessagePortLike channel that records Transferables. */
function createPairedPorts(delayMs = 0) {
  const listenersA = { message: new Set(), error: new Set() };
  const listenersB = { message: new Set(), error: new Set() };
  const transferredFromB = [];
  let terminated = false;

  const portA = {
    postMessage(data) {
      if (terminated) return;
      setTimeout(() => {
        if (terminated) return;
        for (const fn of listenersB.message) fn({ data });
      }, delayMs);
    },
    addEventListener(type, fn) {
      listenersA[type]?.add(fn);
    },
    removeEventListener(type, fn) {
      listenersA[type]?.delete(fn);
    },
    terminate() {
      terminated = true;
      listenersA.message.clear();
      listenersB.message.clear();
    },
  };

  const portB = {
    postMessage(data, transfer) {
      if (terminated) return;
      if (transfer) transferredFromB.push(transfer.length);
      setTimeout(() => {
        if (terminated) return;
        for (const fn of listenersA.message) fn({ data });
      }, delayMs);
    },
    addEventListener(type, fn) {
      listenersB[type]?.add(fn);
    },
    removeEventListener(type, fn) {
      listenersB[type]?.delete(fn);
    },
  };

  return { portA, portB, transferredFromB, isTerminated: () => terminated };
}

test("SL-AC06: Worker parses gzipped A3M, computes summary/minimap/ref0, and transfers buffers zero-copy", async () => {
  const { portA, portB, transferredFromB, isTerminated } = createPairedPorts(1);
  const unbind = bindWorkerScope(portB);
  const client = new AlignmentWorkerClient(portA);

  try {
    const a3m = ">WT\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n";
    const gz = new Uint8Array(gzipSync(Buffer.from(a3m, "utf8")));

    const res = await client.load(gz, {
      format: "a3m",
      minimap: { width: 6, height: 3 },
    });

    assert.equal(res.generation, 1);
    assert.equal(res.model.rowCount, 3);
    assert.equal(res.model.width, 6);
    assert.equal(res.model.getInsertionAt(1, 2), "ggg");
    assert.ok(res.summary !== null);
    assert.equal(res.summary.width, 6);
    assert.ok(res.summary.insertionFrequency !== null);
    assert.ok(Math.abs(res.summary.insertionFrequency[2] - 1 / 3) < 1e-6);
    assert.ok(res.minimap !== null);
    assert.equal(res.minimap.rgba.byteLength, 6 * 3 * 4);
    assert.ok(res.refZeroStats !== null);
    assert.equal(res.refZeroStats.identity[0], 1);
    assert.equal(res.refZeroStats.identity[1], 1);

    // 1 slab + 4 CSR + 5 summary + 1 minimap + 2 refZeroStats = 13 transferred ArrayBuffers
    assert.equal(transferredFromB.length, 1);
    assert.ok(transferredFromB[0] >= 12);
  } finally {
    client.dispose();
    client.dispose(); // idempotent
    unbind();
    assert.equal(client.isDisposed, true);
    assert.equal(isTerminated(), true);
  }
});

test("SL-AC06: Superseded load is cancelled and late Worker responses cannot overwrite newer generation", async () => {
  const { portA, portB } = createPairedPorts(15);
  const unbind = bindWorkerScope(portB);
  const client = new AlignmentWorkerClient(portA);

  try {
    const p1 = client.load(">old\nAAAA\n>old2\nAAAA", { format: "fasta" });
    const p2 = client.load(">new\nWWWWWW\n>new2\nWWWWWW", { format: "fasta" });

    await assert.rejects(
      () => p1,
      (err) => err instanceof SeqLoomError && err.code === "CANCELLED",
    );

    const res2 = await p2;
    assert.equal(res2.generation, 2);
    assert.equal(res2.model.width, 6);
    assert.equal(res2.model.rows[0].name, "new");
    assert.equal(client.currentGeneration, 2);
  } finally {
    client.dispose();
    unbind();
  }
});

test("SL-AC06: Compact column summary matches exact statistics & chunked reference stats supports AbortSignal", async () => {
  const a3m = ">r0\nACDE-F\n>r1\nACggDEGF\n>r2\nAC--XF\n";
  const model = parseAlignment(a3m, { format: "a3m" });
  const summary = computeCompactColumnSummary(model);
  const allIns = allInsertionStatistics(model);

  for (let c = 1; c <= model.width; c++) {
    const exact = columnStatistics(model, c);
    assert.ok(Math.abs(summary.conservation[c - 1] - exact.conservation) < 1e-6);
    assert.ok(Math.abs(summary.nonGapCoverage[c - 1] - exact.nonGapCoverage) < 1e-6);
    assert.ok(Math.abs(summary.validFraction[c - 1] - exact.validFraction) < 1e-6);
  }
  assert.ok(summary.insertionFrequency !== null);
  for (let b = 0; b <= model.width; b++) {
    assert.ok(Math.abs(summary.insertionFrequency[b] - (allIns[b].frequency ?? 0)) < 1e-6);
  }

  const minimap = computeMinimapBitmap(model, null, 12, 6, "clustal");
  assert.equal(minimap.width, 6); // clamped to model.width
  assert.equal(minimap.height, 3); // clamped to model.rowCount
  assert.equal(minimap.rgba.length, 6 * 3 * 4);

  // Chunked reference stats with progress
  let progressCalls = 0;
  const refStats = await computeReferenceStatsChunked(model, 0, {
    chunkRows: 1,
    onProgress: () => {
      progressCalls++;
    },
  });
  assert.equal(progressCalls, 3);
  assert.equal(refStats.identity[0], 1);
  assert.equal(refStats.identity[1], 1);
  // r0 non-gap cols are 1,2,3,4,6 (5 total); r2 ('AC--XF') covers cols 1,2,6 => 3/5
  assert.ok(Math.abs(refStats.coverage[2] - 3 / 5) < 1e-6);

  // Cancellation mid-run
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    () => computeReferenceStatsChunked(model, 0, { signal: ctrl.signal }),
    (err) => err instanceof SeqLoomError && err.code === "CANCELLED",
  );
});

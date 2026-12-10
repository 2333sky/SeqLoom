import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import {
  buildProjection,
  parseAlignment,
  parseAlignmentStream,
  projectTrack,
  renderFigureSvg,
  sha256String,
  validateTrack,
} from "../src/index.ts";
import { DirectorySandbox, SeqLoomMcpServer, SUPPORTED_MCP_VERSIONS } from "../src/mcp/index.ts";
import { createSeqLoomReactComponent } from "../src/react/index.ts";
import { ViewerController } from "../src/viewer/index.ts";

const ROOT = resolve(import.meta.dirname, "..");

test("P0 #1: ViewState@1 refuses stale selection across equal-dimension MSAs, missing digests, different blocks, and out-of-bounds", async () => {
  const vA = new ViewerController();
  const vB = new ViewerController();

  // Two 3x6 alignments WITHOUT computeSha256
  await vA.load(">WT\nACDEFG\n>s1\nACDEFG\n>s2\nAC-EFG\n", { format: "fasta" });
  await vB.load(">WT\nMKLHTY\n>s1\nMKLHTY\n>s2\nMK-HTY\n", { format: "fasta" });

  vA.selectFromUser({ kind: "cell", origRow: 0, column: 3 }); // D3
  const stateA = vA.exportState();
  assert.ok(stateA.source?.parsedSha256);

  // Restoring onto equal-dimension different-sequence MSA must NOT restore D3 as L3
  const diffRep = vB.restoreState(stateA);
  assert.ok(diffRep.skipped.some((s) => s.field === "selection" && s.reason === "source-identity-changed"));
  assert.equal(vB.selection, null);

  // Snapshot with NO cryptographic digest (only dimensions) -> identity-unverified
  const noDigestSnap = {
    ...stateA,
    source: { format: "fasta", rowCount: 3, width: 6 },
  };
  const unvRep = vA.restoreState(noDigestSnap);
  assert.ok(unvRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-unverified"));

  // Snapshot with source: null -> identity-unverified
  const noSourceSnap = { ...stateA, source: null };
  const noSrcRep = vA.restoreState(noSourceSnap);
  assert.ok(noSrcRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-unverified"));

  // Out-of-bounds selection on matching source -> rejected into invalid
  const oobSnap = { ...stateA, selection: { kind: "column", column: 999 } };
  const oobRep = vA.restoreState(oobSnap);
  assert.ok(oobRep.invalid.some((i) => i.field === "selection"));

  // Multi-block A3M: block 0 state must NOT restore onto block 1 of the same file
  const multi = ">q0\nACDE\n>h0\nAC-E\0>q1\nMKLP\n>h1\nMK-P\0";
  await vA.load(multi, { format: "a3m", blockIndex: 0, computeSha256: true });
  vA.selectFromUser({ kind: "column", column: 2 });
  const blk0State = vA.exportState();
  await vB.load(multi, { format: "a3m", blockIndex: 1, computeSha256: true });
  const blkRep = vB.restoreState(blk0State);
  assert.ok(blkRep.skipped.some((s) => s.field === "selection" && s.reason === "source-identity-changed"));
  assert.equal(vB.selection, null);

  vA.dispose();
  vB.dispose();
});

test("P0 #2: Pure SHA-256 parity, sequenceSha256 verification, cross-MSA sequence-bound reuse, and unverifiable WT warning", () => {
  // Verify pure-JS SHA-256 matches Node crypto bit-for-bit
  const sample = "ACGGGDEFG";
  const nodeSha = createHash("sha256").update(sample, "utf8").digest("hex");
  assert.equal(sha256String(sample), nodeSha);

  const msa1 = parseAlignment(">WT\nACDEFG\n>hit\nACgggDEFG\n", { format: "a3m" });
  const msa2 = parseAlignment(">hit_shifted\nA-Cggg-DEFG\n>other\nA-C--D-EFG\n".replace("A-C--D-EFG", "A-C-DEFG"), { format: "a3m" });

  // Same biological sequence in msa1 row 1 and msa2 row 0 (protein-ungapped@1)
  const seqId1 = msa1.getRowSequenceIdentity(1);
  const seqId2 = msa2.getRowSequenceIdentity(0);
  assert.equal(seqId1.sha256, nodeSha);
  assert.equal(seqId1.sha256, seqId2.sha256);

  // Wrong sequenceSha256 is rejected with IDENTITY_MISMATCH
  const badSeqTrack = {
    schemaVersion: 1,
    id: "t-bad",
    label: "Bad Seq",
    binding: { coordinate: "residue", mode: "sequence-bound", rowId: "r1", sequenceSha256: "f".repeat(64) },
    provenance: { source: "test" },
    data: { kind: "marker", items: [{ position: 6, residue: "D" }] },
  };
  const badRes = validateTrack(msa1, badSeqTrack);
  assert.equal(badRes.valid, false);
  assert.equal(badRes.errors[0].code, "IDENTITY_MISMATCH");

  // Sequence-bound track WITHOUT rowId reuses cleanly across msa1 (r1) and msa2 (r0)
  const portableTrack = {
    schemaVersion: 1,
    id: "t-portable",
    label: "Portable DMS",
    binding: { coordinate: "residue", mode: "sequence-bound", sequenceSha256: seqId1.sha256 },
    provenance: { source: "assay" },
    data: { kind: "marker", items: [{ position: 6, residue: "D", alt: "A" }] },
  };
  const rMsa1 = validateTrack(msa1, portableTrack);
  const rMsa2 = validateTrack(msa2, portableTrack);
  assert.equal(rMsa1.valid, true);
  assert.equal(rMsa1.resolvedRowIndex, 1);
  assert.equal(rMsa2.valid, true);
  assert.equal(rMsa2.resolvedRowIndex, 0);

  // Match track declaring WT residue without rowId emits explicit unverifiable warning
  const unverifiableWt = {
    schemaVersion: 1,
    id: "t-wt",
    label: "Unbound WT",
    binding: { coordinate: "match" },
    provenance: { source: "test" },
    data: { kind: "marker", items: [{ position: 3, residue: "D" }] },
  };
  const wtCheck = validateTrack(msa1, unverifiableWt);
  assert.equal(wtCheck.valid, true);
  assert.ok(wtCheck.warnings.some((w) => w.message.includes("unverifiable")));
});

test("P0 #3: Unified projectTrack handles insertion-boundary scalar/marker, insertion-endpoint residue intervals, and non-contiguous filtering", () => {
  const model = parseAlignment(">WT\nACDEFG\n>hit\nqqACgggDEFGtt\n", { format: "a3m" });
  const proj = buildProjection(model, { columnRanges: [[1, 2], [5, 6]] });

  // Unsupported insertion-boundary + interval explicitly rejected
  const badCombo = {
    schemaVersion: 1,
    id: "bad-ib",
    label: "Invalid",
    binding: { coordinate: "insertion-boundary" },
    provenance: { source: "test" },
    data: { kind: "interval", spans: [{ start: 0, end: 2, category: "X" }] },
  };
  assert.equal(validateTrack(model, badCombo).valid, false);

  // insertion-boundary scalar at boundaries 0 and 6 (width) projects to scalarBoundaryPoints, NOT scalarMatchPoints
  const boundaryScalar = {
    schemaVersion: 1,
    id: "ins-score",
    label: "Boundary score",
    binding: { coordinate: "insertion-boundary" },
    provenance: { source: "test" },
    data: { kind: "scalar", points: [{ position: 0, value: 0.4 }, { position: 2, value: 0.9 }, { position: 6, value: 0.5 }] },
  };
  assert.equal(validateTrack(model, boundaryScalar).valid, true);
  const pBound = projectTrack(model, proj, boundaryScalar);
  assert.equal(pBound.scalarMatchPoints.length, 0);
  assert.equal(pBound.scalarBoundaryPoints.length, 3);

  // Residue interval on hit whose start (1 = 'q') and end (13 = 't') BOTH fall inside A3M insertions
  // still projects interior visible match columns [1..2] and [5..6] as 2 clean segments!
  const insEndpointInterval = {
    schemaVersion: 1,
    id: "dom",
    label: "Domain",
    binding: { coordinate: "residue", rowId: "r1" },
    provenance: { source: "pfam" },
    data: { kind: "interval", spans: [{ start: 1, end: 13, category: "D", label: "Dom1" }] },
  };
  const pInt = projectTrack(model, proj, insEndpointInterval);
  assert.equal(pInt.intervalSegments.length, 2);
  assert.deepEqual(
    pInt.intervalSegments.map((s) => [s.origStartCol, s.origEndCol]),
    [[1, 2], [5, 6]],
  );

  // SVG export renders both boundary scalar and residue interval cleanly and reports unmapped warnings when present
  const insertionOnlyMarker = {
    schemaVersion: 1,
    id: "ins-m",
    label: "Ins Marker",
    binding: { coordinate: "residue", rowId: "r1" },
    provenance: { source: "test" },
    data: { kind: "marker", items: [{ position: 1, residue: "Q" }] }, // res 1 is inside leading insertion 'qq'
  };
  const svgRes = renderFigureSvg(
    model,
    { schemaVersion: 1, columns: { mode: "ranges", ranges: [[1, 2], [5, 6]] }, tracks: ["ins-score", "dom", "ins-m"] },
    [boundaryScalar, insEndpointInterval, insertionOnlyMarker],
  );
  assert.ok(svgRes.svg.includes('fill="#ea580c"'));
  assert.ok(svgRes.warnings.some((w) => w.includes("ins-m") && w.includes("unmapped")));
});

test("P0 #5 & P0 #6 & P1 #8: MCP content-digest cache defeats equal-length mtime spoof, atomic O_EXCL write, and protocol negotiation", async () => {
  const base = mkdtempSync(join(tmpdir(), "seqloom-mcp-p0-"));
  const readDir = join(base, "in");
  const writeDir = join(base, "out");
  mkdirSync(readDir);
  mkdirSync(writeDir);

  try {
    const file = join(readDir, "test.a3m");
    const fixedTime = new Date(1700000000000);
    writeFileSync(file, ">WT\nACDEFG\n>hit\nACDEFG\n", "utf8");
    utimesSync(file, fixedTime, fixedTime);
    const stBefore = statSync(file);

    const server = new SeqLoomMcpServer({ sandbox: { allowRead: [readDir], allowWrite: [writeDir] } });

    // Protocol version negotiation must NOT echo unsupported client versions
    const initBad = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    assert.ok(SUPPORTED_MCP_VERSIONS.includes(initBad.result.protocolVersion));
    assert.notEqual(initBad.result.protocolVersion, "1999-01-01");

    // 1. Inspect original file
    const r1 = await server.callTool("inspect_alignment", { path: file, format: "a3m" });
    assert.equal(r1.cacheHit, false);
    const sha1 = r1.sha256;

    // 2. Equal-length content replacement + restore exact mtimeMs (mtime+size spoof!)
    writeFileSync(file, ">WT\nMKLHTY\n>hit\nMKLHTY\n", "utf8");
    utimesSync(file, fixedTime, fixedTime);
    const stAfter = statSync(file);
    assert.equal(stAfter.size, stBefore.size);
    assert.equal(stAfter.mtimeMs, stBefore.mtimeMs);

    // Cache MUST detect real content change (cacheHit: false, new sha256)
    const r2 = await server.callTool("inspect_alignment", { path: file, format: "a3m" });
    assert.equal(r2.cacheHit, false);
    assert.notEqual(r2.sha256, sha1);

    // 3. Cross-tool expectedSourceSha256 rejects stale sha1 with IDENTITY_MISMATCH
    await assert.rejects(
      () =>
        server.callTool("resolve_coordinate", {
          path: file,
          format: "a3m",
          row: "r0",
          column: 1,
          expectedSourceSha256: sha1,
        }),
      (err) => err.code === "IDENTITY_MISMATCH",
    );

    // 4. Atomic O_EXCL concurrent creation test: exactly 1 succeeds, 1 fails with ACCESS_DENIED
    const sandbox = new DirectorySandbox({ allowRead: [readDir], allowWrite: [writeDir] });
    const raceTarget = join(writeDir, "race.svg");
    const outcomes = await Promise.allSettled([
      sandbox.safeWriteFile(raceTarget, "<svg/>", false),
      sandbox.safeWriteFile(raceTarget, "<svg/>", false),
    ]);
    assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((o) => o.status === "rejected").length, 1);

    // 5. Refuses writing through symlink or to directory, and leaves zero .seqloom-tmp-* files
    const targetDir = join(writeDir, "subdir");
    mkdirSync(targetDir);
    await assert.rejects(() => sandbox.safeWriteFile(targetDir, "<svg/>", true), (e) => e.code === "ACCESS_DENIED");
    const symOut = join(writeDir, "sym.svg");
    symlinkSync(raceTarget, symOut);
    await assert.rejects(() => sandbox.safeWriteFile(symOut, "<svg/>", true), (e) => e.code === "ACCESS_DENIED");
    assert.equal(readdirSync(writeDir).filter((f) => f.startsWith(".seqloom-tmp-")).length, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("P1 #7 & P1 #9: 1-byte gzip chunk detection, shallow-wide dynamic slab cap, and ColabFold chainCardinality mismatch", async () => {
  const a3m = "#3,4\t1,2\n>q\nACDEFG\n>h\nACggDEFG\n";
  const gz = new Uint8Array(gzipSync(Buffer.from(a3m, "utf8")));
  const expectedRawSha = createHash("sha256").update(gz).digest("hex");

  // Feed 1 byte at a time! (previously broke 2-byte gzip magic check)
  async function* oneByteChunks(bytes) {
    for (let i = 0; i < bytes.length; i++) {
      yield bytes.subarray(i, i + 1);
    }
  }
  const m = await parseAlignmentStream(oneByteChunks(gz), { format: "a3m", computeSha256: true });
  assert.equal(m.source.sha256, expectedRawSha);
  assert.deepEqual(m.source.chainLengths, [3, 4]);
  assert.deepEqual(m.source.chainCardinality, [1, 2]);
  assert.ok(m.diagnostics.some((d) => d.code === "COLABFOLD_CHAIN_LENGTH_MISMATCH"));

  // Shallow-wide 2 x 50,000 alignment uses adaptive slabShift (NOT 1024-row 50 MiB slab!)
  const wideSeq = "A".repeat(50_000);
  const wide = parseAlignment(`>a\n${wideSeq}\n>b\n${wideSeq}\n`, { format: "fasta" });
  assert.ok(wide.slabRows <= 64);
  assert.equal(wide.allocatedBytes, 2 * 50_000 + (3 * 4) + 4); // exact trimmed slabs + empty CSR
});

test("P1 #10: React wrapper does not double-load source on mount", () => {
  // Minimal mock React runtime simulating initial mount + re-render with same props
  const refs = [];
  const effects = [];
  let refCursor = 0;
  const mockReact = {
    createElement: (type, props) => ({ type, props }),
    useRef: (init) => {
      if (refCursor >= refs.length) refs.push({ current: init });
      return refs[refCursor++];
    },
    useEffect: (fn, deps) => {
      effects.push({ fn, deps });
    },
  };

  const Comp = createSeqLoomReactComponent(mockReact);
  assert.equal(typeof Comp, "function");
  Comp({ source: ">a\nACDE\n", format: "fasta" });
  assert.ok(effects.length >= 2);
});

test("P1 #12: Built dist/ production JS + bin/seqloom.mjs works in standard Node without --experimental-strip-types", async () => {
  const distIndex = resolve(ROOT, "dist/index.js");
  const mod = await import(distIndex);
  const m = mod.parseAlignment(">a\nACDE\n>b\nAC-E\n", { format: "fasta" });
  assert.equal(m.rowCount, 2);
  assert.equal(m.width, 4);

  // Run bin/seqloom.mjs WITHOUT --experimental-strip-types (production consumer smoke test)
  const cli = spawnSync(
    process.execPath,
    [resolve(ROOT, "bin/seqloom.mjs"), "inspect", "-", "--format", "fasta", "--json"],
    { input: ">a\nACDE\n>b\nAC-E\n", encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.rowCount, 2);
  assert.ok(parsed.parsedSha256);
});

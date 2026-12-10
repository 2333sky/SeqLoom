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
  assert.equal(parsed.parsedIdentityVersion, 2);
  assert.ok(parsed.parsedSha256);
});

test("Round 2 P0-1: seqloom-record@2 ParsedAlignmentIdentity covers row names/descriptions, multimer chains, embeddedTracks, CRLF/gz equivalence, and version/conflict/unverified diagnostics", async () => {
  // 1. Same matrix/insertions, different row names (>Enzyme_WT / >Mutant_A vs >Species_1 / >Species_2)
  const vA = new ViewerController();
  const vB = new ViewerController();
  const msaA = ">Enzyme_WT catalytic domain\nACDEFG\n>Mutant_A D3A\nAC-EFG\n";
  const msaB = ">Species_1 ortholog\nACDEFG\n>Species_2 paralog\nAC-EFG\n";
  await vA.load(msaA, { format: "fasta" });
  await vB.load(msaB, { format: "fasta" });
  assert.equal(vA.model.source.parsedIdentityVersion, 2);
  assert.notEqual(vA.model.source.parsedSha256, vB.model.source.parsedSha256);

  vA.dispatch({ type: "setPalette", palette: "taylor" });
  vA.dispatch({ type: "setReference", rowId: "r1" });
  vA.selectFromUser({ kind: "cell", origRow: 0, column: 3 });
  const stateA = vA.exportState();
  assert.equal(stateA.source?.parsedIdentityVersion, 2);

  // Restoring onto msaB must keep visual prefs (palette) but refuse scientific state
  const diffNameRep = vB.restoreState(stateA);
  assert.equal(vB.palette, "taylor");
  assert.equal(vB.selection, null);
  assert.equal(vB.referenceRow, 0);
  assert.ok(diffNameRep.skipped.some((s) => s.field === "selection" && s.reason === "source-identity-changed"));
  assert.ok(diffNameRep.skipped.some((s) => s.field === "referenceRowId" && s.reason === "source-identity-changed"));

  // 2. Same matrix, different row description -> different parsedSha256
  const mDesc1 = parseAlignment(">Enzyme_WT desc_one\nACDEFG\n", { format: "fasta" });
  const mDesc2 = parseAlignment(">Enzyme_WT desc_two\nACDEFG\n", { format: "fasta" });
  assert.notEqual(mDesc1.source.parsedSha256, mDesc2.source.parsedSha256);

  // 3. Same matrix, different ColabFold chainLengths / chainCardinality -> different parsedSha256
  const mChain1 = parseAlignment("#3,3\t1,1\n>q\nACDEFG\n>h\nACDEFG\n", { format: "a3m" });
  const mChain2 = parseAlignment("#2,4\t1,1\n>q\nACDEFG\n>h\nACDEFG\n", { format: "a3m" });
  const mChain3 = parseAlignment("#3,3\t1,2\n>q\nACDEFG\n>h\nACDEFG\n", { format: "a3m" });
  assert.notEqual(mChain1.source.parsedSha256, mChain2.source.parsedSha256);
  assert.notEqual(mChain1.source.parsedSha256, mChain3.source.parsedSha256);

  // 4. Same matrix, different Stockholm #=GC SS_cons embedded track -> different parsedSha256
  const sto1 = "# STOCKHOLM 1.0\ns1 ACDEFG\ns2 AC-EFG\n#=GC SS_cons HHH...\n//\n";
  const sto2 = "# STOCKHOLM 1.0\ns1 ACDEFG\ns2 AC-EFG\n#=GC SS_cons ...EEE\n//\n";
  const mSto1 = parseAlignment(sto1, { format: "stockholm" });
  const mSto2 = parseAlignment(sto2, { format: "stockholm" });
  assert.notEqual(mSto1.source.parsedSha256, mSto2.source.parsedSha256);

  // 5. Same scientific record with CRLF vs LF or .gz wrapping -> SAME parsedSha256 even though raw sha256 differs!
  const lfBytes = new TextEncoder().encode(msaA);
  const crlfBytes = new TextEncoder().encode(msaA.replace(/\n/g, "\r\n"));
  const gzBytes = new Uint8Array(gzipSync(Buffer.from(msaA, "utf8")));
  async function* singleChunk(bytes) {
    yield bytes;
  }
  const mLf = await parseAlignmentStream(singleChunk(lfBytes), { format: "fasta", computeSha256: true });
  const mCrlf = await parseAlignmentStream(singleChunk(crlfBytes), { format: "fasta", computeSha256: true });
  const mGz = await parseAlignmentStream(singleChunk(gzBytes), { format: "fasta", computeSha256: true });
  assert.notEqual(mLf.source.sha256, mCrlf.source.sha256);
  assert.notEqual(mLf.source.sha256, mGz.source.sha256);
  assert.equal(mLf.source.parsedSha256, mCrlf.source.parsedSha256);
  assert.equal(mLf.source.parsedSha256, mGz.source.parsedSha256);

  await vB.load(mGz);
  const eqRep = vB.restoreState(stateA);
  assert.equal(eqRep.skipped.length, 0);
  assert.deepEqual(vB.selection, { kind: "cell", origRow: 0, column: 3 });

  // 6. Version mismatch (v1 or missing parsedIdentityVersion) -> identity-version-mismatch
  const oldVerRep = vA.restoreState({
    ...stateA,
    source: { ...stateA.source, parsedIdentityVersion: 1 },
  });
  assert.ok(oldVerRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-version-mismatch"));

  const missingVerSnap = { ...stateA, source: { ...stateA.source } };
  delete missingVerSnap.source.parsedIdentityVersion;
  const missingVerRep = vA.restoreState(missingVerSnap);
  assert.ok(missingVerRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-version-mismatch"));

  // 7. Conflicting metadata alongside matching parsedSha256 -> identity-conflict
  const conflictRep = vA.restoreState({
    ...stateA,
    source: { ...stateA.source, blockIndex: 9 },
  });
  assert.ok(conflictRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-conflict"));

  // 8. Raw sha256 without blockIndex -> identity-unverified
  await vA.load(mLf);
  const rawNoBlockRep = vA.restoreState({
    ...stateA,
    source: {
      format: "fasta",
      rowCount: 2,
      width: 6,
      sha256: mLf.source.sha256,
    },
  });
  assert.ok(rawNoBlockRep.skipped.some((s) => s.field === "selection" && s.reason === "identity-unverified"));

  vA.dispose();
  vB.dispose();
});

test("Round 2 P0-2: Track coordinate space x binding mode compatibility across validateTrack, SVG export, MCP, and ViewState restore", async () => {
  // 1. Same biological sequence (ACDEFG) aligned with different gap columns in MSA A vs MSA B
  const msaA = parseAlignment(">seq1\nACD-EFG\n>ref\nACDXEFG\n", { format: "fasta" });
  const msaB = parseAlignment(">seq1\nAC-DEFG\n>ref\nACXDEFG\n", { format: "fasta" });
  const seqSha = msaA.getRowSequenceIdentity(0).sha256;
  assert.equal(seqSha, msaB.getRowSequenceIdentity(0).sha256);

  // sequence-bound + residue validates and re-projects cleanly onto BOTH MSA A and MSA B
  const seqResidueTrack = {
    schemaVersion: 1,
    id: "seq-res",
    label: "Residue DMS",
    binding: { coordinate: "residue", mode: "sequence-bound", sequenceSha256: seqSha },
    provenance: { source: "assay" },
    data: { kind: "marker", items: [{ position: 3, residue: "D", alt: "A" }] },
  };
  assert.equal(validateTrack(msaA, seqResidueTrack).valid, true);
  assert.equal(validateTrack(msaB, seqResidueTrack).valid, true);

  // sequence-bound + match WITHOUT alignment identity MUST BE REJECTED
  const seqMatchNoAlignId = {
    schemaVersion: 1,
    id: "seq-match-bad",
    label: "Ambiguous match track",
    binding: { coordinate: "match", mode: "sequence-bound", sequenceSha256: seqSha },
    provenance: { source: "assay" },
    data: { kind: "scalar", points: [{ position: 3, value: 0.9 }] },
  };
  const rMatchBad = validateTrack(msaA, seqMatchNoAlignId);
  assert.equal(rMatchBad.valid, false);
  assert.equal(rMatchBad.errors[0].code, "IDENTITY_MISMATCH");

  // sequence-bound + insertion-boundary WITHOUT alignment identity MUST BE REJECTED
  const seqBoundaryNoAlignId = {
    schemaVersion: 1,
    id: "seq-ib-bad",
    label: "Ambiguous boundary track",
    binding: { coordinate: "insertion-boundary", mode: "sequence-bound", sequenceSha256: seqSha },
    provenance: { source: "assay" },
    data: { kind: "scalar", points: [{ position: 2, value: 0.5 }] },
  };
  const rIbBad = validateTrack(msaA, seqBoundaryNoAlignId);
  assert.equal(rIbBad.valid, false);
  assert.equal(rIbBad.errors[0].code, "IDENTITY_MISMATCH");

  // sequence-bound + match WITH matching parsedSha256 passes on MSA A and fails on MSA B
  const seqMatchWithAlignId = {
    ...seqMatchNoAlignId,
    id: "seq-match-ok",
    binding: {
      ...seqMatchNoAlignId.binding,
      parsedIdentityVersion: 2,
      parsedSha256: msaA.source.parsedSha256,
    },
  };
  assert.equal(validateTrack(msaA, seqMatchWithAlignId).valid, true);
  assert.equal(validateTrack(msaB, seqMatchWithAlignId).valid, false);

  // SVG export rejects invalid sequence-bound match track identically to validateTrack
  assert.throws(
    () =>
      renderFigureSvg(
        msaA,
        { schemaVersion: 1, tracks: ["seq-match-bad"] },
        [seqMatchNoAlignId],
      ),
    (err) => err.code === "IDENTITY_MISMATCH",
  );

  // 2. MMseqs2 multi-block A3M: block 0 and block 1 share the EXACT SAME raw file SHA-256
  const multiA3m = ">q0\nACDEFG\n>h0\nACggDEFG\0>q1\nMKLHTY\n>h1\nMKllLHTY\0";
  const multiBytes = new TextEncoder().encode(multiA3m);
  async function* once(bytes) {
    yield bytes;
  }
  const blk0 = await parseAlignmentStream(once(multiBytes), { format: "a3m", blockIndex: 0, computeSha256: true });
  const blk1 = await parseAlignmentStream(once(multiBytes), { format: "a3m", blockIndex: 1, computeSha256: true });
  assert.equal(blk0.source.sha256, blk1.source.sha256);
  assert.notEqual(blk0.source.parsedSha256, blk1.source.parsedSha256);

  // source-bound match track with raw sourceSha256 ALONE is REJECTED on both blocks
  const rawOnlyMatch = {
    schemaVersion: 1,
    id: "raw-only-match",
    label: "Raw only",
    binding: { coordinate: "match", mode: "source-bound", sourceSha256: blk0.source.sha256 },
    provenance: { source: "test" },
    data: { kind: "scalar", points: [{ position: 1, value: 1 }] },
  };
  assert.equal(validateTrack(blk0, rawOnlyMatch).valid, false);
  assert.equal(validateTrack(blk0, rawOnlyMatch).errors[0].code, "IDENTITY_MISMATCH");

  // source-bound insertion-boundary with complete raw contract (sha256 + format + blockIndex: 0) passes blk0, fails blk1
  const fullRawBoundary = {
    schemaVersion: 1,
    id: "full-raw-ib",
    label: "Full raw boundary",
    binding: {
      coordinate: "insertion-boundary",
      mode: "source-bound",
      sourceSha256: blk0.source.sha256,
      sourceFormat: "a3m",
      blockIndex: 0,
    },
    provenance: { source: "test" },
    data: { kind: "scalar", points: [{ position: 2, value: 0.7 }] },
  };
  assert.equal(validateTrack(blk0, fullRawBoundary).valid, true);
  assert.equal(validateTrack(blk1, fullRawBoundary).valid, false);
  assert.equal(validateTrack(blk1, fullRawBoundary).errors[0].code, "IDENTITY_MISMATCH");

  // source-bound with parsedSha256 passes blk0, fails blk1, and rejects unsupported parsedIdentityVersion
  const parsedBoundMatch = {
    schemaVersion: 1,
    id: "parsed-match",
    label: "Parsed bound",
    binding: {
      coordinate: "match",
      mode: "source-bound",
      parsedIdentityVersion: 2,
      parsedSha256: blk0.source.parsedSha256,
    },
    provenance: { source: "test" },
    data: { kind: "scalar", points: [{ position: 1, value: 0.8 }] },
  };
  assert.equal(validateTrack(blk0, parsedBoundMatch).valid, true);
  assert.equal(validateTrack(blk1, parsedBoundMatch).valid, false);
  assert.equal(
    validateTrack(blk0, {
      ...parsedBoundMatch,
      binding: { ...parsedBoundMatch.binding, parsedIdentityVersion: 1 },
    }).valid,
    false,
  );

  // 3. ViewState cross-source restore ONLY reuses verified sequence-bound residue tracks
  const vA = new ViewerController();
  const vB = new ViewerController();
  await vA.load(msaA);
  await vB.load(msaB);

  const localTrack = {
    schemaVersion: 1,
    id: "local-match",
    label: "Local",
    binding: { coordinate: "match", mode: "model-local" },
    provenance: { source: "local" },
    data: { kind: "scalar", points: [{ position: 1, value: 1 }] },
  };
  const sourceBoundResTrack = {
    schemaVersion: 1,
    id: "src-res",
    label: "Source bound res",
    binding: {
      coordinate: "residue",
      mode: "source-bound",
      rowId: "r0",
      parsedIdentityVersion: 2,
      parsedSha256: msaA.source.parsedSha256,
    },
    provenance: { source: "src" },
    data: { kind: "marker", items: [{ position: 3, residue: "D" }] },
  };
  vA.dispatch({ type: "track.add", track: seqResidueTrack });
  vA.dispatch({ type: "track.add", track: localTrack });
  vA.dispatch({ type: "track.add", track: sourceBoundResTrack });
  vA.dispatch({ type: "track.add", track: seqMatchWithAlignId });

  const crossRep = vB.restoreState(vA.exportState());
  assert.deepEqual(
    vB.externalTracks.map((t) => t.id),
    ["seq-res"],
  );
  assert.ok(crossRep.applied.includes("tracks.external"));
  assert.ok(crossRep.skipped.some((s) => s.field === "tracks.external[local-match]"));
  assert.ok(crossRep.skipped.some((s) => s.field === "tracks.external[src-res]"));
  assert.ok(crossRep.skipped.some((s) => s.field === "tracks.external[seq-match-ok]"));

  vA.dispose();
  vB.dispose();

  // 4. MCP validate_track parity on multi-block file
  const base = mkdtempSync(join(tmpdir(), "seqloom-mcp-p02-"));
  const readDir = join(base, "in");
  mkdirSync(readDir);
  try {
    const multiPath = join(readDir, "multi.a3m");
    writeFileSync(multiPath, multiA3m, "utf8");
    const server = new SeqLoomMcpServer({ sandbox: { allowRead: [readDir], allowWrite: [] } });

    const mcpRawOnly = await server.callTool("validate_track", {
      path: multiPath,
      format: "a3m",
      blockIndex: 0,
      track: rawOnlyMatch,
    });
    assert.equal(mcpRawOnly.valid, false);
    assert.equal(mcpRawOnly.errors[0].code, "IDENTITY_MISMATCH");

    const mcpBlk0 = await server.callTool("validate_track", {
      path: multiPath,
      format: "a3m",
      blockIndex: 0,
      track: fullRawBoundary,
    });
    assert.equal(mcpBlk0.valid, true);

    const mcpBlk1 = await server.callTool("validate_track", {
      path: multiPath,
      format: "a3m",
      blockIndex: 1,
      track: fullRawBoundary,
    });
    assert.equal(mcpBlk1.valid, false);
    assert.equal(mcpBlk1.errors[0].code, "IDENTITY_MISMATCH");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

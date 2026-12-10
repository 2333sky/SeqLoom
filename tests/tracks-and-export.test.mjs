import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SeqLoomError,
  blosum62Score,
  columnStatistics,
  parseAlignment,
  parseAlignmentAsync,
  renderFigurePng,
  renderFigureSvg,
  resolveCellColor,
  validateTrack,
} from "../src/index.ts";

test("SL-AC04 / Track validation: scalar, interval, and multi-mutation marker tracks", async () => {
  const model = await parseAlignmentAsync(">WT\nACDEFG\n>hit\nACgggDEFG\n", {
    format: "a3m",
    computeSha256: true,
  });

  // Valid residue-bound multi-mutation marker track (two mutations at same site preserved!)
  const validMarker = {
    schemaVersion: 1,
    id: "dms",
    label: "DMS Mutations",
    binding: {
      coordinate: "residue",
      rowId: "r1",
      sourceSha256: model.source.sha256,
      sourceFormat: "a3m",
      blockIndex: 0,
    },
    provenance: { source: "assay-2026", units: "ddG" },
    data: {
      kind: "marker",
      items: [
        { position: 6, residue: "D", alt: "A", value: -1.2 }, // hit res 6 = match col 3 (D)
        { position: 6, residue: "D", alt: "E", value: 0.4 },
      ],
    },
  };
  const ok = validateTrack(model, validMarker);
  assert.equal(ok.valid, true);
  assert.equal(ok.resolvedRowIndex, 1);

  // Raw sourceSha256 alone without sourceFormat + blockIndex (or parsedSha256) is rejected
  const rawOnly = {
    ...validMarker,
    binding: { coordinate: "residue", rowId: "r1", sourceSha256: model.source.sha256 },
  };
  assert.equal(validateTrack(model, rawOnly).valid, false);
  assert.equal(validateTrack(model, rawOnly).errors[0].code, "IDENTITY_MISMATCH");

  // Wrong WT residue is rejected with IDENTITY_MISMATCH
  const badWt = {
    ...validMarker,
    data: { kind: "marker", items: [{ position: 6, residue: "W", alt: "A" }] },
  };
  const wtRes = validateTrack(model, badWt);
  assert.equal(wtRes.valid, false);
  assert.equal(wtRes.errors[0].code, "IDENTITY_MISMATCH");

  // Wrong sourceSha256 is rejected with IDENTITY_MISMATCH
  const badSha = {
    ...validMarker,
    binding: { ...validMarker.binding, sourceSha256: "0".repeat(64) },
  };
  assert.equal(validateTrack(model, badSha).errors[0].code, "IDENTITY_MISMATCH");

  // Duplicate position in scalar track is rejected
  const dupScalar = {
    schemaVersion: 1,
    id: "plddt",
    label: "pLDDT",
    binding: { coordinate: "match" },
    provenance: { source: "af2" },
    data: {
      kind: "scalar",
      points: [
        { position: 1, value: 90 },
        { position: 1, value: 95 },
      ],
    },
  };
  assert.equal(validateTrack(model, dupScalar).valid, false);
});

test("SL-AC04 / Palettes: Tier 1, Tier 2 (ClustalX), and Tier 3 (BLOSUM62 & identity)", () => {
  const model = parseAlignment(">r0\nACDE\n>r1\nACDF\n>r2\nACDE", { format: "fasta" });
  const col1 = columnStatistics(model, 1);
  const cClustalX = resolveCellColor("clustalx", { code: model.codeAt(0, 1), columnStats: col1 });
  assert.equal(cClustalX.bg, "#80a0f0"); // 100% A => hydrophobic blue

  const idMatch = resolveCellColor("identity", { code: model.codeAt(1, 1), referenceCode: model.codeAt(0, 1) });
  const idMismatch = resolveCellColor("identity", { code: model.codeAt(1, 4), referenceCode: model.codeAt(0, 4) });
  assert.notEqual(idMatch.bg, idMismatch.bg);

  // BLOSUM62(W, W) = 11, BLOSUM62(D, E) = 2
  assert.equal(blosum62Score(19, 19), 11);
  assert.equal(blosum62Score(3, 4), 2);
});

test("SL-AC04: Pure zero-DOM SVG export with <path> Sequence Logo, non-contiguous break markers, tracks, and XSS escaping", () => {
  const sto = [
    "# STOCKHOLM 1.0",
    "WT<script>alert(1)</script>   ACDEFGHIKL",
    "homolog_1                     ACDE-GHIKL",
    "homolog_2                     ACDF-GHVKL",
    "#=GC SS_cons                  HHH..EEEE.",
    "//",
  ].join("\n");
  const model = parseAlignment(sto, { format: "stockholm" });

  const plddt = {
    schemaVersion: 1,
    id: "plddt",
    label: "pLDDT",
    binding: { coordinate: "match" },
    provenance: { source: "af2", units: "0-100" },
    data: { kind: "scalar", values: [92, 95, 88, 70, 60, 82, 91, 94, 93, 89], domain: [0, 100], display: "line" },
  };

  const result = renderFigureSvg(
    model,
    {
      schemaVersion: 1,
      columns: { mode: "ranges", ranges: [[1, 4], [7, 10]] },
      palette: "clustal",
      tracks: ["logo", "conservation", "stockholm:SS_cons", "plddt"],
      theme: "publication-light",
      layout: { widthMm: 85, title: "Test <Title> & Figure" },
    },
    [plddt],
  );

  assert.ok(result.svg.startsWith("<svg "));
  assert.ok(result.svg.includes('width="85mm"'));
  // Vector path-based Sequence Logo glyphs present
  assert.ok(result.svg.includes('<path d="M'));
  // Non-contiguous column break marker present
  assert.ok(result.svg.includes(">//<"));
  // Strict XML escaping — no raw <script> tag
  assert.equal(result.svg.includes("<script>"), false);
  assert.ok(result.svg.includes("&lt;script&gt;"));
  assert.ok(result.svg.includes("Test &lt;Title&gt; &amp; Figure"));
  assert.equal(result.metadata.renderedColumns, 8);
  assert.equal(result.metadata.totalColumns, 10);

  // Export cell limit enforcement
  assert.throws(
    () => renderFigureSvg(model, { schemaVersion: 1 }, [], { maxCells: 5 }),
    (err) => err instanceof SeqLoomError && err.code === "LIMIT_EXCEEDED",
  );
});

test("SL-AC04: Headless PNG export via @resvg/resvg-js embeds exact pHYs DPI chunk", async () => {
  const model = parseAlignment(">WT\nACDEFG\n>hit\nACggDEFG", { format: "a3m" });
  const pngRes = await renderFigurePng(model, {
    schemaVersion: 1,
    tracks: ["logo", "conservation", "insertion"],
    layout: { widthMm: 85 },
    png: { dpi: 300 },
  });

  // Verify PNG signature
  assert.deepEqual(Array.from(pngRes.png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(pngRes.dpi, 300);
  assert.ok(pngRes.widthPx >= 990 && pngRes.widthPx <= 1015); // 85mm at 300 DPI ≈ 1004 px

  // Locate and parse the pHYs chunk to verify exact pixels-per-meter (300 / 0.0254 ≈ 11811)
  let foundPhys = false;
  let offset = 8;
  const view = new DataView(pngRes.png.buffer, pngRes.png.byteOffset, pngRes.png.byteLength);
  while (offset + 12 <= pngRes.png.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngRes.png[offset + 4],
      pngRes.png[offset + 5],
      pngRes.png[offset + 6],
      pngRes.png[offset + 7],
    );
    if (type === "pHYs") {
      foundPhys = true;
      assert.equal(len, 9);
      assert.equal(view.getUint32(offset + 8, false), Math.round(300 / 0.0254));
      assert.equal(view.getUint32(offset + 12, false), Math.round(300 / 0.0254));
      assert.equal(pngRes.png[offset + 16], 1); // meters
      break;
    }
    offset += 12 + len;
  }
  assert.equal(foundPhys, true);
});

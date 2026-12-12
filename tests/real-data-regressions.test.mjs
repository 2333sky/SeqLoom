import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import {
  AlignmentModel,
  buildProjection,
  columnStatistics,
  parseAlignment,
  projectTrack,
  renderFigurePng,
  renderFigureSvg,
  validateTrack,
} from "../src/index.ts";
import { ViewerController } from "../src/viewer/index.ts";
import { TracksCanvasRenderer, ViewportGeometry } from "../src/renderer/index.ts";

const root = resolve(import.meta.dirname, "..");
const reference = JSON.parse(readFileSync(resolve(root, "tests/fixtures/reference-biopython-1.86.json"), "utf8"));
const sha = (data) => createHash("sha256").update(data).digest("hex");
const load = (path) => readFileSync(resolve(root, path));
const canonicalSecondaryStructure = (ss) => ss.toUpperCase().replace(/[._~C -]/g, ".");
function expandSecondaryStructure(track, width) {
  assert.ok(track, "expected an embedded secondary-structure track");
  const symbols = new Array(width).fill(".");
  for (const span of track.data.spans) {
    assert.ok(span.start >= 1 && span.end <= width && span.start <= span.end);
    for (let column = span.start; column <= span.end; column++) {
      assert.equal(symbols[column - 1], ".", "secondary-structure spans must not overlap");
      symbols[column - 1] = span.category;
    }
  }
  return symbols.join("");
}

for (const fixture of reference.fixtures) {
  test(`Real protein alignment matches independent Biopython reference: ${fixture.path}`, () => {
    const raw = load(fixture.path);
    assert.equal(sha(raw), fixture.sourceSha256);
    const model = parseAlignment(raw, { format: fixture.format, computeSha256: true });
    assert.equal(model.source.sha256, fixture.sourceSha256);
    assert.equal(model.rowCount, fixture.rowCount);
    assert.equal(model.width, fixture.width);
    fixture.rows.forEach((row, i) => {
      assert.equal(model.rows[i].name, row.id);
      assert.equal(model.rows[i].residueLength, row.residueLength);
      const aligned = Array.from({ length: model.width }, (_, c) => model.at(i, c + 1)).join("");
      assert.equal(sha(aligned), row.alignedSha256);
      assert.equal(model.getRowSequenceIdentity(i).sha256, row.sequenceSha256);
      if (row.secondaryStructure) {
        const track = model.embeddedTracks.find((item) => item.id === `stockholm:GR:SS:r${i}`);
        assert.equal(track?.binding.rowId, `r${i}`);
        assert.equal(expandSecondaryStructure(track, model.width), canonicalSecondaryStructure(row.secondaryStructure));
      }
      for (const coord of row.coordinates) {
        assert.equal(model.at(i, coord.column), coord.symbol);
        const actual = model.resolveColumnToResidue(i, coord.column);
        if (coord.residue === null) assert.equal(actual.status, "unmapped");
        else {
          assert.deepEqual(actual, { status: "mapped", value: coord.residue });
          assert.deepEqual(model.resolveResidueToLocal(i, coord.residue), { status: "mapped", value: { kind: "match", column: coord.column } });
        }
      }
    });
    for (const expected of fixture.columns) {
      const actual = columnStatistics(model, expected.column);
      const { ["-"]: gaps = 0, ...counts } = expected.symbols;
      assert.deepEqual(actual.counts, counts);
      assert.equal(actual.gaps, gaps);
      assert.equal(actual.valid, model.rowCount - gaps);
      assert.equal(actual.total, model.rowCount);
    }
    if (fixture.secondaryStructureConsensus) {
      const track = model.embeddedTracks.find((item) => item.id === "stockholm:SS_cons");
      assert.equal(expandSecondaryStructure(track, model.width), canonicalSecondaryStructure(fixture.secondaryStructureConsensus));
    }
  });
}

test("Globin column 10 has hand-checked counts, entropy and information", () => {
  const model = parseAlignment(load("tests/fixtures/hmmer/globins4.sto"), { format: "stockholm" });
  // The four source characters are H, V, V, P: p = 1/4, 1/2, 1/4.
  assert.deepEqual([0, 1, 2, 3].map((row) => model.at(row, 10)), ["H", "V", "V", "P"]);
  const stats = columnStatistics(model, 10);
  assert.deepEqual(stats.counts, { H: 1, P: 1, V: 2 });
  assert.equal(stats.entropy, 1.5);
  assert.ok(Math.abs(stats.information - (Math.log2(20) - 1.5)) < 1e-12);
  assert.equal(stats.consensus, "V");
});

test("Upstream Pfam secondary structure survives non-contiguous filtering and SVG export", () => {
  const model = parseAlignment(load("tests/fixtures/biopython/pfam2.seed.txt"), { format: "stockholm" });
  const ranges = [[1, 5], [11, 17], [52, 57]];
  const projection = buildProjection(model, { columnRanges: ranges });
  const expected = [[1, 5, "E"], [11, 14, "E"], [15, 17, "T"], [52, 57, "H"]];
  for (const id of ["stockholm:SS_cons", "stockholm:GR:SS:r1"]) {
    const track = model.embeddedTracks.find((item) => item.id === id);
    assert.ok(track, id);
    assert.deepEqual(projectTrack(model, projection, track).intervalSegments.map((segment) =>
      [segment.origStartCol, segment.origEndCol, segment.category]), expected);
  }
  const figure = renderFigureSvg(model, {
    schemaVersion: 1, rows: { mode: "ids", ids: ["r1"] },
    columns: { mode: "ranges", ranges },
    tracks: ["stockholm:SS_cons", "stockholm:GR:SS:r1"],
  });
  assert.equal(figure.metadata.renderedRows, 1);
  assert.equal(figure.metadata.renderedColumns, 18);
  assert.deepEqual(figure.metadata.tracks, ["stockholm:SS_cons", "stockholm:GR:SS:r1"]);
  assert.match(figure.svg, /Helix \(H\)/);
  assert.match(figure.svg, /Strand \(E\)/);
});

test("Real globins support secondary structure, annotation projection and selected vector export", async () => {
  const raw = load("tests/fixtures/hmmer/globins4.sto").toString("utf8");
  // Synthetic annotations exercise the formats; these are not measured structures/confidences.
  const ssConsensus = "H".repeat(5) + ".".repeat(166);
  const ssRow = ".".repeat(8) + "E".repeat(3) + ".".repeat(160);
  const annotated = raw.replace("//", `#=GC SS_cons ${ssConsensus}\n#=GR HBB_HUMAN SS ${ssRow}\n//`);
  const model = parseAlignment(annotated, { format: "stockholm" });
  const cons = model.embeddedTracks.find((track) => track.id === "stockholm:SS_cons");
  const perRow = model.embeddedTracks.find((track) => track.id === "stockholm:GR:SS:r0");
  assert.deepEqual(cons.data.spans.map(({ start, end, category }) => [start, end, category]), [[1, 5, "H"]]);
  assert.deepEqual(perRow.data.spans.map(({ start, end, category }) => [start, end, category]), [[9, 11, "E"]]);

  const binding = { coordinate: "match", mode: "source-bound", parsedIdentityVersion: 2, parsedSha256: model.source.parsedSha256 };
  const tracks = [
    { schemaVersion: 1, id: "confidence", label: "Synthetic pLDDT", binding, provenance: { source: "test", units: "0-100" }, data: { kind: "scalar", points: [{ position: 22, value: 73 }, { position: 11, value: 89 }, { position: 21, value: 75 }, { position: 10, value: 91.5 }, { position: 12, value: 88 }], domain: [0, 100], display: "line" } },
    { schemaVersion: 1, id: "dssp", label: "Synthetic DSSP", binding, provenance: { source: "test", method: "DSSP-like" }, data: { kind: "interval", spans: [{ start: 10, end: 22, category: "H", label: "helix" }] } },
    { schemaVersion: 1, id: "note", label: "Text annotation", binding, provenance: { source: "test" }, data: { kind: "marker", items: [{ position: 10, value: "review", label: "test <note>" }] } },
  ];
  for (const track of tracks) assert.equal(validateTrack(model, track).valid, true);
  const ranges = [[9, 12], [21, 23]];
  const projection = buildProjection(model, { includeRows: [0, 1], columnRanges: ranges });
  assert.deepEqual([...projection.visibleCols], [9, 10, 11, 12, 21, 22, 23]);
  assert.deepEqual(projection.columnBreaks, [4]);
  assert.deepEqual(projectTrack(model, projection, tracks[1]).intervalSegments.map((s) => [s.origStartCol, s.origEndCol]), [[10, 12], [21, 22]]);
  assert.equal(projectTrack(model, projection, tracks[2]).markerPoints[0].origCol, 10);

  const viewport = new ViewportGeometry({ viewportWidth: 300, viewportHeight: 100, cellWidth: 14, cellHeight: 18 });
  viewport.syncProjection(projection);
  const strokes = [];
  let path = [];
  const ctx = {
    setTransform() {}, clearRect() {}, fillRect() {}, fill() {}, arc() {},
    beginPath() { path = []; }, moveTo(x, y) { path.push([x, y]); }, lineTo(x, y) { path.push([x, y]); },
    stroke() { strokes.push([...path]); },
  };
  new TracksCanvasRenderer().render(ctx, { model, projection, viewport, bands: [{ id: "confidence", kind: "external", height: 26, track: tracks[0] }] });
  assert.deepEqual(strokes.map((stroke) => stroke.length), [3, 2], "Canvas must not join points across omitted columns");

  const spec = {
    schemaVersion: 1, rows: { mode: "ids", ids: ["r0", "r1"] }, columns: { mode: "ranges", ranges },
    tracks: ["logo", "stockholm:SS_cons", "confidence", "dssp", "note"],
    theme: "transparent", layout: { widthMm: 12, title: "Globin excerpt", showBreakMarkers: true },
  };
  const figure = renderFigureSvg(model, spec, tracks);
  assert.equal(figure.metadata.renderedRows, 2);
  assert.equal(figure.metadata.renderedColumns, 7);
  assert.equal(figure.metadata.statisticsScope, "full-alignment-unweighted");
  assert.match(figure.svg, /<path d="M/);
  assert.equal((figure.svg.match(/<polyline /g) ?? []).length, 2, "SVG must not join points across omitted columns");
  assert.ok(figure.svg.includes("test &lt;note&gt;"));
  assert.ok(figure.svg.includes(">//<"));
  assert.ok(figure.svg.includes("Globin excerpt"));

  for (const dpi of [300, 600, 1200]) {
    const rendered = await renderFigurePng(model, { ...spec, png: { dpi } }, tracks);
    const decoded = PNG.sync.read(Buffer.from(rendered.png));
    assert.equal(decoded.width, Math.round(12 / 25.4 * dpi));
    assert.equal(decoded.data[3], 0, `${dpi} DPI PNG should have a transparent corner`);
    assert.ok(decoded.data.some((_, i) => i % 4 === 3 && decoded.data[i] > 0));
    const bytes = Buffer.from(rendered.png);
    const pos = bytes.indexOf("pHYs");
    assert.ok(pos > 0);
    assert.equal(bytes.readUInt32BE(pos + 4), Math.round(dpi / 0.0254));
    assert.equal(bytes.readUInt32BE(pos + 8), Math.round(dpi / 0.0254));
  }

  const controller = new ViewerController();
  await controller.load(model);
  controller.dispatch({ type: "setFilter", filter: { columnRanges: ranges } });
  controller.selectFromUser({ kind: "cell", origRow: 1, column: 10 });
  assert.equal(controller.inspectSelection().column, 10);
  const selected = controller.exportSvg({ rows: { mode: "ids", ids: ["r1"] } });
  assert.equal(selected.metadata.renderedRows, 1);
  assert.equal(selected.metadata.renderedColumns, 7);
  controller.dispose();
});

test("A3M insertion track defaults hidden while details remain accessible", async () => {
  const viewer = new ViewerController();
  await viewer.load(">ref\nACDEFG\n>hit\nACggDEFG\n", { format: "a3m" });
  assert.equal(viewer.builtInTracks.includes("insertion"), false);
  viewer.selectFromUser({ kind: "insertion-boundary", afterMatchColumn: 2, origRow: 1 });
  assert.deepEqual(viewer.inspectSelection().insertionEntries.map((entry) => entry.sequence), ["gg"]);
  assert.equal(viewer.model.columnToResidue(1, 3), 5);
  viewer.dispatch({ type: "track.setBuiltIn", id: "insertion", visible: true });
  assert.equal(viewer.builtInTracks.includes("insertion"), true);
  viewer.dispatch({ type: "track.setBuiltIn", id: "insertion", visible: false });
  assert.equal(viewer.builtInTracks.includes("insertion"), false);
  viewer.dispose();
});

test("Embedded typed-array track metadata cannot mutate model identity", () => {
  const original = parseAlignment(">a\nACDE\n", { format: "fasta" });
  const { data } = original.toTransferable();
  const values = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  const meta = new Uint8Array([2, 4]);
  const model = AlignmentModel.fromTransferable({ ...data, embeddedTracks: [{
    schemaVersion: 1, id: "typed", label: "Typed values", binding: { coordinate: "match" },
    provenance: { source: "test", parameters: { meta } }, data: { kind: "scalar", values },
  }] });
  const embedded = model.embeddedTracks[0];
  const first = embedded.data.values[0];
  assert.throws(() => { embedded.data.values[0] = 99; }, TypeError);
  assert.throws(() => { embedded.provenance.parameters.meta[0] = 99; }, TypeError);
  values[0] = 5;
  meta[0] = 9;
  assert.equal(embedded.data.values[0], first);
  assert.deepEqual(embedded.provenance.parameters.meta, [2, 4]);
});

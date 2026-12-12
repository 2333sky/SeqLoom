import { test } from "node:test";
import assert from "node:assert/strict";
import { ViewerController } from "../src/viewer/headless.ts";
import { parseAlignment } from "../src/index.ts";
import { readAnnotations, defaultLayout, readLayout, restoreSession } from "../src/studio/index.ts";

const source = ">a\nACggDE\n>b\nA--E\n";
const model = parseAlignment(source, { format: "a3m" });
const tsv = [
  "id\tkind\tcoordinate\tsource\trowId\tposition\tvalue\tstart\tend\tcategory\tresidue",
  "values\tscalar\tmatch\tuser\t\t1\t2.5",
  "values\tscalar\tmatch\tuser\t\t2\tNA",
  "segment\tinterval\tmatch\tuser\t\t\t\t1\t4\tE",
  "label\tmarker\tresidue\tuser\tr0\t5\t3\t\t\t\tD",
].join("\n");

test("annotation tables use explicit bindings and reject invalid batches before mutation", () => {
  const tracks = readAnnotations(model, tsv, "tsv");
  assert.equal(tracks[0].data.points.length, 1);
  assert.deepEqual(
    tracks.map((t) => t.data.kind),
    ["scalar", "interval", "marker"],
  );
  assert.equal(readAnnotations(model, JSON.stringify(tracks), "json").length, 3);
  assert.throws(() => readAnnotations(model, tsv.replace(/D$/, "C"), "tsv"), /WT mismatch/);
  assert.throws(() => readAnnotations(model, tsv, "tsv", tracks), /Duplicate/);
  assert.throws(() => readAnnotations(model, tsv.replace("2.5", "NaN"), "tsv"));
  assert.throws(() =>
    readAnnotations(
      model,
      JSON.stringify({ ...tracks[0], binding: { coordinate: "match", parsedSha256: "bad" } }),
      "json",
    ),
  );
  assert.throws(() => readAnnotations(model, JSON.stringify({ ...tracks[0], data: { kind: "unknown" } }), "json"));
});

test("view and layout restore honor identity, versions and unknown panel IDs", async () => {
  const c = new ViewerController();
  await c.load(model);
  for (const track of readAnnotations(model, tsv, "tsv")) c.dispatch({ type: "track.add", track });
  c.dispatch({
    type: "setFilter",
    filter: {
      columnRanges: [
        [1, 2],
        [4, 4],
      ],
      includeRows: [0],
    },
  });
  const state = JSON.parse(JSON.stringify(c.exportState()));
  c.dispatch({ type: "setFilter", filter: {} });
  restoreSession(c, state);
  assert.equal(c.exportSvg().metadata.renderedColumns, 3);
  const before = c.exportState();
  assert.throws(() => restoreSession(c, { ...state, source: { ...state.source, parsedSha256: "x" } }));
  assert.throws(() => restoreSession(c, { ...state, filter: { columnRanges: [[1, 6]] } }));
  assert.deepEqual(c.exportState(), before);
  const layout = defaultLayout();
  layout.panels.unshift({ id: "unknown" });
  assert.deepEqual(readLayout(layout), defaultLayout());
  assert.throws(() => readLayout({ ...layout, schemaVersion: 2 }));
  assert.throws(() => readLayout({ ...layout, widths: [0, 50000] }));
  c.dispose();
});

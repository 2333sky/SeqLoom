import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { zipSync, unzipSync } from "fflate";
import { ViewerController } from "../src/viewer/headless.ts";
import { defaultLayout, openProject, saveProject } from "../src/studio/index.ts";
import { sha256Bytes } from "../src/core/sha256.ts";

const source = ">a\nACDE\n>b\nA--E\n";
const bytes = async (b) => new Uint8Array(await b.arrayBuffer());
test("full project retains original compressed multi-block bytes, layout, figure, selection and view", async () => {
  const original = gzipSync(">first\nAAAA\n\0" + source);
  const a = new ViewerController(),
    b = new ViewerController();
  await a.load(new Blob([original]), { format: "a3m", blockIndex: 1 });
  a.dispatch({
    type: "setFilter",
    filter: {
      columnRanges: [
        [1, 1],
        [4, 4],
      ],
    },
  });
  a.dispatch({ type: "setPalette", palette: "taylor" });
  a.selectFromUser({ kind: "column", column: 4 });
  const layout = defaultLayout();
  layout.widths = [260, 350];
  const opts = {
    layout,
    figure: { schemaVersion: 1, layout: { title: "Title" } },
    pickedColumns: [1, 4],
    name: "测试",
  };
  const blob = await saveProject(a, opts);
  const files = unzipSync(await bytes(blob));
  assert.deepEqual(files["alignment.a3m.gz"], new Uint8Array(original));
  const project = await openProject(b, blob);
  for (const [key, value] of Object.entries(opts)) assert.deepEqual(project[key], value);
  assert.deepEqual(b.exportState(), a.exportState());
  assert.deepEqual([...b.projection.visibleCols], [1, 4]);
  await openProject(a, await saveProject(b));
  a.dispose();
  b.dispose();
});

test("lightweight requires matching parsed identity, failed restores preserve the model", async () => {
  const c = new ViewerController();
  await c.load(source, { format: "fasta" });
  const project = await saveProject(c, { lightweight: true });
  const entries = unzipSync(await bytes(project));
  assert.equal(Object.keys(entries).length, 5);
  assert.ok(Object.keys(entries).every((k) => k.endsWith(".json")));
  const old = c.model;
  c.dispatch({ type: "setPalette", palette: "charge" });
  await openProject(c, project);
  assert.equal(c.model, old);
  assert.equal(c.palette, "clustal");
  await c.load(source.replace("ACDE", "ACDF"), { format: "fasta" });
  const other = c.model;
  await assert.rejects(openProject(c, project), /matching/);
  assert.equal(c.model, other);
  const pending = openProject(c, project);
  await c.load(old);
  await assert.rejects(pending, /changed/);
  c.dispose();
});

test("reject unexpected entries, corrupt payloads, bad versions, invalid settings and cancellation before commit", async () => {
  const c = new ViewerController();
  await c.load(source, { format: "fasta" });
  const project = await saveProject(c);
  const files = unzipSync(await bytes(project));
  const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  const blob = (changes) => new Blob([zipSync({ ...files, ...changes })]);
  const encode = (v) => new TextEncoder().encode(JSON.stringify(v));
  await c.load(source.replace("ACDE", "ACDF"), { format: "fasta" });
  const old = c.model;
  await assert.rejects(openProject(c, blob({ "../x": new Uint8Array() })), /entry/);
  await assert.rejects(openProject(c, blob({ "view.json": encode({}) })), /checksum/);
  await assert.rejects(
    openProject(c, blob({ "manifest.json": encode({ ...manifest, schemaVersion: 2 }) })),
    /version/,
  );
  const bad = encode({ schemaVersion: 1, columns: { mode: "ranges", ranges: [[1, 9]] } });
  manifest.hashes["figure.json"] = sha256Bytes(bad);
  await assert.rejects(
    openProject(c, blob({ "figure.json": bad, "manifest.json": encode(manifest) })),
    /figure/,
  );
  await assert.rejects(openProject(c, project, AbortSignal.abort()), /abort/i);
  assert.equal(c.model, old);
  c.dispose();
});

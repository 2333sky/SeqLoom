import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildProjection,
  createIdentityProjection,
  parseAlignment,
} from "../src/index.ts";
import {
  MatrixCanvasRenderer,
  MonochromeGlyphAtlas,
  OverlayCanvasRenderer,
  TracksCanvasRenderer,
  ViewportGeometry,
  computeMinimapViewportRect,
  minimapPointToScroll,
} from "../src/renderer/index.ts";
import { computeCompactColumnSummary } from "../src/worker/index.ts";

/** Lightweight mock Canvas2D context for deterministic headless renderer unit tests. */
function createMockCtx() {
  const ops = {
    fillRects: 0,
    strokeRects: 0,
    drawImages: 0,
    putImageDatas: 0,
    fillStyles: new Set(),
    lastImageData: null,
  };
  let fillStyle = "";
  let strokeStyle = "";
  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v) {
      fillStyle = String(v);
      ops.fillStyles.add(fillStyle);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v) {
      strokeStyle = String(v);
    },
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect() {},
    fillRect() {
      ops.fillRects++;
    },
    strokeRect() {
      ops.strokeRects++;
    },
    fillText() {},
    drawImage() {
      ops.drawImages++;
    },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4), colorSpace: "srgb" };
    },
    putImageData(img) {
      ops.putImageDatas++;
      ops.lastImageData = img;
    },
    save() {},
    restore() {},
    scale() {},
    setTransform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    setLineDash() {},
  };
  return { ctx, ops };
}

function createMockCanvasFactory() {
  return (w, h) => {
    const { ctx } = createMockCtx();
    return { width: w, height: h, getContext: () => ctx };
  };
}

test("SL-AC07: ViewportGeometry handles non-contiguous column breaks, hit-testing, focal zoom, and LOD switching", () => {
  const model = parseAlignment(">r0\nACDEFGHIKL\n>r1\nACDEFGHIKL", { format: "fasta" });
  const proj = buildProjection(model, { columnRanges: [[1, 3], [8, 10]] });
  const vp = new ViewportGeometry({
    viewportWidth: 200,
    viewportHeight: 100,
    cellWidth: 10,
    cellHeight: 20,
    breakGapPx: 12,
  });
  vp.syncProjection(proj);

  // Cols 0,1,2 -> x=0,10,20; Break gap -> x=[30, 42); Cols 3,4,5 (orig 8,9,10) -> x=42,52,62
  assert.equal(vp.colToVirtualX(2), 20);
  assert.equal(vp.colToVirtualX(3), 42);
  assert.equal(vp.totalWidth, 6 * 10 + 12);

  // Hit-test cell vs break gap
  const hitBefore = vp.pointToCell(25, 5, model, proj);
  assert.equal(hitBefore?.origCol, 3);
  const hitInGap = vp.pointToCell(35, 5, model, proj);
  assert.equal(hitInGap, null); // gap between non-contiguous ranges must NOT return a fake column
  const hitAfter = vp.pointToCell(45, 25, model, proj);
  assert.equal(hitAfter?.origCol, 8);
  assert.equal(hitAfter?.origRow, 1);

  // LOD switch at cellWidth < 4px
  assert.equal(vp.getLodMode(), "glyph");
  vp.zoomAt(0.25, 0.5, 0, 0); // cellWidth becomes 2.5px
  assert.equal(vp.getLodMode(), "pixel");

  // Huge virtual height CSS scroll scaling (> 10M px)
  vp.setDimensions(1_000_000, 100, []);
  vp.cellHeight = 20; // 20,000,000 px virtual height
  assert.equal(vp.getCssScrollHeight(), 10_000_000);
  const midVirtual = vp.cssScrollTopToVirtualY(5_000_000);
  assert.ok(midVirtual > 9_000_000 && midVirtual < 11_000_000);
});

test("SL-AC07 / SL-AC08: MonochromeGlyphAtlas builds once across palette switches (ClustalX/BLOSUM62/Conservation) & dual-LOD rendering", () => {
  const model = parseAlignment(">r0\nACDEFGHIKL\n>r1\nACDF-GHIKL\n>r2\nACDE-GHIKL", { format: "fasta" });
  const proj = createIdentityProjection(model);
  const summary = computeCompactColumnSummary(model);
  const atlas = new MonochromeGlyphAtlas(createMockCanvasFactory());
  const renderer = new MatrixCanvasRenderer(atlas);
  const vp = new ViewportGeometry({ viewportWidth: 140, viewportHeight: 60, cellWidth: 14, cellHeight: 18, dpr: 2 });
  vp.syncProjection(proj);

  // Render across 4 completely different palettes -> Glyph Atlas must build ONLY ONCE
  for (const palette of ["clustal", "clustalx", "conservation", "blosum62", "identity"]) {
    const { ctx, ops } = createMockCtx();
    const m = renderer.render(ctx, {
      model,
      projection: proj,
      viewport: vp,
      palette,
      referenceRow: 0,
      summary,
    });
    assert.equal(m.lod, "glyph");
    assert.equal(m.visibleRows, 3);
    assert.equal(m.visibleCols, 10);
    assert.equal(ops.drawImages, 30); // 3 rows x 10 cols
    assert.equal(ops.putImageDatas, 0);
  }
  assert.equal(atlas.rebuildCount, 1);

  // Switch to LOD 2 (pixel buffer mode: cellWidth = 2px) -> single putImageData blit!
  vp.cellWidth = 2;
  vp.cellHeight = 2;
  const { ctx: pixelCtx, ops: pixelOps } = createMockCtx();
  const pm = renderer.render(pixelCtx, {
    model,
    projection: proj,
    viewport: vp,
    palette: "clustal",
    referenceRow: 0,
    summary,
  });
  assert.equal(pm.lod, "pixel");
  assert.equal(pixelOps.putImageDatas, 1);
  assert.equal(pixelOps.drawImages, 0);
  assert.equal(pm.drawCalls, 1);
  // Top-left pixel (0,0) corresponds to 'A' in Clustal (#80a0f0 -> R=128, G=160, B=240)
  assert.equal(pixelOps.lastImageData.data[0], 0x80);
  assert.equal(pixelOps.lastImageData.data[1], 0xa0);
  assert.equal(pixelOps.lastImageData.data[2], 0xf0);
  assert.equal(pixelOps.lastImageData.data[3], 255);

  renderer.dispose();
});

test("Software text batches preserve gaps, row boundaries and non-contiguous columns", () => {
  const model = parseAlignment(">first\nAC-DEFGHI\n>second\nAC-DEFGHI", { format: "fasta" });
  const projection = buildProjection(model, { columnRanges: [[1, 4], [7, 9]] });
  const viewport = new ViewportGeometry({ viewportWidth: 180, viewportHeight: 40, cellWidth: 14, cellHeight: 18, dpr: 1 });
  viewport.syncProjection(projection);
  const atlas = new MonochromeGlyphAtlas(createMockCanvasFactory());
  const renderer = new MatrixCanvasRenderer(atlas, true);
  const { ctx, ops } = createMockCtx();
  const runs = [];
  ctx.letterSpacing = "0px";
  ctx.globalAlpha = 1;
  ctx.measureText = (value) => ({
    width: value.length * (6 + parseFloat(ctx.letterSpacing)),
    actualBoundingBoxLeft: 0, actualBoundingBoxRight: 6,
  });
  ctx.fillText = (value, x, y) => runs.push({value, x, y, alpha:ctx.globalAlpha});
  renderer.render(ctx, { model, projection, viewport, palette:"clustal", referenceRow:0 });
  assert.equal(ops.drawImages, 0, "eligible software rendering should batch glyphs");
  assert.deepEqual(runs.map((run) => run.value), ["AC", "-", "D", "GHI", "AC", "-", "D", "GHI"]);
  assert.deepEqual(runs.map((run) => run.alpha), [1, 0.32, 1, 1, 1, 0.32, 1, 1]);
  for (const [i, visibleCol] of [0, 2, 3, 4].entries()) {
    assert.equal(runs[i].x, viewport.colToViewportX(visibleCol) + 4);
  }
  const fallback = createMockCtx();
  renderer.render(fallback.ctx, { model, projection, viewport, palette:"clustal", referenceRow:0 });
  assert.equal(fallback.ops.drawImages, 14, "unsupported text spacing must use the glyph atlas");
  renderer.dispose();
});

test("Logo statistics cache preserves output, invalidates on model or mode and stays bounded", () => {
  const model = parseAlignment(">a\nACDE\n>b\nA-DE\n>c\nA-EE", {format:"fasta"});
  const projection = createIdentityProjection(model);
  const viewport = new ViewportGeometry({viewportWidth:60,viewportHeight:60,cellWidth:14,cellHeight:18,dpr:1});
  viewport.syncProjection(projection);
  let reads = 0;
  const wrapped = {width:model.width, rowCount:model.rowCount, codeAtUnchecked:(r,c) => {reads++; return model.codeAtUnchecked(r,c);}};
  const renderer = new TracksCanvasRenderer();
  const {ctx} = createMockCtx();
  const rectangles = [];
  ctx.fillRect = (x,y,w,h) => rectangles.push([x,y,w,h,ctx.fillStyle]);
  const options = {model:wrapped, projection, viewport, bands:[{id:"logo",kind:"logo",height:56}]};
  renderer.render(ctx, options);
  const firstReads = reads;
  const firstPaint = rectangles.splice(0);
  assert.ok(firstReads > 0);
  renderer.render(ctx, options);
  assert.equal(reads, firstReads, "repainting a column should reuse its statistics");
  assert.deepEqual(rectangles.splice(0), firstPaint);
  renderer.render(ctx, {...options, logoMode:"information-only"});
  assert.ok(reads > firstReads, "changing logo mode must invalidate statistics");
  assert.notDeepEqual(rectangles.splice(0), firstPaint, "gap occupancy must change logo heights");

  const wide = parseAlignment(">a\n" + "A".repeat(300), {format:"fasta"});
  const wideProjection = createIdentityProjection(wide);
  const wideViewport = new ViewportGeometry({viewportWidth:300,viewportHeight:10,cellWidth:1,cellHeight:10,dpr:1});
  wideViewport.syncProjection(wideProjection);
  let wideReads = 0;
  const wrappedWide = {width:wide.width, rowCount:wide.rowCount, codeAtUnchecked:(r,c) => {wideReads++; return wide.codeAtUnchecked(r,c);}};
  const wideOptions = {model:wrappedWide, projection:wideProjection, viewport:wideViewport, bands:[{id:"logo",kind:"logo",height:56}]};
  renderer.render(ctx, wideOptions);
  assert.equal(wideReads, 300, "changing model must not reuse old columns");
  wideViewport.resize(1, 10, 1);
  renderer.render(ctx, wideOptions);
  assert.equal(wideReads, 301, "oldest columns must be evicted when the cache reaches its bound");
  renderer.dispose();
});

test("ClustalX column statistics cache evicts old columns", () => {
  const model = parseAlignment(">a\n" + "A".repeat(300), {format:"fasta"});
  const projection = createIdentityProjection(model);
  const viewport = new ViewportGeometry({viewportWidth:1200,viewportHeight:10,cellWidth:4,cellHeight:10,dpr:1});
  viewport.syncProjection(projection);
  let reads = 0;
  const wrapped = {width:model.width, rowCount:model.rowCount, codeAtUnchecked:(r,c) => {reads++; return model.codeAtUnchecked(r,c);}};
  const renderer = new MatrixCanvasRenderer();
  const {ctx} = createMockCtx();
  const options = {model:wrapped, projection, viewport, palette:"clustalx", referenceRow:0};
  renderer.render(ctx, options);
  assert.equal(reads, 600, "each cell and each column statistic should read the model");
  viewport.resize(4, 10, 1);
  renderer.render(ctx, options);
  assert.equal(reads, 602, "revisiting an evicted column must recalculate its statistics");
  renderer.dispose();
});

test("SL-AC07: OverlayCanvasRenderer renders selection, insertion boundary, hover, and focus independently + Minimap sync", () => {
  const model = parseAlignment(">r0\nACDEFG\n>r1\nACgggDEFG", { format: "a3m" });
  const proj = createIdentityProjection(model);
  const vp = new ViewportGeometry({ viewportWidth: 200, viewportHeight: 100, cellWidth: 14, cellHeight: 18 });
  vp.syncProjection(proj);

  const overlay = new OverlayCanvasRenderer();
  const { ctx, ops } = createMockCtx();
  const calls = overlay.render(ctx, vp, proj, {
    hoveredCell: { visibleRow: 0, visibleCol: 2 },
    selection: { kind: "insertion-boundary", afterMatchColumn: 2, origRow: 1 },
    focusedCell: { origRow: 1, column: 3 },
  });
  assert.ok(calls >= 4);
  assert.equal(ops.strokeRects, 1); // focus ring

  // Minimap viewport rect + click-to-scroll
  const bigVp = new ViewportGeometry({ viewportWidth: 500, viewportHeight: 300, cellWidth: 10, cellHeight: 10 });
  bigVp.setDimensions(1000, 200, []);
  bigVp.setScroll(500, 2500);
  const rect = computeMinimapViewportRect(bigVp, 200, 100);
  assert.ok(Math.abs(rect.x - 50) < 0.1);
  assert.ok(Math.abs(rect.y - 25) < 0.1);

  const target = minimapPointToScroll(100, 50, 200, 100, bigVp);
  assert.ok(Math.abs(target.scrollX - (1000 - 250)) < 1);
  assert.ok(Math.abs(target.scrollY - (5000 - 150)) < 1);
});

test("marker tracks draw one centered dot per visible position without labels at any zoom", () => {
  const model = parseAlignment(">a\nACDEFG\n", {format:"fasta"});
  const projection = buildProjection(model, {columnRanges:[[1,2],[5,6]]});
  const track = {
    schemaVersion:1, id:"variants", label:"Variants", provenance:{source:"test"},
    binding:{coordinate:"match"}, data:{kind:"marker",items:[
      {position:2,label:"C2A"}, {position:2,label:"C2G"}, {position:3,label:"hidden"}, {position:5,label:"F5K"},
    ]},
  };
  for (const cellWidth of [4, 22, 40]) {
    const viewport = new ViewportGeometry({viewportWidth:240,viewportHeight:60,cellWidth});
    viewport.syncProjection(projection);
    const dots = [], {ctx} = createMockCtx();
    ctx.arc = (x,y) => dots.push([x,y]);
    ctx.fill = () => {};
    ctx.fillText = () => assert.fail("Marker labels belong in the inspector");
    const renderer = new TracksCanvasRenderer();
    renderer.render(ctx, {model,projection,viewport,bands:[{id:track.id,kind:"external",track,height:26}]});
    assert.deepEqual(dots, [1,2].map(i => [viewport.colToViewportX(i)+cellWidth/2,13]));
    renderer.dispose();
  }
});

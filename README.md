# SeqLoom

A host-agnostic, high-performance, and scientifically rigorous multiple sequence alignment (MSA) engine, embeddable viewer SDK, standalone Studio, stateless CLI, and standard MCP server for analysis and publication-quality figures.

**License:** MIT · **Architecture:** [docs/DESIGN.md](docs/DESIGN.md)

## Features (M1–M4 Complete)

- **Pure Zero-Dependency Core (`seqloom/core`)** — works identically in Browser, Web Worker, and Node 22+:
  - Single-pass **Row-Slab `Uint8Array`** matrix (`1,024` rows/slab) + **CSR TypedArray `InsertionStore`** (zero per-insertion JS objects, 100% Web Worker `Transferable`).
  - Four protein MSA formats: **A3M** (ColabFold `#len1,len2` headers, MMseqs2 `\0` blocks, `.` diagnostics), **Aligned FASTA**, **Clustal/MUSCLE**, and **Stockholm 1.0** (`#=GC SS_cons` & `#=GR SS` interval track extraction), plus native **`.gz` streaming decompression**.
  - Exact 1-based bidirectional local coordinates (`matchColumn` ↔ `residuePosition` ↔ `insertion boundary + offset`) with an on-demand 64-row LRU cache (`< 1 MiB`) and copy-free `Projection`.
  - Unweighted column statistics with explicit denominators, **occupancy-weighted Sequence Logo** default (eliminating 99.9% gap-column artifacts), pairwise identity/coverage, and A3M insertion statistics.
  - Three structured Track kinds (`scalar`, `interval`, `marker`) with WT residue & digest validation, plus Tier 1–3 protein color palettes (Clustal, ClustalX, Taylor, Zappo, Hydrophobicity, Charge, Polarity, Conservation, Identity, BLOSUM62).
- **Publication-Quality Export (`seqloom/export`)**:
  - Pure zero-DOM `FigureSpec@1 -> SVG` with pre-normalized geometric `<path>` Sequence Logo glyphs, non-contiguous break markers, physical `mm` sizing, and strict XML escaping.
  - Headless 300/600/1200 DPI PNG export via optional `@resvg/resvg-js` with standard PNG `pHYs` DPI chunk injection (and browser Canvas PNG export with `pHYs`).
- **Web Worker Zero-Copy Pipeline (`seqloom/worker`)**:
  - Dedicated Web Worker + `AlignmentWorkerClient` with generation monotonicity, automatic cancellation of superseded loads, stale-response rejection, and zero-copy `Transferable` delivery of slabs, CSR insertions, compact summaries, and Minimap bitmaps.
- **Dual-LOD Canvas2D Renderer (`seqloom/renderer`)**:
  - Pure `ViewportGeometry`, 56-glyph **Monochrome Alpha Glyph Atlas** (zero rebuilds across palette switches), dual-LOD `MatrixCanvasRenderer` (color-batched `fillRect` + glyph compositing for `>= 4px`; reusable `Uint32Array` `ImageData` pixel buffer for zoomed-out `< 4px`), independent `OverlayCanvasRenderer`, viewport-clipped `TracksCanvasRenderer` (`Path2D` logos), and `MinimapCanvasRenderer`.
- **Viewer SDK, Web Component, React Wrapper & Offline Studio (`seqloom/viewer`, `seqloom/react`, `apps/studio/`)**:
  - One-line embed `createViewer(el, { source })`, `<seqloom-viewer>` Custom Element (Shadow DOM), dependency-free React lifecycle wrapper, Studio 3-column / Embedded / Compact / Auto responsive layouts, Site Inspector with A3M insertion pagination, keyboard navigation, Light/Dark CSS tokens, EN/ZH i18n, `ViewState@1` persistence, and zero-network offline single-file HTML Studio (`npm run build:studio`).
- **Stateless CLI & Standard MCP Server (`seqloom`, `seqloom-mcp`)**:
  - Unix-friendly `inspect`, `rows`, `resolve`, `stats`, and `export` commands (`--json`, stdin `-`, `.gz`, overwrite guard).
  - Standard MCP JSON-RPC 2.0 stdio server (`seqloom mcp --allow-read <dir> --allow-write <dir>`) with 6 bounded tools, transparent read-only LRU cache (keyed by `realpath + mtimeMs + size`), and realpath/symlink directory sandbox.

## Development & Verification

Requires **Node.js 22.13+**.

```sh
npm install
npm run typecheck      # strict TS + erasableSyntaxOnly
npm test               # all unit, integration, Python CLI, MCP sandbox & Chromium Studio tests
npm run build          # ESM + .d.ts declarations -> dist/
npm run build:studio   # offline single-file HTML -> dist/studio/seqloom-studio.html
npm run bench:bundle   # esbuild minified + gzip size audit
npm run bench:browser  # real Headless Chromium 5k x 2k & 10k x 2k Canvas2D vs SVG benchmark
```

## Quick Usage Examples

### 1. Embed in any Web Page (ESM or `<seqloom-viewer>`)

```ts
import { createViewer } from "seqloom/viewer";

const viewer = createViewer(document.getElementById("msa")!, {
  source: fileOrA3mText,
  format: "a3m",
  presentation: "auto",
  theme: "light",
});
viewer.dispatch({ type: "selection.set", target: { kind: "column", column: 125 }, focus: true });
```

See also [examples/plain-html.html](examples/plain-html.html) for multi-instance `<seqloom-viewer>` usage.

### 2. Stateless CLI (Python / Shell / CI)

```sh
node --experimental-strip-types bin/seqloom.mjs inspect homologs.a3m.gz --format a3m --sha256 --json
node --experimental-strip-types bin/seqloom.mjs resolve homologs.a3m.gz --format a3m --row r1 --col 125 --json
node --experimental-strip-types bin/seqloom.mjs stats homologs.a3m.gz --format a3m --columns 125,126-130 --json
node --experimental-strip-types bin/seqloom.mjs export homologs.a3m.gz --format a3m --out figure.png --dpi 300
```

See [examples/python_cli_harness.py](examples/python_cli_harness.py).

### 3. Standard MCP Server (AI Agents)

```sh
node --experimental-strip-types bin/seqloom.mjs mcp --allow-read ./inputs --allow-write ./outputs
```

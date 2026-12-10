# SeqLoom

A host-agnostic, high-performance, and scientifically rigorous multiple sequence alignment (MSA) engine, embeddable viewer SDK, and standalone Studio for analysis and publication-quality figures.

**License:** MIT · **Architecture:** [docs/DESIGN.md](docs/DESIGN.md)

## Implemented in M1

- **Pure Zero-Dependency Core (`seqloom/core`)** — works identically in Browser, Web Worker, and Node 22+:
  - Single-pass **Row-Slab `Uint8Array`** matrix (`1,024` rows/slab) + **CSR TypedArray `InsertionStore`** (zero per-insertion JS objects, 100% Web Worker `Transferable`).
  - Four protein MSA formats: **A3M** (including ColabFold `#len1,len2` multimer headers, MMseqs2 `\0` blocks, and `.` diagnostics), **Aligned FASTA**, **Clustal/MUSCLE**, and **Stockholm 1.0** (with automatic `#=GC SS_cons` & `#=GR SS` interval track extraction), plus native **`.gz` streaming decompression**.
  - Exact 1-based bidirectional local coordinates (`matchColumn` ↔ `residuePosition` ↔ `insertion boundary + offset`) with an on-demand 64-row LRU cache (`< 1 MiB`) and copy-free row/column `Projection`.
  - Unweighted column statistics with explicit denominators, **occupancy-weighted Sequence Logo** default (eliminating 99.9% gap-column artifacts), pairwise identity/coverage, and A3M insertion statistics.
  - Three structured Track kinds (`scalar`, `interval`, `marker`) with WT residue & digest validation, plus Tier 1–3 protein color palettes (Clustal, ClustalX, Taylor, Zappo, Hydrophobicity, Charge, Polarity, Conservation, Identity, BLOSUM62).
- **Publication-Quality Export (`seqloom/export`)**:
  - Pure zero-DOM `FigureSpec@1 -> SVG` with pre-normalized geometric `<path>` Sequence Logo glyphs, non-contiguous column break markers, physical `mm` sizing, and strict XML escaping.
  - Headless 300/600/1200 DPI PNG export via optional `@resvg/resvg-js` with standard PNG `pHYs` physical DPI chunk injection.
- **Stateless CLI (`seqloom`)**:
  - Unix-friendly `inspect`, `rows`, `resolve`, `stats`, and `export` commands with `--json` output, stdin (`-`) and `.gz` support for Python/R/Shell/CI/Agent workflows.

- **Web Worker Zero-Copy Pipeline (`seqloom/worker`)**:
  - Dedicated Web Worker entrypoint ([src/worker/entry.ts](src/worker/entry.ts)) + [`AlignmentWorkerClient`](src/worker/client.ts) with generation monotonicity, automatic cancellation of superseded loads, stale-response rejection, and zero-copy `Transferable` delivery of Row-Slabs, CSR insertions, compact column summaries, and Minimap RGBA bitmaps.
- **Canvas2D Three-Layer Decoupled Renderer (`seqloom/renderer`)**:
  - Pure `ViewportGeometry` (virtual scrolling, non-contiguous column breaks, focal zoom, hit-testing), **Monochrome Alpha Glyph Atlas** (56 glyphs `< 64 KiB`, zero rebuilds across palette switches), dual-LOD `MatrixCanvasRenderer` (color-batched `fillRect` + glyph compositing for `cellWidth >= 4px`; reusable `Uint32Array` `ImageData` pixel buffer for zoomed-out `< 4px`), independent `OverlayCanvasRenderer`, viewport-clipped `TracksCanvasRenderer` (geometric `Path2D` Sequence Logos), and `MinimapCanvasRenderer`.

## Development

Requires **Node.js 22.13+**.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run bench:bundle   # esbuild min + gzip size audit
npm run bench:browser  # real Headless Chromium 5k x 2k & 10k x 2k Canvas2D vs SVG benchmark
```

## Quick CLI Examples

```sh
# Inspect an alignment (.a3m, .fasta, .aln, .sto, or .gz)
node --experimental-strip-types bin/seqloom.mjs inspect homologs.a3m.gz --format a3m --sha256 --json

# Resolve match column <-> biological residue position (1-based)
node --experimental-strip-types bin/seqloom.mjs resolve homologs.a3m.gz --format a3m --row r1 --col 125 --json

# Compute column statistics (occupancy-weighted logo by default)
node --experimental-strip-types bin/seqloom.mjs stats homologs.a3m.gz --format a3m --columns 125,126-130 --json

# Export publication-grade SVG or 300 DPI PNG
node --experimental-strip-types bin/seqloom.mjs export homologs.a3m.gz --format a3m --out figure.svg
node --experimental-strip-types bin/seqloom.mjs export homologs.a3m.gz --format a3m --out figure.png --dpi 300
```

## Roadmap

- **M1 (Completed):** Core engine, 4 formats + `.gz`, coordinates, statistics, tracks, palettes, pure SVG/PNG export, stateless CLI.
- **M2 (Completed):** Web Worker zero-copy pipeline, Canvas2D dual-LOD renderer (Monochrome Glyph Atlas + `ImageData` overview + Overlay + Tracks + Minimap), bundle audit, and real Chromium 5k×2k / 10k×2k benchmarks.
- **M3 (Next):** Embeddable `<seqloom-viewer>` SDK, `ViewerController`, Studio 3-column / Embedded / Compact layouts, `ViewState@1`, offline HTML.
- **M4:** Optional standard MCP Server (JSON-RPC 2.0 + read-only LRU cache + directory sandbox) and npm release engineering.

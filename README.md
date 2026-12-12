# SeqLoom

**Explore protein sequence alignments. Connect biological evidence. Create publication-quality figures.**

SeqLoom is a host-agnostic multiple sequence alignment (MSA) visualization and analysis toolkit. Use it as a standalone, offline scientific workbench, embed it in your own application, or call its scientific engine from scripts and AI agents.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.13%2B-339933)](https://nodejs.org/)
[![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)](https://github.com/2333sky/SeqLoom/pull/1)
[![CI](https://github.com/2333sky/SeqLoom/actions/workflows/ci.yml/badge.svg)](https://github.com/2333sky/SeqLoom/actions/workflows/ci.yml)

[Quick start](#quick-start) · [Studio](#1-standalone-studio) · [Embed](#2-embed-in-your-application) · [CLI](#3-command-line-interface) · [MCP](#4-ai-agents-and-mcp) · [Scientific model](#scientific-model) · [Roadmap](#project-status-and-roadmap)

> **Alpha development:** The current source tree contains the engine, renderer, Studio, SDK, CLI and MCP server. The package is not published to npm; APIs and distribution details may change. See [alpha validation and limits](docs/stabilization-gates.md).

## Live demo & screenshots

**[Open SeqLoom Studio online](https://2333sky.github.io/SeqLoom/)** — GitHub Pages deployment is configured; the link becomes available after Pages is enabled and the deployment workflow succeeds on `main`. The hosted demo is the same standalone Studio as the local build, not a mockup. It runs in the browser with a bundled synthetic alignment; no server-side analysis or file upload is required by the Studio.

<!-- studio-screenshots:start -->
### Studio — light theme

![SeqLoom Studio light theme: three-column alignment viewer with sequence logo, conservation, DMS site markers and a site inspector with annotation values](docs/assets/studio-light.png)

<details>
<summary>Dark theme</summary>

![SeqLoom Studio dark theme with the same synthetic alignment and selected site](docs/assets/studio-dark.png)

</details>

*Actual Chromium screenshots of the built Studio, using the bundled synthetic A3M and demonstration annotations. No biological measurement is implied by the example.*
<!-- studio-screenshots:end -->

See [demo deployment and screenshot instructions](docs/DEMO.md) for the current preview process.

Use **Project** to save a portable `.seqloom` file or a lightweight project without the alignment. Drop a project onto Studio to restore it. Full projects include the entire original file, including hidden data and other blocks. [Project format and sharing guide](docs/projects.md).

Open **Workbench** to filter rows, select sites, import annotations, preview publication figures and restore sessions or panel layouts. See the [Studio workflow guide](docs/studio-workflows.md), [sample TSV](examples/annotations.tsv) and [dual-view demo](https://2333sky.github.io/SeqLoom/shared-views.html).

## Why SeqLoom?

- **Scientifically meaningful coordinates.** Match columns, biological residue positions and A3M insertion boundaries are distinct. Versioned alignment and sequence identities help prevent applying annotations to the wrong scientific object.
- **Clean, interactive alignments.** Explore large MSAs with Canvas rendering, sequence logos, coverage, conservation, an auto-hiding minimap, filtering and a site inspector. The Apple-style interface uses system fonts, grouped cards, a translucent toolbar and light/dark themes. Each site with one or more variants has a single dot. Click it to see all annotations and values in the inspector. Shift-click a range or Ctrl/Cmd-click individual columns, then choose Apply to filter. Preserve A3M insertions without expanding the entire matrix.
- **Integrative annotations.** Overlay secondary structure, confidence scores, mutation markers and other external experimental or computational results with explicit coordinate bindings.
- **Research-ready figures.** Export vector SVG and high-resolution PNG, including non-contiguous column selections, for manuscripts and presentations.
- **Host-independent by design.** No dependency on Pi-Science, a specific UI framework or an agent runtime. All interfaces use the same scientific core.

## Choose your interface

| Interface | Best for | Entry point |
| --- | --- | --- |
| **Studio** | Interactive exploration and figure preparation without a server | Offline single-file HTML |
| **Viewer SDK** | Web apps, scientific workbenches and custom host integrations | `seqloom/viewer` |
| **Web Component / React** | Framework-agnostic HTML or React applications | `<seqloom-viewer>` / `seqloom/react` |
| **Core & parsers** | Programmatic analysis without a browser or DOM | `seqloom/core`, `seqloom/parsers` |
| **CLI** | Python, R, Shell, notebooks and batch pipelines | `seqloom` |
| **MCP server** | MCP-compatible AI agents and harnesses | `seqloom mcp` |

## Quick start

**Requirements:** Node.js 22.13 or newer, npm, and a modern browser for Studio. Headless PNG export uses the optional `@resvg/resvg-js` dependency.

Build from source:

```sh
git clone https://github.com/2333sky/SeqLoom.git
cd SeqLoom
npm ci
npm run build
npm run build:studio
```

### 1. Standalone Studio

Open **`dist/studio/seqloom-studio.html`** directly in your browser after building. The single-file Studio includes an embedded Worker and needs no application server or network access for local alignment analysis.

| Presentation | Layout |
| --- | --- |
| **Studio** | Full three-column workbench: controls, alignment and site inspector |
| **Embedded** | Viewer with reduced surrounding controls |
| **Compact** | Alignment-first layout for narrow panels |
| **Auto** | Responds to the available container width |

The built-in demo uses synthetic data. Import your own protein MSA to explore residues, compare homologs, inspect insertions, configure annotation tracks and export figures.

### 2. Embed in your application

For linked scientific panels, dynamically import `mountMsa` from `seqloom/host`. It accepts binary data, an optional reference binding, a cancellation signal and a view snapshot. See the [Pi-Science integration guide](docs/pi-science.md) and [typed example](examples/pi-science.ts).

The SDK can be controlled programmatically, regardless of the host framework. The example below assumes the package is available in your local project (see [local packaging](#local-packaging-preview)).

```html
<div id="msa" style="width: 100%; height: 560px;"></div>
```

```ts
import { createViewer } from "seqloom/viewer";

const viewer = createViewer(document.getElementById("msa")!, {
  presentation: "auto",
  theme: "light",
});

const unsubscribe = viewer.subscribe((event) => {
  if (event.type === "selection.changed") {
    console.log(event.selection);
  }
});

// Load before issuing coordinate-dependent commands.
await viewer.dispatch({
  type: "load",
  source: ">WT\nACDEFG\n>homolog\nACgggDEFG\n",
  options: { format: "a3m" },
});

viewer.dispatch({
  type: "selection.set",
  target: { kind: "column", column: 3 },
  focus: true,
  emit: false,
});

// On host unmount:
// unsubscribe();
// viewer.dispose();
```

Programmatic selection is silent by default to prevent feedback loops between linked viewers. The SDK also exposes theme tokens, track management, state export/restore, SVG/PNG export and Worker configuration.

At mount, the Viewer checks whether a tiny default Canvas 2D can be read. If it cannot, but a canvas created with `willReadFrequently` can, the Viewer uses that browser hint for its matrix, glyph atlas and minimap as a fallback. This can select software rendering and affect performance. If neither mode permits readback, it retains the browser default; PNG export may still fail. PNG export requests the readback hint for its own temporary canvas.

The React wrapper updates `source`, `format`, `tracks`, `presentation`, `theme`, `themeTokens`, `palette` and callbacks after mount. `worker`, `locale` and `features` are mount-time options; remount to change them. Theme token updates merge into the existing inline tokens; remount to remove an individual token. Tracks are validated again when a model becomes ready. A reused model-local track is rejected if it was previously attached to a different parsed alignment; bind reusable tracks to an explicit alignment or sequence identity, or supply a new model-local track for the new model.

The unbundled ESM Viewer resolves its default module Worker relative to the installed package. Bundlers may relocate the Viewer without copying that Worker. In that case, bundle/copy `seqloom/worker/entry` as a separate asset and pass `worker: () => new Worker('/assets/seqloom-worker.js', { type: 'module' })`. Pass `worker: 'none'` for in-process parsing when CSP prohibits Workers. A Worker constructor failure falls back to in-process parsing; an asynchronous Worker startup/execution error is reported to the host, not silently retried. The offline Studio embeds its Worker as a Blob and therefore requires `worker-src blob:` if a CSP is applied.

For a working plain-browser example, build the project and serve the repository root with a static HTTP server (for example, `python3 -m http.server 8000`), then open `http://localhost:8000/examples/plain-html.html`.

- [Plain HTML / Web Component multi-instance example](examples/plain-html.html)
- [Viewer public types and events](src/viewer/types.ts)
- [React wrapper](src/react/index.ts)

### 3. Command-line interface

After `npm run build`, the CLI runs on standard Node.js. It accepts local files, gzip-compressed files and stdin (`-`).

Try this minimal A3M without downloading a dataset:

```sh
printf '>WT\nACDEFG\n>homolog\nACgggDEFG\n' | \
  node bin/seqloom.mjs resolve - --format a3m --row r1 --col 3 --json
```

The third match column of the homolog is **D**, at biological residue position **6** because its three lowercase insertion residues are retained.

For your own file:

```sh
node bin/seqloom.mjs inspect homologs.a3m.gz --format a3m --sha256 --json
node bin/seqloom.mjs rows homologs.a3m.gz --format a3m --limit 20 --json
node bin/seqloom.mjs resolve homologs.a3m.gz --format a3m --row r1 --col 125 --json
node bin/seqloom.mjs stats homologs.a3m.gz --format a3m --columns 125,126-130 --json
node bin/seqloom.mjs export homologs.a3m.gz --format a3m --out figure.svg
node bin/seqloom.mjs export homologs.a3m.gz --format a3m --out figure.png --dpi 600
```

The CLI is stateless and JSON output can be consumed by any language with subprocess support. For an actual Python integration, see [examples/python_cli_harness.py](examples/python_cli_harness.py).

### 4. AI agents and MCP

SeqLoom exposes file-level scientific operations over MCP JSON-RPC 2.0 stdio. It supports protocol versions `2024-11-05` and `2025-03-26`.

Start the server after building (the authorized directories must exist):

```sh
mkdir -p inputs outputs
node bin/seqloom.mjs mcp --allow-read ./inputs --allow-write ./outputs
```

Example configuration for a client that uses the common `mcpServers` configuration convention. Replace the absolute paths with your own:

```json
{
  "mcpServers": {
    "seqloom": {
      "command": "node",
      "args": [
        "/absolute/path/to/SeqLoom/bin/seqloom.mjs",
        "mcp",
        "--allow-read", "/absolute/path/to/inputs",
        "--allow-write", "/absolute/path/to/outputs"
      ]
    }
  }
}
```

| MCP tool | Operation |
| --- | --- |
| `inspect_alignment` | Inspect format, dimensions, diagnostics and source identity |
| `query_rows` | Search, sort and page through sequence rows |
| `resolve_coordinate` | Convert match-column and biological-residue coordinates |
| `query_statistics` | Query column and insertion statistics |
| `validate_track` | Check annotation identity and coordinate compatibility |
| `export_figure` | Generate SVG or PNG within an authorized output directory |

Multi-step clients can pass `expectedSourceSha256` and `blockIndex` to pin the input identity. The read-only cache uses content SHA-256, format and block index rather than file timestamps alone.

MCP is optional: non-MCP harnesses can use the CLI or ESM API. These file-based operations do not directly control a running browser Viewer; interactive control belongs to the host's SDK integration.

**Security boundary:** The MCP server enforces configured read/write directory restrictions and atomic output commits. These are application-level controls, not a replacement for OS/container isolation in untrusted or multi-tenant environments. Stdio accepts up to four concurrent tool calls and 32 queued calls. Cancellation is processed independently of the queue and is checked during file reads, around synchronous computation, and before output commit. Synchronous JavaScript and the atomic commit cannot be interrupted mid-operation; cancellation received after the commit is too late to undo the file. Slow stream producers should support cancellation for prompt resource cleanup. Input defaults include a 512 MiB raw and decompressed limit and a 16 Mi-character maximum A3M/FASTA line.

### Embed just the column filter

The experimental `seqloom/headless` entry provides a controller without mounting the Viewer. The `seqloom/components` entry provides the same column control used by Studio. Supply a container such as `<div id="columns"></div>`. Standalone controls use native HTML and inherit host styling.

```ts
import { ViewerController } from "seqloom/headless";
import { mountColumnFilter } from "seqloom/components";

const controller = new ViewerController();
const filter = mountColumnFilter(document.getElementById("columns")!, { controller });
await controller.load(">a\nACDEFG\n>b\nA-D-FG\n", { format: "fasta" });
controller.dispatch({ type: "setFilter", filter: { maxGapFraction: 0 } });
console.log(controller.exportSvg().metadata.renderedColumns); // 4

// On host unmount
filter.dispose();
controller.dispose();
```

With an existing Viewer, pass `viewer.controller` and let the Viewer own its lifetime. Each control removes only its own DOM and subscription. The controller synchronizes applied filters across controls. Enter or Apply commits both fields. Reset clears both column conditions and preserves row filters. Use 1-based inclusive ranges such as `2-4,8,12-14`. Overlaps count once, in alignment order. The maximum gap fraction uses all original rows and includes the threshold. Empty results cannot be exported unless an explicit override supplies a nonempty range.

### Embed a matrix and a separate filter

Use one controller per matrix. Give the matrix host an explicit height and width. The matrix owns its canvases and viewport sizing. The host owns the controller. The two containers below can be anywhere in the same document.

```ts
import { ViewerController } from "seqloom/headless";
import { mountColumnFilter } from "seqloom/components";
import { mountAlignmentMatrix } from "seqloom/matrix";

const controller = new ViewerController();
const matrix = mountAlignmentMatrix(document.getElementById("matrix")!, { controller });
const filter = mountColumnFilter(document.getElementById("filters")!, { controller });
await controller.load(">a\nACDEFG\n>b\nA-D-FG\n", { format: "fasta" });

// On unmount
matrix.dispose();
filter.dispose();
controller.dispose();
```

The experimental matrix entry supports wheel scrolling, Ctrl or Cmd with wheel to zoom, cell selection and keyboard navigation. Its resize observer handles changes in host size. Call `matrix.resize()` for a manual refresh. A full Viewer already owns a matrix. To create a second independent view, load the same model into another controller. Keep the model's buffers live until all views have finished using it.

Run `npm run build:studio` and open `dist/studio/shared-views.html` for an offline example. [Example source](examples/shared-views.ts) shows two controllers sharing one synthetic alignment. The second starts with a disjoint column filter.

## Scientific model

### Supported inputs

| Format | Notes |
| --- | --- |
| A3M | Lowercase insertions, ColabFold header metadata, MMseqs2 multi-block files |
| Aligned FASTA | Aligned sequences; lowercase residues remain match residues |
| Clustal / MUSCLE | Interleaved protein alignments |
| Stockholm 1.0 | Includes supported `SS_cons` and `GR SS` secondary-structure tracks |
| gzip (`.gz`) | Compressed input for the supported formats |

SeqLoom currently targets **protein** MSAs. It visualizes existing alignments and annotations; it is not an alignment algorithm, structure predictor or DSSP calculator. Use explicit `format: "a3m"` or `format: "fasta"` when format detection is ambiguous.

Explicit A3M and aligned FASTA support single-pass streaming, including incremental raw hashing. Auto detection, Clustal and Stockholm currently use bounded buffering.

`source.chainMetadataStatus` is `absent`, `unverified`, `valid` or `invalid`. `valid` means that the two header arrays contain the same number of positive safe integers within the configured width limit and that the sum of **unique-chain** lengths equals the alignment width. Cardinalities describe copies and are not multiplied into that width. This is a structural check, not biological confirmation of the chain identities. Treat `chainLengths` and `chainCardinality` as untrusted header values unless the status is `valid`; invalid metadata produces diagnostics while the MSA remains available. Legacy transfer data without a status is `unverified` when it contains chain values.

`AlignmentModel.insertionStore` returns a snapshot. The explicitly unsafe borrowed view is for trusted read-only algorithms and must never be mutated, transferred or retained after model transfer. Constructing a model from transferable data takes ownership and detaches the supplied buffers; `toTransferable()` moves them out without copying the matrix and invalidates scientific queries on the original model. Metadata remains readable. Do not share or reuse the transferred views.

Embedded track metadata must be JSON-compatible. Typed-array metadata is converted to frozen number arrays so callers cannot mutate a model through an annotation buffer; `DataView`, raw `ArrayBuffer` and non-plain objects are rejected.

### A3M: preserve biology, keep the matrix clean

```text
Input:
>WT
ACDEFG
>homolog
ACgggDEFG

Match column:    1 2 3 4 5 6
WT:              A C D E F G
homolog:         A C D E F G
Insertion:           ggg     (after match column 2)

homolog D: match column 3, biological residue 6
```

Match columns and residue positions are 1-based; insertion boundaries run from 0 to alignment width, and insertion offsets are 1-based. Internal row indices are 0-based. A gap does not represent a biological residue. Hidden insertions still contribute to the true residue numbering.

The optional insertion-frequency track is off by default. Enable it in the Studio Tracks panel or dispatch `track.setBuiltIn` with `id: "insertion"`. Insertion details and residue coordinates remain available when the track is hidden.

The Studio export panel accepts 300, 600 or 1200 DPI PNG, white/transparent/dark backgrounds, an optional physical width, row IDs and 1-based match-column ranges such as `1-20,35-40`. Empty row and column fields use the current projection; explicit fields override it. Alternatively, select “Export current selection” for the selected row, column or cell; unselected dimensions retain the current projection, including non-contiguous column filters. Clear explicit row and column fields when using this option. Hidden selections and insertion boundaries are rejected because a boundary is not a match column. Oversized PNGs are rejected instead of silently changing the requested physical dimensions. The same controls are available programmatically through `FigureSpec`; `controller.selectionFigureOptions()` supplies the selection overrides for SVG or PNG export. CLI and MCP can accept a spec and validated TrackSpec JSON.

### Identity-aware annotation tracks

| Identity | Meaning |
| --- | --- |
| Raw source SHA-256 | Original file bytes, including compression |
| Parsed alignment identity (`seqloom-record@2`) | Scientific records, matrix, insertions, format/block, chain metadata and embedded tracks |
| Sequence identity (`protein-ungapped@1`) | Normalized biological sequence, including A3M insertion residues |

External `TrackSpec@1` annotations support scalar, interval and marker data. A sequence-bound residue annotation can be reprojected across different alignments of the same sequence. Match-column and insertion-boundary annotations require the appropriate alignment identity for cross-model binding. Model-local tracks are intended for the current alignment only; not every coordinate/kind combination is supported.

Use `validateTrack` before consuming external data. State restoration reports identity mismatches, unverified identities and version conflicts rather than silently guessing.

The core computes unweighted amino-acid frequencies, conservation/entropy, pairwise identity and coverage, insertion statistics and occupancy-weighted sequence logos with explicit denominators. These are descriptive alignment statistics, not phylogenetically weighted evolutionary estimates.

## Architecture

```mermaid
flowchart TD
    A[Standalone Studio] --> V[Viewer SDK]
    B[Web app / custom host] --> V
    C[Python / R / pipeline] --> L[CLI]
    D[Agent harness] --> M[MCP stdio]
    V --> W[Web Worker + Canvas renderer]
    V --> E[Scientific Core]
    W --> E
    L --> E
    M --> E
    V --> F[Figure export]
    L --> F
    M --> F
    F --> E
```

The scientific core has no runtime framework dependency. The renderer uses compact typed-array row slabs, sparse CSR insertions, viewport clipping, a monochrome glyph atlas and two zoom-dependent rendering paths. Workers handle background parsing and statistics by default where supported. SVG export remains independent of the interactive Canvas renderer.

Pi-Science is one possible external consumer, not a dependency or an architectural prerequisite.

Full requirements and design decisions: [docs/DESIGN.md](docs/DESIGN.md).

## Development and verification

```sh
npm ci
npm run typecheck
npm run build
npm run build:studio
npm test
npm run test:package
npm run bench:bundle
npm run bench:shared
npm run bench:browser
npm run bench:safari # macOS with Safari Remote Automation enabled
```

The browser benchmark requires a compatible Chromium environment; the Safari variant uses the installed macOS Safari and `safaridriver`. It verifies plain-canvas readback and painted Viewer pixels before measuring interaction, and also measures the real Pfam PF02294 Stockholm fixture with its embedded annotations; its provenance is in `tests/fixtures/README.md`. Set `SEQLOOM_BENCH_OUTPUT` to save JSON results. Linux Chromium additionally samples summed resident memory across the browser process tree, including renderers hosting Workers; shared pages may be counted more than once and brief spikes may be missed. Phase samples include before loading, first and second viewer loads, interaction and disposal. Phase start snapshots include summed PSS when readable; unavailable values are null. The baseline already includes generated input, and post-disposal is an immediate observation without forced garbage collection, not proof of eventual memory recovery. Phase values are in KiB and are not device budgets. Synchronous drawing microbenchmarks and actual Viewer `requestAnimationFrame` intervals are reported separately; neither establishes production performance on every device. CI runs both browser benchmarks and retains their results as artifacts when the corresponding runner succeeds.

[CI workflow](.github/workflows/ci.yml) · [Actions runs](https://github.com/2333sky/SeqLoom/actions) · [Tests](tests/) · [Benchmarks](benchmarks/)

The current gzip budgets are <15 KiB for the renderer entry and <50 KiB for the full Viewer entry, with the Worker and export reported separately. The Viewer is measured as one bundled entry including parsing, SVG/PNG support and UI; lazy chunks are not omitted to satisfy the budget. The independently loaded Worker and optional native PNG dependency are additional to this entry-point measurement. End-to-end performance, memory and target-browser acceptance remain release gates.

### Local packaging preview

The package exports compiled ESM and TypeScript declarations. It is still marked private and is not published to npm.

```sh
npm pack
```

`npm run test:package` installs a real tarball into an empty project and checks Node ESM, declarations, CLI/MCP agreement, an esbuild React consumer, and Worker assets. With `CHROME_PATH` set to a Chromium executable (or `/usr/bin/google-chrome` installed), it also runs the installed default, injected and Blob Workers, Web Component, bundled React consumer and a `worker-src 'none'` CSP case. It does not prove every bundler or CSP configuration. Do not assume a registry install of `seqloom` is available; package naming and the `private` flag still require a release decision.

## Project status and roadmap

SeqLoom is an independent Alpha-stage project evolving from Pi-MSA Studio.

| Implemented foundation | Remaining stabilization |
| --- | --- |
| Four parsers, typed alignment model, buffer ownership and identity-aware coordinates | Biological validation of chain metadata and broader real-data regression |
| Worker-backed Canvas Viewer, standalone Studio and SDK | Verified Safari/WKWebView and physical-device benchmarks, full memory accounting and cross-host regression |
| Vector SVG and high-resolution PNG export | Real-data figure regression and annotation import |
| Stateless CLI, bounded MCP stdio and independent installation checks | Shared-directory OS isolation, target-browser acceptance and remaining release gates |

See [alpha validation and distribution limits](docs/stabilization-gates.md) and the [macOS benchmark](docs/benchmarks/2026-12-12-macos.md).

Contributions and reproducible bug reports are welcome. For scientific-coordinate issues, include a minimal alignment, the explicit input format, the relevant row/column or residue, and the expected and observed result. For integration issues, include your host environment and invocation method.

## License

[MIT](LICENSE).

### Composable panels

Import `mountSiteInspector`, `mountColumnRuler`, `mountSequenceList`, `mountTracks`, `mountMinimap` and `mountReferenceSelector` from `seqloom/workbench`. Each takes a container and `{controller}` and returns a disposable handle. Keep the ruler and tracks aligned to the left edge of the matrix. Pass `trackIds: ["logo"]` to restrict a track panel to the active logo band. Use the host's styles for standalone panels.

`createReactWidget(React, mountSiteInspector)` returns a component accepting a controller prop. `registerWidgetElement("msa-inspector", mountSiteInspector)` defines a custom element whose controller property can be assigned before or after insertion. `createWidgetRegistry()` accepts trusted host functions only. Its register method returns a deregistration function. Dispose existing mounts separately.

`linkViews([a, b], {selection:true, reference:true, viewport:false})` links user selections and reference changes on the same model object. Programmatic selections are silent unless explicitly emitted. Enable viewport linking for equal row and column projections. Dispose the group to unlink it. The offline example demonstrates independent views.

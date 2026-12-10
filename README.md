# SeqLoom

**Explore protein sequence alignments. Connect biological evidence. Create publication-quality figures.**

SeqLoom is a host-agnostic multiple sequence alignment (MSA) visualization and analysis toolkit. Use it as a standalone, offline scientific workbench, embed it in your own application, or call its scientific engine from scripts and AI agents.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.13%2B-339933)](https://nodejs.org/)
[![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)](https://github.com/2333sky/SeqLoom/pull/1)
[![CI](https://github.com/2333sky/SeqLoom/actions/workflows/ci.yml/badge.svg)](https://github.com/2333sky/SeqLoom/actions/workflows/ci.yml)

[Quick start](#quick-start) · [Studio](#1-standalone-studio) · [Embed](#2-embed-in-your-application) · [CLI](#3-command-line-interface) · [MCP](#4-ai-agents-and-mcp) · [Scientific model](#scientific-model) · [Roadmap](#project-status-and-roadmap)

> **Alpha development:** The current source tree contains the engine, renderer, Studio, SDK, CLI and MCP server. The package is not published to npm; APIs and distribution details may change. See [Issue #2](https://github.com/2333sky/SeqLoom/issues/2) for outstanding release gates.

## Live demo & screenshots

**[Open SeqLoom Studio online](https://2333sky.github.io/SeqLoom/)** — GitHub Pages deployment is configured; the link becomes available after Pages is enabled and the deployment workflow succeeds on `main`. The hosted demo is the same standalone Studio as the local build, not a mockup. It runs in the browser with a bundled synthetic alignment; no server-side analysis or file upload is required by the Studio.

<!-- studio-screenshots:start -->
### Studio — light theme

![SeqLoom Studio light theme: three-column alignment viewer with sequence logo, conservation, labeled DMS variant tracks and a site inspector with annotation values](docs/assets/studio-light.png)

<details>
<summary>Dark theme</summary>

![SeqLoom Studio dark theme with the same synthetic alignment and selected site](docs/assets/studio-dark.png)

</details>

*Actual Chromium screenshots of the built Studio, using the bundled synthetic A3M and demonstration annotations. No biological measurement is implied by the example.*
<!-- studio-screenshots:end -->

See [demo deployment and screenshot instructions](docs/DEMO.md) for the current preview process.

## Why SeqLoom?

- **Scientifically meaningful coordinates.** Match columns, biological residue positions and A3M insertion boundaries are distinct. Versioned alignment and sequence identities help prevent applying annotations to the wrong scientific object.
- **Clean, interactive alignments.** Explore large MSAs with Canvas rendering, sequence logos, coverage, conservation, an auto-hiding minimap, filtering and a site inspector. The Apple-style interface uses system fonts, grouped cards, a translucent toolbar and light/dark themes. Annotation tracks render labeled variant pills (e.g. DMS `K11A`), and the inspector lists per-site values such as pLDDT and ΔΔG. Preserve A3M insertions without expanding the entire matrix.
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

**Security boundary:** The MCP server enforces configured read/write directory restrictions and atomic no-overwrite creation. These are application-level controls, not a replacement for OS/container isolation in untrusted or multi-tenant environments. Cancellation through stdio and resource hardening remain tracked in Issue #2.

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

Explicit A3M and aligned FASTA support single-pass streaming, including incremental raw hashing. Auto detection, Clustal and Stockholm currently use bounded buffering. Chain metadata is not yet a validated chain-level mapping contract.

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
npm run bench:bundle
npm run bench:browser
```

The browser benchmark requires a compatible Chromium environment. It distinguishes synchronous drawing microbenchmarks from actual Viewer requestAnimationFrame intervals; neither alone establishes production performance on every device.

[CI workflow](.github/workflows/ci.yml) · [Actions runs](https://github.com/2333sky/SeqLoom/actions) · [Tests](tests/) · [Benchmarks](benchmarks/)

The current gzip budgets are 15 KiB for the renderer entry and 45 KiB for the full Viewer entry, with Worker and export reported separately. These are entry-point audit budgets, not the total network transfer size. End-to-end performance, memory and target-browser acceptance remain release gates.

### Local packaging preview

The package exports compiled ESM and TypeScript declarations. It is still marked private and is not published to npm.

```sh
npm pack
```

The tarball is intended for local integration experiments. Installing and testing it from independent consumer projects, including default Worker asset resolution with bundlers, remains part of the release checklist. Do not assume a registry install of `seqloom` is available.

## Project status and roadmap

SeqLoom is an independent Alpha-stage project evolving from Pi-MSA Studio.

| Implemented foundation | Remaining stabilization |
| --- | --- |
| Four parsers, typed alignment model and identity-aware coordinates | Model buffer ownership and multimer metadata validation |
| Worker-backed Canvas Viewer, standalone Studio and SDK | Longer browser benchmarks, React source/track lifecycle and cross-host regression |
| Vector SVG and high-resolution PNG export | Legacy Studio feature and real-data figure regression |
| Stateless CLI and MCP stdio tools | Cancellation, bounded resources and independent client/installation tests |

Follow [Issue #2 — stabilization and host-agnostic SDK release gates](https://github.com/2333sky/SeqLoom/issues/2) for the outstanding work. A green CI is not equivalent to a completed production release.

Contributions and reproducible bug reports are welcome. For scientific-coordinate issues, include a minimal alignment, the explicit input format, the relevant row/column or residue, and the expected and observed result. For integration issues, include your host environment and invocation method.

## License

[MIT](LICENSE).

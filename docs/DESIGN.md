# SeqLoom — architecture baseline

Status: agreed direction; implementation incremental. SeqLoom is independent of Pi-Science.

## Product boundary

- Engine: protein alignment parsing, compact matrix, insertion storage, coordinates, statistics. No DOM, React, Agent or platform persistence.
- Viewer SDK: one controller per instance, shared data for its components; Studio / Embedded / Compact / Auto presentation modes preserve selection, scroll, filtering and reference state.
- Studio: retain the original three-column controls / matrix / inspector design; local import, tracks, export, offline operation.
- Pi-Science adapter lives in the host repository. It maps data access, theme, status, selection and persisted settings to ViewerHost. Scientific reference identity and verified source/reference mappings are owned by the host; changing the display reference must not change the canonical anchor.

## A3M and tracks

Recognize A3M and aligned FASTA separately; explicit format resolves ambiguity. Preserve lowercase insertions at match-column boundaries 0..L. Default matrix is clean: no per-cell badges or global expansion. Optional aggregated insertion-frequency and length tracks plus local inspector show actual sequences without implying an alignment among insertions. Biological positions include insertion residues, gaps do not. Public columns/residues are 1-based; row indices 0-based.

Protein only initially. Unknown/ambiguous residues are retained, excluded from standard amino-acid frequency. Valid and non-gap coverage use all rows as denominator; entropy uses standard residues only and is null for no valid residues. No claim of evolutionary weighting.

## Rendering / integration

Worker streaming and transferable Uint8Array; viewport-clipped Canvas + Glyph Atlas and independent selection overlay. SVG remains the publication export path. Use a shared layout/coordinate projection for display and export. The track system supports trusted built-in or build-time extension types (numeric, text, interval, secondary structure, mutation); no untrusted runtime JS. External tracks require source/reference identity and explicit coordinate space.

## Milestones

1. Baseline migration: preserve legacy Studio and its regression fixtures after source/asset rights review; establish CI, source provenance and license.
2. Engine: A3M and aligned FASTA, Clustal and Stockholm parity, typed coordinates, per-row statistics, streaming/cancellation, reference identity and truth fixtures.
3. Rendering: compare Canvas with legacy virtual SVG on identical data/viewport. Report load-to-interactive, peak memory, frame-time percentiles and selection latency in Chromium and target WKWebView. Test 5k x 2k and 10k x 2k; target >=50 and >=55 FPS respectively, not yet demonstrated.
4. SDK: independent controller and presentation modes, theme tokens, track registry, accessible interactions, state restoration, SVG/PNG export parity, multiple instance tests.
5. Host: pinned sources and versioned mapping, MSA/Mol*/Table round trips with curated truth data and explicit unmapped/ambiguous/stale diagnostics. No host dependencies in the engine.

## Current slice

Initial synchronous, in-memory A3M/FASTA parser, typed matrix, local coordinate conversion and unweighted column/insertion statistics. Explicitly rejects dot/stop and unsupported characters, duplicate IDs and ragged match widths. No Worker, automatic sniffing, Clustal/Stockholm migration, canonical identity, rendering, SDK, release or production performance claims. Coordinate lookup is currently linear in row width; add indexed lookup and resource bounds before large-scale production use. Existing Studio is not part of this commit. License and package registry publication remain undecided.

# Issue #2 stabilization status

This document records the scope of the current stabilization work. It is not a release certification and does not close Issue #2.

## Implemented and exercised

- MCP stdio processes cancellations independently, limits active calls and queued calls, rejects duplicate active IDs, and stages output before an atomic commit. Cancellation is cooperative: synchronous computation and the final filesystem operation cannot be preempted once running. Directory restrictions are application-level controls; use OS/container isolation for untrusted shared directories.
- Alignment buffers are transferred by ownership, normal insertion-store reads return copies, and coordinate/sequence-identity caches have explicit bounds. The borrowed zero-copy API is unsafe by contract. Constructors detach the supplied backing buffers.
- The React wrapper tests execute real React DOM lifecycles, including StrictMode, asynchronous source changes, pending cancellation, track revalidation and disposal. `locale`, `features` and `worker` are mount-time options.
- ColabFold metadata has explicit structural validity status. Header validity does not establish biological chain identity. Embedded typed-array metadata is copied to immutable JSON-compatible arrays.
- Raw hashing, input lines and decompression are bounded. Automated tests exercise a stalled source, gzip expansion with peak RSS sampling, wide coordinate caches, long row descriptions, external buffer mutations, output cancellation and a real MCP subprocess.
- An actual package tarball is installed in an empty project to exercise ESM, declarations, CLI, MCP, esbuild/React and Worker assets. When Chromium is available, the same test runs the installed plain module Worker, injected Worker, Blob Worker, Web Component and bundled React consumer. SDK, CLI and MCP are compared on the same nonzero A3M block.
- Synthetic Chromium and macOS Safari WebDriver benchmarks measure 10-second scroll/zoom intervals, selection-to-next-frame delay and two simultaneous instances. Linux Chromium also records long tasks and sampled browser-process-tree RSS; see [the Chromium result](benchmarks/2026-12-11-chromium-rss.md). One [Safari run after the scroll update](benchmarks/2026-12-11-safari.md) exceeded the 50/55 FPS goals at DPR 1; its high-DPR synchronous glyph-drawing benchmark remains much slower, and neither result establishes performance on other devices.
- Real HMMER globin and Biopython Clustal protein alignments are compared with independent Biopython reference hashes, coordinates and counts. Synthetic annotations, non-contiguous projection, SVG, 300/600/1200 DPI transparent PNG and offline `file://` Studio are exercised separately. Fixture provenance and licences are in `tests/fixtures/README.md`.
- Studio exposes optional insertion tracks and publication export controls. Scalar line tracks are not joined across filtered or missing columns; SVG marker labels are escaped and retained. Programmatic scrolling repaints without resetting canvas dimensions and rebuilding layout; browser tests check selection, inspector and zoom updates remain correct.
- The revised gzip audit keeps the Viewer as one full bundle under 50 KiB and the renderer under 15 KiB. The separately loaded Worker and optional native PNG dependency are reported separately.

## Open release gates

- Test the actual target WKWebView and representative physical devices, including high-DPR rendering. Chromium process-tree RSS sums shared pages and is sampled, not a unique physical-memory peak; Safari process memory and Long Tasks are not measured by this collector.
- Compare with the original Pi-MSA v1.2 fixtures and reference outputs, which were not available here. The standalone Studio does not yet import external DSSP/pLDDT/TSV/text annotation files directly; use validated TrackSpec data through the SDK or CLI `--tracks`. The panel's row/column fields are explicit export ranges, not an automatic export of the current cell selection.
- Verify further bundler/CSP and operating-system combinations, especially non-Chromium Worker behavior. The package remains private and the registry name has not been confirmed; neither publication nor release status is implied.

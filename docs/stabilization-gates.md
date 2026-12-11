# Issue #2 stabilization status

This document records the scope of the current stabilization work. It is not a release certification and does not close Issue #2.

## Implemented and exercised

- MCP stdio processes cancellations independently, limits active calls and queued calls, rejects duplicate active IDs, and stages output before an atomic commit. Cancellation is cooperative: synchronous computation and the final filesystem operation cannot be preempted once running. Directory restrictions are application-level controls; use OS/container isolation for untrusted shared directories.
- Alignment buffers are transferred by ownership, normal insertion-store reads return copies, and coordinate/sequence-identity caches have explicit bounds. The borrowed zero-copy API is unsafe by contract. Constructors detach the supplied backing buffers.
- The React wrapper tests execute real React DOM lifecycles, including StrictMode, asynchronous source changes, pending cancellation, track revalidation and disposal. `locale`, `features` and `worker` are mount-time options.
- ColabFold metadata has explicit structural validity status. Header validity does not establish biological chain identity.
- Raw hashing, input lines and decompression are bounded. Automated tests exercise a stalled source, gzip expansion, external buffer mutations, output cancellation and a real MCP subprocess.
- An actual package tarball is installed in an empty project to exercise ESM, declarations, CLI, MCP, esbuild/React and Worker assets. When Chromium is available, the same test runs the installed plain module Worker, injected Worker, Blob Worker, Web Component and bundled React consumer. SDK, CLI and MCP are compared on the same nonzero A3M block.
- A synthetic Chromium benchmark measures 10-second scroll/zoom intervals, selection-to-next-frame delay, long tasks and two simultaneous instances. See [the recorded result](benchmarks/2026-12-11-chromium.json) and its [method and limits](benchmarks/2026-12-11-chromium.md).

## Open release gates

- The existing full Viewer entry gzip audit exceeds its 45 KiB limit on this branch; the limit and failing test remain in place. The renderer remains below 15 KiB. Optimize the Viewer without weakening the budget before merging.
- Run the same end-to-end workload in target Safari/WKWebView and on representative devices. The Chromium run samples the main-thread JS heap only and does not measure full-process/Worker peak memory or establish a production performance guarantee.
- Validate the remaining Pi-MSA v1.2 product and export behavior against real scientific data and legacy fixtures, including annotations, filtering, high-DPI/transparent export and offline workflows. The old fixtures and reference outputs were not available for this change.
- Verify broader bundler/CSP and operating-system combinations, especially non-Chromium Worker behavior. Decide the registry name and `private` flag before publication.

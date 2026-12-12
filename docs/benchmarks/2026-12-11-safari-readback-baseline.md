# Safari readback-fallback baseline: 2026-12-11

Collected by [CI on commit ed43b71](https://github.com/2333sky/SeqLoom/actions/runs/48735098114), using Safari 27.2 on a macOS 15 hosted virtual Apple M1, browser DPR 1, viewport 1280 × 748. The [raw result](2026-12-11-safari-readback-baseline.json) includes the complete environment and probes.

The default canvas could not be read or encoded even before SeqLoom loaded; the `willReadFrequently` canvas worked. The Viewer selected that fallback, and a mounted matrix produced varied pixels. Two independent viewers were loaded while one was scrolled, zoomed and selected for about 10 seconds per synthetic dataset.

| Synthetic MSA | Mean callback FPS | P95 frame interval | First frame after load | P95 selection to next frame |
| --- | ---: | ---: | ---: | ---: |
| 5,000 × 2,000 | 49.2 | 31 ms | 2,111 ms | 27 ms |
| 10,000 × 2,000 | 48.3 | 30 ms | 1,931 ms | 31 ms |

The observed rates were below the respective 50/55 FPS goals for this hosted software-fallback configuration. The test also verified the A3M insertion coordinate, SVG row and column ranges and vector logo, and PNG dimensions, resolution metadata and transparency at 300, 600 and 1200 DPI. This run verified varied matrix pixels but did not isolate individual glyphs; subsequent tests add that check.

The browser did not expose the Chromium heap and Long Task metrics, and the collector did not sample Safari process memory. These results do not establish performance on physical Macs or the target WKWebView.

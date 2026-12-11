# Safari readback-fallback benchmark after glyph batching: 2026-12-11

Collected by [CI on commit a8ea7b8](https://github.com/2333sky/SeqLoom/actions/runs/48736477982), using Safari 27.2 on a macOS 15 virtual Apple M1. Node reported three logical CPUs; Safari reported four. Viewport: 1280 × 748, DPR 1. See the [raw result](2026-12-11-safari-batched.json) and the [pre-batching result](2026-12-11-safari-readback-baseline.md).

On this virtual machine, a default canvas could not read pixels or encode PNG, even before SeqLoom loaded. The `willReadFrequently` canvas worked and the Viewer selected that fallback. The benchmark checked colored tiles and dark glyph pixels in the mounted Viewer, then mounted two independent viewers while one was scrolled, zoomed and selected for about 10 seconds per synthetic dataset.

| Synthetic MSA | Mean callback FPS | P95 frame interval | First frame after load | P95 selection to next frame |
| --- | ---: | ---: | ---: | ---: |
| 5,000 × 2,000 | 52.1 | 29 ms | 1,853 ms | 29 ms |
| 10,000 × 2,000 | 57.8 | 25 ms | 1,969 ms | 15 ms |

In this one run, callback rates exceeded the respective 50/55 FPS goals. Hosted runners vary and animation callbacks are not a physical-display measurement. Glyphs were batched in both Clustal and identity palette checks; compared with the atlas rendering, no sampled pixel component differed by more than 8/255. The checks included gaps and non-contiguous columns. The run also verified an A3M insertion coordinate, SVG row and column ranges with vector logos, and transparent PNG dimensions and resolution metadata at 300, 600 and 1200 DPI.

These are synthetic repeated-protein workloads. JavaScript heap and Long Task metrics were unavailable in this Safari session, and Safari process memory was not measured. Hardware-backed Safari, the target WKWebView and representative physical devices remain to be tested.

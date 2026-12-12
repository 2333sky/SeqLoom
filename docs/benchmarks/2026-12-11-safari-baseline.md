# Safari baseline scheduling observation: 2026-12-11

**Not a valid rendering-performance baseline.** This run did not verify canvas pixels. A [later diagnostic](https://github.com/2333sky/SeqLoom/actions/runs/48709204149) on the same class of hosted runner found that a plain canvas failed pixel readback and PNG encoding before SeqLoom was loaded. It is unknown whether this earlier run rendered correctly.

This baseline was collected by [CI on commit 1a2de85](https://github.com/2333sky/SeqLoom/actions/runs/48707194751) with `SEQLOOM_BENCH_DURATION_MS=10000 npm run bench:safari`. The [raw result](2026-12-11-safari-baseline.json) records the complete environment and measurements. The workload is a synthetic repeated protein alignment and mounts two independent viewers during scrolling, zooming and selection.

Host: macOS 15 on a virtual Apple M1, three logical CPUs visible to Node and four reported by the browser, Safari 27.2, 1280 × 748 viewport, DPR 1. The separate drawing microbenchmark uses DPR 2.

| Synthetic MSA | Mean FPS | P95 frame interval | First presented frame | P95 selection to next frame |
| --- | ---: | ---: | ---: | ---: |
| 5,000 × 2,000 | 44.1 | 37 ms | 3,311 ms | 24 ms |
| 10,000 × 2,000 | 42.9 | 36 ms | 1,896 ms | 35 ms |

The animation callback rates cannot establish presented rendering performance. Safari did not expose Chromium-style heap and long-task measurements here, and this collector did not report Safari process memory. Repeat the test with verified canvas pixels, the target WKWebView and representative physical devices.

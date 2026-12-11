# Chromium benchmark with sampled process memory: 2026-12-11

Command: `SEQLOOM_BENCH_DURATION_MS=10000 SEQLOOM_BENCH_OUTPUT=docs/benchmarks/2026-12-11-chromium-rss.json CHROME_PATH=<chromium> npm run bench:browser`. The [raw result](2026-12-11-chromium-rss.json) records browser, viewport and host details. This is a synthetic repeated-protein workload, not a real-data performance claim.

Host: Linux x86-64, AMD EPYC 9V74, nine visible logical CPUs, headless Chromium 158.0.8127.0, 1280 × 800 viewport, browser DPR 1. The separate drawing microbenchmarks use DPR 2. Each workload loads two independent viewers and scrolls, zooms and selects for about 10 seconds.

| Synthetic MSA | Mean FPS | P95 frame interval | First presented frame | P95 selection to next frame | Sampled peak browser-tree RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5,000 × 2,000 | 59.9 | 16.7 ms | 859.9 ms | 12.9 ms | 639.5 MiB |
| 10,000 × 2,000 | 60.0 | 16.7 ms | 1,649.1 ms | 11.5 ms | 952.0 MiB |

The memory sampler reads Linux `ps` every 250 ms and sums RSS of the Chromium process and its descendants, including the renderer processes that host Workers. Shared pages can be counted more than once, short-lived peaks can be missed, and previous workload allocations can influence the second dataset. It excludes the Node benchmark collector and does not measure unique physical memory. The JavaScript heap sample is separately reported and is not full process memory. Long tasks are recorded only during the interaction interval after both viewers load. Browser paint scheduling in this container is not a physical display or representative-device measurement.

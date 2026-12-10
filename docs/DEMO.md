# Studio demo and screenshots

## Online Studio

Target URL: https://2333sky.github.io/SeqLoom/

The Pages workflow builds the real offline Studio and publishes only that single-file HTML as the site index. The demo uses the bundled synthetic A3M, pLDDT, DSSP and mutation data. This is not a backend service.

One-time repository setup: open [Settings → Pages](https://github.com/2333sky/SeqLoom/settings/pages), choose **GitHub Actions** as the Build and deployment source. Merge the Studio changes to `main`, or run the Pages workflow manually on `main` after setup. Verify the successful deployment and open the environment URL. The workflow deliberately does not publish an unmerged feature branch.

## Capture reproducible screenshots

```sh
npm ci
npm run build:studio
python -m pip install playwright==1.51.1
python -m playwright install chromium
python scripts/capture-studio.py --update-readme
```

On Linux, install browser system dependencies as needed (`python -m playwright install --with-deps chromium`). The script opens the actual local Studio with networking blocked, waits for an 8 × 28 alignment, three external annotation tracks and a real Worker, selects a site, and captures both themes at 1440 × 820 CSS pixels, DPR 2. It fails if model loading, canvas setup or UI assertions fail. Assets are written to `docs/assets/`; the README is updated only after both captures pass.

The Studio screenshots workflow runs on the initial trusted feature branch and supports manual capture on `main`. It uploads screenshots as artifacts; on the initial development branch only, it also commits the verified screenshots and README changes if the branch is still at the captured revision. On `main`, refresh screenshots through a normal documentation PR using the capture script or workflow artifact.

The screenshots demonstrate the actual interface with synthetic data, not experimental results or a performance benchmark.

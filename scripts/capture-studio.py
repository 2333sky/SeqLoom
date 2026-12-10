"""Capture the real built SeqLoom Studio in Chromium; no mock UI or external data."""
from pathlib import Path
import argparse
import os
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
STUDIO = ROOT / "dist/studio/seqloom-studio.html"
ASSETS = ROOT / "docs/assets"
START = "<!-- studio-screenshots:start -->"
END = "<!-- studio-screenshots:end -->"

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--update-readme", action="store_true")
    args = parser.parse_args()
    if not STUDIO.is_file():
        raise SystemExit("Run npm run build:studio before capturing.")
    ASSETS.mkdir(parents=True, exist_ok=True)
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(
            viewport={"width": 1440, "height": 820},
            device_scale_factor=2, locale="en-US", color_scheme="light",
        )
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.route("http://**/*", lambda route: route.abort())
        page.route("https://**/*", lambda route: route.abort())
        page.goto(STUDIO.as_uri(), wait_until="load")
        page.wait_for_function("""() => {
            const c = window.__seqloomStudio?.controller;
            return c?.model?.rowCount === 8 && c.model.width === 28
                && c.externalTracks.length === 3 && c.workerActive;
        }""", timeout=30000)
        page.evaluate("""() => {
            const v = window.__seqloomStudio;
            v.dispatch({type: "setPresentation", presentation: "studio"});
            v.dispatch({type: "setZoom", cellWidth: 22, cellHeight: 26});
            v.dispatch({type: "selection.set",
                target: {kind: "cell", origRow: 1, column: 11},
                focus: true, emit: false});
        }""")
        for theme in ("light", "dark"):
            page.evaluate("(theme) => window.__seqloomStudio.dispatch({type: 'setTheme', theme})", theme)
            page.wait_for_function(
                "(theme) => document.querySelector('.sl-root')?.dataset.theme === theme",
                arg=theme, timeout=10000,
            )
            # Wait for real canvas paint and fonts, not a fixed screenshot delay.
            page.evaluate("""async () => {
                await document.fonts.ready;
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            }""")
            assert page.locator(".sl-error-banner").is_hidden(), "Studio error banner visible"
            assert page.locator(".sl-inspector").is_visible(), "Site inspector not visible"
            assert page.locator("canvas").count() >= 3, "Expected rendered canvases"
            path = ASSETS / f"studio-{theme}.png"
            page.screenshot(path=str(path), animations="disabled")
            assert path.stat().st_size > 10000, "Unexpectedly small screenshot"
            print(f"Captured {path.relative_to(ROOT)} ({path.stat().st_size} bytes)")
        browser.close()
    if errors:
        raise RuntimeError("Studio page errors: " + "; ".join(errors))
    if args.update_readme:
        path = ROOT / "README.md"
        text = path.read_text(encoding="utf-8")
        if text.count(START) != 1 or text.count(END) != 1:
            raise RuntimeError("Expected exactly one screenshot marker pair in README")
        section = """
### Studio — light theme

![SeqLoom Studio light theme: three-column alignment viewer with sequence logo, conservation, annotation tracks and site inspector](docs/assets/studio-light.png)

<details>
<summary>Dark theme</summary>

![SeqLoom Studio dark theme with the same synthetic alignment and selected site](docs/assets/studio-dark.png)

</details>

*Actual Chromium screenshots of the built Studio, using the bundled synthetic A3M and demonstration annotations. No biological measurement is implied by the example.*
"""
        a = text.index(START) + len(START)
        b = text.index(END)
        path.write_text(text[:a] + "\n" + section.strip() + "\n" + text[b:], encoding="utf-8")

if __name__ == "__main__":
    main()

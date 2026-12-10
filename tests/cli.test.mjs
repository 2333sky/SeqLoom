import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { columnStatistics, parseAlignment } from "../src/index.ts";

const CLI_BIN = resolve(import.meta.dirname, "../bin/seqloom.mjs");

function runNodeCli(args, input) {
  return spawnSync(process.execPath, ["--experimental-strip-types", CLI_BIN, ...args], {
    input,
    encoding: "utf8",
    timeout: 15_000,
  });
}

test("SL-AC05: Stateless CLI inspect, rows, resolve, stats, and export (SVG + PNG + overwrite guard)", () => {
  const dir = mkdtempSync(join(tmpdir(), "seqloom-cli-"));
  try {
    const a3mText = ">WT wild\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n";
    const a3mGzPath = join(dir, "sample.a3m.gz");
    writeFileSync(a3mGzPath, gzipSync(Buffer.from(a3mText, "utf8")));

    // 1. inspect --json on .a3m.gz
    const inspect = runNodeCli(["inspect", a3mGzPath, "--format", "a3m", "--sha256", "--json"]);
    assert.equal(inspect.status, 0, inspect.stderr);
    const inspectJson = JSON.parse(inspect.stdout);
    assert.equal(inspectJson.format, "a3m");
    assert.equal(inspectJson.rowCount, 3);
    assert.equal(inspectJson.width, 6);
    assert.equal(inspectJson.totalInsertions, 1);
    assert.match(inspectJson.sha256, /^[0-9a-f]{64}$/);

    // 2. rows --json with reference pairwise identity/coverage
    const rows = runNodeCli(["rows", a3mGzPath, "--format", "a3m", "--ref", "r0", "--json"]);
    assert.equal(rows.status, 0, rows.stderr);
    const rowsJson = JSON.parse(rows.stdout);
    assert.equal(rowsJson.rows.length, 3);
    assert.equal(rowsJson.rows[1].identity, 1);
    assert.equal(rowsJson.rows[2].coverage, 5 / 6);

    // 3. resolve --json (column->residue and residue->local)
    const res1 = runNodeCli(["resolve", a3mGzPath, "--format", "a3m", "--row", "r1", "--col", "3", "--json"]);
    assert.equal(res1.status, 0, res1.stderr);
    assert.deepEqual(JSON.parse(res1.stdout).result, { status: "mapped", value: 6 });

    const res2 = runNodeCli(["resolve", a3mGzPath, "--format", "a3m", "--row", "r1", "--residue", "5", "--json"]);
    assert.equal(res2.status, 0, res2.stderr);
    assert.deepEqual(JSON.parse(res2.stdout).result, {
      status: "mapped",
      value: { kind: "insertion", afterMatchColumn: 2, offset: 3 },
    });

    // 4. stats --json matches TS API exactly (including stdin '-')
    const stats = runNodeCli(["stats", "-", "--format", "a3m", "--columns", "3", "--insertions", "--json"], a3mText);
    assert.equal(stats.status, 0, stats.stderr);
    const statsJson = JSON.parse(stats.stdout);
    const tsModel = parseAlignment(a3mText, { format: "a3m" });
    const tsCol3 = columnStatistics(tsModel, 3);
    assert.deepEqual(statsJson.columns[0], tsCol3);
    assert.equal(statsJson.insertions.length, 1);
    assert.equal(statsJson.insertions[0].boundary, 2);

    // 5. export SVG & refuse overwrite by default
    const svgOut = join(dir, "fig.svg");
    const expSvg = runNodeCli(["export", a3mGzPath, "--format", "a3m", "--out", svgOut, "--json"]);
    assert.equal(expSvg.status, 0, expSvg.stderr);
    assert.ok(readFileSync(svgOut, "utf8").startsWith("<svg "));

    const expNoOverwrite = runNodeCli(["export", a3mGzPath, "--format", "a3m", "--out", svgOut, "--json"]);
    assert.equal(expNoOverwrite.status, 1);
    assert.equal(JSON.parse(expNoOverwrite.stderr).error.code, "ACCESS_DENIED");

    // 6. export PNG via @resvg/resvg-js
    const pngOut = join(dir, "fig.png");
    const expPng = runNodeCli(["export", a3mGzPath, "--format", "a3m", "--out", pngOut, "--dpi", "300", "--json"]);
    assert.equal(expPng.status, 0, expPng.stderr);
    const pngJson = JSON.parse(expPng.stdout);
    assert.equal(pngJson.mediaType, "image/png");
    assert.equal(pngJson.dpi, 300);

    // 7. Ambiguous format exits with code 2 and structured JSON error on stderr
    const ambig = runNodeCli(["inspect", a3mGzPath, "--json"]);
    assert.equal(ambig.status, 2);
    assert.equal(JSON.parse(ambig.stderr).error.code, "FORMAT_AMBIGUOUS");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SL-AC05: Real Python subprocess harness interoperates cleanly with SeqLoom CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "seqloom-py-"));
  try {
    const a3mPath = join(dir, "input.a3m");
    writeFileSync(a3mPath, ">WT\nACDEFG\n>hit\nACgggDEFG\n", "utf8");

    const pyScript = `
import json, subprocess, sys
p = subprocess.run(
    [sys.argv[1], "--experimental-strip-types", sys.argv[2], "stats", sys.argv[3], "--format", "a3m", "--columns", "1-3", "--json"],
    capture_output=True, text=True, check=True, timeout=15
)
data = json.loads(p.stdout)
assert data["rowCount"] == 2
assert len(data["columns"]) == 3
assert data["columns"][2]["consensus"] == "D"
print("PY_OK")
`;
    const py = spawnSync("python3", ["-c", pyScript, process.execPath, CLI_BIN, a3mPath], {
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(py.status, 0, py.stderr);
    assert.equal(py.stdout.trim(), "PY_OK");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

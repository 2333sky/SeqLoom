import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const CLI_BIN = resolve(import.meta.dirname, "../bin/seqloom.mjs");

function startMcpProcess(readDir, writeDir) {
  const proc = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      CLI_BIN,
      "mcp",
      "--allow-read",
      readDir,
      "--allow-write",
      writeDir,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const rl = createInterface({ input: proc.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter(msg);
    }
  });

  let nextId = 1;
  const rpc = (method, params) =>
    new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => rej(new Error(`MCP RPC timeout on ${method}`)), 10_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        res(msg);
      });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const notify = (method, params) => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  };

  return { proc, rpc, notify };
}

test("SL-AC11: Standard MCP JSON-RPC 2.0 server, 6 tools, LRU cache invalidation, and realpath/symlink security sandbox", async () => {
  const base = mkdtempSync(join(tmpdir(), "seqloom-mcp-"));
  const readDir = join(base, "inputs");
  const writeDir = join(base, "outputs");
  const secretDir = join(base, "outside");
  mkdirSync(readDir);
  mkdirSync(writeDir);
  mkdirSync(secretDir);

  const a3mPath = join(readDir, "homologs.a3m");
  writeFileSync(a3mPath, ">WT\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n", "utf8");

  const secretPath = join(secretDir, "secret.a3m");
  writeFileSync(secretPath, ">SECRET\nWWWWWW\n", "utf8");
  const symlinkEscape = join(readDir, "escape.a3m");
  symlinkSync(secretPath, symlinkEscape);

  const { proc, rpc, notify } = startMcpProcess(readDir, writeDir);

  try {
    // 1. MCP Handshake
    const init = await rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "test", version: "1" } });
    assert.equal(init.result.serverInfo.name, "seqloom");
    notify("notifications/initialized");
    const ping = await rpc("ping");
    assert.deepEqual(ping.result, {});

    // 2. tools/list exposes exactly the 6 declarative tools (no shell/JS/proxy escape)
    const listed = await rpc("tools/list");
    const toolNames = listed.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      "inspect_alignment",
      "query_rows",
      "resolve_coordinate",
      "query_statistics",
      "validate_track",
      "export_figure",
    ]);

    // 3. inspect_alignment + transparent LRU cache hit + mtime invalidation
    const r1 = await rpc("tools/call", {
      name: "inspect_alignment",
      arguments: { path: a3mPath, format: "a3m" },
    });
    assert.equal(r1.result.isError, false);
    const d1 = JSON.parse(r1.result.content[0].text);
    assert.equal(d1.cacheHit, false);
    assert.equal(d1.rowCount, 3);
    assert.equal(d1.width, 6);
    assert.match(d1.sha256, /^[0-9a-f]{64}$/);

    const r2 = await rpc("tools/call", {
      name: "inspect_alignment",
      arguments: { path: a3mPath, format: "a3m" },
    });
    assert.equal(JSON.parse(r2.result.content[0].text).cacheHit, true);

    // Modify file on disk -> cache automatically invalidates without sessionId/revision!
    writeFileSync(a3mPath, ">WT\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n>extra\nACDEFG\n", "utf8");
    const r3 = await rpc("tools/call", {
      name: "inspect_alignment",
      arguments: { path: a3mPath, format: "a3m" },
    });
    const d3 = JSON.parse(r3.result.content[0].text);
    assert.equal(d3.cacheHit, false);
    assert.equal(d3.rowCount, 4);

    // 4. query_rows, resolve_coordinate, query_statistics, validate_track
    const qRows = await rpc("tools/call", {
      name: "query_rows",
      arguments: { path: a3mPath, format: "a3m", ref: "r0", limit: 10 },
    });
    assert.equal(JSON.parse(qRows.result.content[0].text).rows.length, 4);

    const qCoord = await rpc("tools/call", {
      name: "resolve_coordinate",
      arguments: { path: a3mPath, format: "a3m", row: "r1", column: 3 },
    });
    assert.deepEqual(JSON.parse(qCoord.result.content[0].text).result, { status: "mapped", value: 6 });

    const qStats = await rpc("tools/call", {
      name: "query_statistics",
      arguments: { path: a3mPath, format: "a3m", columns: [1, 3], includeInsertions: true },
    });
    const dStats = JSON.parse(qStats.result.content[0].text);
    assert.equal(dStats.columns.length, 2);
    assert.equal(dStats.insertions[0].boundary, 2);

    const qTrack = await rpc("tools/call", {
      name: "validate_track",
      arguments: {
        path: a3mPath,
        format: "a3m",
        track: {
          schemaVersion: 1,
          id: "t1",
          label: "Active site",
          binding: {
            coordinate: "residue",
            rowId: "r1",
            sourceSha256: d3.sha256,
            sourceFormat: "a3m",
            blockIndex: 0,
            parsedIdentityVersion: d3.parsedIdentityVersion,
            parsedSha256: d3.parsedSha256,
          },
          provenance: { source: "test" },
          data: { kind: "marker", items: [{ position: 6, residue: "D" }] },
        },
      },
    });
    assert.equal(JSON.parse(qTrack.result.content[0].text).valid, true);

    // 5. export_figure SVG + overwrite guard + PNG
    const svgOut = join(writeDir, "out.svg");
    const expSvg = await rpc("tools/call", {
      name: "export_figure",
      arguments: { path: a3mPath, format: "a3m", outputPath: svgOut },
    });
    assert.equal(expSvg.result.isError, false);
    assert.ok(readFileSync(svgOut, "utf8").startsWith("<svg "));

    const expNoOverwrite = await rpc("tools/call", {
      name: "export_figure",
      arguments: { path: a3mPath, format: "a3m", outputPath: svgOut, overwrite: false },
    });
    assert.equal(expNoOverwrite.result.isError, true);
    assert.equal(JSON.parse(expNoOverwrite.result.content[0].text).error.code, "ACCESS_DENIED");

    const pngOut = join(writeDir, "out.png");
    const expPng = await rpc("tools/call", {
      name: "export_figure",
      arguments: { path: a3mPath, format: "a3m", outputPath: pngOut, spec: { schemaVersion: 1, png: { dpi: 300 } } },
    });
    assert.equal(expPng.result.isError, false);
    assert.ok(existsSync(pngOut));

    // 6. Security sandbox: path traversal & symlink escape BOTH blocked with ACCESS_DENIED
    const trav = await rpc("tools/call", {
      name: "inspect_alignment",
      arguments: { path: join(readDir, "..", "outside", "secret.a3m"), format: "a3m" },
    });
    assert.equal(trav.result.isError, true);
    assert.equal(JSON.parse(trav.result.content[0].text).error.code, "ACCESS_DENIED");

    const sym = await rpc("tools/call", {
      name: "inspect_alignment",
      arguments: { path: symlinkEscape, format: "a3m" },
    });
    assert.equal(sym.result.isError, true);
    assert.equal(JSON.parse(sym.result.content[0].text).error.code, "ACCESS_DENIED");

    const badWrite = await rpc("tools/call", {
      name: "export_figure",
      arguments: { path: a3mPath, format: "a3m", outputPath: join(secretDir, "pwn.svg") },
    });
    assert.equal(badWrite.result.isError, true);
    assert.equal(JSON.parse(badWrite.result.content[0].text).error.code, "ACCESS_DENIED");
  } finally {
    proc.stdin.end();
    proc.kill("SIGTERM");
    rmSync(base, { recursive: true, force: true });
  }
});

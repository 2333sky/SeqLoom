import { createReadStream, existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";

import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import { buildProjection, type RowSortMode } from "../core/projection.ts";
import {
  allInsertionStatistics,
  columnStatistics,
  rowPairwiseStatistics,
  type LogoHeightMode,
} from "../core/statistics.ts";
import { validateTrack, type TrackSpec } from "../core/tracks.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { renderFigurePng } from "../export/png.ts";
import { renderFigureSvg } from "../export/svg.ts";
import { runMcpStdioServer } from "../mcp/server.ts";
import { parseAlignmentStream } from "../parsers/index.ts";

const CLI_VERSION = "0.1.0";

const USAGE = `SeqLoom CLI v${CLI_VERSION} — Host-agnostic protein MSA analysis & figure export

Usage:
  seqloom inspect <file|-> [--format auto|a3m|fasta|clustal|stockholm] [--sha256] [--json]
  seqloom rows    <file|-> [--offset 0] [--limit 50] [--search <text>] [--ref <row>] [--sort <mode>] [--format <fmt>] [--json]
  seqloom resolve <file|-> --row <id|name|index> (--col <n> | --residue <n>) [--format <fmt>] [--json]
  seqloom stats   <file|-> [--columns 1,2,5-10] [--ref <row>] [--logo-mode occupancy|raw] [--insertions] [--format <fmt>] [--json]
  seqloom export  <file|-> [--spec <figure.json>] [--tracks <tracks.json>] --out <file.svg|file.png|-> [--palette <name>] [--dpi 300|600|1200] [--overwrite] [--format <fmt>] [--json]
  seqloom mcp     --allow-read <dir> [--allow-read <dir2>] [--allow-write <dir>] [--max-cache-mb 256]
`;

const VALID_FORMATS = new Set(["auto", "a3m", "fasta", "clustal", "stockholm"]);

function parseFormatFlag(val: string | undefined): Format | "auto" {
  if (!val) return "auto";
  if (!VALID_FORMATS.has(val)) {
    throw new SeqLoomError("INVALID_ARGUMENT", `Unsupported --format value: ${val}`);
  }
  return val as Format | "auto";
}

function parseLogoModeFlag(val: string | undefined): LogoHeightMode {
  if (!val || val === "occupancy" || val === "occupancy-weighted") return "occupancy-weighted";
  if (val === "raw" || val === "information-only") return "information-only";
  throw new SeqLoomError(
    "INVALID_ARGUMENT",
    `Unsupported --logo-mode '${val}'. Expected 'occupancy' ('occupancy-weighted') or 'raw' ('information-only').`,
  );
}

function parseColumnsExpr(expr: string, width: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const rawPart of expr.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const dash = part.indexOf("-");
    if (dash === -1) {
      const n = Number(part);
      if (!Number.isInteger(n) || n < 1 || n > width) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Column '${part}' is out of range [1, ${width}]`);
      }
      if (!seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    } else {
      const start = Number(part.slice(0, dash));
      const end = Number(part.slice(dash + 1));
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > width || start > end) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Invalid column range '${part}' for width ${width}`);
      }
      for (let c = start; c <= end; c++) {
        if (!seen.has(c)) {
          seen.add(c);
          out.push(c);
        }
      }
    }
  }
  if (out.length === 0) {
    throw new SeqLoomError("INVALID_ARGUMENT", "No valid columns specified");
  }
  return out;
}

async function loadAlignmentFromPath(
  filePath: string,
  format: Format | "auto",
  computeSha256: boolean,
  blockIndex = 0,
): Promise<AlignmentModel> {
  let nodeStream: Readable;
  if (filePath === "-") {
    nodeStream = process.stdin;
  } else {
    if (!existsSync(filePath)) {
      throw new SeqLoomError("ACCESS_DENIED", `Input file not found or unreadable: ${filePath}`);
    }
    nodeStream = createReadStream(filePath);
  }

  async function* toUint8Chunks(readable: Readable): AsyncGenerator<Uint8Array> {
    for await (const chunk of readable) {
      if (chunk instanceof Uint8Array) yield chunk;
      else yield Buffer.from(chunk);
    }
  }

  return parseAlignmentStream(toUint8Chunks(nodeStream), { format, computeSha256, blockIndex });
}

function resolveRowArg(model: AlignmentModel, raw: string): number {
  const byString = model.resolveRow(raw);
  if (byString.status === "mapped") return byString.value;
  if (byString.status === "ambiguous") {
    throw new SeqLoomError(
      "INVALID_ARGUMENT",
      `Row name '${raw}' is ambiguous (matches ${byString.candidates.length} rows: ${byString.candidates.map((i) => `r${i}`).join(", ")}). Use deterministic rowId instead.`,
      { candidates: byString.candidates.map((i) => `r${i}`) },
    );
  }
  if (/^\d+$/.test(raw)) {
    const idx = Number.parseInt(raw, 10);
    if (idx >= 0 && idx < model.rowCount) return idx;
  }
  throw new SeqLoomError("IDENTITY_MISMATCH", `Row '${raw}' not found in alignment`);
}

function printJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function exitCodeForError(err: unknown): number {
  if (err instanceof SeqLoomError) {
    switch (err.code) {
      case "INVALID_ARGUMENT":
      case "FORMAT_AMBIGUOUS":
      case "PARSE_ERROR":
      case "IDENTITY_MISMATCH":
        return 2;
      default:
        return 1;
    }
  }
  return 1;
}

export async function runCli(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (argv[0] === "-v" || argv[0] === "--version") {
    process.stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }

  const command = argv[0];
  const rest = argv.slice(1);
  let wantJson = rest.includes("--json");

  try {
    if (command === "inspect") {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string" },
          block: { type: "string", default: "0" },
          sha256: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      wantJson = Boolean(values.json);
      const file = positionals[0];
      if (!file) throw new SeqLoomError("INVALID_ARGUMENT", "Missing <file|-> argument for inspect");
      const blockIndex = Number.parseInt(values.block ?? "0", 10);
      if (!Number.isInteger(blockIndex) || blockIndex < 0) {
        throw new SeqLoomError("INVALID_ARGUMENT", "Invalid --block index");
      }
      const model = await loadAlignmentFromPath(file, parseFormatFlag(values.format), Boolean(values.sha256), blockIndex);
      const payload = {
        format: model.source.format,
        rowCount: model.rowCount,
        width: model.width,
        slabCount: model.slabCount,
        totalInsertions: model.totalInsertions,
        byteLength: model.source.byteLength,
        sha256: model.source.sha256 ?? null,
        parsedIdentityVersion: model.source.parsedIdentityVersion,
        parsedSha256: model.source.parsedSha256,
        blockIndex: model.source.blockIndex,
        chainLengths: model.source.chainLengths ?? null,
        chainCardinality: model.source.chainCardinality ?? null,
        chainMetadataStatus: model.source.chainMetadataStatus,
        blockCount: model.source.blockCount ?? 1,
        embeddedTracks: model.embeddedTracks.map((t) => ({ id: t.id, label: t.label, kind: t.data.kind })),
        diagnostics: model.diagnostics,
      };
      if (wantJson) {
        printJson(payload);
      } else {
        process.stdout.write(
          `Format: ${payload.format} | Rows: ${payload.rowCount} | Width: ${payload.width} | Insertions: ${payload.totalInsertions}\n`,
        );
      }
      return 0;
    }

    if (command === "rows") {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string" },
          offset: { type: "string", default: "0" },
          limit: { type: "string", default: "50" },
          search: { type: "string" },
          ref: { type: "string" },
          sort: { type: "string", default: "original" },
          json: { type: "boolean", default: false },
        },
      });
      wantJson = Boolean(values.json);
      const file = positionals[0];
      if (!file) throw new SeqLoomError("INVALID_ARGUMENT", "Missing <file|-> argument for rows");
      const offset = Number.parseInt(values.offset ?? "0", 10);
      const limit = Number.parseInt(values.limit ?? "50", 10);
      if (!Number.isInteger(offset) || offset < 0) throw new SeqLoomError("INVALID_ARGUMENT", "Invalid --offset");
      if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
        throw new SeqLoomError("INVALID_ARGUMENT", "Invalid --limit (must be 1..10000)");
      }
      const model = await loadAlignmentFromPath(file, parseFormatFlag(values.format), false);
      const refIdx = values.ref ? resolveRowArg(model, values.ref) : 0;
      const projection = buildProjection(model, {
        referenceRow: refIdx,
        nameQuery: values.search,
        sort: (values.sort ?? "original") as RowSortMode,
      });
      const totalMatched = projection.visibleRows.length;
      const sliceEnd = Math.min(totalMatched, offset + limit);
      const rows = [];
      for (let i = offset; i < sliceEnd; i++) {
        const idx = projection.visibleRows[i];
        const meta = model.rows[idx];
        const pair = values.ref ? rowPairwiseStatistics(model, refIdx, idx) : null;
        rows.push({
          index: idx,
          id: meta.id,
          name: meta.name,
          description: meta.description,
          residueLength: meta.residueLength,
          ...(pair ? { identity: pair.identity, coverage: pair.coverage } : {}),
        });
      }
      const payload = { totalRows: model.rowCount, totalMatched, offset, limit, rows };
      if (wantJson) printJson(payload);
      else {
        for (const r of rows) {
          process.stdout.write(`${r.id}\t${r.name}\tlen=${r.residueLength}\n`);
        }
      }
      return 0;
    }

    if (command === "resolve") {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string" },
          row: { type: "string" },
          col: { type: "string" },
          residue: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      wantJson = Boolean(values.json);
      const file = positionals[0];
      if (!file) throw new SeqLoomError("INVALID_ARGUMENT", "Missing <file|-> argument for resolve");
      if (!values.row) throw new SeqLoomError("INVALID_ARGUMENT", "Missing required --row argument");
      if ((values.col === undefined) === (values.residue === undefined)) {
        throw new SeqLoomError("INVALID_ARGUMENT", "Provide exactly one of --col or --residue");
      }
      const model = await loadAlignmentFromPath(file, parseFormatFlag(values.format), false);
      const rowIdx = resolveRowArg(model, values.row);
      const rowMeta = model.rows[rowIdx];

      let payload: Record<string, unknown>;
      if (values.col !== undefined) {
        const col = Number.parseInt(values.col, 10);
        const result = model.resolveColumnToResidue(rowIdx, col);
        payload = {
          query: { kind: "column-to-residue", rowId: rowMeta.id, rowIndex: rowIdx, column: col },
          result,
          symbol: col >= 1 && col <= model.width ? model.at(rowIdx, col) : null,
        };
      } else {
        const residue = Number.parseInt(values.residue!, 10);
        const result = model.resolveResidueToLocal(rowIdx, residue);
        let symbol: string | null = null;
        if (result.status === "mapped") {
          if (result.value.kind === "match") {
            symbol = model.at(rowIdx, result.value.column);
          } else {
            const ins = model.getInsertionAt(rowIdx, result.value.afterMatchColumn);
            symbol = ins ? ins[result.value.offset - 1] : null;
          }
        }
        payload = {
          query: { kind: "residue-to-local", rowId: rowMeta.id, rowIndex: rowIdx, residuePosition: residue },
          result,
          symbol,
        };
      }

      if (wantJson) printJson(payload);
      else process.stdout.write(`${JSON.stringify(payload)}\n`);
      return 0;
    }

    if (command === "stats") {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string" },
          columns: { type: "string" },
          ref: { type: "string" },
          "logo-mode": { type: "string" },
          insertions: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      wantJson = Boolean(values.json);
      const file = positionals[0];
      if (!file) throw new SeqLoomError("INVALID_ARGUMENT", "Missing <file|-> argument for stats");
      const logoMode = parseLogoModeFlag(values["logo-mode"]);
      const model = await loadAlignmentFromPath(file, parseFormatFlag(values.format), false);

      const cols = values.columns
        ? parseColumnsExpr(values.columns, model.width)
        : Array.from({ length: Math.min(model.width, 100) }, (_, i) => i + 1);

      const columnStats = cols.map((c) => columnStatistics(model, c, { logoMode }));
      const refStats =
        values.ref !== undefined
          ? (() => {
              const refIdx = resolveRowArg(model, values.ref);
              const count = Math.min(model.rowCount, 100);
              const rows = [];
              for (let r = 0; r < count; r++) rows.push(rowPairwiseStatistics(model, refIdx, r));
              return { referenceRowId: model.rows[refIdx].id, truncated: model.rowCount > count, rows };
            })()
          : undefined;

      const insertionStats = values.insertions
        ? allInsertionStatistics(model).filter((b) => !b.available || b.affected > 0)
        : undefined;

      const payload = {
        format: model.source.format,
        rowCount: model.rowCount,
        width: model.width,
        logoMode,
        columns: columnStats,
        ...(refStats ? { referencePairwise: refStats } : {}),
        ...(insertionStats ? { insertions: insertionStats } : {}),
      };
      if (wantJson) printJson(payload);
      else {
        for (const c of columnStats) {
          process.stdout.write(
            `col=${c.column}\tcons=${c.consensus ?? "-"}\tcov=${c.nonGapCoverage.toFixed(3)}\tH=${c.entropy?.toFixed(3) ?? "NA"}\toccBits=${c.occupancyInformation.toFixed(3)}\n`,
          );
        }
      }
      return 0;
    }

    if (command === "export") {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string" },
          spec: { type: "string" },
          tracks: { type: "string" },
          out: { type: "string" },
          palette: { type: "string" },
          dpi: { type: "string" },
          overwrite: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      wantJson = Boolean(values.json);
      const file = positionals[0];
      if (!file) throw new SeqLoomError("INVALID_ARGUMENT", "Missing <file|-> argument for export");
      if (!values.out) throw new SeqLoomError("INVALID_ARGUMENT", "Missing required --out <path|-> argument");

      if (values.out !== "-" && existsSync(values.out) && !values.overwrite) {
        throw new SeqLoomError(
          "ACCESS_DENIED",
          `Output path already exists: ${values.out}. Pass --overwrite to replace it.`,
        );
      }

      const model = await loadAlignmentFromPath(file, parseFormatFlag(values.format), true);

      let spec: FigureSpec = { schemaVersion: 1 };
      if (values.spec) {
        const rawSpec = await readFile(values.spec, "utf8");
        spec = JSON.parse(rawSpec) as FigureSpec;
      }
      if (values.palette) {
        spec = { ...spec, palette: values.palette as PaletteName };
      }
      if (values.dpi) {
        const dpi = Number.parseInt(values.dpi, 10);
        if (dpi !== 300 && dpi !== 600 && dpi !== 1200) {
          throw new SeqLoomError("INVALID_ARGUMENT", "--dpi must be 300, 600, or 1200");
        }
        spec = { ...spec, png: { dpi } };
      }

      let externalTracks: TrackSpec[] = [];
      if (values.tracks) {
        const rawTracks = JSON.parse(await readFile(values.tracks, "utf8")) as TrackSpec | TrackSpec[];
        externalTracks = Array.isArray(rawTracks) ? rawTracks : [rawTracks];
        for (const t of externalTracks) {
          const check = validateTrack(model, t);
          if (!check.valid) {
            throw new SeqLoomError(check.errors[0].code, check.errors[0].message, {
              trackId: t.id,
              errors: check.errors,
            });
          }
        }
      }

      const isPng = values.out !== "-" && extname(values.out).toLowerCase() === ".png";
      if (isPng) {
        const res = await renderFigurePng(model, spec, externalTracks);
        await writeFile(values.out, res.png);
        const report = {
          ok: true,
          mediaType: "image/png",
          outputPath: values.out,
          bytes: res.png.byteLength,
          widthPx: res.widthPx,
          heightPx: res.heightPx,
          dpi: res.dpi,
          metadata: res.metadata,
          warnings: res.warnings,
        };
        if (wantJson) printJson(report);
        else process.stderr.write(`Exported PNG (${res.widthPx}x${res.heightPx} @ ${res.dpi} DPI) -> ${values.out}\n`);
      } else {
        const res = renderFigureSvg(model, spec, externalTracks);
        if (values.out === "-") {
          process.stdout.write(res.svg);
        } else {
          await writeFile(values.out, res.svg, "utf8");
          const report = {
            ok: true,
            mediaType: "image/svg+xml",
            outputPath: values.out,
            bytes: Buffer.byteLength(res.svg, "utf8"),
            widthPx: res.widthPx,
            heightPx: res.heightPx,
            widthMm: res.widthMm ?? null,
            heightMm: res.heightMm ?? null,
            metadata: res.metadata,
            warnings: res.warnings,
          };
          if (wantJson) printJson(report);
          else process.stderr.write(`Exported SVG (${res.widthPx}x${res.heightPx}) -> ${values.out}\n`);
        }
      }
      return 0;
    }

    if (command === "mcp") {
      const { values } = parseArgs({
        args: rest,
        allowPositionals: false,
        options: {
          "allow-read": { type: "string", multiple: true, default: [] },
          "allow-write": { type: "string", multiple: true, default: [] },
          "max-cache-mb": { type: "string", default: "256" },
        },
      });
      const allowRead = values["allow-read"] ?? [];
      const allowWrite = values["allow-write"] ?? [];
      if (allowRead.length === 0) {
        throw new SeqLoomError(
          "INVALID_ARGUMENT",
          "MCP server requires at least one --allow-read <dir> sandbox directory.",
        );
      }
      const maxCacheMb = Number.parseInt(values["max-cache-mb"] ?? "256", 10);
      if (!Number.isInteger(maxCacheMb) || maxCacheMb < 4) {
        throw new SeqLoomError("INVALID_ARGUMENT", "--max-cache-mb must be an integer >= 4");
      }
      return await runMcpStdioServer({
        sandbox: { allowRead, allowWrite },
        cache: { maxBytes: maxCacheMb * 1024 * 1024 },
      });
    }

    throw new SeqLoomError("INVALID_ARGUMENT", `Unknown command: '${command}'. Run 'seqloom --help'.`);
  } catch (err) {
    const code = exitCodeForError(err);
    if (err instanceof SeqLoomError) {
      if (wantJson) {
        process.stderr.write(`${JSON.stringify({ ok: false, error: err.toJSON() })}\n`);
      } else {
        process.stderr.write(`Error [${err.code}]: ${err.message}\n`);
      }
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      if (wantJson) {
        process.stderr.write(`${JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: msg } })}\n`);
      } else {
        process.stderr.write(`Error: ${msg}\n`);
      }
    }
    return code;
  }
}

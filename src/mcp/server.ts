import { writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { createInterface } from "node:readline";

import { SeqLoomError } from "../core/errors.ts";
import type { Format } from "../core/model.ts";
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
import { ReadOnlyModelCache, type ModelCacheOptions } from "./cache.ts";
import { DirectorySandbox, type SandboxConfig } from "./sandbox.ts";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MCP_SERVER_VERSION = "0.1.0";
const MAX_JSONRPC_LINE_BYTES = 4 * 1024 * 1024;

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export const MCP_TOOLS = [
  {
    name: "inspect_alignment",
    description:
      "Inspect a protein MSA file (.a3m, .fasta, .aln, .sto, or .gz) and return dimensions, format, SHA-256 digest, ColabFold chain lengths, embedded tracks, and parse diagnostics.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string", description: "Authorized path to the alignment file." },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        computeSha256: { type: "boolean", default: true },
      },
    },
  },
  {
    name: "query_rows",
    description:
      "Query bounded paginated sequence metadata from a protein MSA, with optional name filter, sort mode, and pairwise identity/coverage against a reference row.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: {
        path: { type: "string" },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        offset: { type: "integer", minimum: 0, default: 0 },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
        search: { type: "string" },
        ref: { type: "string", description: "Reference rowId (e.g. 'r0') or unique sequence name." },
        sort: {
          type: "string",
          enum: ["original", "name-asc", "name-desc", "identity-desc", "identity-asc", "coverage-desc", "coverage-asc"],
          default: "original",
        },
      },
    },
  },
  {
    name: "resolve_coordinate",
    description:
      "Convert precisely between 1-based match column and 1-based biological residue position (accounting for A3M insertions and excluding gaps/stops).",
    inputSchema: {
      type: "object",
      required: ["path", "row"],
      properties: {
        path: { type: "string" },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        row: { type: "string", description: "Deterministic rowId (e.g. 'r1') or unique sequence name." },
        column: { type: "integer", minimum: 1, description: "1-based match column to map to residuePosition." },
        residue: { type: "integer", minimum: 1, description: "1-based biological residuePosition to map to local position." },
      },
    },
  },
  {
    name: "query_statistics",
    description:
      "Compute unweighted full-alignment column statistics (frequencies, Shannon entropy, occupancy-weighted or raw Sequence Logo heights, conservation, coverage) and optional A3M insertion hotspots.",
    inputSchema: {
      type: "object",
      required: ["path", "columns"],
      properties: {
        path: { type: "string" },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        columns: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          minItems: 1,
          maxItems: 200,
          description: "Bounded list of 1-based match columns (max 200 per call).",
        },
        logoMode: { type: "string", enum: ["occupancy-weighted", "information-only"], default: "occupancy-weighted" },
        includeInsertions: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "validate_track",
    description:
      "Validate an external scientific annotation TrackSpec@1 (scalar, interval, or multi-mutation marker) against an alignment's coordinates, row IDs, SHA-256 digest, and WT residues.",
    inputSchema: {
      type: "object",
      required: ["path", "track"],
      properties: {
        path: { type: "string" },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        track: { type: "object", description: "TrackSpec@1 object." },
      },
    },
  },
  {
    name: "export_figure",
    description:
      "Render a publication-quality SVG or 300/600/1200 DPI PNG figure from FigureSpec@1 into an authorized output path.",
    inputSchema: {
      type: "object",
      required: ["path", "outputPath"],
      properties: {
        path: { type: "string" },
        format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
        outputPath: { type: "string", description: "Authorized output .svg or .png path inside --allow-write." },
        overwrite: { type: "boolean", default: false },
        spec: { type: "object", description: "Optional FigureSpec@1 object." },
        tracks: { type: "array", items: { type: "object" }, description: "Optional validated TrackSpec@1 array." },
      },
    },
  },
] as const;

export interface McpServerOptions {
  readonly sandbox: SandboxConfig;
  readonly cache?: ModelCacheOptions;
}

/**
 * Standard MCP JSON-RPC 2.0 server backed by DirectorySandbox + ReadOnlyModelCache.
 * Exposes 6 bounded scientific tools; never exposes arbitrary JS, shell, or network proxies.
 */
export class SeqLoomMcpServer {
  readonly sandbox: DirectorySandbox;
  readonly cache: ReadOnlyModelCache;

  constructor(options: McpServerOptions) {
    this.sandbox = new DirectorySandbox(options.sandbox);
    this.cache = new ReadOnlyModelCache(options.cache);
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (!req || req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: req?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }

    // Notifications (no id) require no response
    const isNotification = req.id === undefined;

    if (req.method === "notifications/initialized" || req.method === "notifications/cancelled") {
      return null;
    }

    if (req.method === "initialize") {
      const clientVersion =
        typeof req.params?.protocolVersion === "string"
          ? req.params.protocolVersion
          : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "seqloom", version: MCP_SERVER_VERSION },
        },
      };
    }

    if (req.method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id: req.id ?? null, result: {} };
    }

    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: { tools: MCP_TOOLS },
      };
    }

    if (req.method === "tools/call") {
      const name = req.params?.name;
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof name !== "string") {
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          error: { code: -32602, message: "Missing tool name" },
        };
      }
      try {
        const data = await this.callTool(name, args);
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
            isError: false,
          },
        };
      } catch (err) {
        const payload =
          err instanceof SeqLoomError
            ? err.toJSON()
            : { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) };
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify({ error: payload }) }],
            isError: true,
          },
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const format = ((args.format as Format | "auto" | undefined) ?? "auto");

    switch (name) {
      case "inspect_alignment": {
        const realPath = this.sandbox.resolveReadPath(String(args.path ?? ""));
        const computeSha256 = args.computeSha256 !== false;
        const { model, cacheHit } = await this.cache.getOrLoad(realPath, format, computeSha256);
        return {
          cacheHit,
          format: model.source.format,
          rowCount: model.rowCount,
          width: model.width,
          totalInsertions: model.totalInsertions,
          byteLength: model.source.byteLength,
          sha256: model.source.sha256 ?? null,
          chainLengths: model.source.chainLengths ?? null,
          blockCount: model.source.blockCount ?? 1,
          embeddedTracks: model.embeddedTracks.map((t) => ({ id: t.id, label: t.label, kind: t.data.kind })),
          diagnostics: model.diagnostics,
        };
      }

      case "query_rows": {
        const realPath = this.sandbox.resolveReadPath(String(args.path ?? ""));
        const offset = typeof args.offset === "number" ? args.offset : 0;
        const limit = typeof args.limit === "number" ? Math.min(500, Math.max(1, args.limit)) : 50;
        const search = typeof args.search === "string" ? args.search : undefined;
        const sort = (typeof args.sort === "string" ? args.sort : "original") as RowSortMode;
        const { model, cacheHit } = await this.cache.getOrLoad(realPath, format, false);

        let refIdx = 0;
        if (typeof args.ref === "string") {
          const r = model.resolveRow(args.ref);
          if (r.status !== "mapped") {
            throw new SeqLoomError("IDENTITY_MISMATCH", `Reference row '${args.ref}' could not be resolved (${r.status})`);
          }
          refIdx = r.value;
        }

        const proj = buildProjection(model, { referenceRow: refIdx, nameQuery: search, sort });
        const sliceEnd = Math.min(proj.visibleRows.length, offset + limit);
        const rows = [];
        for (let i = offset; i < sliceEnd; i++) {
          const origRow = proj.visibleRows[i];
          const meta = model.rows[origRow];
          const pair = typeof args.ref === "string" ? rowPairwiseStatistics(model, refIdx, origRow) : null;
          rows.push({
            index: origRow,
            id: meta.id,
            name: meta.name,
            description: meta.description,
            residueLength: meta.residueLength,
            ...(pair ? { identity: pair.identity, coverage: pair.coverage } : {}),
          });
        }
        return { cacheHit, totalRows: model.rowCount, totalMatched: proj.visibleRows.length, offset, limit, rows };
      }

      case "resolve_coordinate": {
        const realPath = this.sandbox.resolveReadPath(String(args.path ?? ""));
        const { model, cacheHit } = await this.cache.getOrLoad(realPath, format, false);
        const rowRef = String(args.row ?? "");
        const resolvedRow = model.resolveRow(rowRef);
        if (resolvedRow.status !== "mapped") {
          throw new SeqLoomError("IDENTITY_MISMATCH", `Row '${rowRef}' could not be resolved (${resolvedRow.status})`);
        }
        const rowIdx = resolvedRow.value;
        const hasCol = typeof args.column === "number";
        const hasRes = typeof args.residue === "number";
        if (hasCol === hasRes) {
          throw new SeqLoomError("INVALID_ARGUMENT", "Provide exactly one of 'column' or 'residue'");
        }
        if (hasCol) {
          const col = args.column as number;
          return {
            cacheHit,
            rowId: model.rows[rowIdx].id,
            column: col,
            symbol: col >= 1 && col <= model.width ? model.at(rowIdx, col) : null,
            result: model.resolveColumnToResidue(rowIdx, col),
          };
        }
        const resPos = args.residue as number;
        const result = model.resolveResidueToLocal(rowIdx, resPos);
        let symbol: string | null = null;
        if (result.status === "mapped") {
          symbol =
            result.value.kind === "match"
              ? model.at(rowIdx, result.value.column)
              : (model.getInsertionAt(rowIdx, result.value.afterMatchColumn)?.[result.value.offset - 1] ?? null);
        }
        return { cacheHit, rowId: model.rows[rowIdx].id, residuePosition: resPos, symbol, result };
      }

      case "query_statistics": {
        const realPath = this.sandbox.resolveReadPath(String(args.path ?? ""));
        const cols = args.columns;
        if (!Array.isArray(cols) || cols.length === 0 || cols.length > 200) {
          throw new SeqLoomError("INVALID_ARGUMENT", "columns must be an array of 1..200 1-based integers");
        }
        const logoMode: LogoHeightMode =
          args.logoMode === "information-only" ? "information-only" : "occupancy-weighted";
        const { model, cacheHit } = await this.cache.getOrLoad(realPath, format, false);
        const columnStats = cols.map((c) => columnStatistics(model, Number(c), { logoMode }));
        const insertions =
          args.includeInsertions === true
            ? allInsertionStatistics(model).filter((b) => !b.available || b.affected > 0)
            : undefined;
        return {
          cacheHit,
          format: model.source.format,
          rowCount: model.rowCount,
          width: model.width,
          logoMode,
          columns: columnStats,
          ...(insertions ? { insertions } : {}),
        };
      }

      case "validate_track": {
        const realPath = this.sandbox.resolveReadPath(String(args.path ?? ""));
        if (!args.track || typeof args.track !== "object") {
          throw new SeqLoomError("INVALID_ARGUMENT", "Missing track object");
        }
        const { model, cacheHit } = await this.cache.getOrLoad(realPath, format, true);
        const validation = validateTrack(model, args.track as TrackSpec);
        return { cacheHit, ...validation };
      }

      case "export_figure": {
        const realRead = this.sandbox.resolveReadPath(String(args.path ?? ""));
        const realWrite = this.sandbox.resolveWritePath(
          String(args.outputPath ?? ""),
          args.overwrite === true,
        );
        const { model, cacheHit } = await this.cache.getOrLoad(realRead, format, true);
        const spec: FigureSpec = (args.spec as FigureSpec | undefined) ?? { schemaVersion: 1 };
        const tracks = Array.isArray(args.tracks) ? (args.tracks as TrackSpec[]) : [];

        const isPng = extname(realWrite).toLowerCase() === ".png";
        if (isPng) {
          const res = await renderFigurePng(model, spec, tracks);
          await writeFile(realWrite, res.png);
          return {
            cacheHit,
            mediaType: "image/png",
            outputPath: realWrite,
            bytes: res.png.byteLength,
            widthPx: res.widthPx,
            heightPx: res.heightPx,
            dpi: res.dpi,
            metadata: res.metadata,
            warnings: res.warnings,
          };
        }
        const res = renderFigureSvg(model, spec, tracks);
        await writeFile(realWrite, res.svg, "utf8");
        return {
          cacheHit,
          mediaType: "image/svg+xml",
          outputPath: realWrite,
          bytes: Buffer.byteLength(res.svg, "utf8"),
          widthPx: res.widthPx,
          heightPx: res.heightPx,
          metadata: res.metadata,
          warnings: res.warnings,
        };
      }

      default:
        throw new SeqLoomError("INVALID_ARGUMENT", `Unknown tool: ${name}`);
    }
  }
}

/**
 * Runs the SeqLoom MCP server over stdin/stdout JSON-RPC 2.0 Lines.
 * Never binds a network port; stdout carries strictly JSON-RPC messages.
 */
export async function runMcpStdioServer(options: McpServerOptions): Promise<number> {
  const server = new SeqLoomMcpServer(options);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, "utf8") > MAX_JSONRPC_LINE_BYTES) {
      const errResp: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Request exceeds maximum message byte size" },
      };
      process.stdout.write(`${JSON.stringify(errResp)}\n`);
      continue;
    }

    let req: JsonRpcRequest;
    try {
      req = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const errResp: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      };
      process.stdout.write(`${JSON.stringify(errResp)}\n`);
      continue;
    }

    const resp = await server.handleRequest(req);
    if (resp !== null) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  }

  server.cache.clear();
  return 0;
}

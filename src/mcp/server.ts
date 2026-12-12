import { extname } from "node:path";
import { createInterface } from "node:readline";
import { setImmediate as yieldToIo } from "node:timers/promises";

import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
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

export const SUPPORTED_MCP_VERSIONS = ["2024-11-05", "2025-03-26"] as const;
export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_VERSION = "0.1.0";
const MAX_JSONRPC_LINE_BYTES = 4 * 1024 * 1024;
const MAX_CONCURRENT_TOOLS = 4;
const MAX_QUEUED_TOOLS = 32;

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Request cancelled");
}

async function cancellationPoint(signal?: AbortSignal): Promise<void> {
  await yieldToIo();
  checkCancelled(signal);
}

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

const COMMON_SOURCE_PROPS = {
  path: { type: "string", description: "Authorized path inside --allow-read." },
  format: { type: "string", enum: ["auto", "a3m", "fasta", "clustal", "stockholm"], default: "auto" },
  blockIndex: { type: "integer", minimum: 0, default: 0, description: "0-based alignment block index (for MMseqs2 multi-block A3M)." },
  expectedSourceSha256: {
    type: "string",
    pattern: "^[0-9a-fA-F]{64}$",
    description: "Optional raw file SHA-256 to enforce version consistency across multi-step calls.",
  },
} as const;

const TRACK_SPEC_SCHEMA = {
  type: "object",
  required: ["schemaVersion", "id", "label", "binding", "provenance", "data"],
  properties: {
    schemaVersion: { type: "integer", const: 1 },
    id: { type: "string" },
    label: { type: "string" },
    binding: {
      type: "object",
      required: ["coordinate"],
      properties: {
        coordinate: { type: "string", enum: ["match", "residue", "insertion-boundary"] },
        mode: { type: "string", enum: ["model-local", "source-bound", "sequence-bound"] },
        rowId: { type: "string" },
        sourceSha256: { type: "string" },
        sourceFormat: { type: "string", enum: ["a3m", "fasta", "clustal", "stockholm"] },
        blockIndex: { type: "integer", minimum: 0 },
        parsedIdentityVersion: { type: "integer", const: 2 },
        parsedSha256: { type: "string" },
        sequenceSha256: { type: "string" },
        sequenceNormalization: { type: "string", enum: ["protein-ungapped@1"] },
      },
    },
    provenance: {
      type: "object",
      required: ["source"],
      properties: {
        source: { type: "string" },
        method: { type: "string" },
        units: { type: "string" },
      },
    },
    data: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["scalar", "interval", "marker"] },
        values: { type: "array", items: { type: ["number", "null"] } },
        points: {
          type: "array",
          items: {
            type: "object",
            required: ["position", "value"],
            properties: {
              position: { type: "integer" },
              value: { type: "number" },
              residue: { type: "string" },
            },
          },
        },
        spans: {
          type: "array",
          items: {
            type: "object",
            required: ["start", "end", "category"],
            properties: {
              start: { type: "integer" },
              end: { type: "integer" },
              category: { type: "string" },
              label: { type: "string" },
              color: { type: "string" },
            },
          },
        },
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["position"],
            properties: {
              position: { type: "integer" },
              residue: { type: "string" },
              alt: { type: "string" },
              value: { type: ["number", "string"] },
              label: { type: "string" },
              color: { type: "string" },
            },
          },
        },
        domain: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        display: { type: "string", enum: ["bar", "line", "heatmap"] },
      },
    },
  },
} as const;

const FIGURE_SPEC_SCHEMA = {
  type: "object",
  required: ["schemaVersion"],
  properties: {
    schemaVersion: { type: "integer", const: 1 },
    rows: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["all", "ids", "range"] },
        ids: { type: "array", items: { type: "string" } },
        start: { type: "integer", minimum: 0 },
        end: { type: "integer", minimum: 0 },
      },
    },
    columns: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["all", "ranges"] },
        ranges: { type: "array", items: { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 } },
      },
    },
    referenceRowId: { type: "string" },
    palette: {
      type: "string",
      enum: ["clustal", "clustalx", "taylor", "zappo", "hydrophobicity", "charge", "polarity", "conservation", "identity", "blosum62", "monochrome", "nucleotide"],
    },
    tracks: { type: "array", items: { type: "string" } },
    logoHeightMode: { type: "string", enum: ["occupancy-weighted", "information-only"] },
    theme: { type: "string", enum: ["publication-light", "transparent", "dark"] },
    layout: {
      type: "object",
      properties: {
        widthMm: { type: "number", exclusiveMinimum: 0 },
        cellWidthPx: { type: "number", exclusiveMinimum: 0 },
        cellHeightPx: { type: "number", exclusiveMinimum: 0 },
        showRuler: { type: "boolean" },
        showBreakMarkers: { type: "boolean" },
        title: { type: "string" },
      },
    },
    png: {
      type: "object",
      properties: { dpi: { type: "integer", enum: [300, 600, 1200] } },
    },
  },
} as const;

export const MCP_TOOLS = [
  {
    name: "inspect_alignment",
    description:
      "Inspect a protein MSA file (.a3m, .fasta, .aln, .sto, or .gz) and return dimensions, format, raw & parsed SHA-256 identity, ColabFold chain lengths/cardinality, embedded tracks, and parse diagnostics.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: { ...COMMON_SOURCE_PROPS },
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
        ...COMMON_SOURCE_PROPS,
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
        ...COMMON_SOURCE_PROPS,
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
        ...COMMON_SOURCE_PROPS,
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
      "Validate an external scientific annotation TrackSpec@1 (scalar, interval, or multi-mutation marker) against an alignment's coordinates, row IDs, SHA-256/sequenceSha256 digest, and WT residues.",
    inputSchema: {
      type: "object",
      required: ["path", "track"],
      properties: {
        ...COMMON_SOURCE_PROPS,
        track: TRACK_SPEC_SCHEMA,
      },
    },
  },
  {
    name: "export_figure",
    description:
      "Render a publication-quality SVG or 300/600/1200 DPI PNG figure from FigureSpec@1 into an authorized output path using atomic file creation.",
    inputSchema: {
      type: "object",
      required: ["path", "outputPath"],
      properties: {
        ...COMMON_SOURCE_PROPS,
        outputPath: { type: "string", description: "Authorized output .svg or .png path inside --allow-write." },
        overwrite: { type: "boolean", default: false },
        spec: FIGURE_SPEC_SCHEMA,
        tracks: { type: "array", items: TRACK_SPEC_SCHEMA },
      },
    },
  },
] as const;

export interface McpServerOptions {
  readonly sandbox: SandboxConfig;
  readonly cache?: ModelCacheOptions;
}

const VALID_FORMATS = new Set(["auto", "a3m", "fasta", "clustal", "stockholm"]);
const VALID_SORTS = new Set([
  "original",
  "name-asc",
  "name-desc",
  "identity-desc",
  "identity-asc",
  "coverage-desc",
  "coverage-asc",
]);

function modelIdentityPayload(model: AlignmentModel, rawSha256: string) {
  return {
    rawSha256,
    parsedIdentityVersion: model.source.parsedIdentityVersion,
    parsedSha256: model.source.parsedSha256,
    format: model.source.format,
    blockIndex: model.source.blockIndex,
  };
}

/**
 * Standard MCP JSON-RPC 2.0 stdio server (supports protocol versions 2024-11-05 & 2025-03-26).
 * Backed by DirectorySandbox (O_NOFOLLOW + atomic writes) and content-verified ReadOnlyModelCache.
 */
export class SeqLoomMcpServer {
  readonly sandbox: DirectorySandbox;
  readonly cache: ReadOnlyModelCache;
  readonly #activeRequests = new Map<string | number, AbortController>();
  #runningTools = 0;
  readonly #toolQueue: Array<() => void> = [];

  async #acquireTool(signal: AbortSignal): Promise<void> {
    checkCancelled(signal);
    if (this.#runningTools < MAX_CONCURRENT_TOOLS) { this.#runningTools++; return; }
    if (this.#toolQueue.length >= MAX_QUEUED_TOOLS) throw new SeqLoomError("LIMIT_EXCEEDED", "MCP request queue is full");
    await new Promise<void>((resolve, reject) => {
      const start = () => { signal.removeEventListener("abort", cancel); this.#runningTools++; resolve(); };
      const cancel = () => {
        const i = this.#toolQueue.indexOf(start);
        if (i >= 0) this.#toolQueue.splice(i, 1);
        reject(new SeqLoomError("CANCELLED", "Queued request cancelled"));
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.#toolQueue.push(start);
    });
  }

  #releaseTool(): void {
    this.#runningTools--;
    this.#toolQueue.shift()?.();
  }

  constructor(options: McpServerOptions) {
    this.sandbox = new DirectorySandbox(options.sandbox);
    this.cache = new ReadOnlyModelCache(options.cache);
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const validId = req?.id === undefined || req?.id === null || typeof req?.id === "string" ||
      (typeof req?.id === "number" && Number.isFinite(req.id));
    if (!req || typeof req !== "object" || Array.isArray(req) || req.jsonrpc !== "2.0" || typeof req.method !== "string" || !validId) {
      return {
        jsonrpc: "2.0",
        id: validId ? req?.id ?? null : null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }

    const isNotification = req.id === undefined;

    if (req.id !== undefined && req.id !== null && this.#activeRequests.has(req.id)) {
      return { jsonrpc: "2.0", id: req.id, error: { code: -32600, message: "Request ID is already active" } };
    }

    if (req.method === "notifications/initialized") {
      return null;
    }

    if (req.method === "notifications/cancelled") {
      const targetId = req.params?.requestId as string | number | undefined;
      if (targetId !== undefined) {
        const ctrl = this.#activeRequests.get(targetId);
        if (ctrl) ctrl.abort();
      }
      return null;
    }

    if (req.method === "initialize") {
      if (isNotification) return null;
      const requested = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : null;
      // Per MCP spec: negotiate supported version; if client version is unsupported, return server's latest supported version
      const negotiated =
        requested && (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : MCP_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          protocolVersion: negotiated,
          supportedProtocolVersions: SUPPORTED_MCP_VERSIONS,
          capabilities: { tools: {} },
          serverInfo: { name: "seqloom", version: MCP_SERVER_VERSION },
        },
      };
    }

    if (req.method === "ping") {
      return isNotification ? null : { jsonrpc: "2.0", id: req.id ?? null, result: {} };
    }

    if (req.method === "tools/list") {
      if (isNotification) return null;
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
        if (isNotification) return null;
        return {
          jsonrpc: "2.0",
          id: req.id ?? null,
          error: { code: -32602, message: "Missing tool name" },
        };
      }

      const ctrl = new AbortController();
      if (req.id !== undefined && req.id !== null) {
        this.#activeRequests.set(req.id, ctrl);
      }

      let acquired = false;
      try {
        await this.#acquireTool(ctrl.signal);
        acquired = true;
        const data = await this.callTool(name, args, ctrl.signal);
        checkCancelled(ctrl.signal);
        if (isNotification) return null;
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
        if (isNotification) return null;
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
      } finally {
        if (acquired) this.#releaseTool();
        if (req.id !== undefined && req.id !== null) {
          this.#activeRequests.delete(req.id);
        }
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  #parseCommonSourceArgs(args: Record<string, unknown>): {
    path: string;
    format: Format | "auto";
    blockIndex: number;
    expectedSourceSha256?: string;
  } {
    if (typeof args.path !== "string" || !args.path) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Missing required string argument 'path'");
    }
    const formatRaw = args.format ?? "auto";
    if (typeof formatRaw !== "string" || !VALID_FORMATS.has(formatRaw)) {
      throw new SeqLoomError("INVALID_ARGUMENT", `Unsupported format: ${String(formatRaw)}`);
    }
    const blockIndexRaw = args.blockIndex ?? 0;
    if (typeof blockIndexRaw !== "number" || !Number.isInteger(blockIndexRaw) || blockIndexRaw < 0) {
      throw new SeqLoomError("INVALID_ARGUMENT", "blockIndex must be a non-negative integer");
    }
    let expectedSourceSha256: string | undefined;
    if (args.expectedSourceSha256 !== undefined) {
      if (typeof args.expectedSourceSha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(args.expectedSourceSha256)) {
        throw new SeqLoomError("INVALID_ARGUMENT", "expectedSourceSha256 must be a 64-char hex SHA-256 digest");
      }
      expectedSourceSha256 = args.expectedSourceSha256.toLowerCase();
    }
    return {
      path: args.path,
      format: formatRaw as Format | "auto",
      blockIndex: blockIndexRaw,
      expectedSourceSha256,
    };
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    checkCancelled(signal);
    const src = this.#parseCommonSourceArgs(args);

    switch (name) {
      case "inspect_alignment": {
        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );
        return {
          cacheHit,
          identity: modelIdentityPayload(model, rawSha256),
          format: model.source.format,
          rowCount: model.rowCount,
          width: model.width,
          totalInsertions: model.totalInsertions,
          byteLength: model.source.byteLength,
          sha256: rawSha256,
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
      }

      case "query_rows": {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 50;
        if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
          throw new SeqLoomError("INVALID_ARGUMENT", "offset must be a non-negative integer");
        }
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw new SeqLoomError("INVALID_ARGUMENT", "limit must be an integer between 1 and 500");
        }
        const sortRaw = args.sort ?? "original";
        if (typeof sortRaw !== "string" || !VALID_SORTS.has(sortRaw)) {
          throw new SeqLoomError("INVALID_ARGUMENT", `Unsupported sort mode: ${String(sortRaw)}`);
        }
        const search = typeof args.search === "string" ? args.search : undefined;

        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );

        let refIdx = 0;
        if (args.ref !== undefined) {
          if (typeof args.ref !== "string") {
            throw new SeqLoomError("INVALID_ARGUMENT", "ref must be a string rowId or sequence name");
          }
          const r = model.resolveRow(args.ref);
          if (r.status !== "mapped") {
            throw new SeqLoomError("IDENTITY_MISMATCH", `Reference row '${args.ref}' could not be resolved (${r.status})`);
          }
          refIdx = r.value;
        }

        await cancellationPoint(signal);
        const proj = buildProjection(model, { referenceRow: refIdx, nameQuery: search, sort: sortRaw as RowSortMode });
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
        await cancellationPoint(signal);
        return {
          cacheHit,
          identity: modelIdentityPayload(model, rawSha256),
          totalRows: model.rowCount,
          totalMatched: proj.visibleRows.length,
          offset,
          limit,
          rows,
        };
      }

      case "resolve_coordinate": {
        if (typeof args.row !== "string" || !args.row) {
          throw new SeqLoomError("INVALID_ARGUMENT", "Missing required string argument 'row'");
        }
        const hasCol = args.column !== undefined;
        const hasRes = args.residue !== undefined;
        if (hasCol === hasRes) {
          throw new SeqLoomError("INVALID_ARGUMENT", "Provide exactly one of 'column' or 'residue'");
        }

        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );
        const resolvedRow = model.resolveRow(args.row);
        if (resolvedRow.status !== "mapped") {
          throw new SeqLoomError("IDENTITY_MISMATCH", `Row '${args.row}' could not be resolved (${resolvedRow.status})`);
        }
        const rowIdx = resolvedRow.value;

        if (hasCol) {
          if (typeof args.column !== "number" || !Number.isInteger(args.column)) {
            throw new SeqLoomError("INVALID_ARGUMENT", "column must be an integer");
          }
          const col = args.column;
          return {
            cacheHit,
            identity: modelIdentityPayload(model, rawSha256),
            rowId: model.rows[rowIdx].id,
            sequenceIdentity: model.getRowSequenceIdentity(rowIdx),
            column: col,
            symbol: col >= 1 && col <= model.width ? model.at(rowIdx, col) : null,
            result: model.resolveColumnToResidue(rowIdx, col),
          };
        }
        if (typeof args.residue !== "number" || !Number.isInteger(args.residue)) {
          throw new SeqLoomError("INVALID_ARGUMENT", "residue must be an integer");
        }
        const resPos = args.residue;
        const result = model.resolveResidueToLocal(rowIdx, resPos);
        let symbol: string | null = null;
        if (result.status === "mapped") {
          symbol =
            result.value.kind === "match"
              ? model.at(rowIdx, result.value.column)
              : (model.getInsertionAt(rowIdx, result.value.afterMatchColumn)?.[result.value.offset - 1] ?? null);
        }
        return {
          cacheHit,
          identity: modelIdentityPayload(model, rawSha256),
          rowId: model.rows[rowIdx].id,
          sequenceIdentity: model.getRowSequenceIdentity(rowIdx),
          residuePosition: resPos,
          symbol,
          result,
        };
      }

      case "query_statistics": {
        const cols = args.columns;
        if (
          !Array.isArray(cols) ||
          cols.length === 0 ||
          cols.length > 200 ||
          cols.some((c) => typeof c !== "number" || !Number.isInteger(c) || c < 1)
        ) {
          throw new SeqLoomError("INVALID_ARGUMENT", "columns must be an array of 1..200 positive integers");
        }
        const logoMode: LogoHeightMode =
          args.logoMode === undefined || args.logoMode === "occupancy-weighted"
            ? "occupancy-weighted"
            : args.logoMode === "information-only"
              ? "information-only"
              : (() => {
                  throw new SeqLoomError("INVALID_ARGUMENT", `Unsupported logoMode: ${String(args.logoMode)}`);
                })();

        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );
        await cancellationPoint(signal);
        const columnStats = cols.map((c) => columnStatistics(model, c, { logoMode }));
        const insertions =
          args.includeInsertions === true
            ? allInsertionStatistics(model).filter((b) => !b.available || b.affected > 0)
            : undefined;
        await cancellationPoint(signal);
        return {
          cacheHit,
          identity: modelIdentityPayload(model, rawSha256),
          format: model.source.format,
          rowCount: model.rowCount,
          width: model.width,
          logoMode,
          columns: columnStats,
          ...(insertions ? { insertions } : {}),
        };
      }

      case "validate_track": {
        if (!args.track || typeof args.track !== "object") {
          throw new SeqLoomError("INVALID_ARGUMENT", "Missing track object");
        }
        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );
        const validation = validateTrack(model, args.track as TrackSpec);
        return { cacheHit, identity: modelIdentityPayload(model, rawSha256), ...validation };
      }

      case "export_figure": {
        if (typeof args.outputPath !== "string" || !args.outputPath) {
          throw new SeqLoomError("INVALID_ARGUMENT", "Missing required string argument 'outputPath'");
        }
        const overwrite = args.overwrite === true;
        // Pre-validate output path before heavy rendering
        this.sandbox.resolveWritePath(args.outputPath, overwrite);

        const { model, cacheHit, rawSha256 } = await this.cache.getOrLoad(
          src.path,
          { format: src.format, blockIndex: src.blockIndex, expectedSourceSha256: src.expectedSourceSha256, signal },
          this.sandbox,
        );
        const spec: FigureSpec = (args.spec as FigureSpec | undefined) ?? { schemaVersion: 1 };
        const tracks = Array.isArray(args.tracks) ? (args.tracks as TrackSpec[]) : [];
        await cancellationPoint(signal);

        const isPng = extname(args.outputPath).toLowerCase() === ".png";
        if (isPng) {
          const res = await renderFigurePng(model, spec, tracks);
          await cancellationPoint(signal);
          const writtenPath = await this.sandbox.safeWriteFile(args.outputPath, res.png, overwrite, signal);
          return {
            cacheHit,
            identity: modelIdentityPayload(model, rawSha256),
            mediaType: "image/png",
            outputPath: writtenPath,
            bytes: res.png.byteLength,
            widthPx: res.widthPx,
            heightPx: res.heightPx,
            dpi: res.dpi,
            metadata: res.metadata,
            warnings: res.warnings,
          };
        }
        const res = renderFigureSvg(model, spec, tracks);
        await cancellationPoint(signal);
        const writtenPath = await this.sandbox.safeWriteFile(args.outputPath, res.svg, overwrite, signal);
        return {
          cacheHit,
          identity: modelIdentityPayload(model, rawSha256),
          mediaType: "image/svg+xml",
          outputPath: writtenPath,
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

export async function runMcpStdioServer(options: McpServerOptions): Promise<number> {
  const server = new SeqLoomMcpServer(options);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();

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

    const task = server.handleRequest(req).then((resp) => {
      if (resp !== null) process.stdout.write(`${JSON.stringify(resp)}\n`);
    }).catch((err: unknown) => {
      process.stderr.write(`MCP request failed: ${err instanceof Error ? err.message : String(err)}\n`);
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  }

  await Promise.allSettled(pending);
  server.cache.clear();
  return 0;
}

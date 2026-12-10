import type { SeqLoomErrorCode } from "../core/errors.ts";
import type { TransferableAlignmentData } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import type { ParseOptions } from "../parsers/limits.ts";

/**
 * Compact TypedArray column summary computed once in Worker and transferred zero-copy.
 * For L = 2,000 columns, total size is ~34 KiB (vs several MiB for full JS objects).
 */
export interface CompactColumnSummary {
  readonly width: number;
  /** Occupancy-weighted normalized conservation in [0, 1]. */
  readonly conservation: Float32Array;
  /** Non-gap residue coverage in [0, 1]. */
  readonly nonGapCoverage: Float32Array;
  /** Valid 20-AA fraction in [0, 1]. */
  readonly validFraction: Float32Array;
  /** Alphabet code of consensus standard AA (1..20), or 0 if no valid residues. */
  readonly consensusCode: Uint8Array;
  /** Length = width + 1 for A3M (fraction of rows with insertion at boundary 0..width), or null for non-A3M. */
  readonly insertionFrequency: Float32Array | null;
}

/**
 * Downsampled RGBA bitmap for the Minimap, computed in Worker and transferred zero-copy.
 */
export interface MinimapBitmap {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

/**
 * Pairwise statistics of every row against a reference row (NaN = unavailable).
 */
export interface CompactReferenceStats {
  readonly referenceRow: number;
  readonly identity: Float32Array;
  readonly coverage: Float32Array;
}

export type WorkerParseInput = string | Uint8Array | Blob;

export interface WorkerParseRequest {
  readonly type: "parse";
  readonly requestId: string;
  readonly generation: number;
  readonly input: WorkerParseInput;
  readonly options?: Omit<ParseOptions, "signal">;
  readonly minimap?: {
    readonly width: number;
    readonly height: number;
    readonly palette?: PaletteName;
  };
  readonly computeSummary?: boolean;
  readonly computeRefZeroStats?: boolean;
}

export interface WorkerCancelRequest {
  readonly type: "cancel";
  readonly requestId: string;
}

export type WorkerRequest = WorkerParseRequest | WorkerCancelRequest;

export interface WorkerParseSuccessResponse {
  readonly type: "parse.ok";
  readonly requestId: string;
  readonly generation: number;
  readonly alignment: TransferableAlignmentData;
  readonly summary: CompactColumnSummary | null;
  readonly minimap: MinimapBitmap | null;
  readonly refZeroStats: CompactReferenceStats | null;
  readonly parseMs: number;
}

export interface WorkerErrorResponse {
  readonly type: "error";
  readonly requestId: string;
  readonly generation: number;
  readonly error: {
    readonly code: SeqLoomErrorCode | "INTERNAL_ERROR";
    readonly message: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export type WorkerResponse = WorkerParseSuccessResponse | WorkerErrorResponse;

/** Minimal transport interface satisfied by Web Worker, MessagePort, and test harnesses. */
export interface WorkerPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message" | "error", listener: (ev: { data?: unknown; message?: string }) => void): void;
  removeEventListener(type: "message" | "error", listener: (ev: { data?: unknown; message?: string }) => void): void;
  terminate?(): void;
}

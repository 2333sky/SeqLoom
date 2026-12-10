import { SeqLoomError } from "../core/errors.ts";
import type { PaletteName } from "../core/palettes.ts";
import type { LogoHeightMode } from "../core/statistics.ts";

export interface FigureRowsSpec {
  readonly mode: "all" | "ids" | "range";
  readonly ids?: readonly string[];
  /** 0-based inclusive start row index when mode === "range". */
  readonly start?: number;
  /** 0-based inclusive end row index when mode === "range". */
  readonly end?: number;
}

export interface FigureColumnsSpec {
  readonly mode: "all" | "ranges";
  /** 1-based inclusive match column ranges (may be non-contiguous). */
  readonly ranges?: readonly (readonly [number, number])[];
}

export interface FigureLayoutSpec {
  /** Target physical width in millimeters (e.g. 85 single-column, 178 double-column). */
  readonly widthMm?: number;
  readonly cellWidthPx?: number;
  readonly cellHeightPx?: number;
  readonly labelWidthPx?: number;
  readonly fontFamily?: string;
  readonly showRuler?: boolean;
  readonly showBreakMarkers?: boolean;
  readonly title?: string;
}

export interface FigurePngSpec {
  readonly dpi: 300 | 600 | 1200;
}

export interface FigureSpec {
  readonly schemaVersion: 1;
  readonly rows?: FigureRowsSpec;
  readonly columns?: FigureColumnsSpec;
  readonly referenceRowId?: string;
  readonly palette?: PaletteName;
  /** Built-in track IDs ("logo", "conservation", "coverage", "insertion") or embedded/external TrackSpec IDs. */
  readonly tracks?: readonly string[];
  readonly logoHeightMode?: LogoHeightMode;
  readonly theme?: "publication-light" | "transparent" | "dark";
  readonly layout?: FigureLayoutSpec;
  readonly png?: FigurePngSpec;
}

export interface ExportLimits {
  readonly maxCells: number;
  readonly maxPngSide: number;
  readonly maxPngPixels: number;
}

export const DEFAULT_EXPORT_LIMITS: ExportLimits = Object.freeze({
  maxCells: 200_000,
  maxPngSide: 16_384,
  maxPngPixels: 64_000_000,
});

export function validateFigureSpec(spec: FigureSpec): void {
  if (!spec || spec.schemaVersion !== 1) {
    throw new SeqLoomError(
      "INVALID_ARGUMENT",
      `Unsupported FigureSpec schemaVersion: ${String((spec as { schemaVersion?: unknown })?.schemaVersion)}`,
    );
  }
  if (spec.png && spec.png.dpi !== 300 && spec.png.dpi !== 600 && spec.png.dpi !== 1200) {
    throw new SeqLoomError("INVALID_ARGUMENT", `PNG dpi must be 300, 600, or 1200; got ${String(spec.png.dpi)}`);
  }
  if (spec.layout?.widthMm !== undefined && (!Number.isFinite(spec.layout.widthMm) || spec.layout.widthMm <= 0)) {
    throw new SeqLoomError("INVALID_ARGUMENT", "layout.widthMm must be a positive finite number");
  }
  if (spec.layout?.cellWidthPx !== undefined && (!Number.isFinite(spec.layout.cellWidthPx) || spec.layout.cellWidthPx <= 0)) {
    throw new SeqLoomError("INVALID_ARGUMENT", "layout.cellWidthPx must be a positive finite number");
  }
  if (spec.layout?.cellHeightPx !== undefined && (!Number.isFinite(spec.layout.cellHeightPx) || spec.layout.cellHeightPx <= 0)) {
    throw new SeqLoomError("INVALID_ARGUMENT", "layout.cellHeightPx must be a positive finite number");
  }
}

import {
  ALPHABET_CHARS,
  CODE_GAP,
  CODE_STANDARD_MAX,
  CODE_STANDARD_MIN,
  CODE_STOP,
} from "../core/alphabet.ts";
import { blosum62Score, resolveCellColor, type PaletteName } from "../core/palettes.ts";
import type { ColumnStatistics } from "../core/statistics.ts";

/** 0 = dark glyph (#0f172a), 1 = light glyph (#ffffff). */
export type ForegroundTone = 0 | 1;

export interface FastCellColor {
  readonly bgCss: string;
  /** Packed little-endian ABGR 32-bit integer for direct Uint32Array ImageData writes. */
  readonly abgr: number;
  readonly fgTone: ForegroundTone;
}

const GAP_ABGR = packRgba(255, 255, 255, 0);
const GAP_SOLID_ABGR = packRgba(248, 250, 252, 255);
const UNKNOWN_ABGR = packRgba(226, 232, 240, 255);
const STOP_ABGR = packRgba(254, 202, 202, 255);

export function packRgba(r: number, g: number, b: number, a = 255): number {
  return ((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
}

export function hexToAbgr(hex: string): number {
  if (!hex.startsWith("#") || hex.length !== 7) return GAP_SOLID_ABGR;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return packRgba(r, g, b, 255);
}

function isStaticPalette(palette: PaletteName): boolean {
  return (
    palette === "clustal" ||
    palette === "taylor" ||
    palette === "zappo" ||
    palette === "hydrophobicity" ||
    palette === "charge" ||
    palette === "polarity" ||
    palette === "monochrome"
  );
}

/**
 * Pre-computed zero-allocation color lookup tables for 60 FPS Canvas2D & ImageData rendering.
 * Eliminates hex parsing and object allocations inside tight cell rendering loops.
 */
export class PaletteColorLUT {
  readonly palette: PaletteName;
  readonly isStatic: boolean;
  readonly bgCss: readonly string[];
  readonly bgAbgr: Uint32Array;
  readonly fgTone: Uint8Array;

  // Conservation gradient LUT (256 discrete bins from #f8fafc -> #1d4ed8)
  static readonly #consCss: string[] = [];
  static readonly #consAbgr = new Uint32Array(256);
  static readonly #consTone = new Uint8Array(256);
  static #consInit = false;

  // Reusable scratch object to avoid per-cell allocations in dynamic palettes
  readonly #scratch: { bgCss: string; abgr: number; fgTone: ForegroundTone } = {
    bgCss: "transparent",
    abgr: GAP_ABGR,
    fgTone: 0,
  };

  constructor(palette: PaletteName) {
    this.palette = palette;
    this.isStatic = isStaticPalette(palette);
    const n = ALPHABET_CHARS.length;
    const css: string[] = new Array(n);
    const abgr = new Uint32Array(n);
    const tone = new Uint8Array(n);

    const staticFallback: PaletteName = this.isStatic ? palette : "clustal";
    for (let code = 0; code < n; code++) {
      const c = resolveCellColor(staticFallback, { code });
      css[code] = c.bg;
      abgr[code] = c.bg === "transparent" ? GAP_SOLID_ABGR : hexToAbgr(c.bg);
      tone[code] = c.fg === "#ffffff" ? 1 : 0;
    }

    this.bgCss = css;
    this.bgAbgr = abgr;
    this.fgTone = tone;

    if (!PaletteColorLUT.#consInit) {
      for (let i = 0; i < 256; i++) {
        const t = i / 255;
        const r = Math.round(248 - t * (248 - 29));
        const g = Math.round(250 - t * (250 - 78));
        const b = Math.round(252 - t * (252 - 216));
        PaletteColorLUT.#consCss[i] = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
        PaletteColorLUT.#consAbgr[i] = packRgba(r, g, b, 255);
        PaletteColorLUT.#consTone[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.54 ? 0 : 1;
      }
      PaletteColorLUT.#consInit = true;
    }
  }

  /**
   * Resolves cell color for any Tier 1/2/3 palette.
   * Note: returns a shared scratch object — consume fields immediately within the render loop.
   */
  resolve(
    code: number,
    refCode: number,
    conservationVal: number,
    colStats?: ColumnStatistics,
  ): FastCellColor {
    if (this.isStatic) {
      this.#scratch.bgCss = this.bgCss[code] ?? "#e2e8f0";
      this.#scratch.abgr = this.bgAbgr[code] ?? UNKNOWN_ABGR;
      this.#scratch.fgTone = (this.fgTone[code] ?? 0) as ForegroundTone;
      return this.#scratch;
    }

    if (code === CODE_GAP) {
      this.#scratch.bgCss = "transparent";
      this.#scratch.abgr = GAP_SOLID_ABGR;
      this.#scratch.fgTone = 0;
      return this.#scratch;
    }
    if (code === CODE_STOP) {
      this.#scratch.bgCss = "#fecaca";
      this.#scratch.abgr = STOP_ABGR;
      this.#scratch.fgTone = 0;
      return this.#scratch;
    }
    if (code < CODE_STANDARD_MIN || code > CODE_STANDARD_MAX) {
      this.#scratch.bgCss = "#e2e8f0";
      this.#scratch.abgr = UNKNOWN_ABGR;
      this.#scratch.fgTone = 0;
      return this.#scratch;
    }

    if (this.palette === "conservation") {
      const bin = Math.max(0, Math.min(255, Math.round(conservationVal * 255)));
      this.#scratch.bgCss = PaletteColorLUT.#consCss[bin];
      this.#scratch.abgr = PaletteColorLUT.#consAbgr[bin];
      this.#scratch.fgTone = PaletteColorLUT.#consTone[bin] as ForegroundTone;
      return this.#scratch;
    }

    if (this.palette === "identity") {
      if (refCode < CODE_STANDARD_MIN || refCode > CODE_STANDARD_MAX) {
        this.#scratch.bgCss = "#f1f5f9";
        this.#scratch.abgr = packRgba(241, 245, 249, 255);
        this.#scratch.fgTone = 0;
      } else if (code === refCode) {
        this.#scratch.bgCss = "#f1f5f9";
        this.#scratch.abgr = packRgba(241, 245, 249, 255);
        this.#scratch.fgTone = 0;
      } else {
        this.#scratch.bgCss = "#fde047";
        this.#scratch.abgr = packRgba(253, 224, 71, 255);
        this.#scratch.fgTone = 0;
      }
      return this.#scratch;
    }

    if (this.palette === "blosum62") {
      const score = blosum62Score(code, refCode);
      if (score === null) {
        this.#scratch.bgCss = "#e2e8f0";
        this.#scratch.abgr = UNKNOWN_ABGR;
        this.#scratch.fgTone = 0;
      } else if (code === refCode) {
        this.#scratch.bgCss = "#1d4ed8";
        this.#scratch.abgr = packRgba(29, 78, 216, 255);
        this.#scratch.fgTone = 1;
      } else if (score >= 2) {
        this.#scratch.bgCss = "#60a5fa";
        this.#scratch.abgr = packRgba(96, 165, 250, 255);
        this.#scratch.fgTone = 0;
      } else if (score >= 0) {
        this.#scratch.bgCss = "#dbeafe";
        this.#scratch.abgr = packRgba(219, 234, 254, 255);
        this.#scratch.fgTone = 0;
      } else {
        this.#scratch.bgCss = "#fee2e2";
        this.#scratch.abgr = packRgba(254, 226, 226, 255);
        this.#scratch.fgTone = 0;
      }
      return this.#scratch;
    }

    // ClustalX (uses columnStats if provided, otherwise falls back to static Clustal)
    const c = resolveCellColor("clustalx", { code, columnStats: colStats });
    this.#scratch.bgCss = c.bg;
    this.#scratch.abgr = c.bg === "#ffffff" ? packRgba(255, 255, 255, 255) : hexToAbgr(c.bg);
    this.#scratch.fgTone = c.fg === "#ffffff" ? 1 : 0;
    return this.#scratch;
  }
}

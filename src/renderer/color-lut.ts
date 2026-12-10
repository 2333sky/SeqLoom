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

  #set(bgCss: string, abgr: number, fgTone: ForegroundTone = 0): FastCellColor {
    this.#scratch.bgCss = bgCss;
    this.#scratch.abgr = abgr;
    this.#scratch.fgTone = fgTone;
    return this.#scratch;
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
      return this.#set(
        this.bgCss[code] ?? "#e2e8f0",
        this.bgAbgr[code] ?? UNKNOWN_ABGR,
        (this.fgTone[code] ?? 0) as ForegroundTone,
      );
    }

    if (code === CODE_GAP) return this.#set("transparent", GAP_SOLID_ABGR);
    if (code === CODE_STOP) return this.#set("#fecaca", STOP_ABGR);
    if (code < CODE_STANDARD_MIN || code > CODE_STANDARD_MAX) return this.#set("#e2e8f0", UNKNOWN_ABGR);

    if (this.palette === "conservation") {
      const bin = Math.max(0, Math.min(255, Math.round(conservationVal * 255)));
      return this.#set(
        PaletteColorLUT.#consCss[bin],
        PaletteColorLUT.#consAbgr[bin],
        PaletteColorLUT.#consTone[bin] as ForegroundTone,
      );
    }

    if (this.palette === "identity") {
      if (refCode < CODE_STANDARD_MIN || refCode > CODE_STANDARD_MAX || code === refCode) {
        return this.#set("#f1f5f9", hexToAbgr("#f1f5f9"));
      }
      return this.#set("#fde047", hexToAbgr("#fde047"));
    }

    if (this.palette === "blosum62") {
      const score = blosum62Score(code, refCode);
      if (score === null) return this.#set("#e2e8f0", UNKNOWN_ABGR);
      const hex = code === refCode ? "#1d4ed8" : score >= 2 ? "#60a5fa" : score >= 0 ? "#dbeafe" : "#fee2e2";
      return this.#set(hex, hexToAbgr(hex), code === refCode ? 1 : 0);
    }

    // ClustalX (uses columnStats if provided, otherwise falls back to static Clustal)
    const c = resolveCellColor("clustalx", { code, columnStats: colStats });
    return this.#set(c.bg, hexToAbgr(c.bg), c.fg === "#ffffff" ? 1 : 0);
  }
}

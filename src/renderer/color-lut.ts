import { ALPHABET_CHARS, CODE_GAP, CODE_STANDARD_MAX, CODE_STANDARD_MIN, CODE_STOP } from "../core/alphabet.ts";
import { resolveCellColor, type PaletteName } from "../core/palettes.ts";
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

export function packRgba(r: number, g: number, b: number, a = 255): number {
  return ((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255);
}

export function hexToAbgr(hex: string): number {
  if (!hex.startsWith("#") || hex.length !== 7) return GAP_SOLID_ABGR;
  return packRgba(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255);
}

const isStaticPalette = (p: PaletteName): boolean =>
  p !== "clustalx" && p !== "conservation" && p !== "identity" && p !== "blosum62";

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

  static readonly #consCss: string[] = [];
  static readonly #consAbgr = new Uint32Array(256);
  static readonly #consTone = new Uint8Array(256);
  static #consInit = false;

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
        const r = Math.round(248 - t * 219);
        const g = Math.round(250 - t * 172);
        const b = Math.round(252 - t * 36);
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

  resolve(code: number, refCode: number, conservationVal: number, colStats?: ColumnStatistics): FastCellColor {
    if (this.isStatic) {
      return this.#set(this.bgCss[code] ?? "#e2e8f0", this.bgAbgr[code] ?? UNKNOWN_ABGR, (this.fgTone[code] ?? 0) as ForegroundTone);
    }
    if (this.palette === "conservation" && code >= CODE_STANDARD_MIN && code <= CODE_STANDARD_MAX) {
      const bin = Math.max(0, Math.min(255, Math.round(conservationVal * 255)));
      return this.#set(PaletteColorLUT.#consCss[bin], PaletteColorLUT.#consAbgr[bin], PaletteColorLUT.#consTone[bin] as ForegroundTone);
    }
    if (code === CODE_GAP) return this.#set("transparent", GAP_SOLID_ABGR);
    const c = resolveCellColor(this.palette, { code, referenceCode: refCode, columnStats: colStats });
    return this.#set(c.bg, c.bg === "transparent" ? GAP_SOLID_ABGR : hexToAbgr(c.bg), c.fg === "#ffffff" ? 1 : 0);
  }
}

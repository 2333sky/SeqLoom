import { ALPHABET_CHARS } from "../core/alphabet.ts";
import type { ForegroundTone } from "./color-lut.ts";

export interface GlyphAtlasKey {
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly dpr: number;
  readonly fontFamily: string;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(type: "2d", options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
}

const DARK_TEXT = "#171717";
const LIGHT_TEXT = "#f5f5f5";

/**
 * Monochrome alpha-masked Glyph Atlas (v0.3 spec §5.2).
 * Pre-renders ONLY 28 alphabet symbols x 2 contrast tones (dark/light) = 56 glyphs.
 * Because backgrounds are drawn separately, switching palettes, ClustalX, Conservation,
 * or BLOSUM62 NEVER invalidates or bloats the atlas.
 */
export class MonochromeGlyphAtlas {
  #canvas: CanvasLike | null = null;
  #key = "";
  #glyphW = 0;
  #glyphH = 0;
  #dpr = 1;
  #rebuildCount = 0;

  readonly #createCanvas: (w: number, h: number) => CanvasLike | null;
  readonly #contextOptions: CanvasRenderingContext2DSettings | undefined;

  constructor(createCanvas?: (w: number, h: number) => CanvasLike | null, contextOptions?: CanvasRenderingContext2DSettings) {
    this.#contextOptions = contextOptions;
    this.#createCanvas =
      createCanvas ??
      ((w, h) => {
        if (typeof OffscreenCanvas !== "undefined") {
          return new OffscreenCanvas(w, h) as unknown as CanvasLike;
        }
        if (typeof document !== "undefined") {
          const el = document.createElement("canvas");
          el.width = w;
          el.height = h;
          return el as unknown as CanvasLike;
        }
        return null;
      });
  }

  get canvas(): CanvasLike | null {
    return this.#canvas;
  }

  get glyphPhysicalWidth(): number {
    return this.#glyphW;
  }

  get glyphPhysicalHeight(): number {
    return this.#glyphH;
  }

  get rebuildCount(): number {
    return this.#rebuildCount;
  }

  /** Ensures the atlas matches the current cell dimensions and DPR; no-op if unchanged. */
  ensure(spec: GlyphAtlasKey): boolean {
    const cw = Math.max(1, Math.round(spec.cellWidth * spec.dpr));
    const ch = Math.max(1, Math.round(spec.cellHeight * spec.dpr));
    const key = `${cw}x${ch}@${spec.dpr}|${spec.fontFamily}`;
    if (key === this.#key && this.#canvas !== null) {
      return true;
    }

    const numChars = ALPHABET_CHARS.length; // 28
    const totalW = cw * numChars;
    const totalH = ch * 2; // row 0 = dark ink, row 1 = light ink
    const canvas = this.#createCanvas(totalW, totalH);
    if (!canvas) return false;
    canvas.width = totalW;
    canvas.height = totalH;

    const ctx = canvas.getContext("2d", this.#contextOptions);
    if (!ctx) return false;

    ctx.clearRect(0, 0, totalW, totalH);
    const fontSize = Math.max(7, Math.floor(Math.min(cw * 0.82, ch * 0.72)));
    ctx.font = `600 ${fontSize}px ${spec.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let tone = 0; tone < 2; tone++) {
      ctx.fillStyle = tone === 0 ? DARK_TEXT : LIGHT_TEXT;
      const cy = tone * ch + ch / 2 + 0.5;
      for (let i = 0; i < numChars; i++) {
        const cx = i * cw + cw / 2;
        ctx.fillText(ALPHABET_CHARS[i], cx, cy);
      }
    }

    this.#canvas = canvas;
    this.#key = key;
    this.#glyphW = cw;
    this.#glyphH = ch;
    this.#dpr = spec.dpr;
    this.#rebuildCount++;
    return true;
  }

  /** Computes the source rectangle (in physical atlas pixels) for `(code, fgTone)`. */
  getSourceRect(code: number, fgTone: ForegroundTone): { sx: number; sy: number; sw: number; sh: number } {
    return {
      sx: code * this.#glyphW,
      sy: fgTone * this.#glyphH,
      sw: this.#glyphW,
      sh: this.#glyphH,
    };
  }

  get dpr(): number {
    return this.#dpr;
  }

  dispose(): void {
    this.#canvas = null;
    this.#key = "";
  }
}

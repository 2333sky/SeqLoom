import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import type { TrackSpec } from "../core/tracks.ts";
import {
  DEFAULT_EXPORT_LIMITS,
  type ExportLimits,
  type FigureSpec,
} from "./figure-spec.ts";
import { renderFigureSvg, type SvgExportResult } from "./svg.ts";

export interface PngExportResult {
  readonly png: Uint8Array;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dpi: 300 | 600 | 1200;
  readonly metadata: SvgExportResult["metadata"];
  readonly warnings: readonly string[];
}

// Standard IEEE 802.3 CRC32 lookup table for PNG chunk integrity
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Injects (or replaces) a PNG `pHYs` chunk immediately after `IHDR` so print tools
 * (Illustrator, Word, LaTeX, Preview) read the exact requested physical DPI (300/600/1200).
 */
export function injectPngPhysChunk(png: Uint8Array, dpi: number): Uint8Array {
  if (png.length < 33) {
    throw new SeqLoomError("INVALID_ARGUMENT", "Input is too short to be a valid PNG");
  }
  for (let i = 0; i < 8; i++) {
    if (png[i] !== PNG_SIG[i]) {
      throw new SeqLoomError("INVALID_ARGUMENT", "Invalid PNG signature");
    }
  }

  // Pixels per meter: 1 inch = 0.0254 m
  const ppm = Math.round(dpi / 0.0254);

  // Build 21-byte pHYs chunk: 4-byte length (9) + 4-byte type ("pHYs") + 9-byte payload + 4-byte CRC
  const physChunk = new Uint8Array(21);
  const view = new DataView(physChunk.buffer);
  view.setUint32(0, 9, false);
  physChunk[4] = 112; // 'p'
  physChunk[5] = 72;  // 'H'
  physChunk[6] = 89;  // 'Y'
  physChunk[7] = 115; // 's'
  view.setUint32(8, ppm, false);  // pixels per unit X
  view.setUint32(12, ppm, false); // pixels per unit Y
  physChunk[16] = 1;              // unit specifier: 1 = meter
  view.setUint32(17, crc32(physChunk.subarray(4, 17)), false);

  // Rebuild PNG: signature + IHDR + pHYs + remaining chunks (stripping any existing pHYs)
  const chunks: Uint8Array[] = [png.subarray(0, 8)];
  let offset = 8;
  let inserted = false;
  while (offset + 12 <= png.length) {
    const chunkLen = new DataView(png.buffer, png.byteOffset + offset, 4).getUint32(0, false);
    const totalChunkSize = 12 + chunkLen;
    if (offset + totalChunkSize > png.length) break;
    const type = String.fromCharCode(
      png[offset + 4],
      png[offset + 5],
      png[offset + 6],
      png[offset + 7],
    );
    if (type !== "pHYs") {
      chunks.push(png.subarray(offset, offset + totalChunkSize));
      if (type === "IHDR" && !inserted) {
        chunks.push(physChunk);
        inserted = true;
      }
    }
    offset += totalChunkSize;
  }

  let totalLen = 0;
  for (const c of chunks) totalLen += c.byteLength;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Headless publication-grade PNG exporter powered by optional `@resvg/resvg-js`.
 * Enforces maxPngSide (16,384 px) and maxPngPixels (64M px) before rasterizing,
 * and embeds exact physical DPI in the PNG `pHYs` chunk.
 */
export async function renderFigurePng(
  model: AlignmentModel,
  spec: FigureSpec,
  externalTracks: readonly TrackSpec[] = [],
  limits: Partial<ExportLimits> = {},
): Promise<PngExportResult> {
  const effectiveLimits: ExportLimits = {
    maxCells: limits.maxCells ?? DEFAULT_EXPORT_LIMITS.maxCells,
    maxPngSide: limits.maxPngSide ?? DEFAULT_EXPORT_LIMITS.maxPngSide,
    maxPngPixels: limits.maxPngPixels ?? DEFAULT_EXPORT_LIMITS.maxPngPixels,
  };

  const svgResult = renderFigureSvg(model, spec, externalTracks, effectiveLimits);
  const dpi = spec.png?.dpi ?? 300;

  const targetWidthPx =
    svgResult.widthMm !== undefined
      ? Math.max(1, Math.round((svgResult.widthMm / 25.4) * dpi))
      : Math.max(1, Math.round((svgResult.widthPx * dpi) / 96));
  const targetHeightPx = Math.max(
    1,
    Math.round((svgResult.heightPx / svgResult.widthPx) * targetWidthPx),
  );

  if (
    targetWidthPx > effectiveLimits.maxPngSide ||
    targetHeightPx > effectiveLimits.maxPngSide ||
    targetWidthPx * targetHeightPx > effectiveLimits.maxPngPixels
  ) {
    throw new SeqLoomError(
      "LIMIT_EXCEEDED",
      `Target PNG dimensions (${targetWidthPx}x${targetHeightPx} at ${dpi} DPI) exceed limits (max side ${effectiveLimits.maxPngSide}, max pixels ${effectiveLimits.maxPngPixels}).`,
      {
        widthPx: targetWidthPx,
        heightPx: targetHeightPx,
        dpi,
        maxPngSide: effectiveLimits.maxPngSide,
        maxPngPixels: effectiveLimits.maxPngPixels,
      },
    );
  }

  type ResvgConstructor = new (
    svg: string,
    opts?: Record<string, unknown>,
  ) => { render(): { asPng(): Uint8Array; width: number; height: number } };

  let ResvgCtor: ResvgConstructor | undefined;
  try {
    const resvgPkg = "@resvg/resvg-js";
    const mod = (await import(/* @vite-ignore */ resvgPkg)) as { Resvg?: unknown };
    ResvgCtor = mod.Resvg as unknown as ResvgConstructor;
  } catch {
    throw new SeqLoomError(
      "CAPABILITY_UNAVAILABLE",
      "Headless PNG export requires optional dependency '@resvg/resvg-js'. Install it or export SVG instead.",
    );
  }

  if (!ResvgCtor) {
    throw new SeqLoomError("CAPABILITY_UNAVAILABLE", "Resvg renderer is unavailable in this environment.");
  }

  const resvg = new ResvgCtor(svgResult.svg, {
    fitTo: { mode: "width", value: targetWidthPx },
    font: { loadSystemFonts: true },
  });
  const rendered = resvg.render();
  const rawPng = rendered.asPng();
  const pngWithPhys = injectPngPhysChunk(new Uint8Array(rawPng), dpi);

  return {
    png: pngWithPhys,
    widthPx: rendered.width,
    heightPx: rendered.height,
    dpi,
    metadata: svgResult.metadata,
    warnings: svgResult.warnings,
  };
}

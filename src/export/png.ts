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

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Injects (or replaces) a PNG `pHYs` chunk immediately after `IHDR` so print tools
 * (Illustrator, Word, LaTeX, Preview) read the exact requested physical DPI (300/600/1200).
 */
export function injectPngPhysChunk(png: Uint8Array, dpi: number): Uint8Array {
  if (png.length < 33) throw new SeqLoomError("INVALID_ARGUMENT", "Input too short for PNG");
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (dv.getUint32(0) !== 0x89504e47 || dv.getUint32(4) !== 0x0d0a1a0a) {
    throw new SeqLoomError("INVALID_ARGUMENT", "Invalid PNG signature");
  }

  const ppm = Math.round(dpi / 0.0254);
  const physChunk = new Uint8Array(21);
  const view = new DataView(physChunk.buffer);
  view.setUint32(0, 9);
  view.setUint32(4, 0x70485973); // "pHYs"
  view.setUint32(8, ppm);
  view.setUint32(12, ppm);
  physChunk[16] = 1;
  view.setUint32(17, crc32(physChunk.subarray(4, 17)));

  const chunks: Uint8Array[] = [png.subarray(0, 8)];
  let offset = 8;
  let inserted = false;
  let totalLen = 8;
  while (offset + 12 <= png.length) {
    const size = 12 + dv.getUint32(offset);
    if (offset + size > png.length) break;
    const tag = dv.getUint32(offset + 4);
    if (tag !== 0x70485973) {
      chunks.push(png.subarray(offset, offset + size));
      totalLen += size;
      if (tag === 0x49484452 && !inserted) {
        chunks.push(physChunk);
        totalLen += 21;
        inserted = true;
      }
    }
    offset += size;
  }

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

export {
  DEFAULT_EXPORT_LIMITS,
  validateFigureSpec,
  type ExportLimits,
  type FigureColumnsSpec,
  type FigureLayoutSpec,
  type FigurePngSpec,
  type FigureRowsSpec,
  type FigureSpec,
} from "./figure-spec.ts";
export { LOGO_GLYPH_PATHS, getLogoGlyphPath } from "./logo-paths.ts";
export { escapeXml, renderFigureSvg, type SvgExportResult } from "./svg.ts";
export { injectPngPhysChunk, renderFigurePng, type PngExportResult } from "./png.ts";

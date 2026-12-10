import { CODE_GAP, LOG2_20, codeToChar } from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import { logoLetterColor, resolveCellColor, type PaletteName } from "../core/palettes.ts";
import { buildProjection } from "../core/projection.ts";
import {
  allInsertionStatistics,
  columnStatistics,
  type ColumnStatistics,
  type LogoHeightMode,
} from "../core/statistics.ts";
import {
  resolveScalarTrackToMatchColumns,
  validateTrack,
  type TrackSpec,
} from "../core/tracks.ts";
import {
  DEFAULT_EXPORT_LIMITS,
  validateFigureSpec,
  type ExportLimits,
  type FigureSpec,
} from "./figure-spec.ts";
import { getLogoGlyphPath } from "./logo-paths.ts";

export interface SvgExportResult {
  readonly svg: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly metadata: {
    readonly figureSpecVersion: 1;
    readonly sourceFormat: string;
    readonly sourceSha256?: string;
    readonly totalRows: number;
    readonly totalColumns: number;
    readonly renderedRows: number;
    readonly renderedColumns: number;
    readonly referenceRowId: string;
    readonly palette: PaletteName;
    readonly logoHeightMode: LogoHeightMode;
    readonly statisticsScope: "full-alignment-unweighted";
    readonly tracks: readonly string[];
  };
  readonly warnings: readonly string[];
}

interface ThemeColors {
  readonly bg: string | null;
  readonly text: string;
  readonly muted: string;
  readonly border: string;
  readonly trackBg: string;
  readonly accent: string;
  readonly breakStroke: string;
}

const THEMES: Record<"publication-light" | "transparent" | "dark", ThemeColors> = {
  "publication-light": {
    bg: "#ffffff",
    text: "#0f172a",
    muted: "#475569",
    border: "#cbd5e1",
    trackBg: "#f8fafc",
    accent: "#2563eb",
    breakStroke: "#94a3b8",
  },
  transparent: {
    bg: null,
    text: "#0f172a",
    muted: "#475569",
    border: "#cbd5e1",
    trackBg: "rgba(248, 250, 252, 0.7)",
    accent: "#2563eb",
    breakStroke: "#94a3b8",
  },
  dark: {
    bg: "#0f172a",
    text: "#f8fafc",
    muted: "#94a3b8",
    border: "#334155",
    trackBg: "#1e293b",
    accent: "#60a5fa",
    breakStroke: "#64748b",
  },
};

export function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeColor(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  // Allow only safe hex colors or simple rgb/rgba strings to prevent SVG attribute injection
  if (/^#[0-9a-fA-F]{3,8}$/.test(color) || /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+)?\s*\)$/.test(color)) {
    return color;
  }
  return fallback;
}

function truncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return maxChars > 1 ? `${text.slice(0, maxChars - 1)}…` : text.slice(0, maxChars);
}

/**
 * Pure, zero-DOM publication-quality SVG renderer shared by Browser UI, Node CLI, and MCP.
 */
export function renderFigureSvg(
  model: AlignmentModel,
  spec: FigureSpec,
  externalTracks: readonly TrackSpec[] = [],
  limits: Partial<ExportLimits> = {},
): SvgExportResult {
  validateFigureSpec(spec);
  const effectiveLimits: ExportLimits = {
    maxCells: limits.maxCells ?? DEFAULT_EXPORT_LIMITS.maxCells,
    maxPngSide: limits.maxPngSide ?? DEFAULT_EXPORT_LIMITS.maxPngSide,
    maxPngPixels: limits.maxPngPixels ?? DEFAULT_EXPORT_LIMITS.maxPngPixels,
  };

  const warnings: string[] = [];

  // Resolve reference row
  let refRowIndex = 0;
  if (spec.referenceRowId !== undefined) {
    const resolved = model.resolveRow(spec.referenceRowId);
    if (resolved.status !== "mapped") {
      throw new SeqLoomError(
        "IDENTITY_MISMATCH",
        `Reference row '${spec.referenceRowId}' could not be resolved (${resolved.status})`,
      );
    }
    refRowIndex = resolved.value;
  }

  // Resolve row selection
  let includeRows: number[] | undefined;
  const rowsSpec = spec.rows ?? { mode: "all" };
  if (rowsSpec.mode === "ids") {
    if (!rowsSpec.ids || rowsSpec.ids.length === 0) {
      throw new SeqLoomError("INVALID_ARGUMENT", "rows.ids must be non-empty when rows.mode === 'ids'");
    }
    includeRows = rowsSpec.ids.map((id) => {
      const r = model.resolveRow(id);
      if (r.status !== "mapped") {
        throw new SeqLoomError("IDENTITY_MISMATCH", `Row '${id}' could not be resolved (${r.status})`);
      }
      return r.value;
    });
  } else if (rowsSpec.mode === "range") {
    const start = rowsSpec.start ?? 0;
    const end = rowsSpec.end ?? model.rowCount - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= model.rowCount || start > end) {
      throw new SeqLoomError("INVALID_ARGUMENT", `Invalid row range [${start}, ${end}]`);
    }
    includeRows = [];
    for (let r = start; r <= end; r++) includeRows.push(r);
  }

  // Resolve column selection
  const colsSpec = spec.columns ?? { mode: "all" };
  const projection = buildProjection(model, {
    referenceRow: refRowIndex,
    includeRows,
    columnRanges: colsSpec.mode === "ranges" ? colsSpec.ranges : undefined,
  });

  const numRows = projection.visibleRows.length;
  const numCols = projection.visibleCols.length;
  if (numRows === 0 || numCols === 0) {
    throw new SeqLoomError("INVALID_ARGUMENT", "Figure selection resulted in zero rows or zero columns");
  }

  const totalCells = numRows * numCols;
  if (totalCells > effectiveLimits.maxCells) {
    throw new SeqLoomError(
      "LIMIT_EXCEEDED",
      `Figure cell count (${totalCells}) exceeds limit (${effectiveLimits.maxCells}). Narrow rows or column ranges.`,
      {
        cells: totalCells,
        maxCells: effectiveLimits.maxCells,
        suggestedMaxRows: Math.max(1, Math.floor(effectiveLimits.maxCells / numCols)),
      },
    );
  }

  const palette: PaletteName = spec.palette ?? "clustal";
  const logoMode: LogoHeightMode = spec.logoHeightMode ?? "occupancy-weighted";
  const themeKey = spec.theme ?? "publication-light";
  const theme = THEMES[themeKey];

  const cellW = spec.layout?.cellWidthPx ?? 14;
  const cellH = spec.layout?.cellHeightPx ?? 16;
  const labelW = spec.layout?.labelWidthPx ?? 150;
  const fontFamily = spec.layout?.fontFamily ?? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const showRuler = spec.layout?.showRuler ?? true;
  const showBreakMarkers = spec.layout?.showBreakMarkers ?? true;
  const breakGapW = showBreakMarkers ? Math.max(10, Math.round(cellW * 0.9)) : 0;

  // Map available embedded + validated external tracks by ID
  const trackMap = new Map<string, TrackSpec>();
  for (const t of model.embeddedTracks) trackMap.set(t.id, t);
  for (const t of externalTracks) {
    const check = validateTrack(model, t);
    if (!check.valid) {
      throw new SeqLoomError(
        check.errors[0].code,
        `Invalid external track '${t.id}': ${check.errors[0].message}`,
        { trackId: t.id, errors: check.errors },
      );
    }
    trackMap.set(t.id, t);
  }

  const requestedTracks = spec.tracks ?? ["logo", "conservation"];

  // Compute full-alignment statistics for each visible column (unweighted full population!)
  const visibleColStats = new Map<number, ColumnStatistics>();
  const needsColStats =
    palette === "clustalx" ||
    palette === "conservation" ||
    requestedTracks.includes("logo") ||
    requestedTracks.includes("conservation") ||
    requestedTracks.includes("coverage");

  if (needsColStats) {
    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      visibleColStats.set(col, columnStatistics(model, col, { logoMode }));
    }
  }

  const insertionStats =
    requestedTracks.includes("insertion") && model.source.format === "a3m"
      ? allInsertionStatistics(model)
      : null;

  if (requestedTracks.includes("insertion") && model.source.format !== "a3m") {
    warnings.push(`Track 'insertion' skipped because format '${model.source.format}' has no insertion boundaries.`);
  }

  // Compute X coordinates for each visible column, inserting breakGapW before non-contiguous segments
  const breakSet = new Set(projection.columnBreaks);
  const colX = new Float64Array(numCols);
  const margin = 16;
  const matrixX = margin + labelW + 10;
  let cursorX = matrixX;
  for (let vi = 0; vi < numCols; vi++) {
    if (breakSet.has(vi)) {
      cursorX += breakGapW;
    }
    colX[vi] = cursorX;
    cursorX += cellW;
  }
  const matrixRightX = cursorX;
  const widthPx = Math.ceil(matrixRightX + margin);

  // Layout vertical bands
  let cursorY = margin;
  const titleH = spec.layout?.title ? 24 : 0;
  const titleY = cursorY + 16;
  cursorY += titleH;

  const trackBands: { id: string; label: string; y: number; h: number }[] = [];
  for (const tid of requestedTracks) {
    if (tid === "insertion" && !insertionStats) continue;
    if (tid === "logo") {
      trackBands.push({ id: "logo", label: logoMode === "occupancy-weighted" ? "Logo (occ.)" : "Logo (bits)", y: cursorY, h: 48 });
      cursorY += 54;
    } else if (tid === "conservation") {
      trackBands.push({ id: "conservation", label: "Conservation", y: cursorY, h: 26 });
      cursorY += 32;
    } else if (tid === "coverage") {
      trackBands.push({ id: "coverage", label: "Coverage", y: cursorY, h: 24 });
      cursorY += 30;
    } else if (tid === "insertion") {
      trackBands.push({ id: "insertion", label: "Insertion freq", y: cursorY, h: 24 });
      cursorY += 30;
    } else {
      const ext = trackMap.get(tid);
      if (!ext) {
        warnings.push(`Requested track '${tid}' was not found; skipped.`);
        continue;
      }
      const h = ext.height ?? (ext.data.kind === "interval" ? 18 : 26);
      trackBands.push({ id: ext.id, label: ext.label, y: cursorY, h });
      cursorY += h + 6;
    }
  }

  const rulerH = showRuler ? 20 : 0;
  const rulerY = cursorY;
  cursorY += rulerH;

  const matrixY = cursorY;
  const matrixH = numRows * cellH;
  cursorY += matrixH + margin;
  const heightPx = Math.ceil(cursorY);

  // Physical dimensions if widthMm requested
  const widthMm = spec.layout?.widthMm;
  const heightMm = widthMm !== undefined ? Number(((heightPx / widthPx) * widthMm).toFixed(2)) : undefined;

  const parts: string[] = [];
  const dimAttrs =
    widthMm !== undefined && heightMm !== undefined
      ? `width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthPx} ${heightPx}"`
      : `width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}"`;

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" ${dimAttrs} role="img" aria-label="${escapeXml(spec.layout?.title ?? "SeqLoom MSA Figure")}">`,
  );
  parts.push(
    `<style>.sl-lbl{font-family:${escapeXml(fontFamily)};font-size:11px;fill:${theme.text}}.sl-muted{font-family:${escapeXml(fontFamily)};font-size:10px;fill:${theme.muted}}.sl-cell{font-family:${escapeXml(fontFamily)};font-size:${Math.max(8, Math.round(cellH * 0.72))}px;font-weight:600;text-anchor:middle;dominant-baseline:central}</style>`,
  );

  if (theme.bg !== null) {
    parts.push(`<rect x="0" y="0" width="${widthPx}" height="${heightPx}" fill="${theme.bg}"/>`);
  }

  if (spec.layout?.title) {
    parts.push(
      `<text x="${margin}" y="${titleY}" class="sl-lbl" style="font-size:14px;font-weight:700">${escapeXml(spec.layout.title)}</text>`,
    );
  }

  // Render Track Bands
  const maxLabelChars = Math.max(8, Math.floor(labelW / 7));
  for (const band of trackBands) {
    parts.push(
      `<text x="${matrixX - 10}" y="${band.y + band.h / 2 + 4}" text-anchor="end" class="sl-muted">${escapeXml(truncateLabel(band.label, maxLabelChars))}</text>`,
    );

    if (band.id === "logo") {
      parts.push(`<rect x="${matrixX}" y="${band.y}" width="${matrixRightX - matrixX}" height="${band.h}" fill="${theme.trackBg}" stroke="${theme.border}" stroke-width="0.5"/>`);
      for (let vi = 0; vi < numCols; vi++) {
        const col = projection.visibleCols[vi];
        const stats = visibleColStats.get(col);
        if (!stats || stats.logo.length === 0) continue;
        let stackBottom = band.y + band.h - 1;
        const usableH = band.h - 2;
        for (const letter of stats.logo) {
          const letterH = (letter.height / LOG2_20) * usableH;
          if (letterH < 0.6) continue;
          const path = getLogoGlyphPath(letter.residue);
          if (!path) continue;
          const yTop = stackBottom - letterH;
          const fill = logoLetterColor(letter.residue, palette);
          const sx = ((cellW - 1) / 100).toFixed(4);
          const sy = (letterH / 100).toFixed(4);
          parts.push(
            `<path d="${path}" fill="${fill}" fill-rule="evenodd" transform="translate(${(colX[vi] + 0.5).toFixed(2)},${yTop.toFixed(2)}) scale(${sx},${sy})"/>`,
          );
          stackBottom = yTop;
        }
      }
    } else if (band.id === "conservation" || band.id === "coverage") {
      parts.push(`<rect x="${matrixX}" y="${band.y}" width="${matrixRightX - matrixX}" height="${band.h}" fill="${theme.trackBg}" stroke="${theme.border}" stroke-width="0.5"/>`);
      for (let vi = 0; vi < numCols; vi++) {
        const col = projection.visibleCols[vi];
        const stats = visibleColStats.get(col);
        if (!stats) continue;
        const val = band.id === "conservation" ? stats.conservation : stats.nonGapCoverage;
        const barH = Math.max(0, Math.min(1, val)) * (band.h - 2);
        if (barH <= 0.2) continue;
        const yTop = band.y + band.h - 1 - barH;
        parts.push(
          `<rect x="${(colX[vi] + 0.5).toFixed(2)}" y="${yTop.toFixed(2)}" width="${(cellW - 1).toFixed(2)}" height="${barH.toFixed(2)}" fill="${band.id === "conservation" ? theme.accent : "#0d9488"}"/>`,
        );
      }
    } else if (band.id === "insertion" && insertionStats) {
      parts.push(`<rect x="${matrixX}" y="${band.y}" width="${matrixRightX - matrixX}" height="${band.h}" fill="${theme.trackBg}" stroke="${theme.border}" stroke-width="0.5"/>`);
      for (let vi = 0; vi < numCols; vi++) {
        const col = projection.visibleCols[vi];
        // Render insertion boundary right after column `col`
        const ins = insertionStats[col];
        if (!ins?.available || !ins.frequency || ins.frequency <= 0) continue;
        const barH = Math.max(1, ins.frequency * (band.h - 2));
        const bx = colX[vi] + cellW - 2;
        parts.push(
          `<rect x="${bx.toFixed(2)}" y="${(band.y + band.h - 1 - barH).toFixed(2)}" width="3" height="${barH.toFixed(2)}" fill="#ea580c"/>`,
        );
      }
    } else {
      const ext = trackMap.get(band.id);
      if (ext) {
        renderExternalTrackBand(parts, model, ext, projection.visibleCols, colX, band.y, band.h, cellW, matrixX, matrixRightX, theme);
      }
    }
  }

  // Render Ruler (1-based original match columns)
  if (showRuler) {
    const tickStep = cellW >= 12 ? 5 : 10;
    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      const isSegEdge = vi === 0 || breakSet.has(vi) || vi === numCols - 1 || breakSet.has(vi + 1);
      if (isSegEdge || col % tickStep === 0) {
        const cx = colX[vi] + cellW / 2;
        parts.push(
          `<line x1="${cx.toFixed(2)}" y1="${rulerY + rulerH - 5}" x2="${cx.toFixed(2)}" y2="${rulerY + rulerH - 1}" stroke="${theme.muted}" stroke-width="0.8"/>`,
        );
        parts.push(
          `<text x="${cx.toFixed(2)}" y="${rulerY + rulerH - 7}" text-anchor="middle" class="sl-muted">${col}</text>`,
        );
      }
    }
  }

  // Render Rows & Matrix Cells
  for (let vr = 0; vr < numRows; vr++) {
    const origRow = projection.visibleRows[vr];
    const rowMeta = model.rows[origRow];
    const ry = matrixY + vr * cellH;
    const isRef = origRow === refRowIndex;
    parts.push(
      `<text x="${matrixX - 10}" y="${(ry + cellH / 2 + 4).toFixed(2)}" text-anchor="end" class="sl-lbl"${isRef ? ' style="font-weight:700"' : ""}>${escapeXml(truncateLabel(rowMeta.name, maxLabelChars))}</text>`,
    );

    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      const code = model.codeAtUnchecked(origRow, col - 1);
      const refCode = model.codeAtUnchecked(refRowIndex, col - 1);
      const color = resolveCellColor(palette, {
        code,
        columnStats: visibleColStats.get(col),
        referenceCode: refCode,
      });
      const x = colX[vi];
      if (color.bg !== "transparent") {
        parts.push(
          `<rect x="${x.toFixed(2)}" y="${ry.toFixed(2)}" width="${cellW.toFixed(2)}" height="${cellH.toFixed(2)}" fill="${color.bg}"/>`,
        );
      }
      if (cellW >= 7) {
        const ch = code === CODE_GAP ? "-" : codeToChar(code);
        parts.push(
          `<text x="${(x + cellW / 2).toFixed(2)}" y="${(ry + cellH / 2).toFixed(2)}" class="sl-cell" fill="${color.fg}">${escapeXml(ch)}</text>`,
        );
      }
    }
  }

  // Render Non-Contiguous Column Break Markers
  if (showBreakMarkers && projection.columnBreaks.length > 0) {
    const topY = trackBands.length > 0 ? trackBands[0].y : matrixY;
    const botY = matrixY + matrixH;
    for (const breakVi of projection.columnBreaks) {
      const bx = colX[breakVi] - breakGapW / 2;
      parts.push(
        `<line x1="${bx.toFixed(2)}" y1="${topY}" x2="${bx.toFixed(2)}" y2="${botY}" stroke="${theme.breakStroke}" stroke-width="1.2" stroke-dasharray="3 3"/>`,
      );
      parts.push(
        `<text x="${bx.toFixed(2)}" y="${Math.max(12, matrixY - 6)}" text-anchor="middle" class="sl-muted">//</text>`,
      );
    }
  }

  parts.push("</svg>");

  return {
    svg: parts.join("\n"),
    widthPx,
    heightPx,
    widthMm,
    heightMm,
    metadata: {
      figureSpecVersion: 1,
      sourceFormat: model.source.format,
      sourceSha256: model.source.sha256,
      totalRows: model.rowCount,
      totalColumns: model.width,
      renderedRows: numRows,
      renderedColumns: numCols,
      referenceRowId: model.rows[refRowIndex].id,
      palette,
      logoHeightMode: logoMode,
      statisticsScope: "full-alignment-unweighted",
      tracks: trackBands.map((b) => b.id),
    },
    warnings,
  };
}

function renderExternalTrackBand(
  parts: string[],
  model: AlignmentModel,
  track: TrackSpec,
  visibleCols: Uint32Array,
  colX: Float64Array,
  y: number,
  h: number,
  cellW: number,
  matrixX: number,
  matrixRightX: number,
  theme: ThemeColors,
): void {
  parts.push(
    `<rect x="${matrixX}" y="${y}" width="${matrixRightX - matrixX}" height="${h}" fill="${theme.trackBg}" stroke="${theme.border}" stroke-width="0.5"/>`,
  );

  if (track.data.kind === "scalar") {
    const { values } = resolveScalarTrackToMatchColumns(model, track);
    let minVal = track.data.domain ? track.data.domain[0] : Infinity;
    let maxVal = track.data.domain ? track.data.domain[1] : -Infinity;
    if (!track.data.domain) {
      for (const v of values) {
        if (v !== null) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
      }
      if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return;
      if (minVal === maxVal) {
        minVal -= 1;
        maxVal += 1;
      }
    }
    const span = maxVal - minVal;
    const mode = track.data.display ?? "bar";
    if (mode === "line") {
      const pts: string[] = [];
      for (let vi = 0; vi < visibleCols.length; vi++) {
        const v = values[visibleCols[vi] - 1];
        if (v === null) continue;
        const norm = Math.max(0, Math.min(1, (v - minVal) / span));
        const px = colX[vi] + cellW / 2;
        const py = y + h - 2 - norm * (h - 4);
        pts.push(`${px.toFixed(2)},${py.toFixed(2)}`);
      }
      if (pts.length >= 2) {
        parts.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${theme.accent}" stroke-width="1.5"/>`);
      }
    } else {
      for (let vi = 0; vi < visibleCols.length; vi++) {
        const v = values[visibleCols[vi] - 1];
        if (v === null) continue;
        const norm = Math.max(0, Math.min(1, (v - minVal) / span));
        const barH = Math.max(0.5, norm * (h - 2));
        parts.push(
          `<rect x="${(colX[vi] + 0.5).toFixed(2)}" y="${(y + h - 1 - barH).toFixed(2)}" width="${(cellW - 1).toFixed(2)}" height="${barH.toFixed(2)}" fill="${theme.accent}"/>`,
        );
      }
    }
  } else if (track.data.kind === "interval") {
    // Build fast match-column -> visible index lookup
    const colToVi = new Map<number, number>();
    for (let vi = 0; vi < visibleCols.length; vi++) colToVi.set(visibleCols[vi], vi);

    const rowIdx = track.binding.coordinate === "residue" && track.binding.rowId
      ? model.findRowById(track.binding.rowId)
      : null;

    for (const span of track.data.spans) {
      let matchStart = span.start;
      let matchEnd = span.end;
      if (track.binding.coordinate === "residue" && rowIdx !== null) {
        const s = model.resolveResidueToLocal(rowIdx, span.start);
        const e = model.resolveResidueToLocal(rowIdx, span.end);
        if (s.status !== "mapped" || e.status !== "mapped") continue;
        matchStart = s.value.kind === "match" ? s.value.column : s.value.afterMatchColumn + 1;
        matchEnd = e.value.kind === "match" ? e.value.column : e.value.afterMatchColumn;
      }
      // Draw contiguous visible segments of this interval
      let segStartVi = -1;
      for (let c = matchStart; c <= matchEnd; c++) {
        const vi = colToVi.get(c);
        if (vi !== undefined) {
          if (segStartVi === -1) segStartVi = vi;
          const nextVi = colToVi.get(c + 1);
          const endsSeg = c === matchEnd || nextVi === undefined || nextVi !== vi + 1;
          if (endsSeg) {
            const sx = colX[segStartVi];
            const sw = colX[vi] + cellW - sx;
            const fill = sanitizeColor(span.color, "#6366f1");
            parts.push(
              `<rect x="${sx.toFixed(2)}" y="${(y + 2).toFixed(2)}" width="${sw.toFixed(2)}" height="${(h - 4).toFixed(2)}" rx="2" fill="${fill}"/>`,
            );
            if (span.label && sw >= 24) {
              parts.push(
                `<text x="${(sx + sw / 2).toFixed(2)}" y="${(y + h / 2 + 3).toFixed(2)}" text-anchor="middle" style="font-size:9px;fill:#ffffff;font-weight:600">${escapeXml(truncateLabel(span.label, Math.floor(sw / 6)))}</text>`,
              );
            }
            segStartVi = -1;
          }
        }
      }
    }
  } else if (track.data.kind === "marker") {
    const colToVi = new Map<number, number>();
    for (let vi = 0; vi < visibleCols.length; vi++) colToVi.set(visibleCols[vi], vi);
    const rowIdx = track.binding.coordinate === "residue" && track.binding.rowId
      ? model.findRowById(track.binding.rowId)
      : null;

    // Group markers by match column so multi-mutation sites stack cleanly without losing records
    const byCol = new Map<number, number>();
    for (const item of track.data.items) {
      let col = item.position;
      if (track.binding.coordinate === "residue" && rowIdx !== null) {
        const local = model.resolveResidueToLocal(rowIdx, item.position);
        if (local.status !== "mapped" || local.value.kind !== "match") continue;
        col = local.value.column;
      }
      const vi = colToVi.get(col);
      if (vi === undefined) continue;
      const stackIdx = byCol.get(col) ?? 0;
      byCol.set(col, stackIdx + 1);
      const cx = colX[vi] + cellW / 2;
      const cy = Math.max(y + 4, y + h - 5 - stackIdx * 6);
      const fill = sanitizeColor(item.color, "#dc2626");
      parts.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="2.6" fill="${fill}"/>`);
    }
  }
}

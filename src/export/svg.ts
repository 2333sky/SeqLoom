import { CODE_GAP, LOG2_20, codeToChar } from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import { logoLetterColor, resolveCellColor, type PaletteName } from "../core/palettes.ts";
import { buildProjection, type Projection } from "../core/projection.ts";
import {
  allInsertionStatistics,
  columnStatistics,
  type ColumnStatistics,
  type LogoHeightMode,
} from "../core/statistics.ts";
import {
  contiguousScalarRuns,
  projectTrack,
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

const LIGHT_THEME: ThemeColors = {
  bg: "#ffffff",
  text: "#171717",
  muted: "#525252",
  border: "#d4d4d4",
  trackBg: "#fafaf9",
  accent: "#0f766e",
  breakStroke: "#737373",
};

const THEMES: Record<"publication-light" | "transparent" | "dark", ThemeColors> = {
  "publication-light": LIGHT_THEME,
  transparent: { ...LIGHT_THEME, bg: null, trackBg: "rgba(250,250,249,0.7)" },
  dark: { bg: "#141415", text: "#ededed", muted: "#a1a1a6", border: "#2e2e32", trackBg: "#1c1c1f", accent: "#2dd4bf", breakStroke: "#7c7c84" },
};

const XML_MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeXml(raw: string): string {
  return raw.replace(/[&<>"']/g, (c) => XML_MAP[c]);
}

function sanitizeColor(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  return /^#[0-9a-fA-F]{3,8}$/.test(color) || /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+)?\s*\)$/.test(color)
    ? color
    : fallback;
}

function truncateLabel(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : maxChars > 1 ? `${text.slice(0, maxChars - 1)}…` : text.slice(0, maxChars);
}

const f2 = (n: number): string => n.toFixed(2);
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const svgRect = (x: number, y: number, w: number, h: number, fill: string, extra = ""): string =>
  `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}"${extra} fill="${fill}"/>`;
const svgText = (x: number | string, y: number | string, body: string, attrs = ""): string =>
  `<text x="${x}" y="${y}"${attrs}>${body}</text>`;
const svgLine = (x1: number | string, y1: number, x2: number | string, y2: number, stroke: string, attrs = ""): string =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}"${attrs}/>`;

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
  const effectiveLimits: ExportLimits = { ...DEFAULT_EXPORT_LIMITS, ...limits };
  const warnings: string[] = [];

  let refRowIndex = 0;
  if (spec.referenceRowId !== undefined) {
    const resolved = model.resolveRow(spec.referenceRowId);
    if (resolved.status !== "mapped") {
      throw new SeqLoomError("IDENTITY_MISMATCH", `Reference row '${spec.referenceRowId}' unmapped (${resolved.status})`);
    }
    refRowIndex = resolved.value;
  }

  let includeRows: number[] | undefined;
  const rowsSpec = spec.rows ?? { mode: "all" };
  if (rowsSpec.mode === "ids") {
    if (!rowsSpec.ids?.length) throw new SeqLoomError("INVALID_ARGUMENT", "rows.ids must be non-empty");
    includeRows = rowsSpec.ids.map((id) => {
      const r = model.resolveRow(id);
      if (r.status !== "mapped") throw new SeqLoomError("IDENTITY_MISMATCH", `Row '${id}' unmapped (${r.status})`);
      return r.value;
    });
  } else if (rowsSpec.mode === "range") {
    const start = rowsSpec.start ?? 0;
    const end = rowsSpec.end ?? model.rowCount - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= model.rowCount || start > end) {
      throw new SeqLoomError("INVALID_ARGUMENT", `Invalid row range [${start}, ${end}]`);
    }
    includeRows = Array.from({ length: end - start + 1 }, (_, i) => start + i);
  }

  const colsSpec = spec.columns ?? { mode: "all" };
  const projection = buildProjection(model, {
    referenceRow: refRowIndex,
    includeRows,
    columnRanges: colsSpec.mode === "ranges" ? colsSpec.ranges : undefined,
  });

  const numRows = projection.visibleRows.length;
  const numCols = projection.visibleCols.length;
  if (numRows === 0 || numCols === 0) throw new SeqLoomError("INVALID_ARGUMENT", "Figure selection is empty");

  const totalCells = numRows * numCols;
  if (totalCells > effectiveLimits.maxCells) {
    throw new SeqLoomError("LIMIT_EXCEEDED", `Figure cells (${totalCells}) exceed maxCells (${effectiveLimits.maxCells})`, {
      cells: totalCells,
      maxCells: effectiveLimits.maxCells,
      suggestedMaxRows: Math.max(1, Math.floor(effectiveLimits.maxCells / numCols)),
    });
  }

  const palette: PaletteName = spec.palette ?? "clustal";
  const logoMode: LogoHeightMode = spec.logoHeightMode ?? "occupancy-weighted";
  const theme = THEMES[spec.theme ?? "publication-light"];
  const lay = spec.layout;
  const cellW = lay?.cellWidthPx ?? 14;
  const cellH = lay?.cellHeightPx ?? 16;
  const labelW = lay?.labelWidthPx ?? 150;
  const fontFamily = lay?.fontFamily ?? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const showRuler = lay?.showRuler ?? true;
  const showBreakMarkers = lay?.showBreakMarkers ?? true;
  const breakGapW = showBreakMarkers ? Math.max(10, Math.round(cellW * 0.9)) : 0;

  const trackMap = new Map<string, TrackSpec>();
  for (const t of model.embeddedTracks) trackMap.set(t.id, t);
  for (const t of externalTracks) {
    const check = validateTrack(model, t);
    if (!check.valid) throw new SeqLoomError(check.errors[0].code, `Invalid track '${t.id}': ${check.errors[0].message}`, { trackId: t.id, errors: check.errors });
    trackMap.set(t.id, t);
  }

  const requestedTracks = spec.tracks ?? ["logo", "conservation"];
  const visibleColStats = new Map<number, ColumnStatistics>();
  if (
    palette === "clustalx" ||
    palette === "conservation" ||
    requestedTracks.some((t) => t === "logo" || t === "conservation" || t === "coverage")
  ) {
    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      visibleColStats.set(col, columnStatistics(model, col, { logoMode }));
    }
  }

  const wantIns = requestedTracks.includes("insertion");
  const insertionStats = wantIns && model.source.format === "a3m" ? allInsertionStatistics(model) : null;
  if (wantIns && !insertionStats) warnings.push(`Track 'insertion' skipped for format '${model.source.format}'.`);

  const breakSet = new Set(projection.columnBreaks);
  const colX = new Float64Array(numCols);
  const margin = 16;
  const matrixX = margin + labelW + 10;
  let cursorX = matrixX;
  for (let vi = 0; vi < numCols; vi++) {
    if (breakSet.has(vi)) cursorX += breakGapW;
    colX[vi] = cursorX;
    cursorX += cellW;
  }
  const matrixRightX = cursorX;
  const widthPx = Math.ceil(matrixRightX + margin);

  let cursorY = margin;
  const titleY = cursorY + 16;
  if (lay?.title) cursorY += 24;

  const builtInMeta: Record<string, readonly [string, number]> = {
    logo: [logoMode === "occupancy-weighted" ? "Logo (occ.)" : "Logo (bits)", 48],
    conservation: ["Conservation", 26],
    coverage: ["Coverage", 24],
    insertion: ["Insertion freq", 24],
  };
  const trackBands: { id: string; label: string; y: number; h: number }[] = [];
  for (const tid of requestedTracks) {
    if (tid === "insertion" && !insertionStats) continue;
    const bm = builtInMeta[tid];
    if (bm) {
      trackBands.push({ id: tid, label: bm[0], y: cursorY, h: bm[1] });
      cursorY += bm[1] + 6;
    } else {
      const ext = trackMap.get(tid);
      if (!ext) {
        warnings.push(`Track '${tid}' not found; skipped.`);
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
  const heightPx = Math.ceil(matrixY + matrixH + margin);

  const widthMm = lay?.widthMm;
  const heightMm = widthMm !== undefined ? Number(((heightPx / widthPx) * widthMm).toFixed(2)) : undefined;

  const parts: string[] = [];
  const dimAttrs =
    widthMm !== undefined && heightMm !== undefined
      ? `width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthPx} ${heightPx}"`
      : `width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}"`;
  const escFont = escapeXml(fontFamily);

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" ${dimAttrs} role="img" aria-label="${escapeXml(lay?.title ?? "SeqLoom MSA Figure")}">`,
    `<style>.sl-lbl,.sl-muted,.sl-cell{font-family:${escFont}}.sl-lbl{font-size:11px;fill:${theme.text}}.sl-muted{font-size:10px;fill:${theme.muted}}.sl-cell{font-size:${Math.max(8, Math.round(cellH * 0.72))}px;font-weight:600;text-anchor:middle;dominant-baseline:central}</style>`,
  );

  if (theme.bg !== null) parts.push(svgRect(0, 0, widthPx, heightPx, theme.bg));
  if (lay?.title) parts.push(svgText(margin, titleY, escapeXml(lay.title), ' class="sl-lbl" style="font-size:14px;font-weight:700"'));

  const maxLabelChars = Math.max(8, Math.floor(labelW / 7));
  const trackBgRect = (y: number, h: number): string =>
    svgRect(matrixX, y, matrixRightX - matrixX, h, theme.trackBg, ` stroke="${theme.border}" stroke-width="0.5"`);

  for (const band of trackBands) {
    parts.push(svgText(matrixX - 10, band.y + band.h / 2 + 4, escapeXml(truncateLabel(band.label, maxLabelChars)), ' text-anchor="end" class="sl-muted"'));
    parts.push(trackBgRect(band.y, band.h));

    if (band.id === "logo") {
      for (let vi = 0; vi < numCols; vi++) {
        const stats = visibleColStats.get(projection.visibleCols[vi]);
        if (!stats?.logo.length) continue;
        let stackBottom = band.y + band.h - 1;
        const usableH = band.h - 2;
        for (const letter of stats.logo) {
          const letterH = (letter.height / LOG2_20) * usableH;
          if (letterH < 0.6) continue;
          const path = getLogoGlyphPath(letter.residue);
          if (!path) continue;
          const yTop = stackBottom - letterH;
          parts.push(
            `<path d="${path}" fill="${logoLetterColor(letter.residue, palette)}" fill-rule="evenodd" transform="translate(${f2(colX[vi] + 0.5)},${f2(yTop)}) scale(${((cellW - 1) / 100).toFixed(4)},${(letterH / 100).toFixed(4)})"/>`,
          );
          stackBottom = yTop;
        }
      }
    } else if (band.id === "conservation" || band.id === "coverage") {
      const fill = band.id === "conservation" ? theme.accent : "#737373";
      for (let vi = 0; vi < numCols; vi++) {
        const stats = visibleColStats.get(projection.visibleCols[vi]);
        if (!stats) continue;
        const barH = clamp01(band.id === "conservation" ? stats.conservation : stats.nonGapCoverage) * (band.h - 2);
        if (barH > 0.2) parts.push(svgRect(colX[vi] + 0.5, band.y + band.h - 1 - barH, cellW - 1, barH, fill));
      }
    } else if (band.id === "insertion" && insertionStats) {
      for (let vi = 0; vi < numCols; vi++) {
        const ins = insertionStats[projection.visibleCols[vi]];
        if (!ins?.available || !ins.frequency || ins.frequency <= 0) continue;
        const barH = Math.max(1, ins.frequency * (band.h - 2));
        parts.push(svgRect(colX[vi] + cellW - 2, band.y + band.h - 1 - barH, 3, barH, "#ea580c"));
      }
    } else {
      const ext = trackMap.get(band.id);
      if (ext) renderExternalTrackBand(parts, model, projection, ext, colX, band.y, band.h, cellW, theme, warnings);
    }
  }

  if (showRuler) {
    const tickStep = cellW >= 12 ? 5 : 10;
    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      if (vi === 0 || breakSet.has(vi) || vi === numCols - 1 || breakSet.has(vi + 1) || col % tickStep === 0) {
        const cx = f2(colX[vi] + cellW / 2);
        parts.push(
          svgLine(cx, rulerY + rulerH - 5, cx, rulerY + rulerH - 1, theme.muted, ' stroke-width="0.8"'),
          svgText(cx, rulerY + rulerH - 7, String(col), ' text-anchor="middle" class="sl-muted"'),
        );
      }
    }
  }

  for (let vr = 0; vr < numRows; vr++) {
    const origRow = projection.visibleRows[vr];
    const ry = matrixY + vr * cellH;
    parts.push(
      svgText(
        matrixX - 10,
        f2(ry + cellH / 2 + 4),
        escapeXml(truncateLabel(model.rows[origRow].name, maxLabelChars)),
        ` text-anchor="end" class="sl-lbl"${origRow === refRowIndex ? ' style="font-weight:700"' : ""}`,
      ),
    );
    for (let vi = 0; vi < numCols; vi++) {
      const col = projection.visibleCols[vi];
      const code = model.codeAtUnchecked(origRow, col - 1);
      const color = resolveCellColor(palette, {
        code,
        columnStats: visibleColStats.get(col),
        referenceCode: model.codeAtUnchecked(refRowIndex, col - 1),
      });
      const x = colX[vi];
      if (color.bg !== "transparent") parts.push(svgRect(x, ry, cellW, cellH, color.bg));
      if (cellW >= 7) {
        parts.push(svgText(f2(x + cellW / 2), f2(ry + cellH / 2), escapeXml(code === CODE_GAP ? "-" : codeToChar(code)), ` class="sl-cell" fill="${color.fg}"`));
      }
    }
  }

  if (showBreakMarkers && projection.columnBreaks.length > 0) {
    const topY = trackBands.length > 0 ? trackBands[0].y : matrixY;
    const botY = matrixY + matrixH;
    for (const breakVi of projection.columnBreaks) {
      const bx = f2(colX[breakVi] - breakGapW / 2);
      parts.push(
        svgLine(bx, topY, bx, botY, theme.breakStroke, ' stroke-width="1.2" stroke-dasharray="3 3"'),
        svgText(bx, Math.max(12, matrixY - 6), "//", ' text-anchor="middle" class="sl-muted"'),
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
  projection: Projection,
  track: TrackSpec,
  colX: Float64Array,
  y: number,
  h: number,
  cellW: number,
  theme: ThemeColors,
  warnings: string[],
): void {
  const projected = projectTrack(model, projection, track);
  if (projected.unmapped.length > 0) {
    warnings.push(
      `Track '${track.id}' has ${projected.unmapped.length} unmapped record(s) (insertion-local or filtered-out).`,
    );
  }

  const boundaryToX = (boundary: number): number | null => {
    const vc = projection.colToVisible[boundary === 0 ? 1 : boundary];
    return vc !== undefined && vc >= 0 ? colX[vc] + (boundary === 0 ? 0 : cellW) : null;
  };

  if (projected.kind === "scalar" && projected.domain) {
    const [minVal, maxVal] = projected.domain;
    const span = maxVal - minVal;

    if (projected.coordinate === "insertion-boundary") {
      for (const pt of projected.scalarBoundaryPoints) {
        const bx = boundaryToX(pt.boundary);
        if (bx === null) continue;
        const barH = Math.max(1, clamp01((pt.value - minVal) / span) * (h - 2));
        parts.push(svgRect(bx - 1.5, y + h - 1 - barH, 3, barH, "#ea580c"));
      }
    } else if (projected.display === "line") {
      for (const run of contiguousScalarRuns(projected.scalarMatchPoints)) {
        const pts = run.map((pt) => {
          const px = colX[pt.visibleCol] + cellW / 2;
          const py = y + h - 2 - clamp01((pt.value - minVal) / span) * (h - 4);
          return [px, py] as const;
        });
        if (pts.length === 1) {
          parts.push(`<circle cx="${f2(pts[0][0])}" cy="${f2(pts[0][1])}" r="2" fill="${theme.accent}"/>`);
        } else {
          parts.push(`<polyline points="${pts.map(([x, py]) => `${f2(x)},${f2(py)}`).join(" ")}" fill="none" stroke="${theme.accent}" stroke-width="1.5"/>`);
        }
      }
    } else {
      for (const pt of projected.scalarMatchPoints) {
        const barH = Math.max(0.5, clamp01((pt.value - minVal) / span) * (h - 2));
        parts.push(svgRect(colX[pt.visibleCol] + 0.5, y + h - 1 - barH, cellW - 1, barH, theme.accent));
      }
    }
  } else if (projected.kind === "interval") {
    for (const seg of projected.intervalSegments) {
      const sx = colX[seg.startVisibleCol];
      const sw = colX[seg.endVisibleCol] + cellW - sx;
      parts.push(svgRect(sx, y + 2, sw, h - 4, sanitizeColor(seg.color, theme.accent), ' rx="2"'));
      if (seg.label && sw >= 24) {
        parts.push(
          `<text x="${f2(sx + sw / 2)}" y="${f2(y + h / 2 + 3)}" text-anchor="middle" style="font-size:9px;fill:#ffffff;font-weight:600">${escapeXml(truncateLabel(seg.label, Math.floor(sw / 6)))}</text>`,
        );
      }
    }
  } else if (projected.kind === "marker") {
    const counts = new Map<string, number>();
    for (const mp of projected.markerPoints) {
      let cx: number | null = null;
      let key: string;
      if (mp.kind === "boundary" && mp.boundary !== undefined) {
        cx = boundaryToX(mp.boundary);
        key = `b:${mp.boundary}`;
      } else if (mp.visibleCol !== undefined) {
        cx = colX[mp.visibleCol] + cellW / 2;
        key = `c:${mp.visibleCol}`;
      } else {
        continue;
      }
      if (cx === null) continue;
      const idx = counts.get(key) ?? 0;
      counts.set(key, idx + 1);
      const cy = Math.max(y + 4, y + h - 5 - idx * 6);
      const fill = sanitizeColor(mp.item.color, mp.kind === "boundary" ? "#ea580c" : "#dc2626");
      const label = mp.item.label ?? (typeof mp.item.value === "string" ? mp.item.value : mp.item.alt ? `${mp.item.residue ?? ""}${mp.item.position}${mp.item.alt}` : undefined);
      parts.push(`<circle cx="${f2(cx)}" cy="${f2(cy)}" r="2.6" fill="${fill}">${label ? `<title>${escapeXml(label)}</title>` : ""}</circle>`);
      if (label && idx === 0 && cellW >= 14) {
        parts.push(`<text x="${f2(cx)}" y="${f2(y + 9)}" text-anchor="middle" style="font-size:8px;fill:${fill}">${escapeXml(truncateLabel(label, 24))}</text>`);
      }
    }
  }
}

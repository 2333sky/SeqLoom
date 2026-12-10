import {
  CODE_GAP,
  CODE_STANDARD_MAX,
  CODE_STANDARD_MIN,
  CODE_STOP,
  codeToChar,
  isStandardCode,
} from "./alphabet.ts";
import type { ColumnStatistics } from "./statistics.ts";

export type PaletteName =
  | "clustal"
  | "clustalx"
  | "taylor"
  | "zappo"
  | "hydrophobicity"
  | "charge"
  | "polarity"
  | "conservation"
  | "identity"
  | "blosum62"
  | "monochrome";

export interface CellColor {
  readonly bg: string;
  readonly fg: string;
}

export interface CellColorContext {
  readonly code: number;
  readonly columnStats?: ColumnStatistics;
  readonly referenceCode?: number;
}

const GAP_COLOR: CellColor = { bg: "transparent", fg: "#94a3b8" };
const UNKNOWN_COLOR: CellColor = { bg: "#e2e8f0", fg: "#334155" };
const STOP_COLOR: CellColor = { bg: "#fecaca", fg: "#991b1b" };

function groupColors(spec: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of spec.split(" ")) {
    const [letters, hex] = pair.split(":");
    for (let i = 0; i < letters.length; i++) out[letters[i]] = `#${hex}`;
  }
  return out;
}

// Tier 1: Static physicochemical color tables (hex bg)
const CLUSTAL_BG = groupColors("AILMFWV:80a0f0 KR:f01505 ED:c048c0 NQST:15c015 C:f08080 G:f09048 P:c0c000 HY:15a4a4");
const TAYLOR_BG = groupColors(
  "A:ccff00 V:99ff00 I:66ff00 L:33ff00 M:00ff00 F:00ff66 Y:00ffcc W:00ccff H:0066ff R:0000ff K:6600ff N:cc00ff Q:ff00cc S:ff3300 T:ff6600 D:ff0000 E:ff0066 C:ffff00 G:ff9900 P:ffcc00",
);
const ZAPPO_BG = groupColors("ILVAM:ffafaf FWY:ffc800 KRH:6464ff DE:ff0000 STNQ:00ff00 PG:ff00ff C:ffff00");
const HYDROPHOBICITY_BG = groupColors(
  "I:ad0052 V:c2003d L:c70038 F:d60029 C:db0024 M:e5001a A:ea0015 G:ff0000 T:ff1400 S:ff1f00 W:ff2400 Y:ff3300 P:ff3d00 H:ff5c00 EDQN:ff6600 K:ff7500 R:ff8500",
);
const CHARGE_BG = groupColors("KR:2563eb H:60a5fa DE:dc2626 ACFGILMNPQSTVWY:e2e8f0");
const POLARITY_BG = groupColors("DE:ef4444 KRH:3b82f6 NQSTYC:22c55e AGILMFWVP:f59e0b");

const STATIC_PALETTES: Partial<Record<PaletteName, Record<string, string>>> = {
  clustal: CLUSTAL_BG,
  taylor: TAYLOR_BG,
  zappo: ZAPPO_BG,
  hydrophobicity: HYDROPHOBICITY_BG,
  charge: CHARGE_BG,
  polarity: POLARITY_BG,
};

// Standard symmetric BLOSUM62 lower triangle (order: ACDEFGHIKLMNPQRSTVWY), encoded as ASCII(69 + score)
const BLOSUM62_ORDER = "ACDEFGHIKLMNPQRSTVWY";
const BLOSUM62_LOWER =
  "IENCBKDAGJCCBBKEBDCBKCBDEDCMDDBBEABIDBDFBCDBJDDABEABGCIDDBCEBCFDGJCBFEBEFBEBCKDBDDACCBDBCCLDBEGBCEBFCEEDJDBCEBCEBGCDECFJFDEECEDCECDFDEDIEDDDCCCDDDDEDDDFJEDBCDBBHCFFBCCBCEIBCABFCCBBCDAACBBCBPCCBCHBGDCDDCBDCCCDGL";

export function blosum62Score(codeA: number, codeB: number): number | null {
  if (!isStandardCode(codeA) || !isStandardCode(codeB)) return null;
  const a = Math.max(codeA, codeB) - 1;
  const b = Math.min(codeA, codeB) - 1;
  return BLOSUM62_LOWER.charCodeAt((a * (a + 1)) / 2 + b) - 69;
}

export function contrastForeground(hexBg: string): string {
  if (!hexBg.startsWith("#") || hexBg.length !== 7) return "#0f172a";
  const r = parseInt(hexBg.slice(1, 3), 16);
  const g = parseInt(hexBg.slice(3, 5), 16);
  const b = parseInt(hexBg.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.54 ? "#0f172a" : "#ffffff";
}

function withContrast(bg: string): CellColor {
  return { bg, fg: contrastForeground(bg) };
}

function sumFreq(stats: ColumnStatistics, letters: string): number {
  if (stats.valid === 0) return 0;
  let count = 0;
  for (let i = 0; i < letters.length; i++) count += stats.counts[letters[i]] ?? 0;
  return count / stats.valid;
}

/**
 * Classic ClustalX consensus-dependent coloring (Tier 2).
 * Only colors residues when the column meets physicochemical conservation thresholds.
 */
function clustalXColor(ch: string, stats?: ColumnStatistics): CellColor {
  if (!stats || stats.valid === 0) return { bg: "#ffffff", fg: "#334155" };
  const f = (s: string) => sumFreq(stats, s);
  const self = f(ch);
  let bg: string | null = null;
  if ("AILMFWV".includes(ch) && (f("AILMFWV") >= 0.6 || self >= 0.5)) bg = "#80a0f0";
  else if ("KR".includes(ch) && (f("KR") >= 0.6 || self >= 0.5)) bg = "#f01505";
  else if (ch === "E" && (f("DE") >= 0.6 || f("Q") >= 0.5 || self >= 0.5)) bg = "#c048c0";
  else if (ch === "D" && (f("DE") >= 0.6 || f("N") >= 0.5 || self >= 0.5)) bg = "#c048c0";
  else if (ch === "N" && (self >= 0.5 || f("ND") >= 0.85)) bg = "#15c015";
  else if (ch === "Q" && (self >= 0.5 || f("QEKR") >= 0.85)) bg = "#15c015";
  else if ("ST".includes(ch) && f("ST") >= 0.5) bg = "#15c015";
  else if (ch === "C" && self >= 0.85) bg = "#f08080";
  else if (ch === "G") bg = "#f09048";
  else if (ch === "P") bg = "#c0c000";
  else if ("HY".includes(ch) && f("HYWF") >= 0.6) bg = "#15a4a4";
  return bg ? withContrast(bg) : { bg: "#ffffff", fg: "#334155" };
}

function conservationColor(stats?: ColumnStatistics): CellColor {
  const c = stats ? Math.max(0, Math.min(1, stats.conservation)) : 0;
  // Smooth blue gradient from #f8fafc (0) to #1d4ed8 (1)
  const hex = (a: number, b: number) => Math.round(a - c * (a - b)).toString(16).padStart(2, "0");
  return withContrast(`#${hex(248, 29)}${hex(250, 78)}${hex(252, 216)}`);
}

export function resolveCellColor(palette: PaletteName, ctx: CellColorContext): CellColor {
  const { code } = ctx;
  if (code === CODE_GAP) return GAP_COLOR;
  if (code === CODE_STOP) return STOP_COLOR;
  if (code < CODE_STANDARD_MIN || code > CODE_STANDARD_MAX) return UNKNOWN_COLOR;

  const ch = codeToChar(code);
  const table = STATIC_PALETTES[palette];
  if (table) return withContrast(table[ch] ?? "#e2e8f0");

  switch (palette) {
    case "monochrome":
      return { bg: "#f8fafc", fg: "#0f172a" };
    case "clustalx":
      return clustalXColor(ch, ctx.columnStats);
    case "conservation":
      return conservationColor(ctx.columnStats);
    case "identity":
      if (ctx.referenceCode === undefined || !isStandardCode(ctx.referenceCode)) return { bg: "#f1f5f9", fg: "#334155" };
      return code === ctx.referenceCode ? { bg: "#f1f5f9", fg: "#64748b" } : { bg: "#fde047", fg: "#0f172a" };
    case "blosum62": {
      const score = ctx.referenceCode !== undefined ? blosum62Score(code, ctx.referenceCode) : null;
      if (score === null) return UNKNOWN_COLOR;
      if (code === ctx.referenceCode) return { bg: "#1d4ed8", fg: "#ffffff" };
      if (score >= 2) return { bg: "#60a5fa", fg: "#0f172a" };
      if (score >= 0) return { bg: "#dbeafe", fg: "#0f172a" };
      return { bg: "#fee2e2", fg: "#991b1b" };
    }
    default:
      return UNKNOWN_COLOR;
  }
}

/** Palette color for Sequence Logo letters (defaults to Clustal physicochemical grouping). */
export function logoLetterColor(residue: string, palette: PaletteName = "clustal"): string {
  const ch = residue.toUpperCase();
  if (!BLOSUM62_ORDER.includes(ch)) return "#64748b";
  return (STATIC_PALETTES[palette] ?? CLUSTAL_BG)[ch] ?? "#64748b";
}

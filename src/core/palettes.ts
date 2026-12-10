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

// Tier 1: Static physicochemical color tables (hex bg)
const CLUSTAL_BG: Record<string, string> = {
  A: "#80a0f0", I: "#80a0f0", L: "#80a0f0", M: "#80a0f0", F: "#80a0f0", W: "#80a0f0", V: "#80a0f0",
  K: "#f01505", R: "#f01505",
  E: "#c048c0", D: "#c048c0",
  N: "#15c015", Q: "#15c015", S: "#15c015", T: "#15c015",
  C: "#f08080",
  G: "#f09048",
  P: "#c0c000",
  H: "#15a4a4", Y: "#15a4a4",
};

const TAYLOR_BG: Record<string, string> = {
  A: "#ccff00", V: "#99ff00", I: "#66ff00", L: "#33ff00", M: "#00ff00",
  F: "#00ff66", Y: "#00ffcc", W: "#00ccff",
  H: "#0066ff", R: "#0000ff", K: "#6600ff",
  N: "#cc00ff", Q: "#ff00cc",
  S: "#ff3300", T: "#ff6600",
  D: "#ff0000", E: "#ff0066",
  C: "#ffff00", G: "#ff9900", P: "#ffcc00",
};

const ZAPPO_BG: Record<string, string> = {
  I: "#ffafaf", L: "#ffafaf", V: "#ffafaf", A: "#ffafaf", M: "#ffafaf",
  F: "#ffc800", W: "#ffc800", Y: "#ffc800",
  K: "#6464ff", R: "#6464ff", H: "#6464ff",
  D: "#ff0000", E: "#ff0000",
  S: "#00ff00", T: "#00ff00", N: "#00ff00", Q: "#00ff00",
  P: "#ff00ff", G: "#ff00ff",
  C: "#ffff00",
};

const HYDROPHOBICITY_BG: Record<string, string> = {
  I: "#ad0052", V: "#c2003d", L: "#c70038", F: "#d60029", C: "#db0024",
  M: "#e5001a", A: "#ea0015", G: "#ff0000", T: "#ff1400", S: "#ff1f00",
  W: "#ff2400", Y: "#ff3300", P: "#ff3d00", H: "#ff5c00", E: "#ff6600",
  Q: "#ff6600", D: "#ff6600", N: "#ff6600", K: "#ff7500", R: "#ff8500",
};

const CHARGE_BG: Record<string, string> = {
  K: "#2563eb", R: "#2563eb", H: "#60a5fa",
  D: "#dc2626", E: "#dc2626",
  A: "#e2e8f0", C: "#e2e8f0", F: "#e2e8f0", G: "#e2e8f0", I: "#e2e8f0",
  L: "#e2e8f0", M: "#e2e8f0", N: "#e2e8f0", P: "#e2e8f0", Q: "#e2e8f0",
  S: "#e2e8f0", T: "#e2e8f0", V: "#e2e8f0", W: "#e2e8f0", Y: "#e2e8f0",
};

const POLARITY_BG: Record<string, string> = {
  D: "#ef4444", E: "#ef4444",
  K: "#3b82f6", R: "#3b82f6", H: "#3b82f6",
  N: "#22c55e", Q: "#22c55e", S: "#22c55e", T: "#22c55e", Y: "#22c55e", C: "#22c55e",
  A: "#f59e0b", G: "#f59e0b", I: "#f59e0b", L: "#f59e0b", M: "#f59e0b",
  F: "#f59e0b", P: "#f59e0b", W: "#f59e0b", V: "#f59e0b",
};

// Standard BLOSUM62 matrix indexed by CODE_STANDARD_MIN..CODE_STANDARD_MAX (1..20):
// Order: A C D E F G H I K L M N P Q R S T V W Y
const BLOSUM62_ORDER = "ACDEFGHIKLMNPQRSTVWY";
const BLOSUM62_ROWS: readonly (readonly number[])[] = [
  [ 4, 0,-2,-1,-2, 0,-2,-1,-1,-1,-1,-2,-1,-1,-1, 1, 0, 0,-3,-2], // A
  [ 0, 9,-3,-4,-2,-3,-3,-1,-3,-1,-1,-3,-3,-3,-3,-1,-1,-1,-2,-2], // C
  [-2,-3, 6, 2,-3,-1,-1,-3,-1,-4,-3, 1,-1, 0,-2, 0,-1,-3,-4,-3], // D
  [-1,-4, 2, 5,-3,-2, 0,-3, 1,-3,-2, 0,-1, 2, 0, 0,-1,-2,-3,-2], // E
  [-2,-2,-3,-3, 6,-3,-1, 0,-3, 0, 0,-3,-4,-3,-3,-2,-2,-1, 1, 3], // F
  [ 0,-3,-1,-2,-3, 6,-2,-4,-2,-4,-3, 0,-2,-2,-2, 0,-2,-3,-2,-3], // G
  [-2,-3,-1, 0,-1,-2, 8,-3,-1,-3,-2, 1,-2, 0, 0,-1,-2,-3,-2, 2], // H
  [-1,-1,-3,-3, 0,-4,-3, 4,-3, 2, 1,-3,-3,-3,-3,-2,-1, 3,-3,-1], // I
  [-1,-3,-1, 1,-3,-2,-1,-3, 5,-2,-1, 0,-1, 1, 2, 0,-1,-2,-3,-2], // K
  [-1,-1,-4,-3, 0,-4,-3, 2,-2, 4, 2,-3,-3,-2,-2,-2,-1, 1,-2,-1], // L
  [-1,-1,-3,-2, 0,-3,-2, 1,-1, 2, 5,-2,-2, 0,-1,-1,-1, 1,-1,-1], // M
  [-2,-3, 1, 0,-3, 0, 1,-3, 0,-3,-2, 6,-2, 0, 0, 1, 0,-3,-4,-2], // N
  [-1,-3,-1,-1,-4,-2,-2,-3,-1,-3,-2,-2, 7,-1,-2,-1,-1,-2,-4,-3], // P
  [-1,-3, 0, 2,-3,-2, 0,-3, 1,-2, 0, 0,-1, 5, 1, 0,-1,-2,-2,-1], // Q
  [-1,-3,-2, 0,-3,-2, 0,-3, 2,-2,-1, 0,-2, 1, 5,-1,-1,-3,-3,-2], // R
  [ 1,-1, 0, 0,-2, 0,-1,-2, 0,-2,-1, 1,-1, 0,-1, 4, 1,-2,-3,-2], // S
  [ 0,-1,-1,-1,-2,-2,-2,-1,-1,-1,-1, 0,-1,-1,-1, 1, 5, 0,-2,-2], // T
  [ 0,-1,-3,-2,-1,-3,-3, 3,-2, 1, 1,-3,-2,-2,-3,-2, 0, 4,-3,-1], // V
  [-3,-2,-4,-3, 1,-2,-2,-3,-3,-2,-1,-4,-4,-2,-3,-3,-2,-3,11, 2], // W
  [-2,-2,-3,-2, 3,-3, 2,-1,-2,-1,-1,-2,-3,-1,-2,-2,-2,-1, 2, 7], // Y
];

export function blosum62Score(codeA: number, codeB: number): number | null {
  if (!isStandardCode(codeA) || !isStandardCode(codeB)) return null;
  return BLOSUM62_ROWS[codeA - 1][codeB - 1];
}

export function contrastForeground(hexBg: string): string {
  if (!hexBg.startsWith("#") || hexBg.length !== 7) return "#0f172a";
  const r = parseInt(hexBg.slice(1, 3), 16);
  const g = parseInt(hexBg.slice(3, 5), 16);
  const b = parseInt(hexBg.slice(5, 7), 16);
  // Relative luminance heuristic
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.54 ? "#0f172a" : "#ffffff";
}

function staticColor(table: Record<string, string>, ch: string): CellColor {
  const bg = table[ch] ?? "#e2e8f0";
  return { bg, fg: contrastForeground(bg) };
}

function sumFreq(stats: ColumnStatistics, letters: string): number {
  if (stats.valid === 0) return 0;
  let count = 0;
  for (let i = 0; i < letters.length; i++) {
    count += stats.counts[letters[i]] ?? 0;
  }
  return count / stats.valid;
}

/**
 * Classic ClustalX consensus-dependent coloring (Tier 2).
 * Only colors residues when the column meets physicochemical conservation thresholds.
 */
function clustalXColor(ch: string, stats?: ColumnStatistics): CellColor {
  if (!stats || stats.valid === 0) return { bg: "#ffffff", fg: "#334155" };
  const fHydrophobic = sumFreq(stats, "AILMFWV");
  const fKR = sumFreq(stats, "KR");
  const fDE = sumFreq(stats, "DE");
  const fQ = (stats.counts["Q"] ?? 0) / stats.valid;
  const fN = (stats.counts["N"] ?? 0) / stats.valid;
  const fC = (stats.counts["C"] ?? 0) / stats.valid;
  const fS = (stats.counts["S"] ?? 0) / stats.valid;
  const fT = (stats.counts["T"] ?? 0) / stats.valid;
  const fST = fS + fT;
  const fAromatic = sumFreq(stats, "HYWF");

  let bg: string | null = null;
  if ("AILMFWV".includes(ch) && (fHydrophobic >= 0.6 || (stats.counts[ch] ?? 0) / stats.valid >= 0.5)) {
    bg = "#80a0f0";
  } else if ("KR".includes(ch) && (fKR >= 0.6 || (stats.counts[ch] ?? 0) / stats.valid >= 0.5)) {
    bg = "#f01505";
  } else if (ch === "E" && (fDE >= 0.6 || fQ >= 0.5 || (stats.counts["E"] ?? 0) / stats.valid >= 0.5)) {
    bg = "#c048c0";
  } else if (ch === "D" && (fDE >= 0.6 || fN >= 0.5 || (stats.counts["D"] ?? 0) / stats.valid >= 0.5)) {
    bg = "#c048c0";
  } else if (ch === "N" && (fN >= 0.5 || sumFreq(stats, "ND") >= 0.85)) {
    bg = "#15c015";
  } else if (ch === "Q" && (fQ >= 0.5 || sumFreq(stats, "QEKR") >= 0.85)) {
    bg = "#15c015";
  } else if ("ST".includes(ch) && (fST >= 0.5 || sumFreq(stats, "ST") >= 0.6)) {
    bg = "#15c015";
  } else if (ch === "C" && fC >= 0.85) {
    bg = "#f08080";
  } else if (ch === "G") {
    bg = "#f09048";
  } else if (ch === "P") {
    bg = "#c0c000";
  } else if ("HY".includes(ch) && fAromatic >= 0.6) {
    bg = "#15a4a4";
  }

  if (!bg) return { bg: "#ffffff", fg: "#334155" };
  return { bg, fg: contrastForeground(bg) };
}

function conservationColor(stats?: ColumnStatistics): CellColor {
  const c = stats ? Math.max(0, Math.min(1, stats.conservation)) : 0;
  // Smooth blue gradient from #f8fafc (0) to #1d4ed8 (1)
  const r = Math.round(248 - c * (248 - 29));
  const g = Math.round(250 - c * (250 - 78));
  const b = Math.round(252 - c * (252 - 216));
  const bg = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  return { bg, fg: contrastForeground(bg) };
}

export function resolveCellColor(palette: PaletteName, ctx: CellColorContext): CellColor {
  const { code } = ctx;
  if (code === CODE_GAP) return GAP_COLOR;
  if (code === CODE_STOP) return STOP_COLOR;
  if (code < CODE_STANDARD_MIN || code > CODE_STANDARD_MAX) return UNKNOWN_COLOR;

  const ch = codeToChar(code);
  switch (palette) {
    case "clustal":
      return staticColor(CLUSTAL_BG, ch);
    case "taylor":
      return staticColor(TAYLOR_BG, ch);
    case "zappo":
      return staticColor(ZAPPO_BG, ch);
    case "hydrophobicity":
      return staticColor(HYDROPHOBICITY_BG, ch);
    case "charge":
      return staticColor(CHARGE_BG, ch);
    case "polarity":
      return staticColor(POLARITY_BG, ch);
    case "monochrome":
      return { bg: "#f8fafc", fg: "#0f172a" };
    case "clustalx":
      return clustalXColor(ch, ctx.columnStats);
    case "conservation":
      return conservationColor(ctx.columnStats);
    case "identity": {
      if (ctx.referenceCode === undefined || !isStandardCode(ctx.referenceCode)) {
        return { bg: "#f1f5f9", fg: "#334155" };
      }
      if (code === ctx.referenceCode) {
        return { bg: "#f1f5f9", fg: "#64748b" }; // matches dimmed
      }
      return { bg: "#fde047", fg: "#0f172a" }; // mismatches highlighted
    }
    case "blosum62": {
      const score = ctx.referenceCode !== undefined ? blosum62Score(code, ctx.referenceCode) : null;
      if (score === null) return UNKNOWN_COLOR;
      if (code === ctx.referenceCode) return { bg: "#1d4ed8", fg: "#ffffff" };
      if (score >= 2) return { bg: "#60a5fa", fg: "#0f172a" };
      if (score >= 0) return { bg: "#dbeafe", fg: "#0f172a" };
      return { bg: "#fee2e2", fg: "#991b1b" };
    }
  }
}

/** Palette color for Sequence Logo letters (defaults to Clustal physicochemical grouping). */
export function logoLetterColor(residue: string, palette: PaletteName = "clustal"): string {
  const ch = residue.toUpperCase();
  if (!BLOSUM62_ORDER.includes(ch)) return "#64748b";
  switch (palette) {
    case "taylor":
      return TAYLOR_BG[ch] ?? "#64748b";
    case "zappo":
      return ZAPPO_BG[ch] ?? "#64748b";
    case "hydrophobicity":
      return HYDROPHOBICITY_BG[ch] ?? "#64748b";
    case "charge":
      return CHARGE_BG[ch] ?? "#64748b";
    case "polarity":
      return POLARITY_BG[ch] ?? "#64748b";
    default:
      return CLUSTAL_BG[ch] ?? "#64748b";
  }
}

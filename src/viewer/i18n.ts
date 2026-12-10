import type { LocaleCode } from "./types.ts";

export interface I18nDictionary {
  readonly title: string;
  readonly importFile: string;
  readonly loadDemo: string;
  readonly formatAuto: string;
  readonly palette: string;
  readonly reference: string;
  readonly sort: string;
  readonly searchPlaceholder: string;
  readonly maxGap: string;
  readonly tracks: string;
  readonly exportSvg: string;
  readonly exportPng: string;
  readonly inspector: string;
  readonly controls: string;
  readonly noAlignment: string;
  readonly dropPrompt: string;
  readonly matchColumn: string;
  readonly residuePosition: string;
  readonly insertionBoundary: string;
  readonly consensus: string;
  readonly conservation: string;
  readonly coverage: string;
  readonly entropy: string;
  readonly insertions: string;
  readonly noSelection: string;
  readonly presentation: string;
  readonly theme: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly resetZoom: string;
  readonly rowsLabel: string;
  readonly colsLabel: string;
}

export const EN_DICT: I18nDictionary = Object.freeze({
  title: "SeqLoom",
  importFile: "Open MSA",
  loadDemo: "Demo",
  formatAuto: "Format",
  palette: "Palette",
  reference: "Reference",
  sort: "Sort",
  searchPlaceholder: "Filter sequence name…",
  maxGap: "Max gap",
  tracks: "Tracks",
  exportSvg: "Export SVG",
  exportPng: "Export PNG",
  inspector: "Site Inspector",
  controls: "Controls",
  noAlignment: "No alignment loaded",
  dropPrompt: "Drop an .a3m, .fasta, .aln, .sto, or .gz file here, or click Open MSA.",
  matchColumn: "Match col",
  residuePosition: "Residue pos",
  insertionBoundary: "Insertion boundary",
  consensus: "Consensus",
  conservation: "Conservation",
  coverage: "Coverage",
  entropy: "Entropy",
  insertions: "Insertions",
  noSelection: "Click any residue or column to inspect coordinates, statistics, and A3M insertions.",
  presentation: "Layout",
  theme: "Theme",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  resetZoom: "Reset",
  rowsLabel: "Rows",
  colsLabel: "Cols",
});

export const ZH_DICT: I18nDictionary = Object.freeze({
  title: "SeqLoom",
  importFile: "打开比对",
  loadDemo: "示例数据",
  formatAuto: "格式",
  palette: "色盘",
  reference: "参考序列",
  sort: "排序",
  searchPlaceholder: "筛选序列名称…",
  maxGap: "最大 Gap",
  tracks: "注释轨道",
  exportSvg: "导出 SVG",
  exportPng: "导出 PNG",
  inspector: "位点详情",
  controls: "控制面板",
  noAlignment: "尚未加载比对文件",
  dropPrompt: "拖入 .a3m / .fasta / .aln / .sto / .gz 文件，或点击“打开比对”。",
  matchColumn: "匹配列",
  residuePosition: "残基位置",
  insertionBoundary: "插入边界",
  consensus: "共识残基",
  conservation: "保守性",
  coverage: "覆盖度",
  entropy: "信息熵",
  insertions: "A3M 插入片段",
  noSelection: "点击任意残基或列，查看精确坐标、列统计及 A3M 插入明细。",
  presentation: "布局",
  theme: "主题",
  zoomIn: "放大",
  zoomOut: "缩小",
  resetZoom: "重置",
  rowsLabel: "序列数",
  colsLabel: "列宽",
});

export function resolveI18n(
  locale: LocaleCode = "en",
  overrides?: Partial<Record<string, string>>,
): I18nDictionary {
  const base = locale === "zh" ? ZH_DICT : EN_DICT;
  if (!overrides) return base;
  return { ...base, ...overrides } as I18nDictionary;
}

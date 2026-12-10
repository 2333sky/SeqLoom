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

const KEYS =
  "title,importFile,loadDemo,formatAuto,palette,reference,sort,searchPlaceholder,maxGap,tracks,exportSvg,exportPng,inspector,controls,noAlignment,dropPrompt,matchColumn,residuePosition,insertionBoundary,consensus,conservation,coverage,entropy,insertions,noSelection,presentation,theme,zoomIn,zoomOut,resetZoom,rowsLabel,colsLabel".split(
    ",",
  ) as (keyof I18nDictionary)[];

function buildDict(vals: readonly string[]): I18nDictionary {
  const out: Record<string, string> = {};
  for (let i = 0; i < KEYS.length; i++) out[KEYS[i]] = vals[i];
  return Object.freeze(out) as unknown as I18nDictionary;
}

export const EN_DICT: I18nDictionary = buildDict(
  "SeqLoom|Open MSA|Demo|Format|Palette|Reference|Sort|Filter by name|Max gap|Tracks|SVG|PNG|Inspector|Controls|No alignment loaded|Drop .a3m, .fasta, .aln, .sto, or .gz here.|Match column|Residue|Insertion boundary|Consensus|Conservation|Coverage|Entropy|A3M Insertions|Select a residue or column to inspect.|Layout|Toggle theme|Zoom in|Zoom out|Reset zoom|Sequences|Columns".split("|"),
);

export const ZH_DICT: I18nDictionary = buildDict(
  "SeqLoom|打开比对|示例|格式|色盘|参考序列|排序|按名称筛选|最大缺口|注释轨道|SVG|PNG|位点详情|控制面板|尚未加载比对|拖入 .a3m/.fasta/.aln/.sto/.gz 文件。|匹配列|残基|插入边界|共识残基|保守性|覆盖度|信息熵|A3M 插入|点击残基或列查看坐标与统计。|布局|切换主题|放大|缩小|重置缩放|序列|列数".split("|"),
);

export function resolveI18n(
  locale: LocaleCode = "en",
  overrides?: Partial<Record<string, string>>,
): I18nDictionary {
  const base = locale === "zh" ? ZH_DICT : EN_DICT;
  return overrides ? ({ ...base, ...overrides } as I18nDictionary) : base;
}

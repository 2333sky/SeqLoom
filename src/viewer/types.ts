import type { SeqLoomErrorCode } from "../core/errors.ts";
import type { AlignmentModel, Format } from "../core/model.ts";
import type { PaletteName } from "../core/palettes.ts";
import type { ProjectionOptions, RowSortMode } from "../core/projection.ts";
import type { LogoHeightMode } from "../core/statistics.ts";
import type { TrackSpec } from "../core/tracks.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import type { ParseOptions } from "../parsers/limits.ts";
import type { SelectionTarget } from "../renderer/overlay-canvas.ts";
import type { WorkerParseInput, WorkerPortLike } from "../worker/protocol.ts";

export type PresentationMode = "studio" | "embedded" | "compact" | "auto";
export type ResolvedPresentation = "studio" | "embedded" | "compact";
export type ThemeMode = "light" | "dark" | "auto";
export type LocaleCode = "en" | "zh";

export const BREAKPOINT_STUDIO_PX = 1100;
export const BREAKPOINT_EMBEDDED_PX = 760;

export function resolvePresentationForWidth(
  mode: PresentationMode,
  containerWidthPx: number,
): ResolvedPresentation {
  if (mode !== "auto") return mode;
  if (containerWidthPx >= BREAKPOINT_STUDIO_PX) return "studio";
  if (containerWidthPx >= BREAKPOINT_EMBEDDED_PX) return "embedded";
  return "compact";
}

export interface ThemeTokens {
  readonly bg?: string;
  readonly surface?: string;
  readonly text?: string;
  readonly muted?: string;
  readonly border?: string;
  readonly accent?: string;
  readonly fontMono?: string;
  readonly fontSans?: string;
}

export interface ViewerFeatures {
  readonly filePicker?: boolean;
  readonly sidebar?: boolean;
  readonly inspector?: boolean;
  readonly export?: boolean;
  readonly minimap?: boolean;
  readonly tracks?: boolean;
}

export interface ViewerFilterState {
  readonly includeRows?: readonly number[];
  readonly nameQuery?: string;
  readonly minIdentity?: number;
  readonly minCoverage?: number;
  readonly maxGapFraction?: number;
  readonly columnRanges?: readonly (readonly [number, number])[];
  readonly pinReferenceRow?: boolean;
}

/**
 * Serializable ViewState@1 snapshot.
 * Strictly contains NO auth tokens, NO absolute local paths, NO DOM/Worker handles.
 */
export interface ViewStateV1 {
  readonly schemaVersion: 1;
  readonly source: {
    readonly format: Format;
    readonly sha256?: string;
    readonly parsedIdentityVersion?: number;
    readonly parsedSha256?: string;
    readonly blockIndex?: number;
    readonly rowCount: number;
    readonly width: number;
  } | null;
  readonly referenceRowId: string | null;
  readonly palette: PaletteName;
  readonly presentation: PresentationMode;
  readonly theme: ThemeMode;
  readonly logoMode: LogoHeightMode;
  readonly sort: RowSortMode;
  readonly filter: ViewerFilterState;
  readonly zoom: {
    readonly cellWidth: number;
    readonly cellHeight: number;
  };
  readonly scroll: {
    readonly x: number;
    readonly y: number;
  };
  readonly tracks: {
    readonly builtInVisible: readonly ("logo" | "conservation" | "coverage" | "insertion")[];
    readonly external: readonly TrackSpec[];
  };
  readonly selection: SelectionTarget | null;
}

export interface StateRestoreReport {
  readonly applied: readonly string[];
  readonly skipped: readonly { readonly field: string; readonly reason: string }[];
  readonly invalid: readonly { readonly field: string; readonly code: SeqLoomErrorCode; readonly message: string }[];
}

export type ViewerSourceInput = AlignmentModel | WorkerParseInput;

export type ViewerAction =
  | { readonly type: "load"; readonly source: ViewerSourceInput; readonly options?: Omit<ParseOptions, "signal"> }
  | { readonly type: "setReference"; readonly rowId: string }
  | { readonly type: "setPalette"; readonly palette: PaletteName }
  | { readonly type: "setPresentation"; readonly presentation: PresentationMode }
  | { readonly type: "setTheme"; readonly theme: ThemeMode }
  | { readonly type: "setLogoMode"; readonly logoMode: LogoHeightMode }
  | { readonly type: "setSort"; readonly sort: RowSortMode }
  | { readonly type: "setFilter"; readonly filter: ViewerFilterState }
  | { readonly type: "setZoom"; readonly cellWidth: number; readonly cellHeight?: number }
  | { readonly type: "zoomAt"; readonly factor: number; readonly x: number; readonly y: number }
  | { readonly type: "setScroll"; readonly x: number; readonly y: number }
  | {
      readonly type: "selection.set";
      readonly target: SelectionTarget | null;
      /** Programmatic calls default to emit: false to prevent cross-view feedback loops. */
      readonly emit?: boolean;
      readonly focus?: boolean;
    }
  | { readonly type: "selection.clear"; readonly emit?: boolean }
  | { readonly type: "track.add"; readonly track: TrackSpec }
  | { readonly type: "track.remove"; readonly trackId: string }
  | {
      readonly type: "track.setBuiltIn";
      readonly id: "logo" | "conservation" | "coverage" | "insertion";
      readonly visible: boolean;
    };

export type ViewerEvent =
  | { readonly type: "model.loading"; readonly generation: number }
  | {
      readonly type: "model.ready";
      readonly generation: number;
      readonly rowCount: number;
      readonly width: number;
      readonly format: Format;
    }
  | {
      readonly type: "selection.changed";
      readonly origin: "user" | "api";
      readonly selection: SelectionTarget | null;
      readonly sourceFormat: Format | null;
      readonly sourceSha256?: string;
    }
  | { readonly type: "view.changed"; readonly reason: string }
  | { readonly type: "tracks.changed"; readonly trackIds: readonly string[] }
  | { readonly type: "error"; readonly code: SeqLoomErrorCode | "INTERNAL_ERROR"; readonly message: string }
  | { readonly type: "disposed" };

export type ViewerListener = (event: ViewerEvent) => void;

export interface CreateViewerOptions {
  readonly source?: ViewerSourceInput;
  readonly format?: Format | "auto";
  /** Optional Worker instance, factory, or "none" to force in-process parsing (e.g. strict CSP). */
  readonly worker?: WorkerPortLike | (() => WorkerPortLike) | "none";
  readonly presentation?: PresentationMode;
  readonly theme?: ThemeMode;
  readonly themeTokens?: ThemeTokens;
  readonly palette?: PaletteName;
  readonly logoMode?: LogoHeightMode;
  readonly locale?: LocaleCode;
  readonly i18n?: Partial<Record<string, string>>;
  readonly features?: ViewerFeatures;
  readonly projection?: ProjectionOptions;
  readonly tracks?: readonly TrackSpec[];
  readonly figureOverrides?: Partial<FigureSpec>;
}

import type { PaletteName } from "../core/palettes.ts";
import type { TrackSpec } from "../core/tracks.ts";
import { createViewer, type SeqLoomViewerInstance } from "../viewer/dom-viewer.ts";
import type {
  CreateViewerOptions,
  LocaleCode,
  PresentationMode,
  ThemeMode,
  ThemeTokens,
  ViewerEvent,
  ViewerFeatures,
  ViewerSourceInput,
} from "../viewer/types.ts";

/**
 * Minimal structural React hook surface so `seqloom/react` stays 100% dependency-free
 * (no React bundled, no hard React version coupling; host passes its own React runtime).
 */
export interface ReactRuntimeLike {
  createElement(type: string, props: Record<string, unknown> | null): unknown;
  useRef<T>(initialValue: T): { current: T };
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
}

export interface SeqLoomReactProps {
  readonly source?: ViewerSourceInput;
  readonly format?: CreateViewerOptions["format"];
  readonly worker?: CreateViewerOptions["worker"];
  readonly presentation?: PresentationMode;
  readonly theme?: ThemeMode;
  readonly themeTokens?: ThemeTokens;
  readonly palette?: PaletteName;
  readonly locale?: LocaleCode;
  readonly features?: ViewerFeatures;
  readonly tracks?: readonly TrackSpec[];
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number>>;
  readonly onEvent?: (event: ViewerEvent) => void;
  readonly onReady?: (viewer: SeqLoomViewerInstance) => void;
}

/**
 * Creates a thin React component wrapper around `createViewer` using the host app's React instance.
 * Fixes P1 #10: loads initial source exactly once (no mount double-load), syncs tracks/themeTokens/props,
 * handles async errors cleanly, and disposes deterministically under React StrictMode.
 */
export function createSeqLoomReactComponent(React: ReactRuntimeLike) {
  return function SeqLoomViewer(props: SeqLoomReactProps): unknown {
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const viewerRef = React.useRef<SeqLoomViewerInstance | null>(null);
    const onEventRef = React.useRef(props.onEvent);
    const lastLoadedSourceRef = React.useRef<ViewerSourceInput | undefined>(undefined);
    const lastLoadedFormatRef = React.useRef<CreateViewerOptions["format"]>(undefined);
    onEventRef.current = props.onEvent;

    React.useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      lastLoadedSourceRef.current = props.source;
      lastLoadedFormatRef.current = props.format;

      const viewer = createViewer(el, {
        source: props.source,
        format: props.format,
        worker: props.worker,
        presentation: props.presentation,
        theme: props.theme,
        themeTokens: props.themeTokens,
        palette: props.palette,
        locale: props.locale,
        features: props.features,
        tracks: props.tracks,
      });
      viewerRef.current = viewer;
      const off = viewer.subscribe((ev) => onEventRef.current?.(ev));
      props.onReady?.(viewer);
      return () => {
        off();
        viewer.dispose();
        viewerRef.current = null;
      };
    }, []);

    // Only reload when source or format actually changed after initial mount
    React.useEffect(() => {
      const v = viewerRef.current;
      if (!v) return;
      if (props.source === lastLoadedSourceRef.current && props.format === lastLoadedFormatRef.current) {
        return;
      }
      lastLoadedSourceRef.current = props.source;
      lastLoadedFormatRef.current = props.format;
      if (props.source !== undefined) {
        const res = v.dispatch({
          type: "load",
          source: props.source,
          options: { format: props.format ?? "auto" },
        });
        if (res && typeof (res as Promise<unknown>).catch === "function") {
          (res as Promise<unknown>).catch(() => {
            // Errors are surfaced via onEvent({ type: "error", ... })
          });
        }
      }
    }, [props.source, props.format]);

    React.useEffect(() => {
      if (viewerRef.current && props.presentation) {
        viewerRef.current.dispatch({ type: "setPresentation", presentation: props.presentation });
      }
    }, [props.presentation]);

    React.useEffect(() => {
      if (viewerRef.current && props.theme) {
        viewerRef.current.dispatch({ type: "setTheme", theme: props.theme });
      }
    }, [props.theme]);

    React.useEffect(() => {
      if (viewerRef.current && props.themeTokens) {
        viewerRef.current.setThemeTokens(props.themeTokens);
      }
    }, [props.themeTokens]);

    React.useEffect(() => {
      if (viewerRef.current && props.palette) {
        viewerRef.current.dispatch({ type: "setPalette", palette: props.palette });
      }
    }, [props.palette]);

    React.useEffect(() => {
      const v = viewerRef.current;
      if (!v || !props.tracks || !v.controller.model) return;
      const nextIds = new Set(props.tracks.map((t) => t.id));
      for (const existing of v.controller.externalTracks) {
        if (!nextIds.has(existing.id)) {
          v.dispatch({ type: "track.remove", trackId: existing.id });
        }
      }
      for (const t of props.tracks) {
        try {
          v.dispatch({ type: "track.add", track: t });
        } catch (err) {
          onEventRef.current?.({
            type: "error",
            code: "INVALID_ARGUMENT",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }, [props.tracks]);

    return React.createElement("div", {
      ref: containerRef,
      className: props.className,
      style: { width: "100%", height: "100%", ...props.style },
    });
  };
}

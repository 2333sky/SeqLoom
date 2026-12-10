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
 * (no React bundled, no hard React version coupling; host passes its own React runtime or uses createReactViewerComponent).
 */
export interface ReactRuntimeLike {
  createElement(type: string, props: Record<string, unknown> | null): unknown;
  useRef<T>(initialValue: T): { current: T };
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
}

export interface SeqLoomReactProps {
  readonly source?: ViewerSourceInput;
  readonly format?: CreateViewerOptions["format"];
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
 * Only bridges lifecycle, prop updates, and event subscriptions — zero duplicated MSA logic.
 */
export function createSeqLoomReactComponent(React: ReactRuntimeLike) {
  return function SeqLoomViewer(props: SeqLoomReactProps): unknown {
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const viewerRef = React.useRef<SeqLoomViewerInstance | null>(null);
    const onEventRef = React.useRef(props.onEvent);
    onEventRef.current = props.onEvent;

    React.useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const viewer = createViewer(el, {
        source: props.source,
        format: props.format,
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

    React.useEffect(() => {
      const v = viewerRef.current;
      if (v && props.source !== undefined) {
        void v.dispatch({ type: "load", source: props.source, options: { format: props.format ?? "auto" } });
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
      if (viewerRef.current && props.palette) {
        viewerRef.current.dispatch({ type: "setPalette", palette: props.palette });
      }
    }, [props.palette]);

    return React.createElement("div", {
      ref: containerRef,
      className: props.className,
      style: { width: "100%", height: "100%", ...props.style },
    });
  };
}

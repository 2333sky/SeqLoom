import type { PaletteName } from "../core/palettes.ts";
import { SeqLoomError } from "../core/errors.ts";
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
 * Creates a thin React wrapper using the host app's React instance.
 * `worker`, `locale` and `features` are mount-time options. Source, format, tracks,
 * theme, themeTokens, palette, presentation and callbacks are updated dynamically.
 */
export function createSeqLoomReactComponent(React: ReactRuntimeLike) {
  return function SeqLoomViewer(props: SeqLoomReactProps): unknown {
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const viewerRef = React.useRef<SeqLoomViewerInstance | null>(null);
    const onEventRef = React.useRef(props.onEvent);
    const latestPropsRef = React.useRef(props);
    const lastLoadedSourceRef = React.useRef<ViewerSourceInput | undefined>(undefined);
    const lastLoadedFormatRef = React.useRef<CreateViewerOptions["format"]>(undefined);
    const readyRef = React.useRef(false);
    const ownersRef = React.useRef(new WeakMap<TrackSpec, string>());
    const sourceOwnersRef = React.useRef(new WeakMap<TrackSpec, { source: ViewerSourceInput; format: CreateViewerOptions["format"] }>());
    onEventRef.current = props.onEvent;
    latestPropsRef.current = props;

    const syncTracks = (v: SeqLoomViewerInstance): void => {
      if (!readyRef.current || !v.controller.model) return;
      const model = v.controller.model;
      const tracks = latestPropsRef.current.tracks ?? [];
      const nextIds = new Set(tracks.map((t) => t.id));
      for (const existing of [...v.controller.externalTracks]) {
        if (!nextIds.has(existing.id)) v.dispatch({ type: "track.remove", trackId: existing.id });
      }
      for (const track of tracks) {
        try {
          const binding = track.binding;
          const verified = Boolean(binding.parsedSha256 ||
            (binding.sourceSha256 && binding.sourceFormat && binding.blockIndex !== undefined) ||
            (binding.coordinate === "residue" && binding.sequenceSha256));
          const owner = ownersRef.current.get(track);
          const sourceOwner = sourceOwnersRef.current.get(track);
          const changedSource = sourceOwner && (sourceOwner.source !== latestPropsRef.current.source || sourceOwner.format !== latestPropsRef.current.format);
          if (!verified && changedSource && owner !== model.source.parsedSha256) {
            v.dispatch({ type: "track.remove", trackId: track.id });
            throw new SeqLoomError("IDENTITY_MISMATCH", `Model-local track '${track.id}' belongs to a different alignment`);
          }
          v.dispatch({ type: "track.add", track });
          ownersRef.current.set(track, model.source.parsedSha256);
        } catch (err) {
          // Also remove a previously installed track with this ID if the replacement is invalid.
          v.dispatch({ type: "track.remove", trackId: track.id });
          onEventRef.current?.({ type: "error", code: err instanceof SeqLoomError ? err.code : "INVALID_ARGUMENT", message: err instanceof Error ? err.message : String(err) });
        }
      }
    };

    React.useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      lastLoadedSourceRef.current = undefined;
      lastLoadedFormatRef.current = undefined;
      readyRef.current = false;
      ownersRef.current = new WeakMap();
      sourceOwnersRef.current = new WeakMap();

      const viewer = createViewer(el, {
        worker: props.worker,
        presentation: props.presentation,
        theme: props.theme,
        themeTokens: props.themeTokens,
        palette: props.palette,
        locale: props.locale,
        features: props.features,
      });
      viewerRef.current = viewer;
      const off = viewer.subscribe((ev) => {
        if (ev.type === "model.ready" && ev.generation === viewer.controller.generation &&
            latestPropsRef.current.source === lastLoadedSourceRef.current &&
            latestPropsRef.current.format === lastLoadedFormatRef.current) {
          readyRef.current = true;
          syncTracks(viewer);
        }
        onEventRef.current?.(ev);
      });
      props.onReady?.(viewer);
      return () => {
        off();
        viewer.dispose();
        readyRef.current = false;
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
      readyRef.current = false;
      if (props.source !== undefined) {
        for (const track of props.tracks ?? []) {
          if (!sourceOwnersRef.current.has(track)) sourceOwnersRef.current.set(track, { source: props.source, format: props.format });
        }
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
      } else {
        v.controller.cancelPendingLoad();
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
      if (props.source !== undefined) {
        for (const track of props.tracks ?? []) {
          if (!sourceOwnersRef.current.has(track)) sourceOwnersRef.current.set(track, { source: props.source, format: props.format });
        }
      }
      if (v && latestPropsRef.current.source === lastLoadedSourceRef.current &&
          latestPropsRef.current.format === lastLoadedFormatRef.current) syncTracks(v);
    }, [props.tracks]);

    return React.createElement("div", {
      ref: containerRef,
      className: props.className,
      style: { width: "100%", height: "100%", ...props.style },
    });
  };
}

import type { PaletteName } from "../core/palettes.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { createViewer, type SeqLoomViewerInstance } from "./dom-viewer.ts";
import type {
  LocaleCode,
  PresentationMode,
  StateRestoreReport,
  ThemeMode,
  ViewStateV1,
  ViewerAction,
  ViewerListener,
  ViewerSourceInput,
} from "./types.ts";

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

/**
 * Framework-agnostic `<seqloom-viewer>` Custom Element (Shadow DOM isolated).
 * Attributes handle simple string configs; JS properties/methods handle binary data, Tracks, and dispatch().
 */
export class SeqLoomViewerElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return ["presentation", "theme", "palette", "locale"];
  }

  #instance: SeqLoomViewerInstance | null = null;
  #pendingSource: ViewerSourceInput | undefined;
  #unsub: (() => void) | null = null;

  connectedCallback(): void {
    if (this.#instance) return;
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    mount.style.width = "100%";
    mount.style.height = "100%";
    shadow.appendChild(mount);

    this.#instance = createViewer(mount, {
      source: this.#pendingSource,
      presentation: (this.getAttribute("presentation") as PresentationMode) ?? "auto",
      theme: (this.getAttribute("theme") as ThemeMode) ?? "light",
      palette: (this.getAttribute("palette") as PaletteName) ?? "clustal",
      locale: (this.getAttribute("locale") as LocaleCode) ?? "en",
    });

    this.#unsub = this.#instance.subscribe((ev) => {
      this.dispatchEvent(
        new CustomEvent(`seqloom-${ev.type.replace(".", "-")}`, {
          detail: ev,
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  disconnectedCallback(): void {
    this.#unsub?.();
    this.#unsub = null;
    this.#instance?.dispose();
    this.#instance = null;
  }

  attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null): void {
    if (!this.#instance || newVal === null) return;
    if (name === "presentation") {
      this.#instance.dispatch({ type: "setPresentation", presentation: newVal as PresentationMode });
    } else if (name === "theme") {
      this.#instance.dispatch({ type: "setTheme", theme: newVal as ThemeMode });
    } else if (name === "palette") {
      this.#instance.dispatch({ type: "setPalette", palette: newVal as PaletteName });
    }
  }

  set source(val: ViewerSourceInput | undefined) {
    this.#pendingSource = val;
    if (this.#instance && val !== undefined) {
      void this.#instance.dispatch({ type: "load", source: val });
    }
  }

  get instance(): SeqLoomViewerInstance | null {
    return this.#instance;
  }

  dispatch(action: ViewerAction): void | Promise<unknown> {
    return this.#instance?.dispatch(action);
  }

  subscribe(listener: ViewerListener): () => void {
    return this.#instance ? this.#instance.subscribe(listener) : () => {};
  }

  exportState(): ViewStateV1 | null {
    return this.#instance ? this.#instance.exportState() : null;
  }

  restoreState(snapshot: ViewStateV1): StateRestoreReport | null {
    return this.#instance ? this.#instance.restoreState(snapshot) : null;
  }

  exportSvg(overrides?: Partial<FigureSpec>) {
    return this.#instance?.exportSvg(overrides) ?? null;
  }
}

export function registerSeqLoomViewer(tagName = "seqloom-viewer"): void {
  if (typeof customElements !== "undefined" && !customElements.get(tagName)) {
    customElements.define(tagName, SeqLoomViewerElement);
  }
}

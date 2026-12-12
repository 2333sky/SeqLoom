import type { ViewerController } from "./controller.ts";
import type { ReactRuntimeLike } from "../react/index.ts";

export type WidgetMount = (host: HTMLElement, options: {controller: ViewerController}) => {dispose(): void};

/** Only trusted application code belongs in a registry. Each host owns its registry. */
export function createWidgetRegistry() {
  const mounts = new Map<string, WidgetMount>();
  return {
    register(id: string, mount: WidgetMount) {
      if (!id || mounts.has(id)) throw Error("Invalid or duplicate widget ID");
      mounts.set(id, mount);
      return () => { if (mounts.get(id) === mount) mounts.delete(id); };
    },
    mount(id: string, host: HTMLElement, controller: ViewerController) {
      const mount = mounts.get(id);
      if (!mount || controller.isDisposed) throw Error("Unknown widget or disposed controller");
      const instance = mount(host, {controller});
      let active = true;
      const off = controller.subscribe(e => { if (e.type === "disposed") dispose(); });
      function dispose() {
        if (!active) return;
        active = false;
        off();
        instance.dispose();
      }
      return { dispose };
    },
  };
}

export function createReactWidget(React: ReactRuntimeLike, mount: WidgetMount) {
  return function Widget({controller, ...props}: {controller: ViewerController; className?: string; style?: Record<string, string | number>}) {
    const ref = React.useRef<HTMLElement | null>(null);
    React.useEffect(() => {
      if (!ref.current) return;
      const widget = mount(ref.current, {controller});
      return () => widget.dispose();
    }, [controller]);
    return React.createElement("div", {...props, ref});
  };
}

export function registerWidgetElement(tag: string, mount: WidgetMount) {
  class Widget extends HTMLElement {
    #controller?: ViewerController;
    #mounted?: ReturnType<WidgetMount>;
    set controller(controller: ViewerController | undefined) {
      if (this.#controller === controller) return;
      this.disconnectedCallback();
      this.#controller = controller;
      if (this.isConnected) this.connectedCallback();
    }
    get controller() { return this.#controller; }
    connectedCallback() {
      if (this.#controller && !this.#controller.isDisposed) this.#mounted ??= mount(this, {controller:this.#controller});
    }
    disconnectedCallback() {
      this.#mounted?.dispose();
      this.#mounted = undefined;
    }
  }
  customElements.define(tag, Widget);
}

/** A group links only views borrowing the exact same model. Scroll offsets require identical projections. */
export function linkViews(views: readonly ViewerController[], options = { selection:true, reference:false, viewport:false }) {
  const group = new Set(views);
  let syncing = false;
  const offs = Array.from(group, source => source.subscribe(event => {
    if (event.type === "disposed") { group.delete(source); return; }
    if (syncing || !source.model) return;
    const reason = event.type === "view.changed" ? event.reason : "";
    syncing = true;
    try {
      for (const target of group) {
        if (target === source || target.model !== source.model || target.isDisposed) continue;
        if (options.selection && event.type === "selection.changed") {
          target.dispatch({type:"selection.set", target:event.selection, emit:false});
        }
        if (options.reference && reason === "reference" && target.referenceRow !== source.referenceRow) {
          target.dispatch({type:"setReference", rowId:source.referenceRowId!});
        }
        if (options.viewport && ["scroll","zoom","focus"].includes(reason) && source.projection && target.projection) {
          const a = source.projection, b = target.projection;
          const same = (x: Uint32Array, y: Uint32Array) => x.length === y.length && x.every((v,i) => v === y[i]);
          if (!same(a.visibleRows,b.visibleRows) || !same(a.visibleCols,b.visibleCols)) continue;
          const {cellWidth, cellHeight, scrollX:x, scrollY:y} = source.viewport;
          if (target.viewport.cellWidth !== cellWidth || target.viewport.cellHeight !== cellHeight)
            target.dispatch({type:"setZoom", cellWidth, cellHeight});
          if (target.viewport.scrollX !== x || target.viewport.scrollY !== y)
            target.dispatch({type:"setScroll", x, y});
        }
      }
    } finally { syncing = false; }
  }));
  return { dispose() { for (const off of offs) off(); group.clear(); } };
}

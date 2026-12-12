import { SeqLoomError } from "../core/errors.ts";
import type { ViewerController } from "./controller.ts";
import type { LocaleCode } from "./types.ts";

export function parseColumnRanges(text: string, width: number): [number, number][] {
  return text.split(",").map((part) => {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
    const start = Number(match?.[1]);
    const end = Number(match?.[2] ?? start);
    if (!match || start < 1 || start > end || end > width) {
      throw new SeqLoomError("INVALID_ARGUMENT", `Expected columns within 1-${width}, e.g. 1-3,5`);
    }
    return [start, end];
  });
}

export interface ColumnFilterOptions {
  readonly controller: ViewerController;
  readonly locale?: LocaleCode;
}

/** Borrows the controller. Only the mounted subtree and subscription belong to this control. */
export function mountColumnFilter(host: HTMLElement, { controller, locale }: ColumnFilterOptions) {
  if (controller.isDisposed) throw new SeqLoomError("CANCELLED", "Controller disposed");
  const zh = locale === "zh";
  const doc = host.ownerDocument;
  const root = doc.createElement("div");
  root.className = "sl-col sl-column-filter";
  const label = doc.createElement("label");
  const title = zh ? "筛选匹配列" : "Filter match columns";
  label.textContent = title;
  const input = doc.createElement("input");
  input.type = "text";
  input.placeholder = "2-4,8,12-14";
  input.setAttribute("aria-label", title);
  label.append(input);
  const gapLabel = doc.createElement("label");
  gapLabel.textContent = zh ? "最大缺口比例（全部序列）" : "Max gap fraction (all rows)";
  const gap = doc.createElement("input");
  gap.type = "text";
  gap.inputMode = "decimal";
  gap.placeholder = "0–1";
  gapLabel.append(gap);
  const actions = doc.createElement("div");
  actions.className = "sl-row";
  const apply = doc.createElement("button");
  const reset = doc.createElement("button");
  apply.type = reset.type = "button";
  apply.className = reset.className = "sl-btn";
  apply.textContent = zh ? "应用" : "Apply";
  reset.textContent = zh ? "重置" : "Reset";
  const count = doc.createElement("output");
  count.className = "sl-muted";
  const error = doc.createElement("span");
  error.setAttribute("role", "alert");
  actions.append(apply, reset, count);
  root.append(label, gapLabel, actions, error);
  host.append(root);

  type CommitListener = (ranges: readonly (readonly [number, number])[] | undefined) => void;
  const listeners = new Set<CommitListener>();
  function setDraft(text: string) {
    input.value = text;
    input.removeAttribute("aria-invalid");
    error.textContent = "";
  }
  let previous: string | undefined;
  let previousGap: number | undefined;
  function sync(force = false) {
    const { model, projection, filter } = controller;
    input.disabled = gap.disabled = apply.disabled = reset.disabled = !model;
    count.textContent = model ? `${projection?.visibleCols.length ?? 0}/${model.width}` : "";
    const value = filter.columnRanges?.map(([a, b]) => a === b ? a : `${a}-${b}`).join(",") ?? "";
    if (force || value !== previous || previousGap !== filter.maxGapFraction) {
      previousGap = filter.maxGapFraction;
      gap.value = String(previousGap ?? "");
      gap.removeAttribute("aria-invalid");
      previous = value;
      setDraft(value);
    }
  }

  function commit(clear: boolean) {
    const model = controller.model;
    if (!model) return;
    const value = clear ? "" : input.value.trim();
    const fraction = clear ? "" : gap.value.trim();
    input.removeAttribute("aria-invalid");
    gap.removeAttribute("aria-invalid");
    if (fraction && (!/^(?:\d+\.?\d*|\.\d+)$/.test(fraction) || Number(fraction) > 1)) {
      gap.setAttribute("aria-invalid", "true");
      error.textContent = zh ? "请输入 0 到 1 之间的数。" : "Enter a fraction from 0 to 1.";
      return;
    }
    let ranges;
    try {
      ranges = value ? parseColumnRanges(value, model.width) : undefined;
    } catch (err) {
      input.setAttribute("aria-invalid", "true");
      error.textContent = zh ? `请输入 1 到 ${model.width} 内的列号或范围。` : (err as Error).message;
      return;
    }
    controller.dispatch({ type: "setFilter", filter: { ...controller.filter, columnRanges: ranges, maxGapFraction: fraction ? Number(fraction) : undefined } });
    sync(true);
    for (const listener of listeners) listener(ranges);
  }

  apply.onclick = () => commit(false);
  reset.onclick = () => commit(true);
  input.onkeydown = gap.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      commit(false);
    }
  };
  const unsubscribe = controller.subscribe((event) => {
    if (event.type === "disposed") dispose();
    else if (event.type === "model.ready") sync(true);
    else if (event.type === "view.changed" && (event.reason === "filter" || event.reason === "state.restore")) {
      sync(event.reason === "state.restore");
    }
  });
  function dispose() {
    unsubscribe();
    listeners.clear();
    apply.onclick = reset.onclick = input.onkeydown = gap.onkeydown = null;
    root.remove();
  }
  sync(true);
  return {
    dispose, setDraft,
    onCommit(listener: CommitListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

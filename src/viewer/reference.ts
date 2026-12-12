import type { ViewerController } from "./controller.ts";
import { el } from "./elements.ts";

let serial = 0;
export function mountReferenceSelector(host: HTMLElement, { controller, label = "Reference" }: {
  controller: ViewerController; label?: string;
}) {
  const root = el("label", "sl-col", label);
  const input = el("input");
  input.type = "text";
  const list = el("datalist");
  list.id = "sl-ref-" + ++serial;
  input.setAttribute("list", list.id);
  function reset() {
    list.textContent = "";
    input.disabled = !controller.model;
    input.setCustomValidity("");
    input.value = controller.referenceRowId ?? "";
  }
  input.onfocus = () => { input.select(); suggest(""); };
  function suggest(query: string) {
    list.textContent = "";
    for (const row of controller.model?.rows ?? []) {
      if (!row.id.includes(query) && !row.name.toLowerCase().includes(query)) continue;
      const option = el("option", "", row.name);
      option.value = row.id;
      list.append(option);
      if (list.children.length === 50) break;
    }
  }
  input.oninput = () => { input.setCustomValidity(""); suggest(input.value.toLowerCase()); };
  input.onchange = () => {
    const row = controller.model?.resolveRow(input.value.trim());
    if (row?.status === "mapped") controller.dispatch({type:"setReference", rowId:controller.model!.rows[row.value].id});
    else {
      input.setCustomValidity(label + " ?");
      input.reportValidity();
      return;
    }
    reset();
  };
  root.append(input, list);
  host.append(root);
  reset();
  const off = controller.subscribe(event => {
    if (event.type === "disposed") dispose();
    else if (event.type === "view.changed" && ["model.ready","reference","state.restore"].includes(event.reason)) reset();
  });
  function dispose() { off(); root.remove(); }
  return { dispose };
}

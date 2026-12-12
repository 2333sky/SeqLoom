import { el } from "../viewer/elements.ts";
import { PALETTES } from "../viewer/axes.ts";
import type { ViewerController } from "../viewer/controller.ts";
import { openProject, saveProject, type ProjectSettings } from "./project.ts";

interface Options {
  controller: ViewerController;
  locale?: "zh" | "en";
}
function widget(host: HTMLElement, options: Options) {
  const c = options.controller;
  if (c.isDisposed) throw Error("Controller disposed");
  const root = el("div", "sl-row sl-widget");
  const output = el("output");
  const t = (en: string, zh: string) => (options.locale === "zh" ? zh : en);
  const stop = new AbortController();
  host.append(root);
  const off = c.subscribe((e) => {
    if (e.type === "disposed") dispose();
  });
  function dispose() {
    stop.abort();
    off();
    root.remove();
  }
  function button(name: string, action: () => unknown) {
    const b = el("button", "sl-btn", name);
    b.type = "button";
    b.onclick = async () => {
      if (stop.signal.aborted) return;
      b.disabled = true;
      output.textContent = "";
      try {
        await action();
      } catch (err) {
        output.textContent = String(err);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }
  function download(filename: string, blob: Blob) {
    if (stop.signal.aborted) return;
    const a = el("a");
    a.download = filename;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return { root, c, output, t, button, download, dispose, stop };
}

export function mountPaletteZoom(host: HTMLElement, options: Options) {
  const { root, c, t, dispose, stop } = widget(host, options);
  const palette = el("select"),
    zoom = el("input");
  palette.setAttribute("aria-label", t("Palette", "配色"));
  for (const p of PALETTES) {
    const option = el("option", "", p);
    option.value = p.toLowerCase();
    palette.append(option);
  }
  zoom.type = "range";
  zoom.min = "0.5";
  zoom.max = "40";
  zoom.step = "0.5";
  zoom.setAttribute("aria-label", t("Cell width", "单元格宽度"));
  palette.onchange = () => {
    c.dispatch({ type: "setPalette", palette: palette.value as typeof c.palette });
  };
  zoom.oninput = () => {
    c.dispatch({ type: "setZoom", cellWidth: Number(zoom.value) });
  };
  const sync = () => {
    palette.value = c.palette;
    zoom.value = String(c.viewport.cellWidth);
  };
  const off = c.subscribe((e) => {
    if (e.type === "view.changed") sync();
  });
  stop.signal.addEventListener("abort", off);
  root.append(palette, zoom);
  sync();
  return { dispose };
}

export function mountImporter(host: HTMLElement, options: Options) {
  const { root, c, t, button, output, dispose, stop } = widget(host, options);
  const file = el("input"),
    format = el("select"),
    block = el("input");
  file.type = "file";
  file.setAttribute("aria-label", t("Alignment", "序列比对"));
  format.setAttribute("aria-label", t("Format", "格式"));
  block.type = "number";
  block.min = "0";
  block.value = "0";
  block.setAttribute("aria-label", t("Block (from 0)", "区块（从 0 开始）"));
  const formats = ["auto", "a3m", "fasta", "stockholm", "clustal"] as const;
  for (const f of formats) format.append(el("option", "", f));
  let generation = -1;
  function cancel() {
    if (generation === c.generation) c.cancelPendingLoad();
  }
  stop.signal.addEventListener("abort", cancel);
  root.append(
    file,
    format,
    block,
    button(t("Load", "加载"), async () => {
      const source = file.files?.[0];
      if (!source || !Number.isSafeInteger(block.valueAsNumber) || block.valueAsNumber < 0)
        throw Error(t("Select a file and valid block", "请选择文件和有效区块"));
      const task = c.load(source, { format: formats[format.selectedIndex], blockIndex: block.valueAsNumber });
      generation = c.generation;
      output.textContent = t("Loading…", "加载中…");
      const model = await task;
      output.textContent = model.diagnostics.map((d) => d.message).join("\n") || "OK";
    }),
    button(t("Cancel", "取消"), cancel),
    output,
  );
  return { dispose };
}

export function mountExporter(host: HTMLElement, options: Options) {
  const { root, c, download, button, output, dispose } = widget(host, options);
  root.append(
    button("SVG", () => download("figure.svg", new Blob([c.exportSvg().svg], { type: "image/svg+xml" }))),
    output,
  );
  return { dispose };
}

export function mountSessionManager(
  host: HTMLElement,
  options: Options & {
    capture?: () => ProjectSettings;
    restored?: (settings: ProjectSettings) => void;
  },
) {
  const { root, c, t, button, download, output, dispose, stop } = widget(host, options);
  root.className = "sl-project";
  const name = el("input"),
    mode = el("select"),
    picker = el("input"),
    note = el("p");
  name.type = "text";
  name.value = "SeqLoom";
  let previous: ProjectSettings | undefined;
  const reset = c.subscribe((event) => {
    if (event.type !== "model.ready") return;
    previous = undefined;
    name.value = "SeqLoom";
    output.textContent = "";
  });
  stop.signal.addEventListener("abort", reset);
  name.maxLength = 120;
  mode.append(
    el("option", "", t("Full project", "完整项目")),
    el("option", "", t("Lightweight project", "轻量项目")),
  );
  picker.type = "file";
  picker.accept = ".seqloom";
  picker.hidden = true;
  const describe = () => {
    note.textContent =
      mode.selectedIndex === 0
        ? t(
            "Includes the original alignment (all blocks), annotations, view, layout and figure settings. Check the data before sharing.",
            "包含原始比对文件的所有区块、注释、视图、布局和出图设置。分享前请检查数据。",
          )
        : t(
            "Includes annotations and settings. Load the same alignment and block before opening.",
            "保留注释和设置，不含原始比对文件。打开前请加载同一份比对数据和区块。",
          );
  };
  mode.onchange = describe;
  describe();
  const fields = el("div", "line");
  for (const [label, control] of [
    [t("Project name", "项目名称"), name],
    [t("Contents", "保存内容"), mode],
  ] as const) {
    const l = el("label", "", label);
    l.append(control);
    fields.append(l);
  }
  const save = button(t("Save project", "保存项目"), async () => {
    const title = name.value.trim().replace(/\.seqloom$/i, "");
    if (!title) throw Error(t("Enter a project name", "请输入项目名称"));
    const data = await saveProject(c, {
      ...(options.capture?.() ?? previous),
      name: title,
      lightweight: mode.selectedIndex === 1,
    });
    download(title + ".seqloom", data);
    output.textContent = title + ".seqloom · " + Math.ceil(data.size / 1024) + " KiB";
  });
  save.classList.add("sl-primary");
  const open = button(t("Open project", "打开项目"), () => picker.click());
  let pending: AbortController | undefined;
  const cancel = button(t("Cancel", "取消"), () => pending?.abort());
  cancel.hidden = true;
  stop.signal.addEventListener("abort", () => pending?.abort());
  async function load(file: File) {
    if (stop.signal.aborted || pending) return;
    pending = new AbortController();
    open.disabled = save.disabled = true;
    cancel.hidden = false;
    output.textContent = t("Checking project…", "正在检查项目…");
    try {
      const settings = await openProject(c, file, pending.signal);
      if (stop.signal.aborted) return;
      previous = settings;
      options.restored?.(settings);
      name.value = settings.name;
      mode.selectedIndex = settings.lightweight ? 1 : 0;
      describe();
      output.textContent =
        t("Restored ", "已恢复 ") + settings.name + " · " + c.model!.rowCount + " × " + c.model!.width;
    } catch (error) {
      output.textContent = pending.signal.aborted
        ? t("Cancelled", "已取消")
        : String(error).includes("Lightweight project")
          ? t("Load the matching alignment and block first.", "请先加载轻量项目对应的比对文件和区块。")
          : String(error);
    } finally {
      pending = undefined;
      open.disabled = save.disabled = false;
      cancel.hidden = true;
    }
  }
  picker.onchange = () => {
    const f = picker.files?.[0];
    picker.value = "";
    if (f) void load(f);
  };
  const actions = el("div", "line");
  actions.append(save, open, cancel, picker);
  root.append(fields, note, actions, output);
  return { dispose, load };
}

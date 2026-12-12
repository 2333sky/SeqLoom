import { mountNameControls } from "../viewer/names.ts";
import { mountSessionManager } from "./widgets.ts";
import { el } from "../viewer/elements.ts";
import type { SeqLoomViewerInstance } from "../viewer/dom-viewer.ts";
import { parseColumnRanges } from "../viewer/column-filter.ts";
import { projectTrack } from "../core/tracks.ts";
import { readAnnotations } from "./annotations.ts";
import { ranges, defaultLayout, readLayout, restoreSession, type LayoutState } from "./state.ts";
import type { TrackSpec } from "../core/tracks.ts";
import type { Format } from "../core/model.ts";
import type { FigureSpec } from "../export/figure-spec.ts";
import { validateFigureSpec } from "../export/figure-spec.ts";

function download(name: string, data: unknown) {
  const link = el("a");
  link.download = name;
  const blob =
    data instanceof Blob
      ? data
      : new Blob([
          typeof data === "string"
            ? data
            : JSON.stringify(data, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v), 2),
        ]);
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function mountStudioTools(
  viewer: SeqLoomViewerInstance & { names?: ReturnType<typeof mountNameControls> },
  locale: "zh" | "en" = "en",
) {
  const { controller: c, root } = viewer;
  if (c.isDisposed || root.querySelector(".sl-tools") || !root.querySelector(".sl-export"))
    throw Error("Studio tools require a live Viewer with export controls and no existing tools");
  const t = (en: string, zh: string) => (locale === "zh" ? zh : en);
  const find = (query: string) => root.querySelector<HTMLElement>(query)!;
  const style = el(
    "style",
    "",
    `
  .sl-tools{width:min(600px,93vw);box-sizing:border-box;max-height:86vh;overflow:auto;padding:20px;border:1px solid var(--sl-border);border-radius:16px;background:var(--c);color:var(--sl-text);box-shadow:var(--sh)}
  .sl-tools::backdrop{background:#10182755;backdrop-filter:blur(3px)}
  .sl-tools header,.sl-tools nav,.sl-tools .line{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
  .sl-tools header{justify-content:space-between;font-size:17px}
  .sl-tools nav{border-bottom:1px solid var(--sl-border);padding-bottom:12px}
  .sl-tools nav [aria-pressed=true]{background:var(--sl-accent);color:white}
  .sl-tools fieldset{min-width:0;border:0;padding:0;margin:0}
  .sl-tools label{display:flex;flex-direction:column;gap:4px;min-width:80px;flex:1;font-size:12px}
  .sl-tools input,.sl-tools select,.sl-tools textarea{min-width:0;width:100%;font:inherit;color:inherit}
  .sl-tools input[type=checkbox]{width:auto;align-self:flex-start}
  .sl-tools textarea{background:var(--f);border:0;border-radius:8px;font-family:var(--sl-font-mono);min-height:110px}
  .sl-tools output{display:block;color:var(--sl-muted);overflow-wrap:anywhere;white-space:pre-wrap}
  .sl-tools output[data-error=true]{color:#d43d43}
  .sl-project{padding:16px;background:var(--f);border-radius:12px;margin-bottom:14px}
  .sl-project p{font-size:13px;line-height:1.5;color:var(--sl-muted);margin:10px 0 16px}
  .sl-project .line:last-of-type{margin:0}
  .sl-project output:not(:empty){margin-top:10px}
  .sl-tools details summary{cursor:pointer;padding:10px 0;font-weight:600}
  .sl-tools img{max-width:100%;max-height:300px}
  .sl-tools section{border-top:1px solid var(--sl-border);padding-top:12px}
  .sl-root[data-presentation=studio] .sl-side-stack{display:flex;flex-direction:column;overflow:auto;gap:10px;flex-shrink:0}
  .sl-side-stack{display:contents}
  .sl-root[data-presentation=studio] .sl-side-stack>.sl-inspector{width:100%}
  .sl-side-stack>section{display:flex;flex-direction:column;gap:6px;margin:6px}
  .sl-side-stack input[type=text]{width:100%}
  .sl-panel-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:4px}.sl-panel-tabs button[aria-pressed=true]{color:var(--sl-accent)}
  .sl-ruler canvas{cursor:pointer}
  .sl-pick-actions{gap:8px;width:100%;min-width:0}
  .sl-pick-actions output{flex:1}
  .sl-pick-actions button{height:24px}
  .sl-status:has(.sl-pick-actions:not([hidden]))>span{display:none}
  .sl-column-filter[data-picked] button:first-child{background:var(--sl-accent);color:#fff}
  .sl-column-filter[data-picked] input[aria-label]{box-shadow:inset 0 0 0 1px var(--sl-accent)}
  .sl-picks{position:absolute;inset:0;pointer-events:none}
  `,
  );
  const dialog = el("dialog", "sl-tools");
  const title = t("Workbench", "工作台");
  const message = el("output");
  const report = (value: string, error = false) => {
    message.textContent = value;
    message.dataset.error = String(error);
  };
  function button(label: string, action: () => unknown) {
    const b = el("button", "sl-btn", label);
    b.type = "button";
    b.onclick = async () => {
      report("");
      try {
        await action();
      } catch (e) {
        report(e instanceof Error ? e.message : String(e), true);
      }
    };
    return b;
  }
  const open = button(title, () => {
    sync();
    dialog.showModal();
  });
  find(".sl-toolbar").append(open);
  const header = el("header"),
    tabs = el("nav");
  header.append(
    el("strong", "", title),
    button(t("Close", "关闭"), () => dialog.close()),
  );
  dialog.append(header, tabs, message);
  root.append(style, dialog);
  const pages: HTMLElement[] = [];
  function page(name: string) {
    const p = el("fieldset");
    const tab = button(name, () => {
      pages.forEach((item, i) => {
        item.hidden = item !== p;
        tabs.children[i].setAttribute("aria-pressed", String(item === p));
      });
    });
    p.hidden = pages.length > 0;
    tab.setAttribute("aria-pressed", String(!p.hidden));
    pages.push(p);
    tabs.append(tab);
    message.before(p);
    return p;
  }
  function line(parent: HTMLElement, ...items: HTMLElement[]) {
    const row = el("div", "line");
    row.append(...items);
    parent.append(row);
    return row;
  }
  function field<T extends HTMLElement>(name: string, input: T) {
    const label = el("label", "", name);
    label.append(input);
    return label;
  }
  function input(value = "", type = "text") {
    const i = el("input");
    i.type = type;
    i.value = value;
    return i;
  }
  function choice(values: string[]) {
    const s = el("select");
    values.forEach((v) => s.append(new Option(v, v)));
    return s;
  }
  function file(accept: string, action: (file: File) => Promise<void>) {
    const i = input("", "file");
    i.accept = accept;
    i.onchange = async () => {
      const f = i.files?.[0];
      i.value = "";
      if (!f) return;
      try {
        await action(f);
      } catch (e) {
        report(String(e), true);
      }
    };
    return i;
  }
  const loadText = async (f: File) => {
    if (f.size > 8 * 1024 * 1024) throw Error("8 MiB limit");
    const generation = c.generation;
    const text = await f.text();
    if (c.isDisposed || c.generation !== generation || c.isLoading) throw Error("Alignment changed");
    return text;
  };
  const model = () => {
    if (!c.model || c.isLoading) throw Error(t("Load an alignment first", "请先加载比对文件"));
    return c.model;
  };
  const rows = page(t("Rows", "序列"));
  const identity = input(),
    coverage = input(),
    ids = input(),
    pin = input("", "checkbox");
  line(
    rows,
    field(t("Min identity (0–1)", "最低一致比例（0–1）"), identity),
    field(t("Min coverage (0–1)", "最低覆盖比例（0–1）"), coverage),
    field(t("Pin reference", "置顶参考行"), pin),
  );
  line(rows, field(t("Include row IDs, e.g. r0,r3", "保留行 ID，例如 r0,r3"), ids));
  function fraction(i: HTMLInputElement) {
    if (!i.value.trim()) return undefined;
    const n = Number(i.value);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw Error("0 ≤ x ≤ 1");
    return n;
  }
  const sort = choice([
    "original",
    "name-asc",
    "name-desc",
    "identity-asc",
    "identity-desc",
    "coverage-asc",
    "coverage-desc",
  ]);
  const logo = choice(["occupancy-weighted", "information-only"]);
  line(rows, field(t("Sort", "排序"), sort), field("Logo", logo));
  line(
    rows,
    button(t("Apply rows", "应用行过滤"), () => {
      const m = model();
      const includeRows = ids.value.trim()
        ? ids.value
            .trim()
            .split(/[\s,]+/)
            .map((id) => {
              const row = m.findRowById(id);
              if (row === null) throw Error(t("Unknown row ", "未知行 ") + id);
              return row;
            })
        : undefined;
      c.dispatch({
        type: "setFilter",
        filter: {
          ...c.filter,
          minIdentity: fraction(identity),
          minCoverage: fraction(coverage),
          includeRows,
          pinReferenceRow: pin.checked,
        },
      });
      c.dispatch({ type: "setSort", sort: sort.value as typeof c.sort });
      c.dispatch({ type: "setLogoMode", logoMode: logo.value as typeof c.logoMode });
      report(String(c.projection!.visibleRows.length) + " / " + m.rowCount);
    }),
    button(t("Reset rows", "重置行过滤"), () => {
      const { columnRanges, maxGapFraction } = c.filter;
      c.dispatch({ type: "setFilter", filter: { columnRanges, maxGapFraction } });
      sync();
    }),
  );
  const sites = page(t("Sites", "位点"));
  const positions = input(),
    coordinates = choice(["match", "residue"]);
  const selected = new Set<number>();
  let anchor: number | undefined;
  const ruler = find(".sl-ruler canvas");
  const overlay = el("canvas", "sl-picks");
  ruler.parentElement!.style.position = "relative";
  ruler.after(overlay);
  function highlight() {
    const vp = c.viewport;
    overlay.width = Math.round(vp.viewportWidth * vp.dpr);
    overlay.height = Math.round(28 * vp.dpr);
    overlay.style.width = vp.viewportWidth + "px";
    overlay.style.height = "28px";
    const ctx = overlay.getContext("2d");
    if (!ctx || !c.projection) return;
    ctx.scale(vp.dpr, vp.dpr);
    ctx.fillStyle = "#007aff";
    for (const col of selected) {
      const index = c.projection.colToVisible[col];
      if (index >= 0) ctx.fillRect(vp.colToViewportX(index), 24, vp.cellWidth, 4);
    }
  }
  const filterPanel = find(".sl-column-filter");
  const stage = find(".sl-stage");
  const hint = t(
    "Shift selects a range. Ctrl or Cmd toggles a column. Apply to filter.",
    "Shift 选范围，Ctrl 或 Cmd 增减列。点击“应用”筛选。",
  );
  ruler.title = hint;
  // Keep Apply reachable in embedded/compact layouts and when the filter panel is collapsed.
  const quick = el("div", "sl-row sl-pick-actions");
  const summary = el("output", "sl-cut");
  const [apply, reset] = Array.from(filterPanel.querySelectorAll("button"));
  const quickApply = button(t("Apply", "应用"), () => apply.click());
  quickApply.classList.add("sl-primary");
  quick.append(
    summary,
    quickApply,
    button(t("Reset", "重置"), () => reset.click()),
  );
  quick.hidden = true;
  find(".sl-status").append(quick);
  function syncQuick() {
    const pending = filterPanel.hasAttribute("data-picked");
    const filtered = c.filter.columnRanges !== undefined;
    quick.hidden = (!pending && !filtered) || filterPanel.getClientRects().length !== 0;
    if (quick.hidden) return;
    quickApply.hidden = !pending;
    const text = pending ? positions.value : filterPanel.querySelector("input")!.value;
    summary.textContent = summary.title = t("Columns ", "列 ") + text;
  }
  const filterObserver = new ResizeObserver(syncQuick);
  filterObserver.observe(filterPanel);
  function showPicks(draft = false) {
    positions.value = ranges(selected)
      .map(([a, b]) => (a === b ? a : a + "-" + b))
      .join(",");
    coordinates.value = "match";
    if (draft) viewer.columnFilter.setDraft(positions.value);
    filterPanel.toggleAttribute("data-picked", draft && selected.size > 0);
    syncQuick();
    highlight();
  }
  const offCommit = viewer.columnFilter.onCommit((applied) => {
    // A reset or manual replacement must not leave a stale ruler selection.
    filterPanel.removeAttribute("data-picked");
    syncQuick();
    if (!applied || JSON.stringify(applied) !== JSON.stringify(ranges(selected))) {
      selected.clear();
      anchor = undefined;
      showPicks();
    }
  });
  const pick = (e: MouseEvent) => {
    if (!c.model || !c.projection) return;
    const fromRuler = e.currentTarget === ruler;
    const rect = (fromRuler ? ruler : stage).getBoundingClientRect();
    const hit = c.viewport.pointToCell(
      e.clientX - rect.left,
      fromRuler ? 0 : e.clientY - rect.top,
      c.model,
      c.projection,
    );
    if (!hit) return;
    const col = hit.origCol;
    const toggle = e.metaKey || e.ctrlKey;
    if (!fromRuler && !toggle && !e.shiftKey) {
      anchor = col;
      return;
    }
    if (!toggle) selected.clear();
    if (e.shiftKey && anchor !== undefined) {
      for (const n of c.projection.visibleCols)
        if (n >= Math.min(anchor, col) && n <= Math.max(anchor, col)) selected.add(n);
    } else {
      if (selected.has(col)) selected.delete(col);
      else selected.add(col);
      anchor = col;
    }
    if (fromRuler) c.selectFromUser({ kind: "column", column: col });
    showPicks(true);
  };
  ruler.addEventListener("click", pick);
  stage.addEventListener("click", pick);
  sites.append(el("p", "", hint));
  line(
    sites,
    field(t("Coordinates", "坐标"), coordinates),
    field(t("Sites or ranges", "位点或区间"), positions),
  );
  function chooseSites() {
    const m = model(),
      next = new Set<number>();
    for (const [a, b] of parseColumnRanges(
      positions.value,
      coordinates.value === "match" ? m.width : Number.MAX_SAFE_INTEGER,
    )) {
      for (let i = a; i <= b; i++) {
        if (coordinates.value === "match") next.add(i);
        else {
          const hit = m.resolveResidueToLocal(c.referenceRow, i);
          if (hit.status !== "mapped" || hit.value.kind !== "match")
            throw Error(t("No match column for residue ", "残基没有对应的匹配列 ") + i);
          next.add(hit.value.column);
        }
      }
    }
    selected.clear();
    next.forEach((n) => selected.add(n));
    showPicks();
  }
  line(
    sites,
    button(t("Locate", "定位"), () => {
      chooseSites();
      const column = selected.values().next().value!;
      if (c.projection!.colToVisible[column] < 0) throw Error(t("Column hidden", "该列已隐藏"));
      c.dispatch({ type: "selection.set", target: { kind: "column", column }, focus: true });
    }),
    button(t("Show selected", "只显示所选列"), () => {
      chooseSites();
      c.dispatch({ type: "setFilter", filter: { ...c.filter, columnRanges: ranges(selected) } });
    }),
    button(t("Hide selected", "隐藏所选列"), () => {
      chooseSites();
      const keep = Array.from(c.projection!.visibleCols).filter((n) => !selected.has(n));
      if (!keep.length) throw Error(t("No columns left", "没有剩余列"));
      c.dispatch({ type: "setFilter", filter: { ...c.filter, columnRanges: ranges(keep) } });
    }),
    button(t("Reset columns", "重置列"), () => {
      selected.clear();
      anchor = undefined;
      showPicks();
      c.dispatch({
        type: "setFilter",
        filter: { ...c.filter, columnRanges: undefined, maxGapFraction: undefined },
      });
    }),
  );
  function siteData() {
    const snap = c.inspectSelection(model().rowCount);
    if (!snap?.columnStats) throw Error(t("Select a column", "请选择一列"));
    return snap;
  }
  line(
    sites,
    button(t("Copy", "复制"), async () => {
      await navigator.clipboard.writeText(JSON.stringify(siteData()));
      report("OK");
    }),
    button("JSON", () => download("site.json", siteData())),
    button("TSV", () => {
      const s = siteData();
      download(
        "site.tsv",
        "column\tsymbol\tcount\n" +
          Object.entries(s.columnStats!.counts)
            .map(([aa, n]) => [s.column, aa, n].join("\t"))
            .join("\n"),
      );
    }),
  );
  const annotations = page(t("Annotations", "注释"));
  const manager = el("div");
  annotations.append(
    el(
      "p",
      "",
      t(
        "Import TrackSpec JSON or TSV for this alignment. Unbound tracks apply only to the current model.",
        "导入当前比对的 TrackSpec JSON 或 TSV。未绑定身份的注释仅用于当前数据。",
      ),
    ),
  );
  const add = (track: TrackSpec) => c.dispatch({ type: "track.add", track });
  function install(text: string, format: "json" | "tsv") {
    const tracks = readAnnotations(model(), text, format, c.externalTracks);
    const all = [...c.externalTracks, ...tracks];
    if (all.length > 100 || all.reduce((n, t) => n + (t.height ?? 26), 0) > 4096)
      throw Error("Track size limit");
    for (const track of tracks) add(track);
    const diagnostics = tracks.flatMap((track) =>
      projectTrack(model(), c.projection!, track).unmapped.map((u) => track.id + " · " + u.reason),
    );
    report(
      t("Imported ", "已导入 ") +
        tracks.map((track) => track.label).join(", ") +
        (diagnostics.length ? "\n" + [...new Set(diagnostics)].join(", ") : ""),
    );
  }
  const pasted = el("textarea");
  pasted.placeholder = t("Paste TrackSpec JSON or TSV", "粘贴 TrackSpec JSON 或 TSV");
  line(
    annotations,
    file(".json,.tsv", async (f) =>
      install(await loadText(f), f.name.toLowerCase().endsWith(".tsv") ? "tsv" : "json"),
    ),
  );
  const sample = "id\tkind\tcoordinate\tsource\tposition\ttext\nnotes\tmarker\tmatch\texample\t2\tSite A";
  line(annotations, pasted);
  line(
    annotations,
    button(t("Import", "导入"), () => install(pasted.value, /^\s*[\[{]/.test(pasted.value) ? "json" : "tsv")),
    button(t("TSV example", "TSV 示例"), () => {
      pasted.value = sample;
    }),
    button(t("Save tracks", "保存轨道"), () => download("tracks.json", c.externalTracks)),
  );
  annotations.append(manager);
  function manage() {
    manager.replaceChildren();
    const tracks = [...c.externalTracks];
    for (const [i, track] of tracks.entries()) {
      const item = el("section");
      const label = input(track.label),
        height = input(String(track.height ?? 26), "number");
      const visible = input("", "checkbox"),
        exported = input("", "checkbox");
      visible.checked = track.visible !== false;
      exported.checked = track.exportVisible !== false;
      item.append(
        el("strong", "", track.id + " · " + track.binding.coordinate + " · " + track.provenance.source),
      );
      line(
        item,
        field(t("Label", "名称"), label),
        field(t("Height", "高度"), height),
        field(t("Show", "显示"), visible),
        field(t("Export", "导出"), exported),
      );
      const display = choice(["bar", "line", "heatmap"]);
      if (track.data.kind === "scalar") {
        display.value = track.data.display ?? "bar";
        line(item, field(t("Style", "样式"), display));
      }
      const remove = () => c.dispatch({ type: "track.remove", trackId: track.id });
      function move(step: number) {
        const next = i + step;
        if (next < 0 || next >= tracks.length) return;
        tracks.splice(i, 1);
        tracks.splice(next, 0, track);
        for (const entry of tracks) c.dispatch({ type: "track.remove", trackId: entry.id });
        for (const entry of tracks) add(entry);
      }
      line(
        item,
        button(t("Update", "更新"), () => {
          const n = Number(height.value);
          if (!Number.isInteger(n) || n < 8 || n > 256) throw Error("8–256 px");
          const data =
            track.data.kind === "scalar"
              ? { ...track.data, display: display.value as "bar" | "line" | "heatmap" }
              : track.data;
          add({
            ...track,
            label: label.value,
            height: n,
            visible: visible.checked,
            exportVisible: exported.checked,
            data,
          });
        }),
        button("↑", () => move(-1)),
        button("↓", () => move(1)),
        button(t("Remove", "删除"), remove),
      );
      manager.append(item);
    }
  }

  const figure = page(t("Figure", "出图"));
  const mode = choice([t("Visible", "可见范围"), t("Picked sites", "所选位点"), t("Explicit", "指定范围")]);
  const explicit = input(),
    figureTitle = input(),
    font = input(),
    cellW = input("14"),
    cellH = input("18"),
    labelW = input("160");
  const ticks = input("", "checkbox"),
    breaks = input("", "checkbox");
  ticks.checked = breaks.checked = true;
  const dpi = choice(["300", "600", "1200"]),
    theme = choice(["publication-light", "transparent", "dark"]);
  const trackIds = input(),
    widthMm = input();
  line(figure, field(t("Columns", "列"), mode), field(t("Explicit range", "指定范围"), explicit));
  line(figure, field(t("Title", "标题"), figureTitle), field(t("Font family", "字体"), font));
  line(
    figure,
    field(t("Cell width", "单元格宽"), cellW),
    field(t("Cell height", "单元格高"), cellH),
    field(t("Label width", "标签宽"), labelW),
    field("mm", widthMm),
  );
  line(
    figure,
    field(t("Ruler", "标尺"), ticks),
    field(t("Breaks", "断点"), breaks),
    field("DPI", dpi),
    field(t("Theme", "主题"), theme),
  );
  line(figure, field(t("Track IDs, blank for defaults", "轨道 ID，留空使用默认设置"), trackIds));
  const preview = el("img");
  preview.hidden = true;
  let previewUrl = "";
  function spec(): FigureSpec {
    const m = model();
    const picked = ranges([...selected].filter((n) => c.projection!.colToVisible[n] >= 0));
    if (mode.selectedIndex === 1 && !picked.length)
      throw Error(t("Select visible columns first", "请先选择可见列"));
    const columns: FigureSpec["columns"] =
      mode.selectedIndex === 0
        ? undefined
        : {
            mode: "ranges",
            ranges: mode.selectedIndex === 1 ? picked : parseColumnRanges(explicit.value, m.width),
          };
    const tracks = trackIds.value.trim() ? trackIds.value.trim().split(/[\s,]+/) : undefined;
    const allowed = new Set([
      "logo",
      "conservation",
      "coverage",
      "insertion",
      ...m.embeddedTracks.map((t) => t.id),
      ...c.externalTracks.map((t) => t.id),
    ]);
    if (tracks?.some((id) => !allowed.has(id))) throw Error(t("Unknown track", "未知轨道"));
    if (font.value && !/^[\p{L}\d ,_-]+$/u.test(font.value)) throw Error("Invalid font family");
    if ([cellW, cellH, labelW].some((n) => !(Number(n.value) > 0 && Number(n.value) <= 1000)))
      throw Error("1–1000 px");
    const result: FigureSpec = {
      schemaVersion: 1,
      theme: theme.value as FigureSpec["theme"],
      png: { dpi: Number(dpi.value) as 300 | 600 | 1200 },
      layout: {
        title: figureTitle.value,
        fontFamily: font.value || undefined,
        cellWidthPx: Number(cellW.value),
        cellHeightPx: Number(cellH.value),
        labelWidthPx: Number(labelW.value),
        widthMm: widthMm.value ? Number(widthMm.value) : undefined,
        showRuler: ticks.checked,
        showBreakMarkers: breaks.checked,
      },
      ...(columns ? { columns } : {}),
      ...(tracks ? { tracks } : {}),
    };
    validateFigureSpec(result);
    return result;
  }
  function svg() {
    return new Blob([viewer.exportSvg(spec()).svg], { type: "image/svg+xml" });
  }
  line(
    figure,
    button(t("Preview", "预览"), () => {
      const blob = svg();
      URL.revokeObjectURL(previewUrl);
      preview.src = previewUrl = URL.createObjectURL(blob);
      preview.hidden = false;
    }),
    button("SVG", () => download("figure.svg", svg())),
    button("PNG", async () => {
      const options = spec();
      download("figure.png", await viewer.exportPngBlob(options.png!.dpi, options));
    }),
    button("FigureSpec ↓", () => download("figure.json", spec())),
  );
  line(
    figure,
    field(
      t("Restore figure settings", "恢复出图设置"),
      file(".json", async (f) => {
        const data: FigureSpec = JSON.parse(await loadText(f));
        restoreFigure(data);
        spec();
        report("OK");
      }),
    ),
  );
  figure.append(preview);

  function restoreFigure(data: FigureSpec) {
    preview.hidden = true;
    validateFigureSpec(data);
    if (data.theme && !["transparent", "publication-light", "dark"].includes(data.theme))
      throw Error("Invalid theme");
    if (
      data.rows ||
      data.columns?.mode === "all" ||
      data.referenceRowId ||
      data.palette ||
      data.logoHeightMode
    )
      throw Error("Use Studio figure settings only");
    const l = data.layout;
    figureTitle.value = l?.title ?? "";
    font.value = l?.fontFamily ?? "";
    cellW.value = String(l?.cellWidthPx ?? 14);
    cellH.value = String(l?.cellHeightPx ?? 18);
    labelW.value = String(l?.labelWidthPx ?? 160);
    ticks.checked = l?.showRuler !== false;
    breaks.checked = l?.showBreakMarkers !== false;
    widthMm.value = String(l?.widthMm ?? "");
    trackIds.value = data.tracks?.join(",") ?? "";
    theme.value = data.theme ?? "publication-light";
    dpi.value = String(data.png?.dpi ?? 300);
    mode.selectedIndex = data.columns ? 2 : 0;
    explicit.value = data.columns?.ranges?.map(([a, b]) => a + "-" + b).join(",") ?? "";
  }
  const projectPage = page(t("Project", "项目"));
  const inspectorToggle = root.querySelector<HTMLButtonElement>(".sl-toolbar [aria-expanded]");
  const sidebarToggle = root.querySelector<HTMLButtonElement>(".sl-toolbar [data-collapsed]");
  const [quickDpi, quickTheme] = Array.from(root.querySelectorAll<HTMLSelectElement>(".sl-export select"));
  const [quickWidth, quickRows, quickColumns, quickSelection] = Array.from(
    root.querySelectorAll<HTMLInputElement>(".sl-export input"),
  );
  const project = mountSessionManager(projectPage, {
    controller: c,
    locale,
    capture: () => ({
      layout: currentLayout(),
      figure: spec(),
      pickedColumns: [...selected],
      usePicked: mode.selectedIndex === 1,
      sidebarCollapsed: sidebarToggle?.dataset.collapsed === "true",
      quickExport: {
        dpi: quickDpi.value,
        theme: quickTheme.value,
        width: quickWidth.value,
        rows: quickRows.value,
        columns: quickColumns.value,
        selection: quickSelection.checked,
      },
      inspectorCollapsed: inspectorToggle?.getAttribute("aria-expanded") === "false",
    }),
    restored: (settings) => {
      editLayout(settings.layout!);
      if (sidebarToggle && (sidebarToggle.dataset.collapsed === "true") !== settings.sidebarCollapsed)
        sidebarToggle.click();
      const q = settings.quickExport;
      quickDpi.value = q?.dpi ?? "300";
      quickTheme.value = q?.theme ?? "publication-light";
      quickWidth.value = q?.width ?? "";
      quickRows.value = q?.rows ?? "";
      quickColumns.value = q?.columns ?? "";
      quickSelection.checked = q?.selection ?? false;
      format.value = c.model!.source.format;
      block.value = String(c.model!.source.blockIndex ?? 0);
      if (
        inspectorToggle &&
        (inspectorToggle.getAttribute("aria-expanded") === "false") !== settings.inspectorCollapsed
      )
        inspectorToggle.click();
      selected.clear();
      settings.pickedColumns?.forEach((n) => selected.add(n));
      anchor = undefined;
      showPicks(
        selected.size > 0 && JSON.stringify(ranges(selected)) !== JSON.stringify(c.filter.columnRanges),
      );
      restoreFigure(settings.figure!);
      if (settings.usePicked) mode.selectedIndex = 1;
      sync();
    },
  });
  const session = el("details");
  session.append(el("summary", "", t("Alignment and view JSON", "比对文件与视图 JSON")));
  projectPage.append(session);
  const projectTab = tabs.children[pages.indexOf(projectPage)] as HTMLButtonElement;
  const shortcut = button(t("Project", "项目"), () => {
    open.click();
    projectTab.click();
  });
  open.after(shortcut);
  const mainInput = root.querySelector<HTMLInputElement>(".sl-toolbar input[type=file]");
  const accept = mainInput?.accept;
  if (mainInput) mainInput.accept += ",.seqloom";
  function intercept(event: Event) {
    const source =
      event.type === "drop" ? (event as DragEvent).dataTransfer?.files[0] : mainInput?.files?.[0];
    if (!source?.name.toLowerCase().endsWith(".seqloom")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (mainInput) mainInput.value = "";
    if (!dialog.open) open.click();
    projectTab.click();
    void project.load(source);
  }
  mainInput?.addEventListener("change", intercept, true);
  root.addEventListener("drop", intercept, true);
  const format = choice(["auto", "a3m", "fasta", "clustal", "stockholm"]),
    block = input("0", "number");
  line(session, field(t("Format", "格式"), format), field(t("Block (from 0)", "区块（从 0 开始）"), block));
  line(
    session,
    file(".gz,.a3m,.fasta,.afa,.fa,.aln,.sto,.stockholm,.clustal", async (f) => {
      const blockIndex = Number(block.value);
      if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) throw Error("Invalid block");
      report(t("Loading…", "加载中…"));
      const m = await c.load(f, { format: format.value as Format | "auto", blockIndex });
      report(m.diagnostics.map((d) => d.message).join("\n") || "OK");
    }),
    button(t("Cancel load", "取消加载"), () => {
      c.cancelPendingLoad();
      report(t("Cancelled", "已取消"));
    }),
  );
  line(
    session,
    button("ViewState ↓", () => {
      model();
      download("view.json", { ...c.exportState(), pickedColumns: [...selected] });
    }),
    field(
      t("Restore view", "恢复视图"),
      file(".json", async (f) => {
        const state = JSON.parse(await loadText(f));
        const picks = state.pickedColumns ?? [];
        if (!Array.isArray(picks) || picks.some((n) => !Number.isInteger(n) || n < 1 || n > model().width))
          throw Error("Invalid picked columns");
        const result = restoreSession(c, state);
        selected.clear();
        anchor = undefined;
        picks.forEach((n) => selected.add(n));
        showPicks();
        sync();
        report(result.applied.join(", "));
      }),
    ),
  );
  const diagnostic = el("p");
  session.append(diagnostic);
  const layoutPage = page(t("Layout", "布局"));
  const left = find(".sl-sidebar"),
    inspector = find(".sl-inspector");
  const rowSearch = left.querySelector<HTMLInputElement>("input")!;
  const rowSort = left.querySelector<HTMLSelectElement>("select")!;
  for (const value of ["name-desc", "identity-asc", "coverage-asc"]) rowSort.add(new Option(value, value));
  const right = el("div", "sl-side-stack");
  inspector.before(right);
  right.append(inspector);
  const [filters, tracks, exportPanel] = Array.from(left.querySelectorAll("section"));
  const panels = { filters, tracks, export: exportPanel, inspector };
  const names = {
    filters: t("Filters", "筛选"),
    tracks: t("Tracks", "轨道"),
    export: t("Export", "导出"),
    inspector: t("Inspector", "位点详情"),
  };
  let layout = defaultLayout();
  const arrange = el("div");
  const widths = [input("236", "range"), input("280", "range")];
  function applyLayout() {
    const wide = root.dataset.presentation === "studio";
    const active = wide ? layout : defaultLayout();
    for (const tabs of Array.from(root.querySelectorAll(".sl-panel-tabs"))) tabs.remove();
    for (const side of ["left", "right"] as const) {
      const key = active.tabs?.[side];
      if (!key) continue;
      const nav = el("div", "sl-panel-tabs");
      for (const item of active.panels.filter((p) => p.side === side && !p.hidden)) {
        const tab = button(names[item.id], () => {
          layout.tabs![side] = item.id;
          applyLayout();
        });
        tab.setAttribute("aria-pressed", String(item.id === key));
        nav.append(tab);
      }
      (side === "left" ? left : right).prepend(nav);
    }
    left.style.width = wide ? active.widths[0] + "px" : "";
    right.style.width = wide ? active.widths[1] + "px" : "";
    for (const item of active.panels) {
      const node = panels[item.id];
      node.style.display =
        item.hidden || (active.tabs?.[item.side] && active.tabs[item.side] !== item.id) ? "none" : "";
      (item.side === "left" ? left : right).append(node);
      if (item.id === "inspector") node.style.width = wide ? "100%" : "";
    }
    for (const [side, rail] of [
      ["left", left],
      ["right", right],
    ] as const) {
      rail.style.display = active.panels.some((item) => item.side === side && !item.hidden) ? "" : "none";
    }
    refreshSize();
  }
  let resizeFrame = 0;
  function refreshSize() {
    if (!resizeFrame)
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (!c.isDisposed) c.dispatch({ type: "setPresentation", presentation: c.presentation });
      });
  }
  const nameControls = viewer.names ?? mountNameControls(viewer, locale);
  const currentLayout = () => ({ ...layout, nameWidth: nameControls.width });
  function editLayout(next: LayoutState) {
    const restoring = next !== layout;
    layout = readLayout(next);
    if (restoring) nameControls.resize(layout.nameWidth ?? 180);
    widths.forEach((i, j) => (i.value = String(layout.widths[j])));
    arrange.replaceChildren();
    for (const side of ["left", "right"] as const) {
      const enabled = input("", "checkbox");
      enabled.checked = !!layout.tabs?.[side];
      enabled.onchange = () => {
        (layout.tabs ??= {})[side] = enabled.checked
          ? layout.panels.find((p) => p.side === side && !p.hidden)?.id
          : undefined;
        editLayout(layout);
      };
      line(
        arrange,
        field(side === "left" ? t("Left tabs", "左侧标签页") : t("Right tabs", "右侧标签页"), enabled),
      );
    }
    for (const [index, item] of layout.panels.entries()) {
      const side = choice([t("Left", "左侧"), t("Right", "右侧")]);
      side.selectedIndex = item.side === "left" ? 0 : 1;
      side.onchange = () => {
        item.side = side.selectedIndex ? "right" : "left";
        editLayout(layout);
      };
      const visible = input("", "checkbox");
      visible.checked = !item.hidden;
      visible.onchange = () => {
        item.hidden = !visible.checked;
        editLayout(layout);
      };
      const move = (by: number) => {
        const dest = index + by;
        if (dest < 0 || dest >= layout.panels.length) return;
        layout.panels.splice(index, 1);
        layout.panels.splice(dest, 0, item);
        editLayout(layout);
      };
      const row = line(
        arrange,
        field(names[item.id], visible),
        side,
        button("↑", () => move(-1)),
        button("↓", () => move(1)),
      );
      row
        .querySelectorAll("button")
        .forEach((b, n) =>
          b.setAttribute("aria-label", names[item.id] + (n ? t(" down", "下移") : t(" up", "上移"))),
        );
      side.setAttribute("aria-label", names[item.id]);
    }
    applyLayout();
  }
  widths.forEach((i, j) => {
    i.min = "200";
    i.max = "420";
    i.oninput = () => {
      layout.widths[j] = Number(i.value);
      applyLayout();
    };
  });
  layoutPage.append(
    el("p", "", t("Panel docking applies in the wide Studio layout.", "面板停靠设置在宽屏工作台生效。")),
    arrange,
  );
  line(
    layoutPage,
    field(t("Left width", "左栏宽度"), widths[0]),
    field(t("Right width", "右栏宽度"), widths[1]),
  );
  line(
    layoutPage,
    button(t("Reset layout", "重置布局"), () => editLayout(defaultLayout())),
    button("LayoutState ↓", () => download("layout.json", currentLayout())),
    field(
      t("Restore layout", "恢复布局"),
      file(".json", async (f) => editLayout(JSON.parse(await loadText(f)))),
    ),
  );
  const observer = new MutationObserver((records) => {
    if (records.some((r) => r.target === root && r.oldValue !== root.dataset.presentation)) applyLayout();
  });
  observer.observe(root, { attributeFilter: ["data-presentation"], attributeOldValue: true });
  function sync() {
    rowSearch.value = c.filter.nameQuery ?? "";
    rowSort.value = c.sort;
    Array.from(tracks.querySelectorAll("input")).forEach((cb, i) => {
      cb.checked = c.builtInTracks.some((id) => id === ["logo", "conservation", "coverage", "insertion"][i]);
    });
    identity.value = String(c.filter.minIdentity ?? "");
    coverage.value = String(c.filter.minCoverage ?? "");
    pin.checked = !!c.filter.pinReferenceRow;
    ids.value = c.filter.includeRows?.map((i) => c.model?.rows[i]?.id).join(",") ?? "";
    sort.value = c.sort;
    logo.value = c.logoMode;
    diagnostic.textContent = c.model?.diagnostics.map((d) => d.message).join("\n") ?? "";
    manage();
  }
  let frame = 0;
  const off = c.subscribe((event) => {
    if (event.type === "disposed") return dispose();
    if (event.type === "model.ready") {
      selected.clear();
      anchor = undefined;
      showPicks();
      pasted.value = "";
      preview.hidden = true;
      explicit.value = "";
      trackIds.value = "";
      mode.selectedIndex = 0;
      sync();
    }
    if (event.type === "view.changed" && ["state.restore", "sort", "filter"].includes(event.reason)) {
      if (rowSearch.value.trim() !== (c.filter.nameQuery ?? "")) rowSearch.value = c.filter.nameQuery ?? "";
      rowSort.value = c.sort;
      syncQuick();
    }
    if (event.type === "tracks.changed" && dialog.open) manage();
    if (event.type === "view.changed" && selected.size && !frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        highlight();
      });
  });
  editLayout(layout);
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    off();
    observer.disconnect();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(resizeFrame);
    filterObserver.disconnect();
    quick.remove();
    offCommit();
    filterPanel.removeAttribute("data-picked");
    ruler.removeAttribute("title");
    stage.removeEventListener("click", pick);
    ruler.removeEventListener("click", pick);
    URL.revokeObjectURL(previewUrl);
    for (const node of [filters, tracks, exportPanel]) {
      node.style.display = "";
      left.append(node);
    }
    left.querySelector(".sl-panel-tabs")?.remove();
    right.before(inspector);
    right.remove();
    inspector.style.width = inspector.style.display = left.style.width = left.style.display = "";
    mainInput?.removeEventListener("change", intercept, true);
    root.removeEventListener("drop", intercept, true);
    if (mainInput) mainInput.accept = accept!;
    shortcut.remove();
    project.dispose();
    if (!viewer.names) nameControls.dispose();
    dialog.remove();
    style.remove();
    open.remove();
    overlay.remove();
  }
  return { dispose, exportLayout: () => structuredClone(currentLayout()), restoreLayout: editLayout };
}

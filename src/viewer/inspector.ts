import { logoLetterColor, resolveCellColor } from "../core/palettes.ts";
import { projectTrack } from "../core/tracks.ts";
import { mixTileHex } from "../renderer/matrix-canvas.ts";
import type { ViewerController } from "./controller.ts";
import { resolveI18n, type I18nDictionary } from "./i18n.ts";
import { el } from "./elements.ts";

export function inspectorRenderer(inspector: HTMLElement, controller: ViewerController, dict: I18nDictionary, isZh: boolean, resolveTheme: () => string) {
  let offset = 0;
  let previous = controller.selection;
  function renderInspector(): void {
    if (previous !== controller.selection) offset = 0;
    previous = controller.selection;
    inspector.textContent = "";
    const isDark = resolveTheme() === "dark";
    const model = controller.model;
    const proj = controller.projection;
    const snap = controller.inspectSelection(20, offset);

    if (!snap) {
      const sec = el("div", "sl-col sl-card");
      sec.append(el("strong", "sl-stitle", dict.inspector), el("p", "sl-muted", dict.noSelection));
      inspector.append(sec);
      return;
    }

    // 1. Specimen Hero Card
    const specCard = el("div", "sl-col sl-card");
    const spec = el("div", "sl-row sl-spec");
    const swatch = el("div", "sl-row sl-swatch", snap.symbol ?? "–");
    if (model && snap.origRow !== null && snap.column !== null) {
      const cc = resolveCellColor(controller.palette, {
        code: model.codeAt(snap.origRow, snap.column),
        referenceCode: model.codeAt(controller.referenceRow, snap.column),
        columnStats: snap.columnStats ?? undefined,
      });
      if (cc.bg !== "transparent") {
        swatch.style.background = mixTileHex(cc.bg, isDark, false);
      }
    }
    const sInfo = el("div", "sl-col");
    const nameEl = el("strong", "", snap.rowName ?? (snap.column !== null ? `Column ${snap.column}` : "Site"));
    nameEl.style.overflowWrap = "anywhere";
    const coordParts: string[] = [];
    if (snap.column !== null) coordParts.push(`Col ${snap.column}`);
    if (snap.residuePosition !== null) coordParts.push(`Res ${snap.residuePosition}`);
    else if (snap.residueReason) coordParts.push(snap.residueReason);
    if (snap.rowId) coordParts.push(snap.rowId);
    sInfo.append(nameEl);
    if (coordParts.length > 0) sInfo.append(el("span", "sl-muted", coordParts.join(" · ")));
    spec.append(swatch, sInfo);
    specCard.append(spec);
    inspector.append(specCard);

    // 2. Site Annotations Card (pLDDT, Secondary structure, DMS variants with concrete data)
    const mkTag = (text: string, col: string, cls = "sl-tag") => {
      const tag = el("span", cls, text);
      tag.style.background = mixTileHex(col, isDark, false);
      tag.style.color = isDark ? "#f5f5f7" : col;
      return tag;
    };
    const activeTracks = [...(model?.embeddedTracks ?? []), ...controller.externalTracks].filter((t) => t.visible !== false);
    if (model && proj && snap.insertionBoundary !== null && activeTracks.length > 0) {
      const annCard = el("div", "sl-col sl-card");
      annCard.style.gap = "6px";
      annCard.append(el("h3", "sl-stitle", isZh ? "位点注释与变异" : "Annotations"));
      let added = 0;

      for (const t of activeTracks) {
        const pt = projectTrack(model, proj, t);
        if (pt.kind === "scalar") {
          const hit = pt.scalarMatchPoints.find((p) => p.origCol === snap.column);
          if (hit) {
            const row = el("div", "sl-row sl-ann");
            const right = el("strong", "", hit.value.toFixed(1));
            row.append(el("span", "sl-muted", t.label), right);
            annCard.append(row);
            added++;
          }
        } else if (pt.kind === "interval" && snap.column !== null) {
          for (const segment of pt.intervalSegments) {
            if (snap.column < segment.origStartCol || snap.column > segment.origEndCol) continue;
            annCard.append(el("div", "sl-ann", t.label + " · " + (segment.label ?? segment.category)));
            added++;
          }
        } else if (pt.kind === "marker") {
          const here = pt.markerPoints.filter((m) =>
            m.kind === "match" ? m.origCol === snap.column : m.boundary === snap.insertionBoundary,
          );
          if (!here.length) continue;
          const unit = t.provenance?.units ? ` ${t.provenance.units}` : "";

          const head = el("div", "sl-row sl-head");
          head.append(el("span", "sl-muted", t.label), el("span", "sl-muted", `${here.length}/${pt.markerPoints.length}`));
          annCard.append(head);
          for (const m of here) {
            const row = el("div", "sl-row sl-ann");
            const col = m.item.color ?? "#d70015";
            const left = el("strong", "", m.item.label ?? `${m.item.residue ?? ""}${m.item.position}${m.item.alt ?? ""}`);
            const mv = m.item.value;
            const valStr = typeof mv === "number" ? `${mv > 0 ? "+" : ""}${mv.toFixed(1)}${unit}` : mv !== undefined ? `${mv}${unit}` : "hit";
            row.append(left, mkTag(valStr, col, "sl-tag sl-mono"));
            annCard.append(row);
          }
          added++;
        }
      }
      if (added > 0) inspector.append(annCard);
    }

    // 3. Site Statistics & Composition Card
    if (snap.columnStats) {
      const cs = snap.columnStats;
      const statsCard = el("div", "sl-col sl-card");
      statsCard.style.gap = "10px";
      for (const [label, ratio] of [
        [dict.conservation, cs.conservation],
        [dict.coverage, cs.nonGapCoverage],
      ] as const) {
        const mrow = el("div", "sl-col sl-mrow");
        const mhead = el("div", "sl-row sl-mhead");
        const pct = Math.max(0, Math.min(100, ratio * 100));
        mhead.append(el("span", "sl-muted", label), el("strong", "", `${pct.toFixed(1)}%`));
        const bar = el("div", "sl-bar");
        const fill = el("i");
        fill.style.width = `${pct.toFixed(1)}%`;
        bar.append(fill);
        mrow.append(mhead, bar);
        statsCard.append(mrow);
      }

      const sorted = Object.entries(cs.counts)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0 && cs.valid > 0) {
        const cHead = el("div", "sl-row sl-head");
        cHead.append(
          el("span", "sl-stitle", isZh ? "位点组成" : "Composition"),
          el("span", "sl-muted", isZh ? `${cs.valid} 残基` : `${cs.valid} residues`),
        );
        const legend = el("div", "sl-row sl-legend");
        for (const [aa, count] of sorted) {
          const pct = (count / cs.valid) * 100;
          const hue = logoLetterColor(aa, controller.palette);
          const leg = el("span", "sl-row sl-leg");
          const dot = el("i", "sl-dot");
          dot.style.background = hue;
          leg.append(dot, `${aa} ${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`);
          legend.append(leg);
        }
        statsCard.append(cHead, legend);
      }

      statsCard.append(
        el("span", "sl-muted", `${dict.consensus} ${cs.consensus ?? "–"} · ${dict.entropy} ${cs.entropy !== null ? `${cs.entropy.toFixed(2)} bits` : "–"}`),
      );
      inspector.append(statsCard);
    }

    // 4. A3M Insertions Card
    if (snap.insertionStats?.available && snap.insertionStats.affected > 0) {
      const sec = el("div", "sl-col sl-card");
      sec.style.gap = "6px";
      const iHead = el("div", "sl-row sl-head");
      iHead.append(
        el("h3", "sl-stitle", dict.insertions),
        el("span", "sl-muted", `${snap.insertionStats.affected}/${snap.insertionStats.total} (max ${snap.insertionStats.maxLength})`),
      );
      const list = el("div", "sl-col");
      for (const e of snap.insertionEntries) {
        const item = el("div", "sl-row sl-ins");
        const rName = el("span", "", e.rowName);
        rName.style.overflowWrap = "anywhere";
        rName.title = `${e.rowId} (${e.rowName})`;
        item.append(rName, el("code", "", e.sequence));
        list.append(item);
      }
      if (snap.totalInsertionEntries > 20) {
        const nav = el("div", "sl-row sl-head");
        for (const step of [-20, 20]) {
          const button = el("button", "sl-btn", step < 0 ? (isZh ? "上一页" : "Previous") : (isZh ? "下一页" : "Next"));
          button.type = "button";
          button.disabled = offset + step < 0 || offset + step >= snap.totalInsertionEntries;
          button.onclick = () => { offset += step; renderInspector(); };
          nav.append(button);
        }
        list.append(nav);
      }
      sec.append(iHead, list);
      inspector.append(sec);
    }
  }

  return renderInspector;
}

export function mountSiteInspector(host: HTMLElement, { controller, locale }: { controller: ViewerController; locale?: "zh" | "en" }) {
  const root = el("aside", "sl-col sl-inspector");
  const render = inspectorRenderer(root, controller, resolveI18n(locale), locale === "zh", () => controller.theme);
  host.append(root);
  const off = controller.subscribe(event => {
    if (event.type === "disposed") dispose();
    else if (event.type === "selection.changed" || event.type === "tracks.changed" ||
      (event.type === "view.changed" && !["scroll","resize","focus","zoom"].includes(event.reason))) render();
  });
  function dispose() { off(); root.remove(); }
  render();
  return { dispose };
}

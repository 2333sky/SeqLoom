import { buildProjection } from "../core/projection.ts";
import type { ViewerController } from "../viewer/controller.ts";
import type { ViewStateV1 } from "../viewer/types.ts";
import { PALETTES } from "../viewer/axes.ts";
import { readAnnotations } from "./annotations.ts";

export const panelIds = ["filters", "tracks", "export", "inspector"] as const;
type PanelId = (typeof panelIds)[number];
export interface LayoutState {
  schemaVersion: 1;
  viewId: "main";
  widths: [number, number];
  nameWidth?: number;
  tabs?: { left?: PanelId; right?: PanelId };
  panels: { id: PanelId; side: "left" | "right"; hidden: boolean }[];
}
export function defaultLayout(): LayoutState {
  return {
    schemaVersion: 1,
    viewId: "main",
    widths: [236, 280],
    panels: panelIds.map((id) => ({ id, side: id === "inspector" ? "right" : "left", hidden: false })),
  };
}
export function readLayout(value: LayoutState): LayoutState {
  if (
    value?.schemaVersion !== 1 ||
    value.viewId !== "main" ||
    !Array.isArray(value.panels) ||
    !Array.isArray(value.widths) ||
    value.widths.length !== 2 ||
    !value.widths.every((n) => Number.isInteger(n) && n >= 200 && n <= 420)
  )
    throw Error("Invalid LayoutState");
  const layout = defaultLayout();
  if (value.nameWidth !== undefined) {
    if (!Number.isInteger(value.nameWidth) || value.nameWidth < 96 || value.nameWidth > 1200)
      throw Error("Invalid name width");
    layout.nameWidth = value.nameWidth;
  }
  const available = new Set(panelIds);
  const panels: LayoutState["panels"] = [];
  for (const panel of value.panels) {
    if (!available.delete(panel?.id)) continue;
    if (!["left", "right"].includes(panel.side) || typeof panel.hidden !== "boolean")
      throw Error("Invalid panel");
    panels.push({ id: panel.id, side: panel.side, hidden: panel.hidden });
  }
  const result: LayoutState = {
    ...layout,
    widths: [...value.widths],
    panels: [...panels, ...layout.panels.filter((p) => available.has(p.id))],
  };
  for (const side of ["left", "right"] as const) {
    const active = value.tabs?.[side];
    if (!active) continue;
    const eligible = result.panels.filter((p) => p.side === side && !p.hidden);
    if (eligible.length)
      (result.tabs ??= {})[side] = eligible.find((p) => p.id === active)?.id ?? eligible[0].id;
  }
  return result;
}

export function restoreSession(c: ViewerController, state: ViewStateV1) {
  const model = c.model;
  if (
    !model ||
    state?.schemaVersion !== 1 ||
    !state.source ||
    state.source.parsedSha256 !== model.source.parsedSha256 ||
    state.source.parsedIdentityVersion !== model.source.parsedIdentityVersion ||
    state.source.blockIndex !== model.source.blockIndex ||
    state.source.format !== model.source.format ||
    state.source.width !== model.width ||
    state.source.rowCount !== model.rowCount
  )
    throw Error("ViewState identity or version mismatch");
  if (
    !PALETTES.some((p) => p.toLowerCase() === state.palette) ||
    !["auto", "light", "dark"].includes(state.theme) ||
    !["auto", "compact", "embedded", "studio"].includes(state.presentation) ||
    !["occupancy-weighted", "information-only"].includes(state.logoMode) ||
    ![
      "original",
      "name-asc",
      "name-desc",
      "coverage-asc",
      "coverage-desc",
      "identity-asc",
      "identity-desc",
    ].includes(state.sort) ||
    ![state.zoom?.cellWidth, state.zoom?.cellHeight, state.scroll?.x, state.scroll?.y].every(
      Number.isFinite,
    ) ||
    !Array.isArray(state.tracks?.external) ||
    !Array.isArray(state.tracks?.builtInVisible) ||
    state.tracks.builtInVisible.some((id) => !["logo", "coverage", "conservation", "insertion"].includes(id))
  )
    throw Error("Invalid ViewState");
  const f = state.filter;
  if (
    !f ||
    typeof f !== "object" ||
    (f.nameQuery !== undefined && typeof f.nameQuery !== "string") ||
    (f.pinReferenceRow !== undefined && typeof f.pinReferenceRow !== "boolean") ||
    [f.maxGapFraction, f.minCoverage, f.minIdentity].some(
      (v) => v !== undefined && (!Number.isFinite(v) || v < 0 || v > 1),
    )
  )
    throw Error("Invalid filter");
  const referenceRow = state.referenceRowId ? model.findRowById(state.referenceRowId) : null;
  if (referenceRow === null) throw Error("Unknown reference");
  buildProjection(model, { ...f, referenceRow, sort: state.sort });
  if (state.tracks.external.length) readAnnotations(model, JSON.stringify(state.tracks.external), "json");
  const old = c.exportState();
  const result = c.restoreState(state);
  if (result.invalid.length || result.skipped.length) {
    c.restoreState(old);
    throw Error(JSON.stringify(result));
  }
  return result;
}

export function ranges(columns: Iterable<number>) {
  const result: [number, number][] = [];
  for (const col of Array.from(new Set(columns)).sort((a, b) => a - b)) {
    const last = result.at(-1);
    if (last && last[1] + 1 === col) last[1] = col;
    else result.push([col, col]);
  }
  return result;
}

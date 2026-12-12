import { zipSync, unzipSync } from "fflate";
import { sha256Bytes } from "../core/sha256.ts";
import { ViewerController } from "../viewer/controller.ts";
import { originals } from "../viewer/original.ts";
import type { ViewStateV1 } from "../viewer/types.ts";
import { validateFigureSpec, type FigureSpec } from "../export/figure-spec.ts";
import { defaultLayout, readLayout, restoreSession, type LayoutState } from "./state.ts";

export interface ProjectSettings {
  name?: string;
  lightweight?: boolean;
  layout?: LayoutState;
  figure?: FigureSpec;
  pickedColumns?: number[];
  usePicked?: boolean;
  inspectorCollapsed?: boolean;
  sidebarCollapsed?: boolean;
  quickExport?: {
    dpi: string;
    theme: string;
    width: string;
    rows: string;
    columns: string;
    selection: boolean;
  };
}
const MiB = 1024 * 1024;
const archiveLimit = 100 * MiB;
const jsonNames = ["view.json", "annotations.json", "layout.json", "figure.json"];
const allowed =
  /^(manifest\.json|view\.json|annotations\.json|layout\.json|figure\.json|alignment\.(a3m|fasta|clustal|stockholm)(\.gz)?)$/;
const limit = (key: string) =>
  key.startsWith("alignment.") ? 64 * MiB : key === "manifest.json" ? 16384 : 8 * MiB;
function json(data: unknown) {
  return new TextEncoder().encode(
    JSON.stringify(data, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float32Array) : v)),
  );
}
function validateSettings(c: ViewerController, settings: ProjectSettings) {
  const m = c.model!;
  const { pickedColumns: picks = [], name = "SeqLoom" } = settings;
  if (typeof name !== "string" || !name.trim() || name.length > 120 || /[\\/\x00-\x1f]/.test(name))
    throw Error("Invalid project name");
  if (
    !Array.isArray(picks) ||
    picks.length > m.width ||
    new Set(picks).size !== picks.length ||
    picks.some((n) => !Number.isInteger(n) || n < 1 || n > m.width)
  )
    throw Error("Invalid picked columns");
  if (
    [settings.usePicked, settings.inspectorCollapsed, settings.sidebarCollapsed].some(
      (x) => x !== undefined && typeof x !== "boolean",
    )
  )
    throw Error("Invalid project flags");
  const q = settings.quickExport;
  if (
    q !== undefined &&
    (!q ||
      !["300", "600", "1200"].includes(q.dpi) ||
      !["publication-light", "transparent", "dark"].includes(q.theme) ||
      [q.width, q.rows, q.columns].some((v) => typeof v !== "string") ||
      typeof q.selection !== "boolean")
  )
    throw Error("Invalid export controls");
  const fig = settings.figure ?? { schemaVersion: 1 };
  validateFigureSpec(fig);
  const l = fig.layout;
  const tracks = new Set([
    "logo",
    "coverage",
    "conservation",
    "insertion",
    ...m.embeddedTracks.map((t) => t.id),
    ...c.externalTracks.map((t) => t.id),
  ]);
  if (
    fig.rows ||
    fig.referenceRowId ||
    fig.palette ||
    fig.logoHeightMode ||
    (fig.theme !== undefined && !["transparent", "publication-light", "dark"].includes(fig.theme)) ||
    (fig.tracks !== undefined && (!Array.isArray(fig.tracks) || fig.tracks.some((id) => !tracks.has(id)))) ||
    (l?.title !== undefined && typeof l.title !== "string") ||
    (l?.fontFamily !== undefined &&
      (typeof l.fontFamily !== "string" || !/^[\p{L}\d ,_-]+$/u.test(l.fontFamily))) ||
    [l?.showRuler, l?.showBreakMarkers].some((v) => v !== undefined && typeof v !== "boolean") ||
    [l?.cellHeightPx, l?.cellWidthPx, l?.labelWidthPx].some(
      (v) => v !== undefined && !(typeof v === "number" && v > 0 && v <= 1000),
    ) ||
    (fig.columns !== undefined &&
      (fig.columns.mode !== "ranges" ||
        !Array.isArray(fig.columns.ranges) ||
        !fig.columns.ranges.length ||
        fig.columns.ranges.some(
          (r) =>
            !Array.isArray(r) ||
            r.length !== 2 ||
            !r.every(Number.isInteger) ||
            r[0] < 1 ||
            r[0] > r[1] ||
            r[1] > m.width,
        ))) ||
    (settings.usePicked && !picks.some((n) => c.projection!.colToVisible[n] >= 0))
  )
    throw Error("Invalid project figure");
}

export async function saveProject(c: ViewerController, settings: ProjectSettings = {}): Promise<Blob> {
  const m = c.model;
  if (!m || c.isLoading) throw Error("Load an alignment first");
  validateSettings(c, settings);
  const { tracks, ...view } = c.exportState();
  const files: Record<string, Uint8Array> = {
    "view.json": json({
      ...view,
      tracks: { builtInVisible: tracks.builtInVisible },
      pickedColumns: settings.pickedColumns ?? [],
      quickExport: settings.quickExport,
    }),
    "annotations.json": json(tracks.external),
    "layout.json": json({
      ...readLayout(settings.layout ?? defaultLayout()),
      inspectorCollapsed: settings.inspectorCollapsed ?? false,
      sidebarCollapsed: settings.sidebarCollapsed ?? false,
    }),
    "figure.json": json(settings.figure ?? { schemaVersion: 1 }),
  };
  let alignment: string | null = null;
  if (!settings.lightweight) {
    const raw = originals.get(m);
    if (!raw) throw Error("Original unavailable. Use a lightweight project.");
    const blob = typeof raw === "string" ? new Blob([raw]) : raw;
    if (blob.size > 64 * MiB) throw Error("MSA exceeds 64 MiB. Use a lightweight project.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    alignment = "alignment." + m.source.format + (bytes[0] === 31 && bytes[1] === 139 ? ".gz" : "");
    files[alignment] = bytes;
  }
  const hashes: Record<string, string> = {};
  for (const [key, data] of Object.entries(files)) {
    if (data.length > limit(key)) throw Error(key + " exceeds size limit");
    hashes[key] = sha256Bytes(data);
  }
  files["manifest.json"] = json({
    format: "seqloom",
    schemaVersion: 1,
    name: settings.name ?? "SeqLoom",
    createdAt: new Date().toISOString(),
    alignment,
    usePicked: settings.usePicked ?? false,
    hashes,
  });
  return new Blob([zipSync(files, { level: 1 }) as Uint8Array<ArrayBuffer>], { type: "application/zip" });
}

export async function openProject(c: ViewerController, file: Blob, signal?: AbortSignal) {
  const gen = c.generation;
  function check() {
    signal?.throwIfAborted();
    if (c.isDisposed || c.isLoading || gen !== c.generation) throw Error("Alignment changed");
  }
  check();
  if (file.size < 22 || file.size > archiveLimit) throw Error("Invalid project size");
  const bytes = new Uint8Array(await file.arrayBuffer());
  check();
  const seen = new Set<string>();
  const files = unzipSync(bytes, {
    filter: ({ name, size, originalSize, compression }) => {
      if (
        !allowed.test(name) ||
        seen.has(name) ||
        seen.size >= 6 ||
        size > archiveLimit ||
        originalSize > limit(name) ||
        (compression === 0 ? size !== originalSize : compression !== 8)
      )
        throw Error("Invalid project entry");
      seen.add(name);
      return true;
    },
  });
  const read = (key: string) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(files[key]));
  const manifest = read("manifest.json");
  if (manifest.format !== "seqloom" || manifest.schemaVersion !== 1 || typeof manifest.name !== "string")
    throw Error("Unsupported project version");
  const { alignment, name, usePicked } = manifest;
  const full = alignment !== null;
  if (full && (typeof alignment !== "string" || !alignment.startsWith("alignment.")))
    throw Error("Invalid alignment entry");
  if (seen.size !== (full ? 6 : 5)) throw Error("Incomplete project");
  for (const key of [...jsonNames, ...(full ? [alignment] : [])]) {
    if (!seen.has(key) || sha256Bytes(files[key]) !== manifest.hashes?.[key])
      throw Error("Project checksum mismatch: " + key);
  }
  const { pickedColumns, quickExport, ...view } = read("view.json");
  const state: ViewStateV1 = {
    ...view,
    tracks: { builtInVisible: view.tracks.builtInVisible, external: read("annotations.json") },
  };
  if (!Array.isArray(pickedColumns)) throw Error("Invalid project selection");
  const layoutData = read("layout.json");
  const layout = readLayout(layoutData);
  const figure: FigureSpec = read("figure.json");
  const settings = {
    name: name as string,
    lightweight: !full,
    layout,
    figure,
    pickedColumns: pickedColumns as number[],
    usePicked: !!usePicked,
    inspectorCollapsed: !!layoutData.inspectorCollapsed,
    sidebarCollapsed: !!layoutData.sidebarCollapsed,
    quickExport: quickExport as ProjectSettings["quickExport"],
  };
  const stage = new ViewerController();
  const cancel = () => stage.cancelPendingLoad();
  signal?.addEventListener("abort", cancel);
  try {
    const src = state.source!;
    if (full) {
      if (alignment !== "alignment." + src.format && alignment !== "alignment." + src.format + ".gz")
        throw Error("Alignment format mismatch");
      await stage.load(new Blob([files[alignment] as Uint8Array<ArrayBuffer>]), {
        format: src.format,
        blockIndex: src.blockIndex,
      });
    } else {
      if (!c.model || c.model.source.parsedSha256 !== src.parsedSha256)
        throw Error("Lightweight project: load matching alignment first");
      await stage.load(c.model);
    }
    restoreSession(stage, state);
    validateSettings(stage, {
      ...settings,
      usePicked,
      sidebarCollapsed: layoutData.sidebarCollapsed,
      inspectorCollapsed: layoutData.inspectorCollapsed,
    });
    check();
    if (full) {
      const loading = c.load(stage.model!);
      const committed = c.generation;
      await loading;
      if (c.isDisposed || c.generation !== committed || c.model !== stage.model)
        throw Error("Alignment changed");
    }
    c.restoreState(state);
    return settings;
  } finally {
    signal?.removeEventListener("abort", cancel);
    stage.dispose();
  }
}

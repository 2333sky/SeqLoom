import type { AlignmentModel } from "../core/model.ts";
import { validateTrack, type TrackSpec, type TrackBinding } from "../core/tracks.ts";

const fields = new Set(
  "id kind coordinate rowId label units source position value residue alt start end category text color parsedSha256".split(
    " ",
  ),
);
function parseTable(text: string): TrackSpec[] {
  const [head, ...lines] = text
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split(/\r?\n/);
  const keys = head.split("\t");
  if (keys.some((k) => !fields.has(k)) || new Set(keys).size !== keys.length) throw Error("Invalid TSV header");
  const groups = new Map<string, Record<string, string>[]>();
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const cells = line.split("\t");
    if (cells.length > keys.length) throw Error("Unexpected TSV fields on line " + (i + 2));
    const row = Object.fromEntries(keys.map((key, j) => [key, cells[j]?.trim() ?? ""]));
    if (!row.id || !row.source || !row.coordinate || !row.kind)
      throw Error("Missing id, source, coordinate or kind on line " + (i + 2));
    const group = groups.get(row.id) ?? [];
    group.push(row);
    groups.set(row.id, group);
  }
  const number = (s: string) => {
    if (!s || !Number.isFinite(Number(s))) throw Error("Expected number, got " + s);
    return Number(s);
  };
  return Array.from(groups.values(), (rows) => {
    const r = rows[0];
    for (const key of ["kind", "coordinate", "source", "rowId", "label", "units", "parsedSha256"]) {
      if (rows.some((row) => row[key] !== r[key])) throw Error("Conflicting " + key + " in " + r.id);
    }
    const binding: TrackBinding = {
      coordinate: r.coordinate as TrackBinding["coordinate"],
      rowId: r.rowId || undefined,
      ...(r.parsedSha256
        ? { mode: "source-bound", parsedSha256: r.parsedSha256, parsedIdentityVersion: 2 }
        : { mode: "model-local" }),
    };
    const base = {
      schemaVersion: 1 as const,
      id: r.id,
      label: r.label || r.id,
      binding,
      provenance: { source: r.source, units: r.units || undefined },
    };
    if (r.kind === "scalar")
      return {
        ...base,
        data: {
          kind: "scalar",
          points: rows
            .filter((row) => row.value && row.value !== "NA")
            .map((row) => ({
              position: number(row.position),
              value: number(row.value),
              residue: row.residue || undefined,
            })),
        },
      };
    if (r.kind === "interval")
      return {
        ...base,
        data: {
          kind: "interval",
          spans: rows.map((row) => ({
            start: number(row.start),
            end: number(row.end),
            category: row.category,
            label: row.text || undefined,
            color: row.color || undefined,
          })),
        },
      };
    if (r.kind === "marker")
      return {
        ...base,
        data: {
          kind: "marker",
          items: rows.map((row) => ({
            position: number(row.position),
            label: row.text || undefined,
            residue: row.residue || undefined,
            alt: row.alt || undefined,
            value: row.value || undefined,
            color: row.color || undefined,
          })),
        },
      };
    throw Error("Unsupported track kind " + r.kind);
  });
}

/** Check the entire batch before applying any edits to the current alignment. */
export function readAnnotations(
  model: AlignmentModel,
  text: string,
  format: "json" | "tsv",
  existing: readonly TrackSpec[] = [],
) {
  const raw = format === "tsv" ? parseTable(text) : JSON.parse(text);
  const tracks: TrackSpec[] = Array.isArray(raw) ? raw : [raw];
  const ids = new Set([
    "logo",
    "conservation",
    "coverage",
    "insertion",
    ...model.embeddedTracks.map((t) => t.id),
    ...existing.map((t) => t.id),
  ]);
  if (!tracks.length || tracks.length > 100) throw Error("Expected 1–100 tracks");
  if (tracks.reduce((sum, t) => sum + Number(t?.height ?? 26), 0) > 4096) throw Error("Track size limit");
  for (const t of tracks) {
    if (!t?.binding || !t.data || !["scalar", "interval", "marker"].includes(t.data.kind))
      throw Error("Invalid TrackSpec");
    if (ids.has(t.id)) throw Error("Duplicate track ID " + t.id);
    ids.add(t.id);
    if (t.height !== undefined && (!Number.isInteger(t.height) || t.height < 8 || t.height > 256))
      throw Error("Invalid track height");
    if (
      typeof t.provenance?.source !== "string" ||
      [t.visible, t.exportVisible].some((v) => v !== undefined && typeof v !== "boolean")
    )
      throw Error("Invalid track metadata");
    const d = t.data;
    if (d.kind === "scalar" && d.display !== undefined && !["bar", "line", "heatmap"].includes(d.display))
      throw Error("Invalid display");
    const entries = d.kind === "scalar" ? (d.points ?? d.values) : d.kind === "interval" ? d.spans : d.items;
    if (!Array.isArray(entries) || !entries.length) throw Error("Expected annotation data in " + t.id);
    const records = d.kind === "scalar" ? (d.points ?? []) : d.kind === "interval" ? d.spans : d.items;
    for (const entry of records) {
      if (!entry || typeof entry !== "object") throw Error("Invalid annotation record");
      if ("category" in entry && typeof entry.category !== "string") throw Error("Invalid category");
      if ("value" in entry && entry.value !== undefined && !["string", "number"].includes(typeof entry.value))
        throw Error("Invalid value");
      if ("color" in entry && entry.color !== undefined && !/^#[\da-f]{6}$/i.test(String(entry.color)))
        throw Error("Expected #RRGGBB");
      if ("label" in entry && entry.label !== undefined && typeof entry.label !== "string")
        throw Error("Invalid label");
      if ("residue" in entry && entry.residue && t.binding.coordinate === "insertion-boundary")
        throw Error("A boundary cannot verify a residue");
    }
    const check = validateTrack(model, t);
    if (!check.valid || check.warnings.length)
      throw Error(t.id + " — " + (check.errors[0] ?? check.warnings[0]).message);
  }
  return tracks;
}

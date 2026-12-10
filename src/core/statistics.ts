import { Alignment } from "./alignment.ts";

const standard = new Set("ACDEFGHIKLMNPQRSTVWY");
export function columnStatistics(alignment: Alignment, column: number) {
  const counts: Record<string, number> = {};
  let valid = 0, gaps = 0, unknown = 0;
  for (let row = 0; row < alignment.rows.length; row++) {
    const aa = alignment.at(row, column);
    if (aa === "-") gaps++;
    else if (standard.has(aa)) { valid++; counts[aa] = (counts[aa] ?? 0) + 1; }
    else unknown++;
  }
  const total = alignment.rows.length;
  let entropy = 0;
  for (const count of Object.values(counts)) {
    const p = count / valid;
    entropy -= p * Math.log2(p);
  }
  const consensus = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b))[0] ?? null;
  return { counts, valid, gaps, unknown, total, validCoverage: valid / total,
    nonGapCoverage: (total - gaps) / total, entropy: valid ? entropy : null,
    information: valid ? Math.log2(20) - entropy : null, consensus };
}

export function insertionStatistics(alignment: Alignment, boundary: number) {
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > alignment.width)
    throw new RangeError("Invalid insertion boundary");
  let affected = 0, residues = 0, maxLength = 0;
  for (const row of alignment.rows) {
    const insertion = row.insertions.find(x => x.afterMatchColumn === boundary);
    if (!insertion) continue;
    affected++;
    residues += insertion.sequence.length;
    maxLength = Math.max(maxLength, insertion.sequence.length);
  }
  return { affected, frequency: affected / alignment.rows.length,
    meanLength: affected ? residues / affected : null, maxLength };
}

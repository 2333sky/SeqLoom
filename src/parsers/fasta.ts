import { Alignment, type Format, type Insertion } from "../core/alignment.ts";

// Explicit format is mandatory: lowercase FASTA is not evidence of A3M.
export function parseAlignment(text: string, format: Format): Alignment {
  if (format !== "a3m" && format !== "fasta") throw new Error("Unsupported format");
  const records: { id: string; description: string; match: string; insertions: Insertion[] }[] = [];
  let header: string | null = null;
  let chunks: string[] = [];
  function finish() {
    if (header === null) return;
    const id = header.split(/\s+/, 1)[0];
    const raw = chunks.join("");
    if (!raw || !/^[ACDEFGHIKLMNPQRSTVWYBXZJUOacdefghiklmnpqrstvwybxzjuo-]+$/.test(raw))
      throw new Error("Empty or unsupported sequence: " + id);
    const insertions: Insertion[] = [];
    let match = "";
    if (format === "fasta") match = raw.toUpperCase();
    else {
      // Each lowercase run belongs to a boundary, including leading/trailing runs.
      for (const token of raw.match(/[a-z]+|[A-Z-]+/g) ?? []) {
        if (/^[a-z]/.test(token)) insertions.push({ afterMatchColumn: match.length, sequence: token });
        else match += token;
      }
    }
    records.push({ id, description: header, match, insertions });
  }
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (s.startsWith(">")) {
      finish();
      header = s.slice(1).trim();
      if (!header) throw new Error("Empty FASTA header");
      chunks = [];
    } else {
      if (header === null) throw new Error("Sequence before FASTA header");
      chunks.push(s);
    }
  }
  finish();
  return new Alignment(format, records);
}

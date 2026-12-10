export type Format = "a3m" | "fasta";
export type Insertion = Readonly<{ afterMatchColumn: number; sequence: string }>;
export type Row = Readonly<{ id: string; description: string; insertions: readonly Insertion[] }>;
export type LocalPosition =
  | { kind: "match"; column: number }
  | { kind: "insertion"; afterMatchColumn: number; offset: number };

const alphabet = "-ACDEFGHIKLMNPQRSTVWYBXZJUO";
const codes = new Map(Array.from(alphabet, (c, i) => [c, i]));

export class Alignment {
  readonly format: Format;
  readonly rows: readonly Row[];
  readonly width: number;
  #matrix: Uint8Array;

  constructor(format: Format, records: readonly { id: string; description: string; match: string; insertions: Insertion[] }[]) {
    if (!records.length || !records[0].match.length) throw new Error("Empty alignment");
    this.format = format;
    this.width = records[0].match.length;
    if (!Number.isSafeInteger(records.length * this.width)) throw new Error("Alignment too large");
    const seen = new Set<string>();
    this.#matrix = new Uint8Array(records.length * this.width);
    this.rows = Object.freeze(records.map((r, i) => {
      if (!r.id || seen.has(r.id)) throw new Error("Duplicate or empty row ID: " + r.id);
      seen.add(r.id);
      if (r.match.length !== this.width) throw new Error("Unequal match width: " + r.id);
      let previous = -1;
      for (const ins of r.insertions) {
        if (format !== "a3m" || !Number.isInteger(ins.afterMatchColumn) ||
            ins.afterMatchColumn <= previous || ins.afterMatchColumn > this.width ||
            !/^[acdefghiklmnpqrstvwybxzjuo]+$/.test(ins.sequence)) throw new Error("Invalid insertion");
        previous = ins.afterMatchColumn;
      }
      for (let c = 0; c < this.width; c++) {
        const code = codes.get(r.match[c]);
        if (code === undefined) throw new Error("Unsupported residue: " + r.match[c]);
        this.#matrix[i * this.width + c] = code;
      }
      return Object.freeze({ id: r.id, description: r.description,
        insertions: Object.freeze(r.insertions.map(x => Object.freeze({ ...x }))) });
    }));
  }

  #row(row: number): Row {
    if (!Number.isInteger(row) || row < 0 || row >= this.rows.length) throw new RangeError("Invalid row index");
    return this.rows[row];
  }

  at(row: number, column: number): string {
    this.#row(row);
    if (!Number.isInteger(column) || column < 1 || column > this.width) throw new RangeError("Invalid match column");
    return alphabet[this.#matrix[row * this.width + column - 1]];
  }

  // Match columns and biological residues are 1-based; row indices are 0-based.
  columnToResidue(row: number, column: number): number | null {
    const r = this.#row(row);
    if (this.at(row, column) === "-") return null;
    let position = 0;
    for (let c = 1; c <= column; c++) if (this.at(row, c) !== "-") position++;
    for (const ins of r.insertions) {
      if (ins.afterMatchColumn >= column) break;
      position += ins.sequence.length;
    }
    return position;
  }

  residueToLocal(row: number, position: number): LocalPosition | null {
    const r = this.#row(row);
    if (!Number.isInteger(position) || position < 1) throw new RangeError("Invalid residue position");
    let n = 0, k = 0;
    for (let boundary = 0; boundary <= this.width; boundary++) {
      const ins = r.insertions[k];
      if (ins?.afterMatchColumn === boundary) {
        if (position > n && position <= n + ins.sequence.length)
          return { kind: "insertion", afterMatchColumn: boundary, offset: position - n };
        n += ins.sequence.length;
        k++;
      }
      if (boundary < this.width && this.at(row, boundary + 1) !== "-" && ++n === position)
        return { kind: "match", column: boundary + 1 };
    }
    return null;
  }
}

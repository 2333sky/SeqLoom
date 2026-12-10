import { ANYCASE_MATCH_CODE, CODE_GAP, CODE_INVALID } from "../core/alphabet.ts";
import { SeqLoomError } from "../core/errors.ts";
import type { AlignmentModel } from "../core/model.ts";
import type { IntervalSpan, TrackSpec } from "../core/tracks.ts";
import { AlignmentBuilder } from "./builder.ts";
import type { DuplicateNamePolicy, ParseLimits } from "./limits.ts";

const STOCKHOLM_HEADER_RE = /^#\s*STOCKHOLM\s+1\.\d+/;
const GC_LINE_RE = /^#=GC\s+(\S+)\s+(\S+)\s*$/;
const GR_LINE_RE = /^#=GR\s+(\S+)\s+(\S+)\s+(\S+)\s*$/;
const SEQ_LINE_RE = /^(\S+)\s+(\S+)\s*$/;

export interface StockholmParserOptions {
  readonly limits: ParseLimits;
  readonly duplicateNames: DuplicateNamePolicy;
  readonly sha256?: string;
}

const SS_META: Record<string, readonly [string, string]> = {
  H: ["#ef4444", "Helix (H)"],
  G: ["#f97316", "3₁₀-Helix (G)"],
  I: ["#ec4899", "π-Helix (I)"],
  E: ["#3b82f6", "Strand (E)"],
  B: ["#60a5fa", "Bridge (B)"],
  T: ["#10b981", "Turn (T)"],
  S: ["#14b8a6", "Bend (S)"],
};

function extractSecondaryStructureSpans(ssString: string): IntervalSpan[] {
  const spans: IntervalSpan[] = [];
  let runChar = "";
  let runStart = 0;

  const flush = (endPos: number): void => {
    if (!runChar) return;
    const meta = SS_META[runChar];
    spans.push({ start: runStart, end: endPos, category: runChar, label: meta?.[1] ?? runChar, color: meta?.[0] });
    runChar = "";
  };

  for (let i = 0; i < ssString.length; i++) {
    const ch = ssString[i].toUpperCase();
    if (".-_~C ".includes(ch)) {
      flush(i);
      continue;
    }
    if (ch !== runChar) {
      flush(i);
      runChar = ch;
      runStart = i + 1;
    }
  }
  flush(ssString.length);
  return spans;
}

/**
 * Stockholm 1.0 parser preserving interleaved sequences, '.'/'-' gaps,
 * and automatic extraction of #=GC SS_cons and #=GR <seq> SS into interval tracks.
 */
export function parseStockholm(
  text: string,
  options: StockholmParserOptions,
  byteLength?: number,
): AlignmentModel {
  const actualBytes = byteLength ?? new TextEncoder().encode(text).byteLength;
  if (actualBytes > options.limits.maxBytes) {
    throw new SeqLoomError("LIMIT_EXCEEDED", `Input size (${actualBytes} bytes) exceeds maxBytes limit`);
  }

  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let lineIdx = 0;
  while (lineIdx < lines.length && lines[lineIdx].trim() === "") lineIdx++;
  if (lineIdx >= lines.length || !STOCKHOLM_HEADER_RE.test(lines[lineIdx].trim())) {
    throw new SeqLoomError("PARSE_ERROR", "Missing '# STOCKHOLM 1.0' header", { line: lineIdx + 1 });
  }
  lineIdx++;

  const rowOrder: string[] = [];
  const rowMap = new Map<string, number[]>();
  const gcMap = new Map<string, string[]>();
  const grSSMap = new Map<string, string[]>();
  const pushStr = (map: Map<string, string[]>, k: string, v: string): void => {
    let arr = map.get(k);
    if (!arr) map.set(k, (arr = []));
    arr.push(v);
  };

  let sawTerminator = false;
  let extraAlignments = false;

  for (; lineIdx < lines.length; lineIdx++) {
    const trimmed = lines[lineIdx].trim();
    if (!trimmed) continue;

    if (trimmed === "//") {
      sawTerminator = true;
      for (let k = lineIdx + 1; k < lines.length; k++) {
        if (lines[k].trim() !== "") {
          extraAlignments = true;
          break;
        }
      }
      break;
    }

    if (trimmed.startsWith("#")) {
      if (trimmed.startsWith("#=GC")) {
        const m = GC_LINE_RE.exec(trimmed);
        if (m) pushStr(gcMap, m[1], m[2]);
      } else if (trimmed.startsWith("#=GR")) {
        const m = GR_LINE_RE.exec(trimmed);
        if (m && m[2] === "SS") pushStr(grSSMap, m[1], m[3]);
      }
      continue;
    }

    const m = SEQ_LINE_RE.exec(trimmed);
    if (!m) throw new SeqLoomError("PARSE_ERROR", `Malformed Stockholm line ${lineIdx + 1}`, { line: lineIdx + 1 });
    const [, seqName, seqChunk] = m;
    let codes = rowMap.get(seqName);
    if (!codes) {
      rowMap.set(seqName, (codes = []));
      rowOrder.push(seqName);
    }

    for (let i = 0; i < seqChunk.length; i++) {
      const ch = seqChunk.charCodeAt(i);
      if (ch === 46 || ch === 45) {
        codes.push(CODE_GAP);
        continue;
      }
      const code = ch < 128 ? ANYCASE_MATCH_CODE[ch] : CODE_INVALID;
      if (code === CODE_INVALID) {
        throw new SeqLoomError("PARSE_ERROR", `Unsupported residue '${seqChunk[i]}' in '${seqName}' at line ${lineIdx + 1}`, { line: lineIdx + 1, name: seqName, char: seqChunk[i] });
      }
      codes.push(code);
    }
  }

  if (!sawTerminator) throw new SeqLoomError("PARSE_ERROR", "Missing '//' terminator");
  if (rowOrder.length === 0) throw new SeqLoomError("PARSE_ERROR", "Stockholm contains no sequences");

  const builder = new AlignmentBuilder("stockholm", options.limits, options.duplicateNames);
  builder.setSourceInfo({ byteLength: actualBytes, sha256: options.sha256 });

  for (const name of rowOrder) builder.addRow(name, name, Uint8Array.from(rowMap.get(name)!));

  if (extraAlignments) {
    builder.addDiagnostic({
      level: "warning",
      code: "STOCKHOLM_MULTI_ALIGNMENT",
      message: "Multiple Stockholm alignments; parsed first",
    });
  }

  const width = builder.width;
  const ssConsParts = gcMap.get("SS_cons");
  if (ssConsParts) {
    const ssCons = ssConsParts.join("");
    if (ssCons.length === width) {
      builder.addEmbeddedTrack({
        schemaVersion: 1,
        id: "stockholm:SS_cons",
        label: "SS_cons (Stockholm)",
        binding: { coordinate: "match" },
        provenance: { source: "stockholm", method: "#=GC SS_cons" },
        data: { kind: "interval", spans: extractSecondaryStructureSpans(ssCons) },
        visible: true,
        exportVisible: true,
      });
    } else {
      builder.addDiagnostic({
        level: "warning",
        code: "STOCKHOLM_SS_CONS_WIDTH_MISMATCH",
        message: `Ignored SS_cons length ${ssCons.length} != ${width}`,
      });
    }
  }

  // Convert #=GR <seq> SS to built-in row-bound interval tracks
  for (let i = 0; i < rowOrder.length; i++) {
    const seqName = rowOrder[i];
    const parts = grSSMap.get(seqName);
    if (!parts) continue;
    const grSS = parts.join("");
    if (grSS.length === width) {
      builder.addEmbeddedTrack({
        schemaVersion: 1,
        id: `stockholm:GR:SS:r${i}`,
        label: `SS (${seqName})`,
        binding: { coordinate: "match", rowId: `r${i}` },
        provenance: { source: "stockholm", method: "#=GR SS" },
        data: { kind: "interval", spans: extractSecondaryStructureSpans(grSS) },
        visible: false,
        exportVisible: false,
      });
    }
  }

  return builder.finish();
}

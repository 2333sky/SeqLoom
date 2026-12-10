/**
 * SeqLoom protein alphabet encoding (v0.3 spec §3.1):
 *   0       : '-' (match gap)
 *   1..20   : 20 standard amino acids (ACDEFGHIKLMNPQRSTVWY)
 *   21..26  : non-standard / ambiguous residues (U, O, B, Z, J, X) -> occupy biological residue positions
 *   27      : '*' (stop codon) -> excluded from biological residue positions & valid AA
 *   255     : invalid / unrecognized symbol
 */

export const CODE_GAP = 0;
export const CODE_STANDARD_MIN = 1;
export const CODE_STANDARD_MAX = 20;
export const CODE_NONSTANDARD_MIN = 21;
export const CODE_NONSTANDARD_MAX = 26;
export const CODE_STOP = 27;
export const CODE_INVALID = 255;

export const ALPHABET_CHARS = "-ACDEFGHIKLMNPQRSTVWYUOBZJX*";
export const STANDARD_AA_CHARS = "ACDEFGHIKLMNPQRSTVWY";
export const LOG2_20 = Math.log2(20);

/** Fast ASCII -> uppercase match code lookup table (128 bytes). */
export const UPPER_MATCH_CODE = new Uint8Array(128).fill(CODE_INVALID);
/** Fast ASCII -> case-insensitive match code lookup table (for aligned FASTA / Clustal / Stockholm). */
export const ANYCASE_MATCH_CODE = new Uint8Array(128).fill(CODE_INVALID);
/** Fast ASCII -> valid lowercase A3M insertion residue flag (1 = valid, 0 = invalid). */
export const LOWER_INSERTION_VALID = new Uint8Array(128);

for (let i = 0; i < ALPHABET_CHARS.length; i++) {
  const ch = ALPHABET_CHARS.charCodeAt(i);
  UPPER_MATCH_CODE[ch] = i;
  ANYCASE_MATCH_CODE[ch] = i;
  if (ch >= 65 && ch <= 90) {
    const lower = ch + 32;
    ANYCASE_MATCH_CODE[lower] = i;
    LOWER_INSERTION_VALID[lower] = 1;
  }
}

export function codeToChar(code: number): string {
  return ALPHABET_CHARS[code] ?? "?";
}

export function isGapCode(code: number): boolean {
  return code === CODE_GAP;
}

export function isStandardCode(code: number): boolean {
  return code >= CODE_STANDARD_MIN && code <= CODE_STANDARD_MAX;
}

export function isNonStandardCode(code: number): boolean {
  return code >= CODE_NONSTANDARD_MIN && code <= CODE_NONSTANDARD_MAX;
}

export function isStopCode(code: number): boolean {
  return code === CODE_STOP;
}

/** True for any biological residue that advances residuePosition (standard 20 AA + U/O/B/Z/J/X). */
export function isResidueCode(code: number): boolean {
  return code >= CODE_STANDARD_MIN && code <= CODE_NONSTANDARD_MAX;
}

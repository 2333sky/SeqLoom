"""Regenerate protein-alignment reference hashes with Biopython 1.86.

Optional developer tool, not a runtime dependency. Run from the repository root
with `python -m pip install biopython==1.86` in an isolated environment.
"""
import hashlib
import json
from collections import Counter
from pathlib import Path

from Bio import AlignIO, __version__

if __version__ != "1.86":
    raise SystemExit(f"Expected Biopython 1.86, found {__version__}")

root = Path(__file__).resolve().parent.parent
inputs = [
    ("tests/fixtures/hmmer/globins4.sto", "stockholm"),
    ("tests/fixtures/biopython/protein.aln", "clustal"),
]
globins = AlignIO.read(root / inputs[0][0], inputs[0][1])
AlignIO.write(globins, root / "tests/fixtures/hmmer/globins4.clustal", "clustal")
inputs.append(("tests/fixtures/hmmer/globins4.clustal", "clustal"))
inputs.append(("tests/fixtures/biopython/pfam2.seed.txt", "stockholm"))


def digest(text):
    return hashlib.sha256(text.encode("ascii")).hexdigest()


results = []
for path, fmt in inputs:
    alignment = AlignIO.read(root / path, fmt)
    sample_columns = tuple(dict.fromkeys(
        col for col in (1, 10, 50, 100, alignment.get_alignment_length())
        if col <= alignment.get_alignment_length()
    ))
    rows = []
    for record in alignment:
        aligned = str(record.seq).upper().replace(".", "-")
        residues = aligned.replace("-", "").replace("*", "")
        coordinates = []
        for col in sample_columns:
            prefix = aligned[:col]
            coordinates.append({
                "column": col,
                "symbol": aligned[col - 1],
                "residue": None if aligned[col - 1] in "-*" else len(prefix.replace("-", "").replace("*", "")),
            })
        row = {
            "id": record.id,
            "alignedSha256": digest(aligned),
            "sequenceSha256": digest(residues),
            "residueLength": len(residues),
            "coordinates": coordinates,
        }
        if "secondary_structure" in record.letter_annotations:
            row["secondaryStructure"] = record.letter_annotations["secondary_structure"]
        rows.append(row)
    columns = []
    for col in sample_columns:
        values = Counter(str(record.seq)[col - 1].upper().replace(".", "-") for record in alignment)
        columns.append({"column": col, "symbols": dict(sorted(values.items()))})
    result = {
        "path": path,
        "format": fmt,
        "sourceSha256": hashlib.sha256((root / path).read_bytes()).hexdigest(),
        "rowCount": len(alignment),
        "width": alignment.get_alignment_length(),
        "rows": rows,
        "columns": columns,
    }
    if "secondary_structure" in alignment.column_annotations:
        result["secondaryStructureConsensus"] = alignment.column_annotations["secondary_structure"]
    results.append(result)

(root / "tests/fixtures/reference-biopython-1.86.json").write_text(
    json.dumps({"generator": "Biopython AlignIO 1.86", "fixtures": results}, indent=2) + "\n",
    encoding="utf-8",
)

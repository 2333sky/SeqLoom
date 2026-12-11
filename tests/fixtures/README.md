# Real protein-alignment fixtures

These files are used for interoperability and regression checks, not as claims that the annotations in the tests are experimental measurements.

- `hmmer/globins4.sto`: HMMER tutorial globin alignment, copied byte-for-byte from [EddyRivasLab/hmmer at `9acd8b6`](https://github.com/EddyRivasLab/hmmer/blob/9acd8b6758a0ca5d21db6d167e0277484341929b/tutorial/globins4.sto); Git blob `aa488d86ca74cf1adce1deb1248a053b54514855`. The upstream BSD-3-Clause notices are retained in `hmmer/LICENSE`.
- `biopython/protein.aln`: Biopython's Clustal protein alignment test data, copied byte-for-byte from [biopython/biopython at `73934d2`](https://github.com/biopython/biopython/blob/73934d26893fa904211b250049b23e81818c0343/Tests/Clustalw/protein.aln); Git blob `a4408753c4fbc94e740d4096b0317f1b858041bc`. The upstream Biopython License Agreement is retained in `biopython/LICENSE.rst`.
- `hmmer/globins4.clustal` is a lossless Clustal conversion of `globins4.sto` produced by Biopython AlignIO 1.86. `reference-biopython-1.86.json` records independent per-row alignment and ungapped-sequence hashes, coordinate samples, column counts and source hashes for all three files. Regenerate both derived files with `scripts/generate-fixture-reference.py` in an isolated Python environment with Biopython 1.86 installed.

The globin column 10 independently gives H, V, V, P: entropy `-(2 × 0.25 log2 0.25 + 0.5 log2 0.5) = 1.5 bits`. Added DSSP-like, pLDDT-like and text tracks in the test are synthetic fixtures solely for exercising annotation projection and export.

# SeqLoom

A high-performance, extensible multiple sequence alignment visualization toolkit for scientific analysis and publication-quality figures.

SeqLoom evolves from Pi-MSA Studio as an independent engine, viewer SDK and standalone Studio. Pi-Science integrates through an external adapter.

## Status

Early foundation (not a release). This branch implements a synchronous protein A3M/aligned FASTA parser, compact matrix, local residue/match coordinates, and column/insertion statistics. No production rendering or performance claim.

## Development

Node 22.13+.

```sh
npm install
npm run typecheck
npm test
```

Explicit formats are required. Columns and biological residue positions are 1-based, row indices 0-based. See [design baseline](docs/DESIGN.md) for the architecture and limitations.

License and legacy source migration review are pending; package publishing is disabled.

import { mountStudioTools } from "../../src/studio/tools.ts";
import type { TrackSpec } from "../../src/core/tracks.ts";
import { createViewer } from "../../src/viewer/dom-viewer.ts";
import { registerSeqLoomViewer } from "../../src/viewer/web-component.ts";

registerSeqLoomViewer();

// Built-in synthetic ColabFold-style A3M demo with insertions + pLDDT + DSSP + DMS multi-mutations
const DEMO_A3M = `#28\t1
>Query_Kinase_Catalytic_Loop Synthetic demo protein (28 match cols)
MKLVIDFGLAKSFGSPNRAYTHQVVTRW
>UniRef100_A0A1_homolog1
MKLVIDFGLAKggSFGSPNRAYTHQVVTRW
>UniRef100_A0A2_homolog2
MKLVIDFGLAKqqqSFGSPNRAYTHQVVTRW
>UniRef100_B2C3_homolog3
MKLVVDFGLAR--GSPNRAYTHQVVTRW
>UniRef100_C4D5_homolog4
MKLVIDFGLAKSFGSPNKAYTHQVVTRW
>UniRef100_D6E7_distant
IKLVIDFGLARaaTYGSPNRTYTHEVVTLW
>UniRef100_E8F9_gappy
--LVIDFGLAKSFG---RAYTHQVV---
>UniRef100_F0G1_mutant
MKLVIDFGLAKSFGSPNRAYTHQVVTRW
`;

const DEMO_TRACKS: TrackSpec[] = [
  {
    schemaVersion: 1,
    id: "demo:plddt",
    label: "pLDDT",
    binding: { coordinate: "match" },
    provenance: { source: "synthetic-demo", units: "0-100" },
    data: {
      kind: "scalar",
      values: [
        82, 88, 91, 94, 96, 98, 98, 97, 96, 95, 92, 85, 84, 88,
        90, 91, 93, 95, 96, 97, 96, 94, 93, 91, 89, 86, 84, 80,
      ],
      domain: [70, 100],
      display: "line",
    },
    height: 32,
  },
  {
    schemaVersion: 1,
    id: "demo:dssp",
    label: "Secondary structure",
    binding: { coordinate: "match" },
    provenance: { source: "synthetic-demo", method: "DSSP" },
    data: {
      kind: "interval",
      spans: [
        { start: 2, end: 5, category: "E", label: "β1", color: "#007aff" },
        { start: 7, end: 11, category: "T", label: "DFG", color: "#248a3d" },
        { start: 18, end: 27, category: "H", label: "α-Helix", color: "#d70015" },
      ],
    },
    height: 24,
  },
  {
    schemaVersion: 1,
    id: "demo:dms",
    label: "DMS variants",
    binding: { coordinate: "residue", rowId: "r0" },
    provenance: { source: "synthetic-demo", units: "ΔΔG" },
    data: {
      kind: "marker",
      items: [
        { position: 6, residue: "D", alt: "N", value: -3.2, label: "D6N", color: "#d70015" },
        { position: 6, residue: "D", alt: "A", value: -2.9, label: "D6A", color: "#d97706" },
        { position: 11, residue: "K", alt: "A", value: -3.6, label: "K11A", color: "#d70015" },
        { position: 11, residue: "K", alt: "R", value: -1.4, label: "K11R", color: "#d97706" },
        { position: 20, residue: "Y", alt: "F", value: -0.4, label: "Y20F", color: "#007aff" },
      ],
    },
    height: 26,
  },
];

const mountEl = document.getElementById("seqloom-studio-root");
if (mountEl) {
  const viewer = createViewer(mountEl, {
    source: DEMO_A3M,
    format: "a3m",
    presentation: "auto",
    theme: "light",
    palette: "clustal",
    locale: navigator.language?.startsWith("zh") ? "zh" : "en",
    tracks: DEMO_TRACKS,
  });

  mountStudioTools(viewer, navigator.language?.startsWith("zh") ? "zh" : "en");

  // Expose on window for debugging/automated browser verification
  (window as unknown as { __seqloomStudio?: typeof viewer }).__seqloomStudio = viewer;
}

import { mountColumnRuler, mountTracks } from "../src/viewer/workbench.ts";
import { parseAlignment } from "../src/index.ts";
import { ViewerController } from "../src/viewer/headless.ts";
import { mountColumnFilter } from "../src/viewer/components.ts";
import { mountAlignmentMatrix } from "../src/viewer/matrix.ts";

// One immutable model, two viewport owners. Only synthetic display data.
const text = Array.from({ length: 8 }, (_, row) => {
  const cells = Array.from({ length: 36 }, (_, col) =>
    (row + col * 2) % 13 === 0 ? "-" : "ACDEFGHIKLMNPQRSTVWY"[(col + (row % 3 === 0 ? row : 0)) % 20]);
  return `>row${row + 1}\n${cells.join("")}`;
}).join("\n");
const model = parseAlignment(text, { format: "fasta" });

async function mount(panel: HTMLElement, filtered: boolean) {
  const controller = new ViewerController({ palette: filtered ? "zappo" : "clustal" });
  const filter = mountColumnFilter(panel.querySelector<HTMLElement>(".filters")!, { controller, locale: "zh" });
  const matrix = mountAlignmentMatrix(panel.querySelector<HTMLElement>(".matrix")!, {
    controller, ariaLabel: filtered ? "下方比对矩阵" : "上方比对矩阵",
  });
  const ruler = mountColumnRuler(panel.querySelector<HTMLElement>(".ruler")!, {controller});
  const tracks = mountTracks(panel.querySelector<HTMLElement>(".tracks")!, {controller, trackIds:["logo"]});
  await controller.load(model);
  if (filtered) controller.dispatch({ type: "setFilter", filter: { columnRanges: [[2, 8], [13, 18], [24, 29]] } });
  const status = panel.querySelector<HTMLElement>(".status")!;
  const unsubscribe = controller.subscribe(event => {
    if (event.type !== "selection.changed") return;
    const target = controller.selection;
    status.textContent = target?.kind === "cell"
      ? `第 ${target.origRow + 1} 行 · 原始第 ${target.column} 列 · ${model.at(target.origRow, target.column)}`
      : "点击单元格查看原始列号";
  });
  return () => {
    unsubscribe();
    tracks.dispose();
    ruler.dispose();
    matrix.dispose();
    filter.dispose();
    controller.dispose();
  };
}

Promise.all(Array.from(document.querySelectorAll<HTMLElement>("section"), (panel, i) => mount(panel, i === 1)))
  .then(cleanups => window.addEventListener("pagehide", event => {
    if (!event.persisted) cleanups.forEach(cleanup => cleanup());
  }));

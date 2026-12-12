# Pi-Science 接入 SeqLoom

按 Scientific Viewer Platform / Scientific Workbench PRD 的 FR-05、FR-06、P3 和 AC-04 核对。结论为可接入，尚未完成整个平台验收。建议 Pi-Science 只注册 `science.msa`，将 MSA 功能交给 SeqLoom。

## 最小接入

[可编译的适配示例](../examples/pi-science.ts)使用动态导入。独立安装测试会对这个示例执行 TypeScript 检查。包目前为私有开发包。在 SeqLoom 根目录执行 `npm pack`，把生成的 `seqloom-0.1.0.tgz` 作为 Pi-Science 的本地依赖安装。不要依赖未发布的公共 npm 名称。

```ts
const { mountMsa } = await import("seqloom/host");
const panel = mountMsa(container, {
  format: "a3m",
  source: signal => context.data.readArrayBuffer(ref, { signal }),
  signal: context.signal,
  reportStatus: status => context.reportStatus(status),
  theme: "dark",
  locale: "zh",
});
await panel.ready;
```

容器需有实际宽高。注册为 `canvas2d`，在预览、工作台或聊天中按需加载。默认使用嵌入布局。窄屏传入 `presentation: "compact"`。宽屏需要完整左右栏时传入 `presentation: "studio"`。传入 `themeTokens`、`i18n` 和 `locale` 对接宿主样式和文案。用 `panel.dispatch` 切换主题、参考行、筛选和注释。用 `panel.exportSvg()` 和 `panel.exportPngBlob()` 出图。

直接使用 ESM 时保持安装包内 Worker 的相对路径。使用应用打包器时把 `seqloom/worker/entry` 打包成独立模块，传入 `worker: () => new Worker(workerUrl, { type: "module" })`。由组件释放工厂创建的 Worker。宿主传入已有 Worker 时，宿主负责释放它。按部署环境核对 CSP 的 worker-src 和实际 Worker 启动状态 `panel.controller.workerActive`。

布局切换时保留同一个容器。组件自动观察尺寸。需要卸载时先保存 `panel.snapshot()`，再调用 `panel.dispose()`。宿主取消信号也会释放实例。恢复时将快照传入 `ephemeralState`。快照含外部注释，属于运行时数据。不要每次滚动都写数据库，也不要直接塞进 256 KiB 的工作台配置。

高级工作台按需加载。使用 `const { mountStudioTools } = await import("seqloom/studio")`，再调用 `mountStudioTools(panel, "zh")`。只在允许本地文件导入的界面启用。保存完整项目需要原始 Blob 或 File，单独的字节数组只支持保存轻量项目。原有 `createViewer` 用户可单独从 `seqloom/workbench` 导入 `mountNameControls(viewer, "zh")`。Studio、`mountMsa` 和独立的 `mountSequenceList` 已包含宽度和复制交互。

## 联动契约

通过示例的 `binding` 传入参考行 ID、区块编号、原文件 SHA-256 和参考序列 SHA-256。摘要用小写十六进制。参考序列按模型的 `protein-ungapped@1` 约定计算。用 `model.getRowSequenceIdentity(row).sha256` 读取。原文件摘要和参考序列摘要用途不同。不要互换。

- Pi-Science 负责对同一联动组和同一参考序列分发事件。SeqLoom 只处理 `bio.seq.ref@1`。PRD 没有规定键的具体结构，本适配器约定 `keys` 存放从 1 开始的整数参考位置。若平台使用对象键，在平台边界转换即可。
- 用户在任意行点击时，SeqLoom 将原始匹配列映射到绑定的参考行。参考行的 A3M 小写插入占用残基位置。表格或结构视图传来的参考位置反向映射到匹配列。`focus` 居中，`select` 高亮，`clear` 清除。程序设置不会再次广播。
- `reportMapping` 返回 `mapped`、`partial`、`unmapped`、`ambiguous` 或 `stale`。缺口、终止符、仅插入位置、隐藏列会返回原因。一个可用位置和若干不可用位置返回 `partial`。多个不同目标列返回 `ambiguous` 和候选列，不自动选择。原文件、区块、参考序列或活动参考行不符会停止联动。宿主负责监听磁盘或制品版本变化，并重新加载文件。
- Mol* 的链、作者编号、插入码和缺失残基由结构映射表解析。表格行键由表格适配器解析。SeqLoom 不会把 PDB 编号当成参考序列位置。

## 需求核对

| 需求 | 当前结果 |
| --- | --- |
| A3M、等长 FASTA、Clustal、Stockholm | 已支持。显式 A3M 和 FASTA 支持流式读取。自动识别、Clustal 和 Stockholm 有界缓冲。宿主用自己的格式注册表处理普通 FASTA 与比对 FASTA 的区分 |
| 三个同步区域 | 支持缩放、滚动、匹配列标尺、保守性、Logo 和注释。宿主入口增加参考位置、覆盖度条、插入计数和详情。物种仅读取显式 OS= 字段，缺失时留空。过密的计数标签在放大后查看 |
| 总览与配色 | 小地图显示采样的比对和视口。宿主支持 Shift 拖动框选横向范围。小地图不提供精确的逐格深度统计。Identity 强调相对参考行的差异。Nucleotide 提供碱基配色，统计仍使用现有蛋白质规则 |
| 身份和生命周期 | 安装包浏览器测试覆盖实际 Worker、双向定位、插入详情、恢复、取消和卸载。单元测试覆盖换源、区块错误、缺口、插入和防回传 |
| 体积 | Node.js 24.22.3 下 gzip 测得核心组合包 31.93 KiB，Renderer 12.51 KiB，Viewer 49.81 KiB，完整宿主入口 55.5 KiB。Worker 单独为 13.63 KiB。完整宿主入口超过 PRD 的 35 KiB。应用应按需加载，仍需单独审查该预算 |
| 集成验收 | 未在 Pi-Science 中完成真实 Mol*、表格与 MSA 的三方验收。仍需在宿主验证跨视图延迟小于 50 ms、Astryx 主题、全部文案、初始包、应用缓存和持久化限制 |

## 2026-12-13 宿主实测

Apple M4，16384 MiB，Darwin 24.6.0。主视图使用 `mountMsa`。第二个独立 Viewer 同时加载。每组滚动和缩放约 10 秒。浏览器实测包含 Worker 和画面像素检查，也用仅读取器接口验证了 PR #11 的兼容路径。

| 环境 | 5000 × 2000 平均 FPS | 10000 × 2000 平均 FPS | 10000 × 2000 选中至下一帧 P95 |
| --- | ---: | ---: | ---: |
| [Chrome](benchmarks/2026-12-13-host-chrome.json) | 58.1 | 60 | 14.2 ms |
| [Safari](benchmarks/2026-12-13-host-safari.json) | 60 | 60 | 17 ms |
| [WKWebView](benchmarks/2026-12-13-host-wk.json) | 60 | 59.9 | 16 ms |

三组结果均达到 50 FPS 和 55 FPS 的阶段门槛。单次测量无法保证恒定 60 FPS。P95 表示 95% 的样本不超过该数值。选中至下一帧只测组件内部，不含跨视图通信、结构定位或表格渲染。

```sh
node benchmarks/browser-bench.mjs --host
node benchmarks/browser-bench.mjs --host --local-safari
node benchmarks/browser-bench.mjs --host --wkwebview
```

# SeqLoom · 通用科学序列可视化内核、SDK 与 Studio

**独立项目产品需求与技术架构设计（PRD / Architecture / Engineering Spec）**  
**版本：v0.3 · 2026-12-10**  
**仓库：** https://github.com/2333sky/SeqLoom  
**许可证：** MIT  
**状态：** 架构已冻结；M1 内核、导出与无状态 CLI 正在实施。  
**替代：** `SeqLoom-Design-v0.2.md`（v0.2 草案）与 `msa-project-design.md`（v0.1 草案）。  
**适用对象：** SeqLoom 维护者、科研前端/桌面应用开发者、生信分析与自动化管线使用者、AI Agent 集成开发者。

---

## 0. Executive Summary / 核心决策

> **SeqLoom** — A host-agnostic, high-performance, and scientifically rigorous sequence alignment engine, embeddable viewer SDK, and standalone Studio for analysis and publication-quality figures.

SeqLoom 是独立的科学序列可视化基础设施，首期聚焦预计算蛋白质多序列比对（MSA）。独立 Studio、网页/桌面嵌入、Python/Shell 自动化管线和 AI Agent 均复用同一**纯计算内核**与**科学语义**，不做重型控制面，不绑定任何宿主平台。

| 维度 | v0.3 核心方案 |
| --- | --- |
| 许可证与包名 | **MIT**；单仓库单 npm 包，首选无作用域 `seqloom`（当前 npm 可用），若按个人命名空间发布则为 `@2333sky/seqloom` |
| 宿主关系 | Pi-Science、Jupyter、普通网页、CLI、MCP Agent 均为平等消费者；核心零宿主依赖 |
| 架构分层 | **三层核心 + 薄适配**：`core`（纯 TS 零依赖）→ `viewer`（Canvas2D + Controller）→ 薄适配（无状态 CLI / 标准 MCP / 宿主桥） |
| 内存与解析 | 单遍 **Row-Slab `Uint8Array`** 矩阵 + **CSR 扁平 TypedArray `InsertionStore`**；原生支持 `.gz` 流与 Worker 零拷贝 `Transferable` |
| 科学正确性 | 明确区分 `matchColumn` / `residuePosition` / `insertion boundary`；支持 ColabFold A3M 头与 `\0`；Logo 默认占有率加权；拒绝按整数猜测跨文件映射 |
| 渲染与着色 | Canvas2D 分层渲染：正常缩放用**单色 Alpha Glyph Atlas** 兼容任意动态/列相关色盘；低缩放切 **`ImageData` 像素缓冲**；选区走独立 Overlay |
| 出版级导出 | 纯函数 `FigureSpec@1 -> SVG`（浏览器/Node 零 DOM 产出一致）；Sequence Logo 采用**预置矢量 `<path>`** 消除字体跨端变形；Node PNG 采用可选 `@resvg/resvg-js` 并写入 `pHYs` DPI |
| 通用接口 | **无状态 CLI（`--json`）** 覆盖 90% 自动化与跨语言场景；交互式 Agent 用**标准 MCP（JSON-RPC 2.0）+ 服务端只读 LRU 缓存**；实时 UI 用轻量 `ViewerController` |
| 发布策略 | 单仓库单包 + 子路径出口，严格隔离 Browser 与 Node 代码，独立版本、测试与发布门禁 |

### v0.2 → v0.3 关键收敛说明

| 变更点 | v0.2 方案 | v0.3 收敛方案与理由 |
| --- | --- | --- |
| 协议与控制面 | 自研 `protocolVersion: 1` 有状态 RPC、多 Session、`expectedRevision` 乐观锁、`requestId` 去重表、`serve --stdio` | **大幅瘦身**：无头批处理走无状态 CLI；交互式 Agent 走标准 **MCP（JSON-RPC 2.0）** + 透明只读 LRU 缓存；不再自造非标 wire protocol 和分布式锁 |
| 模块依赖方向 | `Viewer SDK -> Runtime -> Core`（浏览器被迫引入 Session/Dispatcher/Provider/Schema 校验） | **反转理顺**：`Viewer -> Core`，提供 `createViewer(el, { source })` 一行接入；`ViewState` 归属 Viewer，切实保护 `<35 KiB gzip` 体积目标 |
| A3M 插入与解析 | 两遍扫描 + 概念性稀疏 `InsertionStore` + 未定双向索引结构 | **具体化**：单遍 Row-Slab 分配器（原生支持 `.gz` 和 stdin 流）+ CSR 扁平 TypedArray（避免 V8 50 万对象爆炸，100% Worker 零拷贝）+ 单行按需计算与 64 行 LRU 缓存 |
| 渲染与出图细节 | 泛指 Glyph Atlas、SVG 导出 | 明确**单色 Alpha Atlas + 低缩放 `ImageData` LOD** 与**矢量 `<path>` Logo 字形**，Node PNG 采用可选 `@resvg/resvg-js` |
| 生信实战边界 | 未覆盖 ColabFold 头、高 gap 列 Logo 虚高、区间型 Track、矩阵着色 | 全部补齐：ColabFold `#len1,len2` 头与 `\0`、默认 occupancy-weighted Logo、`scalar / interval / marker` 三类 Track、三层矩阵色盘体系 |

---

## 1. 产品定位、用户与边界

### 1.1 用户与交付形态

| 用户群体 | 典型任务 | 交付形态 |
| --- | --- | --- |
| 结构/蛋白科研人员 | 导入 ColabFold/HHblits A3M、筛选位点、叠加 DSSP/pLDDT/突变、导出论文图 | 独立 Studio 网页、离线单文件 HTML |
| 科研平台与前端开发者 | 将 MSA 嵌入工作台面板，或联动 3D 结构（Mol*）与突变表 | `<seqloom-viewer>` Web Component、ESM SDK、可选 React Wrapper |
| 生信分析 / Notebook / CI | 无界面解析、批量计算保守性/覆盖度、坐标换算、批量出 SVG/PNG | `seqloom/core` ESM、`seqloom` 无状态 CLI（Python/R/Rust/Shell 直接调用） |
| AI Agent / 任意 Harness | 探索比对统计、定位残基坐标、校验外部注释、生成论文图 | CLI（单次 JSON）或可选标准 MCP Server（stdio） |

### 1.2 产品非目标（严格边界）

- **首期仅聚焦预计算蛋白质 MSA**：不内置 MAFFT/MMseqs2 多序列比对器，不对未对齐 FASTA 自动做比对；核酸与单序列编辑作为未来独立扩展。
- **不内置上游预测或分析模型**：不计算结构预测、DSSP、SASA、ΔΔG 或蛋白语言模型分数；外部工具产出带版本与坐标的数据后以 Track 注入。
- **不建设综合科研平台**：不负责聊天、项目数据库、账号鉴权、云端协作或跨文件快照发布；不把 2D PAE / Contact Map / 耦合矩阵伪装成 1D Track。
- **核心零平台依赖**：不在核心或 `package.json` 引入 Pi-Science Artifact、Zod、SQLite、SSE 或任何特定 Agent 框架。

### 1.3 现有基线与迁移策略

- **历史参考基线**：Pi-MSA v1.2 Studio ZIP（含 `pi-msa-viewer.js`、独立 HTML、Clustal/Stockholm 解析、JSON/TSV 注释、非连续列过滤与 SVG/PNG 导出样例）。迁移时保留关键回归夹具，确保换用 Canvas2D 后不丢失既有制图与注释能力。
- **当前仓库演进**：在 `feat/alignment-engine-foundation`（Draft PR #1）基础上重构升级为 v0.3 的 Row-Slab + CSR 核心模型、四格式流式解析、纯函数 SVG/PNG 导出与无状态 CLI。

---

## 2. 分层架构与包边界

```mermaid
flowchart TD
  Studio["Studio / Offline HTML"] --> Viewer["viewer (Canvas2D + Controller + WebComponent)"]
  Host["Web / Pi-Science / Jupyter / Desktop Host"] --> Viewer
  CLI["CLI (无状态单次命令 + JSON)"] --> Core["core (纯 TS, 0 依赖, Browser/Node 通用)"]
  MCP["Optional MCP Server (标准 JSON-RPC 2.0 + 只读 LRU)"] --> Core
  Viewer --> Worker["Web Worker (流式解析 / 统计 / 下采样)"]
  Worker --> Core
  Viewer --> Core
  Viewer --> Export["export (纯函数 FigureSpec -> SVG / 可选 PNG)"]
  CLI --> Export
  MCP --> Export
  Export --> Core
```

### 2.1 模块职责与依赖约束

| 模块 | 运行环境 | 依赖 | 核心职责 |
| --- | --- | --- | --- |
| `core` | Browser / Node / Worker | **0 运行时依赖** | 四格式流式解析、Row-Slab 矩阵、CSR 插入存储、坐标映射、过滤/排序投影、统计、色盘与 Track 校验 |
| `export` | Browser / Node | `core` | `FigureSpec@1` 布局计算、纯函数 SVG 生成（含预置矢量 `<path>` Logo）；Node PNG 通过可选 `@resvg/resvg-js` 栅格化并写 `pHYs` |
| `worker` | Browser Worker | `core` | 后台解析、`.gz` 解压、重统计与 Minimap 下采样；经 `Transferable` 零拷贝交付只读缓冲区 |
| `viewer` | Browser | `core`, `export`, `worker` | Canvas2D 渲染引擎、Overlay、`ViewerController`、`<seqloom-viewer>` 与可组合 UI 部件 |
| `react` | Browser（可选） | `viewer`, peer `react` | 极薄 React 生命周期与属性桥接 |
| `cli` | Node 22+ | `core`, `export` | 无状态命令行工具（`inspect/rows/resolve/stats/export`），支持文件、stdin、`.gz` 与 `--json` |
| `mcp` | Node 22+（可选） | `core`, `export`, MCP SDK | 标准 MCP stdio 桥接，内置只读模型 LRU 缓存与目录沙箱校验 |
| `studio` | Browser App | `viewer` | 完整三栏应用与离线 HTML 打包；无任何反向依赖 |

### 2.2 仓库结构与子路径出口

```text
SeqLoom/
  src/
    core/          # alphabet, errors, model (slabs, csr-insertions), projection, statistics, tracks, palettes
    parsers/       # limits, builder, a3m-fasta, clustal, stockholm, index (stream + gzip)
    export/        # figure-spec, logo-paths, svg, png (@resvg/resvg-js optional)
    worker/        # worker entry, transferable protocol, abort/generation control
    renderer/      # canvas2d, glyph-atlas, lod-imagedata, overlay, minimap
    viewer/        # controller, view-state, actions, web-component, themes, i18n
    react/         # optional thin wrapper
    cli/           # stateless CLI commands & error formatting
    mcp/           # optional MCP stdio server + read-only LRU cache
  apps/studio/     # standalone full Studio & offline HTML build
  examples/        # plain HTML embed, Python CLI harness, multi-instance demo
  tests/           # unit, integration, regression & Python CLI tests
  benchmarks/      # 5k×2k & 10k×2k FPS, memory, parse time & bundle size scripts
  docs/
```

---

## 3. 科学数据模型、格式与内存布局

### 3.1 格式支持与实战边界

首期完整支持 **A3M、Aligned FASTA、Clustal/MUSCLE、Stockholm**，且均原生支持 **`.gz` 压缩流**（浏览器用 `DecompressionStream('gzip')`，Node 22+ 同用 Web Streams `DecompressionStream('gzip')`）。

- **Aligned FASTA 与 A3M 区分**：FASTA 小写字母代表大小写表达，不按 A3M 插入处理；自动识别遇到含大小写混用的 FASTA 类输入且未指定格式时返回 `FORMAT_AMBIGUOUS`。
- **A3M 实战兼容（含 ColabFold / MMseqs2）**：
  - 合法识别 ColabFold 首行 `#len1,len2,...\tcard1,card2,...`，解析 `chainLengths`。
  - 识别 MMseqs2 `\0` 多块分隔符，默认读取首个比对块并在 `diagnostics` 中提示发现多块（支持 `blockIndex` 选项）。
- **字符编码表**：

| 符号类别 | 字符 | 矩阵编码 | 计入 `residuePosition` | 计入 20 标准 AA |
| --- | --- | --- | --- | --- |
| 20 标准氨基酸 | `A C D E F G H I K L M N P Q R S T V W Y` | `1..20` | 是 | 是 |
| 非标准/模糊残基 | `U O B Z J X` | `21..26` | 是 | 否（独立统计） |
| 匹配列 Gap | `-` | `0` | 否 | 否 |
| 终止符 | `*` | `27` | 否 | 否（独立统计） |
| A3M 小写插入 | `a-z`（仅 A3M） | 存入 `InsertionStore` | 是 | 否 |
| A3M 点号 `.` | `.`（A3M 上下文） | 忽略并记入诊断 | 否 | 否 |
| 非法字符 | 其他 | 报 `PARSE_ERROR` | — | — |

- **Stockholm**：自动提取 `#=GC SS_cons` 与 `#=GR <seq> SS` 为内置 `interval` 二级结构 Track；`.` 与 `-` 统一编码为 gap `0`。

### 3.2 单遍 Row-Slab 矩阵 + CSR 扁平 `InsertionStore`

- **Row-Slab 矩阵**：每块固定 `SLAB_ROWS = 1024` 行（`Uint8Array(1024 * width)`），索引 `slabs[r >> 10][(r & 1023) * width + c]`。单遍流式解析，零 resize 拷贝，原生支持 `.gz` 与 stdin。
- **CSR 扁平 `InsertionStore`**：由 `rowPtr: Uint32Array`、`afterCol: Uint32Array`、`strOffset: Uint32Array`、`seqBytes: Uint8Array` 四个连续 TypedArray 构成；零 JS 对象开销，100% 支持 Worker `Transferable` 零拷贝传输。
- **确定性行 ID**：每行分配源版本内确定性唯一 ID（`r0`, `r1`, ...）并保留原始 `name` 与 `description`，重复序列名默认不静默覆盖并记录诊断（可选严格模式拒绝重复名）。

### 3.3 科学坐标、按需 LRU 映射与过滤投影

- 公共 API 的 `matchColumn`、`residuePosition`、`insertion.offset` 为 **1-based**；`afterMatchColumn` 为 `0..width`。
- **按需单行计算 + 64 行 LRU 缓存**：扫描单行 2,000 列仅需 ~5 µs，缓存 64 行内存 `< 1 MiB`，取代全矩阵 `N×L` Int32 预构建。
- **无拷贝过滤/排序投影**：通过 `visibleRows: Uint32Array` 与 `visibleCols: Uint32Array` 实现，绝不修改原始坐标或 `rowId`。
- **固定参考 vs 显示参考**：外部绑定校验 `rowId`、`sourceSha256`、`sequenceSha256`，拒绝按整数猜测跨文件映射。

---

## 4. 统计定义、Track 系统与矩阵着色体系

### 4.1 统计定义与口径

- 默认计算全输入未加权统计，输出显式附带口径元数据。
- `validFraction`（20 标准 AA / 总行数）、`nonGapCoverage`（非 gap 非 stop / 总行数）、`gapFraction`、`nonStandardFraction`、`stopFraction` 各自独立。
- `shannonEntropy` ($H$) 与 `information` ($R = \log_2(20) - H$) 在零有效残基列返回 `null`。
- **Sequence Logo 高度模式**：
  - 默认 **`occupancy-weighted`**：$p_a \cdot \text{validFraction} \cdot R$，防止 99.9% gap 列产生 4.32 bits 虚高字母。
  - 可选 **`information-only`**：$p_a \cdot R$。
- `insertionStatistics` 仅对 A3M 可用，非 A3M 显式标记 `available: false`。
- `rowIdentityToRef` 为共同有效 20-AA match 列中相同比例；`rowCoverageToRef` 为参考行非 gap match 列中目标行也为非 gap 的比例。

### 4.2 三类标准 Track 模型

支持 `scalar`（稠密或稀疏数值：pLDDT、SASA、ΔΔG）、`interval`（起止区间：DSSP 二级结构、Pfam 结构域，保留相邻片段身份）与 `marker`（位点与多突变记录，同位点保留多条不静默合并）。所有外部 Track 必须校验坐标边界、绑定模式与坐标系兼容性（`source-bound` 必须提供精确比对身份 `parsedSha256` v2 或完整原始契约 `sourceSha256 + sourceFormat + blockIndex`，绝不接受孤立原始 SHA；`sequence-bound` 仅对 `residue` 坐标可跨比对复用，若用于 `match` / `insertion-boundary` 必须同时提供匹配的精确比对身份）、绑定行身份与 WT 残基一致性。

### 4.3 三层矩阵着色体系

1. **Tier 1 静态理化色盘**：Clustal、Taylor、Zappo、Hydrophobicity、Charge、Polarity、Monochrome。
2. **Tier 2 列统计驱动**：ClustalX 共识条件着色、Conservation 亮度/透明度调制。
3. **Tier 3 参考/外源驱动**：Identity to Reference、BLOSUM62 相似度渐变、外部 Track 数值映射。

---

## 5. Worker、高性能 Canvas2D 渲染与交互 UI（M2–M3）

- **Worker 零拷贝**：流式解析与重统计置于 Worker，通过 `Transferable` 零拷贝交付 `slabs` 与 CSR 缓冲区。
- **Canvas2D 三层解耦**：
  - **LOD 1（`cellWidth >= 4px`）**：分色批量 `fillRect` + **单色 Alpha 掩码 Glyph Atlas**（56 字形 `< 64 KiB`），兼容任意动态/连续色盘。
  - **LOD 2（`cellWidth < 4px`）**：`ImageData` 像素缓冲直写，防止数万次 `fillRect` 掉帧。
  - **Overlay 层**：独立绘制选区、焦点、hover 与插入边界，不重绘主矩阵。
- **UI 布局**：`studio | embedded | compact | auto`（按容器宽度自动切换，不重载模型），支持键盘无障碍导航、浅/暗主题 token 与中/英字典。
- **实测基准目标**：5k×2k ≥ 50 FPS、10k×2k ≥ 55 FPS 压力目标（以真实 `createViewer` + Web Worker + `requestAnimationFrame` 帧间隔与 P95 为准，区分同步绘制微基准）；分模块公开包体积门禁：`seqloom/renderer` 基础渲染引擎 `< 15 KiB gzip`、`seqloom/viewer` 完整交互 SDK（含解析+SVG/PNG+三栏 UI）`< 50 KiB gzip`，均不拆包隐瞒 lazy chunk。独立 Worker 和可选原生 PNG 依赖另行统计。

---

## 6. 出版级科研图导出

- 纯函数 `FigureSpec@1 -> SVG`：浏览器与 Node 共享同一渲染逻辑，零 DOM 依赖；与 Canvas2D 轨道共用核心 `projectTrack()`，统一处理 `match` / `residue` / `insertion-boundary` 与未映射诊断。
- **预置矢量 `<path>` Sequence Logo**：20 标准 AA 使用归一化矢量路径缩放，保证跨 Illustrator / Inkscape / Safari / `resvg` 几何一致。
- 非连续列明确绘制断点标记；严格 XML 转义，禁止 `<script>` 与外链资源。
- **PNG 导出**：浏览器走 Canvas/OffscreenCanvas；Node/CLI 走可选 `@resvg/resvg-js` 并写入标准 PNG `pHYs` 物理 DPI（300/600/1200 DPI）块。
- 默认单图限额：≤ 200,000 矩阵单元格，PNG 单边 ≤ 16,384 px / 总像素 ≤ 64M。

---

## 7. 面向任意 Harness 的极简接口

- **TS/JS Viewer SDK**：`createViewer(container, { source })` 一行嵌入（默认启用真实 Web Worker，支持注入自定义 `worker` 或严格 CSP 下显式 `"none"` 回退）；通过精简可序列化 `dispatch(action)` / `subscribe(event)` 与宿主通信；程序化选区默认 `emit: false` 防循环；`ViewState@1` 持久化不含路径与 token，恢复科学选区/参考/外部 Track 强制校验版本化科学记录摘要 `parsedSha256`（`seqloom-record@2`，覆盖 format、blockIndex、dimensions、有序行 id/name/description、chainLengths/chainCardinality、embeddedTracks、match 矩阵与 CSR 插入）或完整原始契约 `sha256 + format + blockIndex`，区分 `source-identity-changed` / `identity-version-mismatch` / `identity-conflict` / `identity-unverified` 诊断；跨来源恢复时仅复用经 `sequenceSha256` 校验通过的 `sequence-bound` + `residue` Track。
- **无状态 CLI（`seqloom`）**：`inspect` / `rows` / `resolve` / `stats` / `export`，支持文件、stdin 与 `.gz`，显式 A3M/FASTA 走单遍真流式（含 O(1) 内存增量 SHA-256），`auto`/Clustal/Stockholm 走有界内存流式输入（受 `maxBytes` 约束）；`stdout` 纯 JSON，`stderr` 仅日志，默认拒绝覆盖输出文件。
- **可选标准 MCP Server（`seqloom mcp`）**：零依赖标准 MCP JSON-RPC 2.0 over stdio（支持 `2024-11-05` 与 `2025-03-26` 协议版本协商与 `notifications/cancelled` 取消），提供 6 个有界工具与完整 `TrackSpec@1`/`FigureSpec@1` JSON Schema；只读 LRU 缓存以强内容摘要 `rawSha256 + format + blockIndex` 为键（绝不单凭 `mtime + size` 判断），读取采用 `O_NOFOLLOW` FD，写入采用原子独占 `O_EXCL` / 临时文件原子 `rename`。应用级目录沙箱用于补充而非替代 OS/容器隔离。
- **宿主集成**：Pi-Science Adapter 置于宿主仓库，无反向依赖，不阻塞 SeqLoom 独立发版。

---

## 8. 验收门禁与里程碑

- **M0（基线收口）**：MIT 许可证、v0.3 设计文档落库、重构 Draft PR #1。
- **M1（内核 + 纯 SVG/PNG 导出 + 无状态 CLI）**：通过 `SL-AC01 ~ SL-AC05`（四格式 + `.gz` + ColabFold、坐标 LRU、统计含 occupancy Logo、纯函数 SVG + `<path>` Logo + `@resvg/resvg-js` PNG、Python CLI 互操作）。
- **M2（Worker + Canvas2D LOD + 色盘 + Track + 基准）**：通过 `SL-AC06 ~ SL-AC08`。
- **M3（Viewer SDK + Studio + 离线 HTML + 状态恢复）**：通过 `SL-AC09 ~ SL-AC10`。
- **M4（可选 MCP + 安全审计 + 发布工程）**：通过 `SL-AC11 ~ SL-AC12`。

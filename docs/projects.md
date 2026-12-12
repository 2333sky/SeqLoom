# SeqLoom 项目文件

可用 [enzyme_analysis.seqloom](../examples/enzyme_analysis.seqloom) 试用。样例只含合成数据。

![Studio 项目窗口](assets/studio-project.png)

## 分享一次分析

1. 打开 Studio。加载比对文件，选择列，添加注释，调整布局和出图参数。
2. 点击工具栏的“项目”。输入项目名称，例如 `enzyme_analysis`。
3. 选择“完整项目”或“轻量项目”。点击“保存项目”。浏览器下载 `enzyme_analysis.seqloom`。
4. 合作者在 Studio 点击“项目” → “打开项目”，也能把文件拖入 Studio。恢复后关闭工作台即可查看。

| 保存内容 | 完整项目 | 轻量项目 |
| --- | --- | --- |
| 原始比对文件 | 包含所有区块，保留原始字节 | 不包含 |
| 外部注释、筛选、选列、参考行、缩放、布局、出图设置 | 保存 | 保存 |
| 打开条件 | 直接打开 | 先加载相同的比对数据和区块 |

轻量项目会核对格式、区块编号、行列数和解析后的数据摘要。摘要是根据数据内容算出的标识。文件名相同不能替代内容检查。要指定区块，请展开“项目”中的“比对文件与视图 JSON”。该区域也能读取旧的视图 JSON。宽屏布局会在宽屏时生效。屏幕较小时，滚动位置受当前窗口大小限制。

**分享前请检查数据。** 完整项目会带上隐藏行、隐藏列、原文件中的其他区块和文件头。轻量项目仍会带上注释、来源、筛选文本和行标识。两种文件都没有加密。Studio 在本地读写文件。打开项目将替换当前分析。先保存要保留的工作。

## 文件结构与限制

版本 1 使用 ZIP 容器。每个文件只允许出现一次。Studio 仅在内存中读取指定条目。

| 文件 | 内容 |
| --- | --- |
| `manifest.json` | 格式标识 `seqloom`、版本、项目名、创建时间、原文件条目名或 `null`、出图选区模式和各数据文件的 SHA-256 摘要 |
| `alignment.a3m` | 仅完整项目。扩展名按实际格式使用 `.a3m`、`.fasta`、`.stockholm` 或 `.clustal`，压缩输入再附加 `.gz` |
| `annotations.json` | 外部轨道数组。内嵌注释来自比对数据 |
| `view.json` | 数据标识、视图状态、原始列号集合和快速导出表单 |
| `layout.json` | 面板顺序、停靠位置、宽度、可见性、标签页和侧栏折叠状态 |
| `figure.json` | 工作台出图设置 |

项目文件上限为 100 MiB。原始比对文件上限为 64 MiB。清单上限为 16 KiB。其他 JSON 文件每个上限为 8 MiB。超过原文件限制时使用轻量项目。原始压缩文件仍受解析器解压上限约束。读写 ZIP 时会使用额外内存。摘要用于检测文件损坏，不能证明发送者身份。只打开可信来源的文件。

## 供应用开发者使用

从 `seqloom/studio` 导入以下接口。使用打包工具解析 ZIP 依赖 `fflate`。离线 Studio 已包含该依赖。

```ts
import { mountImporter, mountExporter, mountPaletteZoom, mountSessionManager,
  saveProject, openProject } from "seqloom/studio";

const options = { controller, locale: "zh" as const };
const controls = [
  mountImporter(importHost, options),
  mountExporter(svgHost, options),
  mountPaletteZoom(appearanceHost, options),
  mountSessionManager(projectHost, options),
];

const file = await saveProject(controller, { name: "enzyme_analysis" });
const settings = await openProject(controller, file);
controls.forEach(control => control.dispose());
```

独立导出控件导出当前视图的 SVG。Studio 另有 PNG 和高级出图表单。独立项目控件通过 `capture` 和 `restored` 回调读写宿主的布局、选列与出图参数。直接调用 `openProject` 时，控制器自动恢复比对和视图，宿主从返回值读取这些参数。组件卸载不会销毁共享控制器。

通过控制器加载的字符串、File 或 Blob 能保存完整项目。控制器使用弱引用表把原始输入与模型关联。模型仍在使用时，原始字符串也会占用内存。仅有独立解析的模型或可变字节数组时，请使用 `{ lightweight: true }`。系统不会反推原始文件。

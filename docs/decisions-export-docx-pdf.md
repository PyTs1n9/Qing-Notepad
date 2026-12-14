# 导出 Word / PDF 选型记录

请求：笔记本页「传送门 → 导出文件」在现有 Markdown / Text 之外新增 `.docx` 与 `.pdf`。

## 已确认的前提

| 项 | 结论 | 理由 |
| --- | --- | --- |
| 入口形态 | 沿用单按钮，`dialog.save` 的 filters 增加 Word、PDF，按保存路径扩展名分派 | `filters` 本身就是格式选择器；传送门面板宽 304px，note 分组已有 5 个按钮，再加两个会挤压 |
| Word 保真度 | 结构还原：标题样式、段落、列表、任务列表、引用、代码块、表格、图片；颜色/高亮尽力映射，不做逐像素还原 | 表格与图片必须有，否则用户判定"导出坏了"；CSS → OOXML 的样式翻译收益低、坑多 |
| PDF 保真度 | 完整还原（走排版引擎，非截图） | 由选型决定，见下 |
| 图片缺失 | 跳过并统计，导出结束后提示"有 N 张图片未能导出" | 导出是一次性动作，静默中断会让用户丢掉整次操作 |
| 范围 | 仅本地笔记页；云端文档编辑器不动 | 云端导出要经过协作层与权限，失败模式不同，混在一起放大回归面 |

## 结论一：PDF → WebView2 `PrintToPdf`（Tauri 侧 Rust 命令）

**做法**：`src-tauri` 新增 `export_pdf` command，`PlatformWebview::controller()` 取 `ICoreWebView2Controller`，
转 `ICoreWebView2_7::PrintToPdf`，用 `ICoreWebView2Environment6::CreatePrintSettings()` 设 A4 与页边距，
完成回调经 `mpsc` channel 回传结果并带超时；前端在调用前挂载独立打印容器，`@media print` 隐藏应用外壳。

**理由**：

1. 产物是真正的文字型 PDF —— 可搜索、可选中、可复制，这是"交付文档"的基本要求。
2. 不引入任何前端运行时依赖：`webview2-com 0.38` 与 `wry 0.55.1` 同版本，已在依赖树中，不增加二进制体积。
3. 中文、表格、图片、代码块走完整排版引擎，与屏幕预览一致。

**放弃的方案**：

- `html2canvas` + `jspdf`：改动最小，但输出是图片，不可搜索，PDF 体积大；且 `html2canvas` 最新版 1.4.1 发布于 2022-01-22，已近四年未更新（`npm registry` 实测）。
- `window.print()` + 打印样式：零依赖，但弹 WebView2 打印面板，用户需手工选「Microsoft Print to PDF」并填路径，文件名不可预设，与 md/txt 的"选路径 → 得文件"流程不一致。

**风险与对策**：

- 打印对象是当前窗口 → 用独立 `.print-sheet` 容器 + `@media print` 隐藏外壳，避免把侧边栏印进去。
- `ICoreWebView2_7` 需要 WebView2 运行时 ≥ 92 → 取接口失败时返回明确错误，不回退到截图方案。
- `PrintToPdf` 是异步回调 → channel + 30s 超时，命令用 `async` + `spawn_blocking`，不阻塞主线程。

## 结论二：Word → `docx` npm + 自建 HTML→OOXML 映射

**做法**：新增 `src/utils/exportDocx.ts`，先用 `renderStoredNoteContent` 把笔记正文渲染成 HTML（图片已解析为
data URL），再交给 `docx/html` 的 `htmlToContent` 转成 Word 内容，最后 `Packer.toBlob` 得到 `Uint8Array` 写盘。

**实施时的修正**：`docx` 9.13 自带 `docx/html` 子模块（`htmlToContent`），读取 `<style>`、`style` 属性与
`@media print` 规则，把标题、列表、表格、图片、复选框、代码块直接映射到 Word 样式，并通过 `onWarning` 报告
`missing-image` / `unsupported-image`。实测（`data/notes` 真实笔记 + 任务列表/表格/图片/缺图用例）：
`w:tbl`、`numPr`、`word/media/*.png`、复选框 XML 均正确生成，缺图触发 `missing-image`。
因此不再手写 400 行映射层，改为「一份针对笔记排版调优的 CSS + `htmlToContent`」，缺失图片计数直接来自 `onWarning`。

**体积处理**：`docx` 打包后约 723KB（gzip 223KB），改为 `handleExportActiveNote` 内动态 `import()`，
主包维持 2,015KB（gzip 622KB）不变，未导出 Word 的用户不承担这部分体积。

**理由**：

1. `docx` 9.13.0 是唯一仍活跃（2025-06 仍在发版）、且明确支持浏览器的方案。
2. 标题能用 Word 内置 Heading 样式，导航窗格可用；表格转真表格，图片 base64 内嵌，代码块等宽 + 灰底。
3. 映射层在自己手里，样式出问题可定位，而不是黑盒转换。

**放弃的方案**：

- `html-to-docx`：1.8.0 发布于 2023-03，无 `browser` 字段，依赖 `jszip / lodash / virtual-dom / xmlbuilder2`，
  面向 Node 流，渲染进程里不可用。
- Rust `docx-rs`：Rust 侧要重新解析 HTML，同一件事维护两套解析逻辑，回归面翻倍。

## 待定 / 后续

- 云端文档（`CloudNoteEditor`）的导出，后续单独走一轮，需要先定权限与失败回滚。
- 画布已有 PNG 导出，不在此次范围。
- Word 里的任务列表降级为符号列表（`☐ / ☑`），若后续要求真复选框，需要插入 `w:sym` 或表单域。

## 追加：报告模板版式与纸张底色（2026-12-14）

请求：PDF 导出改成「报告模板」观感。用户实际反馈的问题是一圈黑框——页面四边是深色、只有内容区是白的。

### 结论一：黑框不是 CSS 画出来的，是 WebView2 的默认底色

`PrintToPdf` 在 `ShouldPrintBackgrounds(true)` 下，会用 **webview 的默认底色**铺满整张纸，
包括 14mm 的页边距带；CSS 的 `html`/`body` 背景只影响内容盒，改不动那一圈。
这个默认底色正是 `window_bg.rs` 从主题写进窗口的颜色（深色主题 `#1a1b1e`），
于是深色主题导出必然带黑框，浅色主题不明显，看起来像「偶发样式问题」。

实测证据（真实 WebView2 + CDP，均导出 PDF 后读绘图对象）：

| 干预 | 整页底层矩形 | 内容盒 |
| --- | --- | --- |
| 原样 | `#1a1b1e` | 白 |
| `html`/`body` 染成红/绿/蓝 | 仍是 `#1a1b1e` | 跟随染色 |
| `Emulation.setDefaultBackgroundColorOverride` = 白 / 品红 | 变白 / 变品红 | 不变 |

所以 `@media print` 里那条 `html, body { background: #ffffff !important }` 从来不是解药：
它对内容盒有效，对纸张底色无效。CSS 侧任何写法都碰不到那一层。

**做法**：`pdf_export.rs` 在 `PrintToPdf` 之前把 `ICoreWebView2Controller2::SetDefaultBackgroundColor`
置为不透明白，打印完成回调之后恢复原值；错误与超时路径同样恢复，避免失败一次就把窗口底色留成白色。
原值以 `COREWEBVIEW2_COLOR` 通过 `Arc<Mutex<...>>` 传递（纯数据，不跨线程持有 COM 指针）。
`ICoreWebView2Controller2` 拿不到时（运行时 <88）跳过，打印照常进行。

### 结论二：版式按报告模板重排（固定版式，不跟随主题）

| 项 | 结论 | 理由 |
| --- | --- | --- |
| 纸张 | A4 + 14mm 四边，四边必须纯白 | 报告语义是「纸」；边距带若跟随主题，浅色主题下会读成渲染错误 |
| 封面 | `<header class="print-sheet-cover">`：标题 + 日期，`break-after: page` 独占首页 | 报告模板的基本结构；日期由 `exportNote.ts` 用 `Intl.DateTimeFormat` 生成 |
| 标题字体 | 黑体（`Segoe UI / PingFang SC / Microsoft YaHei`），与正文同一套 sans | 先做过一版 Fraunces + 宋体回落，实测中文标题读成「学术论文」而不是报告，2026-12-14 定稿换回黑体；Fraunces 只留给品牌标题 `.brand-face` |
| 字号阶梯 | 正文 10.5pt / 行高 1.75；h1 20 / h2 15 / h3 12.5 / h4–h6 10.5；封面 25pt | 原 20/16/13.5 是屏幕比例直搬，A4 上 h2 与 h3 落差过大 |
| 页码 | 不做（2026-12-14 确认） | 见下 |
| 表格 | `font-size: 9.5pt`，表头 `display: table-header-group`，`tr` 避断，表格本身允许断页 | 旧的 `table { break-inside: avoid }` 会把长表整张推到下一页，留下半页空白 |
| 行内代码 | 补 `:not(pre) > code` 芯片（浅灰底 + 细边 + 等宽 9.5pt） | 渲染器只给 `<pre>` 和块内 `<code>` 加类，行内代码此前在纸面上完全没有样式 |
| 空行 | 补 `.markdown-blank-lines` 的 `calc(n * 1lh)` | 该占位块只在屏幕样式里定义，纸面高度塌成 0，空行被吃掉 |
| 流容器 | `.print-sheet-body { orphans: 2; widows: 2 }` | 孤行控制挂在流容器上，不是逐段挂 |

**页码为什么不做的原因**：`ICoreWebView2PrintSettings` 只有一个 `ShouldPrintHeaderAndFooter`
开关，页眉页脚的内容由引擎生成（标题、URL、日期、页码），样式不可定制，打开就会把文件路径印上去；
另一条路是自己在渲染层按页高切片手写页脚，需要测量布局并按页拆分，长表格与图片极易断错。
两者都不是「改样式」量级，需要时单独开一条决策。

### 追加的待定

- 标题字体已定黑体（见上表），不再走宋体；Fraunces 的 font-face 仍保留给界面品牌标题。
- DOCX 路径未跟随本次版式，仍是结构还原（见本文档上半部分）。
- 封面固定独占一页，短笔记会得到「一页封面 + 一页正文」。若后续要按字数省略封面，
  需要在 `mountPrintSheet` 里按内容长度判定，属于产品取舍，不在样式层。


# 编辑器输入性能：逐键开销（2026-12-28）

> **TL;DR**：用户反馈「在笔记里写字经常卡顿」。无头实测（生产构建、真实 `MarkdownSourceEditor` + 菜单栏 + 状态栏）
> 定位到逐键 O(文档) 工作：全量字数统计（28 KB 2.3 ms / 100 KB 4–5 ms / 600 KB 40 ms）、
> 每次重建都全量重跑 highlight.js 的可见代码块（400 行 ≈ 3 ms/键）、菜单栏/状态栏每键重渲染、
> 第二次 `doc.toString()`、以及两处逐键布局读取。改为「停键 150 ms 后统一重算 + 缓存 + memo」后，
> 28 KB 逐键 TaskDuration 4.61 → 3.44 ms、100 KB 7.63 → 3.63 ms、可见 400 行代码块 8.93 → 4.62 ms、
> 中文输入法组字 5.95 → 4.14 ms；逐键成本不再随文档体积增长。

## 症状与定位方法

- 机器空闲 CPU 为 0（5 s 采样），应用 WebView2 进程常驻 ~290 MB（renderer 154 / browser 86 / GPU 42），
  内存与后台 CPU 均不是瓶颈；卡顿只出现在输入路径。
- 基准页 `test_temp/bench/`（临时，已删）：挂载真实 `MarkdownSourceEditor` + `EditorMenuBar` +
  `EditorStatusBar` + `useSettledValue`，用生产构建 + 无头 Edge + CDP 模拟输入
  （`Input.insertText` / `Input.dispatchKeyEvent` / `Input.imeSetComposition`），
  以 `Performance.getMetrics` 的 `TaskDuration` / `ScriptDuration` 除以按键数，并用 `Profiler` 采样自耗时。
- 真实用户笔记最大 27.6 KB（117 篇），所以 28 KB 是主场景，100 KB / 600 KB 是长文余量。

## 基线实测（生产构建，每键均值）

| 场景 | 基线 Task / Script (ms) | 优化后 Task / Script (ms) |
| --- | --- | --- |
| 28 KB 正文（逐字输入） | 4.61 / 2.70 | 3.44 / 1.54 |
| 100 KB 正文 | 7.63 / 5.61 | 3.63 / 1.77 |
| 28 KB + 视口内 400 行围栏代码块 | 8.93 / 6.60 | 4.62 / 2.48 |
| 28 KB 中文输入法组字（IME composition） | 5.95 / 3.54 | 4.14 / 1.94 |

基线自耗时 top：`stripInlineMarkdown` 0.71 ms、`computeMarkdownStats` 0.22 ms、`highlight.js exec/escapeHTML`
≈ 3 ms（代码块场景）；`TaskDuration` 与 `ScriptDuration` 的差值即浏览器内部（样式/布局/DOM/绘制）。
停键 150 ms 后的一次性结算（统计 + 大纲 + 状态栏重渲染）实测 28 KB ≈ 5 ms、100 KB ≈ 8 ms。

## 结论（逐项）

| # | 改动 | 理由与边界 |
| --- | --- | --- |
| 1 | `hooks/useSettledValue.ts`：150 ms 尾沿稳定值；`resetKey` 变化（切笔记、外部重载）立即生效 | 统计与大纲改为读稳定值，不再在击键的 render 里做 O(文档) 扫描。150 ms 低于「数字像卡住」的感知阈值，高于正常连打间隔。`mdContentRef` 仍逐键同步，保存/切笔记/关闭读到的是最新正文 |
| 2 | `MarkdownSourceEditor`：`lastEmittedRef` 记录本视图经 `onChange` 发出的最后一串；`[value]` effect 先比它 | 自己发出的值已在文档里，之前还要 `doc.toString()` 全量序列化一次来证明相等。外部替换（贴纸/独立窗/本地文档重载）值不等于它，仍走原替换路径 |
| 3 | `EditorMenuBar` / `EditorStatusBar` 加 `memo`；`NoteEditor` 与 `NoteWindowView` 把内联箭头改为 `useCallback` | 菜单栏每次渲染重建 5 个菜单 ~40 条目；状态栏统计只在稳定值变化时才变。props 稳定后逐键不再重渲染（状态栏在停键结算时重渲染一次，属预期） |
| 4 | `highlightRanges` 加 LRU 缓存（12 条 / 256K 字符预算）；`addCodeHighlight` 对 > 4000 字符的块只切视口所在行（按行边界）高亮 | 实时预览每次击键全量重建装饰，之前对每个可见围栏块整段跑 highlight.js。缓存覆盖「在别处打字」；视口切片覆盖「在大代码块里打字」。切片按行边界对齐，偏移精确；跨切片的多行注释/模板串只会影响首行着色（外观，不影响文本与偏移） |
| 5 | `LivePreviewView.scheduleHoverSync`：`hoveredBlock === null` 时不调度 `requestMeasure` | 鼠标停在编辑器里时，之前每次重建都做一次 `posAtCoords` 布局读取。没有芯片在显示就无可迁移的 `.is-visible` 类，下次 `mousemove` 会兜底 |
| 6 | `selectionClip`：`update` 不再因 `docChanged` 调度，只认 `geometryChanged`（ResizeObserver 已观察 contentDOM 与 gutter） | 裁剪只依赖内容盒与 gutter 宽度，二者都是尺寸变化；之前每键一次 rAF + `getComputedStyle` + `offsetWidth` 强制布局 |
| 7 | `stripInlineMarkdown` 快速路径：行内无 ``<! [ ` * _ ~ \`` 时直接返回 | 纯中文/英文正文占多数，跳过 12 条正则链：3000 行纯文本 3.78 → 0.26 ms（14x）；含标记的 100 KB 样本 7.1 → 5.2 ms、600 KB 40.6 → 36.4 ms。语义逐条对齐（所有规则都要求这些字符之一） |

## 不变量（改这些文件时别破坏）

- 逐键路径上不允许出现 O(文档) 的纯函数：`computeMarkdownStats` / `extractOutline` 只能吃 `useSettledValue` 的输出；
  需要「最新正文」的调用方读 `mdContentRef` / `getActiveEditorContent`，不要读稳定值。
- `MarkdownSourceEditor` 的 `[value]` effect 必须保留外部替换语义：`value` 不是自己发出的最后一串时才整篇替换；
  不要把它改成「无条件跳过」——贴纸、独立笔记窗、本地文件夹文档都靠它做外部重载。
- `EditorMenuBar` / `EditorStatusBar` 是 `memo` 组件：调用方传的回调必须稳定（`useCallback`），
  否则 memo 静默失效（无报错、无测试信号）。
- 代码高亮缓存键包含完整代码文本（有 256K 字符预算）；不要把无界文本塞进别的模块级 Map。

## 验证

- `npx tsc --noEmit`：0 error。
- `npm test`：13 文件 120 通过（新增 `src/utils/highlight.test.ts` 4 条：缓存命中同一引用、未知语言/空文本、条目上限淘汰）。
- `npm run verify:live-preview`：103/103（新增 3 条长代码块视口裁剪断言）；`verify:markdown-stats` 43/43；
  `verify:code-block` 144/144；`verify:input-rules` 53/53；`verify:block-delete` 51/51；
  `verify:markdown-commands` 43/43；`verify:markdown-links` 51/51；`verify:editor-blocks` 20/20；
  `verify:architecture` PASS。
- `npm run build`：通过（仅既有 chunk 体积告警）。
- 已知既有失败（非本次引入，改动前基线同样失败）：`verify:sidebar-search` 79 项中 1 项
  「store 已有正文的缓存被清除」——断言写于 `noteStore` 元数据化之前，store 已不再持有正文。

## 未决 / 后续

1. **真实 WebView2 验收未跑**：本机安装版 `E:\QingNotepad\qing-notepad.exe` 正在运行并占用单实例锁，
   且用户可能正在编辑（自动保存关闭），未擅自关闭。需用户退出后补 `npm run tauri -- build --no-bundle` +
   `npm run verify:webview`（本轮无 Rust 改动，前端已 `npm run build` 通过）。
2. **磨砂背景的绘制成本未量化**：用户开启了 `glassEnabled`（blur 12 / saturate 120），且本机有多个虚拟显示适配器
   （ToDesk / Parsec / GameViewer），远程桌面会话下合成可能退化为软件。若优化后仍偶发卡顿，
   先试关闭磨砂（设置 → 外观）对比；必要时再评估编辑器卡片的 backdrop-filter 策略。
3. **逐键仍有一次 `doc.toString()`**（`updateListener` → `onChange` 的契约）。28 KB 约 0.05 ms、600 KB 约 1 ms；
   如需进一步压缩，可把 `onChange` 改为「变更通知 + 按需取串」，但会牵动三个调用方，暂不做。

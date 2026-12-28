# 开发手册：Markdown 链接跳转修复与 Mermaid 图表渲染

状态：实施前设计定稿（待开发与验收）  
日期：2026-12-28  
适用仓库：`D:\Code\Qing-Notepad`（Tauri v2 + React 19 + TypeScript + CodeMirror 6）  
相关既有决策：`docs/decisions-markdown-links.md`（直接复用，不重复立项）

> **流程说明**：当前会话环境中未注册 `grill` 与 `architect` 技能，因此未调用这两个技能；本手册严格遵循 `AGENTS.md` 的事实核查、既有决策复用、架构分层与安全约束，并明确记录技术选型与未验证边界。

---

## 1. 背景与已确认现象

当前笔记正文采用 **CodeMirror 6**（不是 `AGENTS.md` 早期架构概览里写的旧 TipTap / textarea 流程）：

- 可编辑主编辑器：`src/components/Editor/MarkdownSourceEditor.tsx`（含「实时渲染」「纯预览编辑」「源码」三档）
- 只读预览组件：`src/components/Editor/MarkdownReadonlyView.tsx`（磁贴窗、关联目录只读预览）
- 便签窗：`src/components/Sticky/StickyNote.tsx`（直接挂载 `livePreview()`）
- 实时渲染入口：`src/utils/livePreview/index.ts`
- 块级替换参考：`src/utils/livePreview/tableField.ts`（CodeMirror 6 禁止从 `ViewPlugin` 返回块级替换装饰，必须由 `StateField` 提供）

### 1.1 Markdown 超链接：三层验证现状

复用 `docs/decisions-markdown-links.md` 的既有设计（单一真源 `src/utils/linkScheme.ts`、`markdownLinks.ts`、`markdownLinkActions.ts`；Windows 用 `Ctrl+左键`，macOS 用 `Cmd+左键`；可编辑面在 `mousedown` 判定，普通单击仍用于放置光标编辑；不放宽 Tauri `capabilities` 或 CSP）。

通过真实 Lezer 语法树探针（`@codemirror/lang-markdown` GFM base）与无头 Edge 验证台（IPC 为桩），确认区分三层：

| 层次 | 含义 | 当前结论 |
| --- | --- | --- |
| L1 样式层 | 正文是否呈现 `.cm-md-link` 链接样式 | 内联链接、带标题内联链接、尖括号目的地址内联链接、引用式链接（含未定义引用）均有 `.cm-md-link` 样式；尖括号自动链接 `<https://…>` 与裸 `https://…` **无** `.cm-md-link` 样式 |
| L2 路由层 | `Ctrl+左键` 是否经 `linkUrlAt` → `openMarkdownLink` 发出 `plugin:opener|open_url` IPC | 标准内联链接、带标题内联链接、嵌套粗体链接、尖括号自动链接 `<https://…>` 均能解析出 URL（尖括号自动链接需补点击回归）；**已确认两个解析缺口**：① 引用式 `[引用][ref]` / `[大写][REF2]` / `[折叠][]` / `[快捷]` 全部返回 `null`；② 裸 `https://…` 在 Lezer 树中是独立 `URL` 节点，`linkUrlAt` 不识别，返回 `null`；此外在节点精确左边界（`pos === node.from`）时 `resolveInner(pos, -1)` 可能落到前一个字符导致漏判 |
| L3 系统层 | Windows 宿主收到 IPC 后是否真实打开默认浏览器 | **未验证**（临时验证台与自动化脚本均无法在不打断用户桌面的前提下可靠断言外部浏览器进程被拉起） |

> **重要限制**：本轮**未拿到用户反馈时使用的原始链接样例**。因此即使修复了上述已复现缺口，也不能把用户原问题报告为“已百分百根治”；若用户原本点的是标准内联链接且在真实 Windows 上仍打不开，需进一步排查 L3（系统默认浏览器/协议关联或运行期日志）。

其他已确认的既有/规范行为（不误修为 bug）：

- `[另一篇](Other Note.md)`：CommonMark 规范不允许内联括号内出现未转义空格，解析器不会将其识别为完整链接；需写成 `[另一篇](<Other Note.md>)` 或 `[另一篇](Other%20Note.md)`。
- `[坏](javascript:alert(1))`：`linkUrlAt` 返回字符串，但 `resolveMarkdownLink` 拒绝非白名单协议并返回 `{ kind: "none" }`，不触发 `openUrl`。
- `![img](https://example.com/i.png)`：`URL` 的父节点是 `Image`，绝不能作为超链接触发。
- `<a@b.com>`：Lezer 解析为 `Autolink`，但子节点 `URL` 文本是裸邮箱 `a@b.com`（无 `mailto:` 前缀），当前 `resolveMarkdownLink` 返回 `none`，本轮不擅自扩写邮箱启发式规则，仅在手册记录。

### 1.2 Mermaid 图表：当前现状

- 仓库尚未安装 `mermaid` 依赖，代码库中无任何 Mermaid 渲染实现。
- 围栏代码块 ```` ```mermaid ... ``` ```` 目前按普通代码块渲染（折叠围栏 + 高亮/纯文本卡片 + 语言 chip）。

---

## 2. 功能范围与非目标

### 2.1 本轮覆盖（In Scope）

1. **Markdown 链接修复**
   - 修复 `linkUrlAt` 对以下形式的识别：
     - **引用式链接**：完整引用 `[文本][ref]`、大小写不敏感 `[文本][REF]`、折叠引用 `[文本][]`、快捷引用 `[文本]`；按 CommonMark 规则扫描文档内 `LinkReference` 定义（先定义者生效），未定义引用返回 `null`。
     - **裸 URL**：GFM 解析出的独立 `URL` 节点（排除 `Image` 的子节点）。
     - **左边界容错**：当 `pos` 恰好落在 `URL` / `Link` / `Autolink` 左边界时，补充 `resolveInner(pos, 1)` 探测（不扩大到链接外侧空白）。
     - **保持既有安全与交互契约**：协议白名单仍为 `src/utils/linkScheme.ts` 的 `http | https | mailto | tel`；文内锚点与笔记链接行为不变；Windows `Ctrl+左键`、macOS `Cmd+左键`，普通单击仍用于编辑；`preventDefault` 仅在动作实际执行时触发；不修改 `src-tauri/capabilities/` 与 CSP。
   - **视觉线索**：为 `Autolink` 与独立 `URL`（排除 `Image` 与 `LinkReference` 的 `URL`？注：`LinkReference` 内 `URL` 仍保留源码态避免干扰定义编辑）补 `.cm-md-link` 样式标记，保证“可点即有样式”；引用式链接的 `[ref]` 标签在实时渲染中保持原样以免误隐藏未定义标签（待后续需要再单独评估）。
   - **回归测试**：在 `scripts/verify-markdown-links.mjs` 中新增基于真实 `@codemirror/lang-markdown` 语法树的 `linkUrlAt` 用例，覆盖内联、带标题、尖括号目的地址、尖括号自动链接、裸 URL、各类引用式、未定义引用、图片排除、嵌套粗体、危险协议过滤与左右边界位置。

2. **Mermaid 围栏代码块渲染**
   - 首要验收场景：`sequenceDiagram` 时序图（含中文参与者与消息文案）。
   - 覆盖面（统一经由 `src/utils/livePreview/index.ts` 接入）：
     - 本地笔记「实时渲染」模式（`MarkdownSourceEditor` `livePreview: true, previewEditing: false`）：光标在块外显示 SVG；光标进入块内自动回退为真实可编辑的 CodeMirror 源码；点击图上「源码」按钮可将光标移入块内编辑。
     - 本地笔记「纯预览编辑」模式（`previewEditing: true`）：默认显示 SVG，不触发光标回退；提供本地视图切换（「源码」/「预览」）以便只读核对原文，不改写文档。
     - 只读视图（`MarkdownReadonlyView`：磁贴窗、关联目录只读预览）：默认显示 SVG，同样支持本地源码/预览切换。
     - 便签窗（`StickyNote`）：复用 `livePreview()`，自动获得相同能力。
   - **源码模式（`livePreview: false`）**：完全不挂载 `livePreview()`，始终显示原始 Markdown 围栏代码。
   - **文档不可变性**：绝对不把生成的 SVG 写回 `.md` 笔记内容。
   - **容错与回退**：空围栏、未闭合围栏、非顶层嵌套围栏（引用/列表内）、无效语法或渲染抛错时，不拖垮编辑器——解析失败或渲染失败在卡片内展示简洁错误提示与原始源码文本，且保留回到源码编辑的能力。
   - **异步安全**：按渲染版本号/实例销毁标记丢弃过期异步结果；切换笔记、修改源码、销毁 widget 后绝不向旧 DOM 写入。
   - **离线与安全**：依赖本地打包，按需 `import("mermaid")` 懒加载，不访问任何 CDN 或在线渲染服务；显式配置 `startOnLoad: false`、`securityLevel: "strict"`、`htmlLabels: false`；**不调用** `bindFunctions`；将返回的 SVG 文本经过 `DOMParser("image/svg+xml")` 解析与白名单清洗（移除 `script`、`foreignObject` 危险内容、`on*` 事件属性及 `javascript:`/`data:` 等危险 URI）后再 `document.importNode` 挂载，杜绝直接 `innerHTML` 注入；不放宽 Tauri CSP。
   - **主题适配**：随当前应用浅/深色背景选择 Mermaid 的 `default` 或 `dark` 主题（通过检测宿主元素计算背景亮度或 `document.documentElement` 主题状态），避免暗色背景下黑字不可读。

### 2.2 本轮不覆盖（Out of Scope）

- 云文档 HTML 预览（`CloudNoteEditor`）与知识图谱节点 HTML 预览
- AI 侧栏对话消息渲染
- DOCX / PDF / HTML 导出管线中的 Mermaid 渲染
- Tauri `capabilities`、CSP、协议白名单放宽
- 未经另行要求的 `git commit` / `git push`

---

## 3. 技术选型（Mermaid 依赖）

按项目既有约束（Tauri v2 + React 19 + TypeScript + Vite 7，严格 CSP `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:`）评估三个方案：

| 维度 | 方案 A：`mermaid@13.0.0`（官方最新主版本） | 方案 B：`mermaid@12.4.1`（上一代成熟分支） | 方案 C：CDN / 在线渲染服务 |
| --- | --- | --- | --- |
| 技术栈 | `mermaid@13.0.0`（npm 本地打包 + 动态 `import("mermaid")`） | `mermaid@12.4.1`（npm 本地打包 + 动态 `import("mermaid")`） | 外链脚本或远程 SVG 接口 |
| 为什么适合 | 2026-12-16 发布的 `latest` 官方重构版，零第三方运行时依赖，`@mermaid-js/core` 去 DOM 化，图类型按插件分包按需加载（core 约 111 kB gzip），默认 `securityLevel: "strict"` 且无 `eval` / 无 `dompurify` 耦合 | API 与历史文档生态极其丰富，2026-12-01 发布，长期验证充分 | 不适用：违反离线桌面端与严格 CSP 要求 |
| 开发难度 | 低（直接用 `mermaid.initialize` + `await mermaid.render(id, code)`，不依赖已移除的 `mermaidAPI`） | 低（同上调用方式） | 低 |
| 维护成本 | 低（无第三方依赖链漏洞面，后续小版本平滑升级） | 中（依赖 `d3`、`dompurify`、`cytoscape`、`katex`、`roughjs` 等 20 个间接依赖，包体更大） | 高（隐私泄露、断网不可用、被 CSP 拦截） |
| 目标地区可用性 | 完全离线，构建后随安装包分发，全球一致 | 完全离线，全球一致 | 受网络与地区访问影响 |
| 你得自己管的东西 | `npm` 依赖锁文件、本地 Vite 分包与严格 CSP 验证、v13 样式选择器（如不全局污染 `.mermaid`） | 同左 + 更大的构建体积与间接依赖审计 | 远程服务可用性与隐私合规 |
| 主要风险 | `13.0.0` 发布仅约 12 天，需重点实测 Vite 7 生产打包与 WebView2 下 `sequenceDiagram` 中文排版及 CSS 隔离 | 打包体积与冷启动解析成本明显高于 v13 | 违反需求（禁止 CDN/在线服务） |

**推荐：方案 A（`mermaid@13.0.0`）**。  
决定性理由：零第三方运行时依赖、图类型真正模块化按需加载、默认严格安全配置且与当前严格 CSP 高度契合；若在安装后实测 Vite 7 打包或 WebView2 真实渲染遇到阻塞性缺陷，再回退评估方案 B（`mermaid@12.4.1`）。

> **依赖安装前动作**：先确认并停止上一轮遗留的临时 Vite dev 进程（`npm run dev` / `vite.js`，监听 `127.0.0.1:8787`），避免影响安装或占用端口；不要误停其他会话进程或正在运行的 `qing-notepad.exe`。

---

## 4. 模块与文件改动计划

遵循 `scripts/verify-architecture.mjs` 规则（R1 无循环依赖、R2 stores 不直连宿主、R3 utils 不新增未登记 stores 依赖、R4 utils 不导入 components/plugin、R5 桶文件数量不增）：

1. **链接修复**
   - `src/utils/markdownLinks.ts`：增强 `linkUrlAt`（引用式 `LinkReference` 查找、独立 `URL` 节点支持、排除 `Image`、左边界容错）。
   - `src/utils/livePreview/decorations.ts`：为 `Autolink` 与独立 `URL` 补 `.cm-md-link` 样式（不改变已有 `verify:live-preview` 夹具）。
   - `scripts/verify-markdown-links.mjs`：新增真实 Lezer 语法树的 `linkUrlAt` 回归用例。
2. **Mermaid 渲染**
   - `package.json` / `package-lock.json`：新增 `mermaid` 依赖。
   - `src/utils/livePreview/mermaidRenderer.ts`（新，纯工具层，零 store/UI 依赖）：按需 `import("mermaid")` 单例初始化（`startOnLoad: false`、`securityLevel: "strict"`、禁用脚本/回调）、异步 `renderMermaidSvg(code, theme)`、基于 `DOMParser` 的 SVG 安全清洗。
   - `src/utils/livePreview/mermaidWidget.ts`（新）：`MermaidWidget`（继承 `WidgetType`），处理占位加载态、异步渲染防过期（generation token + `destroyed` 标记）、失败回退源码卡片、主题感知、轻量「源码/预览」交互按钮（`live` 模式下把光标移入块内，`editing`/`readonly` 模式下本地切换预览/源码）。
   - `src/utils/livePreview/mermaidField.ts`（新）：`collectMermaidSpecs(state, revealActive)` 与 `mermaidPreview({ revealActiveBlock })`（`StateField` 提供 `Decoration.replace({ block: true, widget })`），结构严格对齐 `tableField.ts`。
   - `src/utils/livePreview/decorations.ts`：对已被 `mermaidField` 接管渲染的顶层 `FencedCode`（language 为 `mermaid`、整行闭合、非空正文、非 revealed）跳过普通代码块装饰与代码高亮，避免 `ViewPlugin` 与 `StateField` 装饰重叠。
   - `src/utils/livePreview/index.ts`：挂载 `mermaidPreview({ revealActiveBlock })`。
   - `src/index.css`：新增 `.cm-md-mermaid-*` 样式（严禁污染全局 `.mermaid` 选择器），并确保 SVG 宽度自适应、可横向滚动不导致 `<body>` 溢出。
3. **测试与验收**
   - `src/utils/livePreview/__tests__/` 或 `scripts/verify-mermaid.mjs`：补充纯逻辑测试（spec 收集、坏图/空块/缩进/嵌套/reveal 回退、SVG 安全清洗去除 `script`/`on*`/`javascript:`）。
   - 保持 `test_temp/` 验证台更新，用独立样例（不写入用户真实笔记）验证链接与 Mermaid。

---

## 5. 验收标准

### 5.1 自动化检查

- `npm test` 通过
- `npm run verify:markdown-links` 通过（包含新增语法树 `linkUrlAt` 回归）
- `npm run verify:live-preview` 通过
- `node scripts/verify-architecture.mjs` 通过（R1–R5 全 PASS）
- `npm run verify:webview:status` 检查后完成 PowerShell 下 `npm run build` + MSVC 环境下 `npm run tauri -- build --no-bundle`

### 5.2 真实 WebView2 验收（`npm run verify:webview`）

- 遵循 `AGENTS.md`：`"ok": true`、`consoleErrors` 为空、`url: "http://tauri.localhost/"`、`"keptOpen": true`
- 用独立测试样例（绝不写入用户现有笔记）检查：
  1. 最小 `sequenceDiagram`（客户端 / 服务端 / 请求登录 / 返回结果）在 WebView2 中渲染出清晰 SVG，无裁剪、无乱码、无水平溢出
  2. 切换「源码」模式或光标进入块内时可恢复完整原始 Markdown 文本，文档内容不包含 `<svg`
  3. 无效 Mermaid 语法显示错误提示与源码，不崩溃、不影响后续正文渲染
  4. `Ctrl+左键` 对标准内联、带标题内联、尖括号自动链接、引用式、裸 URL 均能进入 `openMarkdownLink` 并发出正确 IPC（普通单击不触发跳转）；明确标注是否仅验证至 IPC 层
- 阅读 `local_img/webview-main.png` 及独立样例截图作为视觉验收证据
- 验收窗口按规约保持打开，不关闭 `qing-notepad.exe`

### 5.3 需如实报告为「未验证」的项

- Windows 宿主实际拉起系统默认浏览器（若仅验证到 `plugin:opener|open_url` IPC）
- 用户反馈时使用的原始失效链接样例（尚未提供）
- macOS `Cmd+左键` 真机行为
- 云文档 HTML 预览、AI 侧栏、导出 DOCX/PDF（不在本轮范围）
- 中文输入法（IME）与跨窗口拖拽/托盘行为

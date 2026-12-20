# 架构与性能审查：性能 / 内存 / 体验 / 布局 / 可维护性（2026-12-20）

范围：`src/`（255 个源文件，合计 84,711 行，其中 `src-tauri/src` 9,860 行）、`dist/` 构建产物、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/`。
方式：静态阅读 + 构建产物计量 + 两个纯函数模块的独立基准 + esbuild 体积实测。**未做**：真机 GUI 截图走查、React Profiler、多窗口进程内存采样（本机无桌面会话）。凡依赖运行时的结论均已标注「需真机复核」。

> 此前 `docs/review-performance-security.md`（2026-10-24）中的 P0-1/P0-2/P0-3/P0-4、P1-1/P1-2/P1-6 已在当前代码中落地，本报告不复列；只列当前仍成立的问题。

---

## 1. 结论速览（按优先级排序）

| 编号 | 优先级 | 主题 | 核心依据 | 预期收益 | 实施成本 | 风险 |
| --- | --- | --- | --- | --- | --- | --- |
| P1-1 | P1 | 正文与元数据同处 `noteStore`，每次按键触发全量订阅者重渲染 | `NoteEditor.tsx:456`、`noteStore.ts:147`、6 个整店/`notes` 订阅点 | 输入路径从 O(笔记数) 降到 O(1) | 中 | 中–高 |
| P1-2 | P1 | `CanvasView` 静态引入，TipTap/ProseMirror 进入首包 | `App.tsx:25`、`CanvasView.tsx:87`、`index-*.js` 2,693 KB min | 首包减约 400 KB 解析量 | 低 | 低 |
| P1-3 | P1 | 每个贴纸/磁贴/独立笔记窗口加载整份主包 | `main.tsx:3-7` 静态 import 全部窗口根 | 子窗口 JS 体积与冷开延迟显著下降 | 中 | 中 |
| P1-4 | P1 | 侧栏搜索一次预读最多 800 篇正文，模块级缓存无上限、无失效 | `noteSearch.ts:18-23`、`SidebarSearchPanel.tsx:29-33,107-136` | 内存上界可控，首次搜索 IO 可控 | 低 | 低–中 |
| P1-5 | P1 | 全局禁用 `contextmenu`，所有文本输入失去右键剪切/复制/粘贴 | `main.tsx:13`、全仓仅 8 处 `onContextMenu` | 恢复系统级输入预期 | 低 | 低 |
| P1-6 | P1 | 前端无自动化单元测试（0 个测试文件） | `package.json` 无 test 脚本；仅 Rust 131 个 `#[test]` + 33 个一次性脚本 | 为 P1-1 等重构提供回归网 | 中 | 低 |
| P2-1 | P2 | 笔记树/待办全量渲染，行组件非 memo、行对象每次重建 | `NoteTree.tsx:934`、`:117-120`、`TodoView.tsx:466` | 大库下过滤与按键只更新可见行 | 中 | 中 |
| P2-2 | P2 | 超长单文件集中（10 个文件 > 1,000 行） | 见 §3 P2-2 清单 | 降低改动的冲突面与认知成本 | 中 | 低–中 |
| P2-3 | P2 | 字号体系碎片，9–11px 文本合计 270 处 | `text-[11px]`×214、`text-[10px]`×54、`text-[9px]`×2 | 小字号可读性、视觉一致性 | 低–中 | 低 |
| P2-4 | P2 | 贴纸状态每 500ms 轮询 | `NoteEditor.tsx:175-182` | 去掉常驻 2Hz 定时唤醒 | 低 | 低 |
| P2-5 | P2 | 4 个未引用的 TipTap 依赖、`console.log` 残留、11 个无引用的 `__preview-*.tsx` | `package.json:60-66`、`App.tsx:1068`、`src/__preview-*` | 减少依赖升级面与死代码 | 低 | 低 |

---

## 2. P1 项详述

### P1-1　正文与元数据同处 `noteStore`，每次按键触发全量订阅者重渲染

**判断依据**

- `NoteEditor.tsx:435-458`：`handleMdChange` 每次输入都调用 `updateNote(noteId, { content: value, … })`。
- `noteStore.ts:147-157`：`updateNote` 对全部 notes 执行 `state.notes.map(...)`，生成新数组。
- 订阅点（Zustand 整店或无选择器解构）：
  - `App.tsx:169` 根组件订阅 `notes`；
  - `NoteTree.tsx:88` 整店解构，且 `:117-120` 的树构建 `useMemo` 依赖 `notes`；
  - `Sidebar.tsx:65`、`NoteTabBar.tsx:66`、`NoteEditor.tsx:87`、`SidebarSearchPanel.tsx:85` 均订阅 `notes`。
- 因此每个字符都会使 App 根组件、笔记树、侧栏、标签栏、编辑器组件函数整体重渲染一次；`NoteTree.tsx:934` 的 `rows.map(...)` 行又是由内联 `renderFolderRow/renderNoteRow` 产出（无 `memo`），`flattenNoteTree` 每次都返回新行对象。
- `App.tsx:763-767` 的索引保存 effect 也以 `notes` 为依赖，每键触发一次 `drainIndexSave` + `noteIndexFingerprint`。

**实测（独立基准，非浏览器）**

| 数据规模 | `buildNoteTree`+`flattenNoteTree` | `noteIndexFingerprint` |
| --- | --- | --- |
| 200 篇 / 20 文件夹 | 0.14 ms | 0.07 ms |
| 1,000 篇 / 40 文件夹 | 0.28 ms | 0.16 ms |
| 5,000 篇 / 80 文件夹 | 0.97 ms | 0.82 ms |

结论：纯算法不是主成本；主成本是 React 协调（App 子树 + 最多 rows 个行的虚拟 DOM 重建）以及随笔记数线性增长的分配。1,000 篇时树有 1,041 行、5,000 篇时 5,081 行。

**影响范围**：编辑器输入路径（主窗与独立笔记窗共享 `noteStore`）、笔记树、标签栏、侧栏搜索（若处于打开态，`buildSearchIndex` 以 `notes` 为依赖重建）、AI 写笔记路径。成本与笔记数、当前视图子树规模成正比。

**预期收益**：单次按键的 React 工作量从 O(笔记数 + 子树) 降到接近 O(1)；衍生收益是索引指纹计算仅在元数据变化时执行。量级需以真机 React Profiler 复核（未测）。

**实施优先级**：P1，建议在 P1-6（单测）建好之后动手。

**潜在风险**：中–高。`content` 的读取点分布在 `utils/ai/noteWrite.ts`、`utils/externalNotes.ts`、`utils/graph/noteSourceAdapter.ts`、`utils/noteSearch.ts`、`App.tsx:1127-1131` 导出路径、`plugin/bridge.ts:533`；一次性拆分易漏改。另外 `getFilteredNotes`（`noteStore.ts:383-401`）仍以 `n.content` 做搜索，拆出后语义会变化。

**建议做法（分两步，不要合并成一次大改）**

1. **止血**：`handleMdChange` 不再把 `content` 写入 `noteStore`（编辑器内已有 `mdContentRef`/`mdContent` 作为唯一来源）；仅在「标题为空且首次派生」时调用一次 `updateNote(id, { title })`。其余读取正文的路径改用现有的 `loadNoteContent(id)` 或编辑器句柄（`editorHandle.ts` / `noteFlush.ts`）。此步即消除每键重渲染，且不改变 store 形状。
2. **结构**：把正文迁出到独立模块（`Map<noteId, string>` 或非响应式缓存 + 按需读取），`noteStore.notes` 只保留元数据；`NoteTree` 的 `useMemo` 只依赖元数据字段。

**验证**：`npm run verify:webview` 回归输入、保存、切换标签、AI 写笔记、导出；理想情况补一组 Profiler 前后对比数据。

---

### P1-2　`CanvasView` 静态引入，TipTap/ProseMirror 进入首包

**判断依据**

- `App.tsx:105-114` 已把 `WorkspaceView`、`GraphPage` 设为 `lazy()`，但 `App.tsx:25` 对 `CanvasView` 是静态 import（2,910 行组件）。
- `CanvasView.tsx:87` 静态 import `CanvasRichTextEditor`，后者 `:2-9` import `@tiptap/react`、`@tiptap/starter-kit` 及 6 个扩展。
- 构建产物：`dist/assets/index-*.js` = 2,693 KB（min）/ 849 KB（gzip -9）；该文件内 `grep` 命中 `tiptap`、`prosemirror`、`motion`、`codemirror`、`marked`；`dist/assets/` 中不存在 Canvas 专属 chunk。
- esbuild 实测：实际被引用的 TipTap 集合 = 432 KB min / 135 KB gz。

**影响范围**：主窗冷启动、以及所有加载同一入口的窗口（见 P1-3）。

**预期收益**：首包解析/编译量减少约 432 KB（主包约 16%），仅对从未打开画布的用户即生效；画布首次打开时多一次本地 chunk 加载（内嵌资源，无网络）。

**实施优先级**：P1（收益确定、改动小）。

**潜在风险**：低。`CanvasView` 不持有跨视图共享单例；`App.tsx:1383-1384` 分支改为 `lazy` + `Suspense`，回退样式与 `GraphPage`/`WorkspaceView` 一致即可。需回归：画布首次进入的首帧、`canvas:write` 插件 API 的可用时机（若插件依赖画布已挂载，需要在 `Suspense` 解析后再注册）。

---

### P1-3　每个贴纸/磁贴/独立笔记窗口加载整份主包

**判断依据**

- `main.tsx:3-7` 静态 import `App`、`TileView`、`StickyNote`、`CanvasTileView`、`NoteWindowView`，在 `:74-100` 按 URL 参数条件渲染。Vite/Rollup 只能把它们打进同一个入口 chunk（即 2,693 KB 的 index 包）。
- 每个贴纸/磁贴/独立笔记窗口都是独立的 Tauri 窗口（独立 WebView2 进程），冷开时解析同一份 2.69 MB JS 与 162 KB CSS。

**影响范围**：贴纸、磁贴、画布磁贴、独立笔记窗口。内存与冷开延迟随常驻窗口数线性增长。

**预期收益**：把窗口根组件改为动态 import 后，Rollup 会按分支拆出各自 chunk；贴纸窗口只需加载 `StickyNote` 及其依赖（CM 编辑器子集），不再加载 Canvas/TipTap、Workspace、Graph、App 主体。具体体积以构建后 `dist/assets` 实测为准（未构建验证）。

**实施优先级**：P1（属于「内存占用」维度最直接的杠杆）。

**潜在风险**：中。
- 需要改为 `lazy()` + `Suspense`；首帧闪白需要沿用 `note-window-body` 的提前 class 思路（`main.tsx:62-64`）。
- 所有窗口共用 `index.html`，入口条件分支必须保持可静态判定（不能用运行时返回值决定 import 目标）。
- WebView2 进程本身的固定开销（每个窗口数十 MB 量级）不受前端改动影响，只能靠减少常驻窗口数解决，不在本次改动范围。

---

### P1-4　侧栏搜索一次预读最多 800 篇正文，模块级缓存无上限、无失效

**判断依据**

- `noteSearch.ts:18-23`：`MAX_BODY_READS = 800`、`MAX_BODY_CHARS = 200_000`。
- `SidebarSearchPanel.tsx:29-33`：`bodyCache` 为模块级 `Map`，生命周期等于页面生命周期；`:107-136` 以并发 6 分批读取，最多 800 篇。
- 无淘汰、无字节上限；索引 `buildSearchIndex(notes, bodyCache)` 的依赖是 `[notes, bodyVersion]`。

**影响范围**：大笔记库下首次打开搜索的内存与 IO。理论上界 800 × 200,000 字符 ≈ 1.6 亿字符（UTF-16 下约 320 MB 量级），实际笔记更短，但代码没有上界约束。

**预期收益**：内存可设硬上界（如 32 MB 或 128 篇 LRU）；首次搜索 IO 从「最多 800 次」降到「命中足够结果即止」。

**实施优先级**：P1（低成本、上界明确）。

**潜在风险**：低–中。需保证「能搜到正文」不回退：先按标题命中数决定是否继续读正文；对已命中的前 N 条截断读取。回归可用现有 `npm run verify:sidebar-search`。

---

### P1-5　全局禁用 `contextmenu`，所有文本输入失去原生右键菜单

**判断依据**

- `main.tsx:13`：`window.addEventListener("contextmenu", (event) => event.preventDefault())`。
- 全仓仅 8 处 `onContextMenu`（`NoteTree.tsx:779/863/928`、`NoteTabBar.tsx:662`、`TodoSidebar.tsx:514/563`、`WorkspaceSidebar.tsx:501`、`TreeContextMenu.tsx:69` 自身的阻止冒泡），均不在文本输入控件上。AI 聊天输入、侧栏搜索框、设置里的单行输入与重命名输入框右键无任何反应。

**影响范围**：全部文本输入场景，Windows 桌面用户的右键剪切/复制/粘贴/全选习惯失效。

**预期收益**：恢复系统级交互预期，尤其是 AI 对话输入以粘贴为主。

**实施优先级**：P1（体验影响直接、改动小）。

**潜在风险**：低。若改为「非可编辑目标才阻止」，需确认编辑器（contenteditable）在需要自绘菜单的位置的行为不变；建议用 `event.target.closest('input, textarea, [contenteditable="true"]')` 判断并放行原生菜单。

---

### P1-6　前端无自动化单元测试

**判断依据**

- `package.json` 无 `test` 脚本，devDependencies 无测试框架；`src/` 下无 `*.test.*` / `*.spec.*`。
- 现状依赖：33 个 `scripts/verify-*.mjs`（多数为静态断言或预览页脚本）+ `src-tauri` 131 个 `#[test]`；行为类验证集中在 `verify:webview`。

**影响范围**：纯函数模块（`noteTreeModel.ts`、`noteSearch.ts`、`markdown.ts`、`markdownStats.ts`、`noteIndexFingerprint.ts`、`storage.ts` 的路径/ID 校验、`i18n.ts` 键完整性）的任何重构都缺少秒级回归手段；P1-1 这类跨模块改造尤其需要。

**预期收益**：为重构建立基线；不改变运行包（vitest 仅 devDependency）。

**实施优先级**：P1（可维护性维度），建议与 P1-1 同批启动，先写测试再改 store。

**潜在风险**：低。注意 `tsconfig.json` 的 `include: ["src"]` 会把测试文件纳入 `tsc`，需同步调整 `include`/`exclude`。

---

## 3. P2 项详述

### P2-1　笔记树/待办全量渲染，行组件非 memo

- **依据**：`NoteTree.tsx:934` 直接 `rows.map`；行由内联 `renderFolderRow`/`renderNoteRow` 产出，`flattenNoteTree` 每次返回新对象，即使改为 `memo` 子组件也会因为 `row` 引用变化而失效。`TodoView.tsx:466` 同样全量 `filteredTodos.map`。
- **影响**：与 P1-1 叠加。1,000 篇 → 1,041 行，5,000 篇 → 5,081 行（实测）。
- **收益**：过滤输入（树以 `searchQuery` 为依赖）和按键时只处理可见行。
- **风险**：先做「行组件 `memo` + 键控」风险低；虚拟化会触及现有 roving tabindex、拖拽重排、滚动定位（`revealedNoteIdRef` 逻辑），风险中，应单独一批并配 `verify:webview`。

### P2-2　超长单文件集中

当前规模前 10（行数）：`index.css` 4,534、`i18n.ts` 3,208、`CanvasView.tsx` 2,910、`plugin.rs` 2,668、`storage.ts` 2,191、`vault.rs` 1,953、`SettingsModal.tsx` 1,826、`CloudNoteEditor.tsx` 1,798、`aiStore.ts` 1,489、`App.tsx` 1,461。

- **依据**：单文件行数；`index.css` 另有 40 处 `!important`；`i18n.ts` 为单张 3,208 行翻译表。
- **收益**：降低改动冲突面；`i18n` 按域拆分后 re-export 可保持现有 API 不变。
- **风险**：大爆炸式重构会引入回归；建议只在「本就要改该文件」时顺带拆分，不单独立项。

### P2-3　字号体系碎片，小字号占比高

- **依据**（`src/**/*.tsx` 统计）：

| 写法 | 次数 |
| --- | --- |
| `text-xs`（12px） | 304 |
| `text-sm`（14px） | 122 |
| `text-[11px]` | 214 |
| `text-[10px]` | 54 |
| `text-[13px]` | 47 |
| `text-[12px]` | 3 |
| `text-[9px]` | 2 |

- **判断**：主题 token 已比较完整（`index.css` 84 个 CSS 变量、对比度有 `verify-contrast` 审计），但字号没有收敛为离散阶梯；9–11px 共 270 处，在 100% 缩放下低于常见桌面辅助文本下限（12px 左右），在 125%/150% 系统缩放下更易发虚。
- **建议**：定义 3–4 档字号 token（如 11px 仅限徽标/角标，辅助信息 ≥12px），把 9/10px 归并到 11 或 12px；在 `verify-ui-polish.mjs` 加一条「禁止新增 `text-[Npx]`」的静态断言。需截图回归，顺序放在功能项之后。
- **风险**：低（纯样式）；可能改变若干紧凑栏的换行，需用宽/窄两档窗口检查。

### P2-4　贴纸状态每 500ms 轮询

- **依据**：`NoteEditor.tsx:175-182` 每 500ms 调 `isStickyOpen(activeNoteId)` 并 `setStickyOpen`。
- **影响**：编辑期常驻 2Hz 定时器与状态比较。
- **收益**：改为贴纸窗口创建/关闭时 `emit` 事件、主窗 `listen`，或至少在窗口 `blur` 时暂停。收益量级小，但去掉一个常驻定时器。
- **风险**：低；需覆盖贴纸窗口异常退出（未发关闭事件）时的兜底。

### P2-5　依赖与遗留代码清理

- `package.json` 中 `@tiptap/extension-image`、`@tiptap/extension-task-list`、`@tiptap/extension-task-item`、`@tiptap/extension-placeholder` 在 `src/` 无引用（grep 0 命中）；它们没有进入运行包，但增加依赖升级面。
- `App.tsx:1068` 有 `console.log("[import] saved", …)` 调试输出。
- `src/__preview-*.tsx` 共 11 个文件 1,443 行，未被任何脚本或入口引用，但仍被 `tsconfig.json` 的 `include: ["src"]` 纳入类型检查。

---

## 4. 已核验为良好的现状（无需重复处理）

- **安全边界**：`tauri.conf.json` 已配置完整 CSP（含 `worker-src blob:`、`wasm-unsafe-eval`）；`capabilities/default.json` 的 `fs:scope` 已去掉通配符，收为 `$RESOURCE/$EXE/$APPDATA`；`opener:allow-open-path` 同样受限。
- **启动与索引**：`storage.ts:930-976` 启动只读 `index.json`/备份，仅对索引缺失的 id 才读正文；`saveNoteIndex` 有串行写链，`App.tsx:723-761` 有指纹闸门与指数退避重试。
- **Rust 稳定性**：生产路径 `unwrap/expect` 仅 2 处（`lib.rs:321/361`），其余 154 处在测试模块内；已有 131 个 Rust 测试。
- **错误兜底**：`RootErrorBoundary` + `PanelErrorBoundary` 两层，启动期模块错误有独立展示（`main.tsx:19-47`）。
- **文档**：`docs/decisions-*.md` 与 `topics/` 覆盖面完整，多数设计取舍可追溯。

---

## 5. 关键假设与需要补充的材料

1. **典型数据规模未知**（影响 P1-1、P1-4、P2-1 的实际优先级）：本报告按「约 1,000 篇笔记、常驻 1–3 个子窗口」估算；若实际以数百篇为主，P2-1 可降级。
2. **缺少真机 Profiler / 内存数据**：P1-1 的收益量级、P1-3 的每窗口内存节省、P1-4 的峰值内存，均需在真实 WebView2 上用 DevTools 或任务管理器采样确认。
3. **缺少界面截图/走查**：布局与美观度的判断基于源码（字号分布、token 化程度、`!important` 数量、对比度审计脚本存在），未做像素级走查；P2-3 的改法需要真机截图比对。
4. **产品层面的取向**：右键菜单是「整体交给原生」还是「为编辑器提供自绘菜单」，取决于是否计划支持多平台（见 `docs/decisions-multiplatform.md`）；移动端/触屏下 `contextmenu` 策略不同。
5. **P1-2 的 `canvas:write` 插件 API 时序**：需确认画布改为懒加载后，插件调用 `canvas:write` 是否依赖画布组件已挂载；若依赖，需要确定「未挂载时排队」或「打开画布后注册」的语义。

---

## 6. 建议实施批次

1. **批次 A（低风险、可立即做）**：P1-2 画布懒加载 → P1-5 右键菜单放行 → P2-5 清理。每项一次提交，跑 `npm run build` + `verify:webview`。
2. **批次 B（搜索与窗口）**：P1-4 搜索缓存上限与按需读取 → P1-3 窗口入口拆包（体积以构建产物核对）。
3. **批次 C（输入路径重构）**：P1-6 引入 vitest 并先覆盖 5 个纯函数模块 → P1-1 第一步止血（停止按键写 content）→ 第二步 store 拆分 → 视数据决定 P2-1。
4. **批次 D（体验收口）**：P2-4 贴纸事件化、P2-3 字号收敛、P2-2 随改随拆。

每批之间以真机 Profiler 或构建产物数据复核收益，不达标不进入下一批。

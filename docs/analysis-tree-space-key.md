# 资源管理器内联重命名无法输入空格、空格/回车误触文件夹展开收缩 —— 问题分析与修复方案

> 范围：侧栏「资源管理器」文件树的内联重命名与树级键盘事件。
> 基线：`main` @ `41f0113`（v0.9.8 之后）。本文只给分析与修复方案，未改业务代码。
> 关联文档：`docs/decisions-file-tree.md`（树结构与键盘模型）、`docs/decisions-sidebar-fold-toggle.md`（折叠状态）。

---

## 1. 问题现象

| 操作 | 期望 | 实际 |
| --- | --- | --- |
| 右键文件夹 → 重命名，输入 `项目 A`（按空格） | 名称中间出现空格 | **空格打不进去**；同时该文件夹**立刻折叠或展开**（当前选中的文件夹被折叠，未选中的被选中并展开） |
| 侧栏顶部「新建文件夹 / 新建子文件夹」后自动进入命名，输入带空格的名称 | 可输入空格并回车保存 | 同上：空格键被吞，新文件夹被折叠/展开 |
| 右键笔记 → 重命名，标题里按空格 | 空格进入输入框 | 空格被吞；并且触发该笔记被打开（切换活动标签/预览） |
| 重命名输入框内按 Enter | 提交并结束编辑 | 名称提交了，但紧接着树级 Enter 处理又跑一遍：当前文件夹被折叠，或当前文件夹被重新选中/强制展开 |
| 文件夹/笔记行本身获得焦点后按空格 | 激活该行（设计行为） | 正常，应保留 |
| 输入法组合态（如中文拼音）按空格/回车 | 上屏候选词 | 也会被树级处理器抢走，提前提交/切换 |

---

## 2. 原因分析

### 2.1 树级键盘处理器挂在整个滚动容器上，且不区分事件来源

`src/components/Layout/NoteTree.tsx:322-365`：

```ts
const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
  const rowElement = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-tree-row]");
  if (!rowElement) return;
  ...
  switch (event.key) {
    case "Enter":
    case " ":
      event.preventDefault();
      if (row.kind === "folder") handleSelectFolder(row);
      else handleSelectNote(row.note);
      break;
    ...
```

该处理器绑在 `role="tree"` 的滚动容器上（`NoteTree.tsx:887-891`）。它只用 `closest("[data-tree-row]")` 找所在行，**不判断 `event.target` 是不是行元素本身，也不排除 input / textarea / contenteditable**。因此树行内部的任何后代元素（包括重命名输入框）冒泡上来的按键都会进入 `case "Enter" / " "`：

- `event.preventDefault()` 把空格/回车从输入框手里抢走 → 空格永远进不了 `input.value`。
- 随后按该行类型执行 `handleSelectFolder(row)` 或 `handleSelectNote(row.note)`。

### 2.2 为什么表现成「文件夹自动展开或收缩」

- 文件夹行：`handleSelectFolder`（`NoteTree.tsx:258-277`）：

  ```ts
  if (activeCategoryId === activeId) {
    if (!forceExpand) toggleFolder(folderId);   // 已选中 → 切展开态
    return;
  }
  setActiveCategoryId(folderId);
  ensureExpanded(folderId);                     // 未选中 → 选中并强制展开
  ```

  - 文件夹正在重命名时通常已是选中项（新建文件夹时 `addCategory` 会把 `activeCategoryId` 设为新 id，`noteStore.ts:192-210`；右键重命名选中项同理），所以按空格走到 `toggleFolder`：`expandedFolderIds === null` 时切成「除它外全部展开」（=把它折叠），否则在数组中增删 id（展开 ↔ 折叠）。
  - 右键重命名一个未选中的文件夹时，空格会把它设为选中并强制展开。
  - 搜索/标签过滤生效时 `forceExpand` 为真，不会切换折叠，但空格仍被吞、选中态仍可能被改。
- 笔记行：`handleSelectNote`（`NoteTree.tsx:280-288`）执行 `openTab(preview)` + `onOpenNote`，所以重命名非当前笔记时按空格会切走活动笔记。

### 2.3 内联重命名输入框没有阻止冒泡，也未处理输入法组合

两处输入框（文件夹 `NoteTree.tsx:772-787`，笔记 `:855-871`）的 `onKeyDown` 只处理 Enter/Escape：

```tsx
onKeyDown={(event) => {
  if (event.key === "Enter") finishRename();
  if (event.key === "Escape") { setEditingFolderId(null); setEditingName(""); }
}}
```

- 未调用 `event.stopPropagation()`，Enter/Escape 以外的键（空格）与 Enter 本身都继续冒泡到树容器。
- 未检查 `event.nativeEvent.isComposing` / `keyCode === 229`，输入法确认候选时的 Enter/Space 会被当成树命令。
- Enter 的双重效果：输入框先 `finishRename()` 提交名称，事件继续冒泡到 `handleTreeKeyDown` 再执行一次 `handleSelectFolder`，于是「刚改完名，文件夹被折叠 / 选择被切走」。
- 新建文件夹的自动命名入口（`NoteTree.tsx:369-385`、`Sidebar.tsx:150-154`）同样渲染这枚输入框，所以问题覆盖全部「文件夹命名」场景；`finishRename` 的 `trim()` 只裁首尾，不禁止中间空格，说明业务语义本身是允许空格名称的。

### 2.4 事件流示意

```
input[rename].keydown(" ")
  └─ input onKeyDown：未命中 Enter/Escape，不做任何事，也未 stopPropagation
       └─ 冒泡到 div[role="tree"] onKeyDown = handleTreeKeyDown
            ├─ closest("[data-tree-row]") 命中该行（输入框的祖先）
            ├─ case " ": event.preventDefault()  ← 空格被吞，输入框收不到字符
            └─ row.kind === "folder" → handleSelectFolder(row) → toggleFolder / ensureExpanded
                                      → row.kind === "note" → handleSelectNote(note) → 打开标签
```

---

## 3. 影响范围

- **直接受影响**：
  - 资源管理器文件夹重命名（右键菜单）、新建文件夹、新建子文件夹后的内联命名：名称无法包含空格，且按键会切换折叠态/选中态。
  - 资源管理器笔记重命名：标题无法包含空格，且空格会触发打开该笔记；Enter 提交后事件继续冒泡影响树选中。
  - 输入法组合期间的空格/回车提交（中文等 IME 用户）。
- **不受影响**：
  - 文件树行本身的键盘操作（`↑ ↓ ← →`、行聚焦后的 Enter/Space 激活、`Delete` 删除笔记）——修复时必须保留这些行为。
  - 编辑器正文、搜索框、其他弹窗输入（各自独立处理键盘）。
  - 鼠标点击选择/折叠、拖拽移动、右键菜单其他项。
- **数据层面**：名称本身仍按用户输入保存，不会产生脏数据；但用户因打不出空格可能用无空格名或放弃改名；Enter 后的折叠/选中跳变会打断连续整理目录的操作。

---

## 4. 修复思路

原则：**树级键盘命令只响应「行元素自身」获得焦点时的按键；表单控件内的按键完全归输入框；输入法组合期间不触发任何命令；不改变鼠标与行键盘的既有语义。**

### 4.1 树级处理器加来源守卫（根治）

`src/components/Layout/NoteTree.tsx::handleTreeKeyDown` 开头增加：

```ts
const isEditableTarget = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  return Boolean(el.closest("input, textarea, select, [contenteditable='true']"));
};

const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
  const target = event.target as HTMLElement | null;
  const rowElement = target?.closest<HTMLElement>("[data-tree-row]");
  if (!rowElement || !target) return;
  // 只处理行元素自身聚焦时的按键：行内输入框/后续新增的可聚焦子控件的事件一律放行。
  if (target !== rowElement) return;
  if (isEditableTarget(target)) return;
  // 输入法组合期间（拼音选词等）不响应 Enter/Space/方向键。
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  ...
```

说明：

- `target !== rowElement` 已经能挡住当前两枚重命名输入框（事件目标为 `<input>`）；保留 `isEditableTarget` 作为防御层，避免以后在行内加入可聚焦子元素时回归。
- 行本身 `tabIndex` 可聚焦（`NoteTree.tsx:742`、`:826`），聚焦时 `event.target === rowElement`，原有 `case "Enter"/" "`、方向键逻辑保持不变。
- 方向键同理：输入框里按 ← → 不应折叠树，这一守卫同时修掉该潜在问题。
- 不要把监听从容器挪到每一行（会复制大量监听且动态行需要重绑）；容器级保留，只收窄「事件来源」。

### 4.2 两处内联输入框：阻止冒泡 + 输入法保护

文件夹输入框（`NoteTree.tsx:778-784`）与笔记输入框（`:862-868`）统一改为：

```tsx
onKeyDown={(event) => {
  event.stopPropagation(); // 输入框内的键不再进入树级键盘模型
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (event.key === "Enter") {
    event.preventDefault();
    finishRename(); // 笔记为 finishNoteRename()
  } else if (event.key === "Escape") {
    event.preventDefault();
    setEditingFolderId(null);
    setEditingName("");
  }
}}
```

- 空格不拦截、不 `preventDefault`，交给 `<input>` 原生输入。
- Enter 仍走既有提交路径；Escape 仍是取消。`finishRename` 在 Enter 后卸载输入框，冒泡被 `stopPropagation` 截断，不再触发折叠/切换。
- `onBlur` 提交逻辑保持不变（点击别处提交）。
- 建议提一个共用的小函数 `stopTreeShortcutBubble(event)` 或复用同一段处理器，避免两处漂移。

### 4.3 可选增强（非必须，建议同卡评估）

- 提交/取消后把焦点还给该行（`rowRef.focus()`），这样连续键盘操作不会丢焦点到 `body`；但会改变现有「提交后焦点落空」的行为，需在验收里明确，不当作本次必须项。
- 行聚焦时若未来新增 `F2` 重命名（`decisions-file-tree.md` 默认假设提到过），同样从行元素进入编辑并自动聚焦输入框，天然受本守卫保护。

### 4.4 不建议的改法

- 只在输入框里 `preventDefault` 而不 `stopPropagation`/不改容器守卫：Enter 仍会触发树命令；且方向键、未来新增快捷键仍会误触。必须两层都做（容器守卫是根治，输入框 stopPropagation 是第二道）。

---

## 5. 涉及模块或文件

| 文件 | 位置 | 现状 | 改动 |
| --- | --- | --- | --- |
| `src/components/Layout/NoteTree.tsx` | `322-365` `handleTreeKeyDown` | 容器级处理，仅按 `closest` 找行，无来源/输入法判断 | 要求 `event.target === rowElement`；排除可编辑元素；过滤 `isComposing/keyCode 229` |
| `src/components/Layout/NoteTree.tsx` | `772-787` 文件夹重命名 `<input>` | `onKeyDown` 只处理 Enter/Escape，不阻止冒泡 | `stopPropagation()` + 输入法判断 + `preventDefault` |
| `src/components/Layout/NoteTree.tsx` | `855-871` 笔记重命名 `<input>` | 同上 | 同上（调用 `finishNoteRename`） |
| `src/components/Layout/NoteTree.tsx` | `258-277` `handleSelectFolder`、`280-288` `handleSelectNote` | 点击/行激活语义 | 不改；修复后不再被输入框按键触达 |
| `src/components/Layout/NoteTree.tsx` | `887-901` 树容器 `onKeyDown` | 绑定 `handleTreeKeyDown` | 不改绑定位置 |
| `src/components/Layout/Sidebar.tsx` | `150-154` `handleCreateCategory` | 新建文件夹触发自动命名 | 不改；自动命名输入框复用同一修复 |
| `src/stores/noteStore.ts` | `192-210` `addCategory`、`213-218` `updateCategory` | `trim()` 保留中间空格，新建即选中 | 不改（确认空格名是合法输入） |
| `src/utils/noteIndexFingerprint.ts` | `53-57` | 文件夹名参与指纹 | 不改；重命名落盘链路见 `docs/analysis-tree-index-persistence.md` |

无需改 `i18n.ts`、样式或持久化格式；无需新增依赖。

---

## 6. 验证步骤

### 6.1 类型与构建

1. `npx tsc --noEmit`（PowerShell 被执行策略拦时可按仓库约定改用 `node ./node_modules/typescript/bin/tsc --noEmit`）。
2. `npm run verify:webview:status`；`0` 或 `2` 先 `npm run verify:webview:close`。
3. PowerShell 下 `npm run build`（Git Bash 小写盘符会破坏 `@/assets` glob）。
4. 加载 MSVC 环境后 `npm run tauri -- build --no-bundle`。
5. `npm run verify:webview`。

### 6.2 真实 WebView2 必测用例

| # | 步骤 | 期望 |
| --- | --- | --- |
| 1 | 右键文件夹 → 重命名，输入 `项目 A 2026` | 输入框完整显示空格；期间该文件夹 `aria-expanded` 不变；其他行的选中态不变 |
| 2 | 接用例 1 按 Enter | 名称提交为 `项目 A 2026`；输入框关闭；**文件夹折叠态不变**；选中态不变；重启后名称保留 |
| 3 | 点击「新建文件夹」，直接输入 `新 文件夹` 并回车 | 名称含空格；不会被折叠；重启后存在 |
| 4 | 选中文件夹内右键 → 新建子文件夹，命名含空格 | 同上，且父文件夹保持展开 |
| 5 | 右键笔记 → 重命名，标题输入 `周报 Q4 终稿` | 空格可输入；不会切走当前活动笔记、不会新开标签 |
| 6 | 文件夹重命名中按 Esc | 取消改名，名称与展开态都不变（修复后不再冒泡触发折叠） |
| 7 | 键盘聚焦文件夹行（Tab 到该行）按空格 | 仍按原设计激活/折叠该文件夹 |
| 8 | 键盘聚焦笔记行按 Enter / 空格 | 仍打开该笔记；`↑ ↓ ← →` 仍工作 |
| 9 | 行聚焦按 `Delete` 删除笔记 | 行为不变（含输入框内按 Delete 只删字符、不删笔记） |
| 10 | 微软拼音组合态输入名称，按空格选词、按 Enter 上屏 | 候选词正常上屏；不触发树折叠、不提前提交；确认后再按 Enter 才提交 |
| 11 | 点击别处触发 `onBlur` 提交 | 仍能提交名称，且不误触发行点击逻辑 |

### 6.3 可自动化的断言建议

若扩展 `scripts/verify-webview.mjs` 或验收探针，用 CDP 对聚焦的输入框派发 `keyDown/keyUp`（`key: " "`, `code: "Space"`），断言：

- `document.activeElement.value` 增加一个空格；
- 该文件夹行 `aria-expanded` 与派发前相同；
- `[data-tree-row][aria-selected="true"]` 未变；
- Enter 提交后行文本包含空格，且 `aria-expanded` 仍为提交前的值；
- 对照用例：聚焦行本身（非输入框）派发 Space 后 `aria-expanded` 翻转（证明原有键盘模型未被破坏）。

---

## 7. 风险与注意事项

| 风险 | 说明 | 应对 |
| --- | --- | --- |
| 过度拦截导致行键盘失效 | 若把容器 `onKeyDown` 整段判空或改成 `if (target !== currentTarget) return`，焦点在行上时也会被判非法（行是容器后代） | 比较对象是 `rowElement`（`closest` 结果），不是 `event.currentTarget`；回归用例 7/8 |
| 行内后续新增可聚焦元素 | 如置顶图标按钮、折叠箭头改成可聚焦按钮 | 保留 `isEditableTarget` 守卫；新增交互控件时各自 `stopPropagation` 或确认不触发树命令 |
| 输入法兼容 | 不同 IME 的 `isComposing`/`keyCode 229` 表现略有差异，WebView2 与硬件键盘组合需手测 | 两个条件都判；把用例 10 列为发布前手测项 |
| Enter 提交与 `onBlur` 双触发 | `finishRename` 已被 `if (!targetId) return` 做成幂等，二次调用为空操作 | 不改动该幂等前提；不要在 `finishRename` 前新增副作用 |
| 焦点落空 | 提交后输入框卸载，焦点可能回到 `body`，连续键盘整理目录需重新 Tab | 本次按「不加行为变化」处理；可选增强若要还焦点，单独验收 |
| 与索引保存问题叠加 | 名称已提交但因 `notes/index.json` 回退问题重启复原，容易被误判为本问题没修好 | 两卡分开验收；持久化问题按 `docs/analysis-tree-index-persistence.md` 单独修复与验证 |
| Escape 取消时输入法正在组合 | 组合态 Esc 用于取消候选而非取消改名 | 组合态由守卫直接返回，不执行取消；组合结束后再按 Esc 才取消 |

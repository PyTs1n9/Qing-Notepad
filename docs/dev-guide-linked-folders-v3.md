# 链接文件夹 v3 — 开发文档

日期：2026-12-24
分支：`new-architecture`（从 `main` @ `v0.9.9` 切出）
设计记录：[decisions-linked-folders-v3.md](decisions-linked-folders-v3.md)
人为验收路径：[manual-test-linked-folders-v3.md](manual-test-linked-folders-v3.md)（第 7 节含自动化预验收记录）

## 1. 目标与范围

给青记增加「链接外部文件夹」能力：用户添加若干本地文件夹到常驻列表，在侧栏以树的形式浏览并直接编辑其中的 Markdown 文本，保存写回原文件。

硬约束：

1. **内置笔记库冻结**：不改内置笔记存储、保存、索引与侧栏树。
2. **多入口单视图**：导入 = 追加到列表，不自动切换当前视图。
3. **默认直接可编辑**：只读是每文件夹可选开关。
4. **管理操作独立成页**：侧栏只有一个位置切换器 + 树。
5. **不引入 SQLite**：清单为 `data/linked-folders.json`。

## 2. 架构

```text
┌─ React ─────────────────────────────────────────────┐
│ Sidebar header: LocationSwitcher (DropdownMenu)      │
│   ├─ 内置笔记 → 既有 Sidebar 内容（不改）            │
│   └─ 链接文件夹 → LocalFolderTree（按需枚举）        │
│                                                      │
│ LinkedFoldersPage（覆盖层）: 添加/移除/只读开关      │
│                                                      │
│ NoteTabBar: 内置标签 + source:"local" 标签           │
│   └─ 活跃 local 标签 → LocalDocView（编辑器）        │
│     活跃 builtin 标签 → NoteEditor（保持挂载，仅隐藏）│
│                                                      │
│ linkedFoldersStore  — 文件夹列表 / 当前视图          │
│ localDocsStore      — 打开的外部文档与缓冲/冲突       │
│ folderTreeStore     — 每文件夹的目录页缓存           │
└──────────────────────────────────────────────────────┘
            │ invoke (linked_*)
┌─ Rust: linked_folders.rs ────────────────────────────┐
│ linked_folders_list / add / remove / set_current     │
│ linked_folders_set_read_only / pick                  │
│ linked_folders_list_dir / read / write               │
│ 读写 data/linked-folders.json（Mutex 串行 + 原子替换）│
│ 文本读写：UTF-8/BOM/GB18030、LF/CRLF、sha256 revision │
│ 原子替换：同目录临时件 → sync → rename                │
└──────────────────────────────────────────────────────┘
```

## 3. 数据文件

`<data>/linked-folders.json`：

```json
{
  "version": 1,
  "current": "builtin",
  "folders": [
    {
      "id": "lf-0123456789abcdef",
      "path": "D:\\Notes",
      "name": "Notes",
      "addedAt": 1766550000000,
      "readOnly": false
    }
  ]
}
```

- `current`：`"builtin"` 或某个文件夹 id。
- 文件夹 id：`lf-` + FNV-1a 64 位（对规范化、小写、反斜杠路径）。
- 文件缺失视为空清单；JSON 无法解析或版本高于 1 时返回错误，绝不按空清单覆盖。
- 写入方式：唯一临时文件 + `sync_all` + `rename`，全程由进程内 `Mutex` 串行。

## 4. 命令契约

错误统一序列化为 `{ "code": "...", "message": "..." }`。

| 命令 | 入参 | 返回 | 错误码 |
|---|---|---|---|
| `linked_folders_list` | — | `{ current, folders: LinkedFolder[] }` | `LINKED_STATE_CORRUPT`、`LINKED_STATE_VERSION`、`LINKED_IO` |
| `linked_folders_add` | `path` | 同上（幂等，重复路径返回原状态） | `LINKED_INVALID_PATH`、`LINKED_NOT_FOUND`、`LINKED_RESERVED_PATH` |
| `linked_folders_remove` | `id` | 同上；移除当前项回退到 `builtin` | `LINKED_IO` |
| `linked_folders_set_current` | `current` | 同上 | `LINKED_INVALID_PATH` |
| `linked_folders_set_read_only` | `id`, `readOnly` | 同上 | `LINKED_NOT_FOUND` |
| `linked_folders_pick` | — | `string \| null` | 取消返回 `null` |
| `linked_folders_list_dir` | `folderId`, `relDir` | `DirEntry[]` | `LINKED_NOT_FOUND`、`LINKED_OFFLINE`、`LINKED_INVALID_PATH` |
| `linked_folders_read` | `folderId`, `relPath` | `TextDoc` | 同上 + `LINKED_TOO_LARGE`(>8MiB)、`LINKED_BINARY`、`LINKED_UNSUPPORTED_ENCODING` |
| `linked_folders_write` | `folderId`, `relPath`, `content`, `expectedRevision` | `TextDoc` | 同上 + `LINKED_READ_ONLY`、`LINKED_CONFLICT`、`LINKED_MIXED_EOL` |

类型：

- `LinkedFolder`：`{ id, path, name, addedAt, readOnly, exists }`（`exists` 为运行时检查）。
- `DirEntry`：`{ name, relPath, isDir, isNote, size, modifiedMs }`，`relPath` 用 `/` 分隔。
- `TextDoc`：`{ content, encoding, eol, mixedEol, revision, size, modifiedMs }`。

行为约定：

- `list_dir` 只读一层；跳过隐藏项、`node_modules`、`__pycache__`、符号链接；目录在前、名称不区分大小写排序；单次上限 2000 项。
- `isNote`：扩展名 `.md` / `.markdown` / `.txt`（大小写不敏感）。
- `read` / `write` 路径必须落在该文件夹规范化根内（`..`、绝对路径、盘符、ADS、越界符号链接一律 `LINKED_INVALID_PATH`）。
- `write` 先读原文件计算 sha256，与 `expectedRevision` 不一致返回 `LINKED_CONFLICT`；混用换行返回 `LINKED_MIXED_EOL`；编码沿用原文件。
- 拒绝登记：数据根及其祖先/后代、磁盘根目录、非目录。

## 5. 前端状态

| Store / 模块 | 职责 |
|---|---|
| `linkedFoldersStore` | `{ folders, current, loaded, error }`；`load / addFolder / removeFolder / setCurrent / setReadOnly / refresh`。`addFolder` 不改变 `current`。 |
| `localDocsStore` | 打开的外部文档：`{ content, savedContent, revision, encoding, eol, mixedEol, readOnly, status, conflict, saving }`；`openDoc / closeDoc / updateContent / saveDoc / reloadDoc / resolveConflict / flushAll`。 |
| `localTreeStore` | 每文件夹每目录的 `DirEntry[]` 缓存与 `loading / error`；`loadDir / refreshDir / reset`。 |
| `tabStore`（扩展） | 标签增加 `source?: "builtin" \| "local"` 与 `activeLocalId`；`openLocalTab / restoreLocalTabs`；`pruneMissing` 只修剪内置标签。 |
| `ui-state.json`（扩展） | 追加 `localTabs?: string[]`、`activeLocalTab?: string \| null`，旧字段保持原义。 |

文档键：`local:<folderId>:<relPath>`（与标签 id 同值）。`localDocsStore` 以该键索引。

保存策略：显式 Ctrl+S / 保存按钮；编辑后 1500ms 空闲自动保存；冲突时暂停自动保存并显示冲突条（重新加载磁盘版本 / 用本地版本覆盖）；只读文件夹不自动保存。

## 6. 文件清单

新增：

- `src-tauri/src/linked_folders.rs`（清单、目录枚举、文本读写与单测）
- `src/types/linkedFolders.ts`
- `src/utils/linkedFolders/client.ts`、`paths.ts`、`client.test.ts`
- `src/stores/linkedFoldersStore.ts`、`localDocsStore.ts`、`localTreeStore.ts`（及单测）
- `src/components/LinkedFolders/LocationSwitcher.tsx`、`LocalFolderTree.tsx`、`LinkedFoldersPage.tsx`、`LocalDocView.tsx`
- `src/components/Layout/NoteTabBar.tsx` 适配 local 标签

修改（最小化）：

- `src-tauri/src/lib.rs`：注册模块与命令。
- `src/stores/tabStore.ts`：local 标签支持与 `activeLocalId`。
- `src/components/Layout/Sidebar.tsx`：头部切换器 + 当前为文件夹时渲染 `LocalFolderTree`；内置分支逻辑不动。
- `src/components/Layout/NoteTabBar.tsx`：local 标签标题/激活/关闭确认。
- `src/App.tsx`：挂载 `LinkedFoldersPage`；活跃 local 标签时渲染 `LocalDocView` 并隐藏 `NoteEditor`；退出前 flush 本地文档；持久化 local 标签。
- `src/utils/storage.ts`：`StoredUiState` 增加可选 `localTabs` / `activeLocalTab`（向后兼容）。
- `src/utils/i18n/parts/editor.ts`：新增 `linked*` 双语文案。
- `src/components/Editor/NoteEditor.tsx`：仅当 `activeLocalId` 非空时让出键盘快捷键（不改保存逻辑）。

## 7. 阶段与验收

阶段划分以「一次提交可独立验收」为准。第 1 阶段在实现中合并了原 S1/S2（浏览与编辑共用一套标签、存储与视图，拆开只会提交不可用的中间态），原 S3 的收尾项顺延为第 2 阶段。

| 阶段 | 范围 | 验收 |
|---|---|---|
| 阶段 1 · 链接文件夹核心 | Rust 清单/目录枚举/读写命令（`linked_folders.rs`）；`linkedFoldersStore` / `localDocsStore` / `localTreeStore`；`LocationSwitcher`；`LinkedFoldersPage`；`LocalFolderTree`；`LocalDocView`（可编辑、自动保存、Ctrl+S、冲突条、只读）；标签栏支持 local 来源与重启恢复；`ui-state` 扩展 | `cargo test`、`npm test`、`npm run build`、`tauri build --no-bundle`、`verify:webview` 零控制台错误；探针覆盖：导入不切换当前视图、切换位置不丢标签、打开/编辑/自动保存写回原文件、重启恢复、只读拒绝写入、冲突条与覆盖、移除不动磁盘 |
| 阶段 2 · 体验完善 | 树中当前文档高亮；切回文件夹/窗口重新聚焦时刷新根目录；筛选与展开状态的记忆；文档信息（编码/换行）展示；离线与缺失态复核；文档字形与可访问性细节 | 探针 + 截图复核 + `verify:ui-polish` |
| 阶段 3 · 暂缓能力 | 新建/重命名/移动/回收、跨文件夹搜索、标签/图谱/附件粘贴、旧库迁移（见决策 D12 与暂缓清单） | 进入前另行出决策记录 |

### 阶段 1 验收记录（2026-12-24）

- `cargo test`：链接文件夹模块 11 项通过；既有测试全部通过。
- `npm test`：12 个测试文件 / 115 项通过（新增 paths、linkedFoldersStore、localDocsStore、tabStore.local）。
- `npm run build` + `npm run tauri -- build --no-bundle` 通过。
- `npm run verify:webview`：`ok: true`，`consoleErrors: []`，`failures: []`。
- 实机探针（`test_temp/linked-fixture`，含子目录、`.md`、CRLF、`.json`、二进制、隐藏文件、`node_modules`）：
  - `linked_folders_add` 后 `current` 仍为 `builtin`（导入不切换）。
  - 切换器选择文件夹后显示树：目录在前，`仅笔记` 只显示 `sub`、`alpha.md`、`crlf.md`（隐藏项、`node_modules`、`data.json`、`big.bin` 均未出现）；展开 `sub` 出现 `inner.md`；点击刷新后新增文件可见。
  - 打开 `alpha.md`：local 标签激活，仅可见编辑器显示外部内容，内置编辑器保持挂载但隐藏。
  - 切换回内置笔记再切回：local 标签数量不变，内置树恢复。
  - 编辑 `save-test.md` 后 1.5s 自动保存：磁盘内容更新，标签脏点消失，状态显示「已保存」。
  - 重启应用：当前位置、local 标签与激活文档均恢复。
  - 只读开关：打开只读后显示「只读文件夹」、保存按钮消失、`linked_folders_write` 返回 `LINKED_READ_ONLY`；关闭后恢复可编辑。
  - 冲突：外部修改 `alpha.md` 后在应用内编辑，出现冲突条（重新加载磁盘版本 / 用我的版本覆盖）；选择覆盖后磁盘写入本地版本、冲突条消失、脏点清除。
  - 移除文件夹：确认后回到内置笔记、local 标签全部关闭、`linked-folders.json` 为空列表、磁盘文件原样保留。
  - `linked_folders_read` + `linked_folders_write` 冲突路径：错误 revision 返回 `LINKED_CONFLICT`，正确 revision 写回并返回新 revision。

### 阶段 2 验收记录（2026-12-24）

- 树中当前文档高亮（`aria-selected` + `flat-active-row`，截图复核）；local 标签悬浮提示显示 `文件夹 / 相对路径`。
- 切入文件夹与窗口重新聚焦强制刷新根目录及已展开目录：外部新增的 `fresh.md` 在切回文件夹后直接出现；删除后刷新即消失。
- 筛选偏好写入 `localStorage`（`qing-linked-folder-filter`）：选择「全部文件」重载后保持，切回「仅笔记」恢复。
- 文档工具栏编码/换行提示：CRLF 文件显示 `CRLF` 徽标与 `utf-8 · crlf` 悬浮提示；GB18030 与混合换行同口径。
- 缺失态：外部删除已打开文件后点「重新加载」进入「文件不存在或已被移动」，点「关闭」回到相邻标签。
- `npm test` 115 项通过、`tsc` 通过、`tauri build --no-bundle` 通过、`verify:webview` `ok: true` 且零控制台错误。
- 验收结束后已通过管理页移除测试文件夹并删除 `test_temp/linked-fixture`，`linked-folders.json` 回到空列表、`ui-state.json` 无残留 local 标签。

## 8. 验证命令

```powershell
cd D:\Code\Qing-Notepad
cargo test --manifest-path src-tauri/Cargo.toml
npm test
npm run build
. .\env.ps1; npm run tauri -- build --no-bundle
npm run verify:webview
```

探针通过 `node scripts/verify-webview.mjs --eval "<js>"` 执行；窗口验收后保持打开。

## 9. 回退

- 不添加文件夹即完全不产生 `data/linked-folders.json`，内置笔记流程不受影响。
- 单个阶段回退只需撤回该阶段的提交（每阶段一次 commit）。
- 移除文件夹只删清单项，磁盘文件保持原样。

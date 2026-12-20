# 资源管理器改动重启后回退 —— 问题分析与修复方案

> 范围：侧栏「资源管理器」文件树中，**删除笔记、重命名笔记、重命名（含新建/移动）文件夹**后，重新打开软件列表回到旧状态。
> 基线：`main` @ `41f0113`（v0.9.8 之后）。本文只给分析与修复方案，未改业务代码。
> 关联文档：`docs/decisions-file-tree.md`（树模型）、`docs/decisions-architecture-layering.md` §P1-7（索引写入）。

---

## 1. 问题现象

| 操作 | 会话内表现 | 退出并重新打开后 |
| --- | --- | --- |
| 在树里删除一篇笔记（移到回收站） | 行消失、计数减少 | 被删笔记重新出现，或该次删除之后的所有树改动一起回退 |
| 右键重命名笔记（标题） | 行文字立即更新 | 标题回到旧值（有时是「删除之前」的旧标题） |
| 重命名文件夹 / 新建子文件夹 / 拖动文件夹 | 树结构立即更新 | 文件夹名或层级回到旧值 |
| 只改正文并保存 | 正常 | 正文正常保留（正文走 `saveNoteContent` → `notes/<id>.md`，与列表无关） |

典型复现（无头探针，见 §2.4）：

- 删除一篇**外部文件关联的笔记**后再重命名文件夹，重开：被删笔记复活、文件夹名回退到更早的名称。
- 删除普通笔记后重命名文件夹，若 `notes/<id>.md` 又出现在磁盘上，重开：被删笔记复活、文件夹名回退。

---

## 2. 原因分析

这三类操作有一个共同点：**它们只改 `notes/index.json` 里的元数据**（`notes[]` 与 `categories[]`），不写正文文件。问题出在索引的「写」与「启动时选哪一代」两处。

### 2.1 主链路

1. 树组件只改 Zustand：`NoteTree` 调 `updateCategory` / `updateNote` / `deleteCategory`，删除走 `deleteNoteToTrash`（`src/utils/noteDeletion.ts:11`）。状态变化立即反映在界面上。
2. 唯一落盘点：`App.tsx:692-705` 的副作用，用 `noteIndexFingerprint(notes, categories)` 对比指纹后调用 `saveNoteIndex(index, categories)`。
3. `writeNoteIndex`（`src/utils/storage.ts:1004-1043`）先把**旧** `index.json` 复制成 `index.backup.json`，再把新内容写临时文件并 `rename` 覆盖 `index.json`。
4. 下次启动 `readNoteList`（`storage.ts:908-951`）同时读 `index.json`（primary）与 `index.backup.json`（backup），**不是按新旧，而是按「文件覆盖度」二选一**。

### 2.2 根因一（直接原因）：启动时按覆盖度选索引，旧备份会把整代状态顶掉

`storage.ts:930-935`：

```ts
const coverage = (candidate: NoteIndexPayload | null) =>
  candidate?.notes.filter((note) => fileIdSet.has(note.id) || Boolean(note.sourcePath))
    .length ?? -1;
const selected = coverage(backup) > coverage(primary) ? backup : primary;
```

- 只要 **backup 的覆盖度严格大于 primary**，就整份采用 backup：被 backup 记着但 primary 已删掉的笔记复活；backup 里的旧标题、旧文件夹名、旧层级全部覆盖 primary 里的新值。重命名本身不改文件数量，**但一旦进入「backup 胜出」状态，之后对 primary 的所有重命名与删除在重启时都会被整代丢弃**——这与「重命名文件或文件夹也回退」的现象吻合。
- 两个条件会稳定地让 backup 胜出：
  1. **外部关联笔记（有 `sourcePath`）被删除**：`moveNoteToTrash` 只移除镜像 `notes/<id>.md`，源文件按设计不动（`storage.ts:1465-1466`、`:1627-1628`），但 `coverage` 把 `Boolean(note.sourcePath)` 也算作覆盖。于是 backup 里那条已删记录永远计数 +1，primary 永远少 1 → 每次启动都选 backup。`sourcePath` 这一项是 `de34540`（外部文件直读写）为「镜像缺失但源文件在」的崩溃恢复加的，却在「已删除」语义下变成永久偏袒旧代。
  2. **普通笔记的镜像被重建**：`coverage` 只看 `notes/<id>.md` 是否存在。只要删除时文件没删掉（回收站写入失败被 `catch` 吞掉，`storage.ts:1649-1651` 返回 `false` 但调用方不处理），或删除后被在途保存重新写回（编辑器 `doSave`，`NoteEditor.tsx:193`，只有切走笔记的 `persistPrevious` 有 `stillExists` 守卫 `:276-277`，自动保存定时器与 `flushActiveNote` 没有；删除是「先删 store、异步移文件」，存在窗口），下次启动 backup 覆盖度就比 primary 大。

### 2.3 根因二（放大器）：备份只在「条数不降」时刷新，删除后备份被冻结在旧代

`storage.ts:1024-1026`：

```ts
if (primary && (!backup || primary.notes.length >= backup.notes.length)) {
  await writeTextFile(backupPath, await readTextFile(indexPath));
}
```

删除后 `primary.notes.length` 小于 `backup.notes.length`，此条件为假 → **backup 不再被刷新**，长期停在删除前的版本。之后用户做的每一次重命名（文件夹/笔记）只写进 primary；一旦根因一的条件成立，启动直接回到冻结的旧备份，这一串改动全部消失。这解释了为什么现象是「删除/重命名多个操作一起回退」而不是只丢最后一次。

### 2.4 根因三（放大器）：索引写盘是不可靠的 fire-and-forget，失败与退出竞态都静默丢改动

- 指纹在**发起写之前**就记到 `noteIndexFingerprintRef.current`（`App.tsx:696`）；写失败只 `console.warn`（`:702-704`），此后相同状态不会再触发保存，也没有重试与用户提示。
- `saveNoteIndex` 的 promise 链无人等待；退出路径 `handleQuit`（`App.tsx:1072-1087`）只 `await flushActiveNote` 就 `invoke("quit_app")`，Rust 侧 `quit_app` 立刻 `app.exit(0)`（`lib.rs:65-68`）；托盘「退出软件」更直接 `app.exit(0)`（`lib.rs:298-303`）。一次索引写要经历读 primary、读 backup、写 backup、写临时文件、rename 等多次 IPC，退出竞态下会被直接从中间截断——只改索引的重命名/删除首当其冲。
- `saveSettings`（`expandedFolderIds` 等）同样是未等待的保存（`App.tsx:566-593`），这里只影响展开态，不是列表内容回退的主因，但属同一类缺口。

### 2.5 复现证据（无头探针）

用仓库既有 `scripts/verify-batch2` 的 Tauri mock 驱动真实 `storage.ts`，模拟「写 primary → 写入触发备份」再 `loadNoteList()`：

| 场景 | 操作序列 | 重启后读出 | 结论 |
| --- | --- | --- | --- |
| 正常路径 | 重命名文件夹 + 重命名笔记，无删除 | 文件夹 `Renamed`、笔记 `a:Alpha New` | 单纯写入是通的，排除「索引完全不落盘」 |
| A：删除外部关联笔记 | 初始 `a(sourcePath=外部文件), b` → 删 `a` → 改文件夹名 → 改 `b` 标题 → `loadNoteList` | `notes=[a:A, b:B]`、`categories=[旧名]` | 删除复活，**之后的重命名全部回退**；backup 2 条 vs primary 1 条 |
| B：删除普通笔记 + 镜像重现 | 删 `a` → 改名文件夹 → 磁盘重新出现 `notes/a.md` → `loadNoteList` | `notes=[a:旧A, b:B]`、`categories=[旧名]` | 旧代标题与旧文件夹名整体回归 |

---

## 3. 影响范围

**受影响的功能**（全部是只写 `notes/index.json` 的元数据操作）：

- 树内：笔记重命名、笔记删除、笔记置顶/移动/拖拽排序、文件夹新建/重命名/置顶/拖拽嵌套/删除。
- 同源入口：`MoveToFolderDialog` 移动笔记；Sidebar 新建文件夹；回收站删除后的索引；任何改 `notes[].categoryId / order / pinned / title / tags` 的操作。
- 依赖索引一致性的下游：知识图谱（按标题解析链接）、搜索标题、标签列表、独立笔记窗/便签按索引查笔记名。

**不受影响**：

- 笔记正文（`notes/<id>.md`、外部源文件）走 `saveNoteContent` 的独立路径，不经过本问题链路。
- 待办、画布、主题设置（各自独立文件）。`expandedFolderIds` 属 `settings.json`，可能因退出竞态丢展开态，但不会导致列表行回退。

**严重度**：高。用户看到的是「删除/改名没保存」，且旧备份会把已删笔记复活、把批量改名复原；若 primary 持续被 backup 压制，用户以为每次保存都成功，实际重启必丢。最坏情况数据本身仍在 `.md` 与回收站，但索引里 `categoryId / order / 标题` 全部回到旧代。

---

## 4. 修复思路

原则：**primary 一旦可读就是唯一权威；backup 只用于 primary 缺失或损坏；删除必须原子且不可被在途保存复活；所有索引写必须可等待、可重试、退出前有 flush。**

### 4.1 推荐方案（分两级，P0 先止血、P1 结构修正）

#### P0-1 启动选优改为「primary 优先，backup 只做损坏兜底」

`storage.ts::readNoteList`：

```ts
const [primary, backup] = await Promise.all([readNoteIndexFile(indexPath), readNoteIndexFile(backupPath)]);
if (!primary && !backup) return { notes: await recoverNoteListFromFiles(base), categories: [] };
// primary 解析成功即为唯一权威；backup 只在 primary 缺失/损坏（null）时接管。
// 不再比较 coverage，也不因 backup 条数更多而回退整代。
const selected = primary ?? backup;
if (!selected) return { notes: await recoverNoteListFromFiles(base), categories: [] };
```

- 保留 `knownIds` 差集补录（`recoverNoteListFromFiles(base, missing)`），用于「正文已写、索引没来得及写」的崩溃恢复。
- 补录时跳过已进回收站的 id（读 `trash/notes/index.json` 的 id 集合做墓碑过滤），防止被重建的 `.md` 以「新笔记」形式复活；只忽略不删除文件。
- 若后续需要人工修复，可另设显式「从备份恢复索引」入口，而不是启动时静默二选一。

#### P0-2 备份始终保存「上一代」，不再按条数冻结

`storage.ts::writeNoteIndex`：把 `primary.notes.length >= backup.notes.length` 条件去掉——只要旧 `index.json` 能读到，就在覆盖前完整快照到 `index.backup.json`（读一次原文复用，避免二次读盘）。删除后的那一代同样进 backup，保证备份只落后一代，而不是冻结在历史某代。

#### P0-3 删除与外部笔记语义补齐

- `deleteNoteToTrash`（`noteDeletion.ts`）：
  1. 先把 `note.id` 记入进程内 `deletingNoteIds` 墓碑集合；
  2. `deleteNote` → `moveNoteToTrash`；**检查返回值**，返回 `false` 时把原笔记 `restoreNote` 回 store 并 `toast("danger", …)`，不要静默；
  3. 墓碑在移文件成功（或回滚）后清除。
- `saveNoteContent` 入口与编辑器 `doSave` 对墓碑 id 直接拒绝写入（返回 `{ status: "missing" }`），防止自动保存/退出 flush 重写已删笔记的 `.md`。
- 外部关联笔记：删除后源文件仍然存在属预期，修复后因 primary 优先，backup 中带 `sourcePath` 的旧记录不会再被选中，无需改源文件策略。

#### P1-1 索引写入变为可提交、可重试、可 flush

`storage.ts`：

```ts
export function flushNoteIndexWrites(): Promise<void> { return noteIndexWriteChain; }
export function hasPendingNoteIndexWrite(): boolean { return noteIndexBusy || noteIndexRetryTimer !== null; }
```

`App.tsx`：指纹改为「成功后记账」：

```ts
const committedRef = useRef<string | null>(null);
const retryingRef = useRef(false);
useEffect(() => {
  if (!initialized) return;
  const fp = noteIndexFingerprint(notes, categories);
  if (committedRef.current === fp) return;
  const index = notes.map((n) => ({ id: n.id, title: n.title, tags: n.tags, categoryId: n.categoryId,
    sourcePath: n.sourcePath, pinned: n.pinned, order: n.order, createdAt: n.createdAt, updatedAt: n.updatedAt }));
  void saveNoteIndex(index, categories).then(() => {
    committedRef.current = fp;
    retryingRef.current = false;
  }).catch((error) => {
    console.warn("Failed to save the note index:", error);
    if (retryingRef.current) return;
    retryingRef.current = true;
    toast(t(lang, "noteIndexSaveFailed"), "danger"); // 新增 i18n：列表改动未写入磁盘
    window.setTimeout(() => { committedRef.current = null; forceTick(); }, 800); // 触发重试；建议指数退避 + 上限
  });
}, [notes, categories, initialized, lang]);
```

- 同一时刻只允许一个在写（用 `inFlightRef` 存最新待写快照，写完再补写最新版），避免高频改动堆积写任务。
- 退出路径：
  - `handleQuit`：`await flushActiveNote` → `await flushNoteIndexWrites()` → `await flushSettingsWrites()` → `invoke("quit_app")`。
  - 托盘「退出」不能继续直接 `app.exit(0)`：Rust 改为向 main 窗口 `emit("app-quit-requested")`，前端走同一个 `handleQuit`；Rust 设 1.5–2 s 兜底超时强制退出，避免 flush 卡死无法退出。
  - 窗口关闭按钮仍按现约定隐藏到托盘（不改）。

### 4.2 最小止血方案（不推荐单独上线）

只做两行：`coverage` 去掉 `Boolean(note.sourcePath)`，且 `writeNoteIndex` 去掉条数条件。能立即消除「外部笔记删除后永久回退」与「备份冻结」，但**无法覆盖**普通笔记镜像被重建、退出竞态截断写盘、写失败无提示三类问题，因此建议作为 P0-1/P0-2 的伴随改动，而不是替代 P1-1。

---

## 5. 涉及模块或文件

| 文件 | 位置 | 现状 | 改动 |
| --- | --- | --- | --- |
| `src/utils/storage.ts` | `908-951` `readNoteList` | 覆盖度比较选 backup | primary 可读即权威；backup 仅损坏兜底；补录跳过回收站墓碑 |
| `src/utils/storage.ts` | `1004-1043` `writeNoteIndex` | 备份按条数条件刷新；失败抛出 | 始终快照上一代；导出 flush / pending 查询；必要时记录最后错误 |
| `src/utils/storage.ts` | `1592-1653` `moveNoteToTrash`、`1191-1210` `saveNoteContent` | 失败返回 false 被忽略；无墓碑 | 墓碑拒绝写入；返回失败由上层回滚 |
| `src/utils/noteDeletion.ts` | `11-23` | 先删 store 再移文件，不检查结果 | 加墓碑、检查 `moveNoteToTrash` 结果并回滚/提示 |
| `src/components/Editor/NoteEditor.tsx` | `193-241` `doSave` / flusher | 仅切换笔记路径有 `stillExists` 守卫 | 保存前统一检查笔记仍在 store 且不在墓碑集 |
| `src/App.tsx` | `692-705` 索引自动保存 | 指纹先记账、吞错误、无重试 | 成功后再记账、失败 toast + 退避重试、单飞写入 |
| `src/App.tsx` | `1072-1087` `handleQuit` | 只 flush 正文 | 增加索引/设置 flush |
| `src-tauri/src/lib.rs` | `65-68` `quit_app`、`298-303` 托盘 quit | 直接 `app.exit(0)` | 托盘退出改为通知前端走统一退出；保留超时兜底 |
| `src/utils/noteIndexFingerprint.ts` | `37-59` | 已含 `title / tags / categoryId / parentId / name / order / pinned / sourcePath` | 无需改字段；若索引新增版本号字段需同步加入 |
| `src/utils/i18n.ts` | — | 无索引保存失败文案 | 新增中英文提示（保存失败/正在重试） |

回归涉及但不改：`docs/decisions-architecture-layering.md`（索引写与备份语义）、`scripts/verify-batch2/run.ts`（启动恢复、并发写断言）。

---

## 6. 验证步骤

### 6.1 无头探针（先红灯后绿灯）

在 `test_temp/` 写一次性脚本（复用 `scripts/verify-batch2/{tauriFs,tauriPath,tauriCore}.ts` mock），至少覆盖：

1. **场景 A**：带 `sourcePath` 的笔记删除 → 改名文件夹 → `loadNoteList()`：被删笔记不出现，新文件夹名保留。
2. **场景 B**：普通笔记删除 → 改名 → 手动重建 `notes/<id>.md` → `loadNoteList()`：不复活、文件夹名保留（且不被补录成新笔记）。
3. **备份兜底仍有效**：破坏 `index.json`（写非法 JSON）后 `loadNoteList()` 仍能从 `index.backup.json` 读到上一代。
4. **崩溃补录仍有效**：`notes/c.md` 存在但索引无 `c` 且不在回收站 → 仍补录为笔记（保护既有 `verify:batch2` 场景 1）。
5. **flush 语义**：制造慢写后立即 `flushNoteIndexWrites()`，返回时磁盘 `index.json` 已是最终内容。
6. 回归：`npm run verify:batch2` 全绿；`npm run verify:architecture` 通过（不在 `utils` 反向引入 store）。

### 6.2 构建与真实 WebView2 验收

按仓库固定顺序（PowerShell 执行 build，先查窗口状态）：

1. `npm run verify:webview:status`；若为 `0` 或 `2`，先 `npm run verify:webview:close`。
2. `npm run build`（PowerShell）。
3. 加载 MSVC 环境后 `npm run tauri -- build --no-bundle`。
4. `npm run verify:webview`；在验收窗口内手工或 CDP 执行：
   - 右键笔记 → 删除 → 确认；关闭后重开（标题栏退出与托盘退出各一次）→ 笔记不复活。
   - 右键文件夹 → 重命名（含空格）→ 立即退出重开 → 新名称保留，展开态不把该文件夹吞掉。
   - 重命名笔记 → 立即退出重开 → 新标题保留。
   - 删除外部关联笔记（打开方式导入的 `.md`）→ 重开 → 不复活，外部源文件仍在磁盘。
   - 回收站能正常「还原」刚删的笔记，还原后索引位置正确。
   - 删除笔记后立刻再次退出（模拟竞态）多次，结果一致。
5. 失败路径手测：把 `data/notes` 设为只读或以其他进程占用索引 → 触发改名应看到失败提示，恢复权限后自动重试成功；恢复后重启数据不丢。

---

## 7. 风险与注意事项

| 风险 | 说明 | 应对 |
| --- | --- | --- |
| primary 损坏后丢最新改动 | 去掉覆盖度选优后，backup 只落后一代；若整代主索引损坏，最多丢最近一次元数据改动 | 保留 backup；损坏时明确提示「已从上一代备份恢复」，提供重新导入 `.md` 的补录；不要静默 |
| 补录误把已删文件当新笔记 | 差集补录会收养任何不在索引的 `.md` | 用回收站 manifest 做墓碑过滤；不自动删除孤儿文件 |
| 退出 flush 卡住 | 等待索引/设置写盘若遇磁盘异常可能阻塞退出 | Rust 保留超时强制退出；前端 flush 自身有超时/重试上限 |
| 托盘退出链路改动 | Rust 托盘菜单不再直接退出，依赖主窗口响应事件 | 加超时兜底；主窗口不存在或未就绪时兜底立即退出；覆盖「无窗口/最小化/隐藏到托盘」三种状态 |
| 编辑器保存语义变化 | 墓碑拒绝写入后，删除瞬间的自动保存会得到 `missing` | 仅对删除中的 id 生效；不要影响正常切换笔记时的保存；补回归「切 tab 不丢字」 |
| 回滚逻辑引入重复提示 | `moveNoteToTrash` 失败回滚会恢复行并弹 toast | 回滚要幂等，避免与后续重试叠加；外部笔记源文件永不在删除时改动 |
| 多窗口写者约束 | `index.json` 仍只允许主窗口写（笔记子窗只读 store 副本） | 不要把 flush/写入逻辑复制进 `NoteWindowView`；如需子窗感知删除，走既有 IPC 事件 |
| 指纹与新增字段漂移 | 索引新增字段若未纳入 `noteIndexFingerprint`，改了不会触发保存 | 改 `NoteIndexEntry` / `NoteCategory` 时同步指纹并加断言（可扩 `verify:batch2` 场景 3） |
| 旧备份兼容 | 现有用户已有冻结的旧 backup 与带 `sourcePath` 的旧记录 | P0 修复读取后首次写盘即刷新 backup；无需迁移脚本，不删除任何用户文件 |

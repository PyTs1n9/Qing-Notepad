# GitHub Issues 修复方案

> 基线：`main` @ `6db4adf`（v0.9.7），排查日期 2026-12-02。
> 本文只做只读排查与方案设计，**未修改任何代码**。文中行号以该提交为准。

---

## 0. 结论速览

| # | 标题 | 状态 | 判定 | 推荐方案 | 优先级 | 粗估 |
|---|------|------|------|----------|--------|------|
| 6 | [suggestion] 关于知识库的完善 | open | **真需求，且是设计文档里没做完的一半**：图谱当前只收文件夹（vault），原生笔记从未入图；`data/notes` 被拒绝是刻意的保护 | 补齐「原生笔记分片同步」（`n-<uuid>` 节点入图）+ 内置「笔记本」来源行 + 改写拒绝文案 | P1 | 2–3 人日 |
| 5 | [suggestion] 关于笔记文件的本地存储及命名方式 | open | **可行，但不能「纯标题」**：文件名当前同时是主键，直接改名会打穿崩溃恢复、回收站、附件清理 | 文件名改为 `<净化标题>--<uuid>.md`（保留身份后缀），身份与文件名解耦；目录映射列为第二阶段 | P1 | 3–5 人日 |
| 1 | 语言切换问题 | closed | 已由 PR #2 合并修复 | 无需动作 | — | — |
| 3 | 导出图片/文档 | closed | 已支持「传送门 → 导出文件」（PDF/Word/MD） | 无需动作 | — | — |
| 4 | readme | closed | 已关闭的 readme PR | 无需动作 | — | — |
| 7 | About the format | closed | 0.9.7 已修复 HTML 中 Markdown 被压平 | 无需动作 | — | — |

抓取方式：本机未安装 `gh`，改用 GitHub REST `GET /repos/PyTs1n9/Qing-Notepad/issues?state=all`（`curl --ssl-no-revoke`，schannel 吊销检查会拦 TLS）。共 7 条，其中 2 条 open、3 条 issue closed、2 条 PR closed。

---

## 1. Issue #6：知识库不能收纳笔记

### 1.1 现况（有代码证据）

用户的操作路径是「知识库（图谱页）→ 添加文件夹 → 选中 `data/notes`」，得到：

> `vault register failed: 该目录是 Qing Notepad 的应用数据目录，不能作为知识库`

两件事同时成立，所以这条 issue 不能只靠改文案关掉：

1. **拒绝是刻意的，且比文案描述的更宽。** `src-tauri/src/vault.rs:343` 的 `check_root_not_reserved` 拒绝数据目录**及其全部子目录**（`is_reserved_path` 用 `Path::starts_with` 组件比较）。原因写在 `vault.rs:306-316`：`<data>/graph/index/positions.ndjson` 由渲染层在力导向收敛后写出，若 `<data>` 在监视树内就形成「写入 → 事件 → 重扫 → 布局重置 → 再写入」的死循环；连带的第二层防护是扫描剪枝（`vault.rs:597`）与事件丢弃（`vault.rs:940`）。
2. **原生笔记确实不在图谱里。** 这条才是用户真正的痛点。
   - `graphSync.ts:186` 只实现 `syncVault`，`refreshAllVaults()` 也只遍历 vault；`graphStore` 的快照完全来自 vault 分片。
   - `ids.ts:76` 的 `nativeNodeId()` 与 `types/graph.ts:21` 的 `kind: "native"` 已经存在，但**应用代码里没有任何调用点**（只有 `scripts/verify-graph-*.mjs` 在用），`NATIVE_SHARD_KEY` 也只被 `shardKeyOf()` 引用。
   - `docs/decisions-knowledge-graph.md:4`、`:150`、`:1019`、`:1033` 明确写着「原生笔记作为第二来源并存」「原生笔记归入 `vaults/native/`」。**即这是一处按设计应做而未接线的缺口**，不是新需求。

顺带一个容易误判的点：**AI 侧其实已经读笔记了。** `knowledgeRetrieval.ts` 的语料 = 功能手册 + FAQ + 笔记 + 待办 + 画布（`collectUserDocs`），`aiStore.ts:705` 的系统提示也这么写。所以「笔记内容也可以作为知识库读取」这句，在 AI 语境下已经满足；缺的是**图谱**语境。真正没接的是「用户自选文件夹（vault）的内容给 AI 检索」——当前 vault 只服务图谱，`src/utils/ai/**` 对 `vault` 零引用。

### 1.2 方案对比

| | 做法 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| A | **补齐原生笔记分片同步**：`n-<uuid>` 节点写入 `vaults/native/` 分片，候选表与 vault 节点合并 | 与设计文档一致；点节点直接进编辑器（`GraphPage.tsx:507` 分支已写好）；id 天然稳定，重命名不丢坐标；不破只读不变量 | 需新增同步入口与触发时机；首次全量要读 N 篇正文 | **推荐** |
| B | 放开 `data/notes` 作为普通 vault 注册 | 改动最小（去掉 guard + 缩窄保留路径） | ①笔记在图里变成**只读面板**，点不进编辑器，与「原生笔记」语义冲突；②一旦 A 落地就是同一篇笔记两个节点；③应用自己写 `notes/*.md` 会持续触发重扫；④与 `vault.rs` 顶部「应用从不写入 vault」的安全前提正面冲突 | 不采用 |
| C | 只改文案，告诉用户「笔记已在知识库里」 | 半小时收工 | 笔记仍然不在图里，等于用文案掩盖功能缺失；用户复测就会再次报同一个 issue | 不采用（仅作为 A 的一部分） |

### 1.3 推荐方案 A 的实施要点

1. **新增 `syncNativeNotes()`（`src/utils/graph/graphSync.ts`）**
   - 数据源走既有存储 API：`loadNoteList()` 拿 `id / title / categoryId / tags`，`loadNoteContent(id)` 拿正文（不要直接读 `notes/*.md`，否则 #5 改文件名后会碎）。
   - 节点：`id = nativeNodeId(id)`、`kind: "native"`、`refId = note.id`、`vaultKey: null`、`path: null`、`dir: null`、`categoryId`、`title = note.title || 正文首行`。
   - 正文转换走 `noteSourceAdapter`（它本来就同时吃 TipTap HTML / Markdown / 裸 txt），链接扫描 `dir: null`——`linkResolver.ts:160` 已注明 native 只有第 3/4 级解析可用。
   - 增量判定复用 `FileStamp`：把 `relPath` 合成 `<noteId>.md` 作为分片里的稳定键，`mtimeMs / bytes` 用 `stat()` 比对，未变则跳过读取，避免每次启动读全库。
   - 删除：`stamps(NATIVE_SHARD_KEY)` 与当前 id 集合求差，`removeNode` 掉。
2. **候选表天然合并**：`graphSync.ts:229-232` 的 `tableNodes` 已经是「store 全量 + 本轮新增」，所以 native 节点进 store 后，vault 文件里的 `[[某篇笔记标题]]` 立刻能解析；反之亦然。这一条不需要额外改链接解析。
3. **触发时机**：启动 3 s 后一次、打开图谱页时一次、笔记保存后 800 ms 防抖一次。笔记保存的脏标记目前被 AI 独占（`knowledgeDirty.ts`），**不要复用 `consumeDirtyNoteIds()`**，否则会和检索抢同一份集合；在 `graphSync` 内部加一个自有的 dirty 计数，由 `App.tsx` 订阅 noteStore 的 `notes` 引用变化并 debounce 触发。
4. **UI（`GraphPage.tsx:969` 区块）**
   - `records.length === 0` 时仍显示「笔记本 · N 篇」这一行，且不可删除、默认勾选，副标题写「自动收录，无需添加文件夹」；「添加文件夹」按钮只在没有外部 vault 时仍保留，但空态文案不再暗示「不添加就是空的」。
   - 筛选：`GraphPage.tsx:450` 现在只要 `filter.vaultKeys` 非空就把 `vaultKey === null` 的节点全部滤掉，会把 native 全灭。需要拆成 `nativeEnabled: boolean` + `vaultKeys: string[]` 两个维度，筛选项按 `node.kind` 分流。
   - 折叠面板里的计数与「最近扫描」对 native 用「刚刚 / 上次保存时间」，不要复用 vault 的 `record.lastScanAt`。
5. **文案与错误码（`vault.rs`）**
   - 保留拒绝逻辑，把 `RESERVED_ROOT_ERROR`（`vault.rs:319`）换成带机器码的形式（如 `E_RESERVED_DATA_ROOT`），由 TS 侧映射 i18n 文案：**「笔记已经自动收录为知识库来源，不需要添加应用数据目录；若想收录其他文件夹，请选择别处」**。Rust 里其他错误串都是中文硬编码，这一处是唯一会被用户反复撞到的，值得走 i18n。
   - 注意：`data` 下的 `graph/`、`trash/`、`chats/` 仍必须拒绝，理由同样是自写事件回环，不能借 #6 一起放开。

### 1.4 验收

- `npm run verify:graph-sync`、`verify:graph-index`、`verify:graph-scan`、`verify:graph-layout` 全绿（这四条在本轮改动面内）。
- 新增 `scripts/verify-graph-native.mjs`：断言 ①无 vault 时快照里也有 native 节点 ②改笔记标题后节点 id 不变 ③删笔记后节点消失 ④vault 文件 `[[笔记标题]]` 解析到 `n-*` 而不是 dangling ⑤`filter.vaultKeys` 非空时 native 不被误滤。
- 真实 WebView2：`npm run build` → `npm run tauri -- build --no-bundle` → `npm run verify:webview`，断言图谱页在「零 vault + 有笔记」下首屏有节点、点击进编辑器。

### 1.5 风险

| 风险 | 说明 | 处理 |
|---|---|---|
| 首扫成本 | 5000 篇正文读取 + 扫描，可能几百毫秒 | 分批 `PARSE_BATCH` + `yieldToEventLoop`，与 `syncVault` 同款；mtime 命中即跳过 |
| 图变吵 | 笔记全量入图后节点数翻倍，孤立笔记变灰点 | native 默认「按文件夹筛选」可用；必要时加「隐藏孤立节点」开关（另开卡） |
| 与 #5 的耦合 | native 同步若直读文件名，会随 #5 一起碎 | 强制走 `loadNoteList/loadNoteContent`，写进评审检查项 |

---

## 2. Issue #5：UUID 文件名不可读

### 2.1 现况：文件名就是主键

| 事实 | 证据 |
|---|---|
| 笔记 id = `crypto.randomUUID()` | `App.tsx:967`、`:987`；`externalNotes.ts:89` |
| 文件名 = `<id>.md`，且 id 被当作"必须是安全文件名"来校验 | `storage.ts:69-77` `NOTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/` |
| **崩溃恢复靠"文件名反推 id"** | `storage.ts:802-814` `listNoteFileIds()`；`:823-851` `recoverNoteListFromFiles()` |
| 索引覆盖度判断也靠文件名集合比对 id | `storage.ts:928-945` |
| 回收站同样用 `<id>.md` | `storage.ts:1604/1610` 进站，`:1663/1667` 出站 |
| 附件清理只扫 `notes/` 一层 | `storage.ts:1395-1401`（**改目录必须先改这里，见 §2.4 R4**） |
| 编辑器没有标题输入框，标题是"从正文首行派生、且只填空标题" | `NoteEditor.tsx:53-56`、`:447-451` |

这条设计不是随手写的：`storage.ts:69-75` 的注释明说 index.json / trash manifest / 未来的云同步都可能被外部改写，所以 id 不可信、必须过白名单——**文件名既是路径也是主键**，换名就等于换主键。

### 2.2 为什么不能按 issue 字面「直接用标题命名」

四个硬约束，任何一个都会变成数据事故：

1. **恢复路径断裂。** index.json 与 backup 都坏掉时，唯一能恢复的是 `notes/*.md`，现状靠"文件名 = id"把身份带回来。纯标题名恢复出来的 id 全是新的 → 画布引用、回收站条目、笔记窗口订阅全部指向不存在的 id。
2. **同名冲突不可避免。** 两篇都叫「周报」时必须有 `周报 (2).md`；一旦用户手动改回同名，覆盖就是静默丢内容。
3. **Windows 命名规则。** `<>:"/\|?*`、控制字符、结尾点/空格、`CON/PRN/AUX/NUL/COM1-9/LPT1-9`、255 字符上限、NTFS 大小写不敏感，每一项都能让 `writeFile` 直接失败，而当前所有失败都只落 `console.error`（`storage.ts:1205`），用户看到的只是"保存失败"。
4. **重命名时机。** 标题是正文首行派生的，用户敲下第一行就会触发一次改名；若赶上另一窗口正保存，旧路径复活 → 同一篇笔记变成两个文件。

### 2.3 方案对比

| | 做法 | 可读性 | 身份安全 | 迁移风险 | 结论 |
|---|---|---|---|---|---|
| A | **`<净化标题>--<uuid>.md`**（平铺） | 高（资源管理器按标题排序就是笔记名） | 高（uuid 在文件名里，恢复可还原 id） | 中（一次性改名，可回退读旧名） | **推荐（第一阶段）** |
| B | 纯标题命名 | 最高 | 低（id 丢失、同名冲突、外部改名即丢笔记） | 高 | 不采用 |
| C | 保持 uuid，只加「导出为可读文件夹」 | 低 | 最高 | 零 | 仅作为兜底话术，不解决用户痛点 |
| D | A + 目录按分类映射（`notes/工作/周报--<uuid>.md`） | 最高 | 高 | 高（分类操作变成文件系统事务） | **第二阶段，单独评估** |

推荐 A 的核心理由：**用 uuid 后缀把"唯一性"和"身份"从标题里解耦**，于是 §2.2 的 1/2/3 三个约束同时消失——同标题不会撞名、恢复可还原 id、截断规则只需要处理"单段名称合法性"。付出的代价只是文件名多 37 个字符，而这 37 个字符在资源管理器里永远排在标题之后。

### 2.4 方案 A 设计

#### 命名规则（唯一实现点：新增 `src/utils/noteFiles.ts`）

| 输入情况 | 处理 |
|---|---|
| `<>:"/\|?*` 与控制字符 `\u0000-\u001f` | 替换为 `_` |
| 连续空白 / 制表 | 折叠为单个空格 |
| 首尾空格、结尾 `.` | 去除（Windows 会静默吃掉结尾点，导致文件名与实际不符） |
| 长度 > 60 个**码点** | 截断（用 `Array.from` 迭代，避免切裂 emoji 代理对） |
| 结果为空 / 只有 `.` | `untitled`（固定 ASCII，**不随界面语言变化**，否则切语言会批量改名） |
| 保留设备名 `CON/PRN/AUX/NUL/COM1-9/LPT1-9`（不分大小写） | 前缀 `_` |
| 拼接 | `${stem}--${uuid}.md`；文件系统路径超长时退回 `<uuid>.md` |

`NOTE_ID_PATTERN` 继续用于校验 **id**（不变）；新增 `NOTE_FILE_PATTERN = /^(?<stem>.*?)--(?<id>[0-9a-f-]{36})\.md$/i` 用于从文件名反解 id，**同时保留** `^[A-Za-z0-9_-]{1,64}\.md$` 作为旧布局识别。

#### 需要改的落点（一个不能漏）

| 位置 | 现状 | 改法 |
|---|---|---|
| `storage.ts:1198` `saveNoteContent` | `join(base, id+".md")` | `resolveNotePath(id)`：内存注册表 → 命中即写；未命中按 `expected → legacy → 目录扫描` 兜底 |
| `storage.ts:1225` `writeNoteMirror` | 同上 | 同上（镜像跟随改名） |
| `storage.ts:1461` `deleteNoteFile` | 同上 | 同上 |
| `storage.ts:1120` `loadNoteContent` | 同上 | 同上 |
| `storage.ts:802` `listNoteFileIds` | 只认扁平 + 安全 id | 改为 `scanNoteFiles()`：返回 `Map<id, relPath>`，**递归**、同时认 `--<uuid>` 与旧 `<uuid>` |
| `storage.ts:823` `recoverNoteListFromFiles` | 用文件名当 id | 用解析出的 id，标题取文件名 stem（比读正文更省） |
| `storage.ts:1604/1610/1663/1667` 回收站 | `<id>.md` | 保持不变（回收站继续用 id，manifest 里记 `relPath` 以便原样还原） |
| `storage.ts:1395` 附件清理 | 只读一层 | **必须递归**，否则会认为所有附件都没被引用 → 全部搬进图片回收站 |
| `App.tsx:683-705` 索引自动保存 | 只存元数据 | 增加 `file`（或 `layout: 2`）标记迁移完成；不要每个 note 存路径，路径仍由标题派生 + 兜底解析 |
| `App.tsx` 新建/导入笔记 | 先 `saveNoteContent(id, "")` 生成 `<id>.md` | 改为生成 `<untitled>--<id>.md`，标题派生后由改名流程接管 |
| `NoteTree.tsx:415-421` 重命名 | 只改 store | store 改完后触发 `renameNoteFile(id, title)`，失败静默保留旧名并记一次告警 |

#### 并发与跨窗口（这是最容易漏的一条）

- 主窗、独立笔记窗、便签窗都会调 `saveNoteContent(id)`（`NoteWindowView.tsx:189`、`StickyNote.tsx:284`、`plugin/bridge.ts:519`、`ai/noteWrite.ts:65`）。它们各自持有一份模块状态，**注册表天然会过期**。
- 因此：①改名只由**主窗**执行（`tile.json` 连 `fs:allow-write-text-file` 都没有，本来也写不了）；②改名后广播 `note-file:renamed { id, relPath }`，子窗收到即更新注册表，复用既有 `note-window:*` 事件通道；③同一 id 的"写正文"与"改名"必须串行（per-id promise 链，照抄 `storage.ts:986-991` 的 `noteIndexWriteChain` 写法）；④写入前发现目标不存在时，回退扫描 `*--<id>.md`，把"子窗拿旧路径"的竞态兜住。

#### 迁移（幂等、可中断、可回退）

1. 启动时读索引；对每篇笔记算目标名；`notes/<id>.md` 存在才改名（不存在说明是 linked note 的镜像或已迁移）。
2. 单篇失败（占用/权限/超长）→ 保持旧名，继续下一篇；旧名永远可读，下次保存时惰性改名。
3. 全部处理完在 index.json 写 `layout: 2`；**不写 marker 文件**，避免"标记写了但文件没改完"的不一致。
4. 旧名兼容**永久保留**（读时兜底），这样回退到 0.9.7 之外的任何版本都能读；但一旦改名，**旧版本（<0.9.8）读不到笔记**，发版说明必须写"升级后请勿回退"。
5. 孤儿文件：`*--<uuid>.md` 但索引无此 id → 按该 uuid 收养（保住身份）；`<uuid>.md` 同理（即现状行为）；其他 `.md` 一律忽略（保持现状，不擅自导入）。

#### 目录映射（第二阶段，方案 D）

`relPath = <分类路径>/<stem>--<uuid>.md`。它能满足 issue 的第二句，但会把每个分类操作变成文件系统事务：

| 操作 | 影响 |
|---|---|
| 新建/重命名/移动分类 | 建目录 / 改目录名 / 移动目录（跨盘不可能，同盘 `rename` 原子） |
| 同名分类 | 目录名必须带 `-<categoryId 前 8 位>`，否则合并会串笔记 |
| 删除分类 | 目录内笔记先搬到父级（或未分类），失败要回滚 |
| 移动笔记到文件夹 | 单文件 `rename` |
| 目录被外部改名 | 索引里的 `categoryId` 与磁盘目录不一致，需要一次全树重扫校正 |

**建议**：第一阶段先上 A（解决 90% 的"找不到文件"），观察一个版本；只有当用户明确需要"在资源管理器里按文件夹浏览"时再做 D，且以"单向镜像导出"而非"实时双向"实现——理由是本应用以索引为唯一写者，双向会让外部改名与索引打架。

### 2.5 验收

- 新增 `scripts/verify-note-files.mjs`：①净化表（非法字符 / 保留名 / 结尾点 / 61 码点 / emoji 截断）②`--<uuid>` 与旧 `<uuid>` 双布局解析 ③迁移幂等（跑两遍结果一致）④同名不同 id 不撞 ⑤回收站往返（中文名 + 附件）⑥附件清理递归后不误搬。
- `node ./node_modules/typescript/bin/tsc --noEmit`（本机 `npm.ps1` 损坏，用 node 直跑）。
- 真实 WebView2：重命名后立刻关闭窗口再打开，内容不丢；两个窗口同时编辑同一篇，改名后保存不产生第二个文件。

### 2.6 风险

| 风险 | 影响 | 处理 |
|---|---|---|
| 迁移半途崩溃 | 部分文件新名、部分旧名 | 双布局永久可读，天然幂等；不写 marker |
| 用户回退旧版本 | 旧版本看不到笔记 | 发版说明 + 保留旧名兜底；可选提供"回退为 uuid 命名"的一次性命令（设置项，排到 0.9.9） |
| `notes/` 深层递归成本 | 启动多一次遍历 | 递归只在需要时做（第一阶段仍平铺，只在第二阶段启用） |
| 外部工具（Obsidian/同步盘）改名 | 索引失配 | 扫描兜底：找不到 expected 就按 id 后缀全树找一次；仍找不到则维持空正文并提示 |
| 旧脚本 `scripts/migrate-html-notes.mjs` 只认扁平目录 | 一次性脚本失效 | 在脚本头注明"仅适用于 0.9.8 之前的数据布局" |

---

## 3. 已关闭 issue 复核

| # | 结论 | 依据 |
|---|---|---|
| 1 | 已修复 | PR #2 已合并（`merged: true`），侧栏在切语言时按当前语言重算最小宽度 |
| 3 | 已满足 | 维护者两次回复指向「传送门 → 导出文件」，`exportNote.ts` / `exportDocx.ts` / `pdf_export.rs` 均在位 |
| 4 | 无遗留 | readme PR 已关闭，未合并 |
| 7 | 已修复 | 0.9.7 修复 HTML 中 Markdown 被压平（issue 原文只有 `111wyx`，无更多信息） |

---

## 4. 排期建议

| 顺序 | 内容 | 交付物 | 依赖 |
|---|---|---|---|
| 1 | #6 文案与错误码（半天） | `vault.rs` 返回码 + i18n 映射 + 「笔记本」占位行 | 无 |
| 2 | #6 原生笔记入图（2–3 天） | `syncNativeNotes` + 筛选拆分 + `verify-graph-native` | 1 |
| 3 | #5 方案 A（3–5 天） | `noteFiles.ts` + 12 处落点 + 迁移 + `verify-note-files` | 建议在 #6 之后，避免 native 同步再改一遍 |
| 4 | #5 方案 D 评估 | 结论写进 `docs/decisions-note-files.md` | 3 上线一个版本后看反馈 |

发版节奏建议：#6 进 0.9.8；#5 单独进 0.9.9（涉及数据布局，需要单独写 `UPDATE.md` 与 `announcements.json`，三处文案同步）。

---

## 5. 回归清单（两卡通用）

1. `npx tsc --noEmit`（或 node 直跑）退出码 0。
2. `npm run verify:architecture`：新增 `utils/noteFiles.ts` 不得反向 import `stores`/`components`。
3. 图谱四条 verify + 新增 native 一条。
4. `npm run verify:webview`，重点看：图谱页空态、笔记重命名后关闭重开、双窗同编。
5. 数据目录迁移（设置里改路径）后再打开，文件名与索引一致。

---

## 6. 待确认问题

1. **#5 是否接受文件名带 uuid 后缀？** 这是"身份可恢复"的代价。若用户坚持纯标题，需要接受"索引损坏时 id 全部重建、画布引用失效"，且要额外设计同名冲突表。
2. **#5 第二阶段（目录映射）是否本期要？** 建议先做平铺改名，观察一个版本。
3. **#6 的「笔记本」是否要允许关闭？** 若允许，图谱就可能在用户不知情时变空；建议默认开启且不可关闭，仅在筛选里可隐藏。
4. **vault 内容是否也要进 AI 检索？** 当前完全没接（`src/utils/ai/**` 无 `vault` 引用）。这是独立于 #6 的产品决策，涉及把外部文件夹全文塞进本地索引的体积与隐私边界，建议单独立项。

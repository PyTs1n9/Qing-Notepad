# docs 索引 —— 一页导航

> 字节数取自文件本身（KB ≈ 1024 B）。每篇只给 3 行以内摘要 + 何时读。

## 这套文档怎么用

1. **两类文档，别混着读**：`decisions-*` 是**结论真源**（改代码前必读）；`prompt-*` / `prompts-*` 是**一次性任务书**，
   写完就过期，只在要复盘"当初为什么这么写"时回看。
2. **现状真源排序**：`.workbuddy/memory/MEMORY.md`（硬规则）> `topics/`（机制细节）> `docs/decisions-*`（决策原文）> 日志（历史）。
   与代码不一致时**以代码为准**，并在决策文档里补一行偏差。
3. 大篇目顶部有 `> **TL;DR**`：先看它决定要不要往下读。
4. 分析类（`analysis-*`）只给判断和取舍，不含实现代码；数字分［官］/［研］/［估］三档，引用前看其口径表。
5. 专题按「新人上手 → 日常开发 → 专题/存档」排；下面最后那张表按"要改什么"直达。
6. 插件的完整方案文档（plan-plugin-system）已在实现时删除（git 状态 `D`，用户在途决定，**勿恢复、勿提交**）；
   其结论已并入 `decisions-plugin-system.md` 与 `verification-plugin-l1.md`，这两篇是插件的现行依据。

## 1. 新人上手

| 文档 | 摘要 | 什么时候读它 | 大小 |
| --- | --- | --- | --- |
| `user-manual.md` | 面向用户的功能手册：界面四区、笔记/待办/画布/便签、主题与 AI。也是 AI 检索语料之一 | 第一次接触产品，或改了用户可见功能要同步它 | 7.5 KB |
| `user-faq.md` | 「小青」问答语料，`## Qn｜question` 即分块边界 | 改 AI 检索语料、加用户问答 | 6.0 KB |
| `online-workspace.md` | Supabase 初始化步骤与工作台部署顺序 | 要摆在线工作台 / 跑 migration 时 | 3.3 KB |
| `decisions-agent-dispatch.md` | 多智能体分派工作站：可行边界、三方案选型、3 人基线 + 只读守门员角色表、落地清单与开放问题 | 配置/改动团队分派规则前；或要判断「角色默认生效吗」时 | 6.3 KB |
| `decisions-custom-expert-team.md` | **现行角色真源**：逐岗过问结论、8 岗花名与编制、P0–P6 工作流、提示词定制要点、项目内管理与 Codex 适配 | 改角色 / 改系统提示词 / 判断某岗该不该拉起时 | 12.3 KB |
| `agents/` | 8 个角色系统提示词的唯一编辑真源（与项目内 `qing-dev` 专家包同源）；改完跑 `node scripts/sync-expert-agents.mjs` | 要重写某个角色的系统提示词时 | 35.7 KB |
| `experts/` | 两套适配的项目内真源：`workbuddy/`（完整专家包 + junction 目标）、`codex/`（映射说明 + DISPATCH）；`.codex/agents/qing-cx-*.toml` 为生成产物 | 搬迁路径、重建联接、做 Codex 适配时 | 53 KB |
| `release-notes-titlebar.md` | 顶栏改版的用户侧迁移对照表（旧入口 → 新入口） | 写发布说明、或被问"某个功能去哪了" | 3.6 KB |
| `team-collaboration-spec.md` | 开发团队协作规范：工作流路由、RACI、交接物格式、DoR/DoD、本仓库专属检查清单、文档与记忆规范 | 接手任何非 trivial 需求前；或要判断"这该走哪条流程"时 | 32.7 KB |

## 2. 日常开发（决策记录 = 结论真源）

### 2.1 布局与视觉

| 文档 | 摘要 | 什么时候读它 | 大小 |
| --- | --- | --- | --- |
| `decisions-layout-unification.md` | 待办与云端工作台对齐笔记页的三卡外壳（todo 已落地，workspace 当时待做） | 动任一视图的外壳结构 | 12.1 KB |
| `decisions-note-tabs.md` | 笔记标签栏：多标签、拖拽实时换位（本地 `dragOrder`）、Ctrl+W 关闭 | 动标签栏 / 拖拽手感 | 15.1 KB |
| `decisions-topbar-menus.md` | 顶栏三菜单（工具/传送门/帮助）的上线级审计与收敛结论 | 动顶栏菜单、传送门入口 | 13.0 KB |
| `decisions-editor-menubar.md` | 笔记编辑器改为 Typora 式五菜单：37 项清单、砍项理由、命令层与快捷键 | 改编辑器菜单 / 加排版命令 | 9 KB |
| `decisions-editor-statusbar.md` | 编辑器底部状态栏（目录 / 源码 / 纯预览编辑 / 时间 / 保存 / 四项统计）与 220px 目录列；统计口径与窄卡降级；三枚开关的选中/按下/禁用态口径 | 改底栏、开关状态样式、字数口径、目录面板 | 15 KB |
| `decisions-editor-typing-performance.md` | 逐键输入开销：统计/大纲改 150 ms 稳定值、菜单栏与状态栏 memo、`[value]` 跳过自回声 `doc.toString()`、highlight.js 缓存 + 长代码块视口裁剪、悬停测量与选区裁剪去逐键触发；含生产构建 CDP 前后实测 | 改编辑器输入路径 / 加逐键副作用，或用户反馈打字卡顿需要复测时 | 7.4 KB |
| `decisions-preview-edit.md` | 纯预览编辑档：全文不降级、表格常驻渲染、双击单元格就地编辑（Tab/Enter/Esc、位置现算、纯文本写回）；含独立笔记窗同为交互档与已知取舍 | 改表格交互、底栏第三按钮、或 `tableEditing.ts` / `tableWidget.ts` 的单元格模型时 | 12.2 KB |
| `decisions-code-block.md` | 代码块交互：卡片容器（三 class padding / 30:70 边框 / 零垂直 padding）、Ctrl+A 两段式块内选区、粘贴成块的判定口径（三档关键字打分）、语言不自动识别；D10 选区色带按内容列裁剪（0×0 图层须由 JS 写像素宽度 + 纵向负 inset）、卡片不透明与首行高光、研发团复核的像素证据与验收闭环缺口 | 动代码块渲染 / Ctrl+A 选区 / 粘贴判定、选区裁剪或卡片材质，或改 `codeBlock.ts` / `selectionClip.ts` 时（配 `npm run verify:code-block`） | 31.9 KB |
| `decisions-code-language-picker.md` | 代码块右下角 Typora 式语言选择器 + 隐藏 ``` 围栏：零高度行（非 StateField）、revealed 分支保留按块降级、空块占位、hover 只 toggle class、浮层挂 body 避开 `container-type`、设语言纯 spec、语言表单一真源、只读面 static 双保险 | 动语言 chip / 菜单 / 围栏隐藏，或改 `codeLanguageMenu.ts` / `codeLanguageWidget.ts` / `addFencedCode` 时 | 12 KB |
| `decisions-file-tree.md` | 侧栏改开发工具风格文件树 + 右键菜单承载重命名/置顶/删除 | 动侧栏树、右键菜单 | 8.9 KB |
| `decisions-sidebar-collapse.md` | 拖拽越过阈值即折叠侧栏（240/180 双档） | 动侧栏宽度 / 折叠行为 | 4.1 KB |
| `decisions-sidebar-search.md` | 侧栏全局搜索：内联搜索态（卸载树，顺带停掉 Delete 监听）、最多 10 篇、片段高亮、**冷启动正文按需补读**（`notes[].content` 为空的事实来源）、Enter 不绑定 | 动侧栏搜索 / 结果片段 / 正文来源，或怀疑"搜不到正文"时 | 6.4 KB |
| `decisions-window-fill.md` | 双击标题栏顶部 12px 纵向铺满（宽度不变）；外框/客户区补偿与还原语义 | 动标题栏双击、窗口几何 | 5.5 KB |
| `decisions-glass-layering.md` | 有壁纸时主卡更透、侧栏更深的分层规则 | 动磨砂 tint 分层 | 3.7 KB |
| `decisions-glass-blur.md` | 磨砂"滑块没反应"四轮排查的最终结论（含构建期前缀折叠） | 动 blur/saturate、或怀疑磨砂失效 | 4.2 KB |
| `decisions-ui-polish.md` | **0.6.2 结论唯一真源**：前景 token、动效三曲线、滚动条、字体闸门、sash 三版定稿 | 改主题色 / 动效 / 滚动条 / 空态 | 15.9 KB |
| `decisions-colour-contrast.md` | 拆 `--color-accent`（填充）与 `--color-accent-text`（文字），muted 重定、审计扩到五组口径 | 改任何颜色 token、扩审计 | 9.6 KB |
| `decisions-mono-themes.md` | 黑白主题「纸白 / 墨黑」：100% 黑白灰（无强调色）、新主题内光标为纯黑/纯白（`--color-cursor`）、暗底规则共用 | 加内置主题、改主题光标或黑白配色时 | 5.4 KB |
| `decisions-floral-theme.md` | 花笺主题：用 Floral Notepaper 原生暖纸 + 竹青色板替换忧郁黄，`yellow` → `floral` 迁移与对比度口径 | 改花笺主题、处理旧主题值迁移时 | 3.8 KB |
| `decisions-workspace-dashboard.md` | 工作台默认停概览、四块只读统计、子窗口统一 `ModalShell`、概览设计语言推广 | 动工作台 / 任何弹窗壳 | 19.7 KB |

### 2.2 功能模块

| 文档 | 摘要 | 什么时候读它 | 大小 |
| --- | --- | --- | --- |
| `decisions-ai-integration.md` | AI 双模型 + 本地 RAG（BM25+向量 RRF）+ 润色 + Key 走 DPAPI 的总决策 | 动 AI 检索、润色、模型选择 | 29.2 KB |
| `decisions-ai-api-settings.md` | API 接口改"用户自配 + 搜索模型 + 勾选启用"（BYOK） | 动端点配置 / `ai/endpoints.json` | 6.1 KB |
| `decisions-ai-channel-conversations.md` | 会话按接口（渠道）隔离：`endpointId` + `conversationScope.ts` 三条规则 | 动会话切换、换模型、删端点 | 4.1 KB |
| `decisions-ai-note-write.md` | AI 改笔记的两档权限（`noteWriteMode`）+ Tool Calling 边界 | 动 `noteWrite.ts` / 权限闸门 | 6.7 KB |
| `decisions-ai-conversations.md` | AI 侧栏多会话：新建/切换/历史 | 动会话列表 | 2.2 KB |
| `decisions-ai-autoscroll.md` | 流式滚动跟随失效的根因（160ms 防抖渲染晚于滚动） | 动消息滚动跟随 | 1.8 KB |
| `decisions-ai-sidebar-redesign.md` | AI 侧栏布局去"AI 化"、组件重排 | 动 AI 侧栏结构 | 2.6 KB |
| `decisions-ai-optimization.md` | AI 模块四方向审查结论（功能/性能/观感/可靠），先立基线再优化 | 大改 AI 模块前看基线数字 | 9.1 KB |
| `decisions-subtodo.md` | 待办子任务的数据结构与交互 | 动待办数据模型 | 5.3 KB |
| `decisions-recycle-bin.md` | 笔记回收站的删除/恢复语义 | 动删除逻辑 | 5.8 KB |
| `decisions-export-docx-pdf.md` | 导出 Word/PDF 的选型与前置结论 | 动导出格式 | 5.0 KB |
| `decisions-table-resize.md` | 表格手动调宽：列宽写进上一行 HTML 注释、内边界转移/外边界等比、注释行零高度隐藏、双击重置、只读与便签禁手势 | 动表格渲染、列宽持久化或拖拽手柄 | 9.4 KB |
| `decisions-note-window.md` | 独立笔记窗口：Typora 式自绘头部 + 五菜单 + 完整底栏 + 返回按钮；双窗口保存同步与「谁有未保存输入谁保留」 | 动多窗口、编辑器外壳、或 `note-window:*` 事件 | 8.4 KB |
| `decisions-file-association.md` | `.md` 右键「打开方式」只写 HKCU 的 `OpenWithProgids`（不抢默认）、由 NSIS 钩子写、重装免卸载；外部文件走草稿 → 返回主软件 → 主窗口入库，路径哈希去重 | 动安装器钩子、文件关联、外部 md 打开链路或 `external-*` 命令 | 7.1 KB |
| `decisions-linked-folders-v3.md` | 链接文件夹 v3 决策（v2 形态问题复盘 + D1–D12）：多入口单视图、导入=追加不切换、内置库冻结、默认可编辑、`linked-folders.json` 单文件（无 SQLite）；配套 `dev-guide-linked-folders-v3.md` 写命令契约、文件清单与阶段验收 | 动链接文件夹 / 外部目录浏览与原地编辑 | 5.9 KB |
| `manual-test-linked-folders-v3.md` | 人为验收与体验测试路径：启动方式、夹具说明（`test_temp/manual-fixture`）、10 分钟冒烟路径、A–I 分组检查点（内置库基准/导入追加/树/标签/编辑保存/只读/冲突/缺失离线/观感）、已知边界、体验评分表、问题记录模板与收尾还原 | 人工验收链接文件夹时按顺序执行 | 22.3 KB |
| `decisions-plugin-system.md` | 插件机制 D1–D7：双轨运行、A 档贡献点、中央索引、手动更新、`apiVersion` | 动插件机制的任何决策 | 6.2 KB |
| `decisions-canvas-note-tree.md` | 笔记文件树 → 画布结构图：`ref` 引用节点、曲线连线、`hidden`、`canvas:write` 四个方法、幂等语义 | 动画布条目类型 / 连线样式 / 画布插件 API | 13.4 KB |
| `decisions-plugin-snippet.md` | 片段库插件 D1–D8：只插入不做模板、四个占位符、**无输入 UI 时的交互设计**、权限压到 5 条、删除快照 | 写第二个插件 / 需要"最小权限面"范例 / 改 `examples/qing-snippet` | 5.5 KB |
| `decisions-announcements.md` | 更新日志/通告栏 D1–D10：远程结构化 JSON（Gitee raw 单源）+ 包内快照兜底、三层降级、版本区间、不做签名 | 动告示牌、`announcements.json`、或想换数据源 | 7.0 KB |
| `decisions-changelog.md` | 更新日志按 tag 切换历次版本：左列版本列表 + 右侧正文；拆独立 `changelog.json`（Gitee raw + 包内快照）；顶栏卡片版本下拉；发版同步三处必改 + 通告按需；范围 v0.7.3～v0.9.11 | 动更新日志弹窗、`changelog.json`、`UpdateBadge` 版本切换或发版同步规则 | 7.6 KB |
| `decisions-updater.md` | 软件内自动更新 D1–D6：官方 updater、minisign 私钥=发布权、人工确认后自动重启、Gitee 按 tag 定位清单 + GitHub 尽力而为、`requireSignedVersion`、不做前端热替换；含每次发布的新增手动步骤 | 动 `update.rs` / `updateChecker.ts` / `UpdateAction.tsx` / `release.yml`，或要碰签名密钥时 | 9.9 KB |
| `decisions-architecture-layering.md` | 分层 6 条契约：依赖单向、store 不碰宿主、落盘必须临时文件+rename 且失败抛出、rename 回退非破坏性（先备份再替换）、标题单一实现、子窗口不读 `settingsStore`、画布/图谱直连 fs 登记为例外 | 动 `utils`/`stores` 依赖方向、或要把某处直写改成原子写时（配 `scripts/verify-architecture.mjs`） | 16.1 KB |
| `decisions-markdown-links.md` | Markdown 链接可点：三类目标（外部 / 文内锚点 / 按**标题**匹配的笔记）、Ctrl/Cmd+单击（只读面单击）、scheme 单一真源、跨笔记锚点不支持、滚动原语共享与只读窗上溯祖先 | 动链接点击、`markdownLinks.ts` / `markdownLinkActions.ts` / `linkScheme.ts` / `editorScrollJump.ts`，或要加第四种目标时（配 `npm run verify:markdown-links`） | 10.2 KB |
| `decisions-multiplatform.md` | 多端扩展选型：方案 A 单库渐进适配（对比双壳/网页版）、五端能力矩阵、平台耦合清单、P0 抽象→P1 Linux→P2 Android(精简)→P3 iOS 执行清单 | 规划或动手 Linux/macOS/Android/iOS 任一端前；判断某能力能否上移动端时 | 11 KB |

## 3. 专题（分析与评审）

| 文档 | 摘要 | 什么时候读它 | 大小 |
| --- | --- | --- | --- |
| `plugin-guide.md` | **插件入门**：提供了什么能力、怎么维护、怎么装插件、怎么开发插件（权限表、API 速查、错误码与限额、最小示例），以及端到端验收判据（`npm run verify:plugin-e2e` / `verify:plugin-snippet`） | 想写插件 / 想知道插件能干什么 / 发版前验收 | 25.0 KB |
| `verification-plugin-l1.md` | L1 插件**实测**做了什么：Worker 隔离、两阶段安装、权限闸门、CSP 只在 release 生效、14 项验收 | 动 `src/plugin/`、`src-tauri/plugin*.rs` | 13.9 KB |
| `analysis-extension-host.md` | 把 Worker 插件扩成 VS Code 式扩展宿主的取舍：不自带 Node、P0–P2 分期、CM6 七条硬约束 | 读插件 P1a 取舍（编辑器 API 已交付、独立宿主 P1b 未做） | 27.8 KB |
| `analysis-vscode-extension-ecosystem.md` | VS Code 扩展生态五维分析：规模、蠕虫事件、安装量陷阱、命名空间抢注 | 评审插件分发/更新策略时 | 21.2 KB |
| `review-performance-security.md` | 2026-10-24 性能与安全静态审查（P0/P1 分级清单） | 查安全边界、`fs:scope`、CSP 的来历 | 18.7 KB |
| `verify-batch3.md` | 批次 3 验证报告：CSP + capability 收紧的静态/构建期/探针结果 | 改 CSP 或 capability 时对照 | 11.4 KB |
| `verify-batch4.md` | 批次 4 验证报告：协作服务器限流与鉴权加固 | 动 `collab-server/` | 5.6 KB |
| `test-plan-ai-optimization.md` | AI 优化的验收清单（每项给"失败特征"） | 回归 AI 优化改动 | 4.8 KB |
| `plan-ai-capability-expansion.md` | AI 能力扩展路线图（第一波已定范围，未动代码） | 规划 AI 新能力时 | 12.2 KB |
| `analysis-tree-index-persistence.md` | 资源管理器删除/重命名重启回退：`index.backup.json` 按覆盖度胜出 + 备份冻结 + 索引写盘未 flush | 动 `notes/index.json` 读写、删除/改名持久化、退出流程 | 18.9 KB |
| `analysis-tree-space-key.md` | 树内联重命名输入空格被吞并误触折叠：树级 keydown 未排除输入框 + 未处理 IME | 动 `NoteTree.tsx` 键盘模型或内联重命名 | 15.7 KB |

## 4. 存档：不要当现状读

| 文档 | 摘要 | 什么时候读它 | 大小 |
| --- | --- | --- | --- |
| `prompt-workspace-shell-and-glass.md` | 工作区「三浮卡 + 毛玻璃」重构任务书（含 D10 冲突裁决顺序） | 只在复盘壳层来历 | 36.7 KB |
| `prompts-fix-performance-security.md` | 性能安全修复四批次投喂提示词（依赖顺序不可跳） | 只在复盘修复批次 | 26.0 KB |
| `prompt-ui-polish.md` | 0.6.2 美化执行提示词（派生自 `decisions-ui-polish.md`，冲突以决策为准） | 已执行完，存档 | 18.6 KB |
| `prompt-workspace-dashboard.md` | 工作台概览执行提示词（派生自 `decisions-workspace-dashboard.md`） | 已执行完，存档 | 22.5 KB |
| `prompt-workspace-layout-round1.md` | 第二阶段「工作台/画布对齐笔记页外壳」任务书 | 已执行完，存档 | 8.8 KB |
| `prompt-todo-sidebar-round4.md` | 待办左栏第 4 轮交互修复任务书（定稿，勿回改） | 只在复盘待办左栏 | 6.5 KB |
| `plan-topbar-menus.md` | 顶栏改造的可执行方案（配套 `decisions-topbar-menus.md`） | 已执行完，存档 | 11.9 KB |

> **注意**：`prompt-*` / `prompts-*` 里写的行号、文件名会漂移，`verification-plugin-l1.md` 明确记过
> "与提示词的偏离"——**以偏离记录为准**。

## 我想改 X → 先读哪篇

| 我想改 | 先读 | 再读 |
| --- | --- | --- |
| 主题色 / 配色 / 对比度 | `decisions-ui-polish.md`（D1/D11） | `decisions-colour-contrast.md` + `topics/tokens-colour.md` |
| 磨砂 / 玻璃 / 壁纸 | `decisions-glass-layering.md` | `decisions-glass-blur.md`（四轮排查结论） |
| 顶栏 / 菜单 / 传送门 | `decisions-topbar-menus.md` | `release-notes-titlebar.md`（用户口径） |
| 编辑器菜单 / 排版命令 | `decisions-editor-menubar.md` | `decisions-typora-editor.md`（编辑器内核） |
| 底栏 / 字数统计 / 目录列 | `decisions-editor-statusbar.md` | `decisions-typora-editor.md`（编辑器内核） |
| 编辑器打字卡顿 / 逐键开销 | `decisions-editor-typing-performance.md` | `decisions-editor-statusbar.md`（统计口径）+ `decisions-code-block.md`（代码块渲染） |
| 独立笔记窗口 / 多窗口同步 | `decisions-note-window.md` | `topics/ui-rules.md` + `decisions-architecture-layering.md`（子窗口不读 store） |
| 侧栏 / 文件树 / 右键 | `decisions-file-tree.md` | `decisions-sidebar-collapse.md` + `topics/layout.md` |
| 侧栏搜索 / 关键词高亮 | `decisions-sidebar-search.md` | `topics/ui-rules.md`（行几何、高亮类）+ `src/utils/noteSearch.ts` |
| 笔记标签栏 / 拖拽 | `decisions-note-tabs.md` | `topics/ui-rules.md` |
| 待办 / 子任务 / 描述 | `decisions-subtodo.md` | `topics/ui-rules.md`（横线本与行几何） |
| 动画 / 曲线 / 滚动条 | `decisions-ui-polish.md`（D5–D7/D10） | `topics/ui-rules.md` |
| AI 栏 / 模型选择 / 润色 | `decisions-ai-integration.md` | `topics/ai-module.md` |
| AI 端点 / API Key | `decisions-ai-api-settings.md` | `topics/ai-module.md` |
| AI 会话 / 切换模型 | `decisions-ai-channel-conversations.md` | `decisions-ai-conversations.md` |
| AI 写笔记 / 权限 | `decisions-ai-note-write.md` | `topics/ai-module.md` |
| 工作台 / 概览 / 弹窗 | `decisions-workspace-dashboard.md` | `decisions-layout-unification.md` |
| 想开发插件 / 装插件 | `plugin-guide.md` | `examples/*/src/qing.d.ts` |
| 插件机制 / 权限 / 安装 | `verification-plugin-l1.md` | `decisions-plugin-system.md` + `topics/plugin-system.md` |
| 画布条目 / 连线 / 笔记树 | `decisions-canvas-note-tree.md` | `src/types/canvas.ts` + `src/utils/canvasGeometry.ts` |
| 插件 API / 编辑器 / CM6 | `analysis-extension-host.md`（P1a）——编辑器 API 是 **CodeMirror 6** 映射：`getText(range?)` / `getSelection()` / `replace()` / `setDecorations()`，权限 `editor:read\|write\|decorate`（`setSelection` 不在交付物，新码 `editor:selection` 排 P1a-2） | `analysis-vscode-extension-ecosystem.md` |
| 数据目录 / 迁移 / 图片 | `review-performance-security.md` | `topics/env.md` |
| CSP / capability / `fs:scope` | `verify-batch3.md` | `review-performance-security.md` |
| 导出 / PDF / Word | `decisions-export-docx-pdf.md` | `user-manual.md` |
| 发布 / tag / CI | （不在 docs）`topics/git-release.md` | `topics/verify-runbook.md`（产物与验收） |
| 软件内自动更新 / 签名密钥 | `decisions-updater.md` | `decisions-announcements.md`（Gitee raw 通道的实测数据） |
| 窗口贴合 / 双击缝隙成组 | `decisions-window-binding.md` | `decisions-note-window.md`（窗口生命周期）+ `topics/ui-rules.md`（不可见缩放边框） |
| 多平台（Linux / macOS / Android / iOS） | `decisions-multiplatform.md` | `topics/verify-runbook.md`（各端验收）+ `topics/env.md`（工具链） |

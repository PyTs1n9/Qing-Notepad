# 更新日志（按 tag 切换历次版本）—— 决策记录

> **TL;DR**：软件内「更新日志」从平铺公告改为「左侧版本列表 + 右侧正文」，可切换查看
> 历次 tag 的说明；数据从 `announcements.json` 拆出独立的 `changelog.json`（Gitee raw
> + 包内快照）；顶栏更新卡片内加版本下拉切换器。范围 = 现有 14 个版本（v0.7.3～v0.9.11）。

## 背景与约束

- 现状「更新日志」= `ChangelogModal`（帮助菜单 + 标题栏喇叭按钮），复用
  `AnnouncementBoard` 把 `announcements.json` 的公告全部平铺，没有版本维度。
- **容量已接近上限**：`announcements.json` 61,840 字节，而 `src/utils/announcements.ts`
  硬上限 `MAX_RESPONSE_CHARS = 65,536`、`MAX_ITEMS = 20`（已 14 条，均 4.4 KB/条）。
  约再发 1 个版本整包会被 schema guard 拒收（`parseFeed` 返回 null → 降级包内快照）。
  这是既有隐患，本需求一并解决。
- 仓库 37 个 tag（v0.1.0～v0.9.11），`announcements.json` 只覆盖 14 个（v0.7.3～v0.9.11）。
  更早版本的说明没有统一存放：`UPDATE.md` 是覆盖式（只剩最新一版），历史只散落在
  GitHub Releases 页面。
- 顶栏更新卡片 `UpdateBadge`（360px 悬浮卡，仅在有新版本时出现）与
  `UpdateCheckModal`（帮助 → 检查更新）的正文均来自 updater 清单 `notes`（即 `UPDATE.md`
  内容），只有「最新版」一段。

## 已确认的决策

### D1｜范围：现有 14 个版本（v0.7.3～v0.9.11），不补更早 tag

理由：`announcements.json` 已有 14 个版本的中英双语文案，零新文案；更早的 23 个 tag
需从 GitHub Releases 逐个整理，体积与工作量都不成正比。未收录的版本不出现在列表里。

### D2｜数据源：拆独立 `changelog.json`

- 仓库根新增 `changelog.json`，与 `announcements.json` 同一套通道：Gitee raw 远程 feed
  + 构建期 `?raw` 包内快照 + 磁盘缓存三层降级。
- 现有 14 条 `kind: "update"` 条目从 `announcements.json` 迁出（一次性迁移）；
  `announcements.json` 只留 `notice` / `maintenance` / `critical` 类通告（迁移后为空）。
- 独立容量上限，不与公告共用（拟：256 KB / 60 条 / 单条正文 8 KB，沿用公告的护栏思路）。
- 新 schema 显式携带 tag / 版本号 / 发布日期，不再从 `id` 与 `link` 字符串反推
  （现行 `v0.7.3` 条目的 `link` 是 releases 列表页，根本没有 tag）。

理由：两份数据的生命周期不同（公告是临时性、带有效期/严重度；更新日志按 tag 累积、
只增不改）；`announcements.json` 已用掉 94% 容量，继续合写必爆；历次 tag 切换需要
可排序的版本号与日期字段。

### D3｜UI：左侧版本列表 + 右侧正文

- `ChangelogModal` 改两栏：左列每个版本一行，显示 **版本号 + 发布日期 + 「当前版本」徽标**
  （`APP_VERSION` 命中时）；默认选中最新版本；右列渲染所选版本的标题与正文（Markdown）。
- 顶栏更新卡片（`UpdateBadge`，360px）内加**版本切换器**，不离开卡片即可看历次版本说明；
  下载/安装按钮与「发现新版本」标题不随切换变化。
- 不做已读点、不做忽略（历史日志是只读档案，不需要 dismiss）。
- 帮助 → 检查更新（`UpdateCheckModal`）不在本次改动范围，保持现状。

理由：GitHub Releases 式的「左列表 + 右正文」是版本日志的通用心智模型；公告的
已读/忽略语义对历史日志无意义。

### D4｜登录弹窗公告栏：保留机制，只展示非 update 通告

- `AuthModal` 左侧告示牌保留（已读/忽略/空态机制不动），数据来源仍是 `announcements.json`；
  迁出后当前为空，显示既有「暂无通告」空态。
- 公告栏不再出现历史版本更新（那些已归「更新日志」）。

### D5｜发版同步：手工维护，三处必改 + 通告按需

- `changelog.json` 新增条目由人工维护，与 `UPDATE.md`、`releaseBody` 同样手工保证一致。
- 发版三处必改：`release.yml::releaseBody`、`UPDATE.md`、`changelog.json`（历次版本日志）；
  `announcements.json` 只放 `notice` / `maintenance` / `critical` 通告，有通告才新增
  （`update` 条目已迁出，发版不再写它）。
- 规则同步更新到 `AGENTS.md` §Release Content Sync 与项目记忆。

### D6｜顶栏卡片版本切换器：下拉选择器

- 卡片内显示当前查看的版本，点开展开全部版本列表，可直接跳转任意版本。

## 已否方案

| 方案 | 结论 | 理由 |
| --- | --- | --- |
| 扩展 `announcements.json`（加 `version` 字段 + 抬上限） | 否 | 61.8/65.5 KB、14/20 条已近上限；公告与日志生命周期不同；tag 仍需显式字段 |
| 纯包内静态数据（不设远程 feed） | 否 | 改历史文案必须发版才生效；与既有 Gitee raw 通道不一致 |
| 运行时拉 GitHub Releases API | 否 | 配额、隐私与可达性问题（`decisions-announcements.md` D1/D7 既有结论） |

## 落地改动面（已实施）

| 类型 | 路径 |
| --- | --- |
| 新增 | `changelog.json`（仓库根，14 条迁移自 `announcements.json`，56.9 KB） |
| 新增 | `src/utils/changelog.ts`（解析 / 快照 / 磁盘缓存 / 网络刷新；上限 256 KB / 60 条） |
| 新增 | `docs/decisions-changelog.md`（本文件） |
| 修改 | `src/components/Help/ChangelogModal.tsx`（两栏：左 176px 版本列表 + 右正文，默认最新版，无刷新按钮/已读/忽略） |
| 修改 | `src/components/Layout/UpdateBadge.tsx`（卡片内自绘版本下拉，默认可用新版本；合成条目兜底） |
| 修改 | `src/utils/storage.ts`（`loadChangelogCache` / `saveChangelogCache`，数据根 `changelog/cache.json`） |
| 修改 | `src/utils/announcements.ts`（导出 `stripImages` 供 changelog 复用） |
| 修改 | `announcements.json`（items 清空，只留 schema 骨架） |
| 修改 | `src/App.tsx`（idle 3s 同时刷新 announcements 与 changelog） |
| 修改 | `src/components/Layout/TitleBar.tsx`（喇叭按钮标题改为「更新日志」`helpChangelog`；红点仍按 announcements 未读，当前恒灭） |
| 修改 | `src/utils/i18n/parts/settings.ts`（新增 `changelog*` 5 键；移除不再使用的 `announcementRefresh/Refreshing/UpToDate/LoadFailed/Button`） |
| 修改 | `AGENTS.md`、`.workbuddy/memory/MEMORY.md`（发版同步三处必改 + 通告按需） |
| 修改 | `scripts/verify-architecture.mjs`（`UTILS_TO_STORES_WHITELIST` 登记 `changelog.ts`） |
| 修改 | `docs/INDEX.md`、`docs/user-manual.md`、`docs/user-faq.md`（入口措辞与历次版本用法） |

**未改动**：`UpdateCheckModal`（帮助 → 检查更新）、`AnnouncementBoard`、`AuthModal` 公告栏（数据清空后显示既有空态）。

**已知取舍**：`TitleBar` 喇叭的未读红点按 announcements 快照判断，`update` 迁出后恒灭；更新日志本身不设未读（D3）。

## 验证记录（2026-12-28）

- `npx tsc --noEmit` 通过；`npm test` 13 文件 120 测试通过。
- `npm run build`（PowerShell）→ `tauri build --no-bundle` → `verify:webview`：`ok: true`，零控制台错误。
- WebView2 探针：弹窗 680×560，左列 176px / 右列 503px，14 个版本，默认选中最新版并带「当前版本」徽标；点击 v0.9.10 后右列标题/正文同步切换。
- headless Edge 隔离探针（`UpdateBadge` 仅在可用更新时挂载，线上清单不触发）：卡片 360px，下拉 15 项（v0.9.12 新版本 + 14 条历史），v0.9.11 标「当前版本」；选 v0.9.10 后触发按钮与正文同步切换，零异常。

## 待定问题

（无。实现期出现的细节按本文件原则取舍，必要时在本文件追加。）

# 花笺主题：用 Floral Notepaper 原生主题替换忧郁黄

状态：已实施（2026-12-28）

## 背景

内置「忧郁黄」主题（`yellow`）整体是低饱和米黄。用户要求把它换成 GitHub 上
[花笺 Floral Notepaper](https://github.com/Achilng/floral-notepaper) 的原生主题
（MIT）：暖宣纸底 + 墨色文字 + 竹青强调色。

## 结论

### 1. 主题标识由 `yellow` 改为 `floral`

- `ThemeType`：`"yellow"` → `"floral"`；CSS 类 `.theme-yellow` → `.theme-floral`。
- 旧设置文件里的 `"yellow"` 通过 `normalizeTheme()` 归一到 `"floral"`：
  `loadSettings` 与 `applyTheme` 两处都归一，主窗口与独立子窗口（便签 / 磁贴 /
  笔记窗）都不会掉回蓝色默认主题。
- 设置页显示名：中文「花笺」、英文「Floral」；i18n key `yellowTheme` → `floralTheme`。
- `THEME_COLORS.floral`、`SettingsModal` 预览色块同步替换；主题网格仍为 3 列 6 项。

### 2. 色板：取自花笺 `@theme` 原生 token

花笺原生浅色主题（`src/App.css` 的 `@theme`）：

`paper #f6f3ec`、`paper-warm #f0ebe0`、`paper-deep #e8e1d3`、`ink #1a1a18`、
`ink-soft #3d3d38`、`ink-faint #8a8a80`、`bamboo #2d5a3d`、`bamboo-mist #e8f0eb`、
`stone #6b6b62`。

映射到本应用的 token：

| Token | 值 | 来源 / 说明 |
| --- | --- | --- |
| `--color-bg-primary` | `#f6f3ec` | 花笺 `paper` |
| `--color-bg-secondary` | `#f0ebe0` | 花笺 `paper-warm` |
| `--color-bg-sidebar` | `#ede7da` | 取 `paper-warm` 与 `paper-deep` 之间，补齐四表面层级 |
| `--color-bg-shell` | `#e8e1d3` | 花笺 `paper-deep` |
| `--color-bg-hover` | `#e8e1d3` | `paper-deep` |
| `--color-bg-active` | `#dfd8c8` | 比 `paper-deep` 再深一档 |
| `--color-text-primary` | `#1a1a18` | 花笺 `ink` |
| `--color-text-secondary` | `#3d3d38` | 花笺 `ink-soft` |
| `--color-text-muted` | `#625f56` | 由 `ink-faint #8a8a80` 压深：原值在合成侧栏只有约 3.2:1 |
| `--color-border` | `#d9d2c2` | `paper-deep` 与 `stone` 之间 |
| `--color-accent` | `#2d5a3d` | 花笺 `bamboo` |
| `--color-accent-hover` | `#244a32` | 竹青压深 |
| `--color-accent-light` | `#e8f0eb` | 花笺 `bamboo-mist` |
| `--color-accent-text` | `#2d5a3d` | 竹青在纸面上 7.17:1，可同时做填充与文字 |
| `--color-danger` | `#b3261e` | 深朱砂（花笺未定义语义色，取与暖纸协调的低明度红） |
| `--color-success` | `#2d5a3d` | 竹青 |
| `--color-warning` | `#9a4a06` | 暖赭石；`#b45309` 在纸面只有 4.22:1，压深一档 |
| `--color-on-accent` | `#ffffff` | 白字在 `#2d5a3d` 上 7.95:1 |
| `--color-on-success` | `#ffffff` | 7.95:1 |
| `--color-on-danger` | `#ffffff` | 6.54:1 |
| `--color-on-warning` | `#ffffff` | 6.26:1 |

代码语法色沿用浅色主题默认的 `--code-token-hue: 30%`，不额外覆盖；
`string` / `number` / `danger` 均混回正文墨色，保持可读。

### 3. 对比度实测（`node scripts/verify-contrast.mjs`）

| 口径 | 花笺 `floral` |
| --- | --- |
| 文字三档对 `bg-primary` | 15.73 / 9.85 / 5.76 |
| `accent-text` 对合成侧栏（tint 80） | 6.39 |
| `accent-text` 对合成主卡（tint 60） | 6.74 |
| `accent-text` 对 `bg-accent/15` 洗色 | 5.71 |
| 最透明档（tint 0 + boost）muted / accent-text | 8.39 / 11.44 |

全部 ≥ 4.5:1；六主题审计共 228 组、226 组达标，2 组为既有非闸门口径。

## 未采用

- **保留 `yellow` 内部键、只换色值**：会让代码里长期存在名为 yellow 的竹青主题；
  改为 `floral` 并在两处入口归一旧值，迁移成本只有两个 `normalizeTheme` 调用。
- **照搬 `ink-faint #8a8a80` 当 muted**：在合成侧栏/主卡上低于 4.5:1，按既有审计口径压深。
- **照搬 `#b45309` 当 warning**：在 `bg-secondary` 上只有 4.22:1，压深到 `#9a4a06`。

## 待定

无。

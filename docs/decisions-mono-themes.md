# 黑白主题（纸白 / 墨黑）：100% 黑白灰 + 黑白光标

状态：已实施（2026-12-28）

## 背景

内置主题（深色 / 蓝调 / 花笺 / 清新绿）都带有整面色彩倾向。需要一套以黑白灰为主的内置主题；
闪烁光标不能继续跟 `--color-accent` 走。初版按「90% 黑白 + 10% 强调色」做了信号红
（`#e00000` / `#ff3b30`，后调为 `#b3261e` / `#e5534b`），用户反馈红色突兀，最终改为
**纯 100% 黑白灰、不保留任何色相**，强调色本身也落在黑白灰上。

## 结论

### 1. 新增两个内置主题：`paper`（纸白）与 `ink`（墨黑）

- `ThemeType` 含 `"paper"` / `"ink"`；类名 `.theme-paper` / `.theme-ink`，加入
  `utils/theme.ts::THEME_CLASSES` 清理列表。
- 设置页主题网格为 `md:grid-cols-3`（6 个主题排成两行三列）。
- `THEME_COLORS` 同步登记两套预设，切到自定义调色板时仍能带入。

### 2. 色板：全部为中性灰阶，没有色相

| Token | 纸白 `paper` | 墨黑 `ink` | 说明 |
| --- | --- | --- | --- |
| `--color-bg-primary` | `#ffffff` | `#0b0b0b` | 主背景 |
| `--color-bg-secondary` | `#f2f2f2` | `#171717` | 次背景 / 卡片 |
| `--color-bg-sidebar` | `#e8e8e8` | `#111111` | 侧栏 |
| `--color-bg-shell` | `#d2d2d2` | `#000000` | 外壳槽 |
| `--color-bg-hover` | `#e0e0e0` | `#202020` | 悬停 |
| `--color-bg-active` | `#cfcfcf` | `#2b2b2b` | 选中 |
| `--color-text-primary` | `#000000` | `#ffffff` | 正文 |
| `--color-text-secondary` | `#2b2b2b` | `#d4d4d4` | 次要 |
| `--color-text-muted` | `#5c5c5c` | `#a3a3a3` | 弱化 |
| `--color-border` | `#c6c6c6` | `#333333` | 描边 |
| `--color-accent` | `#000000` | `#ffffff` | 强调填充（黑 / 白） |
| `--color-accent-hover` | `#262626` | `#e0e0e0` | 填充悬停 |
| `--color-accent-light` | `#e6e6e6` | `#262626` | 选中行浅底 |
| `--color-accent-text` | `#000000` | `#ffffff` | 强调文字 |
| `--color-danger` | `#000000` | `#ffffff` | 危险（黑 / 白块） |
| `--color-success` | `#1a1a1a` | `#e6e6e6` | 成功（近黑 / 浅灰块） |
| `--color-warning` | `#5c5c5c` | `#a3a3a3` | 警告（灰块） |
| `--color-on-accent` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-success` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-danger` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-warning` | `#ffffff` | `#000000` | 色块前景 |

- 强调填充取纯黑（纸白）/ 纯白（墨黑），选中行、焦点环、链接文字都走中性灰阶；
  语义色 `danger` / `success` / `warning` 用黑 / 近黑 / 灰块区分，不引入任何色相。
- 代码语法色：`:root.theme-paper, :root.theme-ink { --code-token-hue: 100% }`，
  `string` / `number` / `danger` 分别落到黑、灰、近黑，保持纯灰度。

### 3. 闪烁光标：新主题内为纯黑 / 纯白，其他主题不变

- 新增 token `--color-cursor`，**只在** `.theme-paper`（`#000000`）与 `.theme-ink`
  （`#ffffff`）中声明，不写进 `:root`。
- 消费端用带回退的 `var(--color-cursor, <原值>)`：
  - 主编辑器 / 独立笔记窗 `MarkdownSourceEditor.tsx` 的 `.cm-cursor`：
    `var(--color-cursor, var(--color-accent))`。
  - 便签 `StickyNote.tsx` 的 `.cm-content` `caretColor`：
    `var(--color-cursor, var(--color-accent-text))`。
  - 遗留 `.sticky-mode .sticky-content` 的 `caret-color` 同上。
- 未声明时回退到各主题原有值，所以深色 / 蓝调 / 花笺 / 清新绿 / 自定义主题的
  光标观感不变。
- 云端协作编辑器 `CloudNoteEditor` 的光标是协作者身份色（`--collab-user-color`），
  不属于主题强调色，保持原样。

### 4. 暗底共用规则

- `.theme-ink` 与 `.theme-dark` 同为暗底，原先 8 处 `.theme-dark` 专用的内高光 /
  阴影 / 井槽规则改为 `:is(.theme-dark, .theme-ink)`，避免两套暗底各写一份。
- 顺带修正一处既有的层叠问题：`.theme-dark` 色板块写在 `:root` 之前，其
  `--paper-grain`（0.022）与 `:root` 的默认值同权重、后者在后，实际一直未生效；
  现以 `:root.theme-dark, :root.theme-ink` 在 `:root` 之后重申，墨黑也使用更轻的纸纹。

### 5. 对比度实测（`node scripts/verify-contrast.mjs`）

审计覆盖六个主题，共 228 组组合、226 组 ≥ 4.5:1，2 组为既有非闸门口径
（`bg-danger/80 (disabled)`），零失败。

| 口径 | 纸白 | 墨黑 |
| --- | --- | --- |
| 文字三档对 `bg-primary` | 21.00 / 14.16 / 6.69 | 19.68 / 13.28 / 7.80 |
| `accent-text` 对合成侧栏（tint 80） | 16.52 | 19.30 |
| `accent-text` 对合成主卡（tint 60） | 17.94 | 20.14 |
| `accent-text` 对 `bg-accent/15` 洗色 | 14.88 | 13.20 |
| 最透明档（tint 0 + boost）muted / accent-text | 9.36 / 13.89 | 14.17 / 21.00 |

## 未采用

- **保留 10% 强调色（初版信号红）**：用户明确反馈红色突兀，要求纯 100% 黑白；
  全部 token 改回中性灰阶。
- **只做自定义主题预设**：自定义色板只有一个 `CustomColors` 槽，无法在设置页作为
  内置主题一次选中；且自定义主题的光标派生仍走 accent，不会得到黑白光标。
- **把全部主题的光标改成黑白**：用户明确只在新主题内改，避免改变既有主题的观感。
- **给 `--color-cursor` 写 `:root` 默认值**：会让既有主题的光标值改变；回退写法可以
  做到零影响。

## 待定

无。

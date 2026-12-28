# 黑白主题（纸白 / 墨黑）：90% 黑白 + 10% 高对比度信号红

状态：已实施（2026-12-28）

## 背景

内置主题（深色 / 蓝调 / 忧郁黄 / 清新绿）都带有整面色彩倾向。需要一套以黑白灰为主、
只用一种高对比度颜色做强调的内置主题；闪烁光标不能继续跟 `--color-accent` 走，
否则红色光标会打破「90% 黑白」的观感。

## 结论

### 1. 新增两个内置主题：`paper`（纸白）与 `ink`（墨黑）

- `ThemeType` 扩为 `"dark" | "blue" | "yellow" | "green" | "paper" | "ink" | "custom"`。
- 类名 `.theme-paper` / `.theme-ink`，加入 `utils/theme.ts::THEME_CLASSES` 清理列表。
- 设置页主题网格由 `md:grid-cols-4` 改为 `md:grid-cols-3`（6 个主题排成两行三列）。
- `THEME_COLORS` 同步登记两套预设，切到自定义调色板时仍能带入。

### 2. 色板：表面与文字完全去色，红只出现在强调处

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
| `--color-accent` | `#b3261e` | `#e5534b` | 深朱砂 / 柔珊瑚红（填充） |
| `--color-accent-hover` | `#9a2019` | `#ef6a60` | 填充悬停 |
| `--color-accent-light` | `#f4e3e1` | `#2c1613` | 选中行浅底 |
| `--color-accent-text` | `#9a2019` | `#ef6a60` | 强调文字 |
| `--color-danger` | `#b3261e` | `#e5534b` | 危险（同属红色家族） |
| `--color-success` | `#1a1a1a` | `#ffffff` | 成功 → 墨块 / 白块 |
| `--color-warning` | `#5c5c5c` | `#a3a3a3` | 警告 → 灰块 |
| `--color-on-accent` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-success` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-danger` | `#ffffff` | `#000000` | 色块前景 |
| `--color-on-warning` | `#ffffff` | `#000000` | 色块前景 |

初版强调色用 `#e00000` / `#ff3b30`，实测对比度足够但用户反馈过于刺眼；改为同色相、低明度的深朱砂 / 柔珊瑚红，仍满足全部 4.5:1 闸门。

`success` / `warning` 不再使用绿 / 黄：这两个语义色只占极少像素，但保留它们会让主题
变成「黑白 + 红 + 绿 + 黄」。改用墨块 / 灰块 / 白块后，界面色彩只剩信号红一种；
图标与文案仍然承担语义。`danger` 保留红色，与强调色同一家族。

### 3. 闪烁光标：新主题内为纯黑 / 纯白，其他主题不变

- 新增 token `--color-cursor`，**只在** `.theme-paper`（`#000000`）与 `.theme-ink`
  （`#ffffff`）中声明，不写进 `:root`。
- 消费端用带回退的 `var(--color-cursor, <原值>)`：
  - 主编辑器 / 独立笔记窗 `MarkdownSourceEditor.tsx` 的 `.cm-cursor`：
    `var(--color-cursor, var(--color-accent))`。
  - 便签 `StickyNote.tsx` 的 `.cm-content` `caretColor`：
    `var(--color-cursor, var(--color-accent-text))`。
  - 遗留 `.sticky-mode .sticky-content` 的 `caret-color` 同上。
- 未声明时回退到各主题原有值，所以深色 / 蓝调 / 忧郁黄 / 清新绿 / 自定义主题的
  光标观感不变。
- 云端协作编辑器 `CloudNoteEditor` 的光标是协作者身份色（`--collab-user-color`），
  不属于主题强调色，保持原样。

### 4. 暗底共用规则与代码语法色

- `.theme-ink` 与 `.theme-dark` 同为暗底，原先 8 处 `.theme-dark` 专用的内高光 /
  阴影 / 井槽规则改为 `:is(.theme-dark, .theme-ink)`，避免两套暗底各写一份。
- `:root.theme-paper, :root.theme-ink { --code-token-hue: 100% }`：代码语法色直接
  取墨色 / 灰 / 信号红，不把色相混回正文色。
- 顺带修正一处既有的层叠问题：`.theme-dark` 色板块写在 `:root` 之前，其
  `--paper-grain`（0.022）与 `:root` 的默认值同权重、后者在后，实际一直未生效；
  现以 `:root.theme-dark, :root.theme-ink` 在 `:root` 之后重申，墨黑也使用更轻的纸纹。

### 5. 对比度实测（`node scripts/verify-contrast.mjs`）

审计扩展到六个主题，共 228 组组合、224 组 ≥ 4.5:1，4 组为既有非闸门口径
（`bg-danger/80 (disabled)` 等），零失败。

| 口径 | 纸白 | 墨黑 |
| --- | --- | --- |
| 文字三档对 `bg-primary` | 21.00 / 14.16 / 6.69 | 19.68 / 13.28 / 7.80 |
| `accent-text` 对合成侧栏（tint 80） | 6.37 | 6.34 |
| `accent-text` 对合成主卡（tint 60） | 6.91 | 6.62 |
| `accent-text` 对 `bg-accent/15` 洗色 | 6.30 | 5.60 |
| 最透明档（tint 0 + boost）muted / accent-text | 9.36 / 11.99 | 14.17 / 15.38 |

## 未采用

- **只做自定义主题预设**：自定义色板只有一个 `CustomColors` 槽，无法在设置页作为
  内置主题一次选中；且自定义主题的光标派生仍走 accent，不会得到黑白光标。
- **把全部主题的光标改成黑白**：用户明确只在新主题内改，避免改变既有四个主题的观感。
- **保留绿色成功 / 黄色警告**：会破坏「90% 黑白 + 10% 单色」的约束。
- **给 `--color-cursor` 写 `:root` 默认值**：会让既有主题的光标值改变；回退写法可以
  做到零影响。

## 待定

无。

# 决策：多平台扩展（Linux / macOS / Android / iOS/iPadOS）

> **TL;DR** 不重写、不换栈：仍是 Tauri 2 + React 19 + TS 一套代码库。
> 约七成代码（前端 + Rust 业务核心）可跨五端复用，阻塞点集中在**平台适配层**（托盘、
> 单实例、全局快捷键、窗口贴合、DPAPI、WebView2 PDF、NSIS 文件关联、浮动多窗口）
> 与**打包配置**（当前 `bundle.targets: "nsis"`）。采用**方案 A：单库渐进适配**，
> 先做平台抽象层（P0），首个打通 **Linux**，移动端按**精简档**（笔记+待办+同步）裁剪。
> 官方事实与链接见 §6；所有能力判断以锁定版本 `@tauri-apps/cli ~2.12.4` 对应文档为准。

## D0 决策前提（本轮已定）

| 项 | 结论 | 依据 |
| --- | --- | --- |
| 技术路线 | 方案 A：单库 + 条件编译 + 平台适配层 | 见 §1 三方案对比 |
| 首个目标 | Linux | 无需签名/账号，Windows 上用 WSL/虚拟机即可构建，最快验证抽象层 |
| 移动端范围 | 精简档：笔记 + 待办 + 同步 | 砍掉浮动多窗口、托盘、插件、WASM 检索；工作量可控且更贴合手机 |
| 现有构建条件 | Windows 机器 + Android Studio（无 Mac / 无 Xcode / 无开发者账号） | P3（iOS/macOS）在条件具备前**不可交付**，只能停在代码准备 |
| 本轮交付 | 决策文档 + 分阶段执行清单，**不改代码** | 用户确认 |

## D1 为什么选方案 A

三方案对比（按"稳妥技术优先"排序）：

### 方案 A：单库渐进适配（推荐）

- **技术栈**：保持 Tauri 2 + React 19 + TS + Zustand；Rust 侧用 `#[cfg]` 隔离平台差异，
  新增 `platform/` 适配模块统一封装凭据存储、PDF 导出、数据目录；capabilities 按平台拆分。
- **为什么适合**：现有前端基本不碰宿主 API（经 `utils/` 与 `stores/` 单向收敛），
  Rust 业务核心用 `std::fs` + `serde`，本身跨平台；差异是**可枚举的少数点**，不是结构性重写。
- **开发难度 / 维护成本**：中。一次抽象投入，五端共享；每端可独立回退，不污染 `main`。
- **目标地区可用性**：桌面走官网自托管分发；Android 国内走应用宝/华为等商店（Google Play 非必需）；
  iOS 需 Apple 开发者账号，上架受当地法规约束。
- **你得自己管的东西**：平台适配层、各端签名材料、国内安卓渠道包、Linux 多发行版 WebKitGTK 差异。
- **主要风险**：低端安卓 WebView 的 WASM 性能（精简档已规避）；四套 WebView 渲染差异需真机复测。

### 方案 B：桌面 / 移动双壳

- **技术栈**：共享前端与 Rust 核心，但拆成两个 `tauri.conf.json` + 两套 capabilities，
  移动壳不注册桌面专属插件与窗口。
- **为什么适合**：能力清单更干净，移动端不会背桌面权限。
- **开发难度 / 维护成本**：中高。两份配置、两套打包脚本，共用改动需手动同步。
- **目标地区可用性**：同方案 A。
- **你得自己管的东西**：两份配置的一致性（易漂移）。
- **主要风险**：版本与依赖升级时双份清单漏改，CI 需分别维护。

### 方案 C：移动端改用现有 main-web 零构建网页版

- **技术栈**：`web/` 产品线直接作为手机/平板入口，不上架。
- **为什么适合**：成本最低，无需签名与商店。
- **开发难度 / 维护成本**：低。
- **目标地区可用性**：浏览器可达即可。
- **你得自己管的东西**：静态托管。
- **主要风险**：无本地文件系统、无插件、无离线检索、无原生分享/通知；能力大幅缩水。

**推荐：方案 A。** 决定性理由：项目已有 `#[cfg_attr(mobile, tauri::mobile_entry_point)]`
（`src-tauri/src/lib.rs:122`）这一移动端入口预留，且前端与业务核心本就与平台解耦——
差异是可枚举的适配点，单库渐进改动的边际成本低于维护双壳，能力又远好于网页版。

## D2 平台耦合清单（迁移必改）

| 耦合点 | 位置 | 迁移动作 |
| --- | --- | --- |
| 托盘 + 关窗隐藏到托盘 | `lib.rs:287-318`、`on_window_event 322-329` | `#[cfg(desktop)]` 隔离；移动端无托盘语义，改走系统返回键/最小化 |
| 单实例 / 全局快捷键 / 自更新插件 | `lib.rs:135-158` | 三者桌面专属；移动端移除注册，更新走商店 |
| 窗口贴合（HWND 级） | `window_binding.rs`、`on_window_event` | `#[cfg(windows)]`；移动端无多窗口层级 |
| 记住密码 DPAPI | `credentials.rs:40-132` | 非 Windows 现返回错误；Linux 用 libsecret/keyring，macOS/iOS 用 Keychain，Android 用 Keystore |
| PDF 导出 COM | `pdf_export.rs:34-140` | 非 Windows 已有 stub；Linux 用 WebKitGTK print-to-PDF，macOS/iOS 用 WKWebView |
| 灰度抗锯齿 | `lib.rs::force_grayscale_text` / `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` | Windows-only 环境变量，其他端无需也不生效 |
| 浮动多窗口体系 | `TitleBar` / `noteWindow` / `tile` / `canvasTile` / `stickyManager` | 移动端改单窗口路由 + 响应式布局 |
| 能力声明 | `capabilities/default.json`、`tile.json` | schema 从 desktop 换 mobile；`$EXE` scope、`global-shortcut:*`、`core:window:allow-*` 不适用 |
| 数据目录可迁移 | `storage.rs` | 移动端无任意目录对话框；Android 走 SAF (`tauri-plugin-android-fs`)，iOS 走 App 沙箱 + 文件 App |
| 打包配置 | `tauri.conf.json` `bundle.targets: "nsis"` | 按端扩展 `deb`/`rpm`/`AppImage`、`dmg`、`aab`/`apk`、`ipa`；updater 端点移动端留空 |
| 深链 | `lib.rs:251-252` `#[cfg(desktop)] register` | 移动端需在 manifest/Info.plist 注册 scheme，配置移至 `plugins.deep-link.android/iOS` |

## D3 平台能力现实（官方口径，非承诺）

| 能力 | Windows（现状） | Linux | macOS | Android | iOS/iPadOS |
| --- | --- | --- | --- | --- | --- |
| 笔记 / 待办 / 编辑 / 图谱 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 本地 WASM 检索 | ✅ | ✅ | ✅ | ⚠️ 性能待测 | ⚠️ 性能待测 |
| 多窗口便签 / 贴图 | ✅ | ✅ | ✅ | ⚠️ Android 12L+ 分屏 | ⚠️ UIScene / 台前调度 |
| 托盘 / 全局快捷键 | ✅ | ✅ | ✅ | ❌ | ❌ |
| `.md` 文件关联 | ✅ NSIS 钩子 | desktop 文件 + MIME | Info.plist / Launch Services | ⚠️ Intent | ⚠️ 分享面板 |
| 应用内自更新 | ✅ | ✅ | ✅ | ❌ 商店 | ❌ App Store |
| 最低版本 | Win 10+ | WebKitGTK 4.1 | 10.15+ | API 24（7.0） | 13.0 |
| 构建宿主 | Windows | Windows(WSL)/Linux/macOS | macOS | Win/mac/Linux | **仅 macOS** |
| 上架门槛 | — | 签名非强制 | 签名 + 公证 | Play 开发者账号 | Apple Developer + Xcode |

官方明确：移动端不是一等公民——updater、托盘、全局快捷键、单实例等桌面能力按设计缺失；
相机、相册、系统分享面板、远程推送（APNs/FCM）无可用官方插件，需自行接原生。

## D4 分阶段执行清单（每阶段一个 commit，不推送）

> 阶段顺序固定：抽象层先行，桌面验证后再动移动端。每阶段结束按
> `AGENTS.md` §Build And WebView Acceptance 走构建 + WebView 验收；移动端另有真机条款。

### P0 平台抽象层（不产出新端，只重构）

**目标**：把 D2 中的耦合点收拢到统一接口，桌面行为零变化。

- [ ] 新增 `src-tauri/src/platform/` 模块：`credentials`（trait + 平台实现）、`pdf`、
      `data_dir`、`lifecycle`；`lib.rs` 的 `invoke_handler` 继续调用统一函数。
- [ ] 托盘、单实例、全局快捷键、窗口贴合、深链注册、`force_grayscale_text`
      全部加 `#[cfg(desktop)]` / `#[cfg(windows)]`，移动端编译路径不引用 `windows-sys`。
- [ ] `Cargo.toml`：`windows-sys` / `webview2-com` 留在 `[target.'cfg(windows)'.dependencies]`；
      补 `keyring`（Linux/mac）与 Android Keystore 依赖，注意 JS/Rust 插件 minor 对齐。
- [ ] `capabilities/`：拆出 `mobile.json`（mobile schema，最小权限），default/tile 保持 desktop schema。
- [ ] 验收：`npx tsc --noEmit`（PowerShell 策略拦截则记录跳过）；`cargo test --release`；
      Windows release exe 走 `npm run build` → `npm run tauri -- build --no-bundle` → `npm run verify:webview`，
      断言托盘、隐藏到托盘、DPAPI 记住密码、PDF 导出均与改前一致。

### P1 Linux（首个打通）

**目标**：Linux 桌面可构建、可运行、核心功能可用。

- [ ] 环境：Debian 系 `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`；
      Windows 上用 WSL2 或虚拟机（本机无 GUI，只能静态验收 + 远端真机）。
- [ ] `tauri.conf.json`：`bundle.targets` 增加 `deb`（先只做 deb，rpm/AppImage 后续）；
      确认 `app.windows.decorations:false` 在 WebKitGTK 下自绘标题栏的拖拽/双击铺满仍正确。
- [ ] `platform/data_dir`：Linux 下指针文件路径改为 XDG config（`app_config_dir()` 已抽象），
      `storage_probe` 的可写性判定需适配 Linux 权限位。
- [ ] `credentials`：接 keyring/libsecret；无 secret service 时明确降级（不静默写盘明文）。
- [ ] `pdf_export`：WebKitGTK `print_to_pdf` 实现；复用 `docs/decisions-export-docx-pdf.md`
      的"打印前替换纸张底色、完成后恢复"结论，避免深色主题黑框。
- [ ] 验收：`npm run tauri -- build --bundles deb` 产出安装包；在真机/虚拟机安装后跑冒烟清单
      （新建笔记、编辑保存、待办勾选、主题切换、PDF 导出、数据目录迁移）；四套 WebView 差异记录到 `topics/verify-runbook.md`。

### P2 Android（精简档：笔记 + 待办 + 同步）

**目标**：手机/平板可安装，核心记录与云同步可用；桌面专属能力不进包。

- [ ] 环境：`ANDROID_HOME`、`JAVA_HOME`、SDK Platform/Platform-Tools/NDK/Build-Tools/Command-line Tools；
      `rustup target add aarch64-linux-android armv7-linux-androideabi`；`npm run tauri android init`。
- [ ] 打包：`bundle.android.minSdkVersion` 默认 24；先看 `bundle.targets` 是否包含 android，
      产出 `aab`/`apk`；`deep-link` 在 `tauri.conf.json` 的 `plugins.deep-link.android` 注册 scheme。
- [ ] 能力裁剪：移动端 capabilities 只保留笔记/待办/设置所需最小集；
      多窗口相关（`core:window:allow-*`）、`global-shortcut:*`、`fs:*` 任意路径全部移除。
- [ ] 数据目录：`storage.rs` 的"用户自选目录"在 Android 改走 SAF；
      用 `tauri-plugin-android-fs`（社区插件，需评估维护活跃度）或自行接 `ACTION_OPEN_DOCUMENT_TREE`。
- [ ] 响应式：前端加移动端布局档（隐藏 TitleBar 三窗按钮、浮动便签/贴图入口、目录列转浮层），
      触屏替代 Ctrl+单击（Markdown 链接改长按或直接点击）。
- [ ] 同步：复用现有 Supabase/Hocuspocus 通道；离线状态队列与冲突策略另立决策文档。
- [ ] 验收：真机安装 → 笔记 CRUD、待办 CRUD、同步往返、深链唤起、返回键行为；
      用 `adb logcat` 抓零崩溃；性能档记录冷启动与笔记列表滚动帧率。

### P3 iOS / iPadOS（条件未具备，仅列准备项）

- [ ] 硬前提：Mac 硬件 + Xcode（完整版，非 Command Line Tools）+ CocoaPods + Apple Developer 账号；
      `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`；`npm run tauri ios init`。
- [ ] 能力按 P2 精简档复用；`minimumSystemVersion` 默认 13.0；iPad 台前调度需另测。
- [ ] 分发：TestFlight → App Store；签名 + 上传走 `xcrun altool` + App Store Connect API Key。
- [ ] 验收：真机 + 模拟器双档；本地化与隐私清单（App Privacy）按上架要求补齐。

## D5 待定问题（可能改变推荐）

1. **Linux 首发发行版**：deb（Debian/Ubuntu）还是 rpm（Fedora/RHEL）？WebKitGTK 4.1 在两端版本不同，影响渲染一致性。本轮默认 deb。
2. **同步冲突策略**：离线多端编辑同一篇笔记时的合并规则（LWW / CRDT 已有 Yjs 基础但未接移动端）——会实质影响 P2 范围，需单独立项。
3. **国内安卓渠道**：应用宝/华为/小米是否需要各自账号与审核材料？影响 P2 发布排期。
4. **Mac 与开发者账号到位时间**：决定 P3 能否启动；在此之前 iOS 只做代码准备，不承诺交付。

## D6 官方事实与链接（核查于 2026-12-14）

- Tauri intro / 平台表：Windows 10+、macOS 10.15+、Linux WebKitGTK 4.1（v2）、iOS 9+、Android 7+（工程默认 minSdk 24 / minimumSystemVersion 13.0）— https://v2.tauri.app/start/
- Prerequisites（含各端工具链与 Android/iOS 配置）— https://v2.tauri.app/start/prerequisites/
- Distribute（签名、各端打包格式）— https://v2.tauri.app/distribute/
- Features & Recipes 插件支持表（移动端能力矩阵；updater 桌面限定）— https://v2.tauri.app/plugin/
- DMG 已知问题：CI 上图标尺寸/位置不生效（tauri-apps/tauri#1731）— https://v2.tauri.app/distribute/dmg/
- Tauri README（WRY 各端 WebView：WebView2 / WKWebView / WebKitGTK / Android System WebView）— https://github.com/tauri-apps/tauri

> 说明：以上为截至核查日的事实；价格（Apple Developer $99/年）、免费额度、地区可用性与
> 官方支持会变化，真正动手某端前以该端官方文档与锁定 CLI 版本再核一次。

---
name: tauri-kit
description: Syncs, integrates, and verifies the shared Tauri 2 desktop foundation across apps for window geometry, lifecycle, global shortcuts, macOS/Windows platform adapters, auto-update, settings, i18n, themes, and layout.
---

# 工作流

1. 检查同步状态：运行 `node "<skill_dir>/scripts/sync.mjs" check <目标源码目录> <模块名...>`。确认无冲突后运行 `apply` 写入，并在 `.tauri-kit.json` 记录 SHA-256。已有本地修改会保留并退出码 `2`；需要全新同步时可先对照合并再覆盖。
2. 15 个可独立选用的模块（平铺于目标目录，无额外子目录）：
   - 纯 Rust 策略核心（零外部依赖，可由 `rustc` 直接验证）：`window`、`lifecycle`、`shortcuts`、`updater`
   - Rust 平台与 Tauri 适配：`macos`（AppKit 透明标题栏、`unified` 52px / `unified_compact` 40px 工具栏与叠加层清理、LaunchAgent、Carbon 冲突探测、浏览器打开）、`windows`（WebView2 禁用内置快捷键/滑动、Win11 Snap `HTMAXBUTTON` 与 `win-max-state` 及启用/可见/顶边避让、Run 注册表、`\\?\` 剥离）、`shell`（单实例焦点、托盘、关闭销毁 WebView 释放内存、启动 `ready` 防抖与关闭前快照、多屏逻辑几何恢复与 `window-size-changed`、运行时切换紧凑顶栏，依赖 `window`、`lifecycle`、`macos`、`windows`）、`hotkey`（`op_lock` 串行全局热键运行时、录制暂停与恢复、双平台非破坏式 `check` 探测与冲突详情/真实可用建议键、回滚失败反馈，依赖 `shortcuts`、`macos`）、`update`（三层解析 `latest.json` -> GitHub API + `SHA256SUMS.txt`/`digest` -> HTML `expanded_assets` 与发布说明提取、跨版本日志合并、已签名与 `-unsigned` 资产匹配、`OnceLock` TLS 缓存、主机白名单、元数据响应大小限制、Range 断点续传、SHA-256/Info.plist/TeamID 校验、原子替换回滚保护与启动清理，依赖 `updater`，Windows 安装分支另依赖 `lifecycle`、`windows`）
   - 前端基座：`theme`、`layout`、`settings`、`i18n`、`panel`
   - 协议：`LICENSE`
3. 按架构按需选取模块：
   - **单主窗 + 托盘型**（如独立服务或常驻桌面端）：`window` + `lifecycle` + `macos` + `windows` + `shell` + `update` + `updater`，按需叠加 `shortcuts` + `hotkey` 与前端基座；
   - **多窗口 + 标签页型**（如文档/工作区浏览器）：取 `window` + `lifecycle` + `macos` + `windows` + `update` + `updater` + `theme` + `i18n`，不接入 `shell`（若不用 `update` 可省去 `lifecycle`/`update`/`updater`）；macOS 可保留轻量应用菜单将 `⌘W` 留给标签页；
   - **轻量设置窗 / 辅助进程**：仅取 `window` + `lifecycle` + `macos` + `windows` + `updater`（如需完整更新引擎则加 `update`）。
4. 双平台 CI/CD 与自动发布模板位于 `templates/ci.yml` 与 `templates/release.yml`（锁 Actions SHA、Rust `1.90.0`、Node `24`、pnpm `11.24.0`、`rust-cache`、Windows NSIS/MSI、macOS 签名/公证与 `-unsigned` 区分、`SHA256SUMS.txt` + 统一 `platforms` 版 `latest.json`）；接入项目按自身构建脚本与包名复制调整。
5. 修改基座源码、规范或预览应用后，必须执行仓库 `node --test` 与 `demo` 构建实机验证。

# 选用与验收

- **单实例与冷/热启动**：先执行单实例端口探测（推荐 `SingleInstance::acquire` 在 Tauri 初始化前即开启握手监听，就绪后 `attach_focus` 消费待唤醒请求），已有实例则唤醒其窗口并退出；`create: false` 启动阶段由 `show_on_launch` 决策是否立即展示，带 `--autostart` 且启用后台托盘时静默驻留不拉起 WebView。
- **关闭与托盘生命周期**：有独立 core 时走 `ExitUi`，普通 Tauri 应用走 `DestroyWindow`（释放窗口与 WebView 进程，`ExitRequested` 在非显式退出且托盘启用时 `prevent_exit()`，macOS 切换 `ActivationPolicy::Accessory`；左键托盘或 `Reopen` 仅重建单主窗）。
- **逻辑几何恢复**：以逻辑像素持久化窗口位置、尺寸与最大化状态；重开时经 `window::compute_restore` 校验是否与任一显示器有效相交，否则回落主屏工作区居中，并在缩放或重置时发出 `window-size-changed`。
- **自启边界**：仅在 `RunAtLoad` / `Run` 且可执行文件存在时视为启用；写入前在 `lifecycle` 与平台层（`macos::set_launch_agent` / `windows::set_run_key`）共同校验路径不在 `/target/`、`/Volumes/`、`/AppTranslocation/`（macOS 额外校验位于 `*.app/Contents/MacOS/` 内）；非安装位置运行时保留原有偏好与系统启动项不被误删。
- **全局快捷键**：支持单键、`Shift+键` 与功能键（macOS 覆盖 `F1–F20`，Windows 支持 `F1–F24`），不强制修饰键（仅拒空输入与含 `Escape` 的快捷键）；点击录入框前通过 `begin_recording` 暂停当前热键并在取消/失焦/关闭时恢复；全部状态切换由 `op_lock` 串行化，仅 `init`（开启 `auto_fallback`）与 `restore_default` 沿回退列表自动选取，用户自定义键冲突时返回 `conflict:{reason}` 并尝试恢复原键（恢复失败清空 `active` 并上报真实状态与可用建议键）；macOS 将不可配置系统键由 `hard_system_conflict` 拦截，可配置系统键（Spotlight / Finder Search / 截图）交给 `CopySymbolicHotKeys` 与 `RegisterEventHotKey(..., kEventHotKeyExclusive, ...)` 实时探测；快捷键展示优先渲染为按键胶囊（macOS 用 `⌘⌥⌃⇧`，Windows 用 `Win` / `Ctrl` / `Alt` / `Shift`）。
- **自动更新**：三层回退检查 -> 允许自定义域名仅限测试注入，默认仅放行 GitHub 官方与 CDN 域名且逐跳校验重定向与元数据大小上限；提交检查前校验 `state_rev` 与保护态（`Checking`/`Downloading`/`Paused`/`Ready`/`Installing`/`RestartRequired`），静默失败与并发检查均不覆盖活跃或保护态；下载支持 `Range`/`If-Range` 暂停恢复与限频进度事件；安装前复验 SHA-256、macOS `CFBundleIdentifier` 与签发 `TeamIdentifier`（已签名应用跳过 `-unsigned` 资产并强制 TeamID 一致），通过备份目录原子替换并在回滚失败时保留备份目录及路径，`ErrorStage::Install` 支持重试且缓存损坏时清缓存并回落 `ErrorStage::Download`；启动时自动清扫旧版本安装包、`.part` 与残留 `stage-*` 目录。前端更新状态判断、百分比计算与定时/回前台检查生命周期复用 `panel.ts` 导出的 `isActionableUpdateState` / `getUpdatePercent` / `shouldRecheckUpdate` / `startUpdateLifecycle`。

# 窗口、控件与品牌规范

- **双平台窗框与顶栏**：capability 必须包含 `core:window:allow-start-dragging` 与 `core:window:allow-is-fullscreen`（配合顶栏 `data-tauri-drag-region` 保证单点拖动与双击最大化）；macOS 使用 `titleBarStyle: "Overlay"` 与 `macos::unified` / `unified_compact`（隐藏原生标题、`NSToolbarStyle::Unified` 52px 或 `UnifiedCompact` 40px、移除标题栏多余背景层）；标准 `52px` 顶栏左侧避让红绿灯（分隔线 `left: 90px`，内容区 `padding-left: 102px`，工具按钮默认 `32×32` `solid`，单/双图标精简顶栏可用 `.ghost` 无边框纯图标），`html[data-header="compact"]` 同步将 `--kit-title-height` 与 `--kit-bar-height` 切为 `40px` 紧凑顶栏（分隔线 `left: 82px`，内容区 `padding-left: 92px`，工具按钮默认 `28×28` 无边框纯图标、仅悬停显底色，可选 `.solid`，全屏 `html.is-fullscreen` 自动收起左侧避让）；Windows 合并 `tauri.windows.conf.json` 使用 `decorations: false` 与顶栏右侧 46px/38px 窗口控制按钮（最小化、最大化/还原、红悬停关闭），启用 `sync_snap_button`、`win-max-state` 与 `hardenDesktop({ allow })`（`window` 冒泡阶段监听并跳过 `defaultPrevented`、`isComposing` 与 `options.allow(e)`；若挂载于其后的 `window` 快捷键监听检查 `defaultPrevented`，须通过 `allow` 放行或置于 `document`/捕获阶段）。
- **单一语言与即时切换**：产品名称与全部界面文案按当前语言单一展示（如中文「应用基座」、英文「Tauri Kit」），语言与外观切换立即同步网页、原生窗框标题色及托盘菜单，不中英混排，不使用大段免责说明文案；设置页版本/更新分区统一命名为「关于与更新 / About & Updates」并配 `Info` 图标。
- **表单与交互密度**：设置项统一 `min-height: 56px`、右侧控件列宽 `--kit-control-w: 176px`、常规按钮/下拉框高度 `32px`、原生 `select` 使用自定义三角包装、开关统一 `28×16`、显式定义细滚动条与 `:focus-visible` 描边，并完整遵循 `@media (prefers-reduced-motion: reduce)`；侧栏低于 `767px` 切为横向可滚标签并自动居中激活项。
- **默认无主题色**。浅色和深色界面均使用黑白灰，主操作、选中、悬停、焦点、文本选区和原生表单控件通过明度与边框区分。仅在传达状态或呈现内容本色时按需用色（如告警、错误、代码高亮、文件差异），保留文字或图形线索，避免单靠颜色传达状态。
- **扁平界面与图标**。禁止渐变、高光、内阴影、玻璃模糊、立体倒角或外投影拟物装饰（悬浮菜单与弹窗仅以 `--kit-edge` 实线边框分层）。应用图标看齐 `insen` 纯平单色几何风格（macOS `icon.icns` 为 1024px 画布内 `824×824`、`rx=185` 的 `#111315` 纯平底板配 `#F8FAFC` 单色图形；Windows `icon.ico` 去外底板放大主体占满画布并含 16/24/32/48/64/128/256），托盘使用 36×36px 单色透明模板图（18pt `@2x`）。

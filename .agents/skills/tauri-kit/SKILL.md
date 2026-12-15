---
name: tauri-kit
description: Syncs, integrates, and verifies the shared Tauri 2 desktop foundation across apps for window geometry, lifecycle, global shortcuts, macOS/Windows platform adapters, auto-update, settings, i18n, themes, and layout.
---

# 工作流

1. 检查同步状态：运行 `node "<skill_dir>/scripts/sync.mjs" check <目标源码目录> <模块名...>`。确认无冲突后运行 `apply` 写入，并在 `.tauri-kit.json` 记录 SHA-256。已有本地修改会保留并退出码 `2`；需要全新同步时可先对照合并再覆盖。
2. 15 个可独立选用的模块（平铺于目标目录，无额外子目录）：
   - 纯 Rust 策略核心（零外部依赖，可由 `rustc` 直接验证）：`window`、`lifecycle`、`shortcuts`、`updater`
   - Rust 平台与 Tauri 适配：`macos`（AppKit 透明标题栏与叠加层清理、LaunchAgent、Carbon 冲突探测、浏览器打开）、`windows`（WebView2 禁用内置快捷键/滑动、Win11 Snap `HTMAXBUTTON` 与 `win-max-state`、Run 注册表、`\\?\` 剥离）、`shell`（单实例焦点、托盘、关闭销毁 WebView 释放内存、多屏逻辑几何恢复与 `window-size-changed`，依赖 `window`、`lifecycle`、`macos`、`windows`）、`hotkey`（全局热键运行时、录制暂停与恢复、默认列表自动回退，依赖 `shortcuts`、`macos`）、`update`（三层解析 `latest.json` -> GitHub API + `SHA256SUMS.txt`/`digest` -> HTML `expanded_assets`、主机白名单、Range 断点续传、SHA-256/Info.plist/TeamID 校验、原子替换回滚与启动清理，依赖 `updater`）
   - 前端基座：`theme`、`layout`、`settings`、`i18n`、`panel`
   - 协议：`LICENSE`
3. 各项目只同步所需模块：例如无全局热键需求可不接入 `hotkey`；使用自定义服务进程可单独接入 `window`、`lifecycle`、`macos`、`windows`。
4. 修改基座源码、规范或预览应用后，必须执行仓库 `node --test` 与 `demo` 构建实机验证。

# 选用与验收

- **单实例与冷/热启动**：先执行单实例端口探测，已有实例则唤醒其窗口并退出；`create: false` 启动阶段由 `show_on_launch` 决策是否立即展示，带 `--autostart` 且启用后台托盘时静默驻留不拉起 WebView。
- **关闭与托盘生命周期**：有独立 core 时走 `ExitUi`，普通 Tauri 应用走 `DestroyWindow`（释放窗口与 WebView 进程，`ExitRequested` 在非显式退出且托盘启用时 `prevent_exit()`，macOS 切换 `ActivationPolicy::Accessory`；左键托盘或 `Reopen` 仅重建单主窗）。
- **逻辑几何恢复**：以逻辑像素持久化窗口位置、尺寸与最大化状态；重开时校验是否与任一显示器有效相交，否则回落主屏工作区居中，并在缩放或重置时发出 `window-size-changed`。
- **自启边界**：仅在 `RunAtLoad` / `Run` 且可执文件存在时视为启用；写入前校验路径不在 `/target/`、`/Volumes/`、`/AppTranslocation/`。
- **全局快捷键**：支持单键、`Shift+键` 与 `F1..F24` 功能键，不强制修饰键（仅拒空输入与裸 `Escape`）；点击录入框前通过 `begin_recording` 暂停当前热键并在取消/失焦/关闭时恢复；仅初始或恢复默认允许沿回退列表自动选取，用户自定义键冲突时提示原因并保持原有效快捷键；macOS 须先经 `CopySymbolicHotKeys` 与 `RegisterEventHotKey(..., kEventHotKeyExclusive, ...)` 实时探测；快捷键展示优先渲染为按键胶囊（macOS 用 `⌘⌥⌃⇧`，Windows 用 `Win` / `Ctrl` / `Alt` / `Shift`）。
- **自动更新**：三层回退检查 -> 允许自定义域名仅限测试注入，默认仅放行 GitHub 官方与 CDN 域名且逐跳校权重定向；下载支持 `Range`/`If-Range` 暂停恢复与限频进度事件；安装前复验 SHA-256、macOS `CFBundleIdentifier` 与签发 `TeamIdentifier`（已签名应用强制一致），通过备份目录原子替换并在失败时回滚；启动时自动清扫旧版本安装包、`.part` 与残留 `stage-*` 目录。

# 窗口、控件与品牌规范

- **双平台窗框与顶栏**：macOS 使用 `titleBarStyle: "Overlay"` 与 `macos::unified`（隐藏原生标题、`NSToolbarStyle::Unified`、移除标题栏多余背景层），52px 顶栏左侧避让红绿灯（分隔线 `left: 90px`，内容区 `padding-left: 102px`）；Windows 合并 `tauri.windows.conf.json` 使用 `decorations: false` 与顶栏右侧 46×32 窗口控制按钮（最小化、最大化/还原、红悬停关闭），启用 `sync_snap_button` 与 `win-max-state`。
- **单一语言与即时切换**：产品名称与全部界面文案按当前语言单一展示（如中文「应用基座」、英文「Tauri Kit」），语言与外观切换立即同步网页、原生窗框标题色及托盘菜单，不中英混排，不使用大段免责说明文案。
- **表单与交互密度**：设置项统一 `min-height: 56px`、右侧控件列宽 `--kit-control-w: 176px`、常规按钮/下拉框高度 `32px`、原生 `select` 使用自定义三角包装、开关统一 `28×16`、显式定义细滚动条与 `:focus-visible` 描边，并完整遵循 `@media (prefers-reduced-motion: reduce)`；侧栏低于 `767px` 切为横向可滚标签并自动居中激活项。
- **图标与菜单栏模板**：macOS `icon.icns` 为圆角方底板（1024px 画布，圆角矩形约 824px、圆角 185px）；Windows `icon.ico` 去外底板放大主体占满画布（含 16/24/32/48/64/128/256）；托盘使用 36×36px 单色透明模板图（18pt `@2x`）。
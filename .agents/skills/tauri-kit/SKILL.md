---
name: tauri-kit
description: Syncs, integrates, and verifies the shared Tauri 2 desktop foundation across apps for window geometry, lifecycle, global shortcuts, macOS/Windows platform adapters, auto-update, settings, i18n, themes, and layout.
---

# 按需接入与升级

公共源码在 `assets/`，同步后目标项目独立构建。共用策略、控件行为和平台适配在基座维护，业务偏好、权限、窗口组织和品牌内容留在宿主。

1. 先看目标仓的项目规则、工作区改动与 `.tauri-kit.json`。前端和 Rust 目录分开操作，路径使用真实绝对路径。多仓任务先逐个检查，按授权范围写入。
2. 运行 `node "<skill_dir>/scripts/sync.mjs" check <目标目录> --tracked` 检查已接入模块。首次接入或调整选型时，将 `--tracked` 换成明确的模块名。检查只读，退出码 `0` 仍可能有待更新项。
3. `conflict`（退出码 `2`）表示本地修改或删除，本批不写入。对照本地实现与 `assets/`，尽量把项目差异移至宿主。保留定制的模块可暂缓，明确列名同步其余模块，勿重写记录绕过冲突。退出码 `1` 时检查参数、路径和记录。
4. 确认范围后用相同参数将 `check` 换成 `apply`，再复查选定项是否均为 `current`。`add` 新增，`update` 升级，`adopt` 仅登记相同内容。连同 SHA-256 记录和自动附带的 MIT `LICENSE` 一起提交，保留下游第三方声明。

## 选型

- 零依赖 Rust 核心可单独用 `rustc` 验证。窗口几何用 `window`，单实例、托盘与自启策略用 `lifecycle`，快捷键用 `shortcuts`，更新策略用 `updater`。
- 平台适配用 `macos` 和 `windows`。单主窗加托盘可选 `shell`，依赖 `window lifecycle macos windows`。独立 core、多窗口或标签页项目保留自身生命周期，按需复用策略。macOS 标签页可将 ⌘W 留给当前标签。
- `hotkey` 依赖 `shortcuts macos`。`update` 依赖 `updater`，Windows 安装还需 `lifecycle windows`。适配层按 `crate::kit` 引用，依赖和权限参照基座 `demo/` 按需配置。
- 前端按需选 `theme layout settings i18n panel`。已有设计系统时可单独使用行为模块。随系统外观变化时用 `watchSystemTheme` 更新解析后的外观，保留用户的 `system` 偏好。窗口或组件销毁时清理主题、分区与更新监听。

## 验证与发布

- 基座改动后运行 `node --test`，构建并实测 `demo`。macOS 用 `bash demo/build.sh` 构建，更新演练用 `"demo/Tauri Kit.app/Contents/MacOS/kit-preview" --mock-update`，检查发现、下载、校验、模拟安装和版本显示。退出应用，确认无残留进程。模拟安装不替换应用包。
- 下游在各自仓库独立验证受影响的前端、Rust 和打包流程。保留已有隐私与合规检查，包括适用的工作树和 `git archive` 检查。交付时区分已验证平台、未测项和保留的本地差异。
- `templates/ci.yml` 与 `templates/release.yml` 按项目包名、构建脚本、产物名与签名流程调整。双平台共享版本信息。保留 Actions SHA 固定、最小权限、临时钥匙串清理、macOS 签名与 `-unsigned` 区分、Windows NSIS/MSI 产物映射。
- 从安装包生成 `SHA256SUMS.txt` 和 `latest.json`。至少包含一个平台，核对下载 URL、SHA-256、非空文件大小和版本。预发布版本不进入稳定更新。

## 桌面行为验收

- **单实例与冷/热启动**：先执行单实例端口探测（推荐 `SingleInstance::acquire` 在 Tauri 初始化前即开启握手监听，就绪后 `attach_focus` 消费待唤醒请求），已有实例则唤醒其窗口并退出；`create: false` 启动阶段由 `show_on_launch` 决策是否立即展示，带 `--autostart` 且启用后台托盘时静默驻留不拉起 WebView。
- **关闭与托盘生命周期**：有独立 core 时走 `ExitUi`，普通 Tauri 应用走 `DestroyWindow`（释放窗口与 WebView 进程，`ExitRequested` 在非显式退出且托盘启用时 `prevent_exit()`，macOS 切换 `ActivationPolicy::Accessory`；左键托盘或 `Reopen` 仅重建单主窗）。
- **逻辑几何恢复**：以逻辑像素持久化窗口位置、尺寸与最大化状态；重开时经 `window::compute_restore` 校验是否与任一显示器有效相交，否则回落主屏工作区居中，并在缩放或重置时发出 `window-size-changed`。
- **自启边界**：仅在 `RunAtLoad` / `Run` 且可执行文件存在时视为启用；写入前在 `lifecycle` 与平台层（`macos::set_launch_agent` / `windows::set_run_key`）共同校验路径不在 `/target/`、`/Volumes/`、`/AppTranslocation/`（macOS 额外校验位于 `*.app/Contents/MacOS/` 内）；非安装位置运行时保留原有偏好与系统启动项不被误删。
- **全局快捷键**：支持单键、`Shift+键` 与功能键（macOS 覆盖 `F1–F20`，Windows 支持 `F1–F24`），不强制修饰键（仅拒空输入与含 `Escape` 的快捷键）；点击录入框前通过 `begin_recording` 暂停当前热键并在取消/失焦/关闭时恢复；全部状态切换由 `op_lock` 串行化，仅 `init`（开启 `auto_fallback`）与 `restore_default` 沿回退列表自动选取，用户自定义键冲突时返回 `conflict:{reason}` 并尝试恢复原键（恢复失败清空 `active` 并上报真实状态与可用建议键）；macOS 将不可配置系统键由 `hard_system_conflict` 拦截，可配置系统键（Spotlight / Finder Search / 截图）交给 `CopySymbolicHotKeys` 与 `RegisterEventHotKey(..., kEventHotKeyExclusive, ...)` 实时探测；快捷键展示优先渲染为按键胶囊（macOS 用 `⌘⌥⌃⇧`，Windows 用 `Win` / `Ctrl` / `Alt` / `Shift`）。
- **自动更新**：三层回退检查 -> 允许自定义域名仅限测试注入，默认仅放行 GitHub 官方与 CDN 域名且逐跳校验重定向与元数据大小上限；提交检查前校验 `state_rev` 与保护态（`Checking`/`Downloading`/`Paused`/`Ready`/`Installing`/`RestartRequired`），静默失败与并发检查均不覆盖活跃或保护态；下载支持 `Range`/`If-Range` 暂停恢复与限频进度事件；安装前复验 SHA-256、macOS `CFBundleIdentifier` 与签发 `TeamIdentifier`（已签名应用跳过 `-unsigned` 资产并强制 TeamID 一致），通过备份目录原子替换并在回滚失败时保留备份目录及路径，`ErrorStage::Install` 支持重试且缓存损坏时清缓存并回落 `ErrorStage::Download`；启动时自动清扫旧版本安装包、`.part` 与残留 `stage-*` 目录。前端更新状态判断、百分比计算与定时/回前台检查生命周期复用 `panel.ts` 导出的 `isActionableUpdateState` / `getUpdatePercent` / `shouldRecheckUpdate` / `startUpdateLifecycle`。

## 窗口、控件与品牌规范

- **双平台窗框与顶栏**：capability 必须包含 `core:window:allow-start-dragging` 与 `core:window:allow-is-fullscreen`（配合顶栏 `data-tauri-drag-region` 保证单点拖动与双击最大化）；macOS 使用 `titleBarStyle: "Overlay"` 与 `macos::unified` / `unified_compact`（隐藏原生标题、`NSToolbarStyle::Unified` 52px 或 `UnifiedCompact` 40px、移除标题栏多余背景层）；标准 `52px` 顶栏左侧避让红绿灯（分隔线 `left: 90px`，内容区 `padding-left: 102px`，工具按钮默认 `32×32` `solid`，单/双图标精简顶栏可用 `.ghost` 无边框纯图标），`html[data-header="compact"]` 同步将 `--kit-title-height` 与 `--kit-bar-height` 切为 `40px` 紧凑顶栏（分隔线 `left: 82px`，内容区 `padding-left: 92px`，工具按钮默认 `28×28` 无边框纯图标、仅悬停显底色，可选 `.solid`，全屏 `html.is-fullscreen` 自动收起左侧避让）；Windows 合并 `tauri.windows.conf.json` 使用 `decorations: false` 与顶栏右侧 46px/38px 窗口控制按钮（最小化、最大化/还原、红悬停关闭），启用 `sync_snap_button`、`win-max-state` 与 `hardenDesktop({ allow })`（`window` 冒泡阶段监听并跳过 `defaultPrevented`、`isComposing` 与 `options.allow(e)`；若挂载于其后的 `window` 快捷键监听检查 `defaultPrevented`，须通过 `allow` 放行或置于 `document`/捕获阶段）。
- **单一语言与即时切换**：产品名称与全部界面文案按当前语言单一展示（如中文「应用基座」、英文「Tauri Kit」），语言与外观切换立即同步网页、原生窗框标题色及托盘菜单，不中英混排，不使用大段免责说明文案；设置页版本/更新分区统一命名为「关于与更新 / About & Updates」并配 `Info` 图标。
- **表单与交互密度**：设置项统一 `min-height: 56px`、右侧控件列宽 `--kit-control-w: 176px`、常规按钮/下拉框高度 `32px`、原生 `select` 使用自定义三角包装、开关统一 `28×16`、显式定义细滚动条与 `:focus-visible` 描边，并完整遵循 `@media (prefers-reduced-motion: reduce)`；侧栏低于 `767px` 切为横向可滚标签并自动居中激活项。
- **基础界面默认中性**。通用控件优先用明度和边框区分层次。接入已有项目时保留原有视觉特征、操作含义、状态色和内容本色，按需使用主题色。
- **状态可辨**。保留原有控件的视觉层级和状态图标，例如已连接用链环、未连接用断链。图形或文字已能区分时，无需再加反色底或高亮。使用状态色时也要有图形或文字线索。
- **借鉴层边界**：接入包含 T3 Code 或其他上游来源的项目时，只调整项目自研的外壳、设置和业务控件。阅读器、语法高亮、差异视图、上游组件和许可文件保持原有设计与来源记录，避免把基座的中性色规则覆盖到内容本色。
- **扁平界面与图标**。禁止渐变、高光、内阴影、玻璃模糊、立体倒角或外投影拟物装饰（悬浮菜单与弹窗仅以 `--kit-edge` 实线边框分层）。应用图标看齐 `insen` 纯平单色几何风格（macOS `icon.icns` 为 1024px 画布内 `824×824`、`rx=185` 的 `#111315` 纯平底板配 `#F8FAFC` 单色图形；Windows `icon.ico` 去外底板放大主体占满画布并含 16/24/32/48/64/128/256），托盘使用 36×36px 单色透明模板图（18pt `@2x`）。

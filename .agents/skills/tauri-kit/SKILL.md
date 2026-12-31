---
name: tauri-kit
description: Syncs, integrates, and verifies the shared Tauri 2 desktop foundation across apps for window geometry, lifecycle, global shortcuts, macOS/Windows platform adapters, auto-update, settings, i18n, themes, and layout.
---

# 按需接入与升级

公共源码在 `assets/`，同步后目标项目独立构建。共用策略、控件行为和平台适配在基座维护，业务偏好、权限、窗口组织和品牌内容留在宿主。

1. 先看目标仓的项目规则、工作区改动与 `.tauri-kit.json`。前端和 Rust 目录分开操作，路径使用真实绝对路径。多仓任务先逐个检查，按授权范围写入。
2. 运行 `node "<skill_dir>/scripts/sync.mjs" check <目标目录> --tracked` 检查已接入模块；下游 CI 可追加 `--require-current` 做离线零漂移校验（全为 `current` 返回 `0`，有待更新/新增/登记项返回 `3`，冲突返回 `2`，参数/路径/记录错误返回 `1`）。首次接入或调整选型时，将 `--tracked` 换成明确的模块名。检查只读，不加 `--require-current` 时退出码 `0` 仍可能有待更新项。
3. `conflict`（退出码 `2`）表示本地修改或删除，本批不写入。对照本地实现与 `assets/`，尽量把项目差异移至宿主。保留定制的模块可暂缓，明确列名同步其余模块，勿重写记录绕过冲突。退出码 `1` 时检查参数、路径和记录。
4. 确认范围后用相同参数将 `check` 换成 `apply`，再复查选定项是否均为 `current`。`add` 新增，`update` 升级，`adopt` 仅登记相同内容。连同 SHA-256 记录和自动附带的 MIT `LICENSE` 一起提交，保留下游第三方声明。

## 选型

- 零依赖 Rust 核心可单独用 `rustc` 验证。全部公共 Rust 源码按 Rust 2024 风格格式化，同时保持 Rust edition 2021+ 语法兼容（edition 2021 宿主按需在模块声明处使用 `#[rustfmt::skip]`，勿改写同步文件破坏 SHA-256 记录）。窗口几何用 `window`，单实例、托盘与自启策略用 `lifecycle`，快捷键用 `shortcuts`，更新策略用 `updater`。
- 平台适配用 `macos` 和 `windows`。单主窗加托盘可选 `shell`，依赖 `window lifecycle macos windows`。独立 core、多窗口或标签页项目保留自身生命周期，按需复用策略。macOS 标签页可将 ⌘W 留给当前标签。
- `hotkey` 依赖 `shortcuts macos`。`update_verify` 是零网络、无 Tauri 依赖的独立 Rust 校验模块（仅依赖 `minisign-verify`、`base64`、`sha2`），供自研更新器或要求网络代码目录隔离的宿主直接复用。`update` 依赖 `updater`、`update_verify`、`lifecycle` 和 `windows`（Windows 安装与渠道识别还需 `windows-sys` 的 `Win32_System_Registry`）。适配层按 `crate::kit` 引用，依赖和权限参照基座 `demo/` 按需配置。
- 可同步发布脚本模块包括 `release-meta`、`release-verify`、`release-android`、`release-pack`、`release-publish`；推荐公开仓采用 **B+C 混合交付**（通过固定完整 commit SHA 调用基座 `.github/workflows/release-meta.yml` 与 `release-finalize.yml` 复用工作流，运行时自定位同版脚本，宿主零脚本副本）；离线或特殊场景可按需将脚本同步至宿主 `scripts/kit/` 并禁止手工魔改。`sync.mjs check --tracked --require-current` 同时校验模块传递依赖（缺失依赖输出 `missing-dep` 并返回 `3`）。
- 新建普通桌面应用首选官方 `tauri-plugin-updater`；已有持久化断点续传、独立 core 交接、手动开 DMG 或网络隔离需求的宿主按需复用 `update` 或零网络 `update_verify`。
- 前端按需选 `theme layout settings i18n panel`。已有设计系统时可单独使用行为模块。随系统外观变化时用 `watchSystemTheme` 更新解析后的外观，保留用户的 `system` 偏好。窗口或组件销毁时清理主题、分区与更新监听。

## 验证与发布

- 基座改动后运行 `node --test`，构建并实测 `demo`。macOS 用 `bash demo/build.sh` 构建，更新演练用 `"demo/Tauri Kit.app/Contents/MacOS/kit-preview" --mock-update`，检查发现、下载、校验、模拟安装和版本显示。退出应用，确认无残留进程。模拟安装不替换应用包。
- 下游在各自仓库独立验证受影响的前端、Rust 和打包流程，并在 CI 中用 `sync.mjs check <目录> --tracked --require-current` 守住零漂移。保留已有隐私与合规检查，包括适用的工作树和 `git archive` 检查。交付时区分已验证平台、未测项和保留的本地差异。

### 全平台零付费证书发布、签名与溯源规范

无付费 Apple / Windows 开发者账号时，发布安全必须拆开**三层信任**并各自独立守住边界：

1. **OS 首次安装信任**：不购买付费开发者账号，诚实面对系统安全提示，不使用绕过承诺或自签根证书欺骗系统。
2. **应用内更新认证**：桌面端使用每应用独立的 Minisign 公私钥；Android 端以原生 APK 签名证书 + 包名 + 递增 `versionCode` 作为信任连续性，默认不重复叠加 Minisign。
3. **构建溯源与完整性**：统一生成 `SHA256SUMS.txt`（仅统计安装包并自校验）；公开仓库启用 GitHub 原生免费 `actions/attest` v4 生成构建溯源证明；启用 **GitHub Immutable Releases**，草稿上传核对完产物与摘要后再公开。

**分平台要求：**

- **macOS**：坚持由内向外 ad-hoc 签名（产物以 `-unsigned` 区分）并执行 `codesign --verify --deep --strict`。首次手动安装路径为「拖入 Applications → 系统设置 → 隐私与安全性 → 仍要打开」；明确**不承诺** Homebrew 个人 tap、`--no-quarantine` 或 Control-click 可绕过 macOS 15+ Gatekeeper。后续应用内更新必须先完成 Minisign、bundle ID、版本与 `codesign` 校验，再处理暂存包隔离属性（严禁在校验前清除 `com.apple.quarantine`）。如可选配置 Apple 签名或公证凭据，须各自严格全有或全无，避免静默降级。
- **Windows**：默认无商业 Authenticode 签名（NSIS 为默认安装包，按需保留 MSI）；不分发要求用户安装根证书的自签证书。开源项目可按需单仓评估免费 SignPath Foundation；若启用，签名与校验顺序须严格满足 `Authenticode → Minisign → SHA-256 → Attestation`。WinGet / Scoop 仅作为分发通道，不是签名替代。更新安装器交接须通过环境变量传参并在启动安装器前复核 SHA-256。
- **Android**：每个应用独立维护长期离线的免费 `keytool` PKCS12 keystore（`ANDROID_KEYSTORE_*` 凭据严格全有或全无，公开 Release 含预发布一律禁止 debug APK）。打包与门禁顺序固定为：`zipalign -P 16 -f 4` → `apksigner sign` → `release-android.mjs` 实测校验（支持 `--build-tools <ver>` 或 `ANDROID_BUILD_TOOLS_VERSION` 显式固定工具版本以避免多版本 `apksigner` 输出差异；执行 `zipalign -c -P 16 4`、`apksigner verify` 比对入仓正式证书 SHA-256 指纹、`aapt2` 校验包名/递增 `versionCode`/非 debuggable、并直接解析 APK ZIP 与 64 位 `.so` 的 16 KB ELF `PT_LOAD` 对齐），输出经核验的 `android-meta.json`。Edge-to-Edge 宿主在原生插件的 `setTheme` 与 `onConfigurationChanged` 中同步 `WindowCompat.getInsetsController` 状态栏/导航栏明暗与根视图背景色（对齐纯黑 `#000000` / 亮白 `#fcfcfc`），并与前端 `watchSystemTheme` 联动。客户端拉起安装前必须以本地已安装应用身份为信任根，校验同包名、同签名证书且 `versionCode` 严格递增；发布说明可提示兼容 Obtainium 跟踪 GitHub Releases。注：Android 2026–2027 开发者验证政策可能收紧未来侧载安装流程，文档须客观提示。

**统一流水线、Secrets 与迁移：**

- 公开仓推荐采用 **B+C 混合复用工作流**：基座在 `.github/workflows/release-meta.yml` 与 `.github/workflows/release-finalize.yml` 集中维护公共发布编排（通过 `job.workflow_repository` + `job.workflow_sha` 自检出同版脚本），宿主参照 `templates/release.yml` 与 `templates/ci.yml` 维护 `release.config.json` 与极薄 `release.yml`（按固定 40 位完整 commit SHA 调用复用工作流，原生构建 job 留在宿主）。整体拓扑为：`meta → 并行原生平台构建 → finalize（sign-and-package [ubuntu-latest, environment: release] → attest [ubuntu-latest, OIDC] → publish [ubuntu-latest, 仓库级串行锁, 仅此 job 持 contents: write]）`。
- 发布安全护栏：`concurrency` 设 `cancel-in-progress: false`；手动演练 `publish_release` 默认 `false`；禁止 CI 改写版本文件；所有公开发布（含预发布）均核对版本文件一致性；`publish` 通过 GitHub API 核对**远端** tag 指向当前 `HEAD`、拒绝覆盖已存在的正式或草稿 Release、上传后逐文件核对远端 `size` 与 `digest`（SHA-256）、公开前再次核对远端 tag、预发布永不设 `latest` 且按远端已公开稳定 Release 计算 `make_latest`。复用工作流场景下溯源验证命令须附 `--signer-workflow <owner>/<repo>/.github/workflows/release-finalize.yml`。
- 密钥管理：每个应用独立执行 `pnpm dlx @tauri-apps/cli@2.13.1 signer generate -w "$HOME/.tauri/<app>.key"`；Minisign 私钥/口令（`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）与 `ANDROID_KEYSTORE_*` 仅存入受保护的 `release` Environment，构建 job 不接触发布私钥；调用复用工作流时显式按名传递 `TAURI_SIGNING_PRIVATE_KEY*`（不使用 `secrets: inherit`）。`.key.pub` 提交宿主仓库并通过 `with_minisign_pubkey(include_str!(...))` 编译进客户端（空值或非法公钥直接报错）。
- `release.config.json` 支持 `minisign: "required" | "optional"` 两档：`required` 下禁止任何桌面产物局部关闭签名，`optional` 下无密钥时由配置自动跳过签名（半套 `.sig` 仍失败）。JS 与 Rust 验签统一仅接受官方 Tauri CLI 生成的 `ED`（BLAKE2b-512 预哈希）签名，并严格绑定 `trusted comment` 的 `file:` 与 `version:`。`latest.json` 默认保持桌面 `platforms` 100% 兼容官方 `tauri-plugin-updater`（每项含 `url` 与 `signature`），Android 元数据置于顶层 `android` 节点（仅需兼容已发布旧 Android 客户端的宿主显式开启 `legacyAndroidInPlatforms: true`）。
- 老客户端强制验签迁移遵循三阶段：**A（发布端先行）**先发带 `.sig` / `signature` 与完整旧平台键的兼容版 → **B（客户端强制内置公钥）**发布启用 `with_minisign_pubkey` 的客户端版本 → **C（真实升级闭环）**验证旧版经兼容版升至强制验签版及后续增量更新均闭环通过。私钥轮换须保留旧钥升级路径或提供可信手动升级说明，单次过渡版无法覆盖长期离线客户端。

## 桌面行为验收

- **单实例与冷/热启动**：先执行单实例端口探测（推荐 `SingleInstance::acquire` 在 Tauri 初始化前即开启握手监听，就绪后 `attach_focus` 消费待唤醒请求），已有实例则唤醒其窗口并退出；`create: false` 启动阶段由 `show_on_launch` 决策是否立即展示，带 `--autostart` 且启用后台托盘时静默驻留不拉起 WebView。
- **关闭与托盘生命周期**：有独立 core 时走 `ExitUi`，普通 Tauri 应用走 `DestroyWindow`（释放窗口与 WebView 进程，`ExitRequested` 在非显式退出且托盘启用时 `prevent_exit()`，macOS 切换 `ActivationPolicy::Accessory`；左键托盘或 `Reopen` 仅重建单主窗）。
- **逻辑几何恢复**：以逻辑像素持久化窗口位置、尺寸与最大化状态；重开时经 `window::compute_restore` 校验是否与任一显示器有效相交，否则回落主屏工作区居中，并在缩放或重置时发出 `window-size-changed`。
- **自启边界**：仅在 `RunAtLoad` / `Run` 且可执行文件存在时视为启用；写入前在 `lifecycle` 与平台层（`macos::set_launch_agent` / `windows::set_run_key`）共同校验路径不在 `/target/`、`/Volumes/`、`/AppTranslocation/`（macOS 额外校验位于 `*.app/Contents/MacOS/` 内）；非安装位置运行时保留原有偏好与系统启动项不被误删。
- **全局快捷键**：支持单键、`Shift+键` 与功能键（macOS 覆盖 `F1–F20`，Windows 支持 `F1–F24`），不强制修饰键（仅拒空输入与含 `Escape` 的快捷键）；点击录入框前通过 `begin_recording` 暂停当前热键并在取消/失焦/关闭时恢复；全部状态切换由 `op_lock` 串行化，仅 `init`（开启 `auto_fallback`）与 `restore_default` 沿回退列表自动选取，用户自定义键冲突时返回 `conflict:{reason}` 并尝试恢复原键（恢复失败清空 `active` 并上报真实状态与可用建议键）；macOS 将不可配置系统键由 `hard_system_conflict` 拦截，可配置系统键（Spotlight / Finder Search / 截图）交给 `CopySymbolicHotKeys` 与 `RegisterEventHotKey(..., kEventHotKeyExclusive, ...)` 实时探测；快捷键展示优先渲染为按键胶囊（macOS 用 `⌘⌥⌃⇧`，Windows 用 `Win` / `Ctrl` / `Alt` / `Shift`）。
- **自动更新与界面交互一致性**：三层回退检查 -> 允许自定义域名仅限测试注入，默认仅放行 GitHub 官方与 CDN 域名且逐跳校验重定向与元数据/签名大小上限；提交检查前校验 `state_rev` 与保护态（`Checking`/`Downloading`/`Paused`/`Ready`/`Installing`/`RestartRequired`），静默失败与并发检查均不覆盖活跃或保护态；下载支持 `Range`/`If-Range` 暂停恢复与限频进度事件；配置 `with_minisign_pubkey` 后在全部缓存命中、下载完成、416 恢复和安装前入口流式校验非空、声明大小、SHA-256、Minisign 签名及 `trusted comment` 的版本与文件名绑定（签名格式错误或缺失均 fail-closed，不降级 SHA-only）；宿主可通过 `with_before_install` 拦截未保存草稿或忙碌态；macOS 安装前强制先完成 Minisign、bundle ID、版本与 `codesign --verify --deep --strict`（含 ad-hoc 包）及可选 `TeamIdentifier` 校验，通过后才清除 `com.apple.quarantine`，同卷暂存并优先 `renamex_np(RENAME_SWAP)` 原子交换，回滚失败保留 `.kit-recovery-backup-*` / 标记目录；Windows 按 Uninstall 注册表与 `uninstall.exe` 区分 NSIS/MSI 渠道，PowerShell 经环境变量传参并在启动安装器前复核 SHA-256；`ErrorStage::Install` 支持重试且缓存损坏时清缓存并回落 `ErrorStage::Download`；启动时自动清扫旧版本安装包、`.part` 与未标记临时暂存目录。前端统一契约以 `kit-update-state`、`snake_case` 10 态（含独立 `restart_required`）与标准 6 命令（`update_state` / `check_update` / `download_update` / `pause_update` / `cancel_update` / `install_update`，手动开包宿主可保留对应安装命令）为准，复用 `panel.ts` 导出的 `isActionableUpdateState` / `shouldAutoCloseUpdateModal` / `describeUpdateTrigger` / `formatUpdateProgress` / `getUpdatePercent` / `shouldRecheckUpdate` / `startUpdateLifecycle` / `formatVersionTransition` / `bindDialogBackdropClose` / `renderReleaseNotes`；设置页「关于与更新」点击「检查更新」必须**原地静默式内联检查**（按钮禁用并显示「正在检查…」），严禁提前弹更新模态框或套娃叠弹窗：结果为 `up_to_date` 时原地展示「已是最新版本」，检查失败时原地展示 `--kit-bad` 错误文案并切换为「重试」，仅在进入可操作态（`isActionableUpdateState`）时先关闭设置弹窗再打开独立更新弹窗；更新弹窗若处于打开态且状态回到 `idle` / `up_to_date` 须自动关闭；顶栏更新按钮默认 `hidden` 且使用 `.ghost` + `describeUpdateTrigger` 驱动统一 `.kit-update-ring`（`r="10.25"`，单色 `--kit-text` 进度/就绪、`--kit-muted` 暂停、`--kit-bad` 错误图标与红点、`ready`/`restart_required` 仅显满环不叠圆点、不确定/安装态 `20 44.403` 弧 `1.1s` 旋转并受 `prefers-reduced-motion` 约束）；应用内更新宿主统一提供 `500px` 扁平独立更新弹窗（`140ms` 入场动效、`vOld → vNew` 徽标与 `formatUpdateTrustLine` 单行开源/签名/完整性元信息：MIT 开源 · SHA-256 · 按 `minisign` 档位标明 `Minisign 验签` 或 `可选 Minisign`；默认采用**一次确认自动闭环**：`available` 主按钮统一「立即更新并重启 / Update & Restart」、次按钮「稍后再说 / Later」，点击后通过 `createAutoInstallTracker()` 武装会话级 `autoInstall`，自动串联 `downloading`（`formatUpdateProgress` 进度条与百分比/速率、「取消 + 暂停」/「取消 + 继续下载」，用户主动暂停/取消/出错即解除自动安装）→ 验签 → `installing` → 自动重启；若命中宿主 `with_before_install` 拦截或平台返回 `restart_required`，则安全停在 `ready` / `restart_required` 并明确提示，不强行退出；取消下载回退 `available` 不强制关窗、`installing` 态隐藏关闭按钮并拦截 `Esc`/遮罩点击，非安装态与设置弹窗均统一支持 `Esc` 与点击遮罩关闭）；仅跳 Release 或须手动开包替换的轻量宿主保持各自安全边界，并在更新区复用 `renderReleaseNotes`、`formatUpdateTrustLine` 与一致的错误重试交互。

## 窗口、控件与品牌规范

- **双平台窗框与顶栏**：capability 必须包含 `core:window:allow-start-dragging` 与 `core:window:allow-is-fullscreen`（配合顶栏 `data-tauri-drag-region` 保证单点拖动与双击最大化）；macOS 使用 `titleBarStyle: "Overlay"` 与 `macos::unified` / `unified_compact`（隐藏原生标题、`NSToolbarStyle::Unified` 52px 或 `UnifiedCompact` 40px、移除标题栏多余背景层）；全系顶栏设置按钮图标统一为 **`Settings2`（横向滑杆风格）**，按应用信息密度选用默认档位而非强制全系紧凑：标准 `52px` 顶栏左侧避让红绿灯（分隔线 `left: 90px`、高 `16px`，内容区 `padding-left: 102px`，品牌图标 `22px`/标题 `16px`，工具按钮 `32×32`、`rounded-7px`、图标 `16px`、间距 `8px`，多操作栏统一 `solid`，单/双图标精简栏可用 `.ghost` 无边框纯图标）；`html[data-header="compact"]` 同步将 `--kit-title-height` 与 `--kit-bar-height` 切为 `40px` 紧凑顶栏（分隔线 `left: 82px`、`.kit-bar-sep` 与 `.kit-win-controls::before` 同高 `14px`，内容区 `padding-left: 92px`，品牌区 `gap: 6px`、图标 `18px`、标题 `13px / 600`，工具按钮默认 `28×28`、`rounded-6px`、无边框 `.ghost`、间距 `3px`、图标 `14px`、悬停与 `[aria-expanded="true"]` / `[aria-pressed="true"]` / `.is-active` 显 `--kit-soft` 底色与 `--kit-text` 前景、按压 `100ms scale(0.97)`，可选 `.solid`，全屏 `html.is-fullscreen` 自动收起左侧避让；各宿主直接复用 `layout.css`，不重复覆写紧凑尺寸）；Windows 合并 `tauri.windows.conf.json` 使用 `decorations: false` 与顶栏右侧 46px/38px 窗口控制按钮（最小化、最大化/还原、红悬停关闭），启用 `sync_snap_button`、`win-max-state` 与 `hardenDesktop({ allow })`（`window` 冒泡阶段监听并跳过 `defaultPrevented`、`isComposing` 与 `options.allow(e)`；若挂载于其后的 `window` 快捷键监听检查 `defaultPrevented`，须通过 `allow` 放行或置于 `document`/捕获阶段）。
- **单一语言与即时切换**：应用内统一提供「跟随系统（默认，偏好值 `"system"`）/ 简体中文（`"zh-CN"`）/ English（`"en"`）」，自动模式按 `navigator.languages` 优先级匹配首个 `zh*` → `zh-CN`，未命中统一回退 `"en"`（安装后随时切换，无需重装）；macOS `Info.plist` 须声明 `CFBundleDevelopmentRegion`（`en`）与 `CFBundleLocalizations`（`zh-Hans`、`en`），Windows `tauri.windows.conf.json` 的 NSIS 安装器须声明 `languages: ["SimpChinese", "English"]` 且 `displayLanguageSelector: false` 跟随系统。产品名称与全部界面文案按当前语言单一展示（如中文「应用基座」、英文「Tauri Kit」），语言与外观切换立即同步网页、原生窗框标题色及托盘菜单，不中英混排，不使用大段免责说明文案；设置页版本/更新分区统一命名为「关于与更新 / About & Updates」并配 `Info` 图标。
- **统一基础设置结构**：分区顺序固定为「常规 / General」（外观 → 语言）→「窗口与启动 / Window & Launch」（桌面专属：顶栏高度 `标准 (52px)` / `紧凑 (40px)` → 窗口尺寸与恢复默认 → 关闭主窗口时下拉框 `隐藏到托盘 / 完全退出` → 登录时自动启动右列开关，打开设置时预检安装位置、非安装位置禁用并提示）→「快捷键 / Shortcuts」（按需）→「关于与更新 / About & Updates」；基础设置行统一带简洁单行说明，开关统一靠右对齐，全部基础桌面设置即时生效（右上角「完成」）；切换浅色/深色/跟随系统时，桌面端同步调用原生窗口 `setTheme(mode === "system" ? null : mode)`，capability 按需包含 `core:window:allow-set-theme`。
- **表单与交互密度**：设置项统一 `min-height: 56px`、右侧控件列宽 `--kit-control-w: 176px`、常规按钮/下拉框高度 `32px`、原生 `select` 使用自定义三角包装、开关统一 `28×16`、显式定义细滚动条与 `:focus-visible` 描边，并完整遵循 `@media (prefers-reduced-motion: reduce)`；侧栏低于 `767px` 切为横向可滚标签并自动居中激活项。
- **基础界面默认中性与纯黑画布**：浅色使用 `#fcfcfc` 画布、`#ffffff` 卡片与 `#e5e5e5`/`#d4d4d4` 边框；暗色采用纯黑 `#000000` 画布、`#0d0d0d` 卡片、`#161616` 浮层与 `rgb(255 255 255 / 8%)`、`rgb(255 255 255 / 11%)` 半透明细线，避免发灰实线边框。通用控件优先用明度和边框区分层次；接入已有项目时保留原有视觉特征、操作含义、状态色和内容本色，按需使用主题色。
- **状态可辨**。保留原有控件的视觉层级和状态图标，例如已连接用链环、未连接用断链。图形或文字已能区分时，无需再加反色底或高亮。使用状态色时也要有图形或文字线索。
- **借鉴层边界**：接入包含 T3 Code 或其他上游来源的项目时，只调整项目自研的外壳、设置和业务控件。阅读器、语法高亮、差异视图、上游组件和许可文件保持原有设计与来源记录，避免把基座的中性色规则覆盖到内容本色。
- **扁平界面与品牌图形**：禁止渐变、高光、内阴影、玻璃模糊、立体倒角或外投影拟物装饰（悬浮菜单与弹窗仅以 `--kit-edge` 实线边框分层）。应用图标采用纯平几何品牌风格，各端保持同一品牌主体、底板颜色与图形层级（默认 `#111315` 底板配 `#F8FAFC` 图形，在纯黑 Dock/任务栏上仍可清晰区分轮廓；已有宿主品牌色、必要透明层级与识别特征应保留，不擅自将彩色品牌改黑白）。品牌 Logo 默认纯静态，仅存在持续连接握手态的工具可在 `connecting` 态使用克制微动并严格尊重 `prefers-reduced-motion`。
- **桌面与移动端图标规格**：
  - **macOS (`icon.icns`)**：1024px 画布内居中 `824×824` 纯平圆角底板（四边各留 100px 外边距，`rx=185`）。
  - **Windows (`icon.ico`)**：保留同色纯平圆角底板与主体，去掉 macOS 外边距使底板铺满 `1024×1024`（`rx≈230`），主体相对底板按 `1024/824` 同比例放大以保小尺寸清晰度；固定按 `16/24/32/48/64/128/256` 升序包含 7 帧 32-bit 透明通道图像（256 帧目录宽高编码为 `0`），生成后用 `node "<skill_dir>/scripts/check-icon.mjs" <icon.ico>` 校验（默认同时校验 `256×256` 帧四角透明、四边中点不透明以防 macOS 留白回归）；生成脚本缺失关键工具时必须报错退出，禁止打印提示后保留旧图标伪成功。
  - **Android**：Adaptive Icon 使用独立浅色前景与满幅不透明底板背景（默认 `#111315`，与桌面端一致，禁止在黑底桌面端之外误用白底），108dp 图层内关键主体控制在中心约 66dp 安全区，由系统裁切最终轮廓；遗留 launcher 图标另行生成。
  - **iOS**：应用图标使用满幅不透明方形源图（默认 `#111315` 底板，与桌面端一致），由系统施加圆角，不烘焙 macOS 外留白或透明圆角；可用 `check-icon.mjs --ios <icon.png>` 校验。若移动端生成图标目录被 `.gitignore` 忽略，必须入仓可复现生成脚本或向量源图，禁止仅在本机手工改写已忽略产物。
  - **托盘、菜单栏、通知与快捷磁贴**：单独维护单色透明纯黑（`#000000`）模板资源（桌面 `36×36px` / `18×18pt @2x`，光学包围盒约 `65%–85%`，推荐 `72%–78%`，可用 `check-icon.mjs --tray <tray.png>` 校验），不套应用底板。Windows 严禁把纯黑模板图直喂托盘导致深色任务栏隐身：`kit::shell` 会自动通过 `kit::windows` 读取 `SystemUsesLightTheme`，并经 `GetDpiForWindow(FindWindowW("Shell_TrayWnd"))` + `GetSystemMetricsForDpi(SM_CXSMICON, dpi)`（需 `windows-sys` 开启 `Win32_UI_HiDpi`，失败回退 `GetSystemMetrics(SM_CXSMICON)`）按任务栏所在屏真实 DPI 获取尺寸，将纯黑模板面积重采样并着色为浅底 `#111315` / 深底 `#F8FAFC`（多态图标空闲弱态建议深底 alpha `132`、浅底 alpha `140` 以保持相近对比度），同时监听 `WM_SETTINGCHANGE`（`ImmersiveColorSet`）与 `WM_DISPLAYCHANGE` 动态重绘；Android 快捷磁贴与通知小图标统一 `24dp` 内约 `16–18dp`（保持图形原始宽高比）纯白单色矢量。

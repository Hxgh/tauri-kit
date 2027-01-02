import { preferences, applyTheme, applyHeaderStyle, resolveHeaderStyle, watchSystemTheme } from "./kit/settings.js";
import { translator, resolveLocale, interpolate } from "./kit/i18n.js";
import {
  sections,
  keyboardEventToShortcut,
  formatShortcutParts,
  setupWindowChrome,
  hardenDesktop,
  formatBytes,
  formatShortDate,
  formatUpdateProgress,
  formatUpdateTrustLine,
  formatVersionTransition,
  createAutoInstallTracker,
  bindDialogBackdropClose,
  renderReleaseNotes,
  describeUpdateTrigger,
  isActionableUpdateState,
  shouldAutoCloseUpdateModal,
  startUpdateLifecycle,
} from "./kit/panel.js";

const tauri = window.__TAURI__;
const invoke = (cmd, args = {}) => tauri.core.invoke(cmd, args);
const listen = (ev, cb) => tauri.event.listen(ev, cb);
const appWin = tauri.window.getCurrentWindow();

const RELEASES_URL = "https://github.com/Hxgh/tauri-kit/releases";

const messages = {
  "zh-CN": {
    appName: "应用基座",
    heroTitle: "Tauri 2 应用基座预览",
    heroSub: "验证多平台窗框、关闭销毁 WebView、全局快捷键冲突探测、自启安全与三层自动更新。",
    openSettings: "打开设置",
    settingsTitle: "设置",
    done: "完成",
    general: "常规",
    window: "窗口与启动",
    lifecycleCardTitle: "窗口与启动",
    shortcut: "快捷键",
    aboutUpdates: "关于与更新",
    update: "软件更新",
    theme: "外观",
    themeDesc: "切换浅色、深色或随系统变化",
    language: "语言",
    languageDesc: "立即同步界面文案、标题与托盘菜单",
    headerStyle: "顶栏高度",
    headerStyleDesc: "选择 52px 标准顶栏或 40px 紧凑顶栏",
    headerStandard: "标准 (52px)",
    headerCompact: "紧凑 (40px)",
    system: "跟随系统",
    light: "浅色",
    dark: "深色",
    closeBehavior: "关闭主窗口时",
    closeTray: "隐藏到托盘",
    closeQuit: "完全退出",
    closeTrayDesc: "关闭窗口后释放 WebView 界面内存，点击托盘或按下快捷键随时重建窗口。",
    closeQuitDesc: "关闭主窗口时直接退出后台服务与整个应用。",
    autostart: "登录时自动启动",
    autostartDescTray: "登录后静默启动到托盘。",
    autostartDescWindow: "当前关闭了托盘，登录后将直接打开主窗口。",
    autostartBlocked: "当前从开发构建或只读镜像运行，已拦截自启写入。",
    autostartActive: "开机自启已启用",
    autostartOff: "开机自启未启用",
    trayOn: "托盘常驻",
    trayOff: "直接退出",
    windowSize: "窗口尺寸",
    sizeDefaultHint: "当前为默认基准尺寸",
    sizeCustomHint: "已记忆自定义尺寸与位置",
    reset: "恢复默认",
    configureWindow: "调整启动与窗口",
    globalToggle: "全局唤起 / 隐藏",
    globalToggleDesc: "支持单键、Shift 组合键及 F1–F24；录制时自动暂停现有快捷键。",
    pressShortcut: "请按下快捷键 · Esc 取消",
    shortcutDisabled: "已禁用",
    shortcutActive: "已生效",
    shortcutConflict: "按键冲突",
    shortcutErrorConflict: "该快捷键已被系统或其他应用占用，已保留原有绑定。",
    shortcutErrorConflictReason: "与「{reason}」冲突，已保留原有绑定。",
    shortcutErrorInvalid: "不支持的按键或修饰键状态（不支持 Esc 作为热键）。",
    shortcutFallbackNotice: "默认快捷键已被占用，已自动改用 {active}。",
    autoFallback: "默认快捷键冲突时自动回退",
    autoFallbackDesc: "首次绑定或恢复默认若被占用，依次尝试备选键；手动录入保持精确。",
    restoreDefault: "恢复默认",
    disableShortcut: "清除并禁用",
    configureShortcut: "修改快捷键",
    currentVersion: "当前版本",
    releasesPage: "版本发布页",
    openGithub: "GitHub Releases",
    check: "检查更新",
    checkingShort: "正在检查…",
    viewUpdate: "更新详情",
    checking: "正在检查更新…",
    upToDate: "已是最新版本",
    availableHead: "发现新版本",
    downloadingHead: "正在下载更新",
    pausedHead: "下载已暂停",
    readyHead: "更新已就绪",
    installingHead: "正在安装更新…",
    restartHead: "需要重启完成更新",
    restartNotice: "更新包已安装完成，请重新启动应用以切换到新版本。",
    errorHead: "更新遇到问题",
    lastCheckedNever: "尚未检查更新",
    availableAction: "立即更新并重启",
    later: "稍后再说",
    pause: "暂停",
    resume: "继续下载",
    cancel: "取消",
    installNow: "安装并重启",
    retry: "重试",
    close: "关闭",
    noNotes: "本次发布未附带更新说明。",
    readyInstallWarning: "安装更新将退出当前应用并在替换完成后自动重启。",
    checkErrorHint: "检查更新失败：{msg}",
    downloadErrorHint: "下载失败：{msg}",
    installErrorHint: "安装失败：{msg}",
    trayActionFailed: "操作失败：{msg}",
  },
  en: {
    appName: "Tauri Kit",
    heroTitle: "Tauri 2 Desktop Foundation",
    heroSub: "Live preview for dual-platform chrome, WebView teardown tray lifecycle, exclusive shortcut probing, and 3-layer updates.",
    openSettings: "Open Settings",
    settingsTitle: "Settings",
    done: "Done",
    general: "General",
    window: "Window & Launch",
    lifecycleCardTitle: "Window & Launch",
    shortcut: "Shortcuts",
    aboutUpdates: "About & Updates",
    update: "Updates",
    theme: "Appearance",
    themeDesc: "Follow system or pin light/dark palette",
    language: "Language",
    languageDesc: "Switches app title, settings, and tray menu immediately",
    headerStyle: "Titlebar Height",
    headerStyleDesc: "Switch between 52px standard and 40px compact header",
    headerStandard: "Standard (52px)",
    headerCompact: "Compact (40px)",
    system: "Follow system",
    light: "Light",
    dark: "Dark",
    closeBehavior: "On Window Close",
    closeTray: "Keep in tray",
    closeQuit: "Quit app",
    closeTrayDesc: "Destroys WebView memory when closing; reopen quickly via tray icon or global shortcut.",
    closeQuitDesc: "Exits the entire application cleanly when closing the main window.",
    autostart: "Launch at login",
    autostartDescTray: "Starts silently in the tray after you sign in.",
    autostartDescWindow: "Tray is off, so the main window opens after you sign in.",
    autostartBlocked: "Running from dev target or mounted volume; autostart write blocked.",
    autostartActive: "Launch at login enabled",
    autostartOff: "Launch at login off",
    trayOn: "Tray On",
    trayOff: "Quit on Close",
    windowSize: "Window Size",
    sizeDefaultHint: "Using default baseline dimensions",
    sizeCustomHint: "Custom dimensions persisted",
    reset: "Reset",
    configureWindow: "Window & Launch",
    globalToggle: "Global Toggle Window",
    globalToggleDesc: "Supports single keys, Shift combos, and F1–F24; pauses active binding while recording.",
    pressShortcut: "Press shortcut · Esc to cancel",
    shortcutDisabled: "Disabled",
    shortcutActive: "Active",
    shortcutConflict: "Conflict",
    shortcutErrorConflict: "Shortcut is occupied by macOS or another app; previous binding kept.",
    shortcutErrorConflictReason: "Conflicts with {reason}; previous binding kept.",
    shortcutErrorInvalid: "Unsupported key or Escape cannot be bound as a global shortcut.",
    shortcutFallbackNotice: "Default shortcut was occupied; fell back to {active}.",
    autoFallback: "Auto-fallback on default conflict",
    autoFallbackDesc: "Tries backup keys if default binding fails; manual recording keeps exact choice.",
    restoreDefault: "Restore default",
    disableShortcut: "Disable shortcut",
    configureShortcut: "Edit Shortcut",
    currentVersion: "Current Version",
    releasesPage: "Releases",
    openGithub: "GitHub Releases",
    check: "Check for Updates",
    checkingShort: "Checking…",
    viewUpdate: "Update Details",
    checking: "Checking for updates…",
    upToDate: "Up to date",
    availableHead: "Update available",
    downloadingHead: "Downloading update",
    pausedHead: "Download paused",
    readyHead: "Ready to install",
    installingHead: "Installing update…",
    restartHead: "Restart required",
    restartNotice: "The update has been installed. Restart the app to finish switching to the new version.",
    errorHead: "Update error",
    lastCheckedNever: "Never checked",
    availableAction: "Update & Restart",
    later: "Later",
    pause: "Pause",
    resume: "Resume",
    cancel: "Cancel",
    installNow: "Install & Restart",
    retry: "Retry",
    close: "Close",
    noNotes: "No release notes provided.",
    readyInstallWarning: "Installing will close the app, replace the bundle safely, and relaunch automatically.",
    checkErrorHint: "Check failed: {msg}",
    downloadErrorHint: "Download failed: {msg}",
    installErrorHint: "Install failed: {msg}",
    trayActionFailed: "Failed: {msg}",
  },
};

const el = id => document.getElementById(id);
const PREFS_KEY = "tauri-kit-preview-prefs";
let saved;
try {
  saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
} catch {
  saved = {};
}
const prefs = preferences(saved, Object.keys(messages));
prefs.header = resolveHeaderStyle(prefs.header);
let backend = null;
let recording = false;
let recordingBlurCleanup = null;
let shortcutFeedback = null;
let toastTimer = 0;
const autoInstall = createAutoInstallTracker();

function systemLocales() {
  return [...(navigator.languages ?? []), navigator.language].filter(Boolean);
}

function activeLocale() {
  return resolveLocale(prefs.language, systemLocales(), Object.keys(messages), "en");
}

function t(key, vars) {
  const tr = translator(messages, prefs.language, systemLocales(), "en");
  const base = tr(key);
  return vars ? interpolate(base, vars) : base;
}

function showToast(msg) {
  const toast = el("panelToast");
  toast.textContent = msg;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

function syncTitleAndLang(syncBackend = false) {
  const locale = activeLocale();
  document.documentElement.lang = locale;
  const appTitle = t("appName");
  document.title = appTitle;
  el("appTitle").textContent = appTitle;
  void appWin.setTitle(appTitle).catch(() => {});

  for (const node of document.querySelectorAll("[data-t]")) {
    node.textContent = t(node.dataset.t);
  }
  el("open").setAttribute("aria-label", t("settingsTitle"));
  el("open").setAttribute("title", t("settingsTitle"));
  el("updateTrigger").setAttribute("aria-label", t("update"));
  el("updateTrigger").setAttribute("title", t("update"));
  el("updateCloseX").setAttribute("aria-label", t("close"));

  el("themeSelect").value = prefs.theme;
  el("language").value = prefs.language;
  el("headerSelect").value = resolveHeaderStyle(prefs.header);

  if (syncBackend) {
    void invoke("set_language", { language: locale }).catch(() => {});
  }
}

function renderKeycaps(container, shortcutStr, emptyLabel) {
  container.replaceChildren();
  const parts = formatShortcutParts(shortcutStr);
  if (!parts.length) {
    const span = document.createElement("span");
    span.className = "card-hint";
    span.textContent = emptyLabel;
    container.append(span);
    return;
  }
  for (const p of parts) {
    const kbd = document.createElement("kbd");
    kbd.textContent = p;
    container.append(kbd);
  }
}

function renderBackend() {
  if (!backend) return;
  const nextHeader = resolveHeaderStyle(backend.header);
  if (prefs.header !== nextHeader) {
    prefs.header = nextHeader;
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }
  applyHeaderStyle(prefs.header);
  el("headerSelect").value = prefs.header;
  el("platformBadge").textContent = backend.platform === "windows" ? "Windows" : backend.platform === "macos" ? "macOS" : "Linux";

  const ws = backend.window_size;
  const sizeText = `${ws.width} × ${ws.height}`;
  el("size").textContent = sizeText;
  el("panelSize").textContent = sizeText;
  el("sizeHint").textContent = ws.is_default ? t("sizeDefaultHint") : t("sizeCustomHint");
  el("resize").disabled = ws.is_default;
  el("panelReset").disabled = ws.is_default;

  el("traySelect").value = backend.tray ? "tray" : "quit";
  el("closeBehaviorDesc").textContent = backend.tray ? t("closeTrayDesc") : t("closeQuitDesc");
  el("trayBadge").textContent = backend.tray ? t("trayOn") : t("trayOff");
  el("closeModeVal").textContent = backend.tray ? t("closeTray") : t("closeQuit");

  el("login").checked = backend.login;
  el("login").disabled = !backend.autostart_supported;
  el("loginDesc").textContent = backend.autostart_supported ? (backend.tray ? t("autostartDescTray") : t("autostartDescWindow")) : t("autostartBlocked");
  el("loginVal").textContent = backend.autostart_supported
    ? (backend.login ? t("autostartActive") : t("autostartOff"))
    : t("autostartBlocked");

  el("autoFallback").checked = backend.auto;

  const sc = backend.shortcut;
  el("shortcutBadge").textContent = !sc.requested
    ? t("shortcutDisabled")
    : sc.conflict
      ? t("shortcutConflict")
      : t("shortcutActive");
  renderKeycaps(el("heroShortcutCaps"), sc.active, t("shortcutDisabled"));
  el("heroShortcutHint").textContent = sc.active
    ? (sc.requested !== sc.active ? `${sc.requested} → ${sc.active}` : t("globalToggleDesc"))
    : t("shortcutDisabled");

  if (!recording) {
    renderKeycaps(el("keyBtn"), sc.active, t("shortcutDisabled"));
  }
  const statusEl = el("shortcutStatus");
  if (shortcutFeedback) {
    statusEl.hidden = false;
    statusEl.dataset.tone = shortcutFeedback.tone;
    statusEl.textContent = shortcutFeedback.text;
  } else if (sc.conflict && !sc.active) {
    statusEl.hidden = false;
    statusEl.dataset.tone = "warn";
    statusEl.textContent = sc.conflict_reason && sc.conflict_reason !== "occupied"
      ? t("shortcutErrorConflictReason", { reason: sc.conflict_reason })
      : t("shortcutErrorConflict");
  } else if (sc.requested && sc.active && sc.requested !== sc.active) {
    statusEl.hidden = false;
    statusEl.dataset.tone = "warn";
    statusEl.textContent = t("shortcutFallbackNotice", { active: sc.active });
  } else {
    statusEl.hidden = true;
  }

  renderUpdateState();
}

function renderUpdateState() {
  const u = backend?.update ?? { status: "idle" };
  const btn = el("updateTrigger");
  const ringSvg = el("updateRingSvg");
  const ringFill = el("updateRingFill");
  const dot = el("updateDot");
  const trig = describeUpdateTrigger(u);

  btn.hidden = !trig.visible;
  btn.classList.toggle("is-ready", trig.tone === "ready" || trig.tone === "restart_required");
  btn.classList.toggle("is-error", trig.tone === "error");
  btn.classList.toggle("is-paused", trig.tone === "paused");
  btn.classList.toggle("is-indeterminate", trig.tone === "downloading" && trig.spinning);
  btn.classList.toggle("is-installing", trig.tone === "installing");
  ringSvg.hidden = !trig.showRing;
  ringFill.setAttribute("stroke-dasharray", trig.ringDasharray);
  ringFill.style.strokeDashoffset = trig.spinning ? "" : String(trig.ringOffset);
  dot.hidden = !trig.showDot;

  if (u.status === "up_to_date") backend.current_version = u.current;
  const currentVersion = backend ? `v${backend.current_version}` : "";
  el("versionPill").textContent = currentVersion;
  let badgeText = currentVersion;
  let headline = t("upToDate");
  let lastText = t("lastCheckedNever");

  if (u.status === "checking") {
    headline = t("checking");
    lastText = t("checking");
  } else if (u.status === "up_to_date") {
    headline = t("upToDate");
    lastText = t("upToDate");
  } else if (u.status === "available") {
    badgeText = `v${u.version}`;
    headline = `${t("availableHead")} v${u.version}`;
    lastText = u.total ? formatBytes(u.total) : u.asset_name;
  } else if (u.status === "downloading") {
    const prog = formatUpdateProgress(u);
    badgeText = prog.percent !== null ? `${prog.percent}%` : (formatBytes(u.downloaded) || "…");
    headline = t("downloadingHead");
    lastText = prog.detail;
  } else if (u.status === "paused") {
    const prog = formatUpdateProgress(u);
    badgeText = prog.percent !== null ? `${prog.percent}%` : (formatBytes(u.downloaded) || "…");
    headline = t("pausedHead");
    lastText = prog.detail;
  } else if (u.status === "ready") {
    badgeText = `v${u.version}`;
    headline = t("readyHead");
    lastText = formatBytes(u.size);
  } else if (u.status === "installing") {
    headline = t("installingHead");
    lastText = u.version ? `v${u.version}` : "";
  } else if (u.status === "restart_required") {
    headline = t("restartHead");
    lastText = u.version ? `v${u.version}` : "";
  } else if (u.status === "error") {
    headline = t("errorHead");
    lastText = u.message;
  }

  const tip = btn.hidden ? t("update") : headline;
  btn.setAttribute("aria-label", tip);
  btn.setAttribute("title", tip);
  el("updateBadge").textContent = badgeText;
  el("updateHeadline").textContent = headline;
  el("last").textContent = lastText === headline ? "" : lastText;
  const subEl = el("panelUpdateSub");
  subEl.textContent = currentVersion ? `${currentVersion} · ${lastText}` : lastText;
  if (u.status === "error") subEl.dataset.tone = "error";
  else delete subEl.dataset.tone;

  const busyCheck = u.status === "checking" || u.status === "installing";
  const actionLabel = u.status === "checking"
    ? t("checkingShort")
    : trig.visible
      ? t("viewUpdate")
      : (u.status === "error" ? t("retry") : t("check"));
  el("check").disabled = busyCheck;
  el("check").textContent = actionLabel;
  const panelBtn = el("panelCheckUpdate");
  panelBtn.disabled = busyCheck;
  panelBtn.textContent = actionLabel;

  if (el("updateModal").open) {
    if (shouldAutoCloseUpdateModal(u)) el("updateModal").close();
    else renderUpdateModal();
  }
}

function renderUpdateModal() {
  const u = backend?.update ?? { status: "idle" };
  if (shouldAutoCloseUpdateModal(u)) {
    if (el("updateModal").open) el("updateModal").close();
    return;
  }
  const titleEl = el("updateModalTitle");
  const badgeEl = el("updateModalBadge");
  const metaEl = el("updateModalMeta");
  const bodyEl = el("updateModalBody");
  const actionsEl = el("updateModalActions");
  const linkBtn = el("updateReleaseLink");
  linkBtn.onclick = () => void invoke("open_url", { url: u.release_url || RELEASES_URL });
  const closeX = el("updateCloseX");
  closeX.disabled = u.status === "installing";
  closeX.hidden = u.status === "installing";
  const versionLabel = v => formatVersionTransition(backend?.current_version, v);

  if (u.status === "downloading" && bodyEl.dataset.mode === "downloading") {
    const prog = formatUpdateProgress(u);
    const left = bodyEl.querySelector("[data-upd-bytes]");
    const right = bodyEl.querySelector("[data-upd-speed]");
    const fill = bodyEl.querySelector("[data-upd-fill]");
    if (left && right && fill) {
      left.textContent = [prog.percent !== null ? `${prog.percent}%` : "", prog.transferred].filter(Boolean).join(" · ");
      right.textContent = prog.speed;
      fill.classList.toggle("indeterminate", prog.percent === null);
      fill.style.width = prog.percent !== null ? `${prog.percent}%` : "";
      return;
    }
  }

  bodyEl.dataset.mode = u.status;
  badgeEl.hidden = true;
  metaEl.textContent = "";
  bodyEl.replaceChildren();
  actionsEl.replaceChildren();

  const makeBtn = (label, cls, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `kit-btn ${cls}`.trim();
    b.textContent = label;
    b.onclick = onClick;
    return b;
  };

  if (u.status === "checking") {
    titleEl.textContent = t("update");
    metaEl.textContent = backend ? `v${backend.current_version}` : "";
    const box = document.createElement("div");
    box.className = "kit-progress-box";
    const row = document.createElement("div");
    row.className = "kit-progress-meta";
    row.textContent = t("checking");
    const track = document.createElement("div");
    track.className = "kit-progress-track";
    const fill = document.createElement("div");
    fill.className = "kit-progress-fill indeterminate";
    track.append(fill);
    box.append(row, track);
    bodyEl.append(box);
    actionsEl.append(makeBtn(t("close"), "", () => el("updateModal").close()));
    return;
  }

  if (u.status === "available") {
    titleEl.textContent = t("availableHead");
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
    metaEl.textContent = [formatShortDate(u.pub_date), formatBytes(u.total), formatUpdateTrustLine({ license: "MIT", minisign: "optional", locale: activeLocale() })].filter(Boolean).join(" · ");
    const notes = document.createElement("div");
    notes.className = "kit-notes";
    renderReleaseNotes(notes, u.notes, t("noNotes"));
    bodyEl.append(notes);
    actionsEl.append(
      makeBtn(t("later"), "", () => el("updateModal").close()),
      makeBtn(t("availableAction"), "primary", () => {
        autoInstall.arm();
        void invoke("download_update").catch(e => {
          autoInstall.disarm();
          showToast(String(e));
        });
      }),
    );
    return;
  }

  if (u.status === "downloading" || u.status === "paused") {
    const isPaused = u.status === "paused";
    titleEl.textContent = isPaused ? t("pausedHead") : t("downloadingHead");
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
    const prog = formatUpdateProgress(u);
    const box = document.createElement("div");
    box.className = "kit-progress-box";
    const meta = document.createElement("div");
    meta.className = "kit-progress-meta";
    const left = document.createElement("span");
    left.dataset.updBytes = "1";
    left.textContent = [prog.percent !== null ? `${prog.percent}%` : "", prog.transferred].filter(Boolean).join(" · ");
    const right = document.createElement("span");
    right.dataset.updSpeed = "1";
    right.textContent = prog.speed;
    meta.append(left, right);
    const track = document.createElement("div");
    track.className = "kit-progress-track";
    const fill = document.createElement("div");
    fill.dataset.updFill = "1";
    fill.className = !isPaused && prog.percent === null ? "kit-progress-fill indeterminate" : "kit-progress-fill";
    fill.style.width = prog.percent !== null ? `${prog.percent}%` : (isPaused ? "0%" : "");
    track.append(fill);
    box.append(meta, track);
    bodyEl.append(box);
    actionsEl.append(
      makeBtn(t("cancel"), "ghost", () => {
        autoInstall.disarm();
        void invoke("cancel_update");
      }),
      isPaused
        ? makeBtn(t("resume"), "primary", () => void invoke("download_update"))
        : makeBtn(t("pause"), "", () => {
          autoInstall.disarm();
          void invoke("pause_update");
        }),
    );
    return;
  }

  if (u.status === "ready") {
    titleEl.textContent = t("readyHead");
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
    metaEl.textContent = [formatShortDate(u.pub_date), formatBytes(u.size), formatUpdateTrustLine({ license: "MIT", minisign: "optional", locale: activeLocale() })].filter(Boolean).join(" · ");
    const warn = document.createElement("div");
    warn.className = "kit-notice";
    warn.dataset.tone = "warn";
    warn.textContent = t("readyInstallWarning");
    const notes = document.createElement("div");
    notes.className = "kit-notes";
    renderReleaseNotes(notes, u.notes, t("noNotes"));
    bodyEl.append(warn, notes);
    actionsEl.append(
      makeBtn(t("later"), "", () => el("updateModal").close()),
      makeBtn(t("installNow"), "primary", () => void invoke("install_update").catch(e => showToast(String(e)))),
    );
    return;
  }

  if (u.status === "installing") {
    titleEl.textContent = t("installingHead");
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
    const box = document.createElement("div");
    box.className = "kit-progress-box";
    const track = document.createElement("div");
    track.className = "kit-progress-track";
    const fill = document.createElement("div");
    fill.className = "kit-progress-fill indeterminate";
    track.append(fill);
    box.append(track);
    bodyEl.append(box);
    return;
  }

  if (u.status === "restart_required") {
    titleEl.textContent = t("restartHead");
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
    const notice = document.createElement("div");
    notice.className = "kit-notice";
    notice.dataset.tone = "warn";
    notice.textContent = u.message || t("restartNotice");
    bodyEl.append(notice);
    actionsEl.append(makeBtn(t("close"), "primary", () => el("updateModal").close()));
    return;
  }

  // Error
  titleEl.textContent = t("errorHead");
  if (u.version) {
    badgeEl.textContent = versionLabel(u.version);
    badgeEl.hidden = false;
  }
  const errBox = document.createElement("div");
  errBox.className = "kit-notice";
  errBox.dataset.tone = "error";
  const key = u.stage === "download" ? "downloadErrorHint" : u.stage === "install" ? "installErrorHint" : "checkErrorHint";
  errBox.textContent = t(key, { msg: u.message || "" });
  bodyEl.append(errBox);
  actionsEl.append(
    makeBtn(t("close"), "", () => el("updateModal").close()),
    makeBtn(t("retry"), "primary", () => {
      if (u.stage === "download") void invoke("download_update");
      else if (u.stage === "install") void invoke("install_update");
      else void triggerCheckUpdate(true);
    }),
  );
}

function openUpdateModal() {
  if (el("panel").open) {
    stopRecording(true);
    el("panel").close();
  }
  if (!el("updateModal").open) el("updateModal").showModal();
  renderUpdateModal();
}

async function triggerCheckUpdate(openOnActionable = true) {
  if (!backend) return;
  backend.update = { status: "checking" };
  renderUpdateState();
  try {
    const next = await invoke("check_update", { silent: false });
    backend.update = next;
    renderUpdateState();
    if (openOnActionable && isActionableUpdateState(next)) {
      openUpdateModal();
    }
  } catch (err) {
    backend.update = { status: "error", stage: "check", message: String(err) };
    renderUpdateState();
  }
}

function handleShortcutError(err) {
  const msg = String(err);
  const prefix = "conflict:";
  shortcutFeedback = {
    tone: "error",
    text: msg.startsWith(prefix)
      ? t("shortcutErrorConflictReason", { reason: msg.slice(prefix.length) })
      : msg.includes("conflict")
        ? t("shortcutErrorConflict")
        : t("shortcutErrorInvalid"),
  };
  renderBackend();
  void invoke("get_state")
    .then(s => {
      if (s && backend) {
        backend.shortcut = s.shortcut;
        renderBackend();
      }
    })
    .catch(() => {});
}

function stopRecording(notifyBackend = true) {
  if (!recording) return;
  recording = false;
  el("shortcutBox").classList.remove("is-recording");
  recordingBlurCleanup?.();
  recordingBlurCleanup = null;
  if (notifyBackend) {
    void invoke("shortcut_recording", { active: false }).catch(() => {});
  }
  renderBackend();
}

function startRecording() {
  if (recording) return;
  recording = true;
  shortcutFeedback = null;
  el("shortcutBox").classList.add("is-recording");
  el("keyBtn").textContent = t("pressShortcut");
  void invoke("shortcut_recording", { active: true }).catch(() => {});

  const ac = new AbortController();
  const onKeyDown = e => {
    e.preventDefault();
    e.stopPropagation();
    const res = keyboardEventToShortcut(e);
    if (res.cancelled) {
      stopRecording(true);
      return;
    }
    if (res.preview) {
      el("keyBtn").textContent = res.preview;
      return;
    }
    if (res.errorCode) {
      shortcutFeedback = { tone: "error", text: t("shortcutErrorInvalid") };
      stopRecording(true);
      return;
    }
    if (res.shortcut) {
      const target = res.shortcut;
      stopRecording(false);
      void invoke("set_shortcut", { value: target })
        .then(next => {
          backend = next;
          shortcutFeedback = null;
          renderBackend();
        })
        .catch(handleShortcutError);
    }
  };

  window.addEventListener("keydown", onKeyDown, { capture: true, signal: ac.signal });
  window.addEventListener("blur", () => stopRecording(true), { signal: ac.signal });
  const onPointerDown = ev => {
    if (!el("shortcutBox").contains(ev.target)) {
      stopRecording(true);
    }
  };
  document.addEventListener("pointerdown", onPointerDown, { capture: true, signal: ac.signal });
  recordingBlurCleanup = () => ac.abort();
}

function setTheme(theme) {
  prefs.theme = theme;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  applyTheme(prefs.theme);
  void appWin.setTheme(prefs.theme === "system" ? null : prefs.theme).catch(() => {});
  syncTitleAndLang(false);
}

function setLanguage(language) {
  prefs.language = language;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  syncTitleAndLang(true);
  renderBackend();
}

function openSettingsAt(sectionId) {
  const panel = el("panel");
  if (!panel.open) panel.showModal();
  const pane = panel.querySelector(".kit-scroll");
  if (sectionId) {
    requestAnimationFrame(() => {
      panel.querySelector(`[data-section="${sectionId}"]`)?.click();
    });
  } else if (pane) {
    pane.scrollTop = 0;
  }
}

// Wire theme, language & header controls
el("themeSelect").onchange = e => setTheme(e.target.value);
el("language").onchange = e => setLanguage(e.target.value);
el("headerSelect").onchange = e => {
  const style = resolveHeaderStyle(e.target.value);
  prefs.header = style;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  applyHeaderStyle(style);
  void invoke("set_header", { style })
    .then(next => { backend = next; renderBackend(); })
    .catch(err => showToast(String(err)));
};

const stopSections = sections(el("panel"));

// Wire dialogs & navigation
el("open").onclick = () => openSettingsAt();
el("openMain").onclick = () => openSettingsAt();
el("editShortcutJump").onclick = () => openSettingsAt("sec-shortcuts");
el("editLifecycleJump").onclick = () => openSettingsAt("sec-window");
el("finish").onclick = () => {
  stopRecording(true);
  el("panel").close();
};
el("panel").addEventListener("cancel", e => {
  if (recording) {
    e.preventDefault();
    stopRecording(true);
  }
});
const stopPanelBackdrop = bindDialogBackdropClose(el("panel"), () => !recording);
const stopUpdateBackdrop = bindDialogBackdropClose(el("updateModal"), () => backend?.update?.status !== "installing");
el("panel").addEventListener("close", () => {
  stopRecording(true);
  el("open").focus();
});

// Wire updates
const openUpdateModalOrCheck = () => {
  const u = backend?.update;
  if (isActionableUpdateState(u)) openUpdateModal();
  else void triggerCheckUpdate(true);
};
el("check").onclick = openUpdateModalOrCheck;
el("openUpdateFromCard").onclick = openUpdateModalOrCheck;
el("updateTrigger").onclick = openUpdateModalOrCheck;
el("panelCheckUpdate").onclick = openUpdateModalOrCheck;
el("updateCloseX").onclick = () => {
  if (backend?.update?.status !== "installing") el("updateModal").close();
};
el("openReleasesBtn").onclick = () => void invoke("open_url", { url: RELEASES_URL });

// Wire window & lifecycle & shortcuts
const doResetWindow = () => void invoke("reset_window")
  .then(ws => {
    if (backend) {
      backend.window_size = ws;
      renderBackend();
    }
  })
  .catch(e => showToast(String(e)));

el("resize").onclick = doResetWindow;
el("panelReset").onclick = doResetWindow;

el("traySelect").onchange = e => {
  const enabled = e.target.value === "tray";
  void invoke("set_tray", { enabled })
    .then(next => { backend = next; renderBackend(); })
    .catch(err => {
      renderBackend();
      showToast(t("trayActionFailed", { msg: String(err) }));
    });
};

el("login").onchange = e => {
  const enabled = e.target.checked;
  void invoke("set_login", { enabled })
    .then(next => { backend = next; renderBackend(); })
    .catch(err => {
      renderBackend();
      showToast(t("trayActionFailed", { msg: String(err) }));
    });
};

el("autoFallback").onchange = e => {
  const enabled = e.target.checked;
  void invoke("set_auto_fallback", { enabled })
    .then(next => { backend = next; renderBackend(); })
    .catch(err => {
      renderBackend();
      showToast(String(err));
    });
};

el("keyBtn").onclick = () => {
  if (recording) stopRecording(true);
  else startRecording();
};

el("shortcutMenu").onchange = e => {
  const action = e.target.value;
  e.target.value = "";
  stopRecording(!action);
  if (action === "restore") {
    void invoke("restore_default_shortcut")
      .then(next => { backend = next; shortcutFeedback = null; renderBackend(); })
      .catch(handleShortcutError);
  } else if (action === "clear") {
    void invoke("set_shortcut", { value: "" })
      .then(next => { backend = next; shortcutFeedback = null; renderBackend(); })
      .catch(err => showToast(String(err)));
  }
};

// Setup cross-platform topbar & Windows Snap bridge
setupWindowChrome(el("topbar"), {
  minimize: () => appWin.minimize(),
  toggleMaximize: () => appWin.toggleMaximize(),
  isMaximized: () => appWin.isMaximized(),
  isFullscreen: () => appWin.isFullscreen(),
  close: () => appWin.close(),
  onResized: cb => appWin.onResized(cb),
  onFocusChanged: cb => appWin.onFocusChanged(({ payload }) => cb(payload)),
  syncSnapButton: rect => invoke("sync_snap_button", { rect }),
  onSnapState: cb => listen("win-max-state", ({ payload }) => cb(payload)),
}, document.querySelector("[data-win-controls]"));

hardenDesktop();

// React to backend events & system changes
window.addEventListener("languagechange", () => {
  syncTitleAndLang(true);
  renderBackend();
});
void listen("window-size-changed", ({ payload }) => {
  if (backend && payload) {
    backend.window_size = payload;
    renderBackend();
  }
});

applyTheme(prefs.theme);
void appWin.setTheme(prefs.theme === "system" ? null : prefs.theme).catch(() => {});
const stopSystemTheme = watchSystemTheme(() => {
  if (prefs.theme === "system") applyTheme("system");
});
applyHeaderStyle(prefs.header);
syncTitleAndLang(true);

let pendingUpdate = null;
const stopUpdateLifecycle = startUpdateLifecycle({
  getState: () => invoke("get_state").then(next => {
    if (!next) return null;
    const prevUpdate = backend ? backend.update : pendingUpdate;
    pendingUpdate = null;
    backend = prevUpdate ? { ...next, update: prevUpdate } : next;
    renderBackend();
    return next.update;
  }),
  check: silent => invoke("check_update", { silent }),
  subscribe: cb => listen("kit-update-state", ({ payload }) => {
    if (payload) cb(payload);
  }),
  onState: payload => {
    if (!payload) return;
    if (!backend) {
      pendingUpdate = payload;
      return;
    }
    backend.update = payload;
    renderUpdateState();
    if (autoInstall.shouldTriggerInstall(payload)) {
      void invoke("install_update").catch(e => showToast(String(e)));
    }
  },
});

window.addEventListener("pagehide", () => {
  stopRecording(true);
  stopSections();
  stopPanelBackdrop();
  stopUpdateBackdrop();
  stopUpdateLifecycle();
  stopSystemTheme();
}, { once: true });

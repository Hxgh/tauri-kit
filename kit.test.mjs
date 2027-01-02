import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, realpathSync, writeFileSync, existsSync, cpSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXPECTED_ICO_SIZES, inspectIcoBuffer, inspectOpaqueSquarePng, inspectTrayPng, validateIcoFile } from "./.agents/skills/tauri-kit/scripts/check-icon.mjs";
import { computeMakeLatest, readVersionFromSource, resolveReleaseMeta, verifyRemoteTag, verifyTag } from "./.agents/skills/tauri-kit/assets/release-meta.mjs";
import { parseMinisignPubkey, parseMinisignSig, verifyFileMinisign } from "./.agents/skills/tauri-kit/assets/release-verify.mjs";
import { findAndroidTool, inspectApk16kBuffer, parseAapt2Badging, parseApksignerCertSha256, assertManifestNotDebuggable, verifyAndroidApk } from "./.agents/skills/tauri-kit/assets/release-android.mjs";
import { packRelease, planSign, validateConfig } from "./.agents/skills/tauri-kit/assets/release-pack.mjs";
import { publishRelease, verifyUploadedAssets } from "./.agents/skills/tauri-kit/assets/release-publish.mjs";

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "kit test "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dest = join(root, "shared");
  const kit = join(root, "kit");
  cpSync(join(import.meta.dirname, ".agents/skills/tauri-kit"), kit, { recursive: true });
  const sync = (code, mode, ...names) => {
    const run = spawnSync(process.execPath, [join(kit, "scripts/sync.mjs"), mode, dest, ...names], { encoding: "utf8" });
    assert.equal(run.status, code, run.stderr + run.stdout);
    return run.stdout;
  };
  return { root, dest, kit, sync };
}

test("shell 同步动态托盘 API，刷新菜单不重建托盘或注册监听", t => {
  const { dest, sync } = fixture(t);
  sync(0, "apply", "window", "lifecycle", "macos", "windows", "shell");
  assert.match(sync(0, "check", "--tracked", "--require-current"), /current shell\.rs/);
  const shell = readFileSync(join(dest, "shell.rs"), "utf8");
  assert.match(shell, /pub enum TrayEntry\s*\{[\s\S]*?items: Vec<TrayEntry>/);
  const update = shell.match(/pub fn update_tray_extras\([\s\S]*?\n    \}/)?.[0];
  assert.match(update, /entries: &\[TrayEntry\]/);
  assert.match(update, /self\.run_main\(/);
  assert.match(update, /\.set_menu\(Some\(/);
  assert.doesNotMatch(update, /TrayIconBuilder|on_menu_event|remove_tray_by_id/);
});

test("只读、首次接入、无变化、升级、保留本地修改与全部模块同步", t => {
  const { dest, kit, sync } = fixture(t);
  sync(0, "check", "theme");
  assert(!existsSync(dest));
  sync(0, "apply", "theme");
  assert.equal(readFileSync(join(dest, "LICENSE"), "utf8"), readFileSync(join(import.meta.dirname, "LICENSE"), "utf8"));
  assert.match(sync(0, "apply", "theme"), /current/);
  const theme = join(dest, "theme.css");
  writeFileSync(join(kit, "assets/theme.css"), "body {}");
  assert.match(sync(0, "apply", "theme"), /update/);
  assert.equal(readFileSync(theme, "utf8"), "body {}");
  writeFileSync(theme, "local");
  sync(2, "apply", "settings", "theme");
  assert.equal(readFileSync(theme, "utf8"), "local");
  assert(!existsSync(join(dest, "settings.ts")));
  rmSync(theme);
  sync(2, "apply", "theme");
  assert(!existsSync(theme));

  const all = sync(0, "check", "layout", "settings", "i18n", "panel", "window", "lifecycle", "shortcuts", "updater", "macos", "windows", "shell", "hotkey", "update", "update_verify");
  assert.match(all, /add layout\.css/);
  assert.match(all, /add shell\.rs/);
  assert.match(all, /add update\.rs/);
  assert.match(all, /add update_verify\.rs/);
});

test("发布模块与独立验签同步：严格检查区分待同步、缺失依赖、已同步和冲突", t => {
  const { dest, kit, sync } = fixture(t);
  const files = ["update_verify.rs", "release-meta.mjs", "release-verify.mjs", "release-android.mjs", "release-pack.mjs", "release-publish.mjs"];
  const modules = files.map(file => file.split(".")[0]);
  const strict = code => sync(code, "check", "--tracked", "--require-current");
  const pending = sync(3, "check", ...modules, "--require-current");
  assert(!existsSync(dest));
  sync(0, "apply", ...modules);
  const current = strict(0);
  for (const file of files) {
    assert(pending.includes("add " + file));
    assert(current.includes("current " + file));
    assert.deepEqual(readFileSync(join(dest, file)), readFileSync(join(kit, "assets", file)));
  }

  // 缺失传递依赖时 --require-current 必须提示 missing-dep 并返回 3。
  const depFix = fixture(t);
  depFix.sync(0, "apply", "window", "lifecycle", "updater", "windows", "update");
  const missingOut = depFix.sync(3, "check", "--tracked", "--require-current");
  assert.match(missingOut, /missing-dep update_verify\.rs required-by update\.rs/);
  depFix.sync(0, "apply", "update_verify");
  depFix.sync(0, "check", "--tracked", "--require-current");

  // 模拟旧记录未登记自动附带的 LICENSE。
  const record = join(dest, ".tauri-kit.json");
  const saved = JSON.parse(readFileSync(record));
  delete saved.LICENSE;
  writeFileSync(record, JSON.stringify(saved));
  assert.match(strict(3), /adopt LICENSE/);
  rmSync(join(dest, "LICENSE"));
  assert.match(strict(3), /add LICENSE/);
  sync(0, "apply", "--tracked");
  writeFileSync(join(kit, "assets/release-meta.mjs"), "// updated");
  assert.match(sync(0, "check", "--tracked"), /update release-meta\.mjs/);
  assert.match(strict(3), /update release-meta\.mjs/);
  writeFileSync(join(dest, "update_verify.rs"), "// local");
  assert.match(strict(2), /conflict update_verify\.rs/);
});

test("按同步记录升级，不引入未选模块，任一冲突阻止整批写入", t => {
  const { dest, kit, sync } = fixture(t);
  sync(1, "apply", "--tracked");
  assert(!existsSync(dest));
  sync(0, "apply", "theme", "settings");
  const theme = join(dest, "theme.css");
  const settings = join(dest, "settings.ts");
  const original = readFileSync(settings);
  writeFileSync(join(kit, "assets/theme.css"), "body {}");
  assert.match(sync(0, "check", "--tracked"), /update theme\.css/);
  writeFileSync(settings, "local");
  assert.match(sync(2, "apply", "--tracked"), /conflict settings\.ts/);
  assert.notEqual(readFileSync(theme, "utf8"), "body {}");
  assert.equal(readFileSync(settings, "utf8"), "local");
  writeFileSync(settings, original);
  sync(0, "apply", "--tracked");
  assert.equal(readFileSync(theme, "utf8"), "body {}");
  assert(!existsSync(join(dest, "panel.ts")));
  assert.doesNotMatch(sync(0, "check", "--tracked"), /add|update|conflict|adopt/);
});

test("拒绝未知模块、符号链接和损坏记录", t => {
  const { dest, kit, sync } = fixture(t);
  sync(1, "apply", "theme", "../unknown");
  assert(!existsSync(dest));
  symlinkSync(kit, dest, "junction");
  sync(1, "apply", "theme");
  rmSync(dest);
  sync(0, "apply", "settings");
  writeFileSync(join(dest, ".tauri-kit.json"), "broken");
  sync(1, "apply", "theme");
  assert(!existsSync(join(dest, "theme.css")));
});

test("系统主题监听可清理，兼容旧版 WebView 和无 DOM 环境", async t => {
  const { dest, sync } = fixture(t);
  sync(0, "apply", "settings");
  const { watchSystemTheme } = await import(pathToFileURL(join(dest, "settings.ts")));
  const previous = globalThis.matchMedia;
  t.after(() => { globalThis.matchMedia = previous; });
  globalThis.matchMedia = undefined;
  watchSystemTheme(() => assert.fail())();
  for (const legacy of [false, true]) {
    const media = new EventTarget();
    globalThis.matchMedia = () => legacy ? {
      addListener: fn => media.addEventListener("change", fn),
      removeListener: fn => media.removeEventListener("change", fn),
    } : media;
    const themes = [];
    const stop = watchSystemTheme(mode => themes.push(mode));
    const change = matches => media.dispatchEvent(Object.assign(new Event("change"), { matches }));
    change(true);
    change(false);
    stop();
    change(true);
    assert.deepEqual(themes, ["dark", "light"]);
  }
});

test("可选分区缺失时，导航仍对齐原始位置，销毁后不再滚动", async t => {
  const { dest, sync } = fixture(t);
  sync(0, "apply", "panel");
  const { sections } = await import(pathToFileURL(join(dest, "panel.ts")));
  const { matchMedia, ResizeObserver, CSS } = globalThis;
  t.after(() => Object.assign(globalThis, { matchMedia, ResizeObserver, CSS }));
  const observed = new Set();
  globalThis.ResizeObserver = class {
    observe(element) { observed.add(element); }
    disconnect() { observed.clear(); }
  };
  globalThis.CSS = { escape: id => id };
  globalThis.matchMedia = () => ({ matches: false });
  const first = { getBoundingClientRect: () => ({ top: 20 }) };
  const last = { getBoundingClientRect: () => ({ top: 220 }) };
  const scrolls = [];
  const pane = Object.assign(new EventTarget(), {
    clientHeight: 100, scrollTop: 0, scrollHeight: 300,
    querySelector: id => ({ "#first": first, "#last": last })[id],
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo: opts => scrolls.push(opts.top),
  });
  let active;
  const links = ["first", "missing", "last"].map(section => Object.assign(new EventTarget(), {
    dataset: { section },
    setAttribute(key, value) { this[key] = value; },
    parentElement: { style: { setProperty: (_, value) => { active = value; } } },
  }));
  const stop = sections({ querySelector: () => pane, querySelectorAll: () => links });
  assert.deepEqual(observed, new Set([pane, first, last]));
  assert.equal(active, "0");
  links[1].dispatchEvent(new Event("click"));
  links[2].dispatchEvent(new Event("click"));
  pane.scrollTop = 200;
  pane.dispatchEvent(new Event("scroll"));
  assert.equal(active, "2");
  assert.deepEqual(links.map(link => link["aria-current"]), ["false", "false", "true"]);
  stop();
  links[0].dispatchEvent(new Event("click"));
  assert.deepEqual(scrolls, [200]);
  assert.equal(observed.size, 0);
});

test("Web 端偏好、国际化、快捷键录制与格式化", async t => {
  const { dest, sync } = fixture(t);
  sync(0, "apply", "settings", "i18n", "panel");
  const { preferences, resolveHeaderStyle } = await import(pathToFileURL(join(dest, "settings.ts")));
  const { translator, interpolate } = await import(pathToFileURL(join(dest, "i18n.ts")));
  const { keyboardEventToShortcut, formatShortcutParts, formatShortcutReadable, formatBytes, formatVersionTransition, formatUpdateProgress, formatUpdateTrustLine, createAutoInstallTracker, bindDialogBackdropClose, describeUpdateTrigger, getUpdateTriggerClasses, applyUpdateTrigger, isActionableUpdateState, shouldAutoCloseUpdateModal, getUpdatePercent, shouldRecheckUpdate, hardenDesktop, startUpdateLifecycle } = await import(pathToFileURL(join(dest, "panel.ts")));

  const p = preferences({ theme: "bad", scale: 999, favorite: 42 }, ["en"]);
  assert.deepEqual(p, { theme: "system", language: "system", scale: 999, favorite: 42 });
  assert.deepEqual(preferences(null, ["en"]), { theme: "system", language: "system" });
  assert.deepEqual(preferences([], ["en"]), { theme: "system", language: "system" });
  assert.equal(resolveHeaderStyle("compact"), "compact");
  assert.equal(resolveHeaderStyle("other"), "standard");
  assert.equal(resolveHeaderStyle(undefined), "standard");
  assert.equal(resolveHeaderStyle(undefined, "compact"), "compact");
  assert.equal(resolveHeaderStyle("standard", "compact"), "standard");
  const tr = translator({ en: { save: "Save", cancel: "Cancel" }, "zh-CN": { save: "保存" } }, p.language, ["zh-Hans"], "en");
  assert.deepEqual(["save", "cancel", "x"].map(tr), ["保存", "Cancel", "x"]);
  const trUnder = translator({ en: { save: "Save" }, "zh-CN": { save: "保存" } }, "system", ["zh_CN"], "en");
  assert.equal(trUnder("save"), "保存");
  const trHant = translator({ en: { save: "Save" }, "zh-CN": { save: "保存" } }, "system", ["zh-TW"], "en");
  assert.equal(trHant("save"), "Save");
  assert.equal(interpolate("v{ver} ({n})", { ver: "1.2.0", n: 3 }), "v1.2.0 (3)");

  // Single key, Shift combo, Numpad, modifier-only preview, and Esc cancellation
  assert.deepEqual(
    keyboardEventToShortcut({ code: "KeyJ", key: "j", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, true),
    { shortcut: "J" },
  );
  assert.deepEqual(
    keyboardEventToShortcut({ code: "KeyJ", key: "J", ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }, true),
    { shortcut: "Shift+J" },
  );
  assert.deepEqual(
    keyboardEventToShortcut({ code: "Numpad4", key: "4", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, false),
    { shortcut: "Ctrl+Numpad4" },
  );
  assert.deepEqual(
    keyboardEventToShortcut({ code: "Escape", key: "Escape", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, true),
    { shortcut: null, cancelled: true },
  );
  assert.equal(
    keyboardEventToShortcut({ code: "Escape", key: "Escape", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, true).errorCode,
    "escape",
  );
  assert.match(
    keyboardEventToShortcut({ code: "ControlLeft", key: "Control", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }, true).preview,
    /⌃.*⌥/,
  );

  assert.deepEqual(formatShortcutParts("Ctrl+Alt+K", true), ["⌃", "⌥", "K"]);
  assert.deepEqual(formatShortcutParts("CommandOrControl+Shift+Numpad4", false), ["Ctrl", "Shift", "Num4"]);
  assert.deepEqual(formatShortcutParts("Ctrl+NumpadAdd", false), ["Ctrl", "Num+"]);
  assert.deepEqual(formatShortcutParts("Super+Home", true), ["⌘", "↖"]);
  assert.deepEqual(
    keyboardEventToShortcut({ code: "NumpadAdd", key: "+", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, false),
    { shortcut: "Ctrl+NumpadAdd" },
  );
  assert.equal(formatShortcutReadable("Super+K", true), "⌘ K");
  assert.equal(formatShortcutReadable("Super+K", false), "Win + K");
  assert.equal(formatBytes(1536), "2 KB");
  assert.equal(formatBytes(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(formatVersionTransition("0.1.0", "0.2.0"), "v0.1.0 → v0.2.0");
  assert.equal(formatVersionTransition("v0.2.0", "0.2.0"), "v0.2.0");
  assert.equal(formatVersionTransition(null, "v1.0.0"), "v1.0.0");

  let closedCount = 0;
  let allowClose = false;
  const fakeDialog = Object.assign(new EventTarget(), { close() { closedCount += 1; } });
  const stopDialog = bindDialogBackdropClose(fakeDialog, () => allowClose);
  const cancelBlocked = new Event("cancel", { cancelable: true });
  fakeDialog.dispatchEvent(cancelBlocked);
  assert.equal(cancelBlocked.defaultPrevented, true);
  fakeDialog.dispatchEvent(new Event("click"));
  assert.equal(closedCount, 0);
  allowClose = true;
  const cancelAllowed = new Event("cancel", { cancelable: true });
  fakeDialog.dispatchEvent(cancelAllowed);
  assert.equal(cancelAllowed.defaultPrevented, false);
  fakeDialog.dispatchEvent(new Event("click"));
  assert.equal(closedCount, 1);
  stopDialog();

  assert.equal(isActionableUpdateState({ status: "available" }), true);
  assert.equal(isActionableUpdateState({ status: "error", stage: "check" }), false);
  assert.equal(isActionableUpdateState({ status: "error", stage: "download" }), true);
  assert.equal(shouldAutoCloseUpdateModal(null), true);
  assert.equal(shouldAutoCloseUpdateModal({ status: "idle" }), true);
  assert.equal(shouldAutoCloseUpdateModal({ status: "up_to_date" }), true);
  assert.equal(shouldAutoCloseUpdateModal({ status: "available" }), false);
  assert.equal(shouldAutoCloseUpdateModal({ status: "error", stage: "check" }), false);
  assert.equal(getUpdatePercent({ status: "downloading", downloaded: 50, total: 200 }), 25);
  assert.equal(getUpdatePercent({ status: "paused", downloadedBytes: 1, totalBytes: 4 }), 25);
  assert.equal(getUpdatePercent({ status: "ready" }), 100);
  assert.equal(getUpdatePercent({ status: "downloading", downloaded: 10, total: null }), null);

  assert.deepEqual(describeUpdateTrigger({ status: "up_to_date" }), {
    visible: false, tone: "idle", percent: null, showRing: false,
    ringDasharray: "64.403", ringOffset: 64.403, spinning: false, showDot: false,
  });
  assert.deepEqual(describeUpdateTrigger({ status: "available" }), {
    visible: true, tone: "available", percent: null, showRing: false,
    ringDasharray: "64.403", ringOffset: 64.403, spinning: false, showDot: true,
  });
  const dlHalf = describeUpdateTrigger({ status: "downloading", downloaded: 50, total: 100 });
  assert.equal(dlHalf.showRing, true);
  assert.equal(dlHalf.spinning, false);
  assert.equal(dlHalf.showDot, false);
  assert.equal(dlHalf.percent, 50);
  assert.ok(Math.abs(dlHalf.ringOffset - 32.2015) < 1e-3);
  const dlIndet = describeUpdateTrigger({ status: "downloading", downloaded: 50, total: null });
  assert.equal(dlIndet.showRing, true);
  assert.equal(dlIndet.spinning, true);
  assert.equal(dlIndet.ringDasharray, "20 44.403");
  const pausedNoTotal = describeUpdateTrigger({ status: "paused", downloaded: 10, total: null });
  assert.equal(pausedNoTotal.showRing, false);
  assert.equal(pausedNoTotal.showDot, true);
  const readyTrig = describeUpdateTrigger({ status: "ready" });
  assert.equal(readyTrig.showRing, true);
  assert.equal(readyTrig.ringOffset, 0);
  assert.equal(readyTrig.showDot, false);
  const instTrig = describeUpdateTrigger({ status: "installing" });
  assert.equal(instTrig.showRing, true);
  assert.equal(instTrig.spinning, true);
  assert.equal(instTrig.ringDasharray, "20 44.403");
  const errTrig = describeUpdateTrigger({ status: "error", stage: "download" });
  assert.equal(errTrig.tone, "error");
  assert.equal(errTrig.showDot, true);
  assert.equal(errTrig.showRing, false);
  assert.equal(describeUpdateTrigger({ status: "error", stage: "check" }).visible, false);

  assert.deepEqual(getUpdateTriggerClasses(describeUpdateTrigger({ status: "idle" })), []);
  assert.deepEqual(getUpdateTriggerClasses(describeUpdateTrigger({ status: "available" })), ["is-available"]);
  assert.deepEqual(getUpdateTriggerClasses(dlHalf), ["is-downloading", "has-ring"]);
  assert.deepEqual(getUpdateTriggerClasses(dlIndet), ["is-downloading", "is-indeterminate", "has-ring"]);
  assert.deepEqual(getUpdateTriggerClasses(pausedNoTotal), ["is-paused"]);
  assert.deepEqual(getUpdateTriggerClasses(readyTrig), ["is-ready", "has-ring"]);
  assert.deepEqual(getUpdateTriggerClasses(instTrig), ["is-installing", "has-ring"]);
  assert.deepEqual(getUpdateTriggerClasses(errTrig), ["is-error"]);

  const makeClassList = () => {
    const set = new Set();
    return {
      toggle(name, force) {
        if (force) set.add(name);
        else set.delete(name);
        return set.has(name);
      },
      values: () => [...set].sort(),
    };
  };
  const fakeBtn = { hidden: true, classList: makeClassList() };
  const ringAttrs = new Map([["hidden", ""]]);
  const fakeRing = {
    toggleAttribute(name, force) {
      if (force) ringAttrs.set(name, "");
      else ringAttrs.delete(name);
      return force;
    },
  };
  const fillAttrs = new Map();
  const fakeFill = {
    style: { strokeDashoffset: "99" },
    setAttribute(k, v) { fillAttrs.set(k, v); },
  };
  const fakeDot = { hidden: true };
  applyUpdateTrigger({ button: fakeBtn, ring: fakeRing, ringFill: fakeFill, dot: fakeDot }, { status: "downloading", downloaded: 25, total: 100 });
  assert.equal(fakeBtn.hidden, false);
  assert.deepEqual(fakeBtn.classList.values(), ["has-ring", "is-downloading"]);
  assert.equal(ringAttrs.has("hidden"), false, "SVG ring 应通过 toggleAttribute 移除 hidden");
  assert.equal(fakeFill.style.strokeDashoffset, "");
  assert.equal(fillAttrs.get("stroke-dasharray"), "64.403");
  assert.equal(fakeDot.hidden, true);
  applyUpdateTrigger({ button: fakeBtn, ring: fakeRing, ringFill: fakeFill, dot: fakeDot }, { status: "error", stage: "download" });
  assert.deepEqual(fakeBtn.classList.values(), ["is-error"]);
  assert.equal(ringAttrs.has("hidden"), true);
  assert.equal(fakeDot.hidden, false);

  assert.deepEqual(formatUpdateProgress({ status: "downloading", downloaded: 1024 * 1024, total: 2 * 1024 * 1024, speed_bps: 512 * 1024 }), {
    percent: 50, transferred: "1.0 MB / 2.0 MB", speed: "512 KB/s", detail: "50% · 1.0 MB / 2.0 MB · 512 KB/s",
  });
  assert.deepEqual(formatUpdateProgress({ status: "paused", downloaded: 2048, total: 4096, speed_bps: 1000 }), {
    percent: 50, transferred: "2 KB / 4 KB", speed: "", detail: "50% · 2 KB / 4 KB",
  });
  assert.equal(shouldRecheckUpdate(0, 1000, 500), true);
  assert.equal(shouldRecheckUpdate(800, 1000, 500), false);
  assert.equal(shouldRecheckUpdate(500, 1000, 500), true);
  assert.equal(formatUpdateTrustLine({ license: "MIT", minisign: "required", locale: "zh-CN" }), "MIT 开源 · SHA-256 · Minisign 验签");
  assert.equal(formatUpdateTrustLine({ license: "MIT", minisign: "optional", locale: "en" }), "MIT open source · SHA-256 · Optional Minisign");
  const auto = createAutoInstallTracker();
  assert.equal(auto.shouldTriggerInstall({ status: "ready" }), false);
  auto.arm();
  assert.equal(auto.shouldTriggerInstall({ status: "downloading" }), false);
  assert.equal(auto.isArmed(), true);
  assert.equal(auto.shouldTriggerInstall({ status: "ready" }), true);
  assert.equal(auto.shouldTriggerInstall({ status: "ready" }), false);
  auto.arm();
  assert.equal(auto.shouldTriggerInstall({ status: "paused" }), false);
  assert.equal(auto.isArmed(), false);
  assert.equal(auto.shouldTriggerInstall({ status: "ready" }), false);
  assert.equal(typeof hardenDesktop(), "function");

  // Mock DOM globals to test hardenDesktop({ allow }) and startUpdateLifecycle
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  try {
    const winListeners = new Map();
    const docListeners = new Map();
    const addTo = map => (type, fn) => {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    };
    const removeFrom = map => (type, fn) => map.get(type)?.delete(fn);
    globalThis.window = {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      addEventListener: (type, fn, opts) => {
        addTo(winListeners)(type, fn);
        opts?.signal?.addEventListener("abort", () => removeFrom(winListeners)(type, fn));
      },
      removeEventListener: removeFrom(winListeners),
    };
    globalThis.document = {
      visibilityState: "visible",
      querySelector: () => null,
      addEventListener: (type, fn, opts) => {
        addTo(docListeners)(type, fn);
        opts?.signal?.addEventListener("abort", () => removeFrom(docListeners)(type, fn));
      },
      removeEventListener: removeFrom(docListeners),
    };

    const stopHarden = hardenDesktop({ allow: e => e.ctrlKey && e.key.toLowerCase() === "f" });
    const dispatchKey = (props) => {
      let prevented = !!props.defaultPrevented;
      const ev = { ...props, defaultPrevented: prevented, preventDefault() { prevented = true; } };
      for (const fn of winListeners.get("keydown") ?? []) fn(ev);
      return prevented;
    };
    assert.equal(dispatchKey({ key: "r", ctrlKey: true, metaKey: false, altKey: false, isComposing: false }), true);
    assert.equal(dispatchKey({ key: "f", ctrlKey: true, metaKey: false, altKey: false, isComposing: false }), false);
    assert.equal(dispatchKey({ key: "r", ctrlKey: true, metaKey: false, altKey: false, isComposing: true }), false);
    stopHarden();
    assert.equal((winListeners.get("keydown")?.size ?? 0), 0);

    const seen = [];
    let checks = 0;
    let unsubCalled = false;
    const stopUpdates = startUpdateLifecycle({
      startupDelayMs: 5,
      periodicIntervalMs: 60_000,
      getState: async () => ({ status: "idle" }),
      check: async () => { checks += 1; return { status: "up_to_date" }; },
      subscribe: () => () => { unsubCalled = true; },
      onState: s => seen.push(s.status),
    });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(checks, 1);
    assert.deepEqual(seen, ["up_to_date"]);
    stopUpdates();
    assert.equal(unsubCalled, true);
    assert.equal((docListeners.get("visibilitychange")?.size ?? 0), 0);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("独立 Rust 项目验证窗口、启动、快捷键解析与更新策略", t => {
  const { root, dest, sync } = fixture(t);
  sync(0, "apply", "window", "lifecycle", "shortcuts", "updater");
  writeFileSync(join(dest, "main.rs"), `
    mod window; mod lifecycle; mod shortcuts; mod updater;
    use lifecycle::{close, Close, show_on_launch, is_valid_installed_exe, launch_agent_plist, SingleInstance};
    use shortcuts::{register, normalize, normalize_optional, hard_system_conflict, static_system_conflict, Failure::*};
    use std::path::Path;
    use window::{Bounds, Rect, compute_restore};
    fn main() {
      let work = Rect { x: -800, y: 30, width: 800, height: 600 };
      let saved = Rect { x: 1200, y: 800, width: 900, height: 5 };
      assert_eq!(window::restore(saved, work, (300, 400)), Rect { x: -800, y: 230, width: 800, height: 400 });
      assert!(window::intersects_any(Rect { x: -100, y: 30, width: 300, height: 300 }, &[work]));
      assert!(!window::intersects_any(Rect { x: 500, y: 30, width: 300, height: 300 }, &[work]));
      assert!(window::is_default_size(861, 681, (860, 682)));
      assert_eq!(window::center_in_work((400, 300), work), Rect { x: -600, y: 180, width: 400, height: 300 });
      assert_eq!(
        compute_restore(Bounds { x: Some(-100), y: Some(30), width: 300, height: 300, maximized: true }, &[work], Some(work), (200, 200)),
        (Rect { x: -300, y: 30, width: 300, height: 300 }, true)
      );
      assert_eq!(
        compute_restore(Bounds { x: Some(2000), y: Some(2000), width: 400, height: 300, maximized: false }, &[work], Some(work), (200, 200)),
        (Rect { x: -600, y: 180, width: 400, height: 300 }, false)
      );

      assert_eq!(close(false, true, true), Close::ExitUi);
      assert_eq!(close(false, false, true), Close::DestroyWindow);
      assert_eq!(close(true, true, true), Close::Quit);
      assert!(!show_on_launch(true, true, false));
      assert!(show_on_launch(true, false, false));
      assert!(show_on_launch(false, true, false));
      assert!(show_on_launch(false, false, false));
      assert!(show_on_launch(true, true, true));
      let mut saved_login = false;
      assert!(lifecycle::set_login(&mut saved_login, true, |_| Err("denied")).is_err());
      assert!(!saved_login);
      assert_eq!(lifecycle::set_login(&mut saved_login, true, |_| Ok::<_, ()>(false)), Ok(false));
      assert!(!saved_login);
      assert_eq!(lifecycle::set_login(&mut saved_login, true, Ok::<_, ()>), Ok(true));
      assert!(saved_login);
      assert!(!is_valid_installed_exe(Path::new("/repo/target/debug/app")));
      assert!(is_valid_installed_exe(Path::new("/Applications/Demo.app/Contents/MacOS/demo")));
      #[cfg(target_os = "macos")]
      assert!(!is_valid_installed_exe(Path::new("/Applications/demo")));
      let plist = launch_agent_plist("io.test.app", "/Applications/A&B.app/Contents/MacOS/app", &["--autostart"]);
      assert!(plist.contains("A&amp;B.app"));

      assert_eq!(normalize("j", true), Ok("J".into()));
      assert_eq!(normalize("Shift+KeyJ", true), Ok("Shift+J".into()));
      assert_eq!(normalize("CommandOrControl+Alt+K", true), Ok("Alt+Super+K".into()));
      assert_eq!(normalize("CommandOrControl+Alt+K", false), Ok("Ctrl+Alt+K".into()));
      assert_eq!(normalize("F19", true), Ok("F19".into()));
      assert_eq!(normalize("NumpadAdd", false), Ok("NumpadAdd".into()));
      assert_eq!(normalize("Ctrl+PrintScreen", false), Ok("Ctrl+PrintScreen".into()));
      assert_eq!(normalize("Esc", true), Err("escape_reserved"));
      assert_eq!(normalize_optional("   ", true), Ok(None));
      assert!(hard_system_conflict("Super+Q", true).is_some());
      assert!(hard_system_conflict("Super+Space", true).is_none());
      assert!(static_system_conflict("Super+Q", true).is_some());
      assert!(static_system_conflict("Super+Space", true).is_some());
      assert!(static_system_conflict("Shift+Super+4", true).is_some());
      assert!(static_system_conflict("Alt+Tab", false).is_some());
      assert!(static_system_conflict("Alt+F4", false).is_some());
      assert_eq!(register("F8", None, &["F9"], |k| if k == "F8" { Err(Conflict) } else { Ok(()) }), Ok("F9"));
      assert_eq!(register("F8", Some("F9"), &[], |_| Err(Conflict)), Err(Conflict));
      assert_eq!(register("F8", None, &["F9"], |_| Err(Unavailable)), Err(Unavailable));

      assert!(updater::candidate([1, 9, 0], [1, 10, 0], false, true));
      assert!(!updater::candidate([1, 9, 0], [2, 0, 0], true, true));
      assert_eq!(updater::parse_semver("v1.2.3-beta.1"), Some(([1, 2, 3], true)));
      assert_eq!(updater::parse_semver_triplet("v1.2.3"), Some([1, 2, 3]));
      assert_eq!(updater::parse_semver("v1.2.3+build.1"), Some(([1, 2, 3], false)));
      assert_eq!(updater::parse_semver("V1.2.3-rc.1+build.01"), Some(([1, 2, 3], true)));
      for invalid in ["v1.2.3-", "v1.2.3+", "v1.2.3+build+meta", "1.2.3+build..1",
                      "1.2.3-rc.01", "1.2.3-rc 2", "1.02.3", "vv1.2.3"] {
          assert_eq!(updater::parse_semver(invalid), None, "{invalid}");
      }
      let hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      assert_eq!(updater::parse_sha256_sums(&format!("{hash} *Demo_1.2.0_aarch64.dmg\\n"), "Demo_1.2.0_aarch64.dmg").as_deref(), Some(hash));
      assert!(updater::is_allowed_github_url("https://release-assets.githubusercontent.com/a/b"));
      assert!(!updater::is_allowed_github_url("https://evil.example.com/a/b"));
      assert_eq!(updater::arch_match_score("App_1.0.0_x86_64.dmg", "x86_64"), Some(3));
      assert_eq!(updater::arch_match_score("App_1.0.0_x86_64.dmg", "aarch64"), None);
      assert_eq!(updater::arch_match_score("App_1.0.0_x86.exe", "x86_64"), None);
      assert_eq!(updater::clean_release_notes("## What's Changed\\nHi\\n<!-- hidden -->\\nCo-Authored-By: Bot <b@x.y>\\n## New Contributors\\n* @someone\\n\\n## Bug Fixes\\n- Fixed crash\\n\x60\x60\x60md\\n<!-- keep -->\\n### Downloads\\n- inside fence\\n\x60\x60\x60\\n### Downloads\\n- macOS\\n**Full Changelog**: x\\n"), "Hi\\n\\n## Bug Fixes\\n- Fixed crash\\n\x60\x60\x60md\\n<!-- keep -->\\n### Downloads\\n- inside fence\\n\x60\x60\x60");
      assert!(updater::is_unsigned_asset_name("App_1.0.0_aarch64-unsigned.dmg"));
      assert!(!updater::is_unsigned_asset_name("App_1.0.0_aarch64.dmg"));
      assert_eq!(
        updater::merge_release_notes(&[("v0.3.0".into(), "- Two\\n- Shared".into()), ("v0.2.0".into(), "- One\\n- Shared".into())]),
        "### v0.3.0\\n- Two\\n- Shared\\n\\n### v0.2.0\\n- One"
      );
      assert_eq!(
        updater::extract_notes_from_release_html(r#"<script>const x = "markdown-body";</script><!-- markdown-body --><div class='markdown-body'><h3>Notes</h3><ul><li>Fast <code>sync</code></li><li>Clean &amp;lt;UI&amp;gt; &#65;</li></ul></div>"#),
        "### Notes\\n- Fast \x60sync\x60\\n- Clean &lt;UI&gt; A"
      );
      assert_eq!(updater::install(b"bad", |_| Err("invalid"), |_| panic!()), Err("invalid"));
      assert_eq!(updater::install(b"ok", |_| Ok(()), |_| Err("failed")), Err("failed"));

      let port_file = Path::new(${JSON.stringify(join(dest, "inst.port"))});
      let listener = lifecycle::acquire_single_instance(port_file, "test-magic").expect("bind listener");
      let (tx, rx) = std::sync::mpsc::channel();
      lifecycle::spawn_focus_loop(listener, "test-magic", move || { let _ = tx.send(()); });
      assert!(lifecycle::acquire_single_instance(port_file, "test-magic").is_none());
      rx.recv_timeout(std::time::Duration::from_secs(2)).expect("focus ack received");

      let port_file2 = Path::new(${JSON.stringify(join(dest, "inst2.port"))});
      let si = SingleInstance::acquire(port_file2, "test-early").expect("acquire single instance");
      assert!(SingleInstance::acquire(port_file2, "test-early").is_none());
      let count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
      let count_cb = std::sync::Arc::clone(&count);
      let (tx2, rx2) = std::sync::mpsc::channel();
      si.attach_focus(move || {
        count_cb.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = tx2.send(());
      });
      rx2.recv_timeout(std::time::Duration::from_secs(2)).expect("early pending focus delivered");
      assert!(SingleInstance::acquire(port_file2, "test-early").is_none());
      rx2.recv_timeout(std::time::Duration::from_secs(2)).expect("live focus delivered");
      assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 2);
    }
  `);
  const bin24 = join(root, process.platform === "win32" ? "app24.exe" : "app24");
  const bin21 = join(root, process.platform === "win32" ? "app21.exe" : "app21");
  for (const [cmd, args] of [
    ["rustc", ["--edition=2024", join(dest, "main.rs"), "-o", bin24]],
    [bin24, []],
    ["rustc", ["--edition=2021", join(dest, "main.rs"), "-o", bin21]],
    [bin21, []],
  ]) {
    const result = spawnSync(cmd, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
});

test("基座深浅外观的基础色默认中性", () => {
  const theme = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/theme.css"), "utf8");
  assert.match(theme, /accent-color: var\(--kit-text\)/);
  assert.match(theme, /::selection\s*\{[^}]*var\(--kit-text\)/);
  for (const token of ["paper", "ink", "bg", "text", "card", "subtle", "soft", "track", "elevated", "border", "edge", "muted", "faint"]) {
    const declaration = theme.match(new RegExp(`--kit-${token}:[^;]+;`))?.[0];
    assert(declaration, `缺少 --kit-${token}`);
    for (const [hex, value] of declaration.toLowerCase().matchAll(/#([\da-f]{3,8})\b/g)) {
      const [r, g, b] = value.length <= 4 ? value : value.match(/../g);
      assert(r === g && g === b, `--kit-${token} 的 ${hex} 不是中性色`);
    }
  }
});

function makeKeypair(idByte = 0xab) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  const keyId = Buffer.alloc(8, idByte);
  const pubBin = Buffer.concat([Buffer.from("Ed"), keyId, rawPub]);
  const pubB64 = Buffer.from(`untrusted comment: minisign public key\n${pubBin.toString("base64")}\n`).toString("base64");
  const signFile = (bytes, fileName, version, { tamperComment = false } = {}) => {
    const prehash = createHash("blake2b512").update(bytes).digest();
    const sigBytes = sign(null, prehash, privateKey);
    const tcBody = `timestamp:1\tfile:${fileName}\tversion:${version}`;
    const signedTc = tamperComment ? `${tcBody}\textra:tampered` : tcBody;
    const globalSig = sign(null, Buffer.concat([sigBytes, Buffer.from(tcBody, "utf8")]), privateKey);
    const sigBin = Buffer.concat([Buffer.from("ED"), keyId, sigBytes]);
    return Buffer.from(
      `untrusted comment: signature from tauri secret key\n${sigBin.toString("base64")}\ntrusted comment: ${signedTc}\n${globalSig.toString("base64")}\n`
    ).toString("base64");
  };
  return { pubB64, signFile };
}

const version = "1.2.3", tag = "v1.2.3", repo = "Example/App";
const exe = "demo-app_1.2.3_windows-x64-setup.exe";
const msi = "demo-app_1.2.3_x64_en-US.msi";
const mac = "demo-app_1.2.3_macos-arm64-unsigned.app.tar.gz";
const dmg = "demo-app_1.2.3_macos-arm64-unsigned.dmg";
const desktop = [exe, msi, mac, dmg];
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function releaseFixture(t) {
  const { root, dest: dir, kit } = fixture(t);
  mkdirSync(dir);
  const config = JSON.parse(readFileSync(join(kit, "templates/release.config.json")));
  const { pubB64, signFile } = makeKeypair();
  const options = { config, dir, rootDir: root, version, tag, repo, pubkey: pubB64, pubDate: "2026-01-01T00:00:00Z" };
  const path = name => join(dir, name);
  const read = name => readFileSync(path(name), "utf8");
  const write = names => {
    for (const name of names) writeFileSync(path(name), name);
  };
  const signAll = names => {
    assert.deepEqual(planSign(options), [...names].sort());
    for (const name of names)
      writeFileSync(path(name + ".sig"), signFile(readFileSync(path(name)), name, version) + "\n");
  };
  const checkSums = names => assert.deepEqual(read("SHA256SUMS.txt").trimEnd().split("\n"),
    [...names].sort().map(name => sha256(name) + "  " + name));
  const cli = (status, ...args) => {
    writeFileSync(join(root, "release.config.json"), JSON.stringify(config));
    const run = spawnSync(process.execPath, [join(kit, "assets/release-pack.mjs"),
      "--config", "release.config.json", "--dir", dir, "--version", version, "--tag", tag,
      "--repo", repo, "--pubkey-env", "UPDATE_PUBKEY", ...args],
    { cwd: root, encoding: "utf8", env: { ...process.env, UPDATE_PUBKEY: pubB64 } });
    assert.equal(run.status, status, run.stderr);
    return status ? run.stderr : run.stdout;
  };
  return { options, config, path, read, write, signAll, signFile, checkSums, cli };
}

test("必签桌面：拒绝空包、旧版、未知附件、缺平台、绕过必签、混合 macOS 签名形态及不完整签名", async t => {
  const { options, config, path, write, signAll } = releaseFixture(t);
  assert.equal(config.minisign, "required");
  validateConfig(config);
  assert.throws(() => validateConfig({
    ...config,
    artifacts: config.artifacts.map((a, i) => i === 0 ? { ...a, minisign: false } : a),
  }), /Desktop artifact cannot disable minisign when minisign=required/);
  write(desktop);
  assert.throws(() => planSign({ ...options, skipSign: true }), /Signatures required/);
  await assert.rejects(packRelease({ ...options, pubkey: undefined }), /ENOENT.*update.key.pub/);
  await assert.rejects(packRelease({ ...options, pubkey: undefined, config: { ...config, pubkeyPath: undefined } }),
    /Missing Minisign public key/);
  await assert.rejects(packRelease(options), /Missing signature/);
  writeFileSync(path(dmg), "");
  await assert.rejects(packRelease(options), /empty release artifact/);
  rmSync(path(dmg));
  await assert.rejects(packRelease(options), /Missing required artifact/);
  write([dmg]);
  for (const [name, error] of [
    [exe.replace(version, "1.2.2"), /Unexpected release artifact/],
    ["unknown.zip", /Unexpected release artifact/],
    [mac.replace("-unsigned", ""), /Mixed flavors: macos/],
    ["orphan.dmg.sig", /Orphan signature/],
  ]) {
    write([name]);
    await assert.rejects(packRelease(options), error);
    rmSync(path(name));
  }
  signAll(desktop);
  rmSync(path(msi + ".sig"));
  await assert.rejects(packRelease(options), /Missing signature/);
  assert(!existsSync(path("latest.json")));
});

test("Minisign：仅接受 ED 预哈希格式，跨语言验证官方 CLI 样例并拒绝错误签名", async t => {
  const { options, path, write, signAll, signFile } = releaseFixture(t);
  // 与 update_verify.rs 使用完全一致的官方 Tauri CLI 生成样例，确保 JS 与 Rust 验签 100% 互通。
  const rustPubkey = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRBNEEwRjhENzVBMkY3MjUKUldRbDk2SjFqUTlLU3BmRkplNHpqT2VxM094b3Q2WVQ4VS9pRitKK3VTQ09VRzNDNUhSZ2lnbW4K";
  const rustSig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRbDk2SjFqUTlLU2w0L3RTcW1oYWZnWnRlV1V6c2xkN1JncGh6eUFGMS85YzRkcVdvMzRwbGFITm05VUxJVzgzUzlwK2U3aTlYT0Iwb3E1QmVRZjRwNmZ4UU10T2g1T3dvPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTk2NTA1CWZpbGU6VGF1cmlLaXRfMC4yLjBfYWFyY2g2NC5hcHAudGFyLmd6CXZlcnNpb246MC4yLjAKTlh5UGlGNkpRSzNMQXZtZHZmdUNJM05LdkxPUlRnZit5bUJ5VnFEYm8yWXVBeGRpWkMrRFljMmY0KzIxbUFRNHlJMnluMWlDQlROZDFMYndvbDlnQ2c9PQo=";
  const rustAsset = "TauriKit_0.2.0_aarch64.app.tar.gz";
  const rustPayload = Buffer.alloc(128 * 1024, "T");
  writeFileSync(path(rustAsset), rustPayload);
  const cross = await verifyFileMinisign(path(rustAsset), rustSig, parseMinisignPubkey(rustPubkey), rustAsset, "v0.2.0");
  assert.equal(cross.size, rustPayload.length);
  assert.equal(cross.sha256, sha256(rustPayload));
  rmSync(path(rustAsset));

  // 拒绝旧式非预哈希 Ed 签名（与 Rust minisign-verify 流式验签保持严格一致）。
  const legacyEdPayload = Buffer.concat([Buffer.from("Ed"), Buffer.alloc(8, 1), Buffer.alloc(64, 2)]).toString("base64");
  const legacyEdSig = Buffer.from(`untrusted comment: sig\n${legacyEdPayload}\ntrusted comment: file:a\tversion:1.0.0\n${Buffer.alloc(64, 3).toString("base64")}\n`).toString("base64");
  assert.throws(() => parseMinisignSig(legacyEdSig), /Invalid Minisign signature/);

  write(desktop);
  signAll(desktop);
  const bytes = readFileSync(path(msi));
  for (const [sig, error] of [
    [makeKeypair(0xcd).signFile(bytes, msi, version), /Signature key mismatch/],
    [signFile(bytes, exe, version), /Signature file mismatch/],
    [signFile(bytes, msi, "1.2.2"), /Signature version mismatch/],
    [signFile(bytes, msi, version, { tamperComment: true }), /Trusted comment signature verification failed/],
  ]) {
    writeFileSync(path(msi + ".sig"), sig);
    await assert.rejects(packRelease(options), error);
  }
  const sig = signFile(bytes, msi, version);
  writeFileSync(path(msi + ".sig"), sig);
  assert.deepEqual(await verifyFileMinisign(path(msi), sig, parseMinisignPubkey(options.pubkey), msi, tag),
    { sha256: sha256(bytes), size: bytes.length });
  bytes[0] ^= 1;
  writeFileSync(path(msi), bytes);
  await assert.rejects(packRelease(options), /Signature verification failed/);
  assert(!existsSync(path("latest.json")));
});

test("必签桌面：四包五键、安装与溯源说明、固定发布时间下幂等重跑", async t => {
  const { options, read, write, signAll, checkSums } = releaseFixture(t);
  write(desktop);
  signAll(desktop);
  await packRelease({ ...options, signerWorkflow: "Hxgh/tauri-kit/.github/workflows/release-finalize.yml" });
  const manifest = JSON.parse(read("latest.json"));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.version, version);
  assert.equal(manifest.tag, tag);
  checkSums(desktop);
  assert.equal(Object.keys(manifest.platforms).length, 5);
  for (const [key, name] of [
    ["darwin-aarch64-unsigned", mac], ["darwin-aarch64-unsigned-dmg", dmg],
    ["windows-x86_64", exe], ["windows-x86_64-msi", msi],
  ]) {
    assert.deepEqual(manifest.platforms[key], {
      url: "https://github.com/Example/App/releases/download/v1.2.3/" + name,
      sha256: sha256(name), size: name.length, signature: read(name + ".sig").trim(),
    });
  }
  assert.deepEqual(manifest.platforms["windows-x86_64-nsis"], manifest.platforms["windows-x86_64"]);
  const notes = read("release-notes.md");
  for (const text of ["ad-hoc", "系统设置 → 隐私与安全性 → 仍要打开", "SmartScreen", "Obtainium",
    "gh attestation verify FILE --repo Example/App --signer-workflow Hxgh/tauri-kit/.github/workflows/release-finalize.yml",
    "gh release verify-asset v1.2.3 FILE --repo Example/App"])
    assert(notes.includes(text), text);
  const generated = ["SHA256SUMS.txt", "latest.json", "release-notes.md"];
  const before = generated.map(read);
  await packRelease({ ...options, signerWorkflow: "Hxgh/tauri-kit/.github/workflows/release-finalize.yml" });
  assert.deepEqual(generated.map(read), before);
});

test("双端桌面：macOS 完整 signed 组合只发布正式平台键", async t => {
  const { options, write, signAll, read, checkSums } = releaseFixture(t);
  const names = desktop.map(name => name.replace("-unsigned", ""));
  write(names);
  signAll(names);
  await packRelease(options);
  checkSums(names);
  const { platforms } = JSON.parse(read("latest.json"));
  assert.deepEqual(Object.keys(platforms).filter(key => key.startsWith("darwin-")).sort(),
    ["darwin-aarch64", "darwin-aarch64-dmg"]);
  assert.equal(platforms["darwin-aarch64"].signature, read(names[2] + ".sig").trim());
  assert.equal(platforms["darwin-aarch64-dmg"].signature, read(names[3] + ".sig").trim());
});

test("可选签名 CLI：显式跳签仅输出摘要，强制验签或半套签名均不能降级", async t => {
  const { config, options, write, read, cli, signFile, path, checkSums } = releaseFixture(t);
  config.minisign = "optional";
  write(desktop);
  assert.deepEqual(cli(0, "--plan-sign").trim().split(/\r?\n/), [...desktop].sort());
  assert.equal(cli(0, "--plan-sign", "--skip-sign"), "");
  assert.match(cli(1, "--pack", "--require-signatures"), /Missing signature/);
  cli(0, "--pack");
  checkSums(desktop);
  const entries = Object.values(JSON.parse(read("latest.json")).platforms);
  assert.equal(entries.length, 5);
  for (const entry of entries) {
    assert(!("signature" in entry));
    assert.equal(entry.sha256, sha256(entry.url.split("/").at(-1)));
  }
  writeFileSync(path(mac + ".sig"), signFile(Buffer.from(mac), mac, version));
  await assert.rejects(packRelease(options), /Missing signature/);
});

test("三端：默认分离桌面 platforms 与顶层 android（兼容官方插件），可选旧键回填并拒绝缺元数据与 debug", async t => {
  const { config, options, write, signAll, read, checkSums } = releaseFixture(t);
  config.slug = "mobile-app";
  config.artifacts = config.artifacts.filter(spec => !spec.pattern.endsWith(".msi"));
  config.extraAssets = ["source.tar.gz", "LICENSE.txt", "NOTICE.txt"];
  const apk = "mobile-app_1.2.3_android-arm64.apk";
  const packages = [exe, mac, dmg].map(name => name.replace("demo-app", config.slug));
  const names = [...packages, apk, ...config.extraAssets];
  write(names);
  signAll(packages);
  // APK 存在但缺失 androidMeta 必须失败（fail-closed）。
  await assert.rejects(packRelease(options), /Missing verified Android metadata/);
  const androidMeta = { package_name: "org.example.app", version_code: 123, cert_sha256: "ab".repeat(32) };
  await packRelease({ ...options, androidMeta });
  checkSums(names);
  const manifest = JSON.parse(read("latest.json"));
  assert.equal(Object.keys(manifest.platforms).length, 4);
  assert(!("android-aarch64" in manifest.platforms), "默认不污染官方桌面 platforms");
  assert.deepEqual(manifest.android["android-aarch64"], {
    url: "https://github.com/Example/App/releases/download/v1.2.3/" + apk,
    size: apk.length, sha256: sha256(apk), ...androidMeta,
  });
  // 开启 legacyAndroidInPlatforms 时同时镜像旧平台键兼容已发老客户端。
  await packRelease({ ...options, config: { ...config, legacyAndroidInPlatforms: true }, androidMeta });
  const legacyManifest = JSON.parse(read("latest.json"));
  assert.deepEqual(legacyManifest.platforms["android-aarch64"], legacyManifest.android["android-aarch64"]);
  for (const invalid of [{ version_code: 0 }, { package_name: "bad" }, { cert_sha256: "ab" }])
    await assert.rejects(packRelease({ ...options, androidMeta: { ...androidMeta, ...invalid } }), /Invalid Android metadata/);
  for (const [pattern, key] of [["mobile-debug.apk", "android-aarch64"], ["mobile.apk", "android-aarch64-debug"]])
    assert.throws(() => validateConfig({ ...config, artifacts: [{ pattern, platformKeys: [key], minisign: false }] }),
      /Forbidden debug APK/);
  write(["mobile-debug.apk"]);
  await assert.rejects(packRelease({ ...options, androidMeta }), /Unexpected release artifact.*-debug\.apk/);
});

function buildSyntheticElf64(pAlign) {
  const buf = Buffer.alloc(128, 0);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]).copy(buf, 0);
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // little-endian
  buf.writeBigUInt64LE(64n, 32); // e_phoff
  buf.writeUInt16LE(56, 54); // e_phentsize
  buf.writeUInt16LE(1, 56); // e_phnum
  buf.writeUInt32LE(1, 64); // PT_LOAD
  buf.writeBigUInt64LE(BigInt(pAlign), 64 + 48); // p_align
  return buf;
}

function buildSyntheticApk({ soPath = "lib/arm64-v8a/libapp.so", method = 0, align16k = true, elfAlign = 16384 } = {}) {
  const nameBuf = Buffer.from(soPath, "utf8");
  const payload = buildSyntheticElf64(elfAlign);
  const baseHeaderLen = 30 + nameBuf.length;
  const extraLen = align16k ? (16384 - (baseHeaderLen % 16384)) % 16384 : 4;
  const local = Buffer.alloc(baseHeaderLen + extraLen, 0);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(extraLen, 28);
  nameBuf.copy(local, 30);

  const cdOffset = local.length + payload.length;
  const cd = Buffer.alloc(46 + nameBuf.length, 0);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(payload.length, 20);
  cd.writeUInt32LE(payload.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  nameBuf.copy(cd, 46);

  const eocd = Buffer.alloc(22, 0);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, payload, cd, eocd]);
}

test("Android APK 实测门禁：校验 16 KB ZIP/ELF 对齐、证书指纹、包名、versionCode 与非 debuggable", t => {
  const { root } = fixture(t);
  const okApk = join(root, "app_1.2.3_android-arm64.apk");
  writeFileSync(okApk, buildSyntheticApk());
  assert.deepEqual(inspectApk16kBuffer(readFileSync(okApk)).soChecked, ["lib/arm64-v8a/libapp.so"]);
  assert.throws(() => inspectApk16kBuffer(buildSyntheticApk({ method: 8 })), /uncompressed/);
  assert.throws(() => inspectApk16kBuffer(buildSyntheticApk({ align16k: false })), /not 16 KB aligned/);
  assert.throws(() => inspectApk16kBuffer(buildSyntheticApk({ elfAlign: 4096 })), /ELF64 PT_LOAD alignment 4096 < 16384/);

  assert.deepEqual(parseAapt2Badging("package: name='io.hxgh.app' versionCode='42' versionName='1.2.3'\n"), {
    package_name: "io.hxgh.app", version_code: 42,
  });
  assert.throws(() => parseAapt2Badging("package: name='io.hxgh.app' versionCode='42'\napplication-debuggable\n"), /Forbidden debuggable/);
  assert.throws(() => assertManifestNotDebuggable("A: android:debuggable(0x0101000f)=(type 0x12)0xffffffff"), /Forbidden debuggable/);
  const cert = "ab".repeat(32);
  assert.equal(parseApksignerCertSha256(`Signer #1 certificate SHA-256 digest: ${cert.toUpperCase()}\n`), cert);
  const spaced = cert.match(/../g).join(":").toUpperCase();
  assert.equal(parseApksignerCertSha256(`\u001b[32mSigner #1 certificate SHA-256 digest: ${spaced}\u001b[0m\r\n`), cert);
  assert.equal(parseApksignerCertSha256(`Signer #1 (release) certificate SHA-256 digest: ${cert.toUpperCase()}\n`), cert);
  assert.throws(
    () => parseApksignerCertSha256("Verifies\nDOES NOT PRINT DIGEST\n"),
    /Missing signing certificate SHA-256 in apksigner output \(Verifies \| DOES NOT PRINT DIGEST\)/,
  );
  assert.throws(
    () => parseApksignerCertSha256(`Signer #1 certificate SHA-256 digest: ${cert}\nSigner #2 certificate SHA-256 digest: ${"cd".repeat(32)}\n`),
    /multiple APK signers/,
  );

  const sdkDir = mkdtempSync(join(realpathSync(tmpdir()), "kit-sdk-"));
  t.after(() => rmSync(sdkDir, { recursive: true, force: true }));
  for (const ver of ["36.1.0", "37.0.0"]) {
    const dir = join(sdkDir, "build-tools", ver);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "apksigner"), "");
  }
  assert.equal(findAndroidTool("apksigner", { ANDROID_HOME: sdkDir }), join(sdkDir, "build-tools", "37.0.0", "apksigner"));
  assert.equal(findAndroidTool("apksigner", { ANDROID_HOME: sdkDir }, "36.1.0"), join(sdkDir, "build-tools", "36.1.0", "apksigner"));
  assert.equal(findAndroidTool("apksigner", { ANDROID_HOME: sdkDir, ANDROID_BUILD_TOOLS_VERSION: "36.1.0" }), join(sdkDir, "build-tools", "36.1.0", "apksigner"));
  assert.throws(() => findAndroidTool("apksigner", { ANDROID_HOME: sdkDir }, "../bad"), /Invalid Android build-tools version/);
  assert.throws(() => findAndroidTool("apksigner", { ANDROID_HOME: sdkDir }, "35.0.0"), /missing tool: apksigner/);

  const fakeExec = (tool, args) => {
    if (tool === "zipalign") return "";
    if (tool === "apksigner") return `Signer #1 certificate SHA-256 digest: ${cert}\n`;
    if (tool === "aapt2" && args[1] === "badging") return "package: name='io.hxgh.app' versionCode='42' versionName='1.2.3'\n";
    if (tool === "aapt2" && args[1] === "xmltree") return "E: application (line=10)\n";
    throw Error("unexpected tool " + tool);
  };
  assert.deepEqual(verifyAndroidApk({
    apkPath: okApk, expectedPackage: "io.hxgh.app", expectedCertSha256: cert,
    minVersionCode: 40, requireNativeLibs: true, exec: fakeExec,
  }), { package_name: "io.hxgh.app", version_code: 42, cert_sha256: cert, so_checked: 1 });
  assert.throws(() => verifyAndroidApk({ apkPath: okApk, expectedCertSha256: "cd".repeat(32), exec: fakeExec }), /certificate mismatch/);
  assert.throws(() => verifyAndroidApk({ apkPath: okApk, minVersionCode: 43, exec: fakeExec }), /below required minimum/);
});

test("单平台 macOS：保留旧 DMG 命名及平台键", async t => {
  const { config, options, write, signAll, read, checkSums } = releaseFixture(t);
  config.slug = "single-mac";
  const key = "darwin-aarch64-unsigned-dmg";
  config.artifacts = [{ pattern: "Single-{version}-arm64-unsigned.dmg", platformKeys: [key], minisign: true }];
  const name = "Single-1.2.3-arm64-unsigned.dmg";
  write([name]);
  signAll([name]);
  await packRelease(options);
  checkSums([name]);
  const { platforms } = JSON.parse(read("latest.json"));
  assert.deepEqual(Object.keys(platforms), [key]);
  assert.equal(platforms[key].signature, read(name + ".sig").trim());
  assert(platforms[key].url.endsWith("/" + name));
});

const sha = "a".repeat(40);
test("发布元数据：手动默认演练，推送 tag 核对 SHA、Cargo 多包、JSON 与 plist 版本", async t => {
  const { root } = fixture(t);
  const sources = [
    [{ type: "cargo_toml", path: "Cargo.toml", section: "package" }, '[package]\nversion = "1.2.3"'],
    [{ type: "cargo_toml", path: "workspace.toml", section: "workspace.package" },
      '[package]\nversion = "0.0.1"\n[workspace.package]\nversion = "1.2.3"'],
    [{ type: "cargo_lock", path: "Cargo.lock", packages: ["app", "core"] },
      'version = 4\n[[package]]\nname = "app"\nversion = "1.2.3"\n[[package]]\nname = "core"\nversion = "1.2.3"'],
    [{ type: "json", path: "app.json" }, JSON.stringify({ version })],
    [{ type: "plist", path: "Info.plist" }, "<key>CFBundleShortVersionString</key>\n<string>1.2.3</string>"],
  ];
  for (const [spec, data] of sources) {
    writeFileSync(join(root, spec.path), data);
    assert.equal(readVersionFromSource(root, spec), version);
  }
  const config = { slug: "demo-app", versionFiles: sources.map(([spec]) => spec) };
  const gitExec = args => {
    assert.deepEqual(args, ["rev-parse", "--verify", "refs/tags/v1.2.3^{commit}"]);
    return sha + "\n";
  };
  const options = { config, rootDir: root, gitExec, listPublishedTags: () => ["v1.2.2"],
    env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/" + tag, GITHUB_SHA: sha } };
  const dry = await resolveReleaseMeta({ ...options, env: { GITHUB_EVENT_NAME: "workflow_dispatch" } });
  assert.equal(dry.publish_release, false);
  assert.equal(dry.make_latest, false);
  await assert.rejects(verifyTag(tag, "b".repeat(40), gitExec), /does not point to GITHUB_SHA/);
  const pushed = await resolveReleaseMeta(options);
  assert.equal(pushed.publish_release, true);
  assert.equal(pushed.make_latest, true);
  assert.equal(pushed.version, version);

  // 预发布同样必须核对版本文件一致性（允许 core 或完整预发布版本，拒绝跨版本漂移）。
  const preGit = args => {
    assert(args[2].startsWith("refs/tags/v"));
    return sha + "\n";
  };
  const preOk = await resolveReleaseMeta({
    ...options, gitExec: preGit,
    env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v1.2.3-rc.1", GITHUB_SHA: sha },
  });
  assert.equal(preOk.publish_release, true);
  assert.equal(preOk.prerelease, true);
  assert.equal(preOk.make_latest, false);
  await assert.rejects(resolveReleaseMeta({
    ...options, gitExec: preGit,
    env: { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v9.9.9-rc.1", GITHUB_SHA: sha },
  }), /Version mismatch/);

  // 远端 tag 验证支持轻量与附注 tag，拒绝指向错误 commit。
  const tagObjSha = "c".repeat(40);
  await verifyRemoteTag(tag, sha, repo, args => {
    if (args[1].includes("/git/ref/tags/")) return JSON.stringify({ object: { type: "tag", sha: tagObjSha } });
    if (args[1].endsWith("/git/tags/" + tagObjSha)) return JSON.stringify({ object: { type: "commit", sha } });
    throw Error("unexpected " + args.join(" "));
  });
  await assert.rejects(verifyRemoteTag(tag, "b".repeat(40), repo, () =>
    JSON.stringify({ object: { type: "commit", sha } })), /Remote tag does not point to GITHUB_SHA/);

  for (const [spec, data] of sources) {
    const path = join(root, spec.path);
    writeFileSync(path, data.replace(version, "1.2.2"));
    await assert.rejects(resolveReleaseMeta(options), spec.type === "cargo_lock" ? /Cargo.lock version mismatch/ : /Version mismatch/);
    writeFileSync(path, data);
  }
});

test("latest 仅允许严格高于公开稳定版的新稳定版本", () => {
  const publishedTags = ["v1.9.9", "v2.0.0-beta.1", "v1.10.2"];
  for (const [version, expected] of [["1.11.0-rc.1", false], ["1.10.2", false], ["1.9.10", false], ["1.10.3", true]])
    assert.equal(computeMakeLatest({ version, publishedTags }), expected, version);
  assert.equal(computeMakeLatest({ version, prerelease: true }), false);
});

function publishFixture(t, { lookup = 404, releases = [], remoteSha = sha, changeAssets = assets => assets, corruptSums = false } = {}) {
  const { dest: dir } = fixture(t);
  mkdirSync(dir);
  writeFileSync(join(dir, exe), exe);
  writeFileSync(join(dir, "release-notes.md"), "notes");
  writeFileSync(join(dir, "SHA256SUMS.txt"), `${corruptSums ? "0".repeat(64) : sha256(exe)}  ${exe}\n`);
  writeFileSync(join(dir, "latest.json"), JSON.stringify({
    schema_version: 1, version, tag,
    platforms: { "windows-x86_64": { url: `https://github.com/${repo}/releases/download/${tag}/${exe}`, sha256: sha256(exe), size: Buffer.byteLength(exe) } },
  }));
  const names = ["SHA256SUMS.txt", exe, "latest.json"];
  const fileBytes = name => readFileSync(join(dir, name));
  const calls = [];
  const ghExec = args => {
    const [cmd, action] = args;
    if (cmd === "api" && action.startsWith("repos/Example/App/git/ref/tags/")) {
      calls.push("verify-remote-tag");
      return JSON.stringify({ object: { type: "commit", sha: remoteSha } });
    }
    calls.push(action);
    if (cmd === "api") {
      if (action === "--include") {
        assert.equal(args[2], "repos/Example/App/releases/tags/" + tag);
        if (lookup === 200) return "{}";
        if (lookup instanceof Error) throw lookup;
        throw Object.assign(Error("gh error"), { stdout: "HTTP/2 " + lookup + "\r\n" });
      }
      assert.deepEqual(args, ["api", "--paginate", "--slurp", "repos/Example/App/releases?per_page=100"]);
      return JSON.stringify([[], releases]);
    }
    assert.deepEqual(args.slice(0, 5), ["release", action, tag, "--repo", repo]);
    switch (action) {
      case "create":
        assert(args.includes("--draft") && args.includes("--verify-tag"));
        assert.equal(args[args.indexOf("--notes-file") + 1], join(dir, "release-notes.md"));
        break;
      case "upload":
        assert.deepEqual(args.slice(5), names.map(name => join(dir, name)));
        break;
      case "view":
        assert.deepEqual(args.slice(5), ["--json", "assets"]);
        return JSON.stringify({ assets: changeAssets(names.map(name => ({
          name, state: "uploaded", size: fileBytes(name).length, digest: "sha256:" + sha256(fileBytes(name)),
        }))) });
      case "edit":
        assert.deepEqual(args.slice(5), ["--draft=false", "--latest=true"]);
        break;
      default: assert.fail(args.join(" "));
    }
  };
  return { dir, calls, publish: () => publishRelease({ dir, tag, repo, sha, ghExec }) };
}

test("离线发布：远端 tag 核对、404 建草稿、上传校验 size+digest、二次核对远端 tag 后公开", async t => {
  const { publish, calls } = publishFixture(t, { releases: [
    { tag_name: "v1.2.2", draft: false, prerelease: false },
    { tag_name: "v2.0.0", draft: true, prerelease: false },
    { tag_name: "v3.0.0", draft: false, prerelease: true },
  ] });
  assert.equal((await publish()).make_latest, true);
  assert.deepEqual(calls, ["verify-remote-tag", "--include", "--paginate", "create", "upload", "view", "verify-remote-tag", "edit"]);
});

test("离线发布：权限或网络错误、远端 tag 漂移、已有正式版或隐藏草稿均不创建 Release", async t => {
  const badTag = publishFixture(t, { remoteSha: "d".repeat(40) });
  await assert.rejects(badTag.publish(), /Remote tag does not point to GITHUB_SHA/);
  assert.deepEqual(badTag.calls, ["verify-remote-tag"]);

  for (const [lookup, error] of [[403, /gh error/], [Error("network not found"), /network not found/], [200, /already exists/]]) {
    const { publish, calls } = publishFixture(t, { lookup });
    await assert.rejects(publish(), error);
    assert.deepEqual(calls, ["verify-remote-tag", "--include"]);
  }
  const { publish, calls } = publishFixture(t, { releases: [{ tag_name: tag, draft: true, prerelease: false }] });
  await assert.rejects(publish(), /draft already exists/);
  assert.deepEqual(calls, ["verify-remote-tag", "--include", "--paginate"]);
});

test("离线发布：debug APK、上传缺件、状态异常、size 或 digest 篡改均不公开", async t => {
  const debug = publishFixture(t);
  writeFileSync(join(debug.dir, "mobile-debug.apk"), "debug");
  await assert.rejects(debug.publish(), /Invalid release file/);
  assert.deepEqual(debug.calls, ["verify-remote-tag", "--include", "--paginate"]);
  for (const [changeAssets, errRe] of [
    [assets => assets.slice(1), /Uploaded asset count, state or names mismatch/],
    [assets => { assets[0].state = "starter"; return assets; }, /Uploaded asset count, state or names mismatch/],
    [assets => { assets[0].size = 0; return assets; }, /Uploaded asset size mismatch/],
    [assets => { assets[0].digest = "sha256:" + "0".repeat(64); return assets; }, /Uploaded asset digest mismatch/],
  ]) {
    const { publish, calls } = publishFixture(t, { changeAssets });
    await assert.rejects(publish(), errRe);
    assert.deepEqual(calls, ["verify-remote-tag", "--include", "--paginate", "create", "upload", "view"]);
  }
  assert.throws(() => verifyUploadedAssets(
    new Map([["a.exe", { size: 10, digest: "sha256:" + "a".repeat(64) }]]),
    [{ name: "a.exe", state: "uploaded", size: 10, digest: null }],
  ), /digest mismatch/);
});

test("全部公共 Rust 源码兼容 edition 2021 与 2024 格式解析", () => {
  const assetsDir = join(import.meta.dirname, ".agents/skills/tauri-kit/assets");
  const rsFiles = readdirSync(assetsDir).filter(f => f.endsWith(".rs")).sort().map(f => join(assetsDir, f));
  assert(rsFiles.length >= 9);
  for (const args of [
    ["--edition", "2024", "--check", "--config", "skip_children=true", ...rsFiles],
    ["--edition", "2021", "--check", "--config", "style_edition=2024,skip_children=true", ...rsFiles],
  ]) {
    const res = spawnSync("rustfmt", args, { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr + res.stdout);
  }
});

test("check-icon.mjs 校验 Windows 7 帧 ICO 二进制结构并拒绝畸形图标", () => {
  const icoPath = join(import.meta.dirname, "demo/icons/icon.ico");
  const frames = validateIcoFile(icoPath);
  assert.deepEqual(frames.map(f => f.size), EXPECTED_ICO_SIZES);
  assert(frames.every(f => f.bitDepth === 32));
  const cli = spawnSync(
    process.execPath,
    [join(import.meta.dirname, ".agents/skills/tauri-kit/scripts/check-icon.mjs"), icoPath],
    { encoding: "utf8" }
  );
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  assert.match(cli.stdout, /^OK /);

  const validBuf = readFileSync(icoPath);

  const badMagic = Buffer.from(validBuf);
  badMagic.writeUInt16LE(2, 2);
  assert.throws(() => inspectIcoBuffer(badMagic), /Invalid ICO header/);

  const wrongCount = Buffer.from(validBuf);
  wrongCount.writeUInt16LE(6, 4);
  assert.throws(() => inspectIcoBuffer(wrongCount), /Expected 7 ICO frames/);

  const swappedOrder = Buffer.from(validBuf);
  const entry0 = Buffer.from(swappedOrder.subarray(6, 22));
  swappedOrder.subarray(22, 38).copy(swappedOrder, 6);
  entry0.copy(swappedOrder, 22);
  assert.throws(() => inspectIcoBuffer(swappedOrder), /size mismatch/);

  const bad256 = Buffer.from(validBuf);
  bad256[6 + 6 * 16] = 128;
  assert.throws(() => inspectIcoBuffer(bad256), /size mismatch/);

  const badBpp = Buffer.from(validBuf);
  const firstOff = badBpp.readUInt32LE(6 + 12);
  badBpp.writeUInt16LE(24, firstOff + 14);
  assert.throws(() => inspectIcoBuffer(badBpp), /must be 32-bit/);

  const truncated = validBuf.subarray(0, validBuf.length - 10);
  assert.throws(() => inspectIcoBuffer(truncated), /out of bounds/);

  const trayPath = join(import.meta.dirname, "demo/icons/tray-template.png");
  const trayCli = spawnSync(
    process.execPath,
    [join(import.meta.dirname, ".agents/skills/tauri-kit/scripts/check-icon.mjs"), "--tray", trayPath],
    { encoding: "utf8" },
  );
  assert.equal(trayCli.status, 0, trayCli.stderr + trayCli.stdout);
  assert.throws(() => inspectTrayPng(readFileSync(join(import.meta.dirname, "demo/icons/icon.png"))), /36x36/);

  const paddedIcon = readFileSync(join(import.meta.dirname, "demo/icons/icon.png"));
  assert.throws(() => inspectOpaqueSquarePng(paddedIcon), /must be fully opaque square/);
  const winRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/windows.rs"), "utf8");
  for (const sym of ["taskbar_is_light", "tray_icon_size", "is_monochrome_black_rgba", "tint_tray_template", "watch_taskbar_theme"]) {
    assert(winRs.includes(`pub fn ${sym}`), sym);
  }
  for (const tok of ["Shell_TrayWnd", "GetDpiForWindow", "GetSystemMetricsForDpi", "Win32_UI_HiDpi"]) {
    const hay = tok === "Win32_UI_HiDpi" ? readFileSync(join(import.meta.dirname, "demo/Cargo.toml"), "utf8") : winRs;
    assert(hay.includes(tok), tok);
  }
  assert(!/\bextern\s+"system"\s*\{/.test(winRs.replace(/unsafe\s+extern\s+"system"/g, "unsafe_extern")), "windows.rs 不应含仅 2021 的裸 extern 块");
  assert(!winRs.includes('unsafe extern "system" {'), "windows.rs 不应含仅 2024 的 unsafe extern 块");
  const shellRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/shell.rs"), "utf8");
  assert(shellRs.includes("windows::is_monochrome_black_rgba") && shellRs.includes("windows::watch_taskbar_theme"));
});

test("隐私与本地规则边界：排除本地补充文件且公开源码不含本机路径", () => {
  const gitignore = readFileSync(join(import.meta.dirname, ".gitignore"), "utf8").split(/\r?\n/);
  assert(gitignore.includes("/AGENTS.local.md"), ".gitignore 必须排除 /AGENTS.local.md");
  const trackedLocal = spawnSync("git", ["ls-files", "--", "AGENTS.local.md"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  });
  if (trackedLocal.status === 0) {
    assert.equal(trackedLocal.stdout.trim(), "", "AGENTS.local.md 不得被 git 追踪");
  }

  const publicFiles = [
    "AGENTS.md",
    "README.md",
    ".agents/skills/tauri-kit/SKILL.md",
    "demo/build.sh",
    "demo/Cargo.toml",
    "demo/tauri.conf.json",
    "demo/tauri.windows.conf.json",
  ];
  for (const sub of [".github/workflows", ".agents/skills/tauri-kit/assets", ".agents/skills/tauri-kit/scripts", ".agents/skills/tauri-kit/templates", "demo/src", "demo/web"]) {
    const dir = join(import.meta.dirname, sub);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile()) publicFiles.push(join(sub, entry.name));
    }
  }
  const homePathRe = /(\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[A-Za-z0-9._-]+/;
  const privKeyRe = /-----BEGIN (RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/;
  for (const rel of publicFiles) {
    const text = readFileSync(join(import.meta.dirname, rel), "utf8");
    assert(!homePathRe.test(text), `公开文件 ${rel} 不得包含本机家目录路径`);
    assert(!privKeyRe.test(text), `公开文件 ${rel} 不得包含私钥材料`);
  }
});

test("示例权限、紧凑顶栏与无拟物化约束", () => {
  const conf = JSON.parse(readFileSync(join(import.meta.dirname, "demo/tauri.conf.json"), "utf8"));
  const perms = conf.app.security.capabilities.flatMap(c => c.permissions);
  assert(perms.includes("core:window:allow-start-dragging"));
  assert(perms.includes("core:window:allow-is-fullscreen"));
  assert(perms.includes("core:window:allow-set-theme"));

  const themeCss = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/theme.css"), "utf8");
  assert(themeCss.includes("--kit-tb-size: 28px") && themeCss.includes("--kit-title-height: 40px"));

  const css = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/layout.css"), "utf8");
  assert(css.includes(":not(.kit-update-ring)"));
  assert(css.includes(".kit-icon-btn.ghost"));
  assert(css.includes('[aria-pressed="true"]'));
  assert(css.includes("transform 100ms var(--kit-ease)"));
  assert(css.includes(':root[data-header="compact"] .kit-bar-sep { height: 14px; }'));
  assert(css.includes(':root[data-header="compact"] .kit-win-controls::before { height: 14px; }'));
  assert(css.includes(':root[data-header="compact"] .kit-brand { gap: 6px; }'));
  assert(css.includes(':root[data-header="compact"] .kit-brand strong { font-size: 13px; font-weight: 600; }'));
  assert(css.includes(":not(.solid)"));
  assert(css.includes("user-select: none"));
  assert(!/gradient\(|backdrop-filter|inset\s+\d|box-shadow/i.test(css));
  assert(css.includes("@keyframes kit-ring-spin") && css.includes(".kit-update-btn.is-installing"));
  assert(css.includes(".kit-bar svg.kit-update-ring") && css.includes(".kit-update-btn.is-available"));
  assert(css.includes(".kit-update-ring-track { fill: none; stroke: var(--kit-edge);"));
  assert(css.includes(".kit-update-btn .kit-update-glyph-ready"));
  assert(css.includes(".has-ring"));
  assert(!css.includes(':root[data-header="compact"] .kit-bar[data-mac] { padding-left'));
  assert(!css.includes(':root:not([data-header="compact"]) .kit-bar[data-mac] { padding-left'));

  const panelTs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/panel.ts"), "utf8");
  assert(panelTs.includes("ArrowLeft") && panelTs.includes("F3"));
  assert(panelTs.includes("defaultPrevented") && panelTs.includes("options.allow") && panelTs.includes('u?.stage !== "check"'));

  const windowsRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/windows.rs"), "utf8");
  assert(windowsRs.includes("windows_sys::core::BOOL") && windowsRs.includes("tauri::{Emitter, Manager}"));
  assert(!windowsRs.includes("Foundation::{BOOL"));

  const hotkeyRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/hotkey.rs"), "utf8");
  assert(hotkeyRs.includes("op_lock") && hotkeyRs.includes("record_restore_failure") && hotkeyRs.includes("first_available_on_main"));

  const shellRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/shell.rs"), "utf8");
  assert(shellRs.includes("pub fn reset_window_size(&self") && shellRs.includes("pub fn set_compact_header(&self"));

  const updateRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/update.rs"), "utf8");
  assert(updateRs.includes("UpdateState::Paused { .. }") && updateRs.includes("UpdateState::RestartRequired { .. }"));
  assert(updateRs.includes("MAX_METADATA_BYTES") && updateRs.includes("MAX_SIGNATURE_BYTES") && updateRs.includes("DirCleanup") && updateRs.includes("select_ranked_asset") && updateRs.includes("state_rev"));
  assert(updateRs.includes("with_minisign_pubkey") && updateRs.includes("with_before_install") && updateRs.includes("verify_artifact"));

  assert(updateRs.includes("crate::kit::update_verify::") && updateRs.includes("verify_file_sync("));
  const verifyRs = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/update_verify.rs"), "utf8");
  for (const token of ["validate_trusted_comment", "verify_file_sync", "MAX_SIGNATURE_BYTES"])
    assert(verifyRs.includes(token), token);
  assert.doesNotMatch(verifyRs, /tauri::|reqwest|tokio/);

  const skillMd = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/SKILL.md"), "utf8");
  assert(skillMd.includes("updater") && skillMd.includes("SingleInstance::acquire") && skillMd.includes("Minisign"));
  assert(skillMd.includes("templates/ci.yml") && skillMd.includes("templates/release.yml") && skillMd.includes("check-icon.mjs"));
  for (const token of ["update_verify", "--require-current", "release.config.json", "actions/attest", "Immutable Releases"])
    assert(skillMd.includes(token), token);
  assert.doesNotMatch(skillMd, /github\.com[/:][\w.-]+\/[\w.-]+/i, "SKILL.md 不应链接具体下游仓库");

  const ciTpl = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/templates/ci.yml"), "utf8");
  assert(ciTpl.includes("macos-15") && ciTpl.includes("windows-latest") && ciTpl.includes("1.90.0") && ciTpl.includes("concurrency:"));
  assert(ciTpl.includes("permissions:\n  contents: read"));
  assert(ciTpl.includes("persist-credentials: false"));
  assert(ciTpl.includes("timeout-minutes: 30"));
  assert(ciTpl.includes("package-manager-cache: false"));
  assert(ciTpl.includes("pnpm install --frozen-lockfile"));
  assert(ciTpl.includes("Swatinem/rust-cache@") && ciTpl.includes("clippy --locked"));

  assert(ciTpl.includes("--tracked --require-current") && ciTpl.includes("release.config.json") && ciTpl.includes("check-icon.mjs"));

  const relTpl = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/templates/release.yml"), "utf8");
  for (const job of ["meta", "windows-build", "macos-build", "finalize"])
    assert(relTpl.includes("\n  " + job + ":\n"), job);
  for (const token of [
    "release-meta.yml@", "release-finalize.yml@", "needs: [meta, windows-build, macos-build]",
    "timeout-minutes: 30", "default: false", "cancel-in-progress: false",
    "permissions:\n  contents: read", "persist-credentials: false",
    "TAURI_SIGNING_PRIVATE_KEY",
  ]) assert(relTpl.includes(token), token);
  const [beforeFinalize, finalizeBlock] = relTpl.split("\n  finalize:\n");
  assert(!beforeFinalize.includes("contents: write"));
  assert(finalizeBlock.includes("contents: write") && finalizeBlock.includes("attestations: write"));

  const metaWf = readFileSync(join(import.meta.dirname, ".github/workflows/release-meta.yml"), "utf8");
  assert(metaWf.includes("workflow_call:") && metaWf.includes("job.workflow_repository") && metaWf.includes("job.workflow_sha") && metaWf.includes("release-meta.mjs"));
  const finWf = readFileSync(join(import.meta.dirname, ".github/workflows/release-finalize.yml"), "utf8");
  for (const job of ["sign-and-package", "attest", "publish"])
    assert(finWf.includes("\n  " + job + ":\n"), job);
  for (const token of [
    "workflow_call:", "job.workflow_repository", "job.workflow_sha", "environment: ${{ inputs.environment }}",
    "actions/attest@", "release-pack.mjs", "release-publish.mjs", "--signer-workflow",
    "TAURI_SIGNING_PRIVATE_KEY", "tauri signer sign --app-version", "cancel-in-progress: false",
  ]) assert(finWf.includes(token), token);
  const [finBeforePublish, finPublish] = finWf.split("\n  publish:\n");
  assert(!finBeforePublish.includes("contents: write"));
  assert(finPublish.includes("contents: write"));

  for (const rel of ["demo/icon.svg", "demo/icon-win.svg", "demo/tray-template.svg", "demo/web/mark.svg"]) {
    const svg = readFileSync(join(import.meta.dirname, rel), "utf8");
    assert(!/<(linearGradient|radialGradient|filter)\b|drop-shadow/i.test(svg), `${rel} 不应包含拟物化特效`);
  }
  const macIcon = readFileSync(join(import.meta.dirname, "demo/icon.svg"), "utf8");
  assert(macIcon.includes("#111315") && macIcon.includes("#F8FAFC"));
  const winIcon = readFileSync(join(import.meta.dirname, "demo/icon-win.svg"), "utf8");
  assert(/<rect[^>]*x="0"[^>]*y="0"[^>]*width="1024"[^>]*height="1024"[^>]*fill="#111315"/.test(winIcon), "demo/icon-win.svg 应保留铺满画布的纯平圆角底板");
  assert(winIcon.includes("#F8FAFC") && !/#(484848|7A7A7A)\b/i.test(winIcon), "demo/icon-win.svg 应与 macOS 图标保持同色单色图形");

  const demoHtml = readFileSync(join(import.meta.dirname, "demo/web/index.html"), "utf8");
  assert(!demoHtml.includes('id="themeTool"') && !demoHtml.includes('id="langTool"'));
  assert(!demoHtml.includes('viewBox="0 0 16 16"'));
  assert(/<button id="updateTrigger"[^>]*\bghost\b[^>]*\bhidden\b/.test(demoHtml));
  assert(/<button id="open"[^>]*\bghost\b/.test(demoHtml));
  assert(demoHtml.includes('data-t="aboutUpdates"') && demoHtml.includes('cx="12" cy="12" r="10"'));
  assert(demoHtml.includes('viewBox="0 0 24 24"') && demoHtml.includes('r="10.25"'));

  const demoJs = readFileSync(join(import.meta.dirname, "demo/web/app.js"), "utf8");
  assert(demoJs.includes("isActionableUpdateState") && demoJs.includes("aboutUpdates") && demoJs.includes("startUpdateLifecycle"));
  assert(demoJs.includes("watchSystemTheme") && demoJs.includes("stopSystemTheme"));
  const tKeys = new Set([...demoHtml.matchAll(/data-t="([^"]+)"/g)].map(m => m[1]));
  for (const k of tKeys) {
    const matches = demoJs.match(new RegExp(`\\b${k}\\s*:`, "g")) || [];
    assert(matches.length >= 2, `demo/web/app.js 缺少中英翻译键: ${k}`);
  }
});

test("配置前置校验、清单一致性、稳定 build-tools 选择、透明 DIB 拦截与兼容回退", async t => {
  const { root, kit } = fixture(t);
  const { pubB64 } = makeKeypair();
  const cfgPath = join(root, "release.config.json");
  const cfg = JSON.parse(readFileSync(join(kit, "templates/release.config.json"), "utf8"));
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const runValidate = () => spawnSync(process.execPath, [join(kit, "assets/release-pack.mjs"), "--validate-config", "--config", cfgPath], { encoding: "utf8" });
  assert.notEqual(runValidate().status, 0);
  const optCfg = { ...cfg, minisign: "optional" };
  writeFileSync(cfgPath, JSON.stringify(optCfg));
  assert.notEqual(runValidate().status, 0, "optional 声明悬挂 pubkeyPath 也应失败");
  mkdirSync(join(root, "src-tauri"), { recursive: true });
  writeFileSync(join(root, "src-tauri/update.key.pub"), pubB64 + "\n");
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const okVal = runValidate();
  assert.equal(okVal.status, 0, okVal.stderr);
  assert.equal(JSON.parse(okVal.stdout).minisign, "required");

  const badSums = publishFixture(t, { corruptSums: true });
  await assert.rejects(badSums.publish(), /SHA256SUMS\.txt mismatch/);
  assert.deepEqual(badSums.calls, ["verify-remote-tag", "--include", "--paginate"]);

  const failedUpload = publishFixture(t, { changeAssets: assets => assets.slice(1) });
  await assert.rejects(failedUpload.publish(), /gh release delete v1\.2\.3 --repo Example\/App --yes/);

  const sdkDir = mkdtempSync(join(realpathSync(tmpdir()), "kit-sdk-pre-"));
  t.after(() => rmSync(sdkDir, { recursive: true, force: true }));
  for (const ver of ["36.1.0", "37.0.0-rc1"]) {
    mkdirSync(join(sdkDir, "build-tools", ver), { recursive: true });
    writeFileSync(join(sdkDir, "build-tools", ver, "apksigner"), "");
  }
  assert.equal(findAndroidTool("apksigner", { ANDROID_HOME: sdkDir }), join(sdkDir, "build-tools", "36.1.0", "apksigner"));

  const icoBuf = Buffer.from(readFileSync(join(import.meta.dirname, "demo/icons/icon.ico")));
  const f0Off = icoBuf.readUInt32LE(6 + 12);
  const f0Header = icoBuf.readUInt32LE(f0Off);
  icoBuf.fill(0, f0Off + f0Header, f0Off + f0Header + 16 * 16 * 4);
  assert.throws(() => inspectIcoBuffer(icoBuf), /completely transparent/);

  const theme = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/theme.css"), "utf8");
  assert(theme.includes("@supports not (color: light-dark("));
  const panelSrc = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/panel.ts"), "utf8");
  assert(panelSrc.includes("Array.from(rec.addedNodes)") && panelSrc.includes("Array.from(rec.removedNodes)"));
  assert(!panelSrc.includes("instanceof HTMLUListElement") && !panelSrc.includes("instanceof HTMLOListElement"));
  assert(!panelSrc.includes("COMMANDORCTRL"));
  const { renderReleaseNotes } = await import(pathToFileURL(join(kit, "assets/panel.ts")));
  const prevDoc = globalThis.document;
  try {
    const tags = [];
    const el = name => { tags.push(name); return { textContent: "", replaceChildren() {}, append() {} }; };
    globalThis.document = { createElement: el, createTextNode: s => s };
    renderReleaseNotes(el("div"), "### H\n- a\n- b\n1. c\n```\ncode\n```\n**bold**", "");
    assert.deepEqual(tags, ["div", "h3", "ul", "li", "li", "ol", "li", "pre", "code", "p", "strong"]);
  } finally {
    globalThis.document = prevDoc;
  }
  const metaWf = readFileSync(join(import.meta.dirname, ".github/workflows/release-meta.yml"), "utf8");
  assert(metaWf.includes("--validate-config"));
  const pubCheck = spawnSync(process.execPath, [join(import.meta.dirname, ".agents/skills/tauri-kit/templates/check-public.mjs")], {
    cwd: import.meta.dirname, encoding: "utf8",
  });
  assert.equal(pubCheck.status, 0, pubCheck.stderr + pubCheck.stdout);
});

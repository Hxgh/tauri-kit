import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, realpathSync, writeFileSync, existsSync, cpSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EXPECTED_ICO_SIZES, inspectIcoBuffer, validateIcoFile } from "./.agents/skills/tauri-kit/scripts/check-icon.mjs";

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

  const all = sync(0, "check", "layout", "settings", "i18n", "panel", "window", "lifecycle", "shortcuts", "updater", "macos", "windows", "shell", "hotkey", "update");
  assert.match(all, /add layout\.css/);
  assert.match(all, /add shell\.rs/);
  assert.match(all, /add update\.rs/);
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
  const { keyboardEventToShortcut, formatShortcutParts, formatShortcutReadable, formatBytes, isActionableUpdateState, getUpdatePercent, shouldRecheckUpdate, hardenDesktop, startUpdateLifecycle } = await import(pathToFileURL(join(dest, "panel.ts")));

  const p = preferences({ theme: "bad", scale: 999, favorite: 42 }, ["en"]);
  assert.deepEqual(p, { theme: "system", language: "system", scale: 999, favorite: 42 });
  assert.deepEqual(preferences(null, ["en"]), { theme: "system", language: "system" });
  assert.deepEqual(preferences([], ["en"]), { theme: "system", language: "system" });
  assert.equal(resolveHeaderStyle("compact"), "compact");
  assert.equal(resolveHeaderStyle("other"), "standard");
  assert.equal(resolveHeaderStyle(undefined), "standard");
  const tr = translator({ en: { save: "Save", cancel: "Cancel" }, "zh-CN": { save: "保存" } }, p.language, ["zh-Hans"], "en");
  assert.deepEqual(["save", "cancel", "x"].map(tr), ["保存", "Cancel", "x"]);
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

  assert.equal(isActionableUpdateState({ status: "available" }), true);
  assert.equal(isActionableUpdateState({ status: "error", stage: "check" }), false);
  assert.equal(isActionableUpdateState({ status: "error", stage: "download" }), true);
  assert.equal(getUpdatePercent({ status: "downloading", downloaded: 50, total: 200 }), 25);
  assert.equal(getUpdatePercent({ status: "paused", downloadedBytes: 1, totalBytes: 4 }), 25);
  assert.equal(getUpdatePercent({ status: "ready" }), 100);
  assert.equal(getUpdatePercent({ status: "downloading", downloaded: 10, total: null }), null);
  assert.equal(shouldRecheckUpdate(0, 1000, 500), true);
  assert.equal(shouldRecheckUpdate(800, 1000, 500), false);
  assert.equal(shouldRecheckUpdate(500, 1000, 500), true);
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
      assert_eq!(updater::clean_release_notes("## What's Changed\\nHi\\n<!-- hidden -->\\nCo-Authored-By: Bot <b@x.y>\\n## New Contributors\\n* @someone\\n\\n## Bug Fixes\\n- Fixed crash\\n\x60\x60\x60md\\n### Downloads\\n- inside fence\\n\x60\x60\x60\\n### Downloads\\n- macOS\\n**Full Changelog**: x\\n"), "Hi\\n\\n## Bug Fixes\\n- Fixed crash\\n\x60\x60\x60md\\n### Downloads\\n- inside fence\\n\x60\x60\x60");
      assert!(updater::is_unsigned_asset_name("App_1.0.0_aarch64-unsigned.dmg"));
      assert!(!updater::is_unsigned_asset_name("App_1.0.0_aarch64.dmg"));
      assert_eq!(
        updater::merge_release_notes(&[("v0.3.0".into(), "- Two\\n- Shared".into()), ("v0.2.0".into(), "- One\\n- Shared".into())]),
        "### v0.3.0\\n- Two\\n- Shared\\n\\n### v0.2.0\\n- One"
      );
      assert_eq!(
        updater::extract_notes_from_release_html(r#"<div class='markdown-body'><h3>Notes</h3><ul><li>Fast <code>sync</code></li><li>Clean UI</li></ul></div>"#),
        "### Notes\\n- Fast \x60sync\x60\\n- Clean UI"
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

test("运行发布模板生成双平台清单和摘要，拒绝缺失、空包、缺签、孤立签名、错钥、篡改、错绑定、缺平台及旧版产物", t => {
  const { dest: root, kit } = fixture(t);
  mkdirSync(root);
  const template = readFileSync(join(kit, "templates/release.yml"), "utf8");
  const [, script] = template.match(/node --input-type=module - <<'JS'\n([\s\S]*?)\n +JS\n/);
  const makeKeypair = (idByte) => {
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
  };
  const goodKp = makeKeypair(0xab);
  const badKp = makeKeypair(0xcd);
  const baseEnv = { ...process.env, TAG: "v1.2.3", VERSION: "1.2.3", REPO_FULL: "Example/App", UPDATE_PUBKEY: goodKp.pubB64 };
  const run = (overrides = {}) => spawnSync(process.execPath, ["--input-type=module", "-"], {
    cwd: root, env: { ...baseEnv, ...overrides }, input: script, encoding: "utf8",
  });
  const mac = "app_1.2.3_macos-arm64-unsigned.app.tar.gz";
  const dmg = "app_1.2.3_macos-arm64-unsigned.dmg";
  const signedMac = "app_1.2.3_macos-arm64.app.tar.gz";
  const exe = "app_1.2.3_x64-setup.exe";
  const msi = "app_1.2.3_x64_en-US.msi";
  const old = join(root, "app_1.2.2_x64-setup.exe");

  assert.match(run({ UPDATE_PUBKEY: "", UPDATE_PUBKEY_PATH: "" }).stderr, /Missing Minisign public key/);
  assert.match(run({ UPDATE_PUBKEY: "", UPDATE_PUBKEY_PATH: "missing.pub" }).stderr, /Missing Minisign public key file/);
  assert.match(run().stderr, /No platform artifacts/);

  writeFileSync(join(root, mac), "");
  assert.match(run().stderr, /empty release artifact/);

  const allFiles = [mac, dmg, exe, msi];
  for (const name of allFiles) writeFileSync(join(root, name), Buffer.from(name));
  writeFileSync(old, "stale");
  assert.match(run().stderr, /Unexpected/);
  assert(!existsSync(join(root, "latest.json")));
  rmSync(old);

  assert.match(run().stderr, /Missing signature file/);
  assert(!existsSync(join(root, "latest.json")));

  const writeGoodSigs = () => {
    for (const name of allFiles) {
      writeFileSync(join(root, name + ".sig"), goodKp.signFile(Buffer.from(name), name, "1.2.3") + "\n");
    }
  };
  writeGoodSigs();

  writeFileSync(join(root, "orphan.dmg.sig"), goodKp.signFile(Buffer.from("x"), "orphan.dmg", "1.2.3"));
  assert.match(run().stderr, /Orphan signature file/);
  rmSync(join(root, "orphan.dmg.sig"));

  writeFileSync(join(root, msi + ".sig"), badKp.signFile(Buffer.from(msi), msi, "1.2.3"));
  assert.match(run().stderr, /Signature key mismatch/);

  writeFileSync(join(root, msi + ".sig"), goodKp.signFile(Buffer.from(msi), exe, "1.2.3"));
  assert.match(run().stderr, /Signature file mismatch/);

  writeFileSync(join(root, msi + ".sig"), goodKp.signFile(Buffer.from(msi), msi, "1.2.2"));
  assert.match(run().stderr, /Signature version mismatch/);

  writeFileSync(join(root, msi + ".sig"), goodKp.signFile(Buffer.from(msi), msi, "1.2.3", { tamperComment: true }));
  assert.match(run().stderr, /Trusted comment signature verification failed/);

  writeFileSync(join(root, msi + ".sig"), goodKp.signFile(Buffer.from("other-bytes"), msi, "1.2.3"));
  assert.match(run().stderr, /Signature verification failed/);

  writeGoodSigs();
  rmSync(join(root, dmg));
  rmSync(join(root, dmg + ".sig"));
  assert.match(run().stderr, /Incomplete dual-platform release set/);
  writeFileSync(join(root, dmg), Buffer.from(dmg));
  writeFileSync(join(root, dmg + ".sig"), goodKp.signFile(Buffer.from(dmg), dmg, "1.2.3"));

  writeFileSync(join(root, signedMac), Buffer.from(signedMac));
  writeFileSync(join(root, signedMac + ".sig"), goodKp.signFile(Buffer.from(signedMac), signedMac, "1.2.3"));
  assert.match(run().stderr, /Mixed signed and unsigned macOS/);
  rmSync(join(root, signedMac));
  rmSync(join(root, signedMac + ".sig"));

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(readFileSync(join(root, "latest.json"), "utf8"));
  assert.equal(manifest.version, baseEnv.VERSION);
  assert.equal(manifest.tag, baseEnv.TAG);
  const sums = readFileSync(join(root, "SHA256SUMS.txt"), "utf8").trim().split("\n");
  assert.equal(sums.length, 4);
  assert(sums.every(line => !line.endsWith(".sig")));
  for (const [key, name] of [
    ["darwin-aarch64-unsigned", mac],
    ["darwin-aarch64-unsigned-dmg", dmg],
    ["windows-x86_64", exe],
    ["windows-x86_64-msi", msi],
  ]) {
    const sha256 = createHash("sha256").update(name).digest("hex");
    const sig = readFileSync(join(root, name + ".sig"), "utf8").trim();
    assert(sums.includes(sha256 + "  " + name));
    assert.deepEqual(manifest.platforms[key], {
      url: "https://github.com/Example/App/releases/download/v1.2.3/" + name,
      sha256, size: name.length, signature: sig,
    });
  }
  assert.deepEqual(manifest.platforms["windows-x86_64-nsis"], manifest.platforms["windows-x86_64"]);
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(readFileSync(join(root, "SHA256SUMS.txt"), "utf8").trim().split("\n"), sums);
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
  for (const sub of [".agents/skills/tauri-kit/assets", ".agents/skills/tauri-kit/scripts", ".agents/skills/tauri-kit/templates", "demo/src", "demo/web"]) {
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

  const themeCss = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/theme.css"), "utf8");
  assert(themeCss.includes("--kit-tb-size: 28px") && themeCss.includes("--kit-title-height: 40px"));

  const css = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/assets/layout.css"), "utf8");
  assert(css.includes(":not(.kit-update-ring)"));
  assert(css.includes(".kit-icon-btn.ghost"));
  assert(css.includes(":not(.solid)"));
  assert(css.includes("user-select: none"));
  assert(!/gradient\(|backdrop-filter|inset\s+\d|box-shadow:\s*0\s+[1-9]/i.test(css));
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
  assert(updateRs.includes("with_minisign_pubkey") && updateRs.includes("with_before_install") && updateRs.includes("verify_artifact") && updateRs.includes("validate_trusted_comment"));

  const skillMd = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/SKILL.md"), "utf8");
  assert(skillMd.includes("updater") && skillMd.includes("SingleInstance::acquire") && skillMd.includes("Minisign"));
  assert(skillMd.includes("templates/ci.yml") && skillMd.includes("templates/release.yml") && skillMd.includes("check-icon.mjs"));
  assert(!/\binsen\b/i.test(skillMd), "SKILL.md 不应引用具体下游仓库名");

  const ciTpl = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/templates/ci.yml"), "utf8");
  assert(ciTpl.includes("macos-15") && ciTpl.includes("windows-latest") && ciTpl.includes("1.90.0") && ciTpl.includes("concurrency:"));
  assert(ciTpl.includes("permissions:\n  contents: read"));
  assert(ciTpl.includes("persist-credentials: false"));
  assert(ciTpl.includes("timeout-minutes: 30"));
  assert(ciTpl.includes("package-manager-cache: false"));
  assert(ciTpl.includes("pnpm install --frozen-lockfile"));
  assert(ciTpl.includes("Swatinem/rust-cache@") && ciTpl.includes("clippy --locked"));

  const relTpl = readFileSync(join(import.meta.dirname, ".agents/skills/tauri-kit/templates/release.yml"), "utf8");
  assert(relTpl.includes("SHA256SUMS.txt") && relTpl.includes("latest.json") && relTpl.includes("darwin-aarch64-unsigned-dmg") && relTpl.includes("windows-x86_64-msi") && relTpl.includes("delete-keychain"));
  assert(relTpl.includes("sign-release:") && relTpl.includes("publish-release:") && relTpl.includes("environment: release"));
  assert(relTpl.includes("TAURI_SIGNING_PRIVATE_KEY") && relTpl.includes("tauri signer sign --app-version"));
  assert(relTpl.includes("default: false") && relTpl.includes("cancel-in-progress: false"));
  assert(relTpl.includes("Partial Apple signing secrets") && relTpl.includes("blake2b512"));
  assert(relTpl.includes("gh release view") && relTpl.includes("make_latest:"));
  assert(relTpl.includes("permissions:\n  contents: read"));
  assert(relTpl.includes("permissions:\n      contents: write"));
  assert(relTpl.includes("persist-credentials: false"));
  assert(relTpl.includes("timeout-minutes: 30"));
  assert(relTpl.includes("if: always()"));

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

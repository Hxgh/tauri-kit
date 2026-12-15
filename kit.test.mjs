import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, realpathSync, writeFileSync, existsSync, cpSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

test("Web 端偏好、国际化、快捷键录制与格式化", async t => {
  const { dest, sync } = fixture(t);
  sync(0, "apply", "settings", "i18n", "panel");
  const { preferences } = await import(pathToFileURL(join(dest, "settings.ts")));
  const { translator, interpolate } = await import(pathToFileURL(join(dest, "i18n.ts")));
  const { keyboardEventToShortcut, formatShortcutParts, formatShortcutReadable, formatBytes } = await import(pathToFileURL(join(dest, "panel.ts")));

  const p = preferences({ theme: "bad", scale: 999, favorite: 42 }, ["en"]);
  assert.deepEqual(p, { theme: "system", language: "system", scale: 999, favorite: 42 });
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
  assert.equal(formatShortcutReadable("Super+K", true), "⌘ K");
  assert.equal(formatShortcutReadable("Super+K", false), "Win + K");
  assert.equal(formatBytes(1536), "2 KB");
  assert.equal(formatBytes(2.5 * 1024 * 1024), "2.5 MB");
});

test("独立 Rust 项目验证窗口、启动、快捷键解析与更新策略", t => {
  const { root, dest, sync } = fixture(t);
  sync(0, "apply", "window", "lifecycle", "shortcuts", "updater");
  writeFileSync(join(dest, "main.rs"), `
    mod window; mod lifecycle; mod shortcuts; mod updater;
    use lifecycle::{close, Close, show_on_launch, is_valid_installed_exe, launch_agent_plist};
    use shortcuts::{register, normalize, normalize_optional, static_system_conflict, Failure::*};
    use std::path::Path;
    use window::Rect;
    fn main() {
      let work = Rect { x: -800, y: 30, width: 800, height: 600 };
      let saved = Rect { x: 1200, y: 800, width: 900, height: 5 };
      assert_eq!(window::restore(saved, work, (300, 400)), Rect { x: -800, y: 230, width: 800, height: 400 });
      assert!(window::intersects_any(Rect { x: -100, y: 30, width: 300, height: 300 }, &[work]));
      assert!(!window::intersects_any(Rect { x: 500, y: 30, width: 300, height: 300 }, &[work]));
      assert!(window::is_default_size(861, 681, (860, 682)));
      assert_eq!(window::center_in_work((400, 300), work), Rect { x: -600, y: 180, width: 400, height: 300 });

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
      let plist = launch_agent_plist("io.test.app", "/Applications/A&B.app/Contents/MacOS/app", &["--autostart"]);
      assert!(plist.contains("A&amp;B.app"));

      assert_eq!(normalize("j", true), Ok("J".into()));
      assert_eq!(normalize("Shift+KeyJ", true), Ok("Shift+J".into()));
      assert_eq!(normalize("CommandOrControl+Alt+K", true), Ok("Alt+Super+K".into()));
      assert_eq!(normalize("CommandOrControl+Alt+K", false), Ok("Ctrl+Alt+K".into()));
      assert_eq!(normalize("F19", true), Ok("F19".into()));
      assert_eq!(normalize("Esc", true), Err("escape_reserved"));
      assert_eq!(normalize_optional("   ", true), Ok(None));
      assert!(static_system_conflict("Super+Q", true).is_some());
      assert!(static_system_conflict("Alt+Tab", false).is_some());
      assert_eq!(register("F8", None, &["F9"], |k| if k == "F8" { Err(Conflict) } else { Ok(()) }), Ok("F9"));
      assert_eq!(register("F8", Some("F9"), &[], |_| Err(Conflict)), Err(Conflict));
      assert_eq!(register("F8", None, &["F9"], |_| Err(Unavailable)), Err(Unavailable));

      assert!(updater::candidate([1, 9, 0], [1, 10, 0], false, true));
      assert!(!updater::candidate([1, 9, 0], [2, 0, 0], true, true));
      assert_eq!(updater::parse_semver("v1.2.3-beta.1"), Some(([1, 2, 3], true)));
      assert_eq!(updater::parse_semver_triplet("v1.2.3"), Some([1, 2, 3]));
      let hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      assert_eq!(updater::parse_sha256_sums(&format!("{hash} *Demo_1.2.0_aarch64.dmg\\n"), "Demo_1.2.0_aarch64.dmg").as_deref(), Some(hash));
      assert!(updater::is_allowed_github_url("https://release-assets.githubusercontent.com/a/b"));
      assert!(!updater::is_allowed_github_url("https://evil.example.com/a/b"));
      assert_eq!(updater::arch_match_score("App_1.0.0_x86_64.dmg", "x86_64"), Some(3));
      assert_eq!(updater::arch_match_score("App_1.0.0_x86_64.dmg", "aarch64"), None);
      assert_eq!(updater::clean_release_notes("Hi\\n<!-- hidden -->\\n**Full Changelog**: x\\n"), "Hi");
      assert_eq!(updater::install(b"bad", |_| Err("invalid"), |_| panic!()), Err("invalid"));
      assert_eq!(updater::install(b"ok", |_| Ok(()), |_| Err("failed")), Err("failed"));
    }
  `);
  const bin = join(root, process.platform === "win32" ? "app.exe" : "app");
  for (const [cmd, args] of [["rustc", ["--edition=2024", join(dest, "main.rs"), "-o", bin]], [bin, []]]) {
    const result = spawnSync(cmd, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
});
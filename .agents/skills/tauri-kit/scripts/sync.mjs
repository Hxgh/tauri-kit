import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, dirname } from "node:path";

const [mode, target, ...args] = process.argv.slice(2);
const requireCurrent = mode === "check" && args.includes("--require-current");
const names = requireCurrent ? args.filter(arg => arg !== "--require-current") : args;
const files = [
  "theme.css", "layout.css", "settings.ts", "i18n.ts", "panel.ts",
  "window.rs", "lifecycle.rs", "shortcuts.rs", "updater.rs",
  "macos.rs", "windows.rs", "shell.rs", "hotkey.rs", "update.rs",
  "update_verify.rs", "release-meta.mjs", "release-verify.mjs",
  "release-android.mjs", "release-pack.mjs", "release-publish.mjs", "LICENSE",
];
const deps = {
  shell: ["window", "lifecycle", "macos", "windows"],
  hotkey: ["shortcuts", "macos"],
  update: ["updater", "update_verify", "lifecycle", "windows"],
  "release-pack": ["release-meta", "release-verify"],
  "release-publish": ["release-meta"],
};
const hash = data => createHash("sha256").update(data).digest("hex");
const stat = path => lstatSync(path, { throwIfNoEntry: false });
function read(path) {
  const info = stat(path);
  if (!info) return null;
  if (!info.isFile()) throw Error("目标必须是普通文件 " + path);
  return readFileSync(path);
}
function replace(path, data) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, data, { flag: "wx" });
  try { renameSync(tmp, path); } finally { rmSync(tmp, { force: true }); }
}

function sync() {
  if (!["check", "apply"].includes(mode) || !target || !isAbsolute(target) || !names.length)
    throw Error("sync.mjs check|apply <绝对目录> <模块名...|--tracked> [check: --require-current]");
  const dir = resolve(target);
  if (realpathSync(dirname(dir)) !== dirname(dir))
    throw Error("请使用目标父目录的真实路径");
  if (dir === dirname(dir) || (stat(dir) && !stat(dir).isDirectory()))
    throw Error("需要独立源码目录");
  const record = join(dir, ".tauri-kit.json");
  const raw = read(record);
  const saved = raw ? JSON.parse(raw) : {};
  if (!saved || saved.constructor !== Object || Object.entries(saved).some(([key, value]) =>
      !files.includes(key) || typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)))
    throw Error("同步记录无效");
  const tracked = names.length === 1 && names[0] === "--tracked";
  const selected = tracked ? Object.keys(saved).map(file => file.split(".")[0]) : names;
  if (!selected.length) throw Error("没有已同步模块，请先指定模块名");
  const changes = [];
  let conflict = false;
  let pending = false;
  const active = new Set([...Object.keys(saved).map(f => f.split(".")[0]), ...selected, "LICENSE"]);
  for (const name of new Set([...selected, "LICENSE"])) {
    const file = files.find(f => f.split(".")[0] === name);
    if (!file) throw Error("未知模块 " + name);
    const source = readFileSync(new URL("../assets/" + file, import.meta.url));
    const path = join(dir, file);
    const local = read(path);
    const previous = saved[file];
    const current = local && hash(local);
    const next = hash(source);
    let action;
    if (current === next) action = previous === next ? "current" : "adopt";
    else if (!current && !previous) action = "add";
    else if (current === previous) action = "update";
    else { action = "conflict"; conflict = true; }
    console.log(action, file, next.slice(0, 12));
    if (action !== "current") pending = true;
    if (action === "add" || action === "update") changes.push({path, source});
    saved[file] = next;
  }
  for (const name of new Set(selected)) {
    for (const dep of deps[name] ?? []) {
      if (!active.has(dep)) {
        const depFile = files.find(f => f.split(".")[0] === dep);
        const ownerFile = files.find(f => f.split(".")[0] === name);
        console.log("missing-dep", depFile, "required-by", ownerFile);
        pending = true;
      }
    }
  }
  if (conflict) return 2;
  if (requireCurrent && pending) return 3;
  if (mode === "apply") {
    const data = JSON.stringify(saved, null, 2) + "\n";
    if (!stat(dir)) mkdirSync(dir);
    for (const {path, source} of changes) replace(path, source);
    if (raw?.toString() !== data) replace(record, data);
  }
  return 0;
}
try { process.exitCode = sync(); }
catch (error) { console.error(error.message); process.exitCode = 1; }

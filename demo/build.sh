#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
kit_dir="$root/../.agents/skills/tauri-kit"

node "$kit_dir/scripts/sync.mjs" apply "$root/src/kit" window lifecycle shortcuts updater macos windows shell hotkey update update_verify
node "$kit_dir/scripts/sync.mjs" apply "$root/web/kit" theme layout settings i18n panel

rm -rf "$root/dist"
mkdir -p "$root/dist/kit" "$root/icons"
cp "$root/web/index.html" "$root/web/style.css" "$root/web/app.js" "$root/web/mark.svg" "$root/dist/"
cp "$root/web/kit/theme.css" "$root/web/kit/layout.css" "$root/dist/kit/"

node --input-type=module -e '
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
const src = process.argv[1];
const dst = process.argv[2];
for (const name of readdirSync(src)) {
  if (!name.endsWith(".ts")) continue;
  const code = stripTypeScriptTypes(readFileSync(join(src, name), "utf8"), { mode: "strip" });
  writeFileSync(join(dst, name.replace(/\.ts$/, ".js")), code);
}
' "$root/web/kit" "$root/dist/kit"

for tool in magick sips iconutil node; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing required tool: $tool" >&2; exit 1; }
done

# Render monochrome tray template (18pt @2x = 36x36)
magick -background none "$root/tray-template.svg" -resize 36x36 -depth 8 -define png:exclude-chunks=date,time PNG32:"$root/icons/tray-template.png"

# Render full-bleed plated multi-size Windows icon.ico
win_pngs=()
for sz in 16 24 32 48 64 128 256; do
  out="$root/target/icon-win-${sz}.png"
  mkdir -p "$root/target"
  magick -background none "$root/icon-win.svg" -resize "${sz}x${sz}" -depth 8 -define png:exclude-chunks=date,time PNG32:"$out"
  win_pngs+=("$out")
done
magick "${win_pngs[@]}" "$root/icons/icon.ico"
rm -f "${win_pngs[@]}"
node "$kit_dir/scripts/check-icon.mjs" "$root/icons/icon.ico"

# Render macOS rounded-plate squircle icon.icns and fallback icon.png
magick -background none "$root/icon.svg" -resize 512x512 -define png:exclude-chunks=date,time PNG32:"$root/icons/icon.png"
magick -background none "$root/icon.svg" -resize 1024x1024 PNG32:"$root/icon.png"
iconset="$root/target/kit.iconset"
rm -rf "$iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$root/icon.png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" "$root/icon.png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$root/icon.icns"
rm -rf "$iconset"

cargo build --locked --release --manifest-path "$root/Cargo.toml"

app="$root/Tauri Kit.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$root/target/release/kit-preview" "$app/Contents/MacOS/kit-preview"
strip -x "$app/Contents/MacOS/kit-preview"
cp "$root/Info.plist" "$app/Contents/Info.plist"
cp "$root/icon.icns" "$app/Contents/Resources/icon.icns"
codesign --force --deep --sign - "$app"

echo "Built $app"

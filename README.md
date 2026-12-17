# Tauri Kit

可按模块接入的 Tauri 2 桌面基座，涵盖窗口与托盘、快捷键、自启动、自动更新、设置、多语言和深浅外观。详见[接入与验收指南](.agents/skills/tauri-kit/SKILL.md)。

## 同步

```sh
# 首次接入，按需选择模块
node .agents/skills/tauri-kit/scripts/sync.mjs check /绝对路径/目标目录 theme layout settings i18n panel

# 已接入项目，检查该目录记录的模块
node .agents/skills/tauri-kit/scripts/sync.mjs check /绝对路径/目标目录 --tracked
```

确认变更后，将对应命令中的 `check` 改为 `apply` 写入。

## 本地验证

```sh
node --test

# macOS 构建和模拟更新
bash demo/build.sh
"demo/Tauri Kit.app/Contents/MacOS/kit-preview" --mock-update
```

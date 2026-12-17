# Tauri Kit

跨应用复用的 Tauri 2 桌面应用基础骨架，包含窗口几何恢复、单实例与托盘生命周期、全局快捷键冲突探测与录入、macOS/Windows 窗框与自启适配、三层 GitHub 自动更新与统一设置面板前端模块。

- 基座源码、同步脚本与集成规范：见 [.agents/skills/tauri-kit/SKILL.md](.agents/skills/tauri-kit/SKILL.md)
- 本地自动化测试：`node --test`
- 构建与预览桌面端：`bash demo/build.sh`
- 隔离模拟更新演练：`TAURI_KIT_MOCK_UPDATE=1 "demo/Tauri Kit.app/Contents/MacOS/kit-preview"`（或 `--mock-update`）
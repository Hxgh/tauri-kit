use crate::kit::hotkey::{ShortcutRuntime, ShortcutStatus};
use crate::kit::shell::{DesktopConfig, ShellState, WindowSizeSnapshot};
use crate::kit::update::{self, ManagerState, UpdateConfig, UpdateState};
use crate::kit::{lifecycle, macos, windows};
use serde::{Deserialize, Serialize};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::{AppHandle, Manager, RunEvent, State};

const DEFAULT_SHORTCUT: &str = "Ctrl+Alt+K";
const FALLBACK_SHORTCUTS: &[&str] = &["Ctrl+Alt+K", "Ctrl+Alt+Shift+K", "Ctrl+Alt+J"];
#[cfg(target_os = "macos")]
const LAUNCH_AGENT_LABEL: &str = "io.hxgh.taurikit.preview";
#[cfg(windows)]
const WINDOWS_RUN_NAME: &str = "Tauri Kit";

#[derive(Serialize, Deserialize, Clone)]
pub struct StoredPrefs {
    pub tray: bool,
    pub auto: bool,
    pub key: String,
    pub login: bool,
    #[serde(default = "default_lang")]
    pub language: String,
}

fn default_lang() -> String {
    "zh".to_owned()
}

#[derive(Serialize, Clone)]
pub struct AppSnapshot {
    pub tray: bool,
    pub auto: bool,
    pub login: bool,
    pub autostart_supported: bool,
    pub platform: &'static str,
    pub current_version: String,
    pub window_size: WindowSizeSnapshot,
    pub shortcut: ShortcutStatus,
    pub update: UpdateState,
}

pub struct DesktopCtx {
    prefs_path: PathBuf,
    prefs: Mutex<StoredPrefs>,
    tray_icon: Image<'static>,
    autostart_allowed: bool,
    shell: Arc<ShellState>,
    hotkey: Arc<ShortcutRuntime>,
    updater: ManagerState,
}

fn platform_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(windows)]
    {
        "windows"
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        "linux"
    }
}

fn localized_tray_labels(lang: &str) -> (&'static str, &'static str, &'static str) {
    if lang.to_ascii_lowercase().starts_with("zh") {
        ("打开应用基座", "退出应用基座", "应用基座")
    } else {
        ("Open Tauri Kit", "Quit Tauri Kit", "Tauri Kit")
    }
}

fn save_prefs(path: &PathBuf, prefs: &StoredPrefs) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(prefs) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        } else {
            let _ = std::fs::write(path, &bytes);
        }
    }
}

fn apply_login_os(enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if enabled && !lifecycle::is_valid_installed_exe(&exe) {
        return Err("invalid_install_location".to_owned());
    }
    #[cfg(target_os = "macos")]
    {
        macos::set_launch_agent(LAUNCH_AGENT_LABEL, &exe, &["--autostart"], enabled)
    }
    #[cfg(windows)]
    {
        windows::set_run_key(WINDOWS_RUN_NAME, &exe, &["--autostart"], enabled)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (exe, enabled);
        Err("unsupported".to_owned())
    }
}

fn reconcile_login_os(desired: bool, allowed: bool) -> bool {
    let exe = std::env::current_exe().ok();
    let effective_desired = desired && allowed;
    #[cfg(target_os = "macos")]
    {
        macos::reconcile_launch_agent(
            LAUNCH_AGENT_LABEL,
            effective_desired,
            exe.as_deref(),
            &["--autostart"],
        )
    }
    #[cfg(windows)]
    {
        windows::reconcile_run_key(
            WINDOWS_RUN_NAME,
            effective_desired,
            exe.as_deref(),
            &["--autostart"],
        )
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (effective_desired, exe);
        false
    }
}

pub fn setup(
    app: &AppHandle,
    instance_listener: Option<TcpListener>,
    autostart_launch: bool,
    instance_magic: &'static str,
) -> tauri::Result<()> {
    let cfg_dir = app.path().app_config_dir()?;
    let prefs_path = cfg_dir.join("settings.json");
    let bounds_path = cfg_dir.join("window.json");

    let mut prefs: StoredPrefs = std::fs::read(&prefs_path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or(StoredPrefs {
            tray: false,
            auto: true,
            key: DEFAULT_SHORTCUT.to_owned(),
            login: false,
            language: default_lang(),
        });

    let current_exe = std::env::current_exe().ok();
    let autostart_allowed = current_exe
        .as_deref()
        .is_some_and(lifecycle::is_valid_installed_exe);
    prefs.login = reconcile_login_os(prefs.login, autostart_allowed);

    let (show_txt, quit_txt, tip_txt) = localized_tray_labels(&prefs.language);
    let shell = ShellState::new(
        DesktopConfig {
            window_label: "main",
            toolbar_id: "tauri-kit.preview.toolbar",
            tray_id: "main",
            default_size: (860, 682),
            min_size: (540, 485),
            max_size: (3840, 2400),
            tray_show_label: show_txt,
            tray_quit_label: quit_txt,
            tooltip: tip_txt,
            separate_core: false,
        },
        prefs.tray,
        bounds_path,
    );

    let tray_icon = Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
    shell.setup_tray(
        app,
        tray_icon.clone(),
        prefs.tray,
        Some(show_txt),
        Some(quit_txt),
    )?;

    if let Ok(updates_dir) = update::updates_dir(app) {
        update::cleanup_updates_dir(&updates_dir, &app.package_info().version.to_string());
    }
    let updater = ManagerState::new(UpdateConfig {
        repo: "Hxgh/tauri-kit",
        bundle_name: "Tauri Kit.app",
        bundle_id: Some("io.hxgh.taurikit.preview"),
        expected_team_id: None,
        user_agent: "tauri-kit-preview/0.1.0",
    });

    let hotkey = ShortcutRuntime::new();
    let shell_for_hotkey = Arc::clone(&shell);
    let initial_hotkey = hotkey.init(
        app,
        &prefs.key,
        prefs.auto,
        FALLBACK_SHORTCUTS,
        Arc::new(move |a| {
            shell_for_hotkey.toggle_window(a);
        }),
    );
    if !initial_hotkey.active.is_empty() && initial_hotkey.active != prefs.key {
        prefs.key = initial_hotkey.active.clone();
    }
    save_prefs(&prefs_path, &prefs);

    if let Some(listener) = instance_listener {
        let app_for_focus = app.clone();
        let shell_for_focus = Arc::clone(&shell);
        lifecycle::spawn_focus_loop(listener, instance_magic, move || {
            let _ = shell_for_focus.open_or_focus(&app_for_focus);
        });
    }

    let explicit_open = !autostart_launch;
    if lifecycle::show_on_launch(autostart_launch, prefs.tray, explicit_open) {
        shell.open_or_focus(app)?;
    } else {
        #[cfg(target_os = "macos")]
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }

    app.manage(DesktopCtx {
        prefs_path,
        prefs: Mutex::new(prefs),
        tray_icon,
        autostart_allowed,
        shell,
        hotkey,
        updater,
    });
    Ok(())
}

pub fn handle_run_event(app: &AppHandle, event: &RunEvent) {
    if let Some(ctx) = app.try_state::<DesktopCtx>() {
        ctx.shell.handle_run_event(app, event);
    }
}

async fn make_snapshot(app: &AppHandle, ctx: &DesktopCtx) -> AppSnapshot {
    let prefs = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let update = ctx.updater.snapshot().await;
    AppSnapshot {
        tray: prefs.tray,
        auto: prefs.auto,
        login: prefs.login,
        autostart_supported: ctx.autostart_allowed,
        platform: platform_name(),
        current_version: app.package_info().version.to_string(),
        window_size: ctx.shell.current_size(),
        shortcut: ctx.hotkey.status(),
        update,
    }
}

#[tauri::command]
pub async fn get_state(app: AppHandle, ctx: State<'_, DesktopCtx>) -> Result<AppSnapshot, String> {
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn set_tray(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    enabled: bool,
) -> Result<AppSnapshot, String> {
    let (show_txt, quit_txt, _) = {
        let guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        localized_tray_labels(&guard.language)
    };
    ctx.shell
        .setup_tray(
            &app,
            ctx.tray_icon.clone(),
            enabled,
            Some(show_txt),
            Some(quit_txt),
        )
        .map_err(|e| e.to_string())?;
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.tray = enabled;
        save_prefs(&ctx.prefs_path, &guard);
    }
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn set_auto_fallback(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    enabled: bool,
) -> Result<AppSnapshot, String> {
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.auto = enabled;
        save_prefs(&ctx.prefs_path, &guard);
    }
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn set_login(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    enabled: bool,
) -> Result<AppSnapshot, String> {
    let mut saved = { ctx.prefs.lock().unwrap_or_else(|e| e.into_inner()).login };
    let actual = lifecycle::set_login(&mut saved, enabled, apply_login_os)?;
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.login = actual;
        save_prefs(&ctx.prefs_path, &guard);
    }
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn set_language(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    language: String,
) -> Result<(), String> {
    let (show_txt, quit_txt, tip_txt) = localized_tray_labels(&language);
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.language = language;
        save_prefs(&ctx.prefs_path, &guard);
    }
    ctx.shell
        .update_tray_labels(&app, show_txt, quit_txt, Some(tip_txt));
    Ok(())
}

#[tauri::command]
pub async fn shortcut_recording(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    active: bool,
) -> Result<(), String> {
    if active {
        ctx.hotkey.begin_recording(&app);
    } else {
        ctx.hotkey.end_recording(&app);
    }
    Ok(())
}

#[tauri::command]
pub async fn set_shortcut(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    value: String,
) -> Result<AppSnapshot, String> {
    let status = ctx.hotkey.apply(&app, &value)?;
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.key = status.active.clone();
        save_prefs(&ctx.prefs_path, &guard);
    }
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn restore_default_shortcut(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<AppSnapshot, String> {
    let status = ctx.hotkey.restore_default(&app)?;
    {
        let mut guard = ctx.prefs.lock().unwrap_or_else(|e| e.into_inner());
        guard.key = status.active.clone();
        save_prefs(&ctx.prefs_path, &guard);
    }
    Ok(make_snapshot(&app, &ctx).await)
}

#[tauri::command]
pub async fn reset_window(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<WindowSizeSnapshot, String> {
    ctx.shell.reset_window_size(&app).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct SnapRectArg {
    pub visible: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[tauri::command]
pub fn sync_snap_button(app: AppHandle, rect: SnapRectArg) {
    if let Some(win) = app.get_webview_window("main") {
        windows::sync_snap_button(&win, rect.visible, rect.x, rect.y, rect.width, rect.height);
    }
}

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        macos::open_url(&url)
    }
    #[cfg(windows)]
    {
        windows::open_url(&url)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = url;
        Err("unsupported".to_owned())
    }
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
    silent: bool,
) -> Result<UpdateState, String> {
    Ok(update::check_for_updates(&app, &ctx.updater, silent).await)
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<UpdateState, String> {
    update::start_download(&app, &ctx.updater).await
}

#[tauri::command]
pub async fn pause_update(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<UpdateState, String> {
    Ok(update::pause_download(&app, &ctx.updater).await)
}

#[tauri::command]
pub async fn cancel_update(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<UpdateState, String> {
    Ok(update::cancel_download(&app, &ctx.updater).await)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    ctx: State<'_, DesktopCtx>,
) -> Result<UpdateState, String> {
    update::install_update(&app, &ctx.updater).await
}

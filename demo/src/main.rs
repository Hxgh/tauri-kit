#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod kit {
    pub mod hotkey;
    pub mod lifecycle;
    pub mod macos;
    pub mod shell;
    pub mod shortcuts;
    pub mod update;
    pub mod updater;
    pub mod window;
    pub mod windows;
}

const SINGLE_INSTANCE_MAGIC: &str = "tauri-kit-preview-focus";

fn instance_port_file() -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("io.hxgh.taurikit.preview")
            .join("instance.port");
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return std::path::PathBuf::from(local)
            .join("io.hxgh.taurikit.preview")
            .join("instance.port");
    }
    std::env::temp_dir().join("io.hxgh.taurikit.preview.port")
}

fn main() {
    let Some(listener) =
        kit::lifecycle::acquire_single_instance(&instance_port_file(), SINGLE_INSTANCE_MAGIC)
    else {
        return;
    };

    let autostart_launch = std::env::args().any(|a| a == "--autostart");
    let listener = std::sync::Mutex::new(Some(listener));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            let taken = listener.lock().ok().and_then(|mut g| g.take());
            desktop::setup(app.handle(), taken, autostart_launch, SINGLE_INSTANCE_MAGIC)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop::get_state,
            desktop::set_tray,
            desktop::set_auto_fallback,
            desktop::set_login,
            desktop::set_language,
            desktop::shortcut_recording,
            desktop::set_shortcut,
            desktop::restore_default_shortcut,
            desktop::reset_window,
            desktop::sync_snap_button,
            desktop::open_url,
            desktop::check_update,
            desktop::download_update,
            desktop::pause_update,
            desktop::cancel_update,
            desktop::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build tauri application");

    app.run(|app_handle, event| {
        desktop::handle_run_event(app_handle, &event);
    });
}

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod kit {
    pub mod hotkey;
    pub mod lifecycle;
    pub mod macos;
    pub mod shell;
    pub mod shortcuts;
    pub mod update;
    pub mod update_verify;
    pub mod updater;
    pub mod window;
    pub mod windows;
}
mod mock_update;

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
    let mock_dir = mock_update::enabled_from_env().then(|| {
        std::env::temp_dir().join(format!(
            "io.hxgh.taurikit.preview.mock-{}",
            std::process::id()
        ))
    });
    let port_file = mock_dir
        .as_ref()
        .map(|d| d.join("instance.port"))
        .unwrap_or_else(instance_port_file);

    let Some(instance) = kit::lifecycle::SingleInstance::acquire(&port_file, SINGLE_INSTANCE_MAGIC)
    else {
        return;
    };

    let autostart_launch = std::env::args().any(|a| a == "--autostart");
    let mock_dir_for_setup = mock_dir.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            desktop::setup(
                app.handle(),
                Some(instance.clone()),
                autostart_launch,
                mock_dir_for_setup.clone(),
            )?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop::get_state,
            desktop::set_tray,
            desktop::set_auto_fallback,
            desktop::set_login,
            desktop::set_language,
            desktop::set_header,
            desktop::shortcut_recording,
            desktop::set_shortcut,
            desktop::restore_default_shortcut,
            desktop::reset_window,
            desktop::sync_snap_button,
            desktop::open_url,
            desktop::update_state,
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

use crate::kit::{macos, shortcuts};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::ThreadId;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Clone, Debug, Serialize)]
pub struct ShortcutStatus {
    pub requested: String,
    pub active: String,
    pub valid: bool,
    pub conflict: bool,
    pub error: Option<String>,
}

pub type ToggleCallback = Arc<dyn Fn(&AppHandle) + Send + Sync>;

struct HotkeyInner {
    requested: String,
    active: String,
    paused: Option<String>,
    error: Option<String>,
    defaults: Vec<String>,
    last_trigger: Option<Instant>,
    on_toggle: Option<ToggleCallback>,
}

pub struct ShortcutRuntime {
    recording: AtomicBool,
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    main_tid: OnceLock<ThreadId>,
    inner: Mutex<HotkeyInner>,
}

impl ShortcutRuntime {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            recording: AtomicBool::new(false),
            main_tid: OnceLock::new(),
            inner: Mutex::new(HotkeyInner {
                requested: String::new(),
                active: String::new(),
                paused: None,
                error: None,
                defaults: Vec::new(),
                last_trigger: None,
                on_toggle: None,
            }),
        })
    }

    pub fn status(&self) -> ShortcutStatus {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        status_from(&guard)
    }

    pub fn init(
        self: &Arc<Self>,
        app: &AppHandle,
        saved_key: &str,
        auto_fallback: bool,
        defaults: &[&str],
        on_toggle: Arc<dyn Fn(&AppHandle) + Send + Sync>,
    ) -> ShortcutStatus {
        let _ = self.main_tid.set(std::thread::current().id());
        let owned_defaults: Vec<String> = defaults.iter().map(|s| (*s).to_owned()).collect();
        let trimmed = saved_key.trim();

        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.defaults = owned_defaults.clone();
            guard.on_toggle = Some(on_toggle);
            if trimmed.is_empty() {
                guard.requested.clear();
                guard.active.clear();
                guard.paused = None;
                guard.error = None;
                return status_from(&guard);
            }
        }

        let canonical = shortcuts::normalize(trimmed, cfg!(target_os = "macos"))
            .unwrap_or_else(|_| trimmed.to_owned());
        let fallback_list = if auto_fallback {
            owned_defaults
        } else {
            Vec::new()
        };
        let canonical_probe = canonical.clone();
        let me = Arc::clone(self);

        let result = self.run_main(app, move |a| {
            let refs: Vec<&str> = fallback_list.iter().map(String::as_str).collect();
            shortcuts::register(&canonical_probe, None, &refs, |cand| {
                if shortcuts::static_system_conflict(cand, cfg!(target_os = "macos")).is_some() {
                    return Err(shortcuts::Failure::Conflict);
                }
                match macos::probe_hotkey_conflict(cand) {
                    macos::ProbeOutcome::Available => {}
                    macos::ProbeOutcome::Conflict => return Err(shortcuts::Failure::Conflict),
                    macos::ProbeOutcome::Unavailable => {
                        return Err(shortcuts::Failure::Unavailable);
                    }
                }
                me.bind_raw(a, cand)
            })
            .map(str::to_owned)
        });

        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.requested = canonical;
        match result {
            Ok(accepted) => {
                guard.active = accepted;
                guard.error = None;
            }
            Err(shortcuts::Failure::Conflict) => {
                guard.active.clear();
                guard.error = Some("conflict".to_owned());
            }
            Err(shortcuts::Failure::Unavailable) => {
                guard.active.clear();
                guard.error = Some("unavailable".to_owned());
            }
        }
        status_from(&guard)
    }

    pub fn begin_recording(self: &Arc<Self>, app: &AppHandle) {
        self.recording.store(true, Ordering::SeqCst);
        let to_pause = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.active.is_empty() {
                None
            } else {
                let prev = guard.active.clone();
                if guard.paused.is_none() {
                    guard.paused = Some(prev.clone());
                }
                Some(prev)
            }
        };
        if let Some(key) = to_pause {
            self.run_main(app, move |a| {
                let _ = a.global_shortcut().unregister(key.as_str());
            });
        }
    }

    pub fn end_recording(self: &Arc<Self>, app: &AppHandle) {
        self.recording.store(false, Ordering::SeqCst);
        let to_restore = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.paused.take()
        };
        if let Some(key) = to_restore {
            let me = Arc::clone(self);
            let res = self.run_main(app, move |a| me.bind_raw(a, &key));
            if res.is_err() {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.active.clear();
                guard.error = Some("conflict".to_owned());
            }
        }
    }

    pub fn apply(self: &Arc<Self>, app: &AppHandle, raw: &str) -> Result<ShortcutStatus, String> {
        self.recording.store(false, Ordering::SeqCst);
        let trimmed = raw.trim();

        if trimmed.is_empty() {
            let old = {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                let old = guard
                    .paused
                    .take()
                    .or_else(|| (!guard.active.is_empty()).then(|| guard.active.clone()));
                guard.requested.clear();
                guard.active.clear();
                guard.error = None;
                old
            };
            if let Some(key) = old {
                self.run_main(app, move |a| {
                    let _ = a.global_shortcut().unregister(key.as_str());
                });
            }
            return Ok(self.status());
        }

        let canonical = match shortcuts::normalize(trimmed, cfg!(target_os = "macos")) {
            Ok(k) => k,
            Err(code) => {
                self.restore_paused_if_needed(app);
                return Err(code.to_owned());
            }
        };

        if shortcuts::static_system_conflict(&canonical, cfg!(target_os = "macos")).is_some() {
            self.restore_paused_if_needed(app);
            return Err("conflict".to_owned());
        }

        let (was_paused, old_active) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (guard.paused.take(), guard.active.clone())
        };

        if canonical == old_active {
            if let Some(paused_key) = was_paused {
                let me = Arc::clone(self);
                let res = self.run_main(app, move |a| me.bind_raw(a, &paused_key));
                if res.is_err() {
                    let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    guard.active.clear();
                    return Err("conflict".to_owned());
                }
            }
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.requested = canonical;
            guard.error = None;
            return Ok(status_from(&guard));
        }

        let canonical_probe = canonical.clone();
        let old_for_main = old_active.clone();
        let was_paused_flag = was_paused.is_some();
        let me = Arc::clone(self);

        let outcome = self.run_main(app, move |a| {
            match macos::probe_hotkey_conflict(&canonical_probe) {
                macos::ProbeOutcome::Available => {}
                macos::ProbeOutcome::Conflict => return Err("conflict".to_owned()),
                macos::ProbeOutcome::Unavailable => return Err("unavailable".to_owned()),
            }
            if !old_for_main.is_empty() && !was_paused_flag {
                let _ = a.global_shortcut().unregister(old_for_main.as_str());
            }
            match me.bind_raw(a, &canonical_probe) {
                Ok(()) => Ok(()),
                Err(shortcuts::Failure::Conflict) => {
                    if !old_for_main.is_empty() {
                        let _ = me.bind_raw(a, &old_for_main);
                    }
                    Err("conflict".to_owned())
                }
                Err(shortcuts::Failure::Unavailable) => {
                    if !old_for_main.is_empty() {
                        let _ = me.bind_raw(a, &old_for_main);
                    }
                    Err("unavailable".to_owned())
                }
            }
        });

        match outcome {
            Ok(()) => {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.requested = canonical.clone();
                guard.active = canonical;
                guard.error = None;
                Ok(status_from(&guard))
            }
            Err(err) => {
                if let Some(paused_key) = was_paused {
                    let me2 = Arc::clone(self);
                    let _ = self.run_main(app, move |a| me2.bind_raw(a, &paused_key));
                }
                Err(err)
            }
        }
    }

    pub fn restore_default(self: &Arc<Self>, app: &AppHandle) -> Result<ShortcutStatus, String> {
        self.recording.store(false, Ordering::SeqCst);
        let (defaults, old_active, was_paused) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (
                guard.defaults.clone(),
                guard.active.clone(),
                guard.paused.take(),
            )
        };
        let Some(first) = defaults.first().cloned() else {
            return Err("unavailable".to_owned());
        };
        let was_paused_flag = was_paused.is_some();
        let me = Arc::clone(self);

        let res = self.run_main(app, move |a| {
            let refs: Vec<&str> = defaults.iter().map(String::as_str).collect();
            if !old_active.is_empty() && !was_paused_flag {
                let _ = a.global_shortcut().unregister(old_active.as_str());
            }
            match shortcuts::register(&first, None, &refs, |cand| {
                if shortcuts::static_system_conflict(cand, cfg!(target_os = "macos")).is_some() {
                    return Err(shortcuts::Failure::Conflict);
                }
                match macos::probe_hotkey_conflict(cand) {
                    macos::ProbeOutcome::Available => {}
                    macos::ProbeOutcome::Conflict => return Err(shortcuts::Failure::Conflict),
                    macos::ProbeOutcome::Unavailable => {
                        return Err(shortcuts::Failure::Unavailable);
                    }
                }
                me.bind_raw(a, cand)
            }) {
                Ok(accepted) => Ok(accepted.to_owned()),
                Err(e) => {
                    if !old_active.is_empty() {
                        let _ = me.bind_raw(a, &old_active);
                    }
                    Err(match e {
                        shortcuts::Failure::Conflict => "conflict".to_owned(),
                        shortcuts::Failure::Unavailable => "unavailable".to_owned(),
                    })
                }
            }
        })?;

        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.requested = res.clone();
        guard.active = res;
        guard.error = None;
        Ok(status_from(&guard))
    }

    fn restore_paused_if_needed(self: &Arc<Self>, app: &AppHandle) {
        let paused = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.paused.take()
        };
        if let Some(key) = paused {
            let me = Arc::clone(self);
            let _ = self.run_main(app, move |a| me.bind_raw(a, &key));
        }
    }

    fn bind_raw(self: &Arc<Self>, app: &AppHandle, key: &str) -> Result<(), shortcuts::Failure> {
        let me = Arc::clone(self);
        app.global_shortcut()
            .on_shortcut(key, move |app_h, _, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                if me.recording.load(Ordering::Relaxed) {
                    return;
                }
                let cb = {
                    let mut guard = me.inner.lock().unwrap_or_else(|e| e.into_inner());
                    let now = Instant::now();
                    if guard
                        .last_trigger
                        .is_some_and(|prev| now.duration_since(prev) < Duration::from_millis(220))
                    {
                        return;
                    }
                    guard.last_trigger = Some(now);
                    guard.on_toggle.clone()
                };
                if let Some(cb) = cb {
                    cb(app_h);
                }
            })
            .map_err(|e| {
                let msg = e.to_string().to_ascii_lowercase();
                if msg.contains("already") || msg.contains("registereventhotkey failed") {
                    shortcuts::Failure::Conflict
                } else {
                    shortcuts::Failure::Unavailable
                }
            })
    }

    fn run_main<T: Send + 'static>(
        &self,
        app: &AppHandle,
        f: impl FnOnce(&AppHandle) -> T + Send + 'static,
    ) -> T {
        let on_main = {
            #[cfg(target_os = "macos")]
            {
                unsafe extern "C" {
                    fn pthread_main_np() -> i32;
                }
                unsafe { pthread_main_np() != 0 }
            }
            #[cfg(not(target_os = "macos"))]
            {
                self.main_tid
                    .get()
                    .is_some_and(|id| *id == std::thread::current().id())
            }
        };
        if on_main {
            return f(app);
        }
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            let out = f(&app_clone);
            let _ = tx.send(out);
        });
        rx.recv().expect("main thread dispatcher dropped")
    }
}

fn status_from(guard: &HotkeyInner) -> ShortcutStatus {
    let disabled = guard.requested.is_empty();
    ShortcutStatus {
        requested: guard.requested.clone(),
        active: guard.active.clone(),
        valid: disabled || !guard.active.is_empty(),
        conflict: guard.error.as_deref() == Some("conflict"),
        error: guard.error.clone(),
    }
}

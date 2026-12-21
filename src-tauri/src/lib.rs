//! FilesS backend library.

pub mod analysis;
pub mod apps;
pub mod archive;
mod commands;
pub mod error;
pub mod fsys;
pub mod ops;
pub mod preview;
pub mod search;
pub mod storage;
pub mod store;
pub mod terminal;
pub mod util;

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Arc;
use std::time::Instant;
use tauri::{Emitter, Manager};

pub struct AppState {
    pub ops: Arc<ops::OpManager>,
    pub watcher: Arc<fsys::watcher::DirWatcher>,
    pub terms: Arc<terminal::Terminals>,
    pub meta: Arc<store::MetaStore>,
    pub tasks: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    pub next_task: AtomicU64,
    pub started: Instant,
    pub window_seq: AtomicU64,
}

impl AppState {
    pub fn new_task(&self) -> (u64, Arc<AtomicBool>) {
        let id = self.next_task.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let flag = Arc::new(AtomicBool::new(false));
        self.tasks.lock().insert(id, flag.clone());
        (id, flag)
    }
    pub fn end_task(&self, id: u64) {
        self.tasks.lock().remove(&id);
    }
}

/// Window geometry and transparency come from saved settings.
fn window_prefs() -> (f64, f64, bool) {
    let s = store::load_doc("settings");
    let w = s.pointer("/general/windowWidth").and_then(|v| v.as_f64()).unwrap_or(1200.0).clamp(640.0, 7680.0);
    let h = s.pointer("/general/windowHeight").and_then(|v| v.as_f64()).unwrap_or(760.0).clamp(420.0, 4320.0);
    let t = s.pointer("/appearance/transparency").and_then(|v| v.as_bool()).unwrap_or(false);
    (w, h, t)
}

pub fn create_window(app: &tauri::AppHandle, label: &str, path: Option<String>) -> tauri::Result<tauri::WebviewWindow> {
    let (w, h, transparent) = window_prefs();
    let init = serde_json::json!({ "path": path, "label": label, "main": label == "main" });
    let mut b = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("FilesS")
        .inner_size(w, h)
        .min_inner_size(640.0, 420.0)
        .visible(false)
        .initialization_script(format!("window.__FILESS_INIT__ = {init};"));
    if transparent {
        b = b.transparent(true);
    }
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128@2x.png")) {
        b = b.icon(icon)?;
    }
    let win = b.build()?;
    // Safety net: show the window even if the frontend fails to signal readiness.
    let w2 = win.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        if !w2.is_visible().unwrap_or(true) {
            let _ = w2.show();
        }
    });
    Ok(win)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The Wayland app id (and X11 WM_CLASS) comes from the program name, which
    // defaults to the binary name "filess". Desktops match it against the
    // installed desktop file, FilesS.desktop, to find the taskbar icon; without
    // a match KDE shows a generic icon. Must run before GTK initializes.
    // Inside Flatpak the desktop file is named after the Flatpak app id.
    match std::env::var("FLATPAK_ID") {
        Ok(id) if !id.is_empty() => glib::set_prgname(Some(id.as_str())),
        _ => glib::set_prgname(Some("FilesS")),
    }
    let cli_path = std::env::args().skip(1).find(|a| !a.starts_with('-'));
    // Testing aid: quit automatically (used by automated UI checks and benchmarks).
    if let Some(ms) = std::env::var("FILESS_EXIT_AFTER_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(ms));
            std::process::exit(0);
        });
    }

    tauri::Builder::default()
        .setup(move |app| {
            let handle = app.handle().clone();
            let h1 = handle.clone();
            let watcher = fsys::watcher::DirWatcher::new(Arc::new(move |dirs| {
                let _ = h1.emit("fs-changed", dirs);
            }));
            let meta = Arc::new(store::MetaStore::open(store::MetaStore::default_location()));
            let h2 = handle.clone();
            let meta2 = meta.clone();
            let ops = ops::OpManager::new(
                Arc::new(move |ev| {
                    let _ = h2.emit("op-event", ev);
                }),
                Arc::new(move |spec, _snap, record| {
                    use ops::undo::UndoRecord;
                    match record {
                        Some(UndoRecord::Moved { pairs }) => meta2.moved(pairs),
                        _ => {
                            if let ops::JobSpec::Delete { paths } = spec {
                                meta2.removed(
                                    &paths.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>(),
                                );
                            }
                        }
                    }
                }),
            );
            // Apply backend-relevant settings saved by the frontend.
            let s = store::load_doc("settings");
            if let Some(d) = s.pointer("/advanced/debugLogging").and_then(|v| v.as_bool()) {
                util::DEBUG_LOG.store(d, std::sync::atomic::Ordering::Relaxed);
            }
            if let Some(ms) = s.pointer("/advanced/watcherDebounceMs").and_then(|v| v.as_u64()) {
                watcher.debounce_ms.store(ms.clamp(50, 5000), std::sync::atomic::Ordering::Relaxed);
            }
            if let Some(false) = s.pointer("/advanced/watcherEnabled").and_then(|v| v.as_bool()) {
                watcher.enabled.store(false, std::sync::atomic::Ordering::Relaxed);
            }
            let cache_mb = s.pointer("/performance/thumbnailCacheMb").and_then(|v| v.as_u64()).unwrap_or(512);
            std::thread::spawn(move || {
                preview::prune_cache(cache_mb * 1024 * 1024);
            });

            app.manage(AppState {
                ops,
                watcher,
                terms: Arc::default(),
                meta,
                tasks: Mutex::default(),
                next_task: AtomicU64::new(0),
                started: Instant::now(),
                window_seq: AtomicU64::new(0),
            });
            create_window(&handle, "main", cli_path.clone())?;
            util::debug("FilesS started");
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                if app.webview_windows().is_empty() {
                    if let Some(st) = app.try_state::<AppState>() {
                        st.terms.kill_all();
                        st.watcher.unwatch_all();
                    }
                }
            }
        })
        .invoke_handler(commands::handler())
        .run(tauri::generate_context!())
        .expect("error while running FilesS");
}

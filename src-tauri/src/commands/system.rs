//! Terminal, storage/network, applications, settings, windows and diagnostics.

use super::{blocking, vpath};
use crate::apps;
use crate::error::{AppError, AppResult};
use crate::storage::{self, NetworkRequest, Volume};
use crate::terminal::TermEvent;
use crate::AppState;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PtyMsg {
    Output { data: String },
    Exit,
}

#[tauri::command]
pub fn term_spawn(
    state: State<'_, AppState>,
    cwd: String,
    cols: u16,
    rows: u16,
    shell: Option<String>,
    channel: Channel<PtyMsg>,
) -> AppResult<u32> {
    let dir = vpath(&cwd).unwrap_or_else(|_| crate::fsys::paths::home());
    state.terms.spawn(
        &dir,
        cols,
        rows,
        shell,
        Arc::new(move |ev| {
            let _ = match ev {
                TermEvent::Output(_, data) => channel.send(PtyMsg::Output { data }),
                TermEvent::Exit(_) => channel.send(PtyMsg::Exit),
            };
        }),
    )
}

#[tauri::command]
pub fn term_write(state: State<'_, AppState>, id: u32, data: String, base64: Option<bool>) -> AppResult<()> {
    let bytes = if base64.unwrap_or(false) {
        base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| AppError::invalid(e.to_string()))?
    } else {
        data.into_bytes()
    };
    state.terms.write(id, &bytes)
}

#[tauri::command]
pub fn term_resize(state: State<'_, AppState>, id: u32, cols: u16, rows: u16) -> AppResult<()> {
    state.terms.resize(id, cols, rows)
}

#[tauri::command]
pub fn term_kill(state: State<'_, AppState>, id: u32) {
    state.terms.kill(id)
}

#[tauri::command]
pub async fn volumes() -> AppResult<Vec<Volume>> {
    blocking(storage::volumes).await
}

#[tauri::command]
pub async fn mount_device(device: String) -> AppResult<String> {
    blocking(move || storage::mount(&device)).await
}

#[tauri::command]
pub async fn unmount_device(target: String) -> AppResult<()> {
    blocking(move || storage::unmount(&target)).await
}

#[tauri::command]
pub async fn eject_device(device: String) -> AppResult<()> {
    blocking(move || storage::eject(&device)).await
}

#[tauri::command]
pub async fn net_connect(request: NetworkRequest) -> AppResult<String> {
    blocking(move || storage::connect(&request)).await
}

#[tauri::command]
pub async fn apps_for_mime(mime: String) -> AppResult<apps::AppsForMime> {
    blocking(move || Ok(apps::apps_for_mime(&mime))).await
}

#[tauri::command]
pub async fn all_apps() -> AppResult<Vec<apps::DesktopApp>> {
    blocking(|| Ok(apps::all_apps().into_values().filter(|a| !a.no_display).collect())).await
}

#[tauri::command]
pub async fn open_default(path: String, mime: String) -> AppResult<()> {
    let p = vpath(&path)?;
    blocking(move || apps::open_default(&p, &mime)).await
}

#[tauri::command]
pub async fn open_with(app_id: String, paths: Vec<String>) -> AppResult<()> {
    let ps: Vec<String> = super::paths(&paths)?.into_iter().map(|p| p.to_string_lossy().into_owned()).collect();
    blocking(move || apps::launch(&app_id, &ps)).await
}

#[tauri::command]
pub async fn set_default_app(mime: String, app_id: String) -> AppResult<()> {
    blocking(move || apps::set_default(&mime, &app_id)).await
}

#[tauri::command]
pub async fn reset_default_app(mime: String) -> AppResult<()> {
    blocking(move || apps::reset_default(&mime)).await
}

#[tauri::command]
pub async fn open_terminal(dir: String, preferred: Option<String>) -> AppResult<()> {
    let d = vpath(&dir)?;
    blocking(move || apps::open_terminal(&d, preferred.as_deref())).await
}

#[tauri::command]
pub async fn run_custom_action(template: String, paths: Vec<String>, dir: String, terminal: bool) -> AppResult<()> {
    let d = vpath(&dir)?;
    let ps: Vec<String> = super::paths(&paths)?.into_iter().map(|p| p.to_string_lossy().into_owned()).collect();
    blocking(move || apps::run_custom_action(&template, &ps, &d, terminal)).await
}

#[tauri::command]
pub fn load_doc(name: String) -> AppResult<serde_json::Value> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::invalid("Invalid document name"));
    }
    Ok(crate::store::load_doc(&name))
}

/// Save a settings document and tell other windows about it.
#[tauri::command]
pub fn save_doc(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    value: serde_json::Value,
    broadcast: bool,
) -> AppResult<()> {
    crate::store::save_doc(&name, &value)?;
    if broadcast {
        for (label, w) in app.webview_windows() {
            if label != window.label() {
                let _ = w.emit("doc-changed", json!({ "name": name, "value": value }));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn new_window(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> AppResult<String> {
    let path = path.map(|p| vpath(&p)).transpose()?.map(|p| p.to_string_lossy().into_owned());
    let n = state.window_seq.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("filess-{n}");
    crate::create_window(&app, &label, path).map_err(|e| AppError::other(format!("Could not open a window: {e}")))?;
    Ok(label)
}

#[tauri::command]
pub fn window_ready(window: WebviewWindow, state: State<'_, AppState>) -> serde_json::Value {
    let _ = window.show();
    let _ = window.set_focus();
    let ms = state.started.elapsed().as_secs_f64() * 1000.0;
    crate::util::debug(format!("window {} ready after {ms:.0} ms", window.label()));
    if std::env::var_os("FILESS_BENCH_STARTUP").is_some() {
        // Benchmark mode: report time-to-ready and memory, then quit.
        let d = diagnostics_inner(&state);
        println!("FILESS_BENCH startup_ms={ms:.1} rss_kb={} webkit_rss_kb={}", d["rssKb"], d["childRssKb"]);
        std::process::exit(0);
    }
    json!({ "readyMs": ms })
}

fn status_kb(pid: &str, key: &str) -> u64 {
    std::fs::read_to_string(format!("/proc/{pid}/status"))
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with(key))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
        })
        .unwrap_or(0)
}

/// Sum RSS of descendant processes (WebKit web/network processes).
fn child_rss_kb() -> (u64, usize) {
    let me = std::process::id();
    let mut parents: std::collections::HashMap<u32, u32> = Default::default();
    if let Ok(rd) = std::fs::read_dir("/proc") {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(pid) = name.parse::<u32>() else { continue };
            if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
                if let Some(rest) = stat.rsplit_once(')').map(|(_, r)| r) {
                    if let Some(ppid) = rest.split_whitespace().nth(1).and_then(|v| v.parse().ok()) {
                        parents.insert(pid, ppid);
                    }
                }
            }
        }
    }
    let is_desc = |mut p: u32| -> bool {
        for _ in 0..16 {
            match parents.get(&p) {
                Some(&pp) if pp == me => return true,
                Some(&pp) if pp > 1 => p = pp,
                _ => return false,
            }
        }
        false
    };
    let mut total = 0;
    let mut count = 0;
    for &pid in parents.keys() {
        if pid != me && is_desc(pid) {
            total += status_kb(&pid.to_string(), "VmRSS:");
            count += 1;
        }
    }
    (total, count)
}

fn diagnostics_inner(state: &AppState) -> serde_json::Value {
    let (child_kb, children) = child_rss_kb();
    let cache = crate::preview::cache_info();
    let cpu = std::fs::read_to_string("/proc/self/stat")
        .ok()
        .and_then(|s| {
            let rest = s.rsplit_once(')')?.1.to_string();
            let f: Vec<&str> = rest.split_whitespace().collect();
            Some(f.get(11)?.parse::<u64>().ok()? + f.get(12)?.parse::<u64>().ok()?)
        })
        .unwrap_or(0);
    json!({
        "rssKb": status_kb("self", "VmRSS:"),
        "threads": status_kb("self", "Threads:"),
        "childRssKb": child_kb,
        "childProcesses": children,
        "cpuTicks": cpu,
        "uptimeSec": state.started.elapsed().as_secs(),
        "watchedDirs": state.watcher.watched_count(),
        "activeJobs": state.ops.active_count(),
        "terminals": state.terms.count(),
        "backgroundTasks": state.tasks.lock().len(),
        "thumbnailCacheBytes": cache.bytes,
        "thumbnailCacheFiles": cache.files,
        "thumbnailCachePath": cache.path,
        "logPath": crate::util::log_path().to_string_lossy(),
        "debugLogging": crate::util::DEBUG_LOG.load(Ordering::Relaxed),
        "tools": {
            "7z": crate::archive::tool_available("7z"),
            "bsdtar": crate::archive::tool_available("bsdtar"),
            "ffmpeg": crate::archive::tool_available("ffmpeg"),
            "pdftoppm": crate::archive::tool_available("pdftoppm"),
            "gio": crate::archive::tool_available("gio"),
            "udisksctl": crate::archive::tool_available("udisksctl"),
        },
        "version": env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
pub fn diagnostics(state: State<'_, AppState>) -> serde_json::Value {
    diagnostics_inner(&state)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendConfig {
    debug_logging: Option<bool>,
    watcher_enabled: Option<bool>,
    watcher_debounce_ms: Option<u64>,
    max_thumbnail_source_mb: Option<u64>,
}

#[tauri::command]
pub fn set_backend_config(state: State<'_, AppState>, config: BackendConfig) {
    if let Some(d) = config.debug_logging {
        crate::util::DEBUG_LOG.store(d, Ordering::Relaxed);
    }
    if let Some(ms) = config.watcher_debounce_ms {
        state.watcher.debounce_ms.store(ms.clamp(50, 5000), Ordering::Relaxed);
    }
    if let Some(e) = config.watcher_enabled {
        state.watcher.enabled.store(e, Ordering::Relaxed);
        if !e {
            state.watcher.unwatch_all();
        }
    }
    if let Some(mb) = config.max_thumbnail_source_mb {
        crate::preview::MAX_THUMB_SOURCE.store(mb.clamp(1, 2048) * 1024 * 1024, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn log_path() -> String {
    crate::util::log_path().to_string_lossy().into_owned()
}

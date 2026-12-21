//! Search, analysis, previews, archives and metadata (labels/tags) commands.

use super::{blocking, paths, vpath};
use crate::analysis::{self, HashAlgo};
use crate::archive;
use crate::error::{AppError, AppResult};
use crate::preview;
use crate::search::{self, SearchQuery};
use crate::store::{FileMeta, TagDef};
use crate::AppState;
use serde::Serialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

/// Messages streamed on a task channel.
#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TaskMsg {
    Progress { data: serde_json::Value },
    Items { data: serde_json::Value },
    Done { data: serde_json::Value },
    Error { message: String, kind: String },
}

fn spawn_task(
    app: AppHandle,
    f: impl FnOnce(&std::sync::Arc<std::sync::atomic::AtomicBool>, &Channel<TaskMsg>) -> AppResult<serde_json::Value>
        + Send
        + 'static,
    ch: Channel<TaskMsg>,
) -> u64 {
    let state = app.state::<AppState>();
    let (id, flag) = state.new_task();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let msg = match f(&flag, &ch) {
            Ok(v) => TaskMsg::Done { data: v },
            Err(AppError::Cancelled) => TaskMsg::Done { data: json!({ "cancelled": true }) },
            Err(e) => TaskMsg::Error { kind: e.kind().into(), message: e.to_string() },
        };
        let _ = ch.send(msg);
        app2.state::<AppState>().end_task(id);
    });
    id
}

#[tauri::command]
pub fn search_start(app: AppHandle, query: SearchQuery, channel: Channel<TaskMsg>) -> AppResult<u64> {
    let mut q = query;
    q.root = vpath(&q.root.to_string_lossy())?;
    search::Matcher::new(&q).map_err(AppError::invalid)?;
    Ok(spawn_task(
        app,
        move |cancel, ch| {
            let (found, complete) = search::run(&q, cancel, |batch| {
                if !batch.is_empty() {
                    let _ = ch.send(TaskMsg::Items { data: json!(batch) });
                }
            })
            .map_err(AppError::invalid)?;
            Ok(json!({ "found": found, "complete": complete, "cancelled": cancel.load(Ordering::Relaxed) }))
        },
        channel,
    ))
}

#[tauri::command]
pub fn task_cancel(state: State<'_, AppState>, id: u64) {
    if let Some(f) = state.tasks.lock().get(&id) {
        f.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn folder_size(app: AppHandle, path: String, channel: Channel<TaskMsg>) -> AppResult<u64> {
    let p = vpath(&path)?;
    Ok(spawn_task(
        app,
        move |cancel, ch| {
            let info = analysis::folder_size(&p, cancel, |i| {
                let _ = ch.send(TaskMsg::Progress { data: json!(i) });
            });
            if !info.complete {
                return Err(AppError::Cancelled);
            }
            Ok(json!(info))
        },
        channel,
    ))
}

#[tauri::command]
pub async fn distribution(state: State<'_, AppState>, path: String) -> AppResult<Vec<analysis::DistributionItem>> {
    let p = vpath(&path)?;
    let (id, flag) = state.new_task();
    let r = blocking(move || analysis::distribution(&p, &flag)).await;
    state.end_task(id);
    r
}

#[tauri::command]
pub fn checksum(app: AppHandle, path: String, algo: HashAlgo, channel: Channel<TaskMsg>) -> AppResult<u64> {
    let p = vpath(&path)?;
    Ok(spawn_task(
        app,
        move |cancel, ch| {
            let h = analysis::hash_file(&p, algo, None, cancel, |done, total| {
                let _ = ch.send(TaskMsg::Progress { data: json!({ "done": done, "total": total }) });
            })?;
            Ok(json!({ "hash": h, "algo": algo }))
        },
        channel,
    ))
}

#[tauri::command]
pub fn find_duplicates(
    app: AppHandle,
    roots: Vec<String>,
    min_size: u64,
    include_hidden: bool,
    channel: Channel<TaskMsg>,
) -> AppResult<u64> {
    let roots = paths(&roots)?;
    Ok(spawn_task(
        app,
        move |cancel, ch| {
            let groups = analysis::find_duplicates(&roots, min_size, include_hidden, cancel, |p| {
                let _ = ch.send(TaskMsg::Progress { data: json!(p) });
            })?;
            Ok(json!(groups))
        },
        channel,
    ))
}

#[tauri::command]
pub async fn compare_files(a: String, b: String) -> AppResult<analysis::Comparison> {
    let (a, b) = (vpath(&a)?, vpath(&b)?);
    blocking(move || analysis::compare(&a, &b)).await
}

#[tauri::command]
pub async fn thumbnail(path: String, size: u32, video: bool, pdf: bool) -> AppResult<Option<String>> {
    let p = vpath(&path)?;
    blocking(move || preview::thumbnail(&p, size, video, pdf)).await
}

#[tauri::command]
pub async fn text_preview(path: String, max_bytes: u64) -> AppResult<preview::TextPreview> {
    let p = vpath(&path)?;
    blocking(move || preview::text_preview(&p, max_bytes.clamp(1024, 16 * 1024 * 1024))).await
}

#[tauri::command]
pub async fn document_text(path: String) -> AppResult<String> {
    let p = vpath(&path)?;
    blocking(move || preview::document_text(&p, 200_000)).await
}

#[tauri::command]
pub async fn pdf_page(path: String, page: u32, width: u32) -> AppResult<preview::PdfPage> {
    let p = vpath(&path)?;
    blocking(move || preview::pdf_page(&p, page, width)).await
}

#[tauri::command]
pub async fn image_info(path: String) -> AppResult<preview::MediaInfo> {
    let p = vpath(&path)?;
    blocking(move || Ok(preview::image_info(&p))).await
}

#[tauri::command]
pub async fn cache_info() -> AppResult<preview::CacheInfo> {
    blocking(|| Ok(preview::cache_info())).await
}

#[tauri::command]
pub async fn cache_clear() -> AppResult<preview::CacheInfo> {
    blocking(preview::clear_cache).await
}

#[tauri::command]
pub async fn cache_prune(max_bytes: u64) -> AppResult<preview::CacheInfo> {
    blocking(move || Ok(preview::prune_cache(max_bytes))).await
}

#[tauri::command]
pub async fn archive_list(path: String, password: Option<String>) -> AppResult<archive::ArchiveInfo> {
    let p = vpath(&path)?;
    blocking(move || archive::list(&p, password.as_deref())).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSupport {
    seven_zip_tool: bool,
    bsdtar: bool,
    rar: bool,
}

#[tauri::command]
pub fn archive_support() -> ArchiveSupport {
    let seven = archive::tool_available("7z");
    ArchiveSupport { seven_zip_tool: seven, bsdtar: archive::tool_available("bsdtar"), rar: seven }
}

#[tauri::command]
pub fn meta_for_dir(state: State<'_, AppState>, dir: String) -> BTreeMap<String, FileMeta> {
    state.meta.for_dir(&dir)
}

#[tauri::command]
pub fn meta_for_paths(state: State<'_, AppState>, paths: Vec<String>) -> BTreeMap<String, FileMeta> {
    state.meta.for_paths(&paths)
}

#[tauri::command]
pub fn set_label(state: State<'_, AppState>, paths: Vec<String>, color: Option<String>) -> AppResult<()> {
    state.meta.set_label(&paths, color)
}

#[tauri::command]
pub fn set_tag(state: State<'_, AppState>, paths: Vec<String>, tag: String, on: bool) -> AppResult<()> {
    state.meta.set_tag(&paths, &tag, on)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    name: String,
    color: String,
    count: usize,
}

#[tauri::command]
pub fn tag_defs(state: State<'_, AppState>) -> Vec<TagInfo> {
    state.meta.tag_defs().into_iter().map(|(d, count)| TagInfo { name: d.name, color: d.color, count }).collect()
}

#[tauri::command]
pub fn upsert_tag(state: State<'_, AppState>, old_name: Option<String>, name: String, color: String) -> AppResult<()> {
    state.meta.upsert_tag(old_name.as_deref(), TagDef { name, color })
}

#[tauri::command]
pub fn delete_tag(state: State<'_, AppState>, name: String) -> AppResult<()> {
    state.meta.delete_tag(&name)
}

#[tauri::command]
pub fn paths_with(state: State<'_, AppState>, tag: Option<String>, label: Option<String>) -> Vec<String> {
    state.meta.paths_with(tag.as_deref(), label.as_deref())
}

//! Browsing, properties, file operations, undo and trash commands.

use super::{blocking, vpath};
use crate::error::{AppError, AppResult};
use crate::fsys::{entry::FileEntry, listing, properties as props, recent, xdg};
use crate::ops::job::{ConflictAction, JobSnapshot};
use crate::ops::undo::{UndoRecord, UndoState};
use crate::ops::{simple, trash, JobSpec};
use crate::AppState;
use serde::Serialize;
use tauri::State;

#[tauri::command]
pub async fn list_dir(path: String, show_hidden: bool) -> AppResult<listing::DirListing> {
    let p = vpath(&path)?;
    blocking(move || listing::list_dir(&p, show_hidden)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    dir: String,
    select: Option<String>,
}

#[tauri::command]
pub async fn resolve_location(path: String) -> AppResult<Resolved> {
    let p = vpath(&path)?;
    blocking(move || {
        let (dir, select) = listing::resolve_location(&p)?;
        Ok(Resolved { dir: dir.to_string_lossy().into_owned(), select })
    })
    .await
}

#[tauri::command]
pub async fn entry_info(path: String) -> AppResult<FileEntry> {
    let p = vpath(&path)?;
    blocking(move || FileEntry::from_path(&p).map_err(|e| AppError::io(e, &p))).await
}

#[tauri::command]
pub fn user_dirs() -> xdg::UserDirs {
    xdg::user_dirs()
}

#[tauri::command]
pub async fn recent_files(limit: Option<usize>) -> AppResult<Vec<FileEntry>> {
    blocking(move || Ok(recent::recent_files(limit.unwrap_or(200)))).await
}

#[tauri::command]
pub async fn properties(path: String) -> AppResult<props::FileProperties> {
    let p = vpath(&path)?;
    blocking(move || props::properties(&p)).await
}

#[tauri::command]
pub async fn set_permissions(path: String, mode: u32, recursive: bool) -> AppResult<props::FileProperties> {
    let p = vpath(&path)?;
    blocking(move || {
        props::set_mode(&p, mode, recursive)?;
        props::properties(&p)
    })
    .await
}

#[tauri::command]
pub fn watch_dir(state: State<'_, AppState>, path: String) -> AppResult<()> {
    state.watcher.watch(&vpath(&path)?);
    Ok(())
}

#[tauri::command]
pub fn unwatch_dir(state: State<'_, AppState>, path: String) -> AppResult<()> {
    state.watcher.unwatch(&vpath(&path)?);
    Ok(())
}

#[tauri::command]
pub fn start_job(state: State<'_, AppState>, spec: JobSpec) -> AppResult<u64> {
    state.ops.start(spec)
}

#[tauri::command]
pub fn job_pause(state: State<'_, AppState>, id: u64, paused: bool) -> AppResult<()> {
    state.ops.pause(id, paused)
}

#[tauri::command]
pub fn job_cancel(state: State<'_, AppState>, id: u64) -> AppResult<()> {
    state.ops.cancel(id)
}

#[tauri::command]
pub fn job_resolve(state: State<'_, AppState>, id: u64, action: ConflictAction, apply_all: bool) -> AppResult<()> {
    state.ops.resolve_conflict(id, action, apply_all)
}

#[tauri::command]
pub fn job_retry(state: State<'_, AppState>, id: u64) -> AppResult<u64> {
    state.ops.retry(id)
}

#[tauri::command]
pub fn jobs_list(state: State<'_, AppState>) -> Vec<JobSnapshot> {
    state.ops.list()
}

#[tauri::command]
pub fn jobs_clear(state: State<'_, AppState>) {
    state.ops.clear_history()
}

#[tauri::command]
pub async fn create_file(state: State<'_, AppState>, dir: String, name: String) -> AppResult<String> {
    let d = vpath(&dir)?;
    let undo = state.ops.undo.clone();
    blocking(move || {
        let (p, rec) = simple::create_file(&d, &name)?;
        undo.push(rec);
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, dir: String, name: String) -> AppResult<String> {
    let d = vpath(&dir)?;
    let undo = state.ops.undo.clone();
    blocking(move || {
        let (p, rec) = simple::create_folder(&d, &name)?;
        undo.push(rec);
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn rename_path(state: State<'_, AppState>, path: String, new_name: String) -> AppResult<String> {
    let p = vpath(&path)?;
    let undo = state.ops.undo.clone();
    let meta = state.meta.clone();
    blocking(move || {
        let (t, rec) = simple::rename(&p, &new_name)?;
        if let UndoRecord::Moved { pairs } = &rec {
            if !pairs.is_empty() {
                meta.moved(pairs);
                undo.push(rec.clone());
            }
        }
        Ok(t.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn create_symlink(
    state: State<'_, AppState>,
    target: String,
    dir: String,
    name: String,
) -> AppResult<String> {
    let t = vpath(&target)?;
    let d = vpath(&dir)?;
    let undo = state.ops.undo.clone();
    blocking(move || {
        let (p, rec) = simple::create_symlink(&t, &d, &name)?;
        undo.push(rec);
        Ok(p.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn batch_rename(state: State<'_, AppState>, items: Vec<(String, String)>) -> AppResult<usize> {
    let items: Vec<_> = items.into_iter().map(|(p, n)| vpath(&p).map(|p| (p, n))).collect::<AppResult<_>>()?;
    let undo = state.ops.undo.clone();
    let meta = state.meta.clone();
    blocking(move || {
        let rec = simple::batch_rename(&items)?;
        let n = match &rec {
            UndoRecord::Moved { pairs } => {
                meta.moved(pairs);
                pairs.len()
            }
            _ => 0,
        };
        if n > 0 {
            undo.push(rec);
        }
        Ok(n)
    })
    .await
}

#[tauri::command]
pub async fn undo(state: State<'_, AppState>) -> AppResult<String> {
    let s = state.ops.undo.clone();
    let meta = state.meta.clone();
    blocking(move || {
        let r = s.undo()?;
        if let UndoRecord::Moved { pairs } = &r {
            meta.moved(&pairs.iter().map(|(a, b)| (b.clone(), a.clone())).collect::<Vec<_>>());
        }
        Ok(format!("Undid {}", r.describe()))
    })
    .await
}

#[tauri::command]
pub async fn redo(state: State<'_, AppState>) -> AppResult<String> {
    let s = state.ops.undo.clone();
    let meta = state.meta.clone();
    blocking(move || {
        let r = s.redo()?;
        // `r` is the record now on the undo stack (it reapplied the change).
        if let UndoRecord::Moved { pairs } = &r {
            meta.moved(pairs);
        }
        Ok(format!("Redid {}", r.describe()))
    })
    .await
}

#[tauri::command]
pub fn undo_state(state: State<'_, AppState>) -> UndoState {
    state.ops.undo.state()
}

#[tauri::command]
pub async fn trash_list() -> AppResult<Vec<trash::TrashEntry>> {
    blocking(trash::list).await
}

#[tauri::command]
pub async fn trash_restore(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<Vec<String>> {
    let undo = state.ops.undo.clone();
    blocking(move || {
        let restored = trash::restore(&ids)?;
        undo.push(UndoRecord::Created { paths: restored.clone() });
        Ok(restored)
    })
    .await
}

#[tauri::command]
pub async fn trash_purge(state: State<'_, AppState>, ids: Vec<String>, original_paths: Vec<String>) -> AppResult<()> {
    let meta = state.meta.clone();
    blocking(move || {
        trash::purge(&ids)?;
        meta.removed(&original_paths);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn trash_empty() -> AppResult<()> {
    blocking(trash::empty).await
}

#[tauri::command]
pub async fn trash_count() -> AppResult<usize> {
    blocking(|| Ok(trash::count())).await
}

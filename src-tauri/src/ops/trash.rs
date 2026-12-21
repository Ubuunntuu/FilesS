//! Freedesktop trash integration (via the `trash` crate, which implements the
//! XDG Trash spec including per-volume `.Trash-$uid` folders).

use crate::error::{AppError, AppResult};
use crate::fsys::entry::{classify, guess_mime, FileEntry};
use serde::Serialize;
use std::path::{Path, PathBuf};
use trash::os_limited;
use trash::TrashItem;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub id: String,
    pub name: String,
    pub original_path: String,
    pub deleted_at: i64,
    pub entry: Option<FileEntry>,
}

fn map_err(e: trash::Error) -> AppError {
    AppError::other(format!("Trash error: {e}"))
}

pub fn trash_paths(paths: &[PathBuf]) -> AppResult<()> {
    trash::delete_all(paths).map_err(map_err)
}

fn original(item: &TrashItem) -> PathBuf {
    item.original_parent.join(&item.name)
}

/// Locate the file stored in the trash for `item` (for size/preview).
fn stored_path(item: &TrashItem) -> Option<PathBuf> {
    // The id is the path of the .trashinfo file: <trash>/info/<name>.trashinfo
    let info = PathBuf::from(&item.id);
    let stem = info.file_stem()?.to_owned();
    let trash_dir = info.parent()?.parent()?;
    Some(trash_dir.join("files").join(stem))
}

pub fn list() -> AppResult<Vec<TrashEntry>> {
    let items = os_limited::list().map_err(map_err)?;
    Ok(items
        .into_iter()
        .map(|it| {
            let entry = stored_path(&it).and_then(|p| {
                let lmeta = std::fs::symlink_metadata(&p).ok()?;
                let mut e = FileEntry::from_meta(&p, it.name.to_string_lossy().into_owned(), &lmeta);
                if !e.is_dir {
                    e.mime = guess_mime(&e.name);
                    e.kind = classify(&e.mime, &e.name, false);
                }
                Some(e)
            });
            TrashEntry {
                id: it.id.to_string_lossy().into_owned(),
                name: it.name.to_string_lossy().into_owned(),
                original_path: original(&it).to_string_lossy().into_owned(),
                deleted_at: it.time_deleted * 1000,
                entry,
            }
        })
        .collect())
}

fn select(ids: &[String]) -> AppResult<Vec<TrashItem>> {
    let items = os_limited::list().map_err(map_err)?;
    Ok(items.into_iter().filter(|it| ids.iter().any(|id| it.id.to_string_lossy() == *id)).collect())
}

/// Restore items by trash id. Refuses to overwrite an existing file.
pub fn restore(ids: &[String]) -> AppResult<Vec<String>> {
    let items = select(ids)?;
    for it in &items {
        let o = original(it);
        if o.symlink_metadata().is_ok() {
            return Err(AppError::Io {
                kind: "exists",
                message: format!("Cannot restore “{}”: a file with that name already exists", o.display()),
            });
        }
    }
    let paths: Vec<String> = items.iter().map(|i| original(i).to_string_lossy().into_owned()).collect();
    os_limited::restore_all(items).map_err(map_err)?;
    Ok(paths)
}

/// Restore the most recently trashed item for each original path.
pub fn restore_originals(paths: &[String]) -> AppResult<Vec<String>> {
    let items = os_limited::list().map_err(map_err)?;
    let mut chosen: Vec<TrashItem> = Vec::new();
    for p in paths {
        let best = items.iter().filter(|it| original(it) == Path::new(p)).max_by_key(|it| it.time_deleted).cloned();
        match best {
            Some(b) => chosen.push(b),
            None => return Err(AppError::other(format!("“{p}” is no longer in the trash"))),
        }
    }
    let ids: Vec<String> = chosen.iter().map(|c| c.id.to_string_lossy().into_owned()).collect();
    restore(&ids)
}

pub fn purge(ids: &[String]) -> AppResult<()> {
    let items = select(ids)?;
    os_limited::purge_all(items).map_err(map_err)
}

pub fn empty() -> AppResult<()> {
    let items = os_limited::list().map_err(map_err)?;
    os_limited::purge_all(items).map_err(map_err)
}

pub fn count() -> usize {
    os_limited::list().map(|v| v.len()).unwrap_or(0)
}

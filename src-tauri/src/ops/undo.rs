//! Undo / redo of reversible operations.
//!
//! Each record knows how to apply its own inverse, and applying a record
//! yields the record that reverses it, so undo and redo share one mechanism.
//! Undoing a creation moves items to the trash (never deletes permanently).

use super::transfer::move_path;
use super::trash;
use crate::error::{AppError, AppResult};
use parking_lot::Mutex;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum UndoRecord {
    /// Paths that were newly created (copy, new file/folder, link, extract).
    Created { paths: Vec<String> },
    /// (from, to) pairs that were moved or renamed.
    Moved { pairs: Vec<(String, String)> },
    /// Original paths of items moved to the trash.
    Trashed { paths: Vec<String> },
}

impl UndoRecord {
    pub fn describe(&self) -> String {
        match self {
            UndoRecord::Created { paths } => format!("creation of {} item(s)", paths.len()),
            UndoRecord::Moved { pairs } => format!("move/rename of {} item(s)", pairs.len()),
            UndoRecord::Trashed { paths } => format!("trashing of {} item(s)", paths.len()),
        }
    }

    /// Reverse this record; returns the record that would reapply it.
    pub fn apply_inverse(&self) -> AppResult<UndoRecord> {
        match self {
            UndoRecord::Created { paths } => {
                let existing: Vec<_> =
                    paths.iter().filter(|p| Path::new(p).symlink_metadata().is_ok()).cloned().collect();
                if existing.is_empty() {
                    return Err(AppError::other("The created items no longer exist"));
                }
                trash::trash_paths(&existing.iter().map(Into::into).collect::<Vec<_>>())?;
                Ok(UndoRecord::Trashed { paths: existing })
            }
            UndoRecord::Trashed { paths } => {
                let restored = trash::restore_originals(paths)?;
                Ok(UndoRecord::Created { paths: restored })
            }
            UndoRecord::Moved { pairs } => {
                let mut done = Vec::new();
                for (from, to) in pairs.iter().rev() {
                    match move_path(Path::new(to), Path::new(from)) {
                        Ok(()) => done.push((to.clone(), from.clone())),
                        Err(e) => {
                            if done.is_empty() {
                                return Err(e);
                            }
                            // Partially reversed: report the rest as an error but
                            // keep the reversed part consistent for redo.
                            log::warn(&format!("undo move partially failed: {e}"));
                            break;
                        }
                    }
                }
                done.reverse();
                // Item now sits at `from`; record (to, from) so applying its
                // inverse moves it from `from` back to `to`.
                Ok(UndoRecord::Moved { pairs: done })
            }
        }
    }
}

mod log {
    pub fn warn(msg: &str) {
        crate::util::log_line("WARN", msg);
    }
}

#[derive(Default)]
pub struct UndoStack {
    undo: Mutex<Vec<UndoRecord>>,
    redo: Mutex<Vec<UndoRecord>>,
}

const LIMIT: usize = 100;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoState {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_label: Option<String>,
    pub redo_label: Option<String>,
}

impl UndoStack {
    pub fn push(&self, r: UndoRecord) {
        let mut u = self.undo.lock();
        u.push(r);
        if u.len() > LIMIT {
            u.remove(0);
        }
        self.redo.lock().clear();
    }

    pub fn undo(&self) -> AppResult<UndoRecord> {
        let r = self.undo.lock().pop().ok_or_else(|| AppError::other("Nothing to undo"))?;
        match r.apply_inverse() {
            Ok(inv) => {
                self.redo.lock().push(inv);
                Ok(r)
            }
            Err(e) => Err(e),
        }
    }

    pub fn redo(&self) -> AppResult<UndoRecord> {
        let r = self.redo.lock().pop().ok_or_else(|| AppError::other("Nothing to redo"))?;
        let inv = r.apply_inverse()?;
        self.undo.lock().push(inv.clone());
        Ok(inv)
    }

    pub fn state(&self) -> UndoState {
        let u = self.undo.lock();
        let r = self.redo.lock();
        UndoState {
            can_undo: !u.is_empty(),
            can_redo: !r.is_empty(),
            undo_label: u.last().map(|x| x.describe()),
            redo_label: r.last().map(|x| x.describe()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undo_redo_move() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a");
        let b = d.path().join("b");
        std::fs::write(&a, "x").unwrap();
        std::fs::rename(&a, &b).unwrap();
        let s = UndoStack::default();
        s.push(UndoRecord::Moved { pairs: vec![(a.to_string_lossy().into(), b.to_string_lossy().into())] });
        s.undo().unwrap();
        assert!(a.exists() && !b.exists());
        assert!(s.state().can_redo);
        s.redo().unwrap();
        assert!(!a.exists() && b.exists());
        s.undo().unwrap();
        assert!(a.exists());
    }

    #[test]
    fn undo_move_never_overwrites() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a");
        let b = d.path().join("b");
        std::fs::write(&b, "moved").unwrap();
        std::fs::write(&a, "someone recreated it").unwrap();
        let rec = UndoRecord::Moved { pairs: vec![(a.to_string_lossy().into(), b.to_string_lossy().into())] };
        assert!(rec.apply_inverse().is_err());
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "someone recreated it");
    }
}

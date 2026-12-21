//! Quick, synchronous operations: create, rename, link, batch rename.

use super::undo::UndoRecord;
use crate::error::{AppError, AppResult, IoContext};
use crate::fsys::paths::{child, validate_name};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Create an empty file. Never truncates an existing file (`create_new`).
pub fn create_file(dir: &Path, name: &str) -> AppResult<(PathBuf, UndoRecord)> {
    let p = child(dir, name)?;
    OpenOptions::new().write(true).create_new(true).open(&p).at(&p)?;
    Ok((p.clone(), UndoRecord::Created { paths: vec![s(&p)] }))
}

pub fn create_folder(dir: &Path, name: &str) -> AppResult<(PathBuf, UndoRecord)> {
    let p = child(dir, name)?;
    fs::create_dir(&p).at(&p)?;
    Ok((p.clone(), UndoRecord::Created { paths: vec![s(&p)] }))
}

/// Rename in place. Refuses when the new name exists (case-only renames on
/// the same inode are allowed).
pub fn rename(path: &Path, new_name: &str) -> AppResult<(PathBuf, UndoRecord)> {
    validate_name(new_name)?;
    let parent = path.parent().ok_or_else(|| AppError::invalid("Cannot rename the root folder"))?;
    let target = parent.join(new_name);
    if target == path {
        return Ok((target, UndoRecord::Moved { pairs: vec![] }));
    }
    if let Ok(tm) = fs::symlink_metadata(&target) {
        let sm = fs::symlink_metadata(path).at(path)?;
        use std::os::unix::fs::MetadataExt;
        if !(tm.ino() == sm.ino() && tm.dev() == sm.dev()) {
            return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::AlreadyExists), &target));
        }
    }
    fs::rename(path, &target).at(path)?;
    Ok((target.clone(), UndoRecord::Moved { pairs: vec![(s(path), s(&target))] }))
}

pub fn create_symlink(target: &Path, link_dir: &Path, name: &str) -> AppResult<(PathBuf, UndoRecord)> {
    let link = child(link_dir, name)?;
    std::os::unix::fs::symlink(target, &link).at(&link)?;
    Ok((link.clone(), UndoRecord::Created { paths: vec![s(&link)] }))
}

/// Apply several renames atomically-ish: validates everything first, then
/// renames through temporary names so swaps (a→b, b→a) work and nothing is
/// overwritten. On failure the already-applied renames are rolled back.
pub fn batch_rename(items: &[(PathBuf, String)]) -> AppResult<UndoRecord> {
    let mut targets = std::collections::HashSet::new();
    let sources: std::collections::HashSet<PathBuf> = items.iter().map(|(p, _)| p.clone()).collect();
    let mut plan = Vec::new();
    for (path, name) in items {
        validate_name(name)?;
        let parent = path.parent().ok_or_else(|| AppError::invalid("Cannot rename the root folder"))?;
        let t = parent.join(name);
        if !targets.insert(t.clone()) {
            return Err(AppError::invalid(format!("Two items would be named “{name}”")));
        }
        if t != *path && t.symlink_metadata().is_ok() && !sources.contains(&t) {
            return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::AlreadyExists), &t));
        }
        if t != *path {
            plan.push((path.clone(), t));
        }
    }
    // Phase 1: move to temporary names.
    let mut staged: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new();
    let rollback = |staged: &[(PathBuf, PathBuf, PathBuf)]| {
        for (orig, tmp, _) in staged.iter().rev() {
            let _ = fs::rename(tmp, orig);
        }
    };
    for (i, (from, to)) in plan.iter().enumerate() {
        let tmp = from.with_file_name(format!(".filess-rename-{}-{i}", std::process::id()));
        if let Err(e) = fs::rename(from, &tmp) {
            rollback(&staged);
            return Err(AppError::io(e, from));
        }
        staged.push((from.clone(), tmp, to.clone()));
    }
    // Phase 2: temporary → final.
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (idx, (orig, tmp, to)) in staged.iter().enumerate() {
        if to.symlink_metadata().is_ok() {
            for (o, t) in done.iter().rev() {
                let _ = fs::rename(t, o);
            }
            rollback(&staged[idx..]);
            return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::AlreadyExists), to));
        }
        if let Err(e) = fs::rename(tmp, to) {
            for (o, t) in done.iter().rev() {
                let _ = fs::rename(t, o);
            }
            rollback(&staged[idx..]);
            return Err(AppError::io(e, to));
        }
        done.push((orig.clone(), to.clone()));
    }
    Ok(UndoRecord::Moved { pairs: done.iter().map(|(a, b)| (s(a), s(b))).collect() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_never_truncates() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("f"), "data").unwrap();
        assert_eq!(create_file(d.path(), "f").unwrap_err().kind(), "exists");
        assert_eq!(fs::read_to_string(d.path().join("f")).unwrap(), "data");
        create_folder(d.path(), "dir").unwrap();
        assert!(d.path().join("dir").is_dir());
        assert!(create_folder(d.path(), "../escape").is_err());
    }

    #[test]
    fn rename_refuses_existing() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "1").unwrap();
        fs::write(d.path().join("b"), "2").unwrap();
        assert!(rename(&d.path().join("a"), "b").is_err());
        let (p, rec) = rename(&d.path().join("a"), "c").unwrap();
        assert!(p.exists());
        assert!(matches!(rec, UndoRecord::Moved { .. }));
        // Case-only rename of the same file is allowed.
        let (p2, _) = rename(&p, "C").unwrap();
        assert!(p2.exists());
    }

    #[test]
    fn symlinks() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("t"), "1").unwrap();
        let (l, _) = create_symlink(&d.path().join("t"), d.path(), "link").unwrap();
        assert_eq!(fs::read_to_string(l).unwrap(), "1");
    }

    #[test]
    fn batch_rename_swaps_and_validates() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a");
        let b = d.path().join("b");
        fs::write(&a, "A").unwrap();
        fs::write(&b, "B").unwrap();
        batch_rename(&[(a.clone(), "b".into()), (b.clone(), "a".into())]).unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "B");
        assert_eq!(fs::read_to_string(&b).unwrap(), "A");
        // Duplicate targets rejected, nothing changed.
        assert!(batch_rename(&[(a.clone(), "x".into()), (b.clone(), "x".into())]).is_err());
        assert!(a.exists() && b.exists());
        // Existing unrelated target rejected.
        fs::write(d.path().join("c"), "C").unwrap();
        assert!(batch_rename(&[(a.clone(), "c".into())]).is_err());
        assert_eq!(fs::read_to_string(d.path().join("c")).unwrap(), "C");
    }
}

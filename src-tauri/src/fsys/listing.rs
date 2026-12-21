//! Directory listing.
//!
//! `read_dir` names are collected first, then metadata is fetched (in parallel
//! for big directories) so very large folders still load quickly.

use super::entry::FileEntry;
use crate::error::{AppError, AppResult, IoContext};
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub entries: Vec<FileEntry>,
    pub writable: bool,
    /// Entries that disappeared or could not be stat'ed while listing.
    pub skipped: u32,
}

const PARALLEL_THRESHOLD: usize = 4000;

pub fn list_dir(dir: &Path, include_hidden: bool) -> AppResult<DirListing> {
    let meta = std::fs::metadata(dir).at(dir)?;
    if !meta.is_dir() {
        return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::NotADirectory), dir));
    }
    let mut names: Vec<OsString> = Vec::new();
    for item in std::fs::read_dir(dir).at(dir)? {
        let Ok(item) = item else { continue };
        let name = item.file_name();
        if !include_hidden && name.as_encoded_bytes().first() == Some(&b'.') {
            continue;
        }
        names.push(name);
    }

    let build = |chunk: &[OsString]| -> (Vec<FileEntry>, u32) {
        let mut out = Vec::with_capacity(chunk.len());
        let mut skipped = 0;
        for name in chunk {
            let p = dir.join(name);
            match std::fs::symlink_metadata(&p) {
                Ok(m) => out.push(FileEntry::from_meta(&p, name.to_string_lossy().into_owned(), &m)),
                Err(_) => skipped += 1,
            }
        }
        (out, skipped)
    };

    let (entries, skipped) = if names.len() < PARALLEL_THRESHOLD {
        build(&names)
    } else {
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(8);
        let chunk_size = names.len().div_ceil(threads);
        std::thread::scope(|s| {
            let handles: Vec<_> = names.chunks(chunk_size).map(|c| s.spawn(move || build(c))).collect();
            let mut all = Vec::with_capacity(names.len());
            let mut skipped = 0;
            for h in handles {
                let (mut v, sk) = h.join().unwrap_or_default();
                all.append(&mut v);
                skipped += sk;
            }
            (all, skipped)
        })
    };

    Ok(DirListing { path: dir.to_string_lossy().into_owned(), entries, writable: access_ok(dir, libc::W_OK), skipped })
}

/// `access(2)` check for the real user.
pub fn access_ok(path: &Path, mode: libc::c_int) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = std::ffi::CString::new(path.as_os_str().as_bytes()) else { return false };
    unsafe { libc::access(c.as_ptr(), mode) == 0 }
}

/// Resolve a path the user typed: if it exists as a file, return its parent and
/// the file name to select.
pub fn resolve_location(path: &Path) -> AppResult<(PathBuf, Option<String>)> {
    let meta = std::fs::metadata(path).at(path)?;
    if meta.is_dir() {
        Ok((path.to_path_buf(), None))
    } else {
        let parent = path.parent().unwrap_or(Path::new("/")).to_path_buf();
        Ok((parent, path.file_name().map(|n| n.to_string_lossy().into_owned())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_with_and_without_hidden() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.txt"), "hello").unwrap();
        std::fs::write(d.path().join(".hidden"), "").unwrap();
        std::fs::create_dir(d.path().join("sub")).unwrap();
        let l = list_dir(d.path(), false).unwrap();
        assert_eq!(l.entries.len(), 2);
        let l = list_dir(d.path(), true).unwrap();
        assert_eq!(l.entries.len(), 3);
        let a = l.entries.iter().find(|e| e.name == "a.txt").unwrap();
        assert_eq!(a.size, 5);
        assert!(l.entries.iter().any(|e| e.name == "sub" && e.is_dir));
        assert!(l.writable);
    }

    #[test]
    fn large_directory_parallel() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..(PARALLEL_THRESHOLD + 123) {
            std::fs::write(d.path().join(format!("f{i}")), "").unwrap();
        }
        let l = list_dir(d.path(), false).unwrap();
        assert_eq!(l.entries.len(), PARALLEL_THRESHOLD + 123);
    }

    #[test]
    fn errors_are_friendly() {
        let e = list_dir(Path::new("/definitely/not/here"), false).unwrap_err();
        assert_eq!(e.kind(), "not_found");
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("f");
        std::fs::write(&f, "").unwrap();
        assert_eq!(list_dir(&f, false).unwrap_err().kind(), "not_dir");
    }

    #[test]
    fn resolves_file_locations() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("f.txt");
        std::fs::write(&f, "").unwrap();
        let (dir, sel) = resolve_location(&f).unwrap();
        assert_eq!(dir, d.path());
        assert_eq!(sel.as_deref(), Some("f.txt"));
    }
}

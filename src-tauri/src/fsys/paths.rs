//! Path validation and normalization helpers.
//!
//! All paths received over IPC go through [`validate_path`] so that relative
//! paths, NUL bytes and `..` traversal tricks never reach filesystem calls.

use crate::error::{AppError, AppResult};
use std::path::{Component, Path, PathBuf};

/// Expand a leading `~`, require an absolute path and normalize it lexically
/// (removing `.` and resolving `..` without touching the filesystem).
pub fn validate_path(raw: &str) -> AppResult<PathBuf> {
    if raw.is_empty() {
        return Err(AppError::invalid("Empty path"));
    }
    if raw.contains('\0') {
        return Err(AppError::invalid("Path contains a NUL byte"));
    }
    let expanded = expand_home(raw);
    if !expanded.is_absolute() {
        return Err(AppError::invalid(format!("“{raw}” is not an absolute path")));
    }
    Ok(normalize(&expanded))
}

pub fn expand_home(raw: &str) -> PathBuf {
    if raw == "~" {
        return home();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return home().join(rest);
    }
    if let Some(rest) = raw.strip_prefix("file://") {
        return PathBuf::from(percent_decode(rest));
    }
    PathBuf::from(raw)
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

/// Lexical normalization. `..` never climbs above `/`.
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::from("/");
    for comp in path.components() {
        match comp {
            Component::RootDir | Component::Prefix(_) | Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(c) => out.push(c),
        }
    }
    out
}

/// Validate a single file name supplied by the user (rename / create).
pub fn validate_name(name: &str) -> AppResult<()> {
    if name.is_empty() || name.trim().is_empty() {
        return Err(AppError::invalid("The name cannot be empty"));
    }
    if name == "." || name == ".." {
        return Err(AppError::invalid("“.” and “..” are reserved names"));
    }
    if name.contains('/') {
        return Err(AppError::invalid("Names cannot contain “/”"));
    }
    if name.contains('\0') {
        return Err(AppError::invalid("Names cannot contain NUL bytes"));
    }
    if name.len() > 255 {
        return Err(AppError::invalid("The name is too long (max 255 bytes)"));
    }
    Ok(())
}

/// Join `name` to `dir` after validating it, guaranteeing the result stays in `dir`.
pub fn child(dir: &Path, name: &str) -> AppResult<PathBuf> {
    validate_name(name)?;
    Ok(dir.join(name))
}

/// True when `inner` is `outer` itself or lies inside it (lexically).
pub fn is_within(inner: &Path, outer: &Path) -> bool {
    inner.starts_with(outer)
}

/// Produce a non-existing path next to `path` by appending “ (copy)”, “ (copy 2)”…
pub fn unique_name(path: &Path, label: &str) -> PathBuf {
    let parent = path.parent().unwrap_or(Path::new("/"));
    let file = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let (stem, ext) = split_ext(&file, path.is_dir());
    for n in 1u32.. {
        let suffix = if n == 1 { format!(" ({label})") } else { format!(" ({label} {n})") };
        let candidate = parent.join(format!("{stem}{suffix}{ext}"));
        if std::fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    unreachable!()
}

/// Produce a non-existing sibling path “name (1).ext”, “name (2).ext”…
pub fn unique_numbered(path: &Path) -> PathBuf {
    let parent = path.parent().unwrap_or(Path::new("/"));
    let file = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let is_dir = std::fs::metadata(path).map(|m| m.is_dir()).unwrap_or(false);
    let (stem, ext) = split_ext(&file, is_dir);
    for n in 1u32.. {
        let candidate = parent.join(format!("{stem} ({n}){ext}"));
        if std::fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    unreachable!()
}

/// Split “archive.tar.gz” into (“archive”, “.tar.gz”); folders have no extension.
pub fn split_ext(name: &str, is_dir: bool) -> (String, String) {
    if is_dir || name.starts_with('.') && name.matches('.').count() == 1 {
        return (name.to_string(), String::new());
    }
    let lower = name.to_lowercase();
    for multi in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
        if lower.ends_with(multi) && lower.len() > multi.len() {
            let cut = name.len() - multi.len();
            return (name[..cut].to_string(), name[cut..].to_string());
        }
    }
    match name.rfind('.') {
        Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
        _ => (name.to_string(), String::new()),
    }
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn percent_encode_path(path: &Path) -> String {
    let mut out = String::new();
    for b in path.to_string_lossy().bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_and_nul() {
        assert!(validate_path("foo/bar").is_err());
        assert!(validate_path("/a\0b").is_err());
        assert!(validate_path("").is_err());
    }

    #[test]
    fn normalizes_traversal() {
        assert_eq!(validate_path("/a/b/../c/./d").unwrap(), PathBuf::from("/a/c/d"));
        assert_eq!(validate_path("/../../etc").unwrap(), PathBuf::from("/etc"));
    }

    #[test]
    fn expands_home_and_file_uri() {
        assert_eq!(validate_path("~").unwrap(), home());
        assert_eq!(validate_path("file:///tmp/a%20b").unwrap(), PathBuf::from("/tmp/a b"));
    }

    #[test]
    fn name_validation() {
        assert!(validate_name("ok.txt").is_ok());
        assert!(validate_name("..").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"x".repeat(256)).is_err());
        assert!(child(Path::new("/tmp"), "../etc").is_err());
    }

    #[test]
    fn splits_extensions() {
        assert_eq!(split_ext("a.tar.gz", false), ("a".into(), ".tar.gz".into()));
        assert_eq!(split_ext(".bashrc", false), (".bashrc".into(), "".into()));
        assert_eq!(split_ext("photo.JPG", false), ("photo".into(), ".JPG".into()));
        assert_eq!(split_ext("dir.d", true), ("dir.d".into(), "".into()));
    }

    #[test]
    fn unique_names() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, "x").unwrap();
        let u = unique_name(&f, "copy");
        assert_eq!(u.file_name().unwrap(), "a (copy).txt");
        std::fs::write(&u, "x").unwrap();
        assert_eq!(unique_name(&f, "copy").file_name().unwrap(), "a (copy 2).txt");
    }
}

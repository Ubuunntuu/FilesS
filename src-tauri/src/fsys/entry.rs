//! The `FileEntry` model sent to the frontend, and cheap type detection.

use serde::Serialize;
use std::fs::Metadata;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;
use std::time::SystemTime;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    /// For symlinks: true when the target does not exist.
    pub broken_link: bool,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    pub modified: Option<i64>,
    pub created: Option<i64>,
    pub accessed: Option<i64>,
    pub mode: u32,
    pub hidden: bool,
    pub mime: String,
    pub kind: &'static str,
    pub uid: u32,
    pub gid: u32,
}

pub fn to_millis(t: std::io::Result<SystemTime>) -> Option<i64> {
    let t = t.ok()?;
    match t.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(d) => Some(d.as_millis() as i64),
        Err(e) => Some(-(e.duration().as_millis() as i64)),
    }
}

impl FileEntry {
    /// Build an entry. `lmeta` is the `symlink_metadata`; for symlinks the target's
    /// metadata is looked up so folders behind links behave like folders.
    pub fn from_meta(path: &Path, name: String, lmeta: &Metadata) -> Self {
        let is_symlink = lmeta.file_type().is_symlink();
        let (meta, broken) = if is_symlink {
            match std::fs::metadata(path) {
                Ok(m) => (Some(m), false),
                Err(_) => (None, true),
            }
        } else {
            (None, false)
        };
        let m = meta.as_ref().unwrap_or(lmeta);
        let is_dir = m.is_dir();
        let mime = if is_dir { "inode/directory".to_string() } else { guess_mime(&name) };
        let mut kind = classify(&mime, &name, is_dir);
        if !is_dir && kind == "other" && m.permissions().mode() & 0o111 != 0 {
            kind = "executable";
        }
        FileEntry {
            hidden: name.starts_with('.'),
            path: path.to_string_lossy().into_owned(),
            name,
            is_dir,
            is_symlink,
            broken_link: broken,
            size: if is_dir { 0 } else { m.len() },
            modified: to_millis(m.modified()),
            created: to_millis(m.created()),
            accessed: to_millis(m.accessed()),
            mode: lmeta.mode(),
            mime,
            kind,
            uid: m.uid(),
            gid: m.gid(),
        }
    }

    pub fn from_path(path: &Path) -> std::io::Result<Self> {
        let lmeta = std::fs::symlink_metadata(path)?;
        let name = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "/".to_string());
        Ok(Self::from_meta(path, name, &lmeta))
    }
}

pub fn guess_mime(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    // A few common types mime_guess does not know or gets wrong.
    let special = match lower.rsplit('.').next().unwrap_or("") {
        "rs" => Some("text/rust"),
        "ts" | "tsx" | "mts" | "cts" => Some("text/x-typescript"),
        "md" | "markdown" => Some("text/markdown"),
        "toml" => Some("application/toml"),
        "yml" | "yaml" => Some("application/yaml"),
        "go" => Some("text/x-go"),
        "kt" => Some("text/x-kotlin"),
        "desktop" => Some("application/x-desktop"),
        "appimage" => Some("application/vnd.appimage"),
        "7z" => Some("application/x-7z-compressed"),
        "rar" => Some("application/vnd.rar"),
        "tgz" => Some("application/x-compressed-tar"),
        "iso" => Some("application/x-cd-image"),
        "log" => Some("text/x-log"),
        // mime_guess maps .rpm to RealAudio ("audio/x-pn-realaudio-plugin").
        "rpm" => Some("application/x-rpm"),
        "deb" => Some("application/vnd.debian.binary-package"),
        "flatpak" => Some("application/vnd.flatpak"),
        "flatpakref" => Some("application/vnd.flatpak.ref"),
        _ => None,
    };
    if let Some(s) = special {
        return s.to_string();
    }
    if lower.ends_with(".tar.gz") {
        return "application/x-compressed-tar".into();
    }
    if !lower.contains('.') || (lower.starts_with('.') && lower.matches('.').count() == 1) {
        return "application/octet-stream".into();
    }
    mime_guess::from_path(name).first_raw().unwrap_or("application/octet-stream").to_string()
}

const CODE_EXT: &[&str] = &[
    "rs", "c", "h", "cpp", "hpp", "cc", "cxx", "py", "js", "jsx", "ts", "tsx", "mjs", "cjs", "go", "java", "kt", "rb",
    "php", "sh", "bash", "zsh", "fish", "lua", "pl", "swift", "cs", "scala", "hs", "sql", "css", "scss", "html", "htm",
    "xml", "json", "toml", "yaml", "yml", "vue", "svelte", "zig", "nim", "dart", "r", "ini", "cfg", "conf", "cmake",
    "mk", "gradle",
];

pub fn classify(mime: &str, name: &str, is_dir: bool) -> &'static str {
    if is_dir {
        return "folder";
    }
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    if CODE_EXT.contains(&ext) || matches!(lower.as_str(), "makefile" | "dockerfile" | "cmakelists.txt") {
        return "code";
    }
    if mime.starts_with("image/") {
        return "image";
    }
    if mime.starts_with("video/") {
        return "video";
    }
    if mime.starts_with("audio/") {
        return "audio";
    }
    if mime == "application/pdf" {
        return "pdf";
    }
    if matches!(
        ext,
        "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "zst" | "7z" | "rar" | "lz" | "lzma" | "rpm" | "deb" | "flatpak"
    ) {
        return "archive";
    }
    if matches!(ext, "doc" | "docx" | "odt" | "rtf" | "xls" | "xlsx" | "ods" | "ppt" | "pptx" | "odp" | "epub") {
        return "document";
    }
    if mime.starts_with("text/") || matches!(ext, "txt" | "md" | "log" | "csv") {
        return "text";
    }
    if matches!(ext, "appimage" | "run" | "bin") {
        return "executable";
    }
    "other"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classification() {
        assert_eq!(classify(&guess_mime("a.png"), "a.png", false), "image");
        assert_eq!(classify(&guess_mime("a.rs"), "a.rs", false), "code");
        assert_eq!(classify(&guess_mime("a.tar.gz"), "a.tar.gz", false), "archive");
        assert_eq!(classify(&guess_mime("a.pdf"), "a.pdf", false), "pdf");
        assert_eq!(classify(&guess_mime("notes.txt"), "notes.txt", false), "text");
        assert_eq!(classify("inode/directory", "x", true), "folder");
        assert_eq!(guess_mime("README"), "application/octet-stream");
        assert_eq!(guess_mime("FilesS-0.1.0-1.x86_64.rpm"), "application/x-rpm");
        assert_eq!(classify(&guess_mime("x.rpm"), "x.rpm", false), "archive");
        assert_eq!(classify(&guess_mime("x.deb"), "x.deb", false), "archive");
    }

    #[test]
    fn entry_for_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("t");
        std::fs::create_dir(&target).unwrap();
        let link = dir.path().join("l");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let e = FileEntry::from_path(&link).unwrap();
        assert!(e.is_symlink && e.is_dir && !e.broken_link);
        std::fs::remove_dir(&target).unwrap();
        let e = FileEntry::from_path(&link).unwrap();
        assert!(e.is_symlink && e.broken_link && !e.is_dir);
    }
}

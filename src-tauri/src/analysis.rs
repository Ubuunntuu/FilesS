//! Folder sizes, storage distribution, checksums, duplicate finding and file
//! comparison. All functions are cancellable and report progress through a
//! callback so they can run on background threads.

use crate::error::{AppError, AppResult, IoContext};
use md5::Md5;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeInfo {
    pub path: String,
    /// Sum of file lengths.
    pub apparent: u64,
    /// Allocated blocks on disk (hard links counted once).
    pub disk: u64,
    pub files: u64,
    pub dirs: u64,
    pub errors: u64,
    pub complete: bool,
}

/// Compute a folder's size without following symlinks or crossing hard-link duplicates.
pub fn folder_size(root: &Path, cancel: &AtomicBool, mut progress: impl FnMut(&SizeInfo)) -> SizeInfo {
    let mut info = SizeInfo { path: root.to_string_lossy().into_owned(), ..Default::default() };
    let mut seen: HashSet<(u64, u64)> = HashSet::new();
    let mut last = std::time::Instant::now();
    for e in walkdir::WalkDir::new(root).follow_links(false) {
        if cancel.load(Ordering::Relaxed) {
            return info;
        }
        let Ok(e) = e else {
            info.errors += 1;
            continue;
        };
        let Ok(m) = e.metadata() else {
            info.errors += 1;
            continue;
        };
        if m.is_dir() {
            info.dirs += 1;
        } else {
            info.files += 1;
        }
        if m.nlink() > 1 && !m.is_dir() && !seen.insert((m.dev(), m.ino())) {
            continue;
        }
        if m.is_file() {
            info.apparent += m.len();
        }
        info.disk += m.blocks() * 512;
        if last.elapsed().as_millis() > 200 {
            progress(&info);
            last = std::time::Instant::now();
        }
    }
    info.complete = true;
    progress(&info);
    info
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DistributionItem {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
    pub files: u64,
}

/// Size of each direct child of `dir`, largest first.
pub fn distribution(dir: &Path, cancel: &AtomicBool) -> AppResult<Vec<DistributionItem>> {
    let mut out = Vec::new();
    for item in std::fs::read_dir(dir).at(dir)?.flatten() {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        let p = item.path();
        let Ok(m) = p.symlink_metadata() else { continue };
        let (size, files) = if m.is_dir() {
            let s = folder_size(&p, cancel, |_| {});
            (s.apparent, s.files)
        } else {
            (m.len(), 1)
        };
        out.push(DistributionItem {
            name: item.file_name().to_string_lossy().into_owned(),
            path: p.to_string_lossy().into_owned(),
            size,
            is_dir: m.is_dir(),
            files,
        });
    }
    out.sort_by_key(|d| std::cmp::Reverse(d.size));
    Ok(out)
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HashAlgo {
    Md5,
    Sha256,
    Sha512,
}

enum Hasher {
    Md5(Md5),
    Sha256(Sha256),
    Sha512(Sha512),
}

impl Hasher {
    fn new(a: HashAlgo) -> Self {
        match a {
            HashAlgo::Md5 => Hasher::Md5(Md5::new()),
            HashAlgo::Sha256 => Hasher::Sha256(Sha256::new()),
            HashAlgo::Sha512 => Hasher::Sha512(Sha512::new()),
        }
    }
    fn update(&mut self, b: &[u8]) {
        match self {
            Hasher::Md5(h) => h.update(b),
            Hasher::Sha256(h) => h.update(b),
            Hasher::Sha512(h) => h.update(b),
        }
    }
    fn hex(self) -> String {
        let bytes: Vec<u8> = match self {
            Hasher::Md5(h) => h.finalize().to_vec(),
            Hasher::Sha256(h) => h.finalize().to_vec(),
            Hasher::Sha512(h) => h.finalize().to_vec(),
        };
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// Hash a file (or only its first `limit` bytes) with progress.
pub fn hash_file(
    path: &Path,
    algo: HashAlgo,
    limit: Option<u64>,
    cancel: &AtomicBool,
    mut progress: impl FnMut(u64, u64),
) -> AppResult<String> {
    let mut f = File::open(path).at(path)?;
    let meta = f.metadata().at(path)?;
    if meta.is_dir() {
        return Err(AppError::invalid("Checksums can only be calculated for files"));
    }
    let total = limit.map(|l| l.min(meta.len())).unwrap_or(meta.len());
    let mut h = Hasher::new(algo);
    let mut buf = vec![0u8; 1024 * 1024];
    let mut done = 0u64;
    let mut last = std::time::Instant::now();
    while done < total {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        let want = ((total - done) as usize).min(buf.len());
        let n = f.read(&mut buf[..want]).at(path)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        done += n as u64;
        if last.elapsed().as_millis() > 150 {
            progress(done, total);
            last = std::time::Instant::now();
        }
    }
    progress(done, total);
    Ok(h.hex())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub size: u64,
    pub hash: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DupProgress {
    pub phase: &'static str,
    pub scanned: u64,
    pub candidates: u64,
    pub hashed: u64,
}

/// Find duplicate files: group by size, narrow with a 64 KiB prefix hash,
/// confirm with a full SHA-256. Never deletes anything.
pub fn find_duplicates(
    roots: &[PathBuf],
    min_size: u64,
    include_hidden: bool,
    cancel: &AtomicBool,
    mut progress: impl FnMut(&DupProgress),
) -> AppResult<Vec<DuplicateGroup>> {
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut seen_inodes: HashSet<(u64, u64)> = HashSet::new();
    let mut p = DupProgress { phase: "scanning", scanned: 0, candidates: 0, hashed: 0 };
    for root in roots {
        let walker = walkdir::WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| include_hidden || e.depth() == 0 || !e.file_name().as_encoded_bytes().starts_with(b"."));
        for e in walker.flatten() {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Cancelled);
            }
            if !e.file_type().is_file() {
                continue;
            }
            let Ok(m) = e.metadata() else { continue };
            // Hard links to the same inode are the same file, not duplicates.
            if !seen_inodes.insert((m.dev(), m.ino())) {
                continue;
            }
            if m.len() < min_size.max(1) {
                continue;
            }
            by_size.entry(m.len()).or_default().push(e.into_path());
            p.scanned += 1;
            if p.scanned % 500 == 0 {
                progress(&p);
            }
        }
    }
    let candidates: Vec<(u64, Vec<PathBuf>)> = by_size.into_iter().filter(|(_, v)| v.len() > 1).collect();
    p.phase = "hashing";
    p.candidates = candidates.iter().map(|(_, v)| v.len() as u64).sum();
    progress(&p);

    let mut groups = Vec::new();
    for (size, paths) in candidates {
        // Stage 1: prefix hash.
        let mut by_prefix: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for path in paths {
            if let Ok(h) = hash_file(&path, HashAlgo::Sha256, Some(64 * 1024), cancel, |_, _| {}) {
                by_prefix.entry(h).or_default().push(path);
            }
        }
        // Stage 2: full hash where the prefix matched and the file is larger than the prefix.
        for (_, same) in by_prefix.into_iter().filter(|(_, v)| v.len() > 1) {
            let mut by_full: HashMap<String, Vec<String>> = HashMap::new();
            for path in same {
                if cancel.load(Ordering::Relaxed) {
                    return Err(AppError::Cancelled);
                }
                let h = hash_file(&path, HashAlgo::Sha256, None, cancel, |_, _| {})?;
                by_full.entry(h).or_default().push(path.to_string_lossy().into_owned());
                p.hashed += 1;
                progress(&p);
            }
            for (hash, mut v) in by_full.into_iter().filter(|(_, v)| v.len() > 1) {
                v.sort();
                groups.push(DuplicateGroup { size, hash, paths: v });
            }
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.size * g.paths.len() as u64));
    p.phase = "done";
    progress(&p);
    Ok(groups)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// "equal" | "insert" | "delete"
    pub tag: &'static str,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub identical: bool,
    pub text: bool,
    pub size_a: u64,
    pub size_b: u64,
    pub lines: Vec<DiffLine>,
    pub truncated: bool,
}

const COMPARE_TEXT_LIMIT: u64 = 4 * 1024 * 1024;

pub fn compare(a: &Path, b: &Path) -> AppResult<Comparison> {
    let ma = std::fs::metadata(a).at(a)?;
    let mb = std::fs::metadata(b).at(b)?;
    if ma.is_dir() || mb.is_dir() {
        return Err(AppError::invalid("Only files can be compared"));
    }
    let never = AtomicBool::new(false);
    let identical = ma.len() == mb.len()
        && hash_file(a, HashAlgo::Sha256, None, &never, |_, _| {})?
            == hash_file(b, HashAlgo::Sha256, None, &never, |_, _| {})?;
    let read_text = |p: &Path, len: u64| -> Option<String> {
        if len > COMPARE_TEXT_LIMIT {
            return None;
        }
        let bytes = std::fs::read(p).ok()?;
        if bytes.iter().take(8192).any(|&c| c == 0) {
            return None;
        }
        String::from_utf8(bytes).ok()
    };
    let (ta, tb) = (read_text(a, ma.len()), read_text(b, mb.len()));
    let mut lines = Vec::new();
    let mut truncated = false;
    let text = ta.is_some() && tb.is_some();
    if let (Some(ta), Some(tb)) = (ta, tb) {
        if !identical {
            let diff = similar::TextDiff::configure().timeout(std::time::Duration::from_secs(3)).diff_lines(&ta, &tb);
            for change in diff.iter_all_changes() {
                if lines.len() >= 20_000 {
                    truncated = true;
                    break;
                }
                let tag = match change.tag() {
                    similar::ChangeTag::Equal => "equal",
                    similar::ChangeTag::Insert => "insert",
                    similar::ChangeTag::Delete => "delete",
                };
                lines.push(DiffLine {
                    tag,
                    old_line: change.old_index().map(|i| i + 1),
                    new_line: change.new_index().map(|i| i + 1),
                    text: change.value().trim_end_matches('\n').to_string(),
                });
            }
        }
    }
    Ok(Comparison { identical, text, size_a: ma.len(), size_b: mb.len(), lines, truncated })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums_known_vectors() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("abc");
        std::fs::write(&f, "abc").unwrap();
        let no = AtomicBool::new(false);
        assert_eq!(hash_file(&f, HashAlgo::Md5, None, &no, |_, _| {}).unwrap(), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            hash_file(&f, HashAlgo::Sha256, None, &no, |_, _| {}).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(hash_file(&f, HashAlgo::Sha512, None, &no, |_, _| {}).unwrap().starts_with("ddaf35a193617aba"));
    }

    #[test]
    fn folder_sizes_skip_hardlink_duplicates() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("s")).unwrap();
        std::fs::write(d.path().join("s/a"), vec![0u8; 1000]).unwrap();
        std::fs::hard_link(d.path().join("s/a"), d.path().join("s/b")).unwrap();
        std::fs::write(d.path().join("c"), vec![0u8; 10]).unwrap();
        std::os::unix::fs::symlink(d.path(), d.path().join("s/loop")).unwrap();
        let s = folder_size(d.path(), &AtomicBool::new(false), |_| {});
        assert!(s.complete);
        assert_eq!(s.apparent, 1010);
        let dist = distribution(d.path(), &AtomicBool::new(false)).unwrap();
        assert_eq!(dist[0].name, "s");
    }

    #[test]
    fn duplicates_verified_by_hash() {
        let d = tempfile::tempdir().unwrap();
        let big = vec![7u8; 200_000];
        let mut other = big.clone();
        *other.last_mut().unwrap() = 8; // same size, same prefix, different content
        std::fs::write(d.path().join("a"), &big).unwrap();
        std::fs::write(d.path().join("b"), &big).unwrap();
        std::fs::write(d.path().join("c"), &other).unwrap();
        std::fs::write(d.path().join("e1"), "").unwrap();
        std::fs::write(d.path().join("e2"), "").unwrap();
        std::fs::hard_link(d.path().join("a"), d.path().join("a-hardlink")).unwrap();
        let g = find_duplicates(&[d.path().into()], 1, false, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].paths.len(), 2);
        assert!(g[0].paths.iter().all(|p| !p.ends_with("/c")));
        // Nothing was deleted.
        assert!(d.path().join("b").exists());
    }

    #[test]
    fn compare_text_files() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(d.path().join("b"), "one\n2\nthree\n").unwrap();
        let c = compare(&d.path().join("a"), &d.path().join("b")).unwrap();
        assert!(!c.identical && c.text);
        assert!(c.lines.iter().any(|l| l.tag == "delete" && l.text == "two"));
        assert!(c.lines.iter().any(|l| l.tag == "insert" && l.text == "2"));
        let same = compare(&d.path().join("a"), &d.path().join("a")).unwrap();
        assert!(same.identical);
    }
}

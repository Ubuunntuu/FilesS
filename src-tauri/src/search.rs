//! Recursive search with filters. Results stream back in batches and the
//! search can be cancelled at any time. Symlinks are never followed, so link
//! loops cannot cause infinite recursion. No background indexing is used.

use crate::fsys::entry::FileEntry;
use regex::Regex;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchQuery {
    pub root: PathBuf,
    /// Text to match in the name. Supports `*`/`?` globs, or a regex when `regex` is set.
    pub text: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub recursive: bool,
    pub include_hidden: bool,
    pub extensions: Vec<String>,
    /// FileEntry.kind values (image, video, folder, …).
    pub kinds: Vec<String>,
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    pub modified_after: Option<i64>,
    pub modified_before: Option<i64>,
    pub created_after: Option<i64>,
    pub created_before: Option<i64>,
    /// Only these paths qualify (pre-filtered by tag/label lookups).
    pub path_whitelist: Option<Vec<String>>,
    pub max_results: Option<usize>,
    pub max_depth: Option<usize>,
}

pub enum Matcher {
    All,
    Substring(String, bool),
    Pattern(Regex),
}

impl Matcher {
    pub fn new(q: &SearchQuery) -> Result<Self, String> {
        let text = q.text.trim();
        if text.is_empty() {
            return Ok(Matcher::All);
        }
        if q.regex {
            let re = regex::RegexBuilder::new(text)
                .case_insensitive(!q.case_sensitive)
                .size_limit(1 << 20)
                .build()
                .map_err(|e| format!("Invalid regular expression: {e}"))?;
            return Ok(Matcher::Pattern(re));
        }
        if text.contains('*') || text.contains('?') {
            let mut pat = String::from("^");
            for ch in text.chars() {
                match ch {
                    '*' => pat.push_str(".*"),
                    '?' => pat.push('.'),
                    c => pat.push_str(&regex::escape(&c.to_string())),
                }
            }
            pat.push('$');
            let re = regex::RegexBuilder::new(&pat)
                .case_insensitive(!q.case_sensitive)
                .build()
                .map_err(|e| e.to_string())?;
            return Ok(Matcher::Pattern(re));
        }
        Ok(if q.case_sensitive {
            Matcher::Substring(text.to_string(), true)
        } else {
            Matcher::Substring(text.to_lowercase(), false)
        })
    }

    pub fn is_match(&self, name: &str) -> bool {
        match self {
            Matcher::All => true,
            Matcher::Substring(s, true) => name.contains(s.as_str()),
            Matcher::Substring(s, false) => name.to_lowercase().contains(s.as_str()),
            Matcher::Pattern(re) => re.is_match(name),
        }
    }
}

fn in_range(v: Option<i64>, lo: Option<i64>, hi: Option<i64>) -> bool {
    match (v, lo, hi) {
        (_, None, None) => true,
        (None, _, _) => false,
        (Some(v), lo, hi) => lo.is_none_or(|l| v >= l) && hi.is_none_or(|h| v <= h),
    }
}

pub fn entry_matches(q: &SearchQuery, e: &FileEntry) -> bool {
    if !q.extensions.is_empty() {
        let lower = e.name.to_lowercase();
        if !q.extensions.iter().any(|x| lower.ends_with(&format!(".{}", x.trim_start_matches('.').to_lowercase()))) {
            return false;
        }
    }
    if !q.kinds.is_empty() && !q.kinds.iter().any(|k| k == e.kind) {
        return false;
    }
    if q.min_size.is_some() || q.max_size.is_some() {
        if e.is_dir {
            return false;
        }
        if q.min_size.is_some_and(|m| e.size < m) || q.max_size.is_some_and(|m| e.size > m) {
            return false;
        }
    }
    if !in_range(e.modified, q.modified_after, q.modified_before) {
        return false;
    }
    if !in_range(e.created, q.created_after, q.created_before) {
        return false;
    }
    if let Some(w) = &q.path_whitelist {
        if !w.contains(&e.path) {
            return false;
        }
    }
    true
}

/// Run a search, calling `on_batch` with result batches. Returns the number of
/// matches and whether the search finished (false when cancelled or capped).
pub fn run(
    q: &SearchQuery,
    cancel: &Arc<AtomicBool>,
    mut on_batch: impl FnMut(Vec<FileEntry>),
) -> Result<(usize, bool), String> {
    let matcher = Matcher::new(q)?;
    let max = q.max_results.unwrap_or(10_000);
    let mut batch = Vec::with_capacity(64);
    let mut found = 0usize;
    let mut last_flush = std::time::Instant::now();
    let depth = if q.recursive { q.max_depth.unwrap_or(usize::MAX) } else { 1 };
    let walker =
        walkdir::WalkDir::new(&q.root).follow_links(false).min_depth(1).max_depth(depth).into_iter().filter_entry(
            |e| q.include_hidden || e.depth() == 0 || !e.file_name().as_encoded_bytes().starts_with(b"."),
        );
    for item in walker {
        if cancel.load(Ordering::Relaxed) {
            on_batch(batch);
            return Ok((found, false));
        }
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy();
        if !matcher.is_match(&name) {
            continue;
        }
        let Ok(meta) = item.path().symlink_metadata() else { continue };
        let entry = FileEntry::from_meta(item.path(), name.into_owned(), &meta);
        if !entry_matches(q, &entry) {
            continue;
        }
        batch.push(entry);
        found += 1;
        if batch.len() >= 200 || last_flush.elapsed().as_millis() > 150 {
            on_batch(std::mem::take(&mut batch));
            last_flush = std::time::Instant::now();
        }
        if found >= max {
            on_batch(batch);
            return Ok((found, false));
        }
    }
    on_batch(batch);
    Ok((found, true))
}

/// Filter a single directory listing without recursion (used by tests and
/// instant filtering of the current folder on the backend side).
pub fn filter_dir(dir: &Path, q: &SearchQuery) -> Result<Vec<FileEntry>, String> {
    let mut out = Vec::new();
    let mut q2 = q.clone();
    q2.root = dir.to_path_buf();
    q2.recursive = false;
    run(&q2, &Arc::new(AtomicBool::new(false)), |b| out.extend(b))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("a/b")).unwrap();
        std::fs::write(d.path().join("report.PDF"), vec![0u8; 5000]).unwrap();
        std::fs::write(d.path().join("a/photo.jpg"), vec![0u8; 100]).unwrap();
        std::fs::write(d.path().join("a/b/notes.txt"), "hi").unwrap();
        std::fs::write(d.path().join("a/.secret.txt"), "hi").unwrap();
        // A symlink loop must not hang the search.
        std::os::unix::fs::symlink(d.path(), d.path().join("a/b/loop")).unwrap();
        d
    }

    fn search(q: SearchQuery) -> Vec<String> {
        let mut v = Vec::new();
        run(&q, &Arc::new(AtomicBool::new(false)), |b| v.extend(b.into_iter().map(|e| e.name))).unwrap();
        v.sort();
        v
    }

    #[test]
    fn substring_recursive_and_hidden() {
        let d = setup();
        let q = SearchQuery { root: d.path().into(), text: "TXT".into(), recursive: true, ..Default::default() };
        assert_eq!(search(q.clone()), vec!["notes.txt"]);
        let q = SearchQuery { include_hidden: true, ..q };
        assert_eq!(search(q), vec![".secret.txt", "notes.txt"]);
    }

    #[test]
    fn non_recursive() {
        let d = setup();
        let q = SearchQuery { root: d.path().into(), text: "".into(), recursive: false, ..Default::default() };
        assert_eq!(search(q), vec!["a", "report.PDF"]);
    }

    #[test]
    fn glob_regex_and_filters() {
        let d = setup();
        let base = SearchQuery { root: d.path().into(), recursive: true, ..Default::default() };
        assert_eq!(search(SearchQuery { text: "*.jpg".into(), ..base.clone() }), vec!["photo.jpg"]);
        assert_eq!(search(SearchQuery { text: "^re.*f$".into(), regex: true, ..base.clone() }), vec!["report.PDF"]);
        assert_eq!(search(SearchQuery { extensions: vec!["pdf".into()], ..base.clone() }), vec!["report.PDF"]);
        assert_eq!(search(SearchQuery { kinds: vec!["image".into()], ..base.clone() }), vec!["photo.jpg"]);
        assert_eq!(search(SearchQuery { min_size: Some(1000), ..base.clone() }), vec!["report.PDF"]);
        assert_eq!(search(SearchQuery { max_size: Some(10), ..base.clone() }), vec!["notes.txt"]);
        let future = i64::MAX / 2;
        assert!(search(SearchQuery { modified_after: Some(future), ..base.clone() }).is_empty());
        assert!(Matcher::new(&SearchQuery { text: "(".into(), regex: true, ..Default::default() }).is_err());
    }

    #[test]
    fn cancellation() {
        let d = setup();
        let cancel = Arc::new(AtomicBool::new(true));
        let q = SearchQuery { root: d.path().into(), recursive: true, ..Default::default() };
        let (_, finished) = run(&q, &cancel, |_| {}).unwrap();
        assert!(!finished);
    }

    #[test]
    fn result_cap() {
        let d = setup();
        let q = SearchQuery { root: d.path().into(), recursive: true, max_results: Some(2), ..Default::default() };
        let (n, finished) = run(&q, &Arc::new(AtomicBool::new(false)), |_| {}).unwrap();
        assert_eq!(n, 2);
        assert!(!finished);
    }
}

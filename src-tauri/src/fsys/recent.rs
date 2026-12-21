//! Recent files, read from the freedesktop `recently-used.xbel` shared by all
//! desktop applications.

use super::entry::FileEntry;
use super::paths::percent_decode;
use std::path::{Path, PathBuf};

pub fn xbel_path() -> PathBuf {
    dirs::data_dir().unwrap_or_else(|| super::paths::home().join(".local/share")).join("recently-used.xbel")
}

/// Parse bookmark `href` and `modified` attributes. The file is simple and
/// machine-written, so a small attribute scanner is sufficient and avoids an
/// XML dependency.
pub fn parse_xbel(xml: &str) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    for chunk in xml.split("<bookmark ").skip(1) {
        let head = chunk.split('>').next().unwrap_or("");
        let attr = |name: &str| -> Option<String> {
            let key = format!("{name}=\"");
            let start = head.find(&key)? + key.len();
            let end = head[start..].find('"')? + start;
            Some(head[start..end].to_string())
        };
        let Some(href) = attr("href") else { continue };
        let Some(rest) = href.strip_prefix("file://") else { continue };
        let path = PathBuf::from(percent_decode(&unescape(rest)));
        let when = attr("modified").or_else(|| attr("visited")).unwrap_or_default();
        out.push((path, when));
    }
    out
}

fn unescape(s: &str) -> String {
    s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'")
}

pub fn recent_files(limit: usize) -> Vec<FileEntry> {
    let Ok(xml) = std::fs::read_to_string(xbel_path()) else { return Vec::new() };
    let mut items = parse_xbel(&xml);
    // ISO-8601 timestamps sort lexicographically.
    items.sort_by(|a, b| b.1.cmp(&a.1));
    let mut seen = std::collections::HashSet::new();
    items
        .into_iter()
        .filter(|(p, _)| seen.insert(p.clone()))
        .filter_map(|(p, _)| FileEntry::from_path(Path::new(&p)).ok())
        .take(limit)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bookmarks() {
        let xml = r#"<?xml version="1.0"?><xbel version="1.0">
<bookmark href="file:///home/u/a%20b.txt" added="2024-01-01T00:00:00Z" modified="2024-01-02T00:00:00Z" visited="x"><info/></bookmark>
<bookmark href="https://example.com" modified="2024"></bookmark>
<bookmark href="file:///tmp/x&amp;y" modified="2023-01-01T00:00:00Z"></bookmark></xbel>"#;
        let v = parse_xbel(xml);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].0, PathBuf::from("/home/u/a b.txt"));
        assert_eq!(v[0].1, "2024-01-02T00:00:00Z");
        assert_eq!(v[1].0, PathBuf::from("/tmp/x&y"));
    }
}

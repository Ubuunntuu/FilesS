//! Persistent state: settings, sessions and per-file metadata (color labels and tags).
//!
//! Settings are owned by the frontend (typed schema with defaults); the backend
//! stores them as JSON atomically. Labels/tags live in a small JSON database
//! that follows files when FilesS moves or renames them.

use crate::error::{AppError, AppResult, IoContext};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub fn config_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| crate::fsys::paths::home().join(".config")).join("filess")
}

pub fn data_dir() -> PathBuf {
    dirs::data_dir().unwrap_or_else(|| crate::fsys::paths::home().join(".local/share")).join("filess")
}

pub fn write_atomic(p: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).at(parent)?;
    }
    let tmp = p.with_extension(format!("tmp{}", std::process::id()));
    std::fs::write(&tmp, bytes).at(&tmp)?;
    std::fs::rename(&tmp, p).at(p)
}

const MAX_DOC: usize = 8 * 1024 * 1024;

/// Load a JSON document (settings.json, session.json…). Corrupt files are
/// moved aside instead of crashing or being silently overwritten.
pub fn load_doc(name: &str) -> serde_json::Value {
    let p = config_dir().join(format!("{name}.json"));
    match std::fs::read(&p) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => {
                let _ = std::fs::rename(&p, p.with_extension("json.corrupt"));
                serde_json::Value::Null
            }
        },
        Err(_) => serde_json::Value::Null,
    }
}

pub fn save_doc(name: &str, value: &serde_json::Value) -> AppResult<()> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::invalid("Invalid document name"));
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| AppError::other(e.to_string()))?;
    if bytes.len() > MAX_DOC {
        return Err(AppError::invalid("Settings document too large"));
    }
    write_atomic(&config_dir().join(format!("{name}.json")), &bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagDef {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct MetaDb {
    version: u32,
    labels: BTreeMap<String, String>,
    tags: BTreeMap<String, BTreeSet<String>>,
    tag_defs: Vec<TagDef>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub label: Option<String>,
    pub tags: Vec<String>,
}

pub struct MetaStore {
    path: PathBuf,
    db: Mutex<MetaDb>,
}

pub const LABEL_COLORS: &[&str] = &["red", "orange", "yellow", "green", "blue", "purple", "gray"];

impl MetaStore {
    pub fn open(path: PathBuf) -> Self {
        let db = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { path, db: Mutex::new(db) }
    }

    pub fn default_location() -> PathBuf {
        data_dir().join("metadata.json")
    }

    fn save(&self, db: &MetaDb) -> AppResult<()> {
        let bytes = serde_json::to_vec(db).map_err(|e| AppError::other(e.to_string()))?;
        write_atomic(&self.path, &bytes)
    }

    pub fn for_paths(&self, paths: &[String]) -> BTreeMap<String, FileMeta> {
        let db = self.db.lock();
        let mut out = BTreeMap::new();
        for p in paths {
            let label = db.labels.get(p).cloned();
            let tags: Vec<String> = db.tags.get(p).map(|t| t.iter().cloned().collect()).unwrap_or_default();
            if label.is_some() || !tags.is_empty() {
                out.insert(p.clone(), FileMeta { label, tags });
            }
        }
        out
    }

    /// Metadata for all direct children of `dir`.
    pub fn for_dir(&self, dir: &str) -> BTreeMap<String, FileMeta> {
        let db = self.db.lock();
        let prefix = if dir.ends_with('/') { dir.to_string() } else { format!("{dir}/") };
        let is_child = |p: &str| p.strip_prefix(&prefix).is_some_and(|rest| !rest.is_empty() && !rest.contains('/'));
        let mut out: BTreeMap<String, FileMeta> = BTreeMap::new();
        for (p, l) in db.labels.range(prefix.clone()..).take_while(|(p, _)| p.starts_with(&prefix)) {
            if is_child(p) {
                out.entry(p.clone()).or_default().label = Some(l.clone());
            }
        }
        for (p, t) in db.tags.range(prefix.clone()..).take_while(|(p, _)| p.starts_with(&prefix)) {
            if is_child(p) && !t.is_empty() {
                out.entry(p.clone()).or_default().tags = t.iter().cloned().collect();
            }
        }
        out
    }

    pub fn set_label(&self, paths: &[String], color: Option<String>) -> AppResult<()> {
        if let Some(c) = &color {
            if !LABEL_COLORS.contains(&c.as_str()) {
                return Err(AppError::invalid("Unknown label color"));
            }
        }
        let mut db = self.db.lock();
        for p in paths {
            match &color {
                Some(c) => {
                    db.labels.insert(p.clone(), c.clone());
                }
                None => {
                    db.labels.remove(p);
                }
            }
        }
        self.save(&db)
    }

    pub fn set_tag(&self, paths: &[String], tag: &str, on: bool) -> AppResult<()> {
        let tag = tag.trim();
        if tag.is_empty() || tag.len() > 64 {
            return Err(AppError::invalid("Tag names must be 1–64 characters"));
        }
        let mut db = self.db.lock();
        if on && !db.tag_defs.iter().any(|t| t.name == tag) {
            db.tag_defs.push(TagDef { name: tag.to_string(), color: "blue".into() });
        }
        for p in paths {
            if on {
                db.tags.entry(p.clone()).or_default().insert(tag.to_string());
            } else if let Some(set) = db.tags.get_mut(p) {
                set.remove(tag);
                if set.is_empty() {
                    db.tags.remove(p);
                }
            }
        }
        self.save(&db)
    }

    pub fn tag_defs(&self) -> Vec<(TagDef, usize)> {
        let db = self.db.lock();
        db.tag_defs.iter().map(|d| (d.clone(), db.tags.values().filter(|s| s.contains(&d.name)).count())).collect()
    }

    pub fn upsert_tag(&self, old_name: Option<&str>, def: TagDef) -> AppResult<()> {
        let name = def.name.trim().to_string();
        if name.is_empty() || name.len() > 64 {
            return Err(AppError::invalid("Tag names must be 1–64 characters"));
        }
        let mut db = self.db.lock();
        match old_name {
            Some(old) if old != name => {
                if db.tag_defs.iter().any(|t| t.name == name) {
                    return Err(AppError::invalid(format!("A tag named “{name}” already exists")));
                }
                for set in db.tags.values_mut() {
                    if set.remove(old) {
                        set.insert(name.clone());
                    }
                }
                if let Some(t) = db.tag_defs.iter_mut().find(|t| t.name == old) {
                    *t = TagDef { name, color: def.color };
                }
            }
            _ => {
                if let Some(t) = db.tag_defs.iter_mut().find(|t| t.name == name) {
                    t.color = def.color;
                } else {
                    db.tag_defs.push(TagDef { name, color: def.color });
                }
            }
        }
        self.save(&db)
    }

    pub fn delete_tag(&self, name: &str) -> AppResult<()> {
        let mut db = self.db.lock();
        db.tag_defs.retain(|t| t.name != name);
        for set in db.tags.values_mut() {
            set.remove(name);
        }
        db.tags.retain(|_, s| !s.is_empty());
        self.save(&db)
    }

    /// Paths carrying a tag and/or label (for search and filtering).
    pub fn paths_with(&self, tag: Option<&str>, label: Option<&str>) -> Vec<String> {
        let db = self.db.lock();
        let mut set: BTreeSet<String> = BTreeSet::new();
        if let Some(t) = tag {
            set.extend(db.tags.iter().filter(|(_, s)| s.contains(t)).map(|(p, _)| p.clone()));
        }
        if let Some(l) = label {
            let lab: BTreeSet<String> = db.labels.iter().filter(|(_, c)| *c == l).map(|(p, _)| p.clone()).collect();
            set = if tag.is_some() { set.intersection(&lab).cloned().collect() } else { lab };
        }
        set.into_iter().collect()
    }

    fn remap(map_keys: Vec<String>, from: &str, to: &str) -> Vec<(String, String)> {
        let prefix = format!("{from}/");
        map_keys
            .into_iter()
            .filter_map(|k| {
                if k == from {
                    Some((k, to.to_string()))
                } else {
                    k.strip_prefix(&prefix).map(|rest| (k.clone(), format!("{to}/{rest}")))
                }
            })
            .collect()
    }

    /// Follow files that were moved or renamed by FilesS.
    pub fn moved(&self, pairs: &[(String, String)]) {
        let mut db = self.db.lock();
        let mut changed = false;
        for (from, to) in pairs {
            for (old, new) in Self::remap(db.labels.keys().cloned().collect(), from, to) {
                if let Some(v) = db.labels.remove(&old) {
                    db.labels.insert(new, v);
                    changed = true;
                }
            }
            for (old, new) in Self::remap(db.tags.keys().cloned().collect(), from, to) {
                if let Some(v) = db.tags.remove(&old) {
                    db.tags.insert(new, v);
                    changed = true;
                }
            }
        }
        if changed {
            let _ = self.save(&db);
        }
    }

    /// Forget metadata of permanently deleted files.
    pub fn removed(&self, paths: &[String]) {
        let mut db = self.db.lock();
        let before = db.labels.len() + db.tags.len();
        for p in paths {
            let prefix = format!("{p}/");
            db.labels.retain(|k, _| k != p && !k.starts_with(&prefix));
            db.tags.retain(|k, _| k != p && !k.starts_with(&prefix));
        }
        if before != db.labels.len() + db.tags.len() {
            let _ = self.save(&db);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_tags_and_moves() {
        let d = tempfile::tempdir().unwrap();
        let s = MetaStore::open(d.path().join("m.json"));
        s.set_label(&["/a/x".into(), "/a/sub/y".into()], Some("red".into())).unwrap();
        s.set_tag(&["/a/x".into()], "work", true).unwrap();
        assert!(s.set_label(&["/a".into()], Some("chartreuse".into())).is_err());
        let m = s.for_dir("/a");
        assert_eq!(m.len(), 1);
        assert_eq!(m["/a/x"].label.as_deref(), Some("red"));
        assert_eq!(m["/a/x"].tags, vec!["work"]);
        assert_eq!(s.paths_with(Some("work"), None), vec!["/a/x"]);
        assert_eq!(s.paths_with(None, Some("red")).len(), 2);
        assert_eq!(s.paths_with(Some("work"), Some("red")), vec!["/a/x"]);

        s.moved(&[("/a".into(), "/b".into())]);
        assert!(s.for_dir("/a").is_empty());
        assert_eq!(s.for_dir("/b/sub")["/b/sub/y"].label.as_deref(), Some("red"));

        // Persistence.
        let s2 = MetaStore::open(d.path().join("m.json"));
        assert_eq!(s2.for_paths(&["/b/x".into()])["/b/x"].tags, vec!["work"]);

        s2.upsert_tag(Some("work"), TagDef { name: "job".into(), color: "green".into() }).unwrap();
        assert_eq!(s2.for_paths(&["/b/x".into()])["/b/x"].tags, vec!["job"]);
        s2.delete_tag("job").unwrap();
        assert!(s2.for_paths(&["/b/x".into()])["/b/x"].tags.is_empty());
        s2.removed(&["/b".into()]);
        assert!(s2.for_dir("/b").is_empty());
    }

    #[test]
    fn prefix_not_confused_with_sibling() {
        let d = tempfile::tempdir().unwrap();
        let s = MetaStore::open(d.path().join("m.json"));
        s.set_label(&["/ab/c".into()], Some("blue".into())).unwrap();
        s.moved(&[("/a".into(), "/z".into())]);
        assert!(s.for_dir("/ab").contains_key("/ab/c"));
    }
}

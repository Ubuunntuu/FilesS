//! Settings and metadata persistence, isolated from the real user config by
//! pointing the XDG directories at a temporary folder. Everything runs in a
//! single test because environment variables are process-global.

use filess_lib::store::{config_dir, load_doc, save_doc, MetaStore};
use serde_json::json;

#[test]
fn settings_and_metadata_persist() {
    let d = tempfile::tempdir().unwrap();
    std::env::set_var("XDG_CONFIG_HOME", d.path().join("config"));
    std::env::set_var("XDG_DATA_HOME", d.path().join("data"));
    assert!(config_dir().starts_with(d.path()));

    // Missing document → null; round trip; atomic write leaves no temp files.
    assert!(load_doc("settings").is_null());
    let doc = json!({ "version": 1, "general": { "theme": "dark" }, "shortcuts": { "trash": "Delete" } });
    save_doc("settings", &doc).unwrap();
    assert_eq!(load_doc("settings"), doc);
    let names: Vec<_> = std::fs::read_dir(config_dir()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, vec![std::ffi::OsString::from("settings.json")]);

    // Invalid names can't escape the config dir.
    assert!(save_doc("../evil", &doc).is_err());
    assert!(save_doc("a/b", &doc).is_err());

    // A corrupt file is moved aside, never silently overwritten.
    std::fs::write(config_dir().join("session.json"), "{ not json").unwrap();
    assert!(load_doc("session").is_null());
    assert!(config_dir().join("session.json.corrupt").exists());

    // Labels/tags survive reopening and follow moves.
    let db = d.path().join("data/filess/metadata.json");
    let m = MetaStore::open(db.clone());
    m.set_label(&["/x/a".into()], Some("red".into())).unwrap();
    m.set_tag(&["/x/a".into(), "/x/b".into()], "work", true).unwrap();
    let m = MetaStore::open(db.clone());
    let got = m.for_paths(&["/x/a".into(), "/x/b".into()]);
    assert_eq!(got["/x/a"].label.as_deref(), Some("red"));
    assert_eq!(got["/x/b"].tags, vec!["work".to_string()]);
    m.moved(&[("/x".into(), "/y".into())]);
    let m = MetaStore::open(db);
    let got = m.for_dir("/y");
    assert_eq!(got["/y/a"].label.as_deref(), Some("red"));
    m.removed(&["/y/a".into()]);
    assert!(!m.for_paths(&["/y/a".into()]).contains_key("/y/a"));
}

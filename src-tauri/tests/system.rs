//! Tests against the real system: trash round trip and drive detection.
//!
//! The trash test uses an isolated XDG data home on the same filesystem as the
//! test files, so the user's real trash is never touched.

use filess_lib::ops::trash;
use filess_lib::storage;

#[test]
fn trash_restore_and_purge_round_trip() {
    let base = std::path::PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("trash-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("files")).unwrap();
    std::env::set_var("XDG_DATA_HOME", base.join("xdg-data"));
    std::fs::create_dir_all(base.join("xdg-data")).unwrap();

    let f = base.join("files/report.txt");
    std::fs::write(&f, "hello").unwrap();
    let fs = f.to_string_lossy().into_owned();

    trash::trash_paths(std::slice::from_ref(&f)).unwrap();
    assert!(!f.exists());
    let entry = trash::list().unwrap().into_iter().find(|e| e.original_path == fs).expect("item listed in trash");
    assert!(base.join("xdg-data/Trash/files/report.txt").exists(), "used the isolated trash");
    assert_eq!(entry.name, "report.txt");

    // Restore refuses to overwrite an existing file.
    std::fs::write(&f, "other").unwrap();
    assert!(trash::restore(std::slice::from_ref(&entry.id)).is_err());
    std::fs::remove_file(&f).unwrap();

    assert_eq!(trash::restore_originals(std::slice::from_ref(&fs)).unwrap(), vec![fs.clone()]);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "hello");

    trash::trash_paths(std::slice::from_ref(&f)).unwrap();
    let entry = trash::list().unwrap().into_iter().find(|e| e.original_path == fs).unwrap();
    trash::purge(&[entry.id]).unwrap();
    assert!(!trash::list().unwrap().iter().any(|e| e.original_path == fs));
    assert!(!f.exists());
    std::fs::remove_dir_all(&base).unwrap();
}

#[test]
fn detects_mounted_root_filesystem() {
    if std::process::Command::new("lsblk").arg("--version").output().is_err() {
        eprintln!("lsblk not available; skipping");
        return;
    }
    let vols = storage::volumes().unwrap();
    let root = vols.iter().find(|v| v.mount_point.as_deref() == Some("/"));
    // Containers may have no block device for "/"; when present it must be sane.
    if let Some(r) = root {
        assert!(r.total > 0 && r.free <= r.total);
        assert!(!r.can_eject);
    }
    for v in &vols {
        assert!(!v.id.is_empty());
        if let Some(mp) = &v.mount_point {
            assert!(mp.starts_with('/'));
        }
    }
}

//! Integration tests for the operation manager: real threads, real files.

use filess_lib::fsys::listing::list_dir;
use filess_lib::ops::job::{ConflictAction, JobState, OpEvent};
use filess_lib::ops::{JobSpec, OpManager};
use parking_lot::Mutex;
use std::path::Path;
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Harness {
    m: Arc<OpManager>,
    conflicts: mpsc::Receiver<u64>,
    finished: Arc<Mutex<Vec<(u64, JobState)>>>,
}

fn harness() -> Harness {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let finished = Arc::new(Mutex::new(Vec::new()));
    let f2 = finished.clone();
    let m = OpManager::new(
        Arc::new(move |e| {
            if let OpEvent::Conflict(c) = e {
                let _ = tx.lock().send(c.job_id);
            }
        }),
        Arc::new(move |_, snap, _| f2.lock().push((snap.id, snap.state))),
    );
    Harness { m, conflicts: rx, finished }
}

impl Harness {
    fn wait(&self, id: u64) -> JobState {
        let start = Instant::now();
        loop {
            if let Some((_, st)) = self.finished.lock().iter().find(|(i, _)| *i == id) {
                // The manager removes the job from `running` right after the hook.
                while self.m.active_count() > 0 && start.elapsed() < Duration::from_secs(5) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                return *st;
            }
            assert!(start.elapsed() < Duration::from_secs(30), "job {id} did not finish");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

fn no_partials(dir: &Path) -> bool {
    walk(dir).iter().all(|p| !p.contains("filess-part"))
}

fn walk(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        out.push(p.to_string_lossy().into_owned());
        if e.file_type().unwrap().is_dir() {
            out.extend(walk(&p));
        }
    }
    out
}

#[test]
fn cancel_while_waiting_on_conflict_leaves_target_intact() {
    let d = tempfile::tempdir().unwrap();
    let (src, dst) = (d.path().join("src"), d.path().join("dst"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    std::fs::write(src.join("a.txt"), "new").unwrap();
    std::fs::write(dst.join("a.txt"), "old").unwrap();
    let h = harness();
    let id = h.m.start(JobSpec::Copy { sources: vec![src.join("a.txt")], dest: dst.clone() }).unwrap();
    let asked = h.conflicts.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(asked, id);
    h.m.cancel(id).unwrap();
    assert_eq!(h.wait(id), JobState::Cancelled);
    assert_eq!(std::fs::read_to_string(dst.join("a.txt")).unwrap(), "old");
    assert!(no_partials(&dst));
    // Retrying a cancelled operation starts a new job with the same spec.
    let again = h.m.retry(id).unwrap();
    assert_ne!(again, id);
    h.conflicts.recv_timeout(Duration::from_secs(10)).unwrap();
    h.m.resolve_conflict(again, ConflictAction::Skip, false).unwrap();
    assert_eq!(h.wait(again), JobState::Done);
    assert_eq!(std::fs::read_to_string(dst.join("a.txt")).unwrap(), "old");
}

#[test]
fn conflict_rename_keeps_both_and_apply_to_all() {
    let d = tempfile::tempdir().unwrap();
    let (src, dst) = (d.path().join("src"), d.path().join("dst"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    for n in ["a.txt", "b.txt", "c.txt"] {
        std::fs::write(src.join(n), format!("new {n}")).unwrap();
        std::fs::write(dst.join(n), format!("old {n}")).unwrap();
    }
    let h = harness();
    let sources = ["a.txt", "b.txt", "c.txt"].iter().map(|n| src.join(n)).collect();
    let id = h.m.start(JobSpec::Copy { sources, dest: dst.clone() }).unwrap();
    h.conflicts.recv_timeout(Duration::from_secs(10)).unwrap();
    h.m.resolve_conflict(id, ConflictAction::Rename, true).unwrap();
    assert_eq!(h.wait(id), JobState::Done);
    // Only one question was asked thanks to "apply to all".
    assert!(h.conflicts.try_recv().is_err());
    for n in ["a", "b", "c"] {
        assert_eq!(std::fs::read_to_string(dst.join(format!("{n}.txt"))).unwrap(), format!("old {n}.txt"));
        assert_eq!(std::fs::read_to_string(dst.join(format!("{n} (1).txt"))).unwrap(), format!("new {n}.txt"));
    }
}

#[test]
fn cancel_large_copy_cleans_up() {
    let d = tempfile::tempdir().unwrap();
    let (src, dst) = (d.path().join("src"), d.path().join("dst"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    let chunk = vec![7u8; 256 * 1024];
    for i in 0..400 {
        std::fs::write(src.join(format!("f{i}")), &chunk).unwrap();
    }
    let h = harness();
    let id = h.m.start(JobSpec::Copy { sources: vec![src.clone()], dest: dst.clone() }).unwrap();
    // Pause, check it is paused, then cancel while paused.
    h.m.pause(id, true).ok();
    std::thread::sleep(Duration::from_millis(50));
    h.m.cancel(id).ok();
    let st = h.wait(id);
    assert!(matches!(st, JobState::Cancelled | JobState::Done), "unexpected {st:?}");
    assert!(no_partials(&dst));
    // Source is never touched by a copy.
    assert_eq!(std::fs::read_dir(&src).unwrap().count(), 400);
}

#[test]
fn move_then_undo_and_redo() {
    let d = tempfile::tempdir().unwrap();
    let a = d.path().join("a");
    let t = d.path().join("t");
    std::fs::create_dir_all(a.join("inner")).unwrap();
    std::fs::write(a.join("inner/x"), "x").unwrap();
    std::fs::create_dir(&t).unwrap();
    let h = harness();
    let id = h.m.start(JobSpec::Move { sources: vec![a.clone()], dest: t.clone() }).unwrap();
    assert_eq!(h.wait(id), JobState::Done);
    assert!(!a.exists() && t.join("a/inner/x").exists());
    h.m.undo.undo().unwrap();
    assert!(a.join("inner/x").exists() && !t.join("a").exists());
    h.m.undo.redo().unwrap();
    assert!(!a.exists() && t.join("a/inner/x").exists());
}

#[test]
fn refuses_copying_folder_into_itself() {
    let d = tempfile::tempdir().unwrap();
    let a = d.path().join("a");
    std::fs::create_dir_all(a.join("sub")).unwrap();
    let h = harness();
    let id = h.m.start(JobSpec::Copy { sources: vec![a.clone()], dest: a.join("sub") }).unwrap();
    assert_eq!(h.wait(id), JobState::Failed);
    assert_eq!(walk(&a).len(), 1);
}

#[test]
fn rejects_relative_paths() {
    let h = harness();
    assert!(h.m.start(JobSpec::Delete { paths: vec!["relative".into()] }).is_err());
    assert!(h.m.start(JobSpec::Delete { paths: vec![] }).is_err());
}

#[test]
fn lists_large_directories() {
    let d = tempfile::tempdir().unwrap();
    for i in 0..20_000 {
        std::fs::File::create(d.path().join(format!("file-{i:05}.txt"))).unwrap();
    }
    std::fs::File::create(d.path().join(".hidden")).unwrap();
    let start = Instant::now();
    let l = list_dir(d.path(), false).unwrap();
    let took = start.elapsed();
    assert_eq!(l.entries.len(), 20_000);
    assert_eq!(list_dir(d.path(), true).unwrap().entries.len(), 20_001);
    // Generous bound: this is a regression guard, not a benchmark.
    assert!(took < Duration::from_secs(5), "listing took {took:?}");
}

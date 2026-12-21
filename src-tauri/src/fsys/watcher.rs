//! Directory change notifications (inotify via `notify`), debounced.
//!
//! Panels register the directory they show; changes are coalesced and the
//! callback receives the list of affected directories at most once per
//! debounce interval. Watches are reference counted and removed when the last
//! panel showing a directory navigates away, so no watches leak.

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

type Callback = Arc<dyn Fn(Vec<String>) + Send + Sync>;

pub struct DirWatcher {
    watcher: Mutex<Option<RecommendedWatcher>>,
    refs: Mutex<HashMap<PathBuf, usize>>,
    pending: Arc<Mutex<HashSet<PathBuf>>>,
    pub debounce_ms: Arc<AtomicU64>,
    pub enabled: AtomicBool,
}

impl DirWatcher {
    pub fn new(callback: Callback) -> Arc<Self> {
        let pending: Arc<Mutex<HashSet<PathBuf>>> = Arc::default();
        let debounce_ms = Arc::new(AtomicU64::new(200));
        let (tx, rx) = std::sync::mpsc::channel::<()>();

        let p2 = pending.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(ev) = res else { return };
            if matches!(ev.kind, notify::EventKind::Access(_)) {
                return;
            }
            let mut set = p2.lock();
            for path in ev.paths {
                if let Some(parent) = path.parent() {
                    set.insert(parent.to_path_buf());
                }
                set.insert(path);
            }
            drop(set);
            let _ = tx.send(());
        })
        .ok();

        // Flusher: wakes only when events arrive (no polling), then waits the
        // debounce window so bursts produce a single refresh.
        let p3 = pending.clone();
        let d2 = debounce_ms.clone();
        std::thread::Builder::new()
            .name("fs-watch-flush".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    std::thread::sleep(Duration::from_millis(d2.load(Ordering::Relaxed)));
                    while rx.try_recv().is_ok() {}
                    let dirs: Vec<String> = p3.lock().drain().map(|p| p.to_string_lossy().into_owned()).collect();
                    if !dirs.is_empty() {
                        callback(dirs);
                    }
                }
            })
            .expect("spawn watcher thread");

        Arc::new(Self {
            watcher: Mutex::new(watcher),
            refs: Mutex::default(),
            pending,
            debounce_ms,
            enabled: AtomicBool::new(true),
        })
    }

    pub fn watch(&self, dir: &Path) {
        if !self.enabled.load(Ordering::Relaxed) {
            return;
        }
        let mut refs = self.refs.lock();
        let count = refs.entry(dir.to_path_buf()).or_insert(0);
        if *count == 0 {
            if let Some(w) = self.watcher.lock().as_mut() {
                if w.watch(dir, RecursiveMode::NonRecursive).is_err() {
                    refs.remove(dir);
                    return;
                }
            }
        }
        *refs.get_mut(dir).unwrap() += 1;
    }

    pub fn unwatch(&self, dir: &Path) {
        let mut refs = self.refs.lock();
        if let Some(count) = refs.get_mut(dir) {
            *count -= 1;
            if *count == 0 {
                refs.remove(dir);
                if let Some(w) = self.watcher.lock().as_mut() {
                    let _ = w.unwatch(dir);
                }
            }
        }
    }

    pub fn unwatch_all(&self) {
        let mut refs = self.refs.lock();
        if let Some(w) = self.watcher.lock().as_mut() {
            for dir in refs.keys() {
                let _ = w.unwatch(dir);
            }
        }
        refs.clear();
        self.pending.lock().clear();
    }

    pub fn watched_count(&self) -> usize {
        self.refs.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn reports_changes_and_refcounts() {
        let d = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let w = DirWatcher::new(Arc::new(move |dirs| {
            let _ = tx.lock().send(dirs);
        }));
        w.debounce_ms.store(50, Ordering::Relaxed);
        w.watch(d.path());
        w.watch(d.path());
        assert_eq!(w.watched_count(), 1);
        std::fs::write(d.path().join("new.txt"), "x").unwrap();
        let dirs = rx.recv_timeout(Duration::from_secs(5)).expect("change event");
        assert!(dirs.iter().any(|p| Path::new(p) == d.path()));
        w.unwatch(d.path());
        assert_eq!(w.watched_count(), 1);
        w.unwatch(d.path());
        assert_eq!(w.watched_count(), 0);
    }
}

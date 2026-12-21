//! File operation manager: runs long operations on background threads with
//! progress, pause/resume, cancellation, conflict prompts, retry and history.

pub mod job;
pub mod simple;
pub mod transfer;
pub mod trash;
pub mod undo;

use crate::archive::{self, ArchiveFormat};
use crate::error::{AppError, AppResult};
use job::{ConflictAction, Emit, JobCtx, JobKind, JobSnapshot, JobState};
use parking_lot::Mutex;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use undo::{UndoRecord, UndoStack};

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum JobSpec {
    Copy {
        sources: Vec<PathBuf>,
        dest: PathBuf,
    },
    Move {
        sources: Vec<PathBuf>,
        dest: PathBuf,
    },
    Trash {
        paths: Vec<PathBuf>,
    },
    Delete {
        paths: Vec<PathBuf>,
    },
    #[serde(rename_all = "camelCase")]
    Extract {
        archive: PathBuf,
        dest: PathBuf,
        password: Option<String>,
        into_folder: bool,
    },
    #[serde(rename_all = "camelCase")]
    Compress {
        sources: Vec<PathBuf>,
        output: PathBuf,
        format: ArchiveFormat,
        level: u32,
        password: Option<String>,
    },
}

impl JobSpec {
    pub fn kind(&self) -> JobKind {
        match self {
            JobSpec::Copy { .. } => JobKind::Copy,
            JobSpec::Move { .. } => JobKind::Move,
            JobSpec::Trash { .. } => JobKind::Trash,
            JobSpec::Delete { .. } => JobKind::Delete,
            JobSpec::Extract { .. } => JobKind::Extract,
            JobSpec::Compress { .. } => JobKind::Compress,
        }
    }

    fn label(&self) -> String {
        fn name(p: &std::path::Path) -> String {
            p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.to_string_lossy().into_owned())
        }
        fn many(v: &[PathBuf]) -> String {
            match v {
                [one] => format!("“{}”", name(one)),
                _ => format!("{} items", v.len()),
            }
        }
        match self {
            JobSpec::Copy { sources, dest } => format!("Copying {} to “{}”", many(sources), name(dest)),
            JobSpec::Move { sources, dest } => format!("Moving {} to “{}”", many(sources), name(dest)),
            JobSpec::Trash { paths } => format!("Moving {} to the trash", many(paths)),
            JobSpec::Delete { paths } => format!("Deleting {}", many(paths)),
            JobSpec::Extract { archive, .. } => format!("Extracting “{}”", name(archive)),
            JobSpec::Compress { output, .. } => format!("Creating “{}”", name(output)),
        }
    }

    /// Validate every path before starting (absolute, normalized).
    pub fn validated(self) -> AppResult<Self> {
        use crate::fsys::paths::validate_path;
        let v = |p: PathBuf| validate_path(&p.to_string_lossy());
        let vs = |ps: Vec<PathBuf>| -> AppResult<Vec<PathBuf>> {
            if ps.is_empty() {
                return Err(AppError::invalid("Nothing selected"));
            }
            ps.into_iter().map(v).collect()
        };
        Ok(match self {
            JobSpec::Copy { sources, dest } => JobSpec::Copy { sources: vs(sources)?, dest: v(dest)? },
            JobSpec::Move { sources, dest } => JobSpec::Move { sources: vs(sources)?, dest: v(dest)? },
            JobSpec::Trash { paths } => JobSpec::Trash { paths: vs(paths)? },
            JobSpec::Delete { paths } => JobSpec::Delete { paths: vs(paths)? },
            JobSpec::Extract { archive, dest, password, into_folder } => {
                JobSpec::Extract { archive: v(archive)?, dest: v(dest)?, password, into_folder }
            }
            JobSpec::Compress { sources, output, format, level, password } => {
                JobSpec::Compress { sources: vs(sources)?, output: v(output)?, format, level: level.min(9), password }
            }
        })
    }
}

/// Run a job to completion on the current thread.
pub fn execute(ctx: &JobCtx, spec: &JobSpec) -> AppResult<Option<UndoRecord>> {
    match spec {
        JobSpec::Copy { sources, dest } => transfer::run_transfer(ctx, sources, dest, false),
        JobSpec::Move { sources, dest } => transfer::run_transfer(ctx, sources, dest, true),
        JobSpec::Trash { paths } => {
            ctx.set_totals(0, paths.len() as u64);
            let mut done = Vec::new();
            for p in paths {
                ctx.check()?;
                ctx.set_current(p);
                match trash::trash_paths(std::slice::from_ref(p)) {
                    Ok(()) => done.push(p.to_string_lossy().into_owned()),
                    Err(e) => ctx.error(p, &e),
                }
                ctx.file_done();
            }
            Ok((!done.is_empty()).then_some(UndoRecord::Trashed { paths: done }))
        }
        JobSpec::Delete { paths } => transfer::run_delete(ctx, paths).map(|_| None),
        JobSpec::Extract { archive, dest, password, into_folder } => {
            let created = archive::extract(ctx, archive, dest, password.as_deref(), *into_folder)?;
            Ok((!created.is_empty()).then(|| UndoRecord::Created {
                paths: created.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
            }))
        }
        JobSpec::Compress { sources, output, format, level, password } => {
            let out = archive::compress(ctx, sources, output, *format, *level, password.as_deref())?;
            Ok(Some(UndoRecord::Created { paths: vec![out.to_string_lossy().into_owned()] }))
        }
    }
}

pub type FinishHook = Arc<dyn Fn(&JobSpec, &JobSnapshot, Option<&UndoRecord>) + Send + Sync>;

struct Running {
    ctx: Arc<JobCtx>,
}

pub struct OpManager {
    running: Mutex<HashMap<u64, Running>>,
    history: Mutex<VecDeque<(JobSnapshot, JobSpec)>>,
    next_id: AtomicU64,
    emit: Emit,
    pub undo: Arc<UndoStack>,
    on_finish: FinishHook,
}

const HISTORY_LIMIT: usize = 200;

impl OpManager {
    pub fn new(emit: Emit, on_finish: FinishHook) -> Arc<Self> {
        Arc::new(Self {
            running: Mutex::default(),
            history: Mutex::default(),
            next_id: AtomicU64::new(1),
            emit,
            undo: Arc::default(),
            on_finish,
        })
    }

    pub fn start(self: &Arc<Self>, spec: JobSpec) -> AppResult<u64> {
        let spec = spec.validated()?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let ctx = Arc::new(JobCtx::new(id, spec.kind(), spec.label(), self.emit.clone()));
        self.running.lock().insert(id, Running { ctx: ctx.clone() });
        ctx.emit_now();
        let me = self.clone();
        std::thread::Builder::new()
            .name(format!("job-{id}"))
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| execute(&ctx, &spec)));
                let (state, fatal, record) = match result {
                    Ok(Ok(rec)) if ctx.is_cancelled() => (JobState::Cancelled, None, rec),
                    Ok(Ok(rec)) => {
                        let st = if ctx.error_count() > 0 { JobState::Failed } else { JobState::Done };
                        (st, None, rec)
                    }
                    Ok(Err(AppError::Cancelled)) => (JobState::Cancelled, None, None),
                    Ok(Err(e)) => (JobState::Failed, Some(e.to_string()), None),
                    Err(_) => (JobState::Failed, Some("Internal error while running the operation".into()), None),
                };
                if let Some(r) = &record {
                    me.undo.push(r.clone());
                }
                ctx.finish(state, fatal);
                let snap = ctx.snapshot();
                (me.on_finish)(&spec, &snap, record.as_ref());
                {
                    let mut h = me.history.lock();
                    h.push_front((snap, spec));
                    h.truncate(HISTORY_LIMIT);
                }
                me.running.lock().remove(&id);
            })
            .map_err(|e| AppError::other(format!("Could not start operation: {e}")))?;
        Ok(id)
    }

    fn ctx(&self, id: u64) -> AppResult<Arc<JobCtx>> {
        self.running.lock().get(&id).map(|r| r.ctx.clone()).ok_or_else(|| AppError::other("Operation already finished"))
    }

    pub fn pause(&self, id: u64, paused: bool) -> AppResult<()> {
        self.ctx(id)?.set_paused(paused);
        Ok(())
    }

    pub fn cancel(&self, id: u64) -> AppResult<()> {
        self.ctx(id)?.cancel();
        Ok(())
    }

    pub fn resolve_conflict(&self, id: u64, action: ConflictAction, apply_all: bool) -> AppResult<()> {
        if self.ctx(id)?.resolve_conflict(action, apply_all) {
            Ok(())
        } else {
            Err(AppError::other("No pending question for this operation"))
        }
    }

    /// Retry a finished (failed or cancelled) job with the same parameters.
    pub fn retry(self: &Arc<Self>, id: u64) -> AppResult<u64> {
        let spec = self
            .history
            .lock()
            .iter()
            .find(|(s, _)| s.id == id)
            .map(|(_, spec)| spec.clone())
            .ok_or_else(|| AppError::other("Operation not found in history"))?;
        self.start(spec)
    }

    pub fn list(&self) -> Vec<JobSnapshot> {
        let mut v: Vec<JobSnapshot> = self.running.lock().values().map(|r| r.ctx.snapshot()).collect();
        v.sort_by_key(|s| s.id);
        let running: std::collections::HashSet<u64> = v.iter().map(|s| s.id).collect();
        v.extend(self.history.lock().iter().filter(|(s, _)| !running.contains(&s.id)).map(|(s, _)| s.clone()));
        v
    }

    pub fn clear_history(&self) {
        self.history.lock().clear();
    }

    pub fn active_count(&self) -> usize {
        self.running.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn manager_runs_jobs_and_records_history() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a"), "x").unwrap();
        std::fs::create_dir(d.path().join("t")).unwrap();
        let m = OpManager::new(Arc::new(|_| {}), Arc::new(|_, _, _| {}));
        let id = m.start(JobSpec::Copy { sources: vec![d.path().join("a")], dest: d.path().join("t") }).unwrap();
        for _ in 0..200 {
            if m.active_count() == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let list = m.list();
        let snap = list.iter().find(|s| s.id == id).unwrap();
        assert_eq!(snap.state, JobState::Done);
        assert!(d.path().join("t/a").exists());
        assert!(m.undo.state().can_undo);
    }

    #[test]
    fn rejects_relative_paths() {
        let m = OpManager::new(Arc::new(|_| {}), Arc::new(|_, _, _| {}));
        assert!(m.start(JobSpec::Trash { paths: vec![PathBuf::from("relative")] }).is_err());
        assert!(m.start(JobSpec::Trash { paths: vec![] }).is_err());
    }

    #[test]
    fn failed_job_can_be_retried() {
        let d = tempfile::tempdir().unwrap();
        let m = OpManager::new(Arc::new(|_| {}), Arc::new(|_, _, _| {}));
        let src = d.path().join("later");
        let id = m.start(JobSpec::Copy { sources: vec![src.clone()], dest: d.path().join("t") }).unwrap();
        while m.active_count() > 0 {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(m.list()[0].state, JobState::Failed);
        std::fs::write(&src, "now exists").unwrap();
        std::fs::create_dir(d.path().join("t")).unwrap();
        m.retry(id).unwrap();
        while m.active_count() > 0 {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(d.path().join("t/later").exists());
    }
}

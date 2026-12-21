//! Job context: progress accounting, pause/cancel control and conflict prompts
//! shared by every long-running file operation.

use crate::error::{AppError, AppResult};
use crate::fsys::entry::FileEntry;
use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant, SystemTime};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JobKind {
    Copy,
    Move,
    Trash,
    Delete,
    Extract,
    Compress,
    Restore,
    Undo,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JobState {
    Running,
    Paused,
    Conflict,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictAction {
    Overwrite,
    Skip,
    Rename,
    Cancel,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobErrorInfo {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    pub id: u64,
    pub kind: JobKind,
    pub label: String,
    pub state: JobState,
    pub total_bytes: u64,
    pub done_bytes: u64,
    pub total_files: u64,
    pub done_files: u64,
    pub current: String,
    /// Bytes per second, smoothed.
    pub speed: f64,
    /// Seconds remaining, only when the estimate is meaningful.
    pub eta: Option<f64>,
    pub errors: Vec<JobErrorInfo>,
    pub skipped: u64,
    pub started: i64,
    pub finished: Option<i64>,
    pub can_pause: bool,
    pub fatal: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictInfo {
    pub job_id: u64,
    pub source: FileEntry,
    pub target: FileEntry,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OpEvent {
    Update(JobSnapshot),
    Conflict(ConflictInfo),
}

pub type Emit = Arc<dyn Fn(OpEvent) + Send + Sync>;

#[derive(Default)]
pub struct Control {
    pub cancel: AtomicBool,
    paused: Mutex<bool>,
    cv: Condvar,
    reply: Mutex<Option<mpsc::Sender<(ConflictAction, bool)>>>,
}

pub struct JobCtx {
    pub id: u64,
    pub control: Arc<Control>,
    snap: Mutex<JobSnapshot>,
    emit: Emit,
    last_emit: Mutex<Instant>,
    policy: Mutex<Option<ConflictAction>>,
    speed_window: Mutex<(Instant, u64)>,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl JobCtx {
    pub fn new(id: u64, kind: JobKind, label: String, emit: Emit) -> Self {
        let snap = JobSnapshot {
            id,
            kind,
            label,
            state: JobState::Running,
            total_bytes: 0,
            done_bytes: 0,
            total_files: 0,
            done_files: 0,
            current: String::new(),
            speed: 0.0,
            eta: None,
            errors: Vec::new(),
            skipped: 0,
            started: now_ms(),
            finished: None,
            can_pause: matches!(
                kind,
                JobKind::Copy | JobKind::Move | JobKind::Extract | JobKind::Compress | JobKind::Delete
            ),
            fatal: None,
        };
        Self {
            id,
            control: Arc::new(Control::default()),
            snap: Mutex::new(snap),
            emit,
            last_emit: Mutex::new(Instant::now() - Duration::from_secs(1)),
            policy: Mutex::new(None),
            speed_window: Mutex::new((Instant::now(), 0)),
        }
    }

    /// A context whose events go nowhere (undo, tests).
    pub fn headless(kind: JobKind) -> Self {
        Self::new(0, kind, String::new(), Arc::new(|_| {}))
    }

    pub fn snapshot(&self) -> JobSnapshot {
        self.snap.lock().clone()
    }

    pub fn is_cancelled(&self) -> bool {
        self.control.cancel.load(Ordering::Relaxed)
    }

    /// Block while paused; fail with `Cancelled` when cancelled.
    pub fn check(&self) -> AppResult<()> {
        if self.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let mut paused = self.control.paused.lock();
        while *paused {
            self.control.cv.wait_for(&mut paused, Duration::from_millis(250));
            if self.is_cancelled() {
                return Err(AppError::Cancelled);
            }
        }
        Ok(())
    }

    pub fn set_paused(&self, value: bool) {
        *self.control.paused.lock() = value;
        self.control.cv.notify_all();
        {
            let mut s = self.snap.lock();
            if matches!(s.state, JobState::Running | JobState::Paused) {
                s.state = if value { JobState::Paused } else { JobState::Running };
            }
        }
        self.emit_now();
    }

    pub fn cancel(&self) {
        self.control.cancel.store(true, Ordering::Relaxed);
        self.control.cv.notify_all();
        // Wake a pending conflict prompt.
        if let Some(tx) = self.control.reply.lock().take() {
            let _ = tx.send((ConflictAction::Cancel, false));
        }
    }

    pub fn set_totals(&self, bytes: u64, files: u64) {
        let mut s = self.snap.lock();
        s.total_bytes = bytes;
        s.total_files = files;
    }

    pub fn add_bytes(&self, n: u64) {
        self.snap.lock().done_bytes += n;
        self.maybe_emit();
    }

    pub fn file_done(&self) {
        self.snap.lock().done_files += 1;
        self.maybe_emit();
    }

    pub fn skip(&self, bytes: u64) {
        let mut s = self.snap.lock();
        s.skipped += 1;
        s.done_files += 1;
        s.total_bytes = s.total_bytes.saturating_sub(bytes);
    }

    pub fn set_current(&self, p: &Path) {
        self.snap.lock().current = p.to_string_lossy().into_owned();
        self.maybe_emit();
    }

    pub fn error(&self, path: &Path, err: &AppError) {
        let mut s = self.snap.lock();
        if s.errors.len() < 500 {
            s.errors.push(JobErrorInfo { path: path.to_string_lossy().into_owned(), message: err.to_string() });
        }
    }

    pub fn error_count(&self) -> usize {
        self.snap.lock().errors.len()
    }

    pub fn finish(&self, state: JobState, fatal: Option<String>) {
        {
            let mut s = self.snap.lock();
            s.state = state;
            s.finished = Some(now_ms());
            s.fatal = fatal;
            s.eta = None;
            s.current.clear();
        }
        self.emit_now();
    }

    fn maybe_emit(&self) {
        let mut last = self.last_emit.lock();
        if last.elapsed() >= Duration::from_millis(120) {
            *last = Instant::now();
            drop(last);
            self.emit_now();
        }
    }

    pub fn emit_now(&self) {
        {
            let mut s = self.snap.lock();
            let mut w = self.speed_window.lock();
            let dt = w.0.elapsed().as_secs_f64();
            if dt >= 0.5 {
                let inst = (s.done_bytes.saturating_sub(w.1)) as f64 / dt;
                s.speed = if s.speed == 0.0 { inst } else { s.speed * 0.6 + inst * 0.4 };
                *w = (Instant::now(), s.done_bytes);
                // Only estimate after a couple of seconds of stable throughput.
                let elapsed = (now_ms() - s.started) as f64 / 1000.0;
                s.eta = if s.speed > 1024.0 && elapsed > 2.0 && s.total_bytes > s.done_bytes {
                    Some((s.total_bytes - s.done_bytes) as f64 / s.speed)
                } else {
                    None
                };
            }
        }
        (self.emit)(OpEvent::Update(self.snapshot()));
    }

    /// Ask the user how to resolve a name conflict. Blocks the job thread
    /// (never the UI) until answered. “Apply to all” answers are remembered.
    pub fn ask_conflict(&self, src: &Path, dst: &Path) -> AppResult<ConflictAction> {
        if let Some(p) = *self.policy.lock() {
            return Ok(p);
        }
        let (Ok(source), Ok(target)) = (FileEntry::from_path(src), FileEntry::from_path(dst)) else {
            return Ok(ConflictAction::Rename);
        };
        let (tx, rx) = mpsc::channel();
        *self.control.reply.lock() = Some(tx);
        self.snap.lock().state = JobState::Conflict;
        (self.emit)(OpEvent::Conflict(ConflictInfo { job_id: self.id, source, target }));
        self.emit_now();
        let answer = loop {
            match rx.recv_timeout(Duration::from_millis(300)) {
                Ok(a) => break a,
                Err(mpsc::RecvTimeoutError::Timeout) if !self.is_cancelled() => continue,
                Err(_) => break (ConflictAction::Cancel, false),
            }
        };
        self.snap.lock().state = JobState::Running;
        self.emit_now();
        if answer.1 && answer.0 != ConflictAction::Cancel {
            *self.policy.lock() = Some(answer.0);
        }
        if answer.0 == ConflictAction::Cancel {
            self.control.cancel.store(true, Ordering::Relaxed);
            return Err(AppError::Cancelled);
        }
        Ok(answer.0)
    }

    pub fn set_policy(&self, p: Option<ConflictAction>) {
        *self.policy.lock() = p;
    }

    pub fn resolve_conflict(&self, action: ConflictAction, apply_all: bool) -> bool {
        if let Some(tx) = self.control.reply.lock().take() {
            tx.send((action, apply_all)).is_ok()
        } else {
            false
        }
    }
}

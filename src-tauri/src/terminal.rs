//! Embedded terminal: real pseudo-terminals (via `portable-pty`) running the
//! user's login shell with the user's own permissions. Output is streamed to
//! the frontend (xterm.js) as base64 chunks.

use crate::error::{AppError, AppResult};
use base64::Engine;
use parking_lot::Mutex;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<u32, Session>>,
    next: AtomicU32,
}

pub enum TermEvent {
    Output(u32, String),
    Exit(u32),
}

pub fn default_shell() -> String {
    if let Ok(s) = std::env::var("SHELL") {
        if !s.is_empty() && Path::new(&s).exists() {
            return s;
        }
    }
    let uid = unsafe { libc::getuid() };
    let pw = unsafe { libc::getpwuid(uid) };
    if !pw.is_null() {
        let shell = unsafe { std::ffi::CStr::from_ptr((*pw).pw_shell) }.to_string_lossy().into_owned();
        if !shell.is_empty() && Path::new(&shell).exists() {
            return shell;
        }
    }
    "/bin/sh".into()
}

/// Quote a path for POSIX shells (used to `cd` the terminal along with the panel).
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

impl Terminals {
    pub fn spawn(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
        shell: Option<String>,
        on_event: Arc<dyn Fn(TermEvent) + Send + Sync>,
    ) -> AppResult<u32> {
        let pty = native_pty_system();
        let pair = pty
            .openpty(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| AppError::other(format!("Could not open a terminal: {e}")))?;
        let shell = shell.filter(|s| !s.trim().is_empty()).unwrap_or_else(default_shell);
        let mut cmd = CommandBuilder::new(&shell);
        cmd.cwd(if cwd.is_dir() { cwd.to_path_buf() } else { crate::fsys::paths::home() });
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "FilesS");
        let child =
            pair.slave.spawn_command(cmd).map_err(|e| AppError::other(format!("Could not start “{shell}”: {e}")))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| AppError::other(e.to_string()))?;
        let writer = pair.master.take_writer().map_err(|e| AppError::other(e.to_string()))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.sessions.lock().insert(id, Session { master: pair.master, writer, child });

        std::thread::Builder::new()
            .name(format!("pty-{id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let engine = base64::engine::general_purpose::STANDARD;
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => on_event(TermEvent::Output(id, engine.encode(&buf[..n]))),
                    }
                }
                on_event(TermEvent::Exit(id));
            })
            .map_err(|e| AppError::other(e.to_string()))?;
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &[u8]) -> AppResult<()> {
        let mut s = self.sessions.lock();
        let sess = s.get_mut(&id).ok_or_else(|| AppError::other("Terminal session ended"))?;
        sess.writer.write_all(data).map_err(|e| AppError::other(e.to_string()))?;
        sess.writer.flush().map_err(|e| AppError::other(e.to_string()))
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> AppResult<()> {
        let s = self.sessions.lock();
        let sess = s.get(&id).ok_or_else(|| AppError::other("Terminal session ended"))?;
        sess.master
            .resize(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| AppError::other(e.to_string()))
    }

    pub fn kill(&self, id: u32) {
        if let Some(mut sess) = self.sessions.lock().remove(&id) {
            let _ = sess.child.kill();
            let _ = sess.child.wait();
        }
    }

    pub fn kill_all(&self) {
        let ids: Vec<u32> = self.sessions.lock().keys().copied().collect();
        for id in ids {
            self.kill(id);
        }
    }

    pub fn count(&self) -> usize {
        self.sessions.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn quoting() {
        assert_eq!(shell_quote("/a b/it's"), "'/a b/it'\\''s'");
    }

    #[test]
    fn runs_real_shell_commands() {
        let d = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        let tx = Mutex::new(tx);
        let t = Terminals::default();
        let id = t
            .spawn(
                d.path(),
                80,
                24,
                Some("/bin/sh".into()),
                Arc::new(move |e| {
                    if let TermEvent::Output(_, data) = e {
                        let bytes = base64::engine::general_purpose::STANDARD.decode(data).unwrap();
                        let _ = tx.lock().send(String::from_utf8_lossy(&bytes).into_owned());
                    }
                }),
            )
            .unwrap();
        t.write(id, b"echo FILESS_$((40+2)); pwd\n").unwrap();
        let mut out = String::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline
            && !(out.contains("FILESS_42") && out.contains(&*d.path().to_string_lossy()))
        {
            if let Ok(s) = rx.recv_timeout(Duration::from_millis(100)) {
                out.push_str(&s);
            }
        }
        assert!(out.contains("FILESS_42"), "output: {out}");
        t.resize(id, 100, 30).unwrap();
        t.kill(id);
        assert_eq!(t.count(), 0);
    }
}

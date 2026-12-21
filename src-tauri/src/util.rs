//! Small shared helpers: formatting and opt-in debug logging.

use parking_lot::Mutex;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};

pub fn human_bytes(n: u64) -> String {
    const UNITS: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];
    let mut v = n as f64;
    let mut i = 0;
    while v >= 1000.0 && i < UNITS.len() - 1 {
        v /= 1000.0;
        i += 1;
    }
    if i == 0 {
        format!("{n} B")
    } else {
        format!("{v:.1} {}", UNITS[i])
    }
}

pub static DEBUG_LOG: AtomicBool = AtomicBool::new(false);
static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn log_path() -> std::path::PathBuf {
    dirs::state_dir().or_else(dirs::cache_dir).unwrap_or_else(std::env::temp_dir).join("filess").join("filess.log")
}

/// Append a line to the debug log when debug logging is enabled. Warnings
/// and errors are always written to stderr.
pub fn log_line(level: &str, msg: &str) {
    if level != "DEBUG" {
        eprintln!("[filess {level}] {msg}");
    }
    if !DEBUG_LOG.load(Ordering::Relaxed) {
        return;
    }
    let _g = LOG_LOCK.lock();
    let p = log_path();
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Keep the log bounded.
    if std::fs::metadata(&p).map(|m| m.len() > 5_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&p, p.with_extension("log.old"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "{ts} {level} {msg}");
    }
}

pub fn debug(msg: impl AsRef<str>) {
    if DEBUG_LOG.load(Ordering::Relaxed) {
        log_line("DEBUG", msg.as_ref());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn human() {
        assert_eq!(super::human_bytes(999), "999 B");
        assert_eq!(super::human_bytes(1500), "1.5 KB");
        assert_eq!(super::human_bytes(3_000_000_000), "3.0 GB");
    }
}

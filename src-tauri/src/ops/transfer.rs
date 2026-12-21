//! Copy / move engine.
//!
//! Safety properties:
//! * Files are written to a temporary sibling and atomically renamed into
//!   place, so an interrupted or cancelled copy never leaves a truncated file
//!   and never destroys an existing file it was meant to overwrite.
//! * Symlinks are copied as links, never followed (no recursive symlink loops).
//! * A folder can never be copied or moved into itself.
//! * Cross-device moves delete a source only after it was copied completely.
//! * Existing targets are never replaced without an explicit user decision.

use super::job::{ConflictAction, JobCtx};
use super::undo::UndoRecord;
use crate::error::{AppError, AppResult, IoContext};
use crate::fsys::paths::{unique_name, unique_numbered};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};

const CHUNK: usize = 8 * 1024 * 1024;

/// Total bytes and file count below `paths` (symlinks counted as entries, not followed).
pub fn scan(paths: &[PathBuf], ctx: Option<&JobCtx>) -> (u64, u64) {
    let (mut bytes, mut files) = (0u64, 0u64);
    for p in paths {
        for e in walkdir::WalkDir::new(p).follow_links(false).into_iter().flatten() {
            if let Some(c) = ctx {
                if c.is_cancelled() {
                    return (bytes, files);
                }
            }
            files += 1;
            if e.file_type().is_file() {
                bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    (bytes, files)
}

fn exists(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok()
}

fn available_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } == 0 {
        Some(st.f_bavail as u64 * st.f_frsize as u64)
    } else {
        None
    }
}

enum Resolved {
    Write { target: PathBuf, overwrite: bool },
    Skip,
}

/// Decide what to do when `target` may already exist.
fn resolve(ctx: &JobCtx, src: &Path, target: PathBuf) -> AppResult<Resolved> {
    if !exists(&target) {
        return Ok(Resolved::Write { target, overwrite: false });
    }
    match ctx.ask_conflict(src, &target)? {
        ConflictAction::Skip => Ok(Resolved::Skip),
        ConflictAction::Rename => Ok(Resolved::Write { target: unique_numbered(&target), overwrite: false }),
        ConflictAction::Overwrite => Ok(Resolved::Write { target, overwrite: true }),
        ConflictAction::Cancel => Err(AppError::Cancelled),
    }
}

fn temp_sibling(dst: &Path) -> PathBuf {
    let name = dst.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let short: String = name.chars().take(100).collect();
    let nonce =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    dst.with_file_name(format!(".{short}.filess-part-{}-{nonce:x}", std::process::id()))
}

/// Copy one regular file with progress, kernel-side copy when possible
/// (`copy_file_range`, which also reflinks on Btrfs/XFS), falling back to
/// buffered read/write.
pub fn copy_file(ctx: &JobCtx, src: &Path, dst: &Path) -> AppResult<()> {
    let mut input = File::open(src).at(src)?;
    let meta = input.metadata().at(src)?;
    let tmp = temp_sibling(dst);
    let result = (|| -> AppResult<()> {
        let mut out = File::create(&tmp).at(dst)?;
        let mut kernel = true;
        let mut buf: Vec<u8> = Vec::new();
        loop {
            ctx.check()?;
            let n = if kernel {
                let r = unsafe {
                    libc::copy_file_range(
                        input.as_raw_fd(),
                        std::ptr::null_mut(),
                        out.as_raw_fd(),
                        std::ptr::null_mut(),
                        CHUNK,
                        0,
                    )
                };
                if r < 0 {
                    let err = std::io::Error::last_os_error();
                    match err.raw_os_error() {
                        Some(libc::EXDEV)
                        | Some(libc::ENOSYS)
                        | Some(libc::EINVAL)
                        | Some(libc::EOPNOTSUPP)
                        | Some(libc::EPERM) => {
                            kernel = false;
                            continue;
                        }
                        _ => return Err(AppError::io(err, dst)),
                    }
                }
                r as usize
            } else {
                if buf.is_empty() {
                    buf = vec![0u8; 1024 * 1024];
                }
                let n = input.read(&mut buf).at(src)?;
                out.write_all(&buf[..n]).at(dst)?;
                n
            };
            if n == 0 {
                break;
            }
            ctx.add_bytes(n as u64);
        }
        out.flush().at(dst)?;
        let _ = out.set_permissions(fs::Permissions::from_mode(meta.mode() & 0o7777));
        let times = fs::FileTimes::new()
            .set_modified(meta.modified().unwrap_or_else(|_| std::time::SystemTime::now()))
            .set_accessed(meta.accessed().unwrap_or_else(|_| std::time::SystemTime::now()));
        let _ = out.set_times(times);
        drop(out);
        fs::rename(&tmp, dst).at(dst)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Recursively copy `src` to `dst` (which has already been conflict-resolved).
fn copy_tree(ctx: &JobCtx, src: &Path, dst: &Path, overwrite: bool) -> AppResult<()> {
    ctx.check()?;
    ctx.set_current(src);
    let meta = fs::symlink_metadata(src).at(src)?;
    let ft = meta.file_type();
    if ft.is_symlink() {
        let target = fs::read_link(src).at(src)?;
        if overwrite && exists(dst) {
            if fs::symlink_metadata(dst).at(dst)?.is_dir() {
                return Err(AppError::invalid(format!("Cannot replace folder “{}” with a link", dst.display())));
            }
            fs::remove_file(dst).at(dst)?;
        }
        std::os::unix::fs::symlink(&target, dst).at(dst)?;
        ctx.file_done();
    } else if ft.is_dir() {
        let dst_is_dir = fs::metadata(dst).map(|m| m.is_dir()).unwrap_or(false);
        if exists(dst) && !dst_is_dir {
            return Err(AppError::invalid(format!("Cannot merge folder into file “{}”", dst.display())));
        }
        if !dst_is_dir {
            fs::create_dir(dst).at(dst)?;
        }
        ctx.file_done();
        let entries = fs::read_dir(src).at(src)?;
        for item in entries {
            let item = match item {
                Ok(i) => i,
                Err(e) => {
                    ctx.error(src, &AppError::io(e, src));
                    continue;
                }
            };
            let child_src = item.path();
            let child_dst = dst.join(item.file_name());
            match resolve(ctx, &child_src, child_dst)? {
                Resolved::Skip => ctx.skip(entry_bytes(&child_src)),
                Resolved::Write { target, overwrite } => {
                    if let Err(e) = copy_tree(ctx, &child_src, &target, overwrite) {
                        if matches!(e, AppError::Cancelled) {
                            return Err(e);
                        }
                        ctx.error(&child_src, &e);
                    }
                }
            }
        }
        let _ = fs::set_permissions(dst, fs::Permissions::from_mode(meta.mode() & 0o7777));
    } else if ft.is_file() {
        if overwrite {
            if let Ok(m) = fs::symlink_metadata(dst) {
                if m.is_dir() {
                    return Err(AppError::invalid(format!("Cannot replace folder “{}” with a file", dst.display())));
                }
            }
        }
        copy_file(ctx, src, dst)?;
        ctx.file_done();
    } else {
        return Err(AppError::Unsupported(format!(
            "“{}” is a special file (device, socket or pipe) and was skipped",
            src.display()
        )));
    }
    Ok(())
}

fn entry_bytes(p: &Path) -> u64 {
    scan(&[p.to_path_buf()], None).0
}

fn remove_any(p: &Path) -> AppResult<()> {
    let m = fs::symlink_metadata(p).at(p)?;
    if m.is_dir() {
        fs::remove_dir_all(p).at(p)
    } else {
        fs::remove_file(p).at(p)
    }
}

/// Move `src` to `dst` within or across filesystems; merges into an existing
/// folder when `overwrite` is set and both are folders.
fn move_tree(ctx: &JobCtx, src: &Path, dst: &Path, overwrite: bool) -> AppResult<()> {
    ctx.check()?;
    ctx.set_current(src);
    let src_meta = fs::symlink_metadata(src).at(src)?;
    let dst_meta = fs::symlink_metadata(dst).ok();
    let both_dirs = src_meta.is_dir() && dst_meta.as_ref().is_some_and(|m| m.is_dir());

    if overwrite && both_dirs {
        // Merge: move children one by one, asking about nested conflicts.
        for item in fs::read_dir(src).at(src)? {
            let item = item.at(src)?;
            let child_src = item.path();
            match resolve(ctx, &child_src, dst.join(item.file_name()))? {
                Resolved::Skip => ctx.skip(entry_bytes(&child_src)),
                Resolved::Write { target, overwrite } => {
                    if let Err(e) = move_tree(ctx, &child_src, &target, overwrite) {
                        if matches!(e, AppError::Cancelled) {
                            return Err(e);
                        }
                        ctx.error(&child_src, &e);
                    }
                }
            }
        }
        // Remove the source folder only if it is now empty.
        let _ = fs::remove_dir(src);
        return Ok(());
    }
    if let Some(m) = &dst_meta {
        if !overwrite {
            return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::AlreadyExists), dst));
        }
        if m.is_dir() != src_meta.is_dir() {
            return Err(AppError::invalid(format!("Cannot replace “{}”: types differ", dst.display())));
        }
    }
    match fs::rename(src, dst) {
        Ok(()) => {
            let (b, f) = scan_quick(&src_meta);
            ctx.add_bytes(b);
            for _ in 0..f {
                ctx.file_done();
            }
            Ok(())
        }
        Err(e) if e.raw_os_error() == Some(libc::EXDEV) => {
            let before = ctx.error_count();
            let staged = if overwrite && dst_meta.is_some() { Some(temp_sibling(dst)) } else { None };
            let target = staged.as_deref().unwrap_or(dst);
            copy_tree(ctx, src, target, false)?;
            if ctx.error_count() != before {
                if let Some(s) = &staged {
                    let _ = remove_any(s);
                }
                return Err(AppError::other(format!(
                    "“{}” was not fully copied; the original was kept",
                    src.display()
                )));
            }
            if let Some(s) = &staged {
                remove_any(dst)?;
                fs::rename(s, dst).at(dst)?;
            }
            remove_any(src)
        }
        Err(e) => Err(AppError::io(e, src)),
    }
}

fn scan_quick(m: &fs::Metadata) -> (u64, u64) {
    if m.is_file() {
        (m.len(), 1)
    } else {
        (0, 1)
    }
}

/// Copy or move `sources` into `dest_dir`.
pub fn run_transfer(
    ctx: &JobCtx,
    sources: &[PathBuf],
    dest_dir: &Path,
    is_move: bool,
) -> AppResult<Option<UndoRecord>> {
    let dmeta = fs::metadata(dest_dir).at(dest_dir)?;
    if !dmeta.is_dir() {
        return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::NotADirectory), dest_dir));
    }
    for s in sources {
        let sm = fs::symlink_metadata(s).at(s)?;
        if sm.is_dir() && dest_dir.starts_with(s) {
            return Err(AppError::invalid(format!(
                "Cannot {} “{}” into itself",
                if is_move { "move" } else { "copy" },
                s.display()
            )));
        }
    }

    // A move on the same device is a rename: no byte-scanning needed.
    let same_dev =
        is_move && sources.iter().all(|s| fs::symlink_metadata(s).map(|m| m.dev() == dmeta.dev()).unwrap_or(false));
    let (bytes, files) = if same_dev { (0, sources.len() as u64) } else { scan(sources, Some(ctx)) };
    ctx.set_totals(bytes, files);
    if !same_dev {
        if let Some(avail) = available_space(dest_dir) {
            if bytes > avail {
                return Err(AppError::Io {
                    kind: "no_space",
                    message: format!(
                        "Not enough free space in “{}”: {} needed, {} available",
                        dest_dir.display(),
                        crate::util::human_bytes(bytes),
                        crate::util::human_bytes(avail)
                    ),
                });
            }
        }
    }

    let mut created = Vec::new();
    let mut moved = Vec::new();
    for src in sources {
        ctx.check()?;
        let Some(name) = src.file_name() else { continue };
        let mut target = dest_dir.join(name);
        if is_move && target == *src {
            ctx.skip(0);
            continue;
        }
        let res = if !is_move && target == *src {
            target = unique_name(src, "copy");
            Resolved::Write { target, overwrite: false }
        } else {
            resolve(ctx, src, target)?
        };
        let (target, overwrite) = match res {
            Resolved::Skip => {
                ctx.skip(if same_dev { 0 } else { entry_bytes(src) });
                continue;
            }
            Resolved::Write { target, overwrite } => (target, overwrite),
        };
        let r = if is_move { move_tree(ctx, src, &target, overwrite) } else { copy_tree(ctx, src, &target, overwrite) };
        match r {
            Ok(()) => {
                if is_move {
                    if !overwrite {
                        moved.push((src.to_string_lossy().into_owned(), target.to_string_lossy().into_owned()));
                    }
                } else if !overwrite {
                    created.push(target.to_string_lossy().into_owned());
                }
            }
            Err(AppError::Cancelled) => {
                // Keep what completed undoable, then stop.
                ctx.control.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                break;
            }
            Err(e) => ctx.error(src, &e),
        }
    }
    let record = if is_move {
        (!moved.is_empty()).then_some(UndoRecord::Moved { pairs: moved })
    } else {
        (!created.is_empty()).then_some(UndoRecord::Created { paths: created })
    };
    Ok(record)
}

/// Move a single path to an exact destination path (used by undo/redo and rename fallbacks).
pub fn move_path(src: &Path, dst: &Path) -> AppResult<()> {
    if exists(dst) {
        return Err(AppError::io(std::io::Error::from(std::io::ErrorKind::AlreadyExists), dst));
    }
    let ctx = JobCtx::headless(super::job::JobKind::Move);
    move_tree(&ctx, src, dst, false)
}

/// Permanently delete paths with progress (never follows symlinks).
pub fn run_delete(ctx: &JobCtx, paths: &[PathBuf]) -> AppResult<()> {
    let (_, files) = scan(paths, Some(ctx));
    ctx.set_totals(0, files);
    for p in paths {
        ctx.check()?;
        let walker = walkdir::WalkDir::new(p).follow_links(false).contents_first(true);
        for e in walker {
            ctx.check()?;
            let e = match e {
                Ok(e) => e,
                Err(err) => {
                    ctx.error(p, &AppError::other(err.to_string()));
                    continue;
                }
            };
            ctx.set_current(e.path());
            let r = if e.file_type().is_dir() { fs::remove_dir(e.path()) } else { fs::remove_file(e.path()) };
            if let Err(err) = r {
                ctx.error(e.path(), &AppError::io(err, e.path()));
            }
            ctx.file_done();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::job::{JobKind, OpEvent};
    use super::*;
    use std::sync::Arc;

    fn tree(root: &Path) {
        fs::create_dir_all(root.join("src/sub")).unwrap();
        fs::write(root.join("src/a.txt"), "aaa").unwrap();
        fs::write(root.join("src/sub/b.bin"), vec![7u8; 3_000_000]).unwrap();
        std::os::unix::fs::symlink("a.txt", root.join("src/link")).unwrap();
        fs::create_dir(root.join("dst")).unwrap();
    }

    #[test]
    fn copies_tree_preserving_links() {
        let d = tempfile::tempdir().unwrap();
        tree(d.path());
        let ctx = JobCtx::headless(JobKind::Copy);
        let rec = run_transfer(&ctx, &[d.path().join("src")], &d.path().join("dst"), false).unwrap();
        let out = d.path().join("dst/src");
        assert_eq!(fs::read(out.join("sub/b.bin")).unwrap().len(), 3_000_000);
        assert_eq!(fs::read_to_string(out.join("a.txt")).unwrap(), "aaa");
        assert!(fs::symlink_metadata(out.join("link")).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_link(out.join("link")).unwrap(), PathBuf::from("a.txt"));
        assert!(matches!(rec, Some(UndoRecord::Created { .. })));
        let snap = ctx.snapshot();
        assert_eq!(snap.done_bytes, 3_000_003);
        assert!(snap.errors.is_empty());
        // No temp files left behind.
        assert!(fs::read_dir(&out).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains("filess-part")));
    }

    #[test]
    fn copy_into_same_dir_makes_copy_name() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("f.txt"), "x").unwrap();
        let ctx = JobCtx::headless(JobKind::Copy);
        run_transfer(&ctx, &[d.path().join("f.txt")], d.path(), false).unwrap();
        assert!(d.path().join("f (copy).txt").exists());
    }

    #[test]
    fn refuses_copy_into_itself() {
        let d = tempfile::tempdir().unwrap();
        tree(d.path());
        let ctx = JobCtx::headless(JobKind::Copy);
        let e = run_transfer(&ctx, &[d.path().join("src")], &d.path().join("src/sub"), false).unwrap_err();
        assert_eq!(e.kind(), "invalid");
        let e = run_transfer(&ctx, &[d.path().join("src")], &d.path().join("src/sub"), true).unwrap_err();
        assert_eq!(e.kind(), "invalid");
    }

    #[test]
    fn moves_and_records_undo() {
        let d = tempfile::tempdir().unwrap();
        tree(d.path());
        let ctx = JobCtx::headless(JobKind::Move);
        let rec = run_transfer(&ctx, &[d.path().join("src/a.txt")], &d.path().join("dst"), true).unwrap();
        assert!(!d.path().join("src/a.txt").exists());
        assert!(d.path().join("dst/a.txt").exists());
        match rec {
            Some(UndoRecord::Moved { pairs }) => assert_eq!(pairs.len(), 1),
            other => panic!("unexpected {other:?}"),
        }
    }

    fn answering(action: ConflictAction, all: bool) -> (Arc<JobCtx>, std::thread::JoinHandle<()>) {
        let (tx, rx) = std::sync::mpsc::channel::<u64>();
        let tx = parking_lot::Mutex::new(tx);
        let ctx = Arc::new(JobCtx::new(
            1,
            JobKind::Copy,
            "t".into(),
            Arc::new(move |e| {
                if let OpEvent::Conflict(c) = e {
                    let _ = tx.lock().send(c.job_id);
                }
            }),
        ));
        let c2 = ctx.clone();
        let h = std::thread::spawn(move || {
            while rx.recv_timeout(std::time::Duration::from_secs(2)).is_ok() {
                // Wait until the reply channel is installed, then answer.
                for _ in 0..100 {
                    if c2.resolve_conflict(action, all) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
        });
        (ctx, h)
    }

    #[test]
    fn conflict_skip_keeps_existing() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "new").unwrap();
        fs::create_dir(d.path().join("t")).unwrap();
        fs::write(d.path().join("t/a"), "old").unwrap();
        let (ctx, h) = answering(ConflictAction::Skip, false);
        run_transfer(&ctx, &[d.path().join("a")], &d.path().join("t"), false).unwrap();
        drop(ctx);
        h.join().unwrap();
        assert_eq!(fs::read_to_string(d.path().join("t/a")).unwrap(), "old");
    }

    #[test]
    fn conflict_overwrite_and_rename() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "new").unwrap();
        fs::create_dir(d.path().join("t")).unwrap();
        fs::write(d.path().join("t/a"), "old").unwrap();
        let (ctx, h) = answering(ConflictAction::Overwrite, false);
        run_transfer(&ctx, &[d.path().join("a")], &d.path().join("t"), false).unwrap();
        drop(ctx);
        h.join().unwrap();
        assert_eq!(fs::read_to_string(d.path().join("t/a")).unwrap(), "new");

        fs::write(d.path().join("a"), "third").unwrap();
        let (ctx, h) = answering(ConflictAction::Rename, false);
        run_transfer(&ctx, &[d.path().join("a")], &d.path().join("t"), false).unwrap();
        drop(ctx);
        h.join().unwrap();
        assert_eq!(fs::read_to_string(d.path().join("t/a (1)")).unwrap(), "third");
    }

    #[test]
    fn conflict_cancel_stops() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "new").unwrap();
        fs::create_dir(d.path().join("t")).unwrap();
        fs::write(d.path().join("t/a"), "old").unwrap();
        let (ctx, h) = answering(ConflictAction::Cancel, false);
        let r = run_transfer(&ctx, &[d.path().join("a")], &d.path().join("t"), false);
        assert!(matches!(r, Err(AppError::Cancelled)));
        drop(ctx);
        h.join().unwrap();
        assert_eq!(fs::read_to_string(d.path().join("t/a")).unwrap(), "old");
    }

    #[test]
    fn merge_folders_with_apply_all() {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir_all(d.path().join("s/x")).unwrap();
        fs::write(d.path().join("s/x/1"), "n1").unwrap();
        fs::write(d.path().join("s/x/2"), "n2").unwrap();
        fs::create_dir_all(d.path().join("t/x")).unwrap();
        fs::write(d.path().join("t/x/1"), "o1").unwrap();
        fs::write(d.path().join("t/x/3"), "o3").unwrap();
        let (ctx, h) = answering(ConflictAction::Overwrite, true);
        run_transfer(&ctx, &[d.path().join("s/x")], &d.path().join("t"), true).unwrap();
        drop(ctx);
        h.join().unwrap();
        assert_eq!(fs::read_to_string(d.path().join("t/x/1")).unwrap(), "n1");
        assert_eq!(fs::read_to_string(d.path().join("t/x/2")).unwrap(), "n2");
        assert_eq!(fs::read_to_string(d.path().join("t/x/3")).unwrap(), "o3");
        assert!(!d.path().join("s/x").exists());
    }

    #[test]
    fn cancellation_leaves_no_partial_file() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("big"), vec![1u8; 20_000_000]).unwrap();
        fs::create_dir(d.path().join("t")).unwrap();
        let ctx = JobCtx::headless(JobKind::Copy);
        ctx.cancel();
        let _ = run_transfer(&ctx, &[d.path().join("big")], &d.path().join("t"), false);
        assert_eq!(fs::read_dir(d.path().join("t")).unwrap().count(), 0);
    }

    #[test]
    fn delete_does_not_follow_symlinks() {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir(d.path().join("keep")).unwrap();
        fs::write(d.path().join("keep/important"), "x").unwrap();
        fs::create_dir(d.path().join("del")).unwrap();
        std::os::unix::fs::symlink(d.path().join("keep"), d.path().join("del/link")).unwrap();
        let ctx = JobCtx::headless(JobKind::Delete);
        run_delete(&ctx, &[d.path().join("del")]).unwrap();
        assert!(!d.path().join("del").exists());
        assert!(d.path().join("keep/important").exists());
    }

    #[test]
    fn move_path_refuses_existing() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a"), "1").unwrap();
        fs::write(d.path().join("b"), "2").unwrap();
        assert!(move_path(&d.path().join("a"), &d.path().join("b")).is_err());
        assert_eq!(fs::read_to_string(d.path().join("b")).unwrap(), "2");
    }
}

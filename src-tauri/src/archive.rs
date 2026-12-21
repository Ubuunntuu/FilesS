//! Archive support.
//!
//! Native (in-process): ZIP (incl. AES/ZipCrypto passwords), TAR, TAR.GZ/TGZ, 7Z (incl. AES).
//! External, when the tools are installed: RAR via `7z`, TAR.XZ/TAR.BZ2/TAR.ZST
//! and others via `bsdtar` (libarchive). Tools are run directly (no shell).
//!
//! Extraction is always staged into a hidden folder next to the destination and
//! then moved into place through the normal conflict-resolution path, so
//! archives can never overwrite files silently. Entry paths are sanitized
//! (no absolute paths, no `..`), and symlinks are created only after every
//! regular file is written so a link cannot redirect later writes.

use crate::error::{AppError, AppResult, IoContext};
use crate::fsys::paths::{split_ext, unique_numbered};
use crate::ops::job::JobCtx;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ArchiveFormat {
    Zip,
    Tar,
    TarGz,
    SevenZ,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DetectedFormat {
    Zip,
    Tar,
    TarGz,
    SevenZ,
    Rar,
    /// Handled by bsdtar (tar.xz, tar.bz2, tar.zst, …).
    External,
}

pub fn detect(path: &Path) -> Option<DetectedFormat> {
    let name = path.file_name()?.to_string_lossy().to_lowercase();
    let by_name = if name.ends_with(".zip") || name.ends_with(".jar") || name.ends_with(".cbz") {
        Some(DetectedFormat::Zip)
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        Some(DetectedFormat::TarGz)
    } else if name.ends_with(".tar") {
        Some(DetectedFormat::Tar)
    } else if name.ends_with(".7z") {
        Some(DetectedFormat::SevenZ)
    } else if name.ends_with(".rar") || name.ends_with(".cbr") {
        Some(DetectedFormat::Rar)
    } else if [
        ".tar.xz",
        ".txz",
        ".tar.bz2",
        ".tbz2",
        ".tar.zst",
        ".tar.lz",
        ".tar.lzma",
        ".cpio",
        ".iso",
        ".xz",
        ".bz2",
        ".gz",
    ]
    .iter()
    .any(|e| name.ends_with(e))
    {
        Some(DetectedFormat::External)
    } else {
        None
    };
    // Confirm by magic bytes where cheap.
    let mut magic = [0u8; 8];
    let n = File::open(path).and_then(|mut f| f.read(&mut magic)).unwrap_or(0);
    let m = &magic[..n];
    if m.starts_with(b"PK\x03\x04") || m.starts_with(b"PK\x05\x06") {
        return Some(DetectedFormat::Zip);
    }
    if m.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return Some(DetectedFormat::SevenZ);
    }
    if m.starts_with(b"Rar!") {
        return Some(DetectedFormat::Rar);
    }
    if m.starts_with(&[0x1f, 0x8b]) && by_name == Some(DetectedFormat::TarGz) {
        return Some(DetectedFormat::TarGz);
    }
    by_name
}

pub fn tool_available(name: &str) -> bool {
    std::env::var_os("PATH").map(|p| std::env::split_paths(&p).any(|d| d.join(name).is_file())).unwrap_or(false)
}

/// Reduce an archive entry path to safe, relative components.
pub fn sanitize(entry: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in entry.components() {
        match c {
            Component::Normal(s) => out.push(s),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// Ensure no existing ancestor of `target` (inside `root`) is a symlink.
fn safe_parent(root: &Path, target: &Path) -> AppResult<()> {
    let rel = target.strip_prefix(root).map_err(|_| AppError::invalid("Entry escapes the destination"))?;
    let mut cur = root.to_path_buf();
    let comps: Vec<_> = rel.components().collect();
    for c in &comps[..comps.len().saturating_sub(1)] {
        cur.push(c);
        if let Ok(m) = fs::symlink_metadata(&cur) {
            if m.file_type().is_symlink() {
                return Err(AppError::invalid("Archive entry would be written through a symbolic link"));
            }
        }
    }
    Ok(())
}

struct Writer<'a> {
    ctx: &'a JobCtx,
    root: PathBuf,
    links: Vec<(PathBuf, PathBuf)>,
}

impl Writer<'_> {
    fn dir(&self, rel: &Path) -> AppResult<()> {
        let p = self.root.join(rel);
        safe_parent(&self.root, &p)?;
        fs::create_dir_all(&p).at(&p)
    }

    fn file(&self, rel: &Path, mode: Option<u32>, r: &mut dyn Read) -> AppResult<()> {
        let p = self.root.join(rel);
        safe_parent(&self.root, &p)?;
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).at(parent)?;
        }
        self.ctx.set_current(rel);
        let mut f = File::create(&p).at(&p)?;
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            self.ctx.check()?;
            let n = match r.read(&mut buf) {
                Ok(n) => n,
                Err(e)
                    if e.kind() == io::ErrorKind::InvalidInput || e.to_string().to_lowercase().contains("password") =>
                {
                    return Err(AppError::Io { kind: "password", message: "Wrong or missing password".into() })
                }
                Err(e) => return Err(AppError::io(e, rel)),
            };
            if n == 0 {
                break;
            }
            f.write_all(&buf[..n]).at(&p)?;
            self.ctx.add_bytes(n as u64);
        }
        if let Some(m) = mode {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&p, fs::Permissions::from_mode(m & 0o777));
        }
        self.ctx.file_done();
        Ok(())
    }

    fn link(&mut self, rel: &Path, target: PathBuf) {
        self.links.push((rel.to_path_buf(), target));
    }

    fn finish_links(&self) -> AppResult<()> {
        for (rel, target) in &self.links {
            let p = self.root.join(rel);
            safe_parent(&self.root, &p)?;
            if let Some(parent) = p.parent() {
                fs::create_dir_all(parent).at(parent)?;
            }
            std::os::unix::fs::symlink(target, &p).at(&p)?;
        }
        Ok(())
    }
}

fn extract_zip(w: &mut Writer, archive: &Path, password: Option<&str>) -> AppResult<()> {
    let f = File::open(archive).at(archive)?;
    let mut z = zip::ZipArchive::new(f).map_err(|e| AppError::other(format!("Invalid ZIP archive: {e}")))?;
    let total: u64 = (0..z.len()).filter_map(|i| z.by_index_raw(i).ok().map(|e| e.size())).sum();
    w.ctx.set_totals(total, z.len() as u64);
    for i in 0..z.len() {
        w.ctx.check()?;
        let mut entry = match password {
            Some(pw) => z.by_index_decrypt(i, pw.as_bytes()),
            None => z.by_index(i),
        }
        .map_err(|e| match e {
            zip::result::ZipError::UnsupportedArchive(m) if m.contains("assword") => {
                AppError::Io { kind: "password", message: "This archive is password-protected".into() }
            }
            zip::result::ZipError::InvalidPassword => {
                AppError::Io { kind: "password", message: "Wrong password".into() }
            }
            other => AppError::other(format!("ZIP error: {other}")),
        })?;
        let Some(rel) = entry.enclosed_name().and_then(|p| sanitize(&p)) else { continue };
        if entry.is_dir() {
            w.dir(&rel)?;
        } else if entry.is_symlink() {
            let mut t = String::new();
            entry.read_to_string(&mut t).map_err(|e| AppError::io(e, &rel))?;
            w.link(&rel, PathBuf::from(t));
        } else {
            let mode = entry.unix_mode();
            w.file(&rel, mode, &mut entry)?;
        }
    }
    Ok(())
}

fn extract_tar<R: Read>(w: &mut Writer, reader: R, total_hint: u64) -> AppResult<()> {
    w.ctx.set_totals(total_hint, 0);
    let mut ar = tar::Archive::new(reader);
    for entry in ar.entries().map_err(|e| AppError::other(format!("Invalid TAR archive: {e}")))? {
        w.ctx.check()?;
        let mut entry = entry.map_err(|e| AppError::other(format!("Invalid TAR entry: {e}")))?;
        let path = entry.path().map_err(|e| AppError::other(e.to_string()))?.into_owned();
        let Some(rel) = sanitize(&path) else { continue };
        let et = entry.header().entry_type();
        if et.is_dir() {
            w.dir(&rel)?;
        } else if et.is_symlink() {
            if let Ok(Some(t)) = entry.link_name() {
                w.link(&rel, t.into_owned());
            }
        } else if et.is_file() || et == tar::EntryType::Continuous || et == tar::EntryType::GNUSparse {
            let mode = entry.header().mode().ok();
            w.file(&rel, mode, &mut entry)?;
        }
        // Hard links, devices and FIFOs are skipped deliberately.
    }
    Ok(())
}

fn extract_7z(w: &mut Writer, archive: &Path, password: Option<&str>) -> AppResult<()> {
    use sevenz_rust2::{ArchiveReader, Password};
    let pw = password.map(Password::new).unwrap_or_else(Password::empty);
    let mut r = ArchiveReader::open(archive, pw).map_err(map_7z)?;
    let total: u64 = r.archive().files.iter().map(|f| f.size).sum();
    w.ctx.set_totals(total, r.archive().files.len() as u64);
    let mut failure: Option<AppError> = None;
    r.for_each_entries(|entry, reader| {
        let Some(rel) = sanitize(Path::new(&entry.name)) else { return Ok(true) };
        let res = if entry.is_directory { w.dir(&rel) } else { w.file(&rel, None, reader) };
        match res {
            Ok(()) => Ok(true),
            Err(e) => {
                failure = Some(e);
                Ok(false)
            }
        }
    })
    .map_err(map_7z)?;
    match failure {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

fn map_7z(e: sevenz_rust2::Error) -> AppError {
    let s = e.to_string();
    if s.to_lowercase().contains("password") {
        AppError::Io { kind: "password", message: "Wrong or missing password".into() }
    } else {
        AppError::other(format!("7z error: {s}"))
    }
}

fn extract_external(
    ctx: &JobCtx,
    archive: &Path,
    staging: &Path,
    format: DetectedFormat,
    password: Option<&str>,
) -> AppResult<()> {
    ctx.set_current(archive);
    let use_7z = format == DetectedFormat::Rar || !tool_available("bsdtar");
    let output = if use_7z {
        if !tool_available("7z") {
            return Err(AppError::Unsupported("Extracting this format requires “7z” (7-Zip) to be installed".into()));
        }
        let mut cmd = Command::new("7z");
        cmd.arg("x").arg("-y").arg("-aou").arg(format!("-o{}", staging.display()));
        // An explicit (possibly empty) password stops 7z from prompting on stdin.
        cmd.arg(format!("-p{}", password.unwrap_or("")));
        cmd.arg("--").arg(archive);
        cmd.stdin(std::process::Stdio::null()).output()
    } else {
        Command::new("bsdtar")
            .arg("-x")
            .arg("-f")
            .arg(archive)
            .arg("-C")
            .arg(staging)
            .stdin(std::process::Stdio::null())
            .output()
    }
    .map_err(|e| AppError::other(format!("Could not run extractor: {e}")))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        if err.to_lowercase().contains("password") {
            return Err(AppError::Io { kind: "password", message: "Wrong or missing password".into() });
        }
        return Err(AppError::other(format!("Extraction failed: {}", err.trim())));
    }
    // Remove anything an external tool may have written through symlinks outside staging is
    // prevented by bsdtar/7z defaults (no absolute paths, no `..`).
    Ok(())
}

/// Extract `archive` into `dest`. Returns the top-level paths created.
pub fn extract(
    ctx: &JobCtx,
    archive: &Path,
    dest: &Path,
    password: Option<&str>,
    into_folder: bool,
) -> AppResult<Vec<PathBuf>> {
    let format = detect(archive).ok_or_else(|| AppError::Unsupported("Unrecognized archive format".into()))?;
    if !fs::metadata(dest).at(dest)?.is_dir() {
        return Err(AppError::invalid("The destination is not a folder"));
    }
    let staging = dest.join(format!(".filess-extract-{}-{}", std::process::id(), ctx.id));
    fs::create_dir(&staging).at(&staging)?;
    let result = (|| -> AppResult<Vec<PathBuf>> {
        let mut w = Writer { ctx, root: staging.clone(), links: Vec::new() };
        match format {
            DetectedFormat::Zip => extract_zip(&mut w, archive, password)?,
            DetectedFormat::Tar => {
                let size = fs::metadata(archive).map(|m| m.len()).unwrap_or(0);
                extract_tar(&mut w, File::open(archive).at(archive)?, size)?
            }
            DetectedFormat::TarGz => {
                let f = File::open(archive).at(archive)?;
                extract_tar(&mut w, flate2::read::GzDecoder::new(io::BufReader::new(f)), 0)?
            }
            DetectedFormat::SevenZ => extract_7z(&mut w, archive, password)?,
            DetectedFormat::Rar | DetectedFormat::External => {
                extract_external(ctx, archive, &staging, format, password)?
            }
        }
        w.finish_links()?;
        ctx.check()?;

        if into_folder {
            let name = archive.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let (stem, _) = split_ext(&name, false);
            let mut target = dest.join(if stem.is_empty() { "extracted".to_string() } else { stem });
            if target.symlink_metadata().is_ok() {
                target = unique_numbered(&target);
            }
            fs::rename(&staging, &target).at(&target)?;
            return Ok(vec![target]);
        }
        let children: Vec<PathBuf> = fs::read_dir(&staging).at(&staging)?.flatten().map(|e| e.path()).collect();
        let before: std::collections::HashSet<PathBuf> =
            fs::read_dir(dest).at(dest)?.flatten().map(|e| e.path()).collect();
        crate::ops::transfer::run_transfer(ctx, &children, dest, true)?;
        let after: Vec<PathBuf> = fs::read_dir(dest)
            .at(dest)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| !before.contains(p) && *p != staging)
            .collect();
        Ok(after)
    })();
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

// ---------------------------------------------------------------- listing

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItem {
    pub name: String,
    pub size: u64,
    pub compressed_size: Option<u64>,
    pub is_dir: bool,
    pub encrypted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveInfo {
    pub format: DetectedFormat,
    pub items: Vec<ArchiveItem>,
    pub total_size: u64,
    pub file_count: usize,
    pub encrypted: bool,
    /// Sizes are unknown for some external formats.
    pub sizes_known: bool,
}

pub fn list(archive: &Path, password: Option<&str>) -> AppResult<ArchiveInfo> {
    let format = detect(archive).ok_or_else(|| AppError::Unsupported("Unrecognized archive format".into()))?;
    let mut sizes_known = true;
    let items: Vec<ArchiveItem> = match format {
        DetectedFormat::Zip => {
            let mut z = zip::ZipArchive::new(File::open(archive).at(archive)?)
                .map_err(|e| AppError::other(format!("Invalid ZIP archive: {e}")))?;
            (0..z.len())
                .filter_map(|i| {
                    let e = z.by_index_raw(i).ok()?;
                    Some(ArchiveItem {
                        name: e.name().to_string(),
                        size: e.size(),
                        compressed_size: Some(e.compressed_size()),
                        is_dir: e.is_dir(),
                        encrypted: e.encrypted(),
                    })
                })
                .collect()
        }
        DetectedFormat::Tar | DetectedFormat::TarGz => {
            let f = File::open(archive).at(archive)?;
            let reader: Box<dyn Read> = if format == DetectedFormat::TarGz {
                Box::new(flate2::read::GzDecoder::new(io::BufReader::new(f)))
            } else {
                Box::new(f)
            };
            let mut ar = tar::Archive::new(reader);
            let mut v = Vec::new();
            for e in ar.entries().map_err(|e| AppError::other(e.to_string()))? {
                let e = e.map_err(|e| AppError::other(e.to_string()))?;
                v.push(ArchiveItem {
                    name: e.path().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                    size: e.header().size().unwrap_or(0),
                    compressed_size: None,
                    is_dir: e.header().entry_type().is_dir(),
                    encrypted: false,
                });
            }
            v
        }
        DetectedFormat::SevenZ => {
            use sevenz_rust2::{Archive, Password};
            let pw = password.map(Password::new).unwrap_or_else(Password::empty);
            let mut f = File::open(archive).at(archive)?;
            let a = Archive::read(&mut f, &pw).map_err(map_7z)?;
            a.files
                .iter()
                .map(|e| ArchiveItem {
                    name: e.name.clone(),
                    size: e.size,
                    compressed_size: None,
                    is_dir: e.is_directory,
                    encrypted: false,
                })
                .collect()
        }
        DetectedFormat::Rar | DetectedFormat::External => {
            sizes_known = false;
            let out = if tool_available("bsdtar") && format != DetectedFormat::Rar {
                Command::new("bsdtar").arg("-t").arg("-f").arg(archive).stdin(std::process::Stdio::null()).output()
            } else if tool_available("7z") {
                Command::new("7z")
                    .arg("l")
                    .arg("-ba")
                    .arg("-slt")
                    .arg(format!("-p{}", password.unwrap_or("")))
                    .arg("--")
                    .arg(archive)
                    .stdin(std::process::Stdio::null())
                    .output()
            } else {
                return Err(AppError::Unsupported("Listing this format requires “7z” or “bsdtar”".into()));
            }
            .map_err(|e| AppError::other(e.to_string()))?;
            if !out.status.success() {
                return Err(AppError::other(String::from_utf8_lossy(&out.stderr).trim().to_string()));
            }
            let text = String::from_utf8_lossy(&out.stdout);
            if text.contains("Path = ") {
                sizes_known = true;
                parse_7z_slt(&text)
            } else {
                text.lines()
                    .filter(|l| !l.is_empty())
                    .map(|l| ArchiveItem {
                        name: l.to_string(),
                        size: 0,
                        compressed_size: None,
                        is_dir: l.ends_with('/'),
                        encrypted: false,
                    })
                    .collect()
            }
        }
    };
    let total_size = items.iter().map(|i| i.size).sum();
    let file_count = items.iter().filter(|i| !i.is_dir).count();
    let encrypted = items.iter().any(|i| i.encrypted);
    Ok(ArchiveInfo { format, items, total_size, file_count, encrypted, sizes_known })
}

fn parse_7z_slt(text: &str) -> Vec<ArchiveItem> {
    let mut items = Vec::new();
    for block in text.split("\n\n") {
        let get = |k: &str| block.lines().find_map(|l| l.strip_prefix(k)).map(str::trim);
        let Some(name) = get("Path = ") else { continue };
        items.push(ArchiveItem {
            name: name.to_string(),
            size: get("Size = ").and_then(|s| s.parse().ok()).unwrap_or(0),
            compressed_size: get("Packed Size = ").and_then(|s| s.parse().ok()),
            is_dir: get("Folder = ") == Some("+") || get("Attributes = ").is_some_and(|a| a.starts_with('D')),
            encrypted: get("Encrypted = ") == Some("+"),
        });
    }
    items
}

// ---------------------------------------------------------------- creation

struct Progress<'a, R> {
    inner: R,
    ctx: &'a JobCtx,
}

impl<R: Read> Read for Progress<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.ctx.check().is_err() {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = self.inner.read(buf)?;
        self.ctx.add_bytes(n as u64);
        Ok(n)
    }
}

/// Every entry below the sources as (absolute path, name inside archive).
fn collect(sources: &[PathBuf]) -> Vec<(PathBuf, String, walkdir::DirEntry)> {
    let mut v = Vec::new();
    for s in sources {
        let base = s.parent().unwrap_or(Path::new("/"));
        for e in walkdir::WalkDir::new(s).follow_links(false).sort_by_file_name().into_iter().flatten() {
            let rel = e.path().strip_prefix(base).unwrap_or(e.path()).to_string_lossy().into_owned();
            v.push((e.path().to_path_buf(), rel, e));
        }
    }
    v
}

pub fn compress(
    ctx: &JobCtx,
    sources: &[PathBuf],
    output: &Path,
    format: ArchiveFormat,
    level: u32,
    password: Option<&str>,
) -> AppResult<PathBuf> {
    if output.symlink_metadata().is_ok() {
        return Err(AppError::io(io::Error::from(io::ErrorKind::AlreadyExists), output));
    }
    if password.is_some_and(|p| !p.is_empty()) && matches!(format, ArchiveFormat::Tar | ArchiveFormat::TarGz) {
        return Err(AppError::Unsupported("TAR archives cannot be password-protected; use ZIP or 7Z".into()));
    }
    let entries = collect(sources);
    let total: u64 =
        entries.iter().filter(|e| e.2.file_type().is_file()).filter_map(|e| e.2.metadata().ok()).map(|m| m.len()).sum();
    ctx.set_totals(total, entries.len() as u64);
    let tmp = output.with_file_name(format!(
        ".{}.filess-part-{}",
        output.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        std::process::id()
    ));
    let result = (|| -> AppResult<()> {
        let file = File::create(&tmp).at(output)?;
        match format {
            ArchiveFormat::Zip => write_zip(ctx, file, &entries, level, password),
            ArchiveFormat::Tar => write_tar(ctx, file, &entries),
            ArchiveFormat::TarGz => {
                let gz = flate2::write::GzEncoder::new(file, flate2::Compression::new(level.min(9)));
                write_tar(ctx, gz, &entries)
            }
            ArchiveFormat::SevenZ => write_7z(ctx, file, &entries, level, password),
        }?;
        ctx.check()?;
        if output.symlink_metadata().is_ok() {
            return Err(AppError::io(io::Error::from(io::ErrorKind::AlreadyExists), output));
        }
        fs::rename(&tmp, output).at(output)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map(|_| output.to_path_buf())
}

fn io_cancel(e: io::Error, p: &Path) -> AppError {
    if e.kind() == io::ErrorKind::Interrupted {
        AppError::Cancelled
    } else {
        AppError::io(e, p)
    }
}

fn write_zip(
    ctx: &JobCtx,
    file: File,
    entries: &[(PathBuf, String, walkdir::DirEntry)],
    level: u32,
    password: Option<&str>,
) -> AppResult<()> {
    use std::os::unix::fs::PermissionsExt;
    use zip::write::SimpleFileOptions;
    let mut z = zip::ZipWriter::new(file);
    let method = if level == 0 { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated };
    for (path, name, e) in entries {
        ctx.check()?;
        ctx.set_current(path);
        let mode = e.metadata().map(|m| m.permissions().mode()).unwrap_or(0o644);
        let mut opts =
            SimpleFileOptions::default().compression_method(method).unix_permissions(mode & 0o777).large_file(true);
        if level > 0 {
            opts = opts.compression_level(Some(level.min(9) as i64));
        }
        let ft = e.file_type();
        let zerr = |err: zip::result::ZipError| AppError::other(format!("ZIP error: {err}"));
        if ft.is_symlink() {
            let target = fs::read_link(path).at(path)?;
            z.add_symlink(name.clone(), target.to_string_lossy(), opts).map_err(zerr)?;
        } else if ft.is_dir() {
            z.add_directory(format!("{name}/"), opts).map_err(zerr)?;
        } else if ft.is_file() {
            match password.filter(|p| !p.is_empty()) {
                Some(pw) => z.start_file(name.clone(), opts.with_aes_encryption(zip::AesMode::Aes256, pw)),
                None => z.start_file(name.clone(), opts),
            }
            .map_err(zerr)?;
            let mut r = Progress { inner: File::open(path).at(path)?, ctx };
            io::copy(&mut r, &mut z).map_err(|e| io_cancel(e, path))?;
        }
        ctx.file_done();
    }
    z.finish().map_err(|e| AppError::other(format!("ZIP error: {e}")))?;
    Ok(())
}

fn write_tar<W: Write>(ctx: &JobCtx, w: W, entries: &[(PathBuf, String, walkdir::DirEntry)]) -> AppResult<()> {
    let mut b = tar::Builder::new(w);
    b.follow_symlinks(false);
    for (path, name, e) in entries {
        ctx.check()?;
        ctx.set_current(path);
        let ft = e.file_type();
        if ft.is_file() {
            let f = File::open(path).at(path)?;
            let meta = f.metadata().at(path)?;
            let mut h = tar::Header::new_gnu();
            h.set_metadata(&meta);
            let mut r = Progress { inner: f, ctx };
            b.append_data(&mut h, name, &mut r).map_err(|e| io_cancel(e, path))?;
        } else {
            b.append_path_with_name(path, name).map_err(|e| io_cancel(e, path))?;
        }
        ctx.file_done();
    }
    b.into_inner().map_err(|e| AppError::other(e.to_string()))?.flush().map_err(|e| AppError::other(e.to_string()))?;
    Ok(())
}

fn write_7z(
    ctx: &JobCtx,
    file: File,
    entries: &[(PathBuf, String, walkdir::DirEntry)],
    level: u32,
    password: Option<&str>,
) -> AppResult<()> {
    use sevenz_rust2::encoder_options::{AesEncoderOptions, Lzma2Options};
    use sevenz_rust2::{ArchiveEntry, ArchiveWriter, Password};
    let mut w = ArchiveWriter::new(file).map_err(|e| AppError::other(e.to_string()))?;
    let lz: sevenz_rust2::EncoderConfiguration = Lzma2Options::from_level(level.min(9)).into();
    match password.filter(|p| !p.is_empty()) {
        Some(pw) => {
            w.set_content_methods(vec![AesEncoderOptions::new(Password::new(pw)).into(), lz]);
        }
        None => {
            w.set_content_methods(vec![lz]);
        }
    }
    for (path, name, e) in entries {
        ctx.check()?;
        ctx.set_current(path);
        let ft = e.file_type();
        if ft.is_dir() {
            w.push_archive_entry::<File>(ArchiveEntry::from_path(path, name.clone()), None).map_err(map_7z)?;
        } else if ft.is_file() {
            let r = Progress { inner: File::open(path).at(path)?, ctx };
            w.push_archive_entry(ArchiveEntry::from_path(path, name.clone()), Some(r)).map_err(|e| {
                if ctx.is_cancelled() {
                    AppError::Cancelled
                } else {
                    map_7z(e)
                }
            })?;
        }
        // 7z symlink storage is not portable; links are skipped.
        ctx.file_done();
    }
    w.finish().map_err(|e| AppError::other(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ops::job::JobKind;

    fn sample(root: &Path) -> PathBuf {
        let s = root.join("data");
        fs::create_dir_all(s.join("inner")).unwrap();
        fs::write(s.join("a.txt"), "hello archive").unwrap();
        fs::write(s.join("inner/b.bin"), vec![42u8; 100_000]).unwrap();
        std::os::unix::fs::symlink("a.txt", s.join("link")).unwrap();
        s
    }

    fn roundtrip(format: ArchiveFormat, ext: &str, password: Option<&str>) {
        let d = tempfile::tempdir().unwrap();
        let src = sample(d.path());
        let out = d.path().join(format!("out.{ext}"));
        let ctx = JobCtx::headless(JobKind::Compress);
        compress(&ctx, std::slice::from_ref(&src), &out, format, 6, password).unwrap();
        assert!(out.exists());
        let info = list(&out, password).unwrap();
        assert!(
            info.items.iter().any(|i| i.name.ends_with("inner/b.bin") && i.size == 100_000),
            "{ext}: {:?}",
            info.items
        );

        let dest = d.path().join("x");
        fs::create_dir(&dest).unwrap();
        let ctx = JobCtx::headless(JobKind::Extract);
        let created = extract(&ctx, &out, &dest, password, false).unwrap();
        assert_eq!(created, vec![dest.join("data")]);
        assert_eq!(fs::read_to_string(dest.join("data/a.txt")).unwrap(), "hello archive");
        assert_eq!(fs::read(dest.join("data/inner/b.bin")).unwrap().len(), 100_000);
        // No staging folder left behind.
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 1);

        // Extract into a folder twice → second one gets a numbered name.
        let ctx = JobCtx::headless(JobKind::Extract);
        let c1 = extract(&ctx, &out, &dest, password, true).unwrap();
        let c2 = extract(&ctx, &out, &dest, password, true).unwrap();
        assert_ne!(c1, c2);
    }

    #[test]
    fn zip_roundtrip() {
        roundtrip(ArchiveFormat::Zip, "zip", None);
    }
    #[test]
    fn zip_password_roundtrip() {
        roundtrip(ArchiveFormat::Zip, "zip", Some("s3cret"));
    }
    #[test]
    fn tar_roundtrip() {
        roundtrip(ArchiveFormat::Tar, "tar", None);
    }
    #[test]
    fn targz_roundtrip() {
        roundtrip(ArchiveFormat::TarGz, "tar.gz", None);
    }
    #[test]
    fn sevenz_roundtrip() {
        roundtrip(ArchiveFormat::SevenZ, "7z", None);
    }
    #[test]
    fn sevenz_password_roundtrip() {
        roundtrip(ArchiveFormat::SevenZ, "7z", Some("pw"));
    }

    #[test]
    fn zip_wrong_password_fails_cleanly() {
        let d = tempfile::tempdir().unwrap();
        let src = sample(d.path());
        let out = d.path().join("p.zip");
        compress(&JobCtx::headless(JobKind::Compress), &[src], &out, ArchiveFormat::Zip, 6, Some("right")).unwrap();
        let dest = d.path().join("x");
        fs::create_dir(&dest).unwrap();
        let e = extract(&JobCtx::headless(JobKind::Extract), &out, &dest, Some("wrong"), false).unwrap_err();
        assert_eq!(e.kind(), "password");
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 0);
    }

    #[test]
    fn tar_password_rejected() {
        let d = tempfile::tempdir().unwrap();
        let src = sample(d.path());
        let e = compress(
            &JobCtx::headless(JobKind::Compress),
            &[src],
            &d.path().join("a.tar"),
            ArchiveFormat::Tar,
            6,
            Some("x"),
        )
        .unwrap_err();
        assert_eq!(e.kind(), "unsupported");
    }

    #[test]
    fn never_overwrites_output() {
        let d = tempfile::tempdir().unwrap();
        let src = sample(d.path());
        let out = d.path().join("o.zip");
        fs::write(&out, "precious").unwrap();
        assert!(compress(&JobCtx::headless(JobKind::Compress), &[src], &out, ArchiveFormat::Zip, 6, None).is_err());
        assert_eq!(fs::read_to_string(&out).unwrap(), "precious");
    }

    #[test]
    fn sanitizes_traversal() {
        assert_eq!(sanitize(Path::new("a/b")), Some(PathBuf::from("a/b")));
        assert_eq!(sanitize(Path::new("./a")), Some(PathBuf::from("a")));
        assert_eq!(sanitize(Path::new("../evil")), None);
        assert_eq!(sanitize(Path::new("/etc/passwd")), None);
        assert_eq!(sanitize(Path::new("a/../../b")), None);
    }

    #[test]
    fn malicious_tar_is_contained() {
        let d = tempfile::tempdir().unwrap();
        let out = d.path().join("evil.tar");
        {
            let f = File::create(&out).unwrap();
            let mut b = tar::Builder::new(f);
            // A symlink pointing outside, then a file written "through" it.
            let mut h = tar::Header::new_gnu();
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_size(0);
            h.set_mode(0o777);
            b.append_link(&mut h, "esc", d.path()).unwrap();
            let mut h = tar::Header::new_gnu();
            h.set_size(4);
            h.set_mode(0o644);
            h.set_cksum();
            b.append_data(&mut h, "esc/pwned", &b"evil"[..]).unwrap();
            b.finish().unwrap();
        }
        let dest = d.path().join("x");
        fs::create_dir(&dest).unwrap();
        let _ = extract(&JobCtx::headless(JobKind::Extract), &out, &dest, None, false);
        assert!(!d.path().join("pwned").exists());
    }

    #[test]
    fn external_tar_xz_if_available() {
        if !tool_available("bsdtar") || !tool_available("tar") {
            return;
        }
        let d = tempfile::tempdir().unwrap();
        let _ = sample(d.path());
        let out = d.path().join("a.tar.xz");
        let ok = Command::new("tar")
            .arg("-cJf")
            .arg(&out)
            .arg("-C")
            .arg(d.path())
            .arg("data")
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !ok {
            return;
        }
        let dest = d.path().join("x");
        fs::create_dir(&dest).unwrap();
        extract(&JobCtx::headless(JobKind::Extract), &out, &dest, None, false).unwrap();
        assert_eq!(fs::read_to_string(dest.join("data/a.txt")).unwrap(), "hello archive");
        let info = list(&out, None).unwrap();
        assert!(info.items.iter().any(|i| i.name.contains("a.txt")));
    }

    #[test]
    fn rar_via_7z_if_available() {
        // Creating RAR needs the proprietary `rar` tool; only test detection.
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.rar");
        fs::write(&p, b"Rar!\x1a\x07\x01\x00").unwrap();
        assert_eq!(detect(&p), Some(DetectedFormat::Rar));
    }
}

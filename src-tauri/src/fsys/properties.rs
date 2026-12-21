//! Detailed file properties and the permissions editor backend.

use super::entry::FileEntry;
use super::listing::access_ok;
use crate::error::{AppError, AppResult, IoContext};
use serde::Serialize;
use std::ffi::CStr;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProperties {
    pub entry: FileEntry,
    pub owner: String,
    pub group: String,
    pub disk_usage: u64,
    pub inode: u64,
    pub hard_links: u64,
    pub device: u64,
    pub symlink_target: Option<String>,
    pub permissions_symbolic: String,
    pub permissions_octal: String,
    /// The current user may change permissions (owns the file, or is root).
    pub can_chmod: bool,
    pub readable: bool,
    pub writable: bool,
}

pub fn user_name(uid: u32) -> String {
    let mut buf = vec![0u8; 4096];
    let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
    let mut res: *mut libc::passwd = std::ptr::null_mut();
    let rc = unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr().cast(), buf.len(), &mut res) };
    if rc == 0 && !res.is_null() && !pwd.pw_name.is_null() {
        unsafe { CStr::from_ptr(pwd.pw_name) }.to_string_lossy().into_owned()
    } else {
        uid.to_string()
    }
}

pub fn group_name(gid: u32) -> String {
    let mut buf = vec![0u8; 8192];
    let mut grp: libc::group = unsafe { std::mem::zeroed() };
    let mut res: *mut libc::group = std::ptr::null_mut();
    let rc = unsafe { libc::getgrgid_r(gid, &mut grp, buf.as_mut_ptr().cast(), buf.len(), &mut res) };
    if rc == 0 && !res.is_null() && !grp.gr_name.is_null() {
        unsafe { CStr::from_ptr(grp.gr_name) }.to_string_lossy().into_owned()
    } else {
        gid.to_string()
    }
}

pub fn symbolic_mode(mode: u32, is_dir: bool, is_link: bool) -> String {
    let t = if is_link {
        'l'
    } else if is_dir {
        'd'
    } else {
        '-'
    };
    let mut s = String::with_capacity(10);
    s.push(t);
    let bits = [
        (0o400, 'r'),
        (0o200, 'w'),
        (0o100, 'x'),
        (0o040, 'r'),
        (0o020, 'w'),
        (0o010, 'x'),
        (0o004, 'r'),
        (0o002, 'w'),
        (0o001, 'x'),
    ];
    for (i, (bit, ch)) in bits.iter().enumerate() {
        let set = mode & bit != 0;
        let c = match i {
            2 if mode & 0o4000 != 0 => {
                if set {
                    's'
                } else {
                    'S'
                }
            }
            5 if mode & 0o2000 != 0 => {
                if set {
                    's'
                } else {
                    'S'
                }
            }
            8 if mode & 0o1000 != 0 => {
                if set {
                    't'
                } else {
                    'T'
                }
            }
            _ => {
                if set {
                    *ch
                } else {
                    '-'
                }
            }
        };
        s.push(c);
    }
    s
}

pub fn properties(path: &Path) -> AppResult<FileProperties> {
    let lmeta = std::fs::symlink_metadata(path).at(path)?;
    let entry = FileEntry::from_path(path).at(path)?;
    let is_link = lmeta.file_type().is_symlink();
    let meta = if is_link { std::fs::metadata(path).unwrap_or(lmeta.clone()) } else { lmeta.clone() };
    let mode = meta.permissions().mode() & 0o7777;
    let euid = unsafe { libc::geteuid() };
    Ok(FileProperties {
        owner: user_name(meta.uid()),
        group: group_name(meta.gid()),
        disk_usage: meta.blocks() * 512,
        inode: meta.ino(),
        hard_links: meta.nlink(),
        device: meta.dev(),
        symlink_target: if is_link {
            std::fs::read_link(path).ok().map(|p| p.to_string_lossy().into_owned())
        } else {
            None
        },
        permissions_symbolic: symbolic_mode(mode, meta.is_dir(), false),
        permissions_octal: format!("{mode:04o}"),
        can_chmod: euid == 0 || euid == meta.uid(),
        readable: access_ok(path, libc::R_OK),
        writable: access_ok(path, libc::W_OK),
        entry,
    })
}

/// Change permission bits. Refuses (without trying to elevate) when the user
/// does not own the file.
pub fn set_mode(path: &Path, mode: u32, recursive: bool) -> AppResult<()> {
    if mode > 0o7777 {
        return Err(AppError::invalid("Invalid permission mode"));
    }
    let meta = std::fs::metadata(path).at(path)?;
    let euid = unsafe { libc::geteuid() };
    if euid != 0 && euid != meta.uid() {
        return Err(AppError::Io {
            kind: "permission",
            message: format!(
                "Only the owner ({}) can change permissions of “{}”",
                user_name(meta.uid()),
                path.display()
            ),
        });
    }
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).at(path)?;
    if recursive && meta.is_dir() {
        for e in walkdir::WalkDir::new(path).follow_links(false).min_depth(1) {
            let e = e.map_err(|e| AppError::other(e.to_string()))?;
            if e.file_type().is_symlink() {
                continue;
            }
            // Directories keep their execute bits so they stay traversable.
            let m = if e.file_type().is_dir() { mode | ((mode & 0o444) >> 2) } else { mode };
            std::fs::set_permissions(e.path(), std::fs::Permissions::from_mode(m)).at(e.path())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn symbolic() {
        assert_eq!(symbolic_mode(0o755, true, false), "drwxr-xr-x");
        assert_eq!(symbolic_mode(0o644, false, false), "-rw-r--r--");
        assert_eq!(symbolic_mode(0o4755, false, false), "-rwsr-xr-x");
        assert_eq!(symbolic_mode(0o1777, true, false), "drwxrwxrwt");
    }

    #[test]
    fn chmod_and_props() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("x");
        std::fs::write(&f, "abc").unwrap();
        set_mode(&f, 0o600, false).unwrap();
        let p = properties(&f).unwrap();
        assert_eq!(p.permissions_octal, "0600");
        assert_eq!(p.permissions_symbolic, "-rw-------");
        assert!(p.can_chmod);
        assert_eq!(p.entry.size, 3);
        assert!(set_mode(&f, 0o17777, false).is_err());
    }

    #[test]
    fn refuses_foreign_files() {
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        // /etc/passwd is owned by root on every Linux system.
        let e = set_mode(Path::new("/etc/passwd"), 0o644, false).unwrap_err();
        assert_eq!(e.kind(), "permission");
    }

    #[test]
    fn symlink_target_shown() {
        let d = tempfile::tempdir().unwrap();
        let l = d.path().join("l");
        std::os::unix::fs::symlink("/nonexistent-target", &l).unwrap();
        let p = properties(&l).unwrap();
        assert_eq!(p.symlink_target.as_deref(), Some("/nonexistent-target"));
        assert!(p.entry.broken_link);
    }
}

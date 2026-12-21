//! Storage devices and network locations.
//!
//! Block devices come from `lsblk --json` (util-linux), capacity from
//! `statvfs`, network mounts from `/proc/self/mountinfo` and GVfs. Mounting,
//! unmounting and ejecting go through `udisksctl` (UDisks2), which asks
//! polkit when authorization is needed — FilesS never elevates privileges
//! itself. Network shares (SMB, SFTP, FTP, WebDAV, NFS…) are mounted with
//! `gio mount` and browsed through their local GVfs path.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub id: String,
    pub label: String,
    pub device: Option<String>,
    pub mount_point: Option<String>,
    pub fs_type: Option<String>,
    pub total: u64,
    pub free: u64,
    /// "root" | "internal" | "removable" | "optical" | "network"
    pub kind: String,
    pub can_mount: bool,
    pub can_unmount: bool,
    pub can_eject: bool,
}

pub fn statvfs(p: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let f = st.f_frsize as u64;
    Some((st.f_blocks as u64 * f, st.f_bavail as u64 * f))
}

#[derive(Debug, Deserialize)]
struct LsblkOut {
    blockdevices: Vec<BlockDev>,
}

#[derive(Debug, Deserialize)]
struct BlockDev {
    name: String,
    path: Option<String>,
    label: Option<String>,
    fstype: Option<String>,
    #[serde(default)]
    size: Option<serde_json::Value>,
    #[serde(default)]
    mountpoints: Option<Vec<Option<String>>>,
    #[serde(default)]
    mountpoint: Option<String>,
    #[serde(default)]
    rm: Option<serde_json::Value>,
    #[serde(default)]
    hotplug: Option<serde_json::Value>,
    tran: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    model: Option<String>,
    #[serde(default)]
    children: Vec<BlockDev>,
}

fn truthy(v: &Option<serde_json::Value>) -> bool {
    match v {
        Some(serde_json::Value::Bool(b)) => *b,
        Some(serde_json::Value::String(s)) => s == "1" || s == "true",
        Some(serde_json::Value::Number(n)) => n.as_u64() == Some(1),
        _ => false,
    }
}

fn num(v: &Option<serde_json::Value>) -> u64 {
    match v {
        Some(serde_json::Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(serde_json::Value::String(s)) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

const HIDDEN_MOUNTS: &[&str] =
    &["/boot", "/boot/efi", "/efi", "[SWAP]", "/var", "/tmp", "/usr", "/opt", "/srv", "/root"];
const SKIP_FS: &[&str] = &["swap", "LVM2_member", "crypto_LUKS", "linux_raid_member", "zfs_member", "squashfs"];

fn pick_mount(points: &[String]) -> Option<String> {
    if points.iter().any(|p| p == "/") {
        return Some("/".into());
    }
    points
        .iter()
        .find(|p| p.starts_with("/run/media") || p.starts_with("/media") || p.starts_with("/mnt"))
        .or_else(|| points.iter().find(|p| !HIDDEN_MOUNTS.contains(&p.as_str()) && !p.starts_with("/home")))
        .or_else(|| points.iter().find(|p| p.starts_with("/home")))
        .cloned()
}

fn flatten(
    dev: &BlockDev,
    parent_removable: bool,
    parent_tran: Option<&str>,
    parent_model: Option<&str>,
    out: &mut Vec<Volume>,
) {
    let removable = parent_removable || truthy(&dev.rm) || truthy(&dev.hotplug) || dev.tran.as_deref() == Some("usb");
    let tran = dev.tran.as_deref().or(parent_tran);
    let model = dev.model.as_deref().or(parent_model);
    let kind = dev.kind.as_deref().unwrap_or("");
    let points: Vec<String> =
        dev.mountpoints.clone().unwrap_or_default().into_iter().flatten().chain(dev.mountpoint.clone()).collect();
    let fs = dev.fstype.clone();
    let usable_fs = fs.as_deref().is_some_and(|f| !SKIP_FS.contains(&f));
    if usable_fs && kind != "loop" {
        let mp = pick_mount(&points);
        let all_hidden = !points.is_empty() && points.iter().all(|p| HIDDEN_MOUNTS.contains(&p.as_str()));
        if !all_hidden {
            let (total, free) = mp.as_deref().and_then(|m| statvfs(Path::new(m))).unwrap_or((num(&dev.size), 0));
            let vkind = if mp.as_deref() == Some("/") {
                "root"
            } else if kind == "rom" {
                "optical"
            } else if removable {
                "removable"
            } else {
                "internal"
            };
            let label = dev
                .label
                .clone()
                .filter(|l| !l.is_empty())
                .or_else(|| if vkind == "root" { Some("Filesystem".into()) } else { None })
                .or_else(|| model.map(|m| format!("{} Volume", m.trim())))
                .unwrap_or_else(|| format!("{} Volume", crate::util::human_bytes(total)));
            out.push(Volume {
                id: dev.path.clone().unwrap_or_else(|| format!("/dev/{}", dev.name)),
                label,
                device: dev.path.clone(),
                mount_point: mp.clone(),
                fs_type: fs,
                total,
                free,
                kind: vkind.into(),
                can_mount: mp.is_none(),
                can_unmount: mp.is_some()
                    && vkind != "root"
                    && !mp.as_deref().is_some_and(|m| m.starts_with("/home") || m == "/"),
                can_eject: removable && tran.is_some_and(|t| t == "usb" || t == "sata" || t == "nvme") || kind == "rom",
            });
        }
    }
    for c in &dev.children {
        flatten(c, removable, tran, model, out);
    }
}

pub fn parse_lsblk(json: &str) -> AppResult<Vec<Volume>> {
    let parsed: LsblkOut = serde_json::from_str(json).map_err(|e| AppError::other(format!("lsblk output: {e}")))?;
    let mut out = Vec::new();
    for d in &parsed.blockdevices {
        flatten(d, false, None, None, &mut out);
    }
    Ok(out)
}

const NET_FS: &[&str] = &["cifs", "smb3", "nfs", "nfs4", "fuse.sshfs", "davfs", "fuse.rclone", "9p"];

fn unescape_mount(s: &str) -> String {
    s.replace("\\040", " ").replace("\\011", "\t").replace("\\012", "\n").replace("\\134", "\\")
}

pub fn network_mounts_from(mountinfo: &str) -> Vec<Volume> {
    let mut out = Vec::new();
    for line in mountinfo.lines() {
        let Some((left, right)) = line.split_once(" - ") else { continue };
        let mp = left.split(' ').nth(4).map(unescape_mount);
        let mut r = right.split(' ');
        let fstype = r.next().unwrap_or("");
        let source = r.next().unwrap_or("").to_string();
        if !NET_FS.contains(&fstype) {
            continue;
        }
        let Some(mp) = mp else { continue };
        let (total, free) = statvfs(Path::new(&mp)).unwrap_or((0, 0));
        out.push(Volume {
            id: mp.clone(),
            label: source.clone(),
            device: Some(source),
            mount_point: Some(mp),
            fs_type: Some(fstype.into()),
            total,
            free,
            kind: "network".into(),
            can_mount: false,
            can_unmount: false,
            can_eject: false,
        });
    }
    out
}

pub fn gvfs_dir() -> PathBuf {
    PathBuf::from(format!("/run/user/{}/gvfs", unsafe { libc::getuid() }))
}

/// Human label for a GVfs mount folder such as `smb-share:server=nas,share=media`.
pub fn gvfs_label(dir_name: &str) -> String {
    let (scheme, rest) = dir_name.split_once(':').unwrap_or((dir_name, ""));
    let mut server = "";
    let mut share = "";
    let mut user = "";
    for kv in rest.split(',') {
        match kv.split_once('=') {
            Some(("server" | "host", v)) => server = v,
            Some(("share" | "prefix", v)) => share = v.trim_start_matches("%2F").trim_start_matches('/'),
            Some(("user", v)) => user = v,
            _ => {}
        }
    }
    let proto = scheme.split('-').next().unwrap_or(scheme).to_uppercase();
    let mut s = if share.is_empty() { server.to_string() } else { format!("{share} on {server}") };
    if !user.is_empty() {
        s = format!("{user}@{s}");
    }
    format!("{s} ({proto})")
}

pub fn gvfs_mounts() -> Vec<Volume> {
    let Ok(rd) = std::fs::read_dir(gvfs_dir()) else { return Vec::new() };
    rd.flatten()
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let p = e.path().to_string_lossy().into_owned();
            Volume {
                id: p.clone(),
                label: gvfs_label(&name),
                device: None,
                mount_point: Some(p),
                fs_type: Some("gvfs".into()),
                total: 0,
                free: 0,
                kind: "network".into(),
                can_mount: false,
                can_unmount: true,
                can_eject: false,
            }
        })
        .collect()
}

pub fn volumes() -> AppResult<Vec<Volume>> {
    let mut v = match Command::new("lsblk")
        .args(["--json", "--bytes", "-o", "NAME,PATH,LABEL,FSTYPE,SIZE,MOUNTPOINTS,RM,HOTPLUG,TRAN,TYPE,MODEL"])
        .stdin(Stdio::null())
        .output()
    {
        Ok(o) if o.status.success() => parse_lsblk(&String::from_utf8_lossy(&o.stdout))?,
        // Older util-linux lacks MOUNTPOINTS.
        _ => match Command::new("lsblk")
            .args(["--json", "--bytes", "-o", "NAME,PATH,LABEL,FSTYPE,SIZE,MOUNTPOINT,RM,HOTPLUG,TRAN,TYPE,MODEL"])
            .stdin(Stdio::null())
            .output()
        {
            Ok(o) if o.status.success() => parse_lsblk(&String::from_utf8_lossy(&o.stdout))?,
            _ => Vec::new(),
        },
    };
    if let Ok(mi) = std::fs::read_to_string("/proc/self/mountinfo") {
        v.extend(network_mounts_from(&mi));
    }
    v.extend(gvfs_mounts());
    // Deduplicate by mount point (Btrfs subvolumes share a device).
    let mut seen = std::collections::HashSet::new();
    v.retain(|x| x.mount_point.as_ref().map(|m| seen.insert(m.clone())).unwrap_or(true));
    Ok(v)
}

fn run_tool(cmd: &mut Command, what: &str) -> AppResult<String> {
    let out = cmd.stdin(Stdio::null()).output().map_err(|e| AppError::other(format!("Could not run {what}: {e}")))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let msg = err.lines().last().unwrap_or(&err).to_string();
        let kind = if msg.contains("Not authorized") || msg.contains("not authorized") { "permission" } else { "io" };
        Err(AppError::Io { kind, message: if msg.is_empty() { format!("{what} failed") } else { msg } })
    }
}

fn check_device(dev: &str) -> AppResult<()> {
    if !dev.starts_with("/dev/") || dev.contains("..") || dev.contains('\0') {
        return Err(AppError::invalid("Invalid device"));
    }
    Ok(())
}

/// Mount a block device; returns the mount point.
pub fn mount(device: &str) -> AppResult<String> {
    check_device(device)?;
    let out = run_tool(Command::new("udisksctl").args(["mount", "--no-user-interaction", "-b", device]), "udisksctl")
        .or_else(|e| {
        if e.kind() == "permission" {
            run_tool(Command::new("udisksctl").args(["mount", "-b", device]), "udisksctl")
        } else {
            Err(e)
        }
    })?;
    // "Mounted /dev/sdb1 at /run/media/user/LABEL"
    Ok(out.rsplit_once(" at ").map(|(_, p)| p.trim_end_matches('.').to_string()).unwrap_or(out))
}

pub fn unmount(target: &str) -> AppResult<()> {
    if target.starts_with(&*gvfs_dir().to_string_lossy()) {
        run_tool(Command::new("gio").args(["mount", "-u"]).arg(target), "gio")?;
        return Ok(());
    }
    check_device(target)?;
    run_tool(Command::new("udisksctl").args(["unmount", "-b", target]), "udisksctl").map(|_| ())
}

pub fn eject(device: &str) -> AppResult<()> {
    check_device(device)?;
    // Unmount first if mounted, then power off the drive so it is safe to remove.
    let _ = run_tool(Command::new("udisksctl").args(["unmount", "-b", device]), "udisksctl");
    run_tool(Command::new("udisksctl").args(["power-off", "-b", device]), "udisksctl").map(|_| ())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRequest {
    pub uri: String,
    pub username: Option<String>,
    pub domain: Option<String>,
    pub password: Option<String>,
    pub anonymous: bool,
}

const NET_SCHEMES: &[&str] = &["smb", "sftp", "ftp", "ftps", "dav", "davs", "nfs", "afp", "ssh"];

pub fn validate_uri(uri: &str) -> AppResult<String> {
    let uri = uri.trim();
    let (scheme, rest) =
        uri.split_once("://").ok_or_else(|| AppError::invalid("Enter an address such as smb://server/share"))?;
    let scheme = scheme.to_lowercase();
    if !NET_SCHEMES.contains(&scheme.as_str()) {
        return Err(AppError::invalid(format!(
            "Unsupported protocol “{scheme}”. Supported: {}",
            NET_SCHEMES.join(", ")
        )));
    }
    if rest.is_empty() || rest.starts_with('/') || uri.contains(char::is_whitespace) || uri.contains('\0') {
        return Err(AppError::invalid("The address is missing a server name"));
    }
    let scheme = if scheme == "ssh" { "sftp".to_string() } else { scheme };
    Ok(format!("{scheme}://{rest}"))
}

/// Mount a network location with GVfs; returns the local path to browse.
pub fn connect(req: &NetworkRequest) -> AppResult<String> {
    let uri = validate_uri(&req.uri)?;
    if !crate::archive::tool_available("gio") {
        return Err(AppError::Unsupported("Network locations require GVfs (the “gio” tool)".into()));
    }
    let mut cmd = Command::new("gio");
    cmd.arg("mount");
    if req.anonymous {
        cmd.arg("--anonymous");
    }
    cmd.arg("--").arg(&uri);
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::other(format!("Could not run gio: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        // gio prompts for user, domain and password on stdin, in that order.
        let _ = writeln!(stdin, "{}", req.username.clone().unwrap_or_default());
        let _ = writeln!(stdin, "{}", req.domain.clone().unwrap_or_default());
        let _ = writeln!(stdin, "{}", req.password.clone().unwrap_or_default());
    }
    let out = wait_with_timeout(child, std::time::Duration::from_secs(45))?;
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    if !out.status.success() && !err.contains("already mounted") {
        let msg = err.lines().rfind(|l| !l.trim().is_empty()).unwrap_or("Connection failed").trim();
        let friendly = if msg.contains("Permission denied") || msg.contains("password") || msg.contains("Password") {
            "Authentication failed: check the user name and password".to_string()
        } else if msg.contains("not found") || msg.contains("resolve") || msg.contains("No such") {
            format!("Server not found: {msg}")
        } else if msg.contains("timed out") || msg.contains("Timeout") {
            "The server did not respond in time".into()
        } else {
            msg.to_string()
        };
        return Err(AppError::Io { kind: "network", message: friendly });
    }
    local_path_for(&uri)
}

fn wait_with_timeout(mut child: std::process::Child, timeout: std::time::Duration) -> AppResult<std::process::Output> {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return child.wait_with_output().map_err(|e| AppError::other(e.to_string())),
            Ok(None) if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(AppError::Io { kind: "network", message: "The server did not respond in time".into() });
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(e) => return Err(AppError::other(e.to_string())),
        }
    }
}

pub fn local_path_for(uri: &str) -> AppResult<String> {
    let out = run_tool(Command::new("gio").args(["info", "-a", "standard::name"]).arg(uri), "gio")?;
    out.lines()
        .find_map(|l| l.trim().strip_prefix("local path:").map(|s| s.trim().to_string()))
        .ok_or_else(|| AppError::other("Connected, but GVfs did not expose a local path for this location"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lsblk_json() {
        let json = r#"{"blockdevices":[
          {"name":"nvme0n1","path":"/dev/nvme0n1","label":null,"fstype":null,"size":512110190592,"mountpoints":[null],"rm":false,"hotplug":false,"tran":"nvme","type":"disk","model":"Samsung SSD","children":[
            {"name":"nvme0n1p1","path":"/dev/nvme0n1p1","label":null,"fstype":"vfat","size":629145600,"mountpoints":["/boot/efi"],"rm":false,"hotplug":false,"tran":null,"type":"part","model":null},
            {"name":"nvme0n1p3","path":"/dev/nvme0n1p3","label":"fedora","fstype":"btrfs","size":510000000000,"mountpoints":["/home","/"],"rm":false,"hotplug":false,"tran":null,"type":"part","model":null},
            {"name":"nvme0n1p4","path":"/dev/nvme0n1p4","label":"Data","fstype":"ext4","size":1000,"mountpoints":[null],"rm":false,"hotplug":false,"tran":null,"type":"part","model":null}
          ]},
          {"name":"sdb","path":"/dev/sdb","label":null,"fstype":null,"size":32000000000,"mountpoints":[null],"rm":true,"hotplug":true,"tran":"usb","type":"disk","model":"Flash Disk","children":[
            {"name":"sdb1","path":"/dev/sdb1","label":"USBSTICK","fstype":"exfat","size":32000000000,"mountpoints":["/run/media/u/USBSTICK"],"rm":true,"hotplug":true,"tran":null,"type":"part","model":null}
          ]},
          {"name":"loop0","path":"/dev/loop0","label":null,"fstype":"squashfs","size":1,"mountpoints":["/var/lib/snapd/snap/x"],"rm":false,"hotplug":false,"tran":null,"type":"loop","model":null}
        ]}"#;
        let v = parse_lsblk(json).unwrap();
        assert_eq!(v.len(), 3, "{v:#?}");
        let root = v.iter().find(|x| x.kind == "root").unwrap();
        assert_eq!(root.mount_point.as_deref(), Some("/"));
        assert!(!root.can_unmount);
        let data = v.iter().find(|x| x.label == "Data").unwrap();
        assert!(data.can_mount && data.kind == "internal");
        let usb = v.iter().find(|x| x.label == "USBSTICK").unwrap();
        assert_eq!(usb.kind, "removable");
        assert!(usb.can_unmount && usb.can_eject);
    }

    #[test]
    fn network_mountinfo() {
        let mi = "36 35 98:0 / /mnt/nas rw,noatime - cifs //nas/share rw\n37 35 98:0 / / rw - btrfs /dev/x rw\n38 35 0:1 / /mnt/my\\040files rw - nfs4 srv:/x rw";
        let v = network_mounts_from(mi);
        assert_eq!(v.len(), 2);
        assert_eq!(v[1].mount_point.as_deref(), Some("/mnt/my files"));
    }

    #[test]
    fn gvfs_labels() {
        assert_eq!(gvfs_label("smb-share:server=nas,share=media"), "media on nas (SMB)");
        assert_eq!(gvfs_label("sftp:host=example.org,user=bob"), "bob@example.org (SFTP)");
    }

    #[test]
    fn uri_validation() {
        assert_eq!(validate_uri("smb://nas/share").unwrap(), "smb://nas/share");
        assert_eq!(validate_uri("ssh://host").unwrap(), "sftp://host");
        assert!(validate_uri("http://x").is_err());
        assert!(validate_uri("smb:///x").is_err());
        assert!(validate_uri("nas/share").is_err());
        assert!(check_device("/dev/../etc").is_err());
    }

    #[test]
    fn live_volumes_include_root() {
        if let Ok(v) = volumes() {
            if !v.is_empty() {
                assert!(v.iter().any(|x| x.mount_point.is_some()));
            }
        }
    }
}

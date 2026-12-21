//! Desktop integration: installed applications (`.desktop` files), default
//! applications per MIME type (`mimeapps.list`), launching apps and terminals.
//!
//! Commands are always spawned directly with an argument vector built from
//! the Desktop Entry `Exec` grammar — never through a shell — so file names
//! can never inject commands.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    pub id: String,
    pub name: String,
    pub exec: String,
    pub icon: Option<String>,
    pub icon_path: Option<String>,
    pub mime_types: Vec<String>,
    pub terminal: bool,
    pub no_display: bool,
    pub file: String,
}

pub fn data_dirs() -> Vec<PathBuf> {
    let mut v = vec![dirs::data_dir().unwrap_or_else(|| crate::fsys::paths::home().join(".local/share"))];
    let sys = std::env::var("XDG_DATA_DIRS").unwrap_or_default();
    let sys = if sys.is_empty() { "/usr/local/share:/usr/share".to_string() } else { sys };
    for d in sys.split(':').filter(|s| !s.is_empty()) {
        v.push(PathBuf::from(d));
    }
    for extra in ["/var/lib/flatpak/exports/share", "/usr/share"] {
        let p = PathBuf::from(extra);
        if !v.contains(&p) {
            v.push(p);
        }
    }
    let fp = crate::fsys::paths::home().join(".local/share/flatpak/exports/share");
    if !v.contains(&fp) {
        v.push(fp);
    }
    v
}

/// Parse the `[Desktop Entry]` group of a desktop file.
pub fn parse_desktop(id: &str, file: &Path, content: &str) -> Option<DesktopApp> {
    let mut in_entry = false;
    let mut kv: HashMap<&str, &str> = HashMap::new();
    for line in content.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            kv.entry(k.trim()).or_insert(v.trim());
        }
    }
    if kv.get("Type").copied() != Some("Application") || kv.get("Hidden").copied() == Some("true") {
        return None;
    }
    let exec = kv.get("Exec")?.to_string();
    if let Some(try_exec) = kv.get("TryExec") {
        if !try_exec.is_empty() && which(try_exec).is_none() {
            return None;
        }
    }
    let icon = kv.get("Icon").map(|s| s.to_string());
    Some(DesktopApp {
        id: id.to_string(),
        name: kv.get("Name").unwrap_or(&id).to_string(),
        exec,
        icon_path: icon.as_deref().and_then(resolve_icon),
        icon,
        mime_types: kv
            .get("MimeType")
            .map(|m| m.split(';').filter(|s| !s.is_empty()).map(String::from).collect())
            .unwrap_or_default(),
        terminal: kv.get("Terminal").copied() == Some("true"),
        no_display: kv.get("NoDisplay").copied() == Some("true"),
        file: file.to_string_lossy().into_owned(),
    })
}

pub fn which(cmd: &str) -> Option<PathBuf> {
    if cmd.contains('/') {
        return Path::new(cmd).is_file().then(|| PathBuf::from(cmd));
    }
    std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(cmd)).find(|c| c.is_file()))
}

pub fn resolve_icon(name: &str) -> Option<String> {
    if name.starts_with('/') {
        return Path::new(name).is_file().then(|| name.to_string());
    }
    let mut bases: Vec<PathBuf> = vec![crate::fsys::paths::home().join(".icons")];
    for d in data_dirs() {
        bases.push(d.join("icons"));
    }
    let themes = ["hicolor", "breeze", "Adwaita"];
    let sizes = ["scalable", "48x48", "64x64", "128x128", "256x256", "32x32"];
    for base in &bases {
        for theme in themes {
            for size in sizes {
                for ext in ["svg", "png"] {
                    let p = base.join(theme).join(size).join("apps").join(format!("{name}.{ext}"));
                    if p.is_file() {
                        return Some(p.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    for ext in ["svg", "png", "xpm"] {
        let p = PathBuf::from(format!("/usr/share/pixmaps/{name}.{ext}"));
        if p.is_file() {
            return Some(p.to_string_lossy().into_owned());
        }
    }
    None
}

/// All installed applications keyed by desktop-file id (user entries override system ones).
pub fn all_apps() -> BTreeMap<String, DesktopApp> {
    let mut map = BTreeMap::new();
    for dir in data_dirs().iter().rev() {
        let apps = dir.join("applications");
        for e in walkdir::WalkDir::new(&apps).max_depth(3).into_iter().flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("desktop") {
                continue;
            }
            let rel = p.strip_prefix(&apps).unwrap_or(p).to_string_lossy().replace('/', "-");
            if let Ok(content) = std::fs::read_to_string(p) {
                match parse_desktop(&rel, p, &content) {
                    Some(app) => {
                        map.insert(rel, app);
                    }
                    None => {
                        // A user-level Hidden entry removes the system one.
                        map.remove(&rel);
                    }
                }
            }
        }
    }
    map
}

fn mimeapps_files() -> Vec<PathBuf> {
    let cfg = dirs::config_dir().unwrap_or_else(|| crate::fsys::paths::home().join(".config"));
    let mut v = Vec::new();
    if let Ok(desk) = std::env::var("XDG_CURRENT_DESKTOP") {
        for d in desk.split(':') {
            v.push(cfg.join(format!("{}-mimeapps.list", d.to_lowercase())));
        }
    }
    v.push(cfg.join("mimeapps.list"));
    v.push(PathBuf::from("/etc/xdg/mimeapps.list"));
    for d in data_dirs() {
        v.push(d.join("applications/mimeapps.list"));
    }
    v
}

fn section_values(content: &str, section: &str, mime: &str) -> Vec<String> {
    let mut in_sec = false;
    for line in content.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            in_sec = l == format!("[{section}]");
            continue;
        }
        if in_sec {
            if let Some((k, v)) = l.split_once('=') {
                if k.trim() == mime {
                    return v.split(';').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
                }
            }
        }
    }
    Vec::new()
}

pub fn default_app_id(mime: &str, apps: &BTreeMap<String, DesktopApp>) -> Option<String> {
    for f in mimeapps_files() {
        if let Ok(c) = std::fs::read_to_string(&f) {
            for id in section_values(&c, "Default Applications", mime) {
                if apps.contains_key(&id) {
                    return Some(id);
                }
            }
        }
    }
    None
}

fn mime_fallbacks(mime: &str) -> Vec<String> {
    let mut v = vec![mime.to_string()];
    if mime.starts_with("text/")
        || matches!(
            mime,
            "application/json"
                | "application/xml"
                | "application/toml"
                | "application/yaml"
                | "application/x-shellscript"
                | "application/javascript"
        )
    {
        v.push("text/plain".into());
    }
    if mime == "application/x-compressed-tar" {
        v.push("application/gzip".into());
    }
    v
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppsForMime {
    pub mime: String,
    pub default_id: Option<String>,
    pub recommended: Vec<DesktopApp>,
    pub other: Vec<DesktopApp>,
}

pub fn apps_for_mime(mime: &str) -> AppsForMime {
    let apps = all_apps();
    let candidates = mime_fallbacks(mime);
    let mut default_id = None;
    for m in &candidates {
        if let Some(d) = default_app_id(m, &apps) {
            default_id = Some(d);
            break;
        }
    }
    let mut added: Vec<String> = Vec::new();
    for f in mimeapps_files() {
        if let Ok(c) = std::fs::read_to_string(&f) {
            for m in &candidates {
                added.extend(section_values(&c, "Added Associations", m));
            }
        }
    }
    let mut recommended = Vec::new();
    let mut other = Vec::new();
    for (id, app) in &apps {
        let matches = added.contains(id) || app.mime_types.iter().any(|m| candidates.contains(m));
        if matches {
            recommended.push(app.clone());
        } else if !app.no_display {
            other.push(app.clone());
        }
    }
    if let Some(d) = &default_id {
        if let Some(pos) = recommended.iter().position(|a| &a.id == d) {
            let a = recommended.remove(pos);
            recommended.insert(0, a);
        }
    }
    other.sort_by_key(|a| a.name.to_lowercase());
    AppsForMime { mime: mime.to_string(), default_id, recommended, other }
}

/// Rewrite one key of a section in an INI-style mimeapps.list, preserving the rest.
pub fn edit_mimeapps(content: &str, section: &str, mime: &str, value: Option<&str>) -> String {
    let header = format!("[{section}]");
    let mut out: Vec<String> = Vec::new();
    let mut in_sec = false;
    let mut found_sec = false;
    let mut written = false;
    for line in content.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            if in_sec && !written {
                if let Some(v) = value {
                    out.push(format!("{mime}={v};"));
                }
                written = true;
            }
            in_sec = t == header;
            found_sec |= in_sec;
            out.push(line.to_string());
            continue;
        }
        if in_sec {
            if let Some((k, _)) = t.split_once('=') {
                if k.trim() == mime {
                    if let Some(v) = value {
                        out.push(format!("{mime}={v};"));
                    }
                    written = true;
                    continue;
                }
            }
        }
        out.push(line.to_string());
    }
    if in_sec && !written {
        if let Some(v) = value {
            out.push(format!("{mime}={v};"));
        }
    } else if !found_sec {
        if let Some(v) = value {
            if !out.is_empty() && !out.last().is_some_and(|l| l.is_empty()) {
                out.push(String::new());
            }
            out.push(header);
            out.push(format!("{mime}={v};"));
        }
    }
    let mut s = out.join("\n");
    s.push('\n');
    s
}

fn user_mimeapps() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| crate::fsys::paths::home().join(".config")).join("mimeapps.list")
}

pub fn set_default(mime: &str, app_id: &str) -> AppResult<()> {
    if mime.contains(['\n', '=', '[']) || app_id.contains(['\n', '=', '[', ';']) {
        return Err(AppError::invalid("Invalid MIME type or application"));
    }
    if !all_apps().contains_key(app_id) {
        return Err(AppError::invalid("That application is not installed"));
    }
    let p = user_mimeapps();
    let c = std::fs::read_to_string(&p).unwrap_or_default();
    let c = edit_mimeapps(&c, "Default Applications", mime, Some(app_id));
    let existing = section_values(&c, "Added Associations", mime);
    let mut assoc = vec![app_id.to_string()];
    assoc.extend(existing.into_iter().filter(|x| x != app_id));
    let c = edit_mimeapps(&c, "Added Associations", mime, Some(&assoc.join(";")));
    write_atomic(&p, &c)
}

pub fn reset_default(mime: &str) -> AppResult<()> {
    let p = user_mimeapps();
    let Ok(c) = std::fs::read_to_string(&p) else { return Ok(()) };
    write_atomic(&p, &edit_mimeapps(&c, "Default Applications", mime, None))
}

fn write_atomic(p: &Path, content: &str) -> AppResult<()> {
    use crate::error::IoContext;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).at(parent)?;
    }
    let tmp = p.with_extension("filess-tmp");
    std::fs::write(&tmp, content).at(&tmp)?;
    std::fs::rename(&tmp, p).at(p)
}

/// Split a desktop-entry Exec value into arguments (quoting rules from the spec).
pub fn tokenize_exec(exec: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut has = false;
    let mut chars = exec.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                in_quotes = !in_quotes;
                has = true;
            }
            '\\' if in_quotes => {
                if let Some(&n) = chars.peek() {
                    if matches!(n, '"' | '`' | '$' | '\\') {
                        cur.push(n);
                        chars.next();
                        continue;
                    }
                }
                cur.push(c);
            }
            c if c.is_whitespace() && !in_quotes => {
                if has || !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            c => cur.push(c),
        }
    }
    if has || !cur.is_empty() {
        args.push(cur);
    }
    args
}

/// Expand field codes. Returns one argv per process to launch (`%f` with several
/// files launches the app once per file).
pub fn expand_exec(app: &DesktopApp, files: &[String]) -> Vec<Vec<String>> {
    let tokens = tokenize_exec(&app.exec);
    let single = tokens.iter().any(|t| t.contains("%f") || t.contains("%u"));
    let multi = tokens.iter().any(|t| t == "%F" || t == "%U");
    let groups: Vec<Vec<String>> = if single && !multi && files.len() > 1 {
        files.iter().map(|f| vec![f.clone()]).collect()
    } else {
        vec![files.to_vec()]
    };
    groups
        .into_iter()
        .map(|group| {
            let mut argv = Vec::new();
            for t in &tokens {
                match t.as_str() {
                    "%F" | "%U" => argv.extend(group.iter().cloned()),
                    "%f" | "%u" => {
                        if let Some(f) = group.first() {
                            argv.push(f.clone());
                        }
                    }
                    "%i" => {
                        if let Some(i) = &app.icon {
                            argv.push("--icon".into());
                            argv.push(i.clone());
                        }
                    }
                    "%c" => argv.push(app.name.clone()),
                    "%k" => argv.push(app.file.clone()),
                    "%d" | "%D" | "%n" | "%N" | "%v" | "%m" => {}
                    other => {
                        let mut s = String::new();
                        let mut it = other.chars().peekable();
                        while let Some(c) = it.next() {
                            if c == '%' {
                                match it.next() {
                                    Some('%') => s.push('%'),
                                    Some('f') | Some('u') => {
                                        if let Some(f) = group.first() {
                                            s.push_str(f)
                                        }
                                    }
                                    Some('c') => s.push_str(&app.name),
                                    Some('k') => s.push_str(&app.file),
                                    Some(_) | None => {}
                                }
                            } else {
                                s.push(c);
                            }
                        }
                        if !s.is_empty() {
                            argv.push(s);
                        }
                    }
                }
            }
            argv
        })
        .filter(|a| !a.is_empty())
        .collect()
}

/// Spawn a detached process (own process group, no inherited stdio) and reap it.
pub fn spawn_detached(argv: &[String], cwd: Option<&Path>) -> AppResult<()> {
    use std::os::unix::process::CommandExt;
    let (prog, args) = argv.split_first().ok_or_else(|| AppError::invalid("Empty command"))?;
    let mut cmd = Command::new(prog);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    // Don't leak our AppImage/Flatpak runtime variables into launched apps.
    for v in ["APPIMAGE", "APPDIR", "OWD", "ARGV0"] {
        cmd.env_remove(v);
    }
    let mut child = cmd.spawn().map_err(|e| AppError::other(format!("Could not start “{prog}”: {e}")))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn launch(app_id: &str, files: &[String]) -> AppResult<()> {
    let apps = all_apps();
    let app = apps.get(app_id).ok_or_else(|| AppError::invalid("That application is not installed"))?;
    let cwd = files.first().and_then(|f| Path::new(f).parent()).filter(|p| p.is_dir());
    for argv in expand_exec(app, files) {
        if app.terminal {
            let term =
                terminal_command(None, Some(&argv)).ok_or_else(|| AppError::other("No terminal emulator found"))?;
            spawn_detached(&term, cwd)?;
        } else {
            spawn_detached(&argv, cwd)?;
        }
    }
    Ok(())
}

/// Open with the default application, falling back to `xdg-open`.
pub fn open_default(path: &Path, mime: &str) -> AppResult<()> {
    let apps = all_apps();
    for m in mime_fallbacks(mime) {
        if let Some(id) = default_app_id(&m, &apps) {
            // Avoid recursion into ourselves for folders.
            if !id.to_lowercase().contains("filess") {
                return launch(&id, &[path.to_string_lossy().into_owned()]);
            }
        }
    }
    if which("xdg-open").is_some() {
        spawn_detached(&["xdg-open".into(), path.to_string_lossy().into_owned()], path.parent())
    } else {
        Err(AppError::other("No application is associated with this file type"))
    }
}

const TERMINALS: &[(&str, &[&str])] = &[
    ("konsole", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("ptyxis", &["--"]),
    ("kgx", &["--"]),
    ("xfce4-terminal", &["-x"]),
    ("alacritty", &["-e"]),
    ("kitty", &[]),
    ("foot", &[]),
    ("wezterm", &["start", "--"]),
    ("tilix", &["-e"]),
    ("terminator", &["-x"]),
    ("xterm", &["-e"]),
];

/// Build an argv that opens a terminal (optionally running `run`).
pub fn terminal_command(preferred: Option<&str>, run: Option<&[String]>) -> Option<Vec<String>> {
    let env_term = std::env::var("TERMINAL").ok();
    let mut order: Vec<String> = Vec::new();
    if let Some(p) = preferred.filter(|p| !p.is_empty()) {
        order.push(p.to_string());
    }
    if let Some(t) = env_term {
        order.push(t);
    }
    order.extend(TERMINALS.iter().map(|(n, _)| n.to_string()));
    for name in order {
        if which(&name).is_none() {
            continue;
        }
        let base = Path::new(&name).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or(name.clone());
        let exec_flag: &[&str] = TERMINALS.iter().find(|(n, _)| *n == base).map(|(_, f)| *f).unwrap_or(&["-e"]);
        let mut argv = vec![name.clone()];
        if let Some(cmd) = run {
            argv.extend(exec_flag.iter().map(|s| s.to_string()));
            argv.extend(cmd.iter().cloned());
        }
        return Some(argv);
    }
    None
}

pub fn open_terminal(dir: &Path, preferred: Option<&str>) -> AppResult<()> {
    let mut argv = terminal_command(preferred, None)
        .ok_or_else(|| AppError::other("No terminal emulator found. Set one in Settings → Advanced."))?;
    if argv[0].ends_with("konsole") {
        argv.push("--workdir".into());
        argv.push(dir.to_string_lossy().into_owned());
    }
    spawn_detached(&argv, Some(dir))
}

/// Run a user-defined custom action. The command template is tokenized like an
/// Exec line; `%f` = first path, `%F` = all paths, `%d` = folder, `%n` = file name.
pub fn run_custom_action(template: &str, paths: &[String], dir: &Path, in_terminal: bool) -> AppResult<()> {
    let tokens = tokenize_exec(template);
    if tokens.is_empty() {
        return Err(AppError::invalid("The action has no command"));
    }
    let first = paths.first().cloned().unwrap_or_default();
    let name = Path::new(&first).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut argv = Vec::new();
    for t in tokens {
        match t.as_str() {
            "%F" => argv.extend(paths.iter().cloned()),
            _ => argv.push(
                t.replace("%%", "\u{0}")
                    .replace("%f", &first)
                    .replace("%d", &dir.to_string_lossy())
                    .replace("%n", &name)
                    .replace('\u{0}', "%"),
            ),
        }
    }
    if in_terminal {
        let term = terminal_command(None, Some(&argv)).ok_or_else(|| AppError::other("No terminal emulator found"))?;
        spawn_detached(&term, Some(dir))
    } else {
        spawn_detached(&argv, Some(dir))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(exec: &str) -> DesktopApp {
        DesktopApp {
            id: "x.desktop".into(),
            name: "X".into(),
            exec: exec.into(),
            icon: Some("x".into()),
            icon_path: None,
            mime_types: vec![],
            terminal: false,
            no_display: false,
            file: "/usr/share/applications/x.desktop".into(),
        }
    }

    #[test]
    fn tokenizes_quotes() {
        assert_eq!(tokenize_exec(r#"foo "a b" c\ d "q\"x""#), vec!["foo", "a b", "c\\", "d", "q\"x"]);
        assert_eq!(tokenize_exec(r#"sh -c "echo \$HOME" """#), vec!["sh", "-c", "echo $HOME", ""]);
    }

    #[test]
    fn expands_field_codes_without_shell() {
        let files = vec!["/a b/$(rm -rf).txt".to_string(), "/c".to_string()];
        assert_eq!(expand_exec(&app("ed %F"), &files), vec![vec!["ed", "/a b/$(rm -rf).txt", "/c"]]);
        assert_eq!(expand_exec(&app("ed %f"), &files), vec![vec!["ed", "/a b/$(rm -rf).txt"], vec!["ed", "/c"]]);
        assert_eq!(expand_exec(&app("ed %i %c %%"), &[]), vec![vec!["ed", "--icon", "x", "X", "%"]]);
        assert_eq!(expand_exec(&app("ed --file=%f"), &files[..1]), vec![vec!["ed", "--file=/a b/$(rm -rf).txt"]]);
    }

    #[test]
    fn parses_desktop_files() {
        let c = "[Desktop Entry]\nType=Application\nName=Editor\nName[de]=Bearbeiter\nExec=editor %U\nMimeType=text/plain;text/x-c;\nIcon=editor\n[Desktop Action new]\nName=Other\nExec=bad\n";
        let a = parse_desktop("editor.desktop", Path::new("/x/editor.desktop"), c).unwrap();
        assert_eq!(a.name, "Editor");
        assert_eq!(a.exec, "editor %U");
        assert_eq!(a.mime_types, vec!["text/plain", "text/x-c"]);
        assert!(parse_desktop("l", Path::new("/l"), "[Desktop Entry]\nType=Link\nURL=x").is_none());
    }

    #[test]
    fn edits_mimeapps_preserving_content() {
        let c = "[Default Applications]\ntext/plain=old.desktop;\nimage/png=viewer.desktop;\n\n[Added Associations]\ntext/plain=old.desktop;\n";
        let e = edit_mimeapps(c, "Default Applications", "text/plain", Some("new.desktop"));
        assert!(e.contains("text/plain=new.desktop;"));
        assert!(e.contains("image/png=viewer.desktop;"));
        assert!(e.contains("[Added Associations]\ntext/plain=old.desktop;"));
        let r = edit_mimeapps(&e, "Default Applications", "text/plain", None);
        assert!(!r.contains("text/plain=new.desktop"));
        let fresh = edit_mimeapps("", "Default Applications", "a/b", Some("c.desktop"));
        assert_eq!(fresh, "[Default Applications]\na/b=c.desktop;\n");
        let add = edit_mimeapps("[Default Applications]\nx/y=z;\n", "Default Applications", "a/b", Some("c"));
        assert!(add.contains("x/y=z;") && add.contains("a/b=c;"));
    }

    #[test]
    fn finds_installed_apps() {
        // Every desktop system has at least a few applications.
        let apps = all_apps();
        if apps.is_empty() {
            return;
        }
        let r = apps_for_mime("text/plain");
        assert!(r.recommended.len() + r.other.len() > 0);
    }
}

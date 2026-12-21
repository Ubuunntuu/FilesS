//! Thumbnails and previews.
//!
//! Thumbnails: the shared freedesktop cache (`~/.cache/thumbnails`) is reused
//! when it holds a valid entry; otherwise FilesS renders one into its own cache
//! (`~/.cache/filess/thumbnails`). Images are decoded in-process; video frames
//! (`ffmpeg`) and PDF pages (`pdftoppm`) use system tools when installed.
//! Text previews read only the first part of a file.

use crate::error::{AppError, AppResult, IoContext};
use crate::fsys::paths::percent_encode_path;
use md5::{Digest, Md5};
use parking_lot::{Condvar, Mutex};
use serde::Serialize;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

pub fn cache_dir() -> PathBuf {
    dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("filess").join("thumbnails")
}

fn md5_hex(s: &str) -> String {
    Md5::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn file_uri(p: &Path) -> String {
    format!("file://{}", percent_encode_path(p))
}

/// Max bytes of an image file we are willing to decode for a thumbnail.
pub static MAX_THUMB_SOURCE: AtomicU64 = AtomicU64::new(64 * 1024 * 1024);

/// Limits concurrent thumbnail generation so scrolling a huge photo folder
/// cannot saturate every core.
struct Gate {
    count: Mutex<usize>,
    cv: Condvar,
}
static GATE: Gate = Gate { count: Mutex::new(0), cv: Condvar::new() };
const MAX_PARALLEL: usize = 3;

struct Permit;
impl Permit {
    fn acquire() -> Self {
        let mut c = GATE.count.lock();
        while *c >= MAX_PARALLEL {
            GATE.cv.wait(&mut c);
        }
        *c += 1;
        Permit
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        *GATE.count.lock() -= 1;
        GATE.cv.notify_one();
    }
}

/// Look for a valid thumbnail in the shared freedesktop cache.
fn shared_thumbnail(path: &Path, mtime: i64, size: u32) -> Option<PathBuf> {
    let base = dirs::cache_dir()?.join("thumbnails");
    let hash = md5_hex(&file_uri(path));
    let dirs: &[&str] = if size <= 128 {
        &["normal", "large"]
    } else if size <= 256 {
        &["large", "x-large"]
    } else {
        &["x-large", "xx-large"]
    };
    for d in dirs {
        let p = base.join(d).join(format!("{hash}.png"));
        if let Ok(bytes) = read_head(&p, 4096) {
            if png_text(&bytes, "Thumb::MTime").and_then(|v| v.parse::<i64>().ok()) == Some(mtime) {
                return Some(p);
            }
        }
    }
    None
}

fn read_head(p: &Path, n: usize) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(p)?;
    let mut buf = vec![0u8; n];
    let r = f.read(&mut buf)?;
    buf.truncate(r);
    Ok(buf)
}

/// Extract a tEXt chunk value from the head of a PNG file.
pub fn png_text(bytes: &[u8], key: &str) -> Option<String> {
    let needle = format!("{key}\0");
    let pos = bytes.windows(needle.len()).position(|w| w == needle.as_bytes())?;
    let start = pos + needle.len();
    let end = bytes[start..].iter().position(|b| !b.is_ascii_graphic()).map(|e| start + e).unwrap_or(bytes.len());
    Some(String::from_utf8_lossy(&bytes[start..end]).into_owned())
}

fn tool(name: &str) -> bool {
    crate::archive::tool_available(name)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thumbnail {
    pub path: String,
    pub width: u32,
    pub height: u32,
}

pub fn thumbnail(path: &Path, size: u32, allow_video: bool, allow_pdf: bool) -> AppResult<Option<String>> {
    let size = size.clamp(32, 512);
    let meta = std::fs::metadata(path).at(path)?;
    if !meta.is_file() {
        return Ok(None);
    }
    let mtime = meta.mtime();
    if let Some(p) = shared_thumbnail(path, mtime, size) {
        return Ok(Some(p.to_string_lossy().into_owned()));
    }
    let key = md5_hex(&format!("{}|{}|{}|{}|{}", path.display(), mtime, meta.mtime_nsec(), meta.len(), size));
    let out = cache_dir().join(format!("{key}.png"));
    if out.exists() {
        return Ok(Some(out.to_string_lossy().into_owned()));
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = crate::fsys::entry::guess_mime(&name);
    std::fs::create_dir_all(cache_dir()).at(&cache_dir())?;
    let _permit = Permit::acquire();
    let tmp = out.with_extension(format!("tmp{}", std::process::id()));
    let ok = if mime.starts_with("image/") && !mime.contains("svg") {
        if meta.len() > MAX_THUMB_SOURCE.load(Ordering::Relaxed) {
            return Ok(None);
        }
        render_image(path, &tmp, size)?
    } else if mime.starts_with("video/") && allow_video && tool("ffmpeg") {
        let status = Command::new("ffmpeg")
            .args(["-v", "error", "-nostdin", "-y", "-ss", "3", "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                &format!("thumbnail,scale={size}:{size}:force_original_aspect_ratio=decrease"),
                "-f",
                "image2",
                "-c:v",
                "png",
            ])
            .arg(&tmp)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let mut ok = status.map(|s| s.success()).unwrap_or(false) && tmp.exists();
        if !ok {
            // Very short clips: try the first frame.
            let s = Command::new("ffmpeg")
                .args(["-v", "error", "-nostdin", "-y", "-i"])
                .arg(path)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    &format!("scale={size}:{size}:force_original_aspect_ratio=decrease"),
                    "-f",
                    "image2",
                    "-c:v",
                    "png",
                ])
                .arg(&tmp)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            ok = s.map(|s| s.success()).unwrap_or(false) && tmp.exists();
        }
        ok
    } else if mime == "application/pdf" && allow_pdf && tool("pdftoppm") {
        render_pdf_page(path, &tmp, 1, size)?
    } else {
        false
    };
    if ok {
        std::fs::rename(&tmp, &out).at(&out)?;
        Ok(Some(out.to_string_lossy().into_owned()))
    } else {
        let _ = std::fs::remove_file(&tmp);
        Ok(None)
    }
}

fn render_image(src: &Path, out: &Path, size: u32) -> AppResult<bool> {
    let reader = match image::ImageReader::open(src).and_then(|r| r.with_guessed_format()) {
        Ok(r) => r,
        Err(_) => return Ok(false),
    };
    let mut reader = reader;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let Ok(img) = reader.decode() else { return Ok(false) };
    let thumb = img.thumbnail(size, size);
    let f = std::fs::File::create(out).at(out)?;
    let mut w = std::io::BufWriter::new(f);
    thumb
        .write_to(&mut w, image::ImageFormat::Png)
        .map_err(|e| AppError::other(format!("Thumbnail encoding failed: {e}")))?;
    Ok(true)
}

fn render_pdf_page(src: &Path, out: &Path, page: u32, size: u32) -> AppResult<bool> {
    // pdftoppm appends ".png" to the output prefix when -singlefile is set.
    let prefix = out.with_extension("");
    let status = Command::new("pdftoppm")
        .args(["-png", "-singlefile", "-f", &page.to_string(), "-l", &page.to_string(), "-scale-to", &size.to_string()])
        .arg(src)
        .arg(&prefix)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| AppError::other(e.to_string()))?;
    let produced = prefix.with_extension("png");
    if status.success() && produced.exists() {
        if produced != out {
            std::fs::rename(&produced, out).at(out)?;
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPage {
    pub image: String,
    pub page: u32,
    pub pages: u32,
}

/// Render one PDF page for the preview panel.
pub fn pdf_page(path: &Path, page: u32, width: u32) -> AppResult<PdfPage> {
    if !tool("pdftoppm") {
        return Err(AppError::Unsupported("PDF preview requires poppler-utils (pdftoppm)".into()));
    }
    let meta = std::fs::metadata(path).at(path)?;
    let pages = pdf_page_count(path).unwrap_or(1);
    let page = page.clamp(1, pages.max(1));
    let width = width.clamp(200, 2000);
    let key = md5_hex(&format!("pdf|{}|{}|{}|{}|{}", path.display(), meta.mtime(), meta.len(), page, width));
    std::fs::create_dir_all(cache_dir()).at(&cache_dir())?;
    let out = cache_dir().join(format!("{key}.png"));
    if !out.exists() && !render_pdf_page(path, &out, page, width)? {
        return Err(AppError::other("Could not render this PDF"));
    }
    Ok(PdfPage { image: out.to_string_lossy().into_owned(), page, pages })
}

fn pdf_page_count(path: &Path) -> Option<u32> {
    let out = Command::new("pdfinfo").arg(path).stdin(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| l.strip_prefix("Pages:"))
        .and_then(|v| v.trim().parse().ok())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPreview {
    pub text: String,
    pub truncated: bool,
    pub binary: bool,
    pub total_size: u64,
}

/// Read up to `max_bytes` of a file as text; detects binary content.
pub fn text_preview(path: &Path, max_bytes: u64) -> AppResult<TextPreview> {
    let mut f = std::fs::File::open(path).at(path)?;
    let total = f.metadata().at(path)?.len();
    let mut buf = Vec::new();
    f.by_ref().take(max_bytes).read_to_end(&mut buf).at(path)?;
    let binary = buf.iter().take(8192).any(|&b| b == 0);
    if binary {
        return Ok(TextPreview { text: String::new(), truncated: false, binary: true, total_size: total });
    }
    // Avoid cutting a UTF-8 sequence in half.
    let text = match String::from_utf8(buf) {
        Ok(s) => s,
        Err(e) => {
            let valid = e.utf8_error().valid_up_to();
            let bytes = e.into_bytes();
            if bytes.len() - valid <= 3 {
                String::from_utf8_lossy(&bytes[..valid]).into_owned()
            } else {
                String::from_utf8_lossy(&bytes).into_owned()
            }
        }
    };
    Ok(TextPreview { text, truncated: total > max_bytes, binary: false, total_size: total })
}

/// Plain text of ODF / OOXML documents (content XML with tags stripped).
pub fn document_text(path: &Path, max_chars: usize) -> AppResult<String> {
    let f = std::fs::File::open(path).at(path)?;
    let mut z = zip::ZipArchive::new(f).map_err(|_| AppError::Unsupported("Not a supported document".into()))?;
    let candidates = ["content.xml", "word/document.xml", "ppt/slides/slide1.xml", "xl/sharedStrings.xml"];
    for name in candidates {
        if let Ok(mut entry) = z.by_name(name) {
            let mut xml = String::new();
            entry
                .by_ref()
                .take(16 * 1024 * 1024)
                .read_to_string(&mut xml)
                .map_err(|e| AppError::other(e.to_string()))?;
            return Ok(strip_xml(&xml, max_chars));
        }
    }
    Err(AppError::Unsupported("No previewable text in this document".into()))
}

pub fn strip_xml(xml: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    let mut tag = String::new();
    for ch in xml.chars() {
        if out.len() >= max_chars {
            break;
        }
        match ch {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' => {
                in_tag = false;
                let t = tag.trim_start_matches('/');
                if t.starts_with("text:p")
                    || t.starts_with("w:p ")
                    || t == "w:p"
                    || t.starts_with("a:p")
                    || t.starts_with("text:h")
                    || t == "si"
                {
                    if tag.starts_with('/') && !out.ends_with('\n') {
                        out.push('\n');
                    }
                } else if t.starts_with("w:tab") || t.starts_with("text:tab") {
                    out.push('\t');
                }
            }
            c if in_tag => tag.push(c),
            c => out.push(c),
        }
    }
    out.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub width: Option<u32>,
    pub height: Option<u32>,
}

pub fn image_info(path: &Path) -> MediaInfo {
    match image::image_dimensions(path) {
        Ok((w, h)) => MediaInfo { width: Some(w), height: Some(h) },
        Err(_) => svg_dimensions(path)
            .map(|(w, h)| MediaInfo { width: Some(w), height: Some(h) })
            .unwrap_or(MediaInfo { width: None, height: None }),
    }
}

fn svg_dimensions(path: &Path) -> Option<(u32, u32)> {
    let head = read_head(path, 4096).ok()?;
    let s = String::from_utf8_lossy(&head);
    let attr = |k: &str| -> Option<u32> {
        let i = s.find(&format!(" {k}=\""))? + k.len() + 3;
        let v: String = s[i..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
        v.parse::<f64>().ok().map(|f| f as u32)
    };
    Some((attr("width")?, attr("height")?))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheInfo {
    pub path: String,
    pub bytes: u64,
    pub files: u64,
}

pub fn cache_info() -> CacheInfo {
    let dir = cache_dir();
    let (mut bytes, mut files) = (0, 0);
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            if let Ok(m) = e.metadata() {
                bytes += m.len();
                files += 1;
            }
        }
    }
    CacheInfo { path: dir.to_string_lossy().into_owned(), bytes, files }
}

pub fn clear_cache() -> AppResult<CacheInfo> {
    let dir = cache_dir();
    if dir.exists() {
        for e in std::fs::read_dir(&dir).at(&dir)?.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(cache_info())
}

/// Remove the least recently used thumbnails until the cache fits `max_bytes`.
pub fn prune_cache(max_bytes: u64) -> CacheInfo {
    let dir = cache_dir();
    let mut items: Vec<(i64, u64, PathBuf)> = std::fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.metadata().ok().map(|m| (m.atime().max(m.mtime()), m.len(), e.path())))
                .collect()
        })
        .unwrap_or_default();
    let mut total: u64 = items.iter().map(|i| i.1).sum();
    if total > max_bytes {
        items.sort_by_key(|i| i.0);
        for (_, len, p) in items {
            if total <= max_bytes {
                break;
            }
            if std::fs::remove_file(&p).is_ok() {
                total -= len;
            }
        }
    }
    cache_info()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_text_chunk() {
        let mut data = b"\x89PNG....tEXtThumb::MTime\x001700000000".to_vec();
        data.extend_from_slice(&[0, 0, 0, 1]);
        assert_eq!(png_text(&data, "Thumb::MTime").as_deref(), Some("1700000000"));
    }

    #[test]
    fn image_thumbnail_generated_and_cached() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("img.png");
        image::RgbImage::from_pixel(800, 400, image::Rgb([200, 10, 10])).save(&p).unwrap();
        let t = thumbnail(&p, 128, false, false).unwrap().expect("thumbnail");
        let (w, h) = image::image_dimensions(&t).unwrap();
        assert_eq!((w, h), (128, 64));
        // Second call is served from cache.
        assert_eq!(thumbnail(&p, 128, false, false).unwrap().unwrap(), t);
        assert_eq!(image_info(&p).width, Some(800));
        let _ = std::fs::remove_file(t);
    }

    #[test]
    fn text_preview_limits_and_binary() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("t.txt");
        std::fs::write(&p, "héllo world").unwrap();
        let t = text_preview(&p, 2).unwrap();
        assert!(t.truncated);
        assert_eq!(t.text, "h"); // never splits the é
        let b = d.path().join("b");
        std::fs::write(&b, [0u8, 1, 2]).unwrap();
        assert!(text_preview(&b, 100).unwrap().binary);
    }

    #[test]
    fn xml_stripping() {
        let s = strip_xml("<w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:p><w:t>A &amp; B</w:t></w:p>", 1000);
        assert_eq!(s, "Hello\nA & B\n");
    }

    #[test]
    fn non_images_have_no_thumbnail() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("x.txt");
        std::fs::write(&p, "x").unwrap();
        assert!(thumbnail(&p, 128, true, true).unwrap().is_none());
    }
}

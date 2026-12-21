//! FilesS backend benchmarks. Run with:
//!   cargo run --release --example filess-bench -- [--dir /path/with/space]
//!
//! Measures real operations on generated data; nothing is estimated.

use filess_lib::analysis::{self, HashAlgo};
use filess_lib::fsys::listing::list_dir;
use filess_lib::ops::job::{JobCtx, JobKind};
use filess_lib::ops::transfer::run_transfer;
use filess_lib::preview;
use filess_lib::search::{self, SearchQuery};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

fn time<T>(label: &str, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let r = f();
    println!("{label:<48} {:>10.2} ms", t.elapsed().as_secs_f64() * 1000.0);
    r
}

fn rss_kb() -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("VmRSS:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
        })
        .unwrap_or(0)
}

fn drop_caches_hint() {
    println!("(page cache is warm after generation; numbers reflect cached metadata)");
}

fn main() {
    let base =
        std::env::args().skip_while(|a| a != "--dir").nth(1).map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let root = tempfile_dir(&base);
    println!("FilesS benchmark — working in {}", root.display());
    println!("RSS at start: {} KB", rss_kb());

    // 1. Large directory listing.
    for n in [1_000usize, 10_000, 100_000] {
        let dir = root.join(format!("files_{n}"));
        std::fs::create_dir_all(&dir).unwrap();
        time(&format!("generate {n} files"), || {
            for i in 0..n {
                std::fs::write(dir.join(format!("file_{i:06}.txt")), b"x").unwrap();
            }
        });
        drop_caches_hint();
        let l = time(&format!("list_dir {n} entries (metadata + mime)"), || list_dir(&dir, false).unwrap());
        assert_eq!(l.entries.len(), n);
        let json = time(&format!("serialize {n} entries to JSON"), || serde_json::to_vec(&l).unwrap());
        println!("{:<48} {:>10} KB", format!("JSON payload for {n} entries"), json.len() / 1024);
    }
    println!("RSS after listings: {} KB", rss_kb());

    // 2. Search across 111k files.
    let q = SearchQuery { root: root.clone(), text: "file_0999".into(), recursive: true, ..Default::default() };
    let mut found = 0;
    time("recursive search (111k files, substring)", || {
        search::run(&q, &Arc::new(AtomicBool::new(false)), |b| found += b.len()).unwrap()
    });
    println!("  matches: {found}");
    let q = SearchQuery { root: root.clone(), text: "*_00001?.txt".into(), recursive: true, ..Default::default() };
    time("recursive search (111k files, glob)", || search::run(&q, &Arc::new(AtomicBool::new(false)), |_| {}).unwrap());

    // 3. Copying.
    let big = root.join("big.bin");
    let data = vec![0xA5u8; 64 * 1024 * 1024];
    for i in 0..4 {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&big).unwrap();
        f.write_all(&data).unwrap();
        let _ = i;
    }
    let dest = root.join("copy_dest");
    std::fs::create_dir_all(&dest).unwrap();
    let t = Instant::now();
    run_transfer(&JobCtx::headless(JobKind::Copy), std::slice::from_ref(&big), &dest, false).unwrap();
    let secs = t.elapsed().as_secs_f64();
    println!("{:<48} {:>10.2} ms ({:.0} MB/s)", "copy 256 MB file (same filesystem)", secs * 1000.0, 256.0 / secs);
    let t = Instant::now();
    run_transfer(&JobCtx::headless(JobKind::Copy), &[root.join("files_10000")], &dest, false).unwrap();
    println!("{:<48} {:>10.2} ms", "copy folder with 10k small files", t.elapsed().as_secs_f64() * 1000.0);

    // 4. Checksums.
    let never = AtomicBool::new(false);
    time("SHA-256 of 256 MB", || analysis::hash_file(&big, HashAlgo::Sha256, None, &never, |_, _| {}).unwrap());
    time("folder size of 111k-file tree", || analysis::folder_size(&root, &never, |_| {}));

    // 5. Thumbnails.
    let img = root.join("photo.png");
    image::RgbImage::from_fn(4000, 3000, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]))
        .save(&img)
        .unwrap();
    let thumb = time("thumbnail 4000x3000 PNG (cold, 256px)", || preview::thumbnail(&img, 256, false, false).unwrap());
    time("thumbnail 4000x3000 PNG (cached)", || preview::thumbnail(&img, 256, false, false).unwrap());
    if let Some(t) = thumb {
        let _ = std::fs::remove_file(t);
    }

    println!("RSS at end: {} KB", rss_kb());
    time("cleanup", || std::fs::remove_dir_all(&root).unwrap());
}

fn tempfile_dir(base: &Path) -> PathBuf {
    let p = base.join(format!("filess-bench-{}", std::process::id()));
    std::fs::create_dir_all(&p).unwrap();
    p
}

# FilesS progress

_Last updated: 2026-12-21_

## Current phase

**Phase 8–9 (packaging and repository preparation).** Phases 1–7 are complete,
with the open items listed below. FilesS is usable day to day but is
**pre-release (0.1.0)**. No license has been chosen yet, so there is no stable release.

## Completed

| Area | Status |
| --- | --- |
| Browsing: grid, list, compact; virtualized; breadcrumbs, editable location bar with completion; history | ✅ |
| Tabs (reorder, duplicate, reopen closed, restore session), multiple windows, split view | ✅ |
| Sidebar: places, bookmarks (drag folders in, rename, reorder), devices with capacity, network, tags; custom sections | ✅ |
| File operations with conflict dialog (overwrite/skip/keep both/cancel, apply to all); atomic copies; undo/redo | ✅ |
| Operations manager: progress, speed, ETA, pause, cancel, retry, history | ✅ |
| Trash browser (restore, delete, empty), recent files | ✅ |
| Context menus adapted to target and selection; custom actions; item visibility settings | ✅ |
| Keyboard shortcuts: all defaults from the spec, every one rebindable, with conflict detection | ✅ |
| Properties with permission editor (owner only, no elevation) | ✅ |
| Search: substring, glob, regex; filters; history; streaming and cancellable | ✅ |
| Previews: image, video, audio, PDF (pages), text, code, ODF/OOXML text | ✅ |
| Archives: zip/tar/tgz/7z create and extract with passwords and levels; rar and others extract only, through system tools | ✅ |
| Open With, default apps (`mimeapps.list`), embedded PTY terminal, open external terminal | ✅ |
| Devices: mount, unmount, eject (UDisks2); network locations (GVfs: smb, sftp, ftp, dav, nfs) | ✅ |
| Color labels, tags, batch rename, duplicate finder, folder analysis, checksums, file comparison | ✅ |
| Quick settings, full settings (14 categories), advanced settings; toolbar editor; themes | ✅ |
| RPM, DEB and AppImage built and inspected | ✅ |
| Docs, CI workflow | ✅ |

## Incomplete or not yet verified

- **Flatpak:** the manifest exists (`packaging/flatpak/`) but has **not been built**, because `flatpak-builder` is not installed on the development machine.
- **Package installation:** the RPM has not been installed yet, since that needs root. The AppImage was launched and runs.
- **Search indexing:** not implemented. Search walks the tree on demand.
- **Thumbnail previews for office documents:** only text is extracted; there is no rendered page.
- **Network:** connecting goes through `gio mount`, so it needs GVfs backends on the host. Browsing *available* SMB shares (discovery) is not implemented; you enter an address.
- **RAR creation:** not supported; extraction needs `7z`.
- **License:** not chosen yet; this needs the owner's decision.

## Known issues

- When FilesS runs without being installed (`tauri dev` or the raw binary) under Wayland, the window shows a generic icon. The installed desktop entry declares `StartupWMClass=filess`, which matches the app id, so installed builds show the right icon. This has not yet been confirmed on an installed RPM.
- On some GPU/driver combinations WebKitGTK shows a blank window; `FILESS_DISABLE_DMABUF=1` works around it.

## Test results (2026-12-21, Nobara 44)

| Suite | Result |
| --- | --- |
| `cargo test`: Rust unit tests | 80 passed, 0 failed |
| `cargo test`: Rust integration tests (`src-tauri/tests`) | 10 passed, 0 failed |
| `npm test` (vitest): libs, stores, actions, menus, App rendering | 49 passed, 0 failed |
| `cargo clippy --all-targets -- -D warnings` | clean |
| `cargo fmt --check` | clean |
| `tsc --noEmit` | clean |
| `npx tauri build`: RPM, DEB, AppImage | built |
| Manual: app launched on KDE Wayland, split view, thumbnails, terminal, light theme | verified with screenshots |

## Performance (measured, not estimated)

Machine: Intel Core i3-10100 (4C/8T), 32 GB RAM, Nobara 44, release build.

**Startup** (from launch to first frame shown, `FILESS_BENCH_STARTUP=1`):
463–517 ms over 5 runs of the release binary; 791 ms for the AppImage (it has to unpack first).

**Memory and idle CPU** (release binary, home folder open, measured after 10 s):
main process 205 MB RSS, plus WebKit web process 339 MB and network process 66 MB.
These RSS figures include shared libraries. Idle CPU: 0.03 s over 30 s across
all processes (≈0.1 %), because nothing polls.

**Backend benchmarks** (`cargo run --release --example filess-bench`, on btrfs, warm page cache):

| Benchmark | Time |
| --- | --- |
| List 1,000 entries (stat + MIME) | 1.8 ms |
| List 10,000 entries | 8.7 ms |
| List 100,000 entries | 69.8 ms (36.7 ms more to serialize 36 MB of JSON) |
| Recursive search over 111k files (substring / glob) | 39 ms / 37 ms |
| Copy a 256 MB file on the same btrfs filesystem | 44 ms (a reflink clone via `copy_file_range`, so no bytes are copied) |
| Copy 256 MB on tmpfs (real byte copy) | 89 ms (2.9 GB/s) |
| Copy a folder of 10k small files | 499 ms (btrfs) / 169 ms (tmpfs) |
| SHA-256 of 256 MB | 1.15 s |
| Folder size of a 111k-file tree | 152 ms |
| Thumbnail of a 4000×3000 PNG (cold / cached) | 72.8 ms / 0.03 ms |
| Benchmark process RSS after listing 111k entries | 44 MB |

Fixed during profiling: the window was shown only after a 4 s safety timeout,
because the readiness signal waited for `requestAnimationFrame`, which WebKit
does not run while a window is hidden. Startup went from about 4.2 s to the figure above.

## Next tasks

1. Install and test the RPM (needs root), and confirm the window icon on Wayland.
2. Build and test the Flatpak once `flatpak-builder` is available.
3. Choose a license (owner decision), then tag v0.1.0 and publish a GitHub release.
4. More component tests (dialogs, settings editors) and accessibility review.

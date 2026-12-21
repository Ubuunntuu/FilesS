# FilesS

FilesS is a fast, lightweight and highly customizable file manager for Linux,
built with [Tauri 2](https://tauri.app), Rust, React and TypeScript.

> **Status:** pre-release (0.1.0). It works day to day, but has not had a
> stable release yet. See [PROGRESS.md](PROGRESS.md) for what is done, what is
> missing and the latest test results.

## Features

**Browsing**
- Grid, list and compact views, virtualized so folders with 100,000+ items stay smooth
- Breadcrumbs and an editable location bar with path completion (`~` and `file://` work)
- Back/forward history, tabs (reorder, duplicate, reopen closed), multiple windows
- Split view with two independent panes, plus drag-and-drop between them
- Live refresh through inotify (no polling); type-ahead find; rubber-band selection

**File operations**
- Copy, move, rename, trash, permanent delete (always confirmed), new file/folder, symlinks
- Copies are written to a temporary file and then atomically renamed into place, so a
  crash or cancel never leaves a half-written file under the real name
- Conflict dialog: overwrite, skip, keep both (rename) or cancel, with "apply to all"
- Undo/redo for copy, move, rename, trash and create. Undoing a creation moves
  the items to the trash rather than deleting them
- Operations manager with progress, speed, ETA, pause, cancel, retry and history
- Trash browser with restore (it refuses to overwrite) and empty trash

**Tools**
- Search: substring, glob or regex, with filters for type, size, date, hidden files and depth.
  Recent searches are kept. FilesS has no background index, so there is nothing to disable
- Preview panel for images, video, audio, PDF (rendered pages), text and code, and
  ODF/OOXML documents (text extracted)
- Archives: create and extract zip (optionally AES-encrypted), tar, tar.gz and 7z
  (optionally encrypted). Extract RAR, tar.xz, tar.bz2 and others through system tools
  when installed (see [Archive support](#archive-support)). Archive browser; extraction
  is protected against path traversal
- Properties with a permission editor. FilesS only changes permissions on files you
  own and never elevates privileges
- Open With, default applications (read from and written to `mimeapps.list`), custom
  context-menu actions
- Embedded terminal (a real PTY) that follows the current folder, or open your own terminal
- Devices: mount, unmount and eject through UDisks2, with capacity bars
- Network locations: SMB, SFTP, FTP, WebDAV, NFS and DAV through GVfs (`gio mount`)
- Color labels and tags that follow files when they are moved or renamed inside FilesS
- Batch rename (find/replace, regex, case, numbering, live preview, swap-safe)
- Duplicate finder (compares size, then a sample, then the full SHA-256; it never deletes
  anything automatically), folder analysis, checksums (MD5/SHA-256/SHA-512) and
  file comparison (text diff, or binary comparison)

**Customization**
- Quick settings popover, a full settings window with 14 categories, and advanced settings
- Light, dark or system theme, accent color, density, font size and transparency
- Toolbar editor; customizable sidebar sections and bookmarks; context-menu item visibility
- Every keyboard shortcut can be rebound, with conflict detection
- Settings are stored as plain JSON in `~/.config/filess/`

## Install

Packages are built from this repository with the Tauri bundler; see
[Packaging](#packaging). No release has been published yet.

## Build from source

Requirements:
- Rust 1.85+ and Node.js 20+ (npm)
- WebKitGTK 4.1 and GTK 3 development files
  - Fedora/Nobara: `sudo dnf install webkit2gtk4.1-devel gtk3-devel libsoup3-devel openssl-devel librsvg2-devel`
  - Debian/Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev build-essential`

```sh
npm ci
npm run tauri dev        # development build with hot reload
npm run tauri build      # release binary plus RPM, DEB and AppImage
```

Optional runtime tools, each of which enables extra features when installed:

| Tool | Used for |
| --- | --- |
| `ffmpeg` | video thumbnails |
| `pdftoppm` (poppler-utils) | PDF thumbnails and page preview |
| `7z` / `7za` (p7zip) | RAR extraction and other formats |
| `bsdtar` (libarchive) | tar.xz, tar.bz2, tar.zst, iso, cpio… |
| `udisksctl` | mount, unmount and eject |
| `gio` (GVfs) | network locations |

### Archive support

| Format | Create | Extract | Implementation |
| --- | --- | --- | --- |
| zip | yes (store/deflate, AES-256 password) | yes (ZipCrypto/AES password) | built in |
| tar, tar.gz/tgz | yes | yes | built in |
| 7z | yes (AES password) | yes (password) | built in |
| rar | no | yes, if `7z` is installed | external |
| tar.xz, tar.bz2, tar.zst, others | no | yes, if `bsdtar` is installed | external |

## Packaging

- **RPM, DEB, AppImage:** `npm run tauri build` writes these to
  `src-tauri/target/release/bundle/`.
- **Flatpak:** a manifest is provided in `packaging/flatpak/`. It needs
  `flatpak-builder` (see `packaging/flatpak/README.md`).

## Supported platforms

Linux (x86_64). Developed and tested on Nobara 44 (KDE Plasma, Wayland). It should run on
any distribution with WebKitGTK 4.1.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): how the code is organized
- [CONTRIBUTING.md](CONTRIBUTING.md): development setup, conventions and tests
- [PROGRESS.md](PROGRESS.md): status, known issues and test results
- [CHANGELOG.md](CHANGELOG.md)

## License

No license has been chosen yet, so the project currently has **no explicit
open-source license**. A license will be added before the first stable release.

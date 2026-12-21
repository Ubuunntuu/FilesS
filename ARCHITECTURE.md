# FilesS architecture

FilesS is a Tauri 2 application. The Rust backend owns everything that touches
the system: the filesystem, processes, devices and persistence. The React
frontend owns presentation and interaction state. They communicate through
Tauri IPC commands (request/response), channels (streamed results) and events
(broadcasts).

```
┌──────────────────────── WebView (React + TypeScript) ─────────────────────────┐
│ components/  layout · panes · panels · dialogs · settings                     │
│ actions/     nav · files · dispatch (shortcuts) · menus · view (sort/filter)  │
│ store/       zustand: settings · tabs · dirs/selection · ui · ops · env       │
│ lib/ipc.ts   typed `api` wrapper  ──invoke / Channel / listen──┐              │
└────────────────────────────────────────────────────────────────┼──────────────┘
┌──────────────────────────────── Rust (filess_lib) ─────────────┼──────────────┐
│ commands/    thin IPC layer: validate → spawn_blocking → module ◄┘              │
│ fsys/        paths · entry · listing · properties · watcher · recent · xdg    │
│ ops/         OpManager · JobCtx · transfer · trash · undo · simple            │
│ archive · search · analysis · preview · terminal · storage · apps · store     │
└───────────────────────────────────────────────────────────────────────────────┘
```

## Backend (`src-tauri/src`)

| Module | Responsibility |
| --- | --- |
| `error.rs` | `AppError`, serialized as `{kind, message}` so the UI can show friendly messages. `IoContext::at(path)` attaches paths to I/O errors |
| `fsys/paths.rs` | Path validation: absolute paths only, lexical normalization (`..` never escapes `/`), file-name validation, `~`/`file://` expansion, unique-name generation |
| `fsys/listing.rs` | `list_dir`: collects names, then stats them, in parallel above 4,000 entries. Entries carry MIME type and kind, and symlinks are reported as symlinks |
| `fsys/watcher.rs` | Ref-counted inotify watches (`notify`), debounced, emitted as `fs-changed` |
| `fsys/properties.rs` | Properties and chmod. Changes are refused unless the caller owns the file; FilesS never elevates |
| `ops/` | Long-running jobs. `OpManager` runs each `JobSpec` (copy, move, trash, delete, extract, compress) on its own thread. `JobCtx` provides progress, speed and ETA, pause (a condvar), cancel (an atomic flag) and conflict prompts (a blocking channel answered from the UI). Finished jobs go into history and can be retried |
| `ops/transfer.rs` | Copy and move. Files are written to `.name.filess-part-<pid>-<nonce>` with `copy_file_range` (falling back to a read/write loop), then renamed into place. Symlinks are copied as links and never followed. Copying a folder into itself is refused. Cross-device moves delete the source only after a verified copy |
| `ops/undo.rs` | `UndoRecord` (Created, Moved, Trashed). Applying a record returns its inverse, so undo and redo share one code path. Undoing a creation moves the items to the trash |
| `archive.rs` | zip, tar and tar.gz natively; 7z through `sevenz-rust2`; everything else through `7z`/`bsdtar` if they are installed. Extraction goes into a hidden staging folder, entry paths are sanitized, no write ever goes through a symlinked parent, symlinks are created only after all regular files so they cannot redirect writes, and the result is moved into place through conflict resolution, so nothing is overwritten |
| `search.rs` | Walks the tree with a substring, glob or regex matcher and filters. Results stream back in batches over a `Channel`; the search can be cancelled. There is no background index |
| `analysis.rs` | Folder size (hard links counted once), size distribution, checksums, duplicate finder (size → 64 KiB prefix → full SHA-256) and file comparison (`similar`) |
| `preview.rs` | Thumbnails. Reuses the freedesktop thumbnail cache when its `Thumb::MTime` matches, otherwise renders with `image`, `ffmpeg` or `pdftoppm` into `~/.cache/filess/thumbnails`, at most 3 at a time. Also PDF pages, text previews and document text |
| `terminal.rs` | PTY sessions (`portable-pty`); output is streamed base64-encoded over a channel |
| `storage.rs` | Volumes from `lsblk --json` and `statvfs`; network mounts from mountinfo and GVfs; `udisksctl` and `gio mount` (credentials passed on stdin, never on the command line) |
| `apps.rs` | `.desktop` parsing, `mimeapps.list` read/write, Exec-line tokenizing and field-code expansion. Programs are always spawned directly, never through a shell |
| `store.rs` | Atomic JSON documents in `~/.config/filess`, so a corrupt file is moved aside rather than overwritten. Label and tag database in `~/.local/share/filess/metadata.json`, remapped on move and rename |
| `commands/` | IPC handlers. Every path argument goes through `validate_path`. Blocking work runs on `spawn_blocking` so the UI thread never waits on disk |
| `lib.rs` | App state, window creation (window state restored from settings) and event wiring |

## Frontend (`src`)

- **State (`store/`)**: small zustand stores.
  - `settings`: typed schema, defaults, `mergeSettings`/`sanitizeSettings` (unknown or invalid values fall back to defaults), debounced persistence, and a cross-window broadcast.
  - `tabs`: tabs, panes, split view, per-pane history and the session.
  - `dirs`: directory listings and selection per pane.
  - `ui`: dialogs, menus, toasts, clipboard and drag state.
- **Actions (`actions/`)**: everything a button, menu or shortcut can do. They are plain functions over the stores, so they can be tested without rendering. `dispatch.ts` maps shortcut action ids to functions. `menus.ts` builds the context menus from the target, the selection and settings.
- **Components**: `FileView` uses `@tanstack/react-virtual` for all three view modes, so only visible rows are in the DOM. Heavy, rarely used parts (dialogs, the terminal with xterm.js) are lazy-loaded chunks.
- **Shortcuts (`lib/shortcuts.ts`)**: a table of actions with default key combos; user overrides are stored in settings and conflicts are detected.

## Key decisions

- **No polling.** Folder refreshes come from inotify, and progress is pushed from the backend.
- **Safety over speed.** Copies use temp files and atomic renames. Nothing is overwritten without a conflict decision. Permanent deletes are always confirmed. Undo never permanently deletes.
- **No shell.** External programs are started with argument vectors. Desktop Exec lines are tokenized according to the spec.
- **Optional tools, honest support.** Features that rely on `ffmpeg`, `pdftoppm`, `7z` or `bsdtar` detect the tool at runtime and say clearly when it is missing.
- **No background indexing.** Search walks the tree on demand. This keeps idle CPU and disk usage at zero.
- **Frontend-owned settings schema.** The backend stores opaque JSON documents. The frontend validates and merges them with defaults, so adding a setting needs no backend change. The few settings the backend needs, such as the thumbnail cache limit, are pushed via `set_backend_config`.

## Tests

- Rust unit tests live next to each module (`cargo test`). Integration tests in `src-tauri/tests/` cover the operation manager (cancel, conflicts, undo/redo, large folders), persistence, the trash round trip and drive detection.
- Frontend tests use vitest and jsdom with a fake in-memory backend (`src/test/fakeBackend.ts`) that implements the IPC commands.
- `src-tauri/benchmarks/bench.rs` (`cargo run --release --example filess-bench [-- --dir PATH]`) measures listing, search, copy, hashing, folder size and thumbnails.

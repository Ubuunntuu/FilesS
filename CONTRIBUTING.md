# Contributing to FilesS

## Setup

Install the system dependencies listed in the [README](README.md#build-from-source), then run:

```sh
npm ci
npm run tauri dev
```

To keep a development run away from your real configuration:

```sh
XDG_CONFIG_HOME=/tmp/filess-cfg XDG_DATA_HOME=/tmp/filess-data npm run tauri dev
```

Useful environment variables:
- `FILESS_DISABLE_DMABUF=1` works around blank windows on some GPU and driver combinations
- `FILESS_BENCH_STARTUP=1` prints the time from launch to first paint and the RSS, then exits
- `FILESS_EXIT_AFTER_MS=N` quits after N ms (used for automated smoke runs)

## Checks

Run these before sending changes; CI runs the same set:

```sh
npm run typecheck
npm test                                  # vitest
npx vite build
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Benchmarks: `cargo run --release --example filess-bench -- --dir /path/on/a/real/disk`.

## Conventions

- **Safety first.** Never overwrite or delete without an explicit user decision. Never follow symlinks during recursive operations. Validate every path that arrives over IPC with `fsys::paths::validate_path`. Never build shell command strings.
- **Rust:** return `AppResult<T>`, attach paths to I/O errors with `.at(path)`, and keep blocking work off the main thread. Add unit tests next to the code.
- **TypeScript:** strict mode with `noUncheckedIndexedAccess`. Put behaviour in `actions/` and stores, not in components, so it can be tested without rendering.
- **UI:** every button must work. If a feature depends on an optional tool, detect the tool and explain when it is missing.
- **Commits:** use Conventional Commit style prefixes: `feat:`, `fix:`, `perf:`, `ui:`, `test:`, `docs:`, `build:`, `ci:`.

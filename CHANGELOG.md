# Changelog

All notable changes to FilesS are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- First implementation of FilesS:
  - Browsing: grid, list and compact views, tabs, split view, multiple windows, history, breadcrumbs with an editable location bar, and live refresh.
  - File operations: copy, move, trash and delete through a background operations manager with pause, cancel, retry, conflict handling and undo/redo.
  - Trash browser, recent files, and devices (UDisks2) and network locations (GVfs).
  - Search with filters and history; previews for images, video, audio, PDF, text, code and documents.
  - Archives (zip, tar, tar.gz and 7z built in; RAR and others through system tools).
  - Properties with a permission editor; Open With and default applications; custom actions; an embedded terminal.
  - Color labels, tags, batch rename, a duplicate finder, folder analysis, checksums and file comparison.
  - Quick, full and advanced settings; toolbar, sidebar, context-menu and keyboard customization.
- Rust unit and integration tests, frontend tests, a benchmark and CI.
- Licensed under the Apache License 2.0, copyright Ubuunntuu.

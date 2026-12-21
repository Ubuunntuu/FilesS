// Typed wrappers around backend commands. All filesystem access goes through here.

import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  AppErrorPayload,
  AppsForMime,
  ArchiveInfo,
  CacheInfo,
  Comparison,
  ConflictAction,
  DesktopApp,
  Diagnostics,
  DirListing,
  DistributionItem,
  FileEntry,
  FileMeta,
  FileProperties,
  JobSnapshot,
  JobSpec,
  PdfPage,
  SearchQuery,
  TagInfo,
  TaskMsg,
  TextPreview,
  TrashEntry,
  UndoState,
  UserDirs,
  Volume,
} from "./types";

export class AppError extends Error {
  kind: string;
  constructor(payload: AppErrorPayload) {
    super(payload.message);
    this.kind = payload.kind;
  }
}

function toError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e && typeof e === "object" && "message" in e) {
    const p = e as { kind?: string; message: string };
    return new AppError({ kind: p.kind ?? "other", message: p.message });
  }
  return new AppError({ kind: "other", message: String(e) });
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toError(e);
  }
}

export const assetUrl = (path: string) => convertFileSrc(path);

/** Start a streaming background task; returns its id and a promise for the final result. */
function task<T>(
  cmd: string,
  args: Record<string, unknown>,
  handlers: { onProgress?: (d: unknown) => void; onItems?: (d: unknown) => void },
): { id: Promise<number>; done: Promise<T> } {
  let resolve!: (v: T) => void;
  let reject!: (e: AppError) => void;
  const done = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const channel = new Channel<TaskMsg>();
  channel.onmessage = (m) => {
    switch (m.type) {
      case "progress":
        handlers.onProgress?.(m.data);
        break;
      case "items":
        handlers.onItems?.(m.data);
        break;
      case "done":
        resolve(m.data as T);
        break;
      case "error":
        reject(new AppError({ kind: m.kind, message: m.message }));
        break;
    }
  };
  const id = call<number>(cmd, { ...args, channel });
  id.catch((e) => reject(toError(e)));
  return { id, done };
}

export const api = {
  listDir: (path: string, showHidden: boolean) => call<DirListing>("list_dir", { path, showHidden }),
  resolveLocation: (path: string) => call<{ dir: string; select: string | null }>("resolve_location", { path }),
  entryInfo: (path: string) => call<FileEntry>("entry_info", { path }),
  userDirs: () => call<UserDirs>("user_dirs"),
  recentFiles: (limit?: number) => call<FileEntry[]>("recent_files", { limit: limit ?? null }),
  properties: (path: string) => call<FileProperties>("properties", { path }),
  setPermissions: (path: string, mode: number, recursive: boolean) =>
    call<FileProperties>("set_permissions", { path, mode, recursive }),
  watchDir: (path: string) => call<void>("watch_dir", { path }),
  unwatchDir: (path: string) => call<void>("unwatch_dir", { path }),

  startJob: (spec: JobSpec) => call<number>("start_job", { spec }),
  jobPause: (id: number, paused: boolean) => call<void>("job_pause", { id, paused }),
  jobCancel: (id: number) => call<void>("job_cancel", { id }),
  jobResolve: (id: number, action: ConflictAction, applyAll: boolean) =>
    call<void>("job_resolve", { id, action, applyAll }),
  jobRetry: (id: number) => call<number>("job_retry", { id }),
  jobsList: () => call<JobSnapshot[]>("jobs_list"),
  jobsClear: () => call<void>("jobs_clear"),

  createFile: (dir: string, name: string) => call<string>("create_file", { dir, name }),
  createFolder: (dir: string, name: string) => call<string>("create_folder", { dir, name }),
  rename: (path: string, newName: string) => call<string>("rename_path", { path, newName }),
  createSymlink: (target: string, dir: string, name: string) => call<string>("create_symlink", { target, dir, name }),
  batchRename: (items: [string, string][]) => call<number>("batch_rename", { items }),
  undo: () => call<string>("undo"),
  redo: () => call<string>("redo"),
  undoState: () => call<UndoState>("undo_state"),

  trashList: () => call<TrashEntry[]>("trash_list"),
  trashRestore: (ids: string[]) => call<string[]>("trash_restore", { ids }),
  trashPurge: (ids: string[], originalPaths: string[]) => call<void>("trash_purge", { ids, originalPaths }),
  trashEmpty: () => call<void>("trash_empty"),
  trashCount: () => call<number>("trash_count"),

  search: (query: SearchQuery, onItems: (items: FileEntry[]) => void) =>
    task<{ found: number; complete: boolean; cancelled: boolean }>("search_start", { query }, {
      onItems: (d) => onItems(d as FileEntry[]),
    }),
  cancelTask: (id: number) => call<void>("task_cancel", { id }),
  folderSize: (path: string, onProgress: (d: unknown) => void) => task<unknown>("folder_size", { path }, { onProgress }),
  distribution: (path: string) => call<DistributionItem[]>("distribution", { path }),
  checksum: (path: string, algo: "md5" | "sha256" | "sha512", onProgress: (d: unknown) => void) =>
    task<{ hash: string; algo: string }>("checksum", { path, algo }, { onProgress }),
  findDuplicates: (roots: string[], minSize: number, includeHidden: boolean, onProgress: (d: unknown) => void) =>
    task<unknown>("find_duplicates", { roots, minSize, includeHidden }, { onProgress }),
  compareFiles: (a: string, b: string) => call<Comparison>("compare_files", { a, b }),

  thumbnail: (path: string, size: number, video: boolean, pdf: boolean) =>
    call<string | null>("thumbnail", { path, size, video, pdf }),
  textPreview: (path: string, maxBytes: number) => call<TextPreview>("text_preview", { path, maxBytes }),
  documentText: (path: string) => call<string>("document_text", { path }),
  pdfPage: (path: string, page: number, width: number) => call<PdfPage>("pdf_page", { path, page, width }),
  imageInfo: (path: string) => call<{ width: number | null; height: number | null }>("image_info", { path }),
  cacheInfo: () => call<CacheInfo>("cache_info"),
  cacheClear: () => call<CacheInfo>("cache_clear"),
  cachePrune: (maxBytes: number) => call<CacheInfo>("cache_prune", { maxBytes }),

  archiveList: (path: string, password: string | null) => call<ArchiveInfo>("archive_list", { path, password }),
  archiveSupport: () => call<{ sevenZipTool: boolean; bsdtar: boolean; rar: boolean }>("archive_support"),

  metaForDir: (dir: string) => call<Record<string, FileMeta>>("meta_for_dir", { dir }),
  metaForPaths: (paths: string[]) => call<Record<string, FileMeta>>("meta_for_paths", { paths }),
  setLabel: (paths: string[], color: string | null) => call<void>("set_label", { paths, color }),
  setTag: (paths: string[], tag: string, on: boolean) => call<void>("set_tag", { paths, tag, on }),
  tagDefs: () => call<TagInfo[]>("tag_defs"),
  upsertTag: (oldName: string | null, name: string, color: string) => call<void>("upsert_tag", { oldName, name, color }),
  deleteTag: (name: string) => call<void>("delete_tag", { name }),
  pathsWith: (tag: string | null, label: string | null) => call<string[]>("paths_with", { tag, label }),

  termSpawn: (
    cwd: string,
    cols: number,
    rows: number,
    shell: string | null,
    onMsg: (m: { type: "output"; data: string } | { type: "exit" }) => void,
  ) => {
    const channel = new Channel<{ type: "output"; data: string } | { type: "exit" }>();
    channel.onmessage = onMsg;
    return call<number>("term_spawn", { cwd, cols, rows, shell, channel });
  },
  termWrite: (id: number, data: string) => call<void>("term_write", { id, data, base64: false }),
  termResize: (id: number, cols: number, rows: number) => call<void>("term_resize", { id, cols, rows }),
  termKill: (id: number) => call<void>("term_kill", { id }),

  volumes: () => call<Volume[]>("volumes"),
  mount: (device: string) => call<string>("mount_device", { device }),
  unmount: (target: string) => call<void>("unmount_device", { target }),
  eject: (device: string) => call<void>("eject_device", { device }),
  netConnect: (request: { uri: string; username: string | null; domain: string | null; password: string | null; anonymous: boolean }) =>
    call<string>("net_connect", { request }),

  appsForMime: (mime: string) => call<AppsForMime>("apps_for_mime", { mime }),
  allApps: () => call<DesktopApp[]>("all_apps"),
  openDefault: (path: string, mime: string) => call<void>("open_default", { path, mime }),
  openWith: (appId: string, paths: string[]) => call<void>("open_with", { appId, paths }),
  setDefaultApp: (mime: string, appId: string) => call<void>("set_default_app", { mime, appId }),
  resetDefaultApp: (mime: string) => call<void>("reset_default_app", { mime }),
  openTerminal: (dir: string, preferred: string | null) => call<void>("open_terminal", { dir, preferred }),
  runCustomAction: (template: string, paths: string[], dir: string, terminal: boolean) =>
    call<void>("run_custom_action", { template, paths, dir, terminal }),

  loadDoc: (name: string) => call<unknown>("load_doc", { name }),
  saveDoc: (name: string, value: unknown, broadcast: boolean) => call<void>("save_doc", { name, value, broadcast }),
  newWindow: (path: string | null) => call<string>("new_window", { path }),
  diagnostics: () => call<Diagnostics>("diagnostics"),
  setBackendConfig: (config: {
    debugLogging?: boolean;
    watcherEnabled?: boolean;
    watcherDebounceMs?: number;
    maxThumbnailSourceMb?: number;
  }) => call<void>("set_backend_config", { config }),
  windowReady: () => call<{ readyMs: number }>("window_ready"),
  logPath: () => call<string>("log_path"),
};

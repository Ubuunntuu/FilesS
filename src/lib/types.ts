// Types mirroring the Rust backend's serialized structures.

export type FileKind =
  | "folder"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "archive"
  | "document"
  | "text"
  | "code"
  | "executable"
  | "other";

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  brokenLink: boolean;
  size: number;
  modified: number | null;
  created: number | null;
  accessed: number | null;
  mode: number;
  hidden: boolean;
  mime: string;
  kind: FileKind;
  uid: number;
  gid: number;
  /** Present for items listed from the trash. */
  trash?: { id: string; originalPath: string; deletedAt: number };
}

export interface DirListing {
  path: string;
  entries: FileEntry[];
  writable: boolean;
  skipped: number;
}

export interface AppErrorPayload {
  kind: string;
  message: string;
}

export interface FileProperties {
  entry: FileEntry;
  owner: string;
  group: string;
  diskUsage: number;
  inode: number;
  hardLinks: number;
  device: number;
  symlinkTarget: string | null;
  permissionsSymbolic: string;
  permissionsOctal: string;
  canChmod: boolean;
  readable: boolean;
  writable: boolean;
}

export type JobKind = "copy" | "move" | "trash" | "delete" | "extract" | "compress" | "restore" | "undo";
export type JobState = "running" | "paused" | "conflict" | "done" | "failed" | "cancelled";

export interface JobSnapshot {
  id: number;
  kind: JobKind;
  label: string;
  state: JobState;
  totalBytes: number;
  doneBytes: number;
  totalFiles: number;
  doneFiles: number;
  current: string;
  speed: number;
  eta: number | null;
  errors: { path: string; message: string }[];
  skipped: number;
  started: number;
  finished: number | null;
  canPause: boolean;
  fatal: string | null;
}

export interface ConflictInfo {
  jobId: number;
  source: FileEntry;
  target: FileEntry;
}

export type OpEvent = ({ type: "update" } & JobSnapshot) | ({ type: "conflict" } & ConflictInfo);

export type ConflictAction = "overwrite" | "skip" | "rename" | "cancel";

export type ArchiveFormat = "zip" | "tar" | "tarGz" | "sevenZ";

export type JobSpec =
  | { type: "copy"; sources: string[]; dest: string }
  | { type: "move"; sources: string[]; dest: string }
  | { type: "trash"; paths: string[] }
  | { type: "delete"; paths: string[] }
  | { type: "extract"; archive: string; dest: string; password: string | null; intoFolder: boolean }
  | {
      type: "compress";
      sources: string[];
      output: string;
      format: ArchiveFormat;
      level: number;
      password: string | null;
    };

export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface TrashEntry {
  id: string;
  name: string;
  originalPath: string;
  deletedAt: number;
  entry: FileEntry | null;
}

export interface UserDirs {
  home: string;
  desktop: string | null;
  downloads: string | null;
  documents: string | null;
  pictures: string | null;
  videos: string | null;
  music: string | null;
}

export interface Volume {
  id: string;
  label: string;
  device: string | null;
  mountPoint: string | null;
  fsType: string | null;
  total: number;
  free: number;
  kind: "root" | "internal" | "removable" | "optical" | "network";
  canMount: boolean;
  canUnmount: boolean;
  canEject: boolean;
}

export interface DesktopApp {
  id: string;
  name: string;
  exec: string;
  icon: string | null;
  iconPath: string | null;
  mimeTypes: string[];
  terminal: boolean;
  noDisplay: boolean;
  file: string;
}

export interface AppsForMime {
  mime: string;
  defaultId: string | null;
  recommended: DesktopApp[];
  other: DesktopApp[];
}

export interface FileMeta {
  label: string | null;
  tags: string[];
}

export interface TagInfo {
  name: string;
  color: string;
  count: number;
}

export interface SearchQuery {
  root: string;
  text: string;
  regex: boolean;
  caseSensitive: boolean;
  recursive: boolean;
  includeHidden: boolean;
  extensions: string[];
  kinds: string[];
  minSize: number | null;
  maxSize: number | null;
  modifiedAfter: number | null;
  modifiedBefore: number | null;
  createdAfter: number | null;
  createdBefore: number | null;
  pathWhitelist: string[] | null;
  maxResults: number | null;
  maxDepth: number | null;
}

export type TaskMsg =
  | { type: "progress"; data: unknown }
  | { type: "items"; data: unknown }
  | { type: "done"; data: unknown }
  | { type: "error"; message: string; kind: string };

export interface ArchiveItem {
  name: string;
  size: number;
  compressedSize: number | null;
  isDir: boolean;
  encrypted: boolean;
}

export interface ArchiveInfo {
  format: "zip" | "tar" | "tarGz" | "sevenZ" | "rar" | "external";
  items: ArchiveItem[];
  totalSize: number;
  fileCount: number;
  encrypted: boolean;
  sizesKnown: boolean;
}

export interface SizeInfo {
  path: string;
  apparent: number;
  disk: number;
  files: number;
  dirs: number;
  errors: number;
  complete: boolean;
}

export interface DistributionItem {
  name: string;
  path: string;
  size: number;
  isDir: boolean;
  files: number;
}

export interface DuplicateGroup {
  size: number;
  hash: string;
  paths: string[];
}

export interface DiffLine {
  tag: "equal" | "insert" | "delete";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface Comparison {
  identical: boolean;
  text: boolean;
  sizeA: number;
  sizeB: number;
  lines: DiffLine[];
  truncated: boolean;
}

export interface TextPreview {
  text: string;
  truncated: boolean;
  binary: boolean;
  totalSize: number;
}

export interface PdfPage {
  image: string;
  page: number;
  pages: number;
}

export interface CacheInfo {
  path: string;
  bytes: number;
  files: number;
}

export interface Diagnostics {
  rssKb: number;
  threads: number;
  childRssKb: number;
  childProcesses: number;
  cpuTicks: number;
  uptimeSec: number;
  watchedDirs: number;
  activeJobs: number;
  terminals: number;
  backgroundTasks: number;
  thumbnailCacheBytes: number;
  thumbnailCacheFiles: number;
  thumbnailCachePath: string;
  logPath: string;
  debugLogging: boolean;
  tools: Record<string, boolean>;
  version: string;
}

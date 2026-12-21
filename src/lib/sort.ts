// Sorting, filtering and grouping of directory entries.

import type { FileEntry, FileMeta } from "./types";
import { splitExt } from "./paths";

export type SortKey = "name" | "size" | "type" | "modified" | "created" | "accessed";
export type SortDir = "asc" | "desc";
export interface SortSpec {
  key: SortKey;
  dir: SortDir;
}
export type FolderPlacement = "first" | "last" | "mixed";
export type GroupBy = "none" | "type" | "modified" | "size" | "label";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareEntries(a: FileEntry, b: FileEntry, key: SortKey): number {
  switch (key) {
    case "name":
      return collator.compare(a.name, b.name);
    case "size":
      return a.size - b.size || collator.compare(a.name, b.name);
    case "type": {
      const ea = splitExt(a.name, a.isDir)[1].toLowerCase();
      const eb = splitExt(b.name, b.isDir)[1].toLowerCase();
      return collator.compare(a.kind, b.kind) || collator.compare(ea, eb) || collator.compare(a.name, b.name);
    }
    case "modified":
      return (a.modified ?? 0) - (b.modified ?? 0) || collator.compare(a.name, b.name);
    case "created":
      return (a.created ?? 0) - (b.created ?? 0) || collator.compare(a.name, b.name);
    case "accessed":
      return (a.accessed ?? 0) - (b.accessed ?? 0) || collator.compare(a.name, b.name);
  }
}

export function sortEntries(entries: FileEntry[], spec: SortSpec, folders: FolderPlacement = "first"): FileEntry[] {
  const mul = spec.dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (folders !== "mixed" && a.isDir !== b.isDir) {
      return (a.isDir ? -1 : 1) * (folders === "first" ? 1 : -1);
    }
    return compareEntries(a, b, spec.key) * mul;
  });
}

export interface FilterOptions {
  showHidden: boolean;
  text: string;
  label: string | null;
  tag: string | null;
  meta: Record<string, FileMeta>;
}

export function filterEntries(entries: FileEntry[], o: FilterOptions): FileEntry[] {
  const t = o.text.trim().toLowerCase();
  if (o.showHidden && !t && !o.label && !o.tag) return entries;
  return entries.filter((e) => {
    if (!o.showHidden && e.hidden) return false;
    if (t && !e.name.toLowerCase().includes(t)) return false;
    if (o.label && o.meta[e.path]?.label !== o.label) return false;
    if (o.tag && !o.meta[e.path]?.tags.includes(o.tag)) return false;
    return true;
  });
}

export interface Group {
  key: string;
  label: string;
  entries: FileEntry[];
}

function dateBucket(ms: number | null, now: number): [string, string] {
  if (ms == null) return ["9", "Unknown"];
  const day = 86_400_000;
  const startToday = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= startToday) return ["0", "Today"];
  if (ms >= startToday - day) return ["1", "Yesterday"];
  if (ms >= startToday - 6 * day) return ["2", "Earlier this week"];
  if (ms >= startToday - 30 * day) return ["3", "Earlier this month"];
  if (ms >= startToday - 365 * day) return ["4", "This year"];
  return ["5", "Older"];
}

function sizeBucket(e: FileEntry): [string, string] {
  if (e.isDir) return ["0", "Folders"];
  const s = e.size;
  if (s === 0) return ["1", "Empty"];
  if (s < 100_000) return ["2", "Tiny (< 100 KB)"];
  if (s < 10_000_000) return ["3", "Small (< 10 MB)"];
  if (s < 1_000_000_000) return ["4", "Medium (< 1 GB)"];
  return ["5", "Large (≥ 1 GB)"];
}

const KIND_ORDER = ["folder", "document", "pdf", "text", "code", "image", "video", "audio", "archive", "executable", "other"];
const KIND_LABEL: Record<string, string> = {
  folder: "Folders",
  document: "Documents",
  pdf: "PDFs",
  text: "Text",
  code: "Source code",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  archive: "Archives",
  executable: "Programs",
  other: "Other",
};

/** Group already-sorted entries; group order is stable and meaningful. */
export function groupEntries(entries: FileEntry[], by: GroupBy, meta: Record<string, FileMeta> = {}, now = Date.now()): Group[] {
  if (by === "none") return [{ key: "all", label: "", entries }];
  const map = new Map<string, Group>();
  for (const e of entries) {
    let key: string;
    let label: string;
    switch (by) {
      case "type": {
        const i = KIND_ORDER.indexOf(e.kind);
        key = String(i).padStart(2, "0");
        label = KIND_LABEL[e.kind] ?? "Other";
        break;
      }
      case "modified":
        [key, label] = dateBucket(e.modified, now);
        break;
      case "size":
        [key, label] = sizeBucket(e);
        break;
      case "label": {
        const l = meta[e.path]?.label ?? null;
        key = l ?? "~none";
        label = l ? l[0]!.toUpperCase() + l.slice(1) : "No label";
        break;
      }
    }
    let g = map.get(key);
    if (!g) {
      g = { key, label, entries: [] };
      map.set(key, g);
    }
    g.entries.push(e);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

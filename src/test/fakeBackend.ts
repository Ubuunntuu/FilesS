// In-memory stand-in for the Rust backend used by frontend tests.

import type { FileEntry } from "../lib/types";

interface Node {
  dir: boolean;
  size: number;
  modified: number;
}

export const fs = new Map<string, Node>();
export const calls: { cmd: string; args: Record<string, unknown> }[] = [];
export let docs: Record<string, unknown> = {};
export const labels = new Map<string, string>();

export function resetFs(paths: Record<string, number | "dir"> = {}) {
  fs.clear();
  calls.length = 0;
  docs = {};
  labels.clear();
  fs.set("/", { dir: true, size: 0, modified: 0 });
  fs.set("/home/u", { dir: true, size: 0, modified: 0 });
  fs.set("/home", { dir: true, size: 0, modified: 0 });
  for (const [p, v] of Object.entries(paths)) {
    fs.set(p, { dir: v === "dir", size: v === "dir" ? 0 : v, modified: 1_700_000_000_000 });
  }
}

const parent = (p: string) => (p.lastIndexOf("/") <= 0 ? "/" : p.slice(0, p.lastIndexOf("/")));
const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function entry(p: string): FileEntry {
  const n = fs.get(p)!;
  const nm = name(p);
  const ext = nm.includes(".") ? nm.split(".").pop()! : "";
  return {
    name: nm,
    path: p,
    isDir: n.dir,
    isSymlink: false,
    brokenLink: false,
    size: n.size,
    modified: n.modified,
    created: null,
    accessed: n.modified,
    mode: n.dir ? 0o755 : 0o644,
    hidden: nm.startsWith("."),
    mime: n.dir ? "inode/directory" : ext === "txt" ? "text/plain" : ext === "png" ? "image/png" : "application/octet-stream",
    kind: n.dir ? "folder" : ext === "txt" ? "text" : ext === "png" ? "image" : ext === "zip" ? "archive" : "other",
    uid: 1000,
    gid: 1000,
  };
}

function err(kind: string, message: string) {
  return Promise.reject({ kind, message });
}

export async function fakeInvoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  calls.push({ cmd, args });
  switch (cmd) {
    case "user_dirs":
      return { home: "/home/u", desktop: null, downloads: null, documents: null, pictures: null, videos: null, music: null };
    case "list_dir": {
      const p = args.path as string;
      const n = fs.get(p);
      if (!n) return err("not_found", `“${p}” does not exist`);
      if (!n.dir) return err("not_dir", `“${p}” is not a folder`);
      const entries = [...fs.keys()].filter((k) => k !== p && parent(k) === p).map(entry);
      return { path: p, entries, writable: true, skipped: 0 };
    }
    case "resolve_location": {
      const p = args.path as string;
      const n = fs.get(p);
      if (!n) return err("not_found", `“${p}” does not exist`);
      return n.dir ? { dir: p, select: null } : { dir: parent(p), select: name(p) };
    }
    case "create_folder":
    case "create_file": {
      const p = `${args.dir === "/" ? "" : args.dir}/${args.name}`;
      if (fs.has(p)) return err("exists", `“${p}” already exists`);
      fs.set(p, { dir: cmd === "create_folder", size: 0, modified: Date.now() });
      return p;
    }
    case "rename_path": {
      const p = args.path as string;
      const t = `${parent(p)}/${args.newName}`;
      if (fs.has(t)) return err("exists", `“${t}” already exists`);
      const n = fs.get(p)!;
      fs.delete(p);
      fs.set(t, n);
      return t;
    }
    case "start_job":
      return 1;
    case "load_doc":
      return docs[args.name as string] ?? null;
    case "save_doc":
      docs[args.name as string] = args.value;
      return null;
    case "set_label":
      for (const p of args.paths as string[]) {
        if (args.color) labels.set(p, args.color as string);
        else labels.delete(p);
      }
      return null;
    case "meta_for_dir":
    case "meta_for_paths":
      return Object.fromEntries([...labels].map(([p, label]) => [p, { label, tags: [] }]));
    case "undo_state":
      return { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };
    case "trash_list":
      return [];
    case "recent_files":
      return [];
    case "jobs_list":
      return [];
    case "volumes":
      return [];
    case "tag_defs":
      return [];
    case "trash_count":
      return 0;
    default:
      return null;
  }
}

// Directory contents and selection per pane (kept separate from tab state so
// selection changes do not re-render unrelated components).

import { create } from "zustand";
import type { AppError } from "../lib/ipc";
import type { FileEntry, FileMeta } from "../lib/types";

export interface DirData {
  path: string;
  entries: FileEntry[];
  loading: boolean;
  error: AppError | null;
  writable: boolean;
  meta: Record<string, FileMeta>;
  stamp: number;
}

interface DirsStore {
  data: Record<string, DirData>;
  patch: (paneId: string, d: Partial<DirData>) => void;
  remove: (paneId: string) => void;
}

export const emptyDir = (path: string): DirData => ({
  path,
  entries: [],
  loading: true,
  error: null,
  writable: false,
  meta: {},
  stamp: 0,
});

export const useDirs = create<DirsStore>((set) => ({
  data: {},
  patch: (paneId, d) =>
    set((s) => ({ data: { ...s.data, [paneId]: { ...(s.data[paneId] ?? emptyDir(d.path ?? "")), ...d } } })),
  remove: (paneId) =>
    set((s) => {
      const data = { ...s.data };
      delete data[paneId];
      return { data };
    }),
}));

export interface Selection {
  paths: Set<string>;
  anchor: string | null;
  focus: string | null;
}

const EMPTY: Selection = { paths: new Set(), anchor: null, focus: null };

interface SelectionStore {
  sel: Record<string, Selection>;
  get: (paneId: string) => Selection;
  setSel: (paneId: string, paths: Iterable<string>, anchor?: string | null, focus?: string | null) => void;
  setFocus: (paneId: string, focus: string | null) => void;
  clear: (paneId: string) => void;
}

export const useSelection = create<SelectionStore>((set, get) => ({
  sel: {},
  get: (paneId) => get().sel[paneId] ?? EMPTY,
  setSel: (paneId, paths, anchor, focus) =>
    set((s) => {
      const prev = s.sel[paneId] ?? EMPTY;
      return {
        sel: {
          ...s.sel,
          [paneId]: {
            paths: new Set(paths),
            anchor: anchor === undefined ? prev.anchor : anchor,
            focus: focus === undefined ? prev.focus : focus,
          },
        },
      };
    }),
  setFocus: (paneId, focus) =>
    set((s) => ({ sel: { ...s.sel, [paneId]: { ...(s.sel[paneId] ?? EMPTY), focus } } })),
  clear: (paneId) => set((s) => ({ sel: { ...s.sel, [paneId]: EMPTY } })),
}));

/** Pure selection logic used by click handlers (unit tested). */
export function computeClickSelection(
  current: Selection,
  ordered: string[],
  clicked: string,
  mods: { ctrl: boolean; shift: boolean },
): Selection {
  if (mods.shift && current.anchor && ordered.includes(current.anchor)) {
    const a = ordered.indexOf(current.anchor);
    const b = ordered.indexOf(clicked);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const range = ordered.slice(lo, hi + 1);
    const paths = mods.ctrl ? new Set([...current.paths, ...range]) : new Set(range);
    return { paths, anchor: current.anchor, focus: clicked };
  }
  if (mods.ctrl) {
    const paths = new Set(current.paths);
    if (paths.has(clicked)) paths.delete(clicked);
    else paths.add(clicked);
    return { paths, anchor: clicked, focus: clicked };
  }
  return { paths: new Set([clicked]), anchor: clicked, focus: clicked };
}

/** Keyboard movement: returns the next focused index for a grid/list layout. */
export function moveFocus(index: number, count: number, columns: number, key: string, pageRows = 10): number {
  if (count === 0) return -1;
  if (index < 0) return 0;
  let next = index;
  switch (key) {
    case "Left":
      next = index - 1;
      break;
    case "Right":
      next = index + 1;
      break;
    case "Up":
      next = index - columns;
      break;
    case "Down":
      next = index + columns;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = count - 1;
      break;
    case "PageUp":
      next = index - columns * pageRows;
      break;
    case "PageDown":
      next = index + columns * pageRows;
      break;
  }
  return Math.max(0, Math.min(count - 1, next));
}

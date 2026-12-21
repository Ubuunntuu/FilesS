// Transient UI state: dialogs, context menu, toasts, inline rename, clipboard.

import { create } from "zustand";
import type { ConflictInfo, FileEntry } from "../lib/types";

export type Dialog =
  | { type: "properties"; paths: string[] }
  | { type: "prompt"; title: string; label: string; initial: string; selectBase?: boolean; confirm: string; onSubmit: (v: string) => Promise<void> | void }
  | { type: "confirm"; title: string; message: string; confirm: string; danger?: boolean; onConfirm: () => Promise<void> | void; detail?: string[] }
  | { type: "conflict"; info: ConflictInfo }
  | { type: "openWith"; paths: string[]; mime: string }
  | { type: "compress"; paths: string[]; dir: string }
  | { type: "extract"; archive: string; dir: string; intoFolder: boolean; needsPassword?: boolean }
  | { type: "archive"; path: string }
  | { type: "batchRename"; entries: FileEntry[]; dir: string }
  | { type: "duplicates"; roots: string[] }
  | { type: "checksum"; path: string }
  | { type: "compare"; a: string; b: string }
  | { type: "network"; uri?: string }
  | { type: "tags"; paths: string[] }
  | { type: "analyze"; path: string }
  | { type: "settings"; section?: string }
  | { type: "symlink"; target: string; dir: string }
  | { type: "about" };

export interface DragState {
  paths: string[];
  copy: boolean;
  /** Folder currently under the pointer, if it accepts drops. */
  over: string | null;
  x: number;
  y: number;
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  message: string;
  action?: { label: string; run: () => void };
}

export interface ContextMenuState {
  x: number;
  y: number;
  paneId: string;
  /** Entry under the cursor, or null for the folder background. */
  target: FileEntry | null;
  kind: "pane" | "tab" | "sidebar";
  tabId?: string;
  sidebar?: { sectionId: string; itemId?: string; path?: string; volumeId?: string };
}

interface UiStore {
  dialogs: Dialog[];
  openDialog: (d: Dialog) => void;
  closeDialog: (d?: Dialog) => void;
  menu: ContextMenuState | null;
  setMenu: (m: ContextMenuState | null) => void;
  toasts: Toast[];
  toast: (message: string, kind?: Toast["kind"], action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  renaming: { paneId: string; path: string } | null;
  setRenaming: (r: { paneId: string; path: string } | null) => void;
  clipboard: { mode: "copy" | "cut"; paths: string[] } | null;
  setClipboard: (c: { mode: "copy" | "cut"; paths: string[] } | null) => void;
  opsOpen: boolean;
  setOpsOpen: (v: boolean) => void;
  quickOpen: boolean;
  setQuickOpen: (v: boolean) => void;
  /** Counters that components watch to grab focus. */
  focusLocation: number;
  focusSearch: number;
  requestFocus: (what: "location" | "search") => void;
  preview: { paneId: string; path: string } | null;
  setPreview: (p: { paneId: string; path: string } | null) => void;
  dragging: DragState | null;
  setDragging: (d: DragState | null) => void;
}

let toastSeq = 0;

export const useUi = create<UiStore>((set, get) => ({
  dialogs: [],
  openDialog: (d) => set((s) => ({ dialogs: [...s.dialogs, d], menu: null })),
  closeDialog: (d) =>
    set((s) => ({ dialogs: d ? s.dialogs.filter((x) => x !== d) : s.dialogs.slice(0, -1) })),
  menu: null,
  setMenu: (menu) => set({ menu }),
  toasts: [],
  toast: (message, kind = "info", action) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message, action }] }));
    setTimeout(() => get().dismissToast(id), kind === "error" ? 8000 : action ? 6000 : 3500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  renaming: null,
  setRenaming: (renaming) => set({ renaming }),
  clipboard: null,
  setClipboard: (clipboard) => set({ clipboard }),
  opsOpen: false,
  setOpsOpen: (opsOpen) => set({ opsOpen }),
  quickOpen: false,
  setQuickOpen: (quickOpen) => set({ quickOpen }),
  focusLocation: 0,
  focusSearch: 0,
  requestFocus: (what) =>
    set((s) => (what === "location" ? { focusLocation: s.focusLocation + 1 } : { focusSearch: s.focusSearch + 1 })),
  preview: null,
  setPreview: (preview) => set({ preview }),
  dragging: null,
  setDragging: (dragging) => set({ dragging }),
}));

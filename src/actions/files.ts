// File operation controller: clipboard, jobs, trash, create, rename, open.

import { copyText } from "../lib/clipboard";
import { api, AppError } from "../lib/ipc";
import { basename, dirname, isSpecial, join, splitExt, TRASH, uniqueName } from "../lib/paths";
import type { FileEntry, JobSpec } from "../lib/types";
import { useDirs, useSelection } from "../store/dirs";
import { useEnv } from "../store/env";
import { useOps } from "../store/ops";
import { useSettings } from "../store/settings";
import { useTabs } from "../store/tabs";
import { useUi } from "../store/ui";
import { activePaneId, loadPane, openFolder, reloadPanesShowing } from "./nav";
import { visibleNow } from "./view";

const toast = (m: string, k: "info" | "success" | "error" = "info", action?: { label: string; run: () => void }) =>
  useUi.getState().toast(m, k, action);
const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "error");

export function selectedEntries(paneId = activePaneId()): FileEntry[] {
  const sel = useSelection.getState().get(paneId).paths;
  if (!sel.size) return [];
  return visibleNow(paneId).filter((e) => sel.has(e.path));
}

export const selectedPaths = (paneId = activePaneId()) => selectedEntries(paneId).map((e) => e.path);

export function paneDir(paneId = activePaneId()): string {
  const p = useTabs.getState().findPane(paneId);
  return p?.path ?? useEnv.getState().home;
}

export async function refreshUndo() {
  try {
    useOps.getState().setUndo(await api.undoState());
  } catch {
    /* ignore */
  }
}

export async function startJob(spec: JobSpec): Promise<number | null> {
  try {
    const id = await api.startJob(spec);
    return id;
  } catch (e) {
    fail(e);
    return null;
  }
}

// ---------------------------------------------------------------- clipboard

export async function copySelection(cut = false, paneId = activePaneId()) {
  const paths = selectedPaths(paneId).filter((p) => !p.startsWith("trash"));
  if (!paths.length || isSpecial(paneDir(paneId)) && paneDir(paneId) === TRASH) return;
  useUi.getState().setClipboard({ mode: cut ? "cut" : "copy", paths });
  copyText(paths.join("\n")).catch(() => {});
  toast(`${paths.length} item${paths.length > 1 ? "s" : ""} ${cut ? "cut" : "copied"}`);
}

export async function paste(paneId = activePaneId(), destOverride?: string) {
  const clip = useUi.getState().clipboard;
  const dest = destOverride ?? paneDir(paneId);
  if (!clip || !clip.paths.length) return;
  if (isSpecial(dest)) {
    toast("You can't paste here", "error");
    return;
  }
  const id = await startJob({ type: clip.mode === "cut" ? "move" : "copy", sources: clip.paths, dest });
  if (id !== null && clip.mode === "cut") useUi.getState().setClipboard(null);
}

export async function transfer(paths: string[], dest: string, copy: boolean) {
  if (!paths.length || isSpecial(dest)) return;
  // Dropping onto the folder the items already live in is a no-op for moves.
  if (!copy && paths.every((p) => dirname(p) === dest)) return;
  if (paths.some((p) => dest === p || dest.startsWith(p + "/"))) {
    toast("A folder can't be moved or copied into itself", "error");
    return;
  }
  await startJob({ type: copy ? "copy" : "move", sources: paths, dest });
}

export async function copyPaths(paths = selectedPaths(), namesOnly = false) {
  const p = paths.length ? paths : [paneDir()];
  const text = (namesOnly ? p.map(basename) : p).join("\n");
  try {
    await copyText(text);
    toast(namesOnly ? "Name copied" : "Location copied", "success");
  } catch (e) {
    fail(e);
  }
}

// ---------------------------------------------------------------- trash / delete

export async function trashSelection(paneId = activePaneId()) {
  const dir = paneDir(paneId);
  if (dir === TRASH) return deletePermanently(paneId);
  const paths = selectedPaths(paneId);
  if (!paths.length) return;
  const run = async () => {
    const id = await startJob({ type: "trash", paths });
    if (id !== null) useSelection.getState().clear(paneId);
  };
  if (useSettings.getState().settings.general.confirmTrash) {
    useUi.getState().openDialog({
      type: "confirm",
      title: "Move to trash?",
      message: paths.length === 1 ? `“${basename(paths[0]!)}” will be moved to the trash.` : `${paths.length} items will be moved to the trash.`,
      confirm: "Move to Trash",
      onConfirm: run,
    });
  } else {
    await run();
  }
}

export async function deletePermanently(paneId = activePaneId()) {
  const entries = selectedEntries(paneId);
  if (!entries.length) return;
  const inTrash = paneDir(paneId) === TRASH;
  const names = entries.map((e) => e.name);
  const run = async () => {
    if (inTrash) {
      try {
        await api.trashPurge(entries.map((e) => e.trash!.id), entries.map((e) => e.trash!.originalPath));
        toast(`Permanently deleted ${entries.length} item(s)`, "success");
        reloadPanesShowing([], true);
        void useEnv.getState().refreshTrash();
      } catch (e) {
        fail(e);
      }
      return;
    }
    await startJob({ type: "delete", paths: entries.map((e) => e.path) });
    useSelection.getState().clear(paneId);
  };
  // Permanent deletion always asks unless the user explicitly turned it off.
  if (useSettings.getState().settings.general.confirmDelete) {
    useUi.getState().openDialog({
      type: "confirm",
      title: "Delete permanently?",
      message:
        entries.length === 1
          ? `“${names[0]}” will be deleted immediately. This cannot be undone.`
          : `${entries.length} items will be deleted immediately. This cannot be undone.`,
      detail: names.length > 1 ? names.slice(0, 12) : undefined,
      confirm: "Delete Permanently",
      danger: true,
      onConfirm: run,
    });
  } else {
    await run();
  }
}

export async function restoreFromTrash(paneId = activePaneId()) {
  const entries = selectedEntries(paneId).filter((e) => e.trash);
  if (!entries.length) return;
  try {
    const restored = await api.trashRestore(entries.map((e) => e.trash!.id));
    toast(`Restored ${restored.length} item(s)`, "success");
    reloadPanesShowing(restored.map(dirname), true);
    void refreshUndo();
    void useEnv.getState().refreshTrash();
  } catch (e) {
    fail(e);
  }
}

export function emptyTrash() {
  useUi.getState().openDialog({
    type: "confirm",
    title: "Empty the trash?",
    message: "All items in the trash will be permanently deleted. This cannot be undone.",
    confirm: "Empty Trash",
    danger: true,
    onConfirm: async () => {
      try {
        await api.trashEmpty();
        toast("Trash emptied", "success");
        reloadPanesShowing([], true);
        void useEnv.getState().refreshTrash();
      } catch (e) {
        fail(e);
      }
    },
  });
}

// ---------------------------------------------------------------- create / rename

function namesIn(paneId: string): Set<string> {
  return new Set((useDirs.getState().data[paneId]?.entries ?? []).map((e) => e.name));
}

export function newFolder(paneId = activePaneId()) {
  const dir = paneDir(paneId);
  if (isSpecial(dir)) return;
  const initial = uniqueName("New Folder", namesIn(paneId));
  useUi.getState().openDialog({
    type: "prompt",
    title: "New folder",
    label: "Folder name",
    initial,
    confirm: "Create",
    onSubmit: async (name) => {
      const p = await api.createFolder(dir, name);
      useTabs.getState().updatePane(paneId, (x) => ({ ...x, selectOnLoad: [p] }));
      await loadPane(paneId, true);
      void refreshUndo();
    },
  });
}

export function newFile(paneId = activePaneId(), base = "New File", ext = ".txt") {
  const dir = paneDir(paneId);
  if (isSpecial(dir)) return;
  const initial = uniqueName(base, namesIn(paneId), ext);
  useUi.getState().openDialog({
    type: "prompt",
    title: "New file",
    label: "File name",
    initial,
    selectBase: true,
    confirm: "Create",
    onSubmit: async (name) => {
      const p = await api.createFile(dir, name);
      useTabs.getState().updatePane(paneId, (x) => ({ ...x, selectOnLoad: [p] }));
      await loadPane(paneId, true);
      void refreshUndo();
    },
  });
}

export function startRename(paneId = activePaneId()) {
  const entries = selectedEntries(paneId);
  if (!entries.length || isSpecial(paneDir(paneId))) return;
  if (entries.length > 1) {
    useUi.getState().openDialog({ type: "batchRename", entries, dir: paneDir(paneId) });
    return;
  }
  useUi.getState().setRenaming({ paneId, path: entries[0]!.path });
}

export async function commitRename(paneId: string, path: string, newName: string): Promise<boolean> {
  useUi.getState().setRenaming(null);
  if (!newName || newName === basename(path)) return true;
  try {
    const p = await api.rename(path, newName);
    useTabs.getState().updatePane(paneId, (x) => ({ ...x, selectOnLoad: [p] }));
    await loadPane(paneId, true);
    void refreshUndo();
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export function createLink(paneId = activePaneId()) {
  const [e] = selectedEntries(paneId);
  if (!e) return;
  useUi.getState().openDialog({ type: "symlink", target: e.path, dir: dirname(e.path) });
}

export async function makeSymlink(target: string, dir: string, name: string) {
  await api.createSymlink(target, dir, name);
  reloadPanesShowing([dir]);
  void refreshUndo();
}

// ---------------------------------------------------------------- open

export async function openEntry(paneId: string, e: FileEntry, how: "default" | "tab" | "window" = "default") {
  if (e.trash) {
    toast("Restore this item from the trash to open it", "info", { label: "Restore", run: () => void restoreFromTrash(paneId) });
    return;
  }
  if (e.brokenLink) {
    toast(`“${e.name}” is a broken link`, "error");
    return;
  }
  if (e.isDir) {
    openFolder(paneId, e.path, how);
    return;
  }
  try {
    await api.openDefault(e.path, e.mime);
  } catch (err) {
    fail(err);
  }
}

export function openSelection(paneId = activePaneId(), how: "default" | "tab" | "window" = "default") {
  const entries = selectedEntries(paneId);
  const folders = entries.filter((e) => e.isDir);
  const files = entries.filter((e) => !e.isDir);
  if (folders.length === 1 && !files.length && how === "default") return openEntry(paneId, folders[0]!);
  folders.forEach((f, i) => openFolder(paneId, f.path, how === "window" ? "window" : i === 0 && how === "default" && !files.length ? "default" : "tab"));
  files.forEach((f) => void openEntry(paneId, f));
}

export async function openTerminalHere(dir = paneDir()) {
  if (isSpecial(dir)) return;
  try {
    await api.openTerminal(dir, useSettings.getState().settings.advanced.externalTerminal || null);
  } catch (e) {
    fail(e);
  }
}

// ---------------------------------------------------------------- undo

export async function undo() {
  try {
    toast(await api.undo(), "success");
  } catch (e) {
    toast((e as AppError).message, "info");
  }
  await refreshUndo();
  void useEnv.getState().refreshTrash();
}

export async function redo() {
  try {
    toast(await api.redo(), "success");
  } catch (e) {
    toast((e as AppError).message, "info");
  }
  await refreshUndo();
}

// ---------------------------------------------------------------- labels / tags

export async function setLabel(paths: string[], color: string | null, paneId = activePaneId()) {
  try {
    await api.setLabel(paths, color);
    await loadPane(paneId, true);
  } catch (e) {
    fail(e);
  }
}

export async function toggleTag(paths: string[], tag: string, on: boolean) {
  try {
    await api.setTag(paths, tag, on);
    void useEnv.getState().refreshTags();
    reloadPanesShowing([...new Set(paths.map(dirname))], true);
  } catch (e) {
    fail(e);
  }
}

export function suggestArchiveName(paths: string[], dir: string, ext: string): string {
  const existing = new Set((Object.values(useDirs.getState().data).find((d) => d.path === dir)?.entries ?? []).map((e) => e.name));
  const base = paths.length === 1 ? splitExt(basename(paths[0]!), false)[0] : basename(dir) || "Archive";
  return uniqueName(base, existing, ext);
}

export const joinPath = join;

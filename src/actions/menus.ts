// Context menu model: builds menu items for the current target. Kept separate
// from rendering so the logic can be unit tested.

import { api, AppError } from "../lib/ipc";
import { basename, dirname, RECENT, splitExt, TRASH } from "../lib/paths";
import type { FileEntry } from "../lib/types";
import { useEnv } from "../store/env";
import { useSettings, type CustomAction } from "../store/settings";
import { useTabs } from "../store/tabs";
import { useUi, type ContextMenuState } from "../store/ui";
import { invertSelection, selectAll, toggle } from "./dispatch";
import * as F from "./files";
import * as N from "./nav";

export interface MenuItem {
  id: string;
  label: string;
  icon?: string;
  hint?: string;
  run?: () => void;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  children?: MenuItem[];
  color?: string;
}
export const SEP: MenuItem = { id: "-", label: "-" };

const LABELS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];
const ARCHIVE_EXT = /\.(zip|jar|cbz|tar|tar\.gz|tgz|7z|rar|cbr|tar\.xz|txz|tar\.bz2|tbz2|tar\.zst)$/i;

export const isArchive = (e: FileEntry) => !e.isDir && ARCHIVE_EXT.test(e.name);

export function customActionsFor(actions: CustomAction[], entries: FileEntry[]): CustomAction[] {
  if (!entries.length) return actions.filter((a) => a.appliesTo !== "files");
  return actions.filter((a) => {
    if (a.appliesTo === "files" && entries.some((e) => e.isDir)) return false;
    if (a.appliesTo === "folders" && entries.some((e) => !e.isDir)) return false;
    const exts = a.extensions
      .split(",")
      .map((x) => x.trim().replace(/^\./, "").toLowerCase())
      .filter(Boolean);
    if (exts.length && !entries.every((e) => exts.some((x) => e.name.toLowerCase().endsWith("." + x)))) return false;
    return true;
  });
}

const toast = (m: string, k: "info" | "success" | "error" = "info") => useUi.getState().toast(m, k);

function labelMenu(paths: string[], paneId: string): MenuItem {
  return {
    id: "label",
    label: "Color label",
    icon: "palette",
    children: [
      ...LABELS.map((c) => ({ id: `label-${c}`, label: c[0]!.toUpperCase() + c.slice(1), color: c, run: () => void F.setLabel(paths, c, paneId) })),
      SEP,
      { id: "label-none", label: "No label", run: () => void F.setLabel(paths, null, paneId) },
    ],
  };
}

function addBookmark(path: string, sectionId = "bookmarks") {
  useSettings.getState().update((d) => {
    const sec = d.sidebar.sections.find((s) => s.id === sectionId);
    if (sec && !sec.items.some((i) => i.path === path)) {
      sec.items.push({ id: `b${Date.now().toString(36)}`, label: basename(path), path, icon: "folder" });
    }
  });
  toast(`Added “${basename(path)}” to the sidebar`, "success");
}

function bookmarkTargets(path: string): MenuItem {
  const secs = useSettings.getState().settings.sidebar.sections.filter((s) => s.kind === "bookmarks" || s.kind === "custom");
  if (secs.length === 1) return { id: "bookmark", label: "Add to bookmarks", icon: "bookmark", run: () => addBookmark(path) };
  return { id: "bookmark", label: "Add to sidebar", icon: "bookmark", children: secs.map((s) => ({ id: `bm-${s.id}`, label: s.title, run: () => addBookmark(path, s.id) })) };
}

export function paneMenu(m: ContextMenuState): MenuItem[] {
  const ui = useUi.getState();
  const s = useSettings.getState().settings;
  const paneId = m.paneId;
  const pane = useTabs.getState().findPane(paneId);
  const dir = pane?.path ?? "/";
  const entries = m.target ? F.selectedEntries(paneId) : [];
  const paths = entries.map((e) => e.path);
  const clip = ui.clipboard;
  const items: MenuItem[] = [];

  if (dir === TRASH) {
    if (entries.length) {
      items.push(
        { id: "restore", label: "Restore", icon: "undo", run: () => void F.restoreFromTrash(paneId) },
        { id: "delete", label: "Delete permanently", icon: "trash", danger: true, hint: "Shift+Del", run: () => void F.deletePermanently(paneId) },
      );
    } else {
      items.push({ id: "selectAll", label: "Select all", hint: "Ctrl+A", run: () => selectAll(paneId) });
    }
    items.push(SEP, { id: "emptyTrash", label: "Empty trash", icon: "trash", danger: true, run: F.emptyTrash });
    return items;
  }

  // Background menu.
  if (!entries.length) {
    const special = dir === RECENT;
    if (!special) {
      items.push(
        { id: "newFolder", label: "New folder…", icon: "folderPlus", hint: "Ctrl+Shift+N", run: () => F.newFolder(paneId) },
        {
          id: "newFile",
          label: "New file",
          icon: "filePlus",
          children: [
            { id: "nf-txt", label: "Text file", run: () => F.newFile(paneId, "New File", ".txt") },
            { id: "nf-md", label: "Markdown", run: () => F.newFile(paneId, "New Document", ".md") },
            { id: "nf-sh", label: "Shell script", run: () => F.newFile(paneId, "script", ".sh") },
            { id: "nf-empty", label: "Empty file", run: () => F.newFile(paneId, "New File", "") },
          ],
        },
        { id: "paste", label: clip?.mode === "cut" ? `Paste (move ${clip.paths.length})` : "Paste", icon: "paste", hint: "Ctrl+V", disabled: !clip?.paths.length, run: () => void F.paste(paneId) },
        SEP,
      );
    }
    items.push(
      { id: "selectAll", label: "Select all", hint: "Ctrl+A", run: () => selectAll(paneId) },
      { id: "invert", label: "Invert selection", run: () => invertSelection(paneId) },
      SEP,
      { id: "hidden", label: "Show hidden files", checked: s.files.showHidden, hint: "Ctrl+H", run: toggle.hidden },
    );
    if (!special) {
      items.push(
        SEP,
        { id: "terminalHere", label: "Open terminal here", icon: "terminal", run: () => void F.openTerminalHere(dir) },
        { id: "embeddedTerminal", label: s.view.terminal ? "Hide embedded terminal" : "Show embedded terminal", icon: "terminal", hint: "F4", run: toggle.terminal },
        SEP,
        { id: "analyze", label: "Analyze storage", icon: "chart", run: () => ui.openDialog({ type: "analyze", path: dir }) },
        { id: "duplicates", label: "Find duplicates…", icon: "copies", run: () => ui.openDialog({ type: "duplicates", roots: [dir] }) },
        bookmarkTargets(dir),
        { id: "copyPath", label: "Copy location", icon: "clipboard", run: () => void F.copyPaths([dir]) },
      );
    }
    items.push(...customItems(s.advanced.customActions, [], dir));
    if (!special) items.push(SEP, { id: "properties", label: "Properties", icon: "info", hint: "Alt+Enter", run: () => ui.openDialog({ type: "properties", paths: [dir] }) });
    return items;
  }

  const single = entries.length === 1 ? entries[0]! : null;
  const allDirs = entries.every((e) => e.isDir);
  const allFiles = entries.every((e) => !e.isDir);
  const readOnlySource = dir === RECENT;

  // Open group.
  if (single?.isDir) {
    items.push(
      { id: "open", label: "Open", icon: "folderOpen", run: () => void F.openEntry(paneId, single) },
      { id: "openTab", label: "Open in new tab", icon: "tab", run: () => N.openFolder(paneId, single.path, "tab") },
      { id: "openWindow", label: "Open in new window", icon: "window", run: () => N.openFolder(paneId, single.path, "window") },
      { id: "terminalHere", label: "Open terminal here", icon: "terminal", run: () => void F.openTerminalHere(single.path) },
    );
  } else if (single) {
    items.push(
      { id: "open", label: "Open", icon: "open", hint: "Enter", run: () => void F.openEntry(paneId, single) },
      { id: "openWith", label: "Open with…", icon: "apps", run: () => ui.openDialog({ type: "openWith", paths: [single.path], mime: single.mime }) },
      { id: "preview", label: "Preview", icon: "eye", hint: "Space", run: () => useSettings.getState().update((d) => void (d.previews.panelVisible = true)) },
    );
  } else {
    items.push({ id: "open", label: `Open ${entries.length} items`, icon: "open", run: () => F.openSelection(paneId) });
    if (allDirs) items.push({ id: "openTabs", label: "Open in new tabs", icon: "tab", run: () => F.openSelection(paneId, "tab") });
    if (allFiles && new Set(entries.map((e) => e.mime)).size === 1)
      items.push({ id: "openWith", label: "Open with…", icon: "apps", run: () => ui.openDialog({ type: "openWith", paths, mime: entries[0]!.mime }) });
  }
  if (readOnlySource && single) {
    items.push({ id: "showInFolder", label: "Show in folder", icon: "folderOpen", run: () => void N.navigate(paneId, dirname(single.path), [single.path]) });
  }
  items.push(SEP);

  // Edit group.
  items.push(
    { id: "cut", label: "Cut", icon: "cut", hint: "Ctrl+X", disabled: readOnlySource, run: () => void F.copySelection(true, paneId) },
    { id: "copy", label: "Copy", icon: "copy", hint: "Ctrl+C", run: () => void F.copySelection(false, paneId) },
  );
  if (single?.isDir && clip?.paths.length) items.push({ id: "pasteInto", label: "Paste into folder", icon: "paste", run: () => void F.paste(paneId, single.path) });
  if (!readOnlySource) {
    items.push(
      SEP,
      { id: "rename", label: entries.length > 1 ? "Rename…" : "Rename", icon: "rename", hint: "F2", run: () => F.startRename(paneId) },
      { id: "trash", label: "Move to trash", icon: "trash", hint: "Delete", run: () => void F.trashSelection(paneId) },
      { id: "delete", label: "Delete permanently", icon: "trashX", hint: "Shift+Del", danger: true, run: () => void F.deletePermanently(paneId) },
    );
  }
  items.push(SEP);

  // Archive group.
  if (!readOnlySource) {
    items.push({ id: "compress", label: "Compress…", icon: "archive", run: () => ui.openDialog({ type: "compress", paths, dir }) });
  }
  if (single && isArchive(single)) {
    items.push(
      { id: "extractHere", label: "Extract here", icon: "extract", run: () => ui.openDialog({ type: "extract", archive: single.path, dir: dirname(single.path), intoFolder: false }) },
      {
        id: "extractFolder",
        label: `Extract to “${splitExt(single.name)[0]}/”`,
        icon: "extract",
        run: () => ui.openDialog({ type: "extract", archive: single.path, dir: dirname(single.path), intoFolder: true }),
      },
      { id: "browseArchive", label: "Browse archive…", icon: "archive", run: () => ui.openDialog({ type: "archive", path: single.path }) },
    );
  }

  // Tools group.
  if (single?.isDir) {
    items.push(
      { id: "folderSize", label: "Calculate folder size", icon: "chart", run: () => ui.openDialog({ type: "analyze", path: single.path }) },
      { id: "duplicates", label: "Find duplicates…", icon: "copies", run: () => ui.openDialog({ type: "duplicates", roots: [single.path] }) },
    );
  }
  if (single && !single.isDir) items.push({ id: "checksum", label: "Calculate checksum…", icon: "hash", run: () => ui.openDialog({ type: "checksum", path: single.path }) });
  if (entries.length === 2 && allFiles) items.push({ id: "compare", label: "Compare files", icon: "diff", run: () => ui.openDialog({ type: "compare", a: paths[0]!, b: paths[1]! }) });
  if (single && !readOnlySource) items.push({ id: "link", label: "Create link…", icon: "link", run: () => F.createLink(paneId) });
  if (single?.isDir) items.push(bookmarkTargets(single.path));
  items.push(
    {
      id: "copyPath",
      label: entries.length > 1 ? "Copy paths" : "Copy path",
      icon: "clipboard",
      hint: "Ctrl+Shift+C",
      run: () => void F.copyPaths(paths),
    },
    { id: "copyName", label: entries.length > 1 ? "Copy names" : "Copy name", icon: "clipboard", run: () => void F.copyPaths(paths, true) },
    SEP,
    labelMenu(paths, paneId),
    { id: "tags", label: "Tags…", icon: "tag", run: () => ui.openDialog({ type: "tags", paths }) },
  );
  items.push(...customItems(s.advanced.customActions, entries, dir));
  items.push(SEP, { id: "properties", label: "Properties", icon: "info", hint: "Alt+Enter", run: () => ui.openDialog({ type: "properties", paths }) });
  return items;
}

function customItems(actions: CustomAction[], entries: FileEntry[], dir: string): MenuItem[] {
  const list = customActionsFor(actions, entries);
  if (!list.length) return [];
  const paths = entries.length ? entries.map((e) => e.path) : [dir];
  return [
    SEP,
    ...list.map((a) => ({
      id: `custom-${a.id}`,
      label: a.name,
      icon: "zap",
      run: () =>
        void api.runCustomAction(a.command, paths, dir, a.terminal).catch((e: AppError) => toast(`${a.name}: ${e.message}`, "error")),
    })),
  ];
}

export function tabMenu(m: ContextMenuState): MenuItem[] {
  const tabs = useTabs.getState();
  const tab = tabs.tabs.find((t) => t.id === m.tabId);
  if (!tab) return [];
  const pane = tab.panes[tab.split ? tab.active : 0]!;
  return [
    { id: "newTab", label: "New tab", icon: "tab", hint: "Ctrl+T", run: () => N.openTab() },
    { id: "dupTab", label: "Duplicate tab", icon: "copy", run: () => N.duplicateTab(tab.id) },
    {
      id: "splitTab",
      label: tab.split ? "Close split view" : "Split view",
      icon: "columns",
      run: () => {
        tabs.setActiveTab(tab.id);
        N.toggleSplit();
      },
    },
    { id: "tabWindow", label: "Open in new window", icon: "window", run: () => void N.openWindow(pane.path) },
    SEP,
    { id: "reopen", label: "Reopen closed tab", icon: "undo", hint: "Ctrl+Shift+T", disabled: !tabs.closed.length, run: N.reopenTab },
    SEP,
    { id: "closeOthers", label: "Close other tabs", disabled: tabs.tabs.length < 2, run: () => N.closeOtherTabs(tab.id) },
    { id: "closeTab", label: "Close tab", icon: "x", hint: "Ctrl+W", disabled: tabs.tabs.length < 2, run: () => N.closeTab(tab.id) },
  ];
}

export function sidebarMenu(m: ContextMenuState): MenuItem[] {
  const sb = m.sidebar!;
  const ui = useUi.getState();
  const settings = useSettings.getState();
  const sec = settings.settings.sidebar.sections.find((s) => s.id === sb.sectionId);
  const items: MenuItem[] = [];
  const path = sb.path;
  const isDirPath = !!path && path.startsWith("/");

  if (sb.volumeId) {
    const v = useEnv.getState().volumes.find((x) => x.id === sb.volumeId);
    if (v) {
      if (v.mountPoint) {
        items.push(
          { id: "open", label: "Open", icon: "folderOpen", run: () => void N.navigate(m.paneId, v.mountPoint!) },
          { id: "openTab", label: "Open in new tab", icon: "tab", run: () => N.openTab(v.mountPoint!) },
        );
      }
      if (v.canMount && v.device) {
        items.push({
          id: "mount",
          label: "Mount",
          icon: "drive",
          run: () =>
            void api
              .mount(v.device!)
              .then(() => useEnv.getState().refreshVolumes())
              .catch((e: AppError) => toast(e.message, "error")),
        });
      }
      if (v.canUnmount)
        items.push({
          id: "unmount",
          label: "Unmount",
          icon: "eject",
          run: () =>
            void api
              .unmount(v.device ?? v.mountPoint!)
              .then(() => useEnv.getState().refreshVolumes())
              .catch((e: AppError) => toast(e.message, "error")),
        });
      if (v.canEject && v.device)
        items.push({
          id: "eject",
          label: "Safely remove",
          icon: "eject",
          run: () =>
            void api
              .eject(v.device!)
              .then(() => {
                toast(`${v.label} can be safely removed`, "success");
                return useEnv.getState().refreshVolumes();
              })
              .catch((e: AppError) => toast(e.message, "error")),
        });
      if (v.mountPoint) items.push(SEP, { id: "properties", label: "Properties", icon: "info", run: () => ui.openDialog({ type: "properties", paths: [v.mountPoint!] }) });
    }
    return items;
  }

  if (path) {
    items.push(
      { id: "open", label: "Open", icon: "folderOpen", run: () => void N.navigate(m.paneId, path) },
      { id: "openTab", label: "Open in new tab", icon: "tab", run: () => N.openTab(path) },
      { id: "openWindow", label: "Open in new window", icon: "window", run: () => void N.openWindow(path) },
    );
    if (path === TRASH) items.push(SEP, { id: "emptyTrash", label: "Empty trash", icon: "trash", danger: true, run: F.emptyTrash });
  }

  if (sec && sb.itemId) {
    const idx = sec.items.findIndex((i) => i.id === sb.itemId);
    const editable = sec.kind !== "places" || true;
    items.push(SEP);
    if (editable) {
      items.push(
        {
          id: "renameBookmark",
          label: "Rename…",
          icon: "rename",
          run: () =>
            ui.openDialog({
              type: "prompt",
              title: "Rename sidebar entry",
              label: "Name",
              initial: sec.items[idx]?.label ?? "",
              confirm: "Rename",
              onSubmit: (v) =>
                settings.update((d) => {
                  const it = d.sidebar.sections.find((s) => s.id === sec.id)?.items.find((i) => i.id === sb.itemId);
                  if (it) it.label = v;
                }),
            }),
        },
        {
          id: "moveUp",
          label: "Move up",
          disabled: idx <= 0,
          run: () =>
            settings.update((d) => {
              const its = d.sidebar.sections.find((s) => s.id === sec.id)!.items;
              [its[idx - 1], its[idx]] = [its[idx]!, its[idx - 1]!];
            }),
        },
        {
          id: "moveDown",
          label: "Move down",
          disabled: idx >= sec.items.length - 1,
          run: () =>
            settings.update((d) => {
              const its = d.sidebar.sections.find((s) => s.id === sec.id)!.items;
              [its[idx + 1], its[idx]] = [its[idx]!, its[idx + 1]!];
            }),
        },
        {
          id: "removeBookmark",
          label: "Remove from sidebar",
          icon: "x",
          run: () =>
            settings.update((d) => {
              const s2 = d.sidebar.sections.find((s) => s.id === sec.id);
              if (s2) s2.items = s2.items.filter((i) => i.id !== sb.itemId);
              d.sidebar.networkLocations = d.sidebar.networkLocations.filter((i) => i.id !== sb.itemId);
            }),
        },
      );
    }
  }

  if (sec) {
    items.push(SEP);
    if (sec.kind === "custom" || sec.kind === "bookmarks") {
      items.push({
        id: "addCurrent",
        label: `Add current folder to ${sec.title}`,
        icon: "bookmark",
        run: () => {
          const p = useTabs.getState().activePane().path;
          if (p.startsWith("/")) addBookmark(p, sec.id);
        },
      });
    }
    items.push(
      {
        id: "renameSection",
        label: "Rename section…",
        run: () =>
          ui.openDialog({
            type: "prompt",
            title: "Rename section",
            label: "Section name",
            initial: sec.title,
            confirm: "Rename",
            onSubmit: (v) => settings.update((d) => void (d.sidebar.sections.find((s) => s.id === sec.id)!.title = v)),
          }),
      },
      {
        id: "newSection",
        label: "New section…",
        run: () =>
          ui.openDialog({
            type: "prompt",
            title: "New sidebar section",
            label: "Section name",
            initial: "Projects",
            confirm: "Create",
            onSubmit: (v) =>
              settings.update((d) => {
                const i = d.sidebar.sections.findIndex((s) => s.id === sec.id);
                d.sidebar.sections.splice(i + 1, 0, { id: `s${Date.now().toString(36)}`, title: v, kind: "custom", items: [] });
              }),
          }),
      },
      {
        id: "sectionUp",
        label: "Move section up",
        disabled: settings.settings.sidebar.sections[0]?.id === sec.id,
        run: () =>
          settings.update((d) => {
            const i = d.sidebar.sections.findIndex((s) => s.id === sec.id);
            if (i > 0) [d.sidebar.sections[i - 1], d.sidebar.sections[i]] = [d.sidebar.sections[i]!, d.sidebar.sections[i - 1]!];
          }),
      },
      {
        id: "hideSection",
        label: "Hide section",
        run: () => settings.update((d) => void d.sidebar.hiddenSections.push(sec.id)),
      },
    );
    if (sec.kind === "custom")
      items.push({
        id: "deleteSection",
        label: "Delete section",
        danger: true,
        run: () => settings.update((d) => void (d.sidebar.sections = d.sidebar.sections.filter((s) => s.id !== sec.id))),
      });
    if (settings.settings.sidebar.hiddenSections.length)
      items.push({ id: "showSections", label: "Show all sections", run: () => settings.update((d) => void (d.sidebar.hiddenSections = [])) });
  }
  if (isDirPath && !sb.itemId) items.push(SEP, { id: "properties", label: "Properties", icon: "info", run: () => ui.openDialog({ type: "properties", paths: [path] }) });
  return items;
}

export function buildMenu(m: ContextMenuState): MenuItem[] {
  const raw = m.kind === "tab" ? tabMenu(m) : m.kind === "sidebar" ? sidebarMenu(m) : paneMenu(m);
  const hidden = new Set(useSettings.getState().settings.advanced.hiddenMenuItems);
  return tidy(raw.filter((i) => !hidden.has(i.id)));
}

/** Remove leading, trailing and doubled separators. */
export function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (it.id === "-" && (out.length === 0 || out[out.length - 1]!.id === "-")) continue;
    out.push(it);
  }
  while (out.length && out[out.length - 1]!.id === "-") out.pop();
  return out;
}

/** Every customizable (hideable) menu entry, for the settings page. */
export const MENU_ITEM_IDS: [string, string][] = [
  ["openTab", "Open in new tab"],
  ["openWindow", "Open in new window"],
  ["openWith", "Open with…"],
  ["preview", "Preview"],
  ["terminalHere", "Open terminal here"],
  ["embeddedTerminal", "Show embedded terminal"],
  ["compress", "Compress…"],
  ["extractHere", "Extract here"],
  ["extractFolder", "Extract to folder"],
  ["browseArchive", "Browse archive"],
  ["folderSize", "Calculate folder size"],
  ["analyze", "Analyze storage"],
  ["duplicates", "Find duplicates"],
  ["checksum", "Calculate checksum"],
  ["compare", "Compare files"],
  ["link", "Create link"],
  ["bookmark", "Add to bookmarks"],
  ["copyPath", "Copy path"],
  ["copyName", "Copy name"],
  ["label", "Color label"],
  ["tags", "Tags"],
  ["delete", "Delete permanently"],
];

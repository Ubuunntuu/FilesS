// Maps action ids (from shortcuts, menus and toolbar) to behavior.

import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ActionId } from "../lib/shortcuts";
import { useSelection } from "../store/dirs";
import { useSettings, type ViewMode } from "../store/settings";
import { useTabs } from "../store/tabs";
import { useUi } from "../store/ui";
import * as F from "./files";
import * as N from "./nav";
import { visibleNow } from "./view";

export function setViewMode(mode: ViewMode, paneId = N.activePaneId()) {
  useTabs.getState().updatePane(paneId, (p) => ({ ...p, viewMode: mode }));
}

export function zoom(delta: number) {
  const pane = useTabs.getState().activePane();
  useSettings.getState().update((d) => {
    if (pane.viewMode === "grid") d.appearance.gridIconSize = Math.round(d.appearance.gridIconSize + delta * 16);
    else d.appearance.listIconSize = Math.round(d.appearance.listIconSize + delta * 4);
  });
}

export async function toggleFullscreen() {
  const w = getCurrentWindow();
  await w.setFullscreen(!(await w.isFullscreen()));
}

export const toggle = {
  hidden: () => useSettings.getState().update((d) => void (d.files.showHidden = !d.files.showHidden)),
  extensions: () => useSettings.getState().update((d) => void (d.files.showExtensions = !d.files.showExtensions)),
  preview: () => useSettings.getState().update((d) => void (d.previews.panelVisible = !d.previews.panelVisible)),
  sidebar: () => useSettings.getState().update((d) => void (d.sidebar.visible = !d.sidebar.visible)),
  terminal: () => useSettings.getState().update((d) => void (d.view.terminal = !d.view.terminal)),
  statusBar: () => useSettings.getState().update((d) => void (d.view.statusBar = !d.view.statusBar)),
  thumbnails: () => useSettings.getState().update((d) => void (d.files.showThumbnails = !d.files.showThumbnails)),
};

export function selectAll(paneId = N.activePaneId()) {
  const all = visibleNow(paneId).map((e) => e.path);
  useSelection.getState().setSel(paneId, all, all[0] ?? null, all[all.length - 1] ?? null);
}

export function invertSelection(paneId = N.activePaneId()) {
  const cur = useSelection.getState().get(paneId).paths;
  useSelection.getState().setSel(paneId, visibleNow(paneId).map((e) => e.path).filter((p) => !cur.has(p)));
}

export function runAction(id: ActionId): boolean {
  const ui = useUi.getState();
  switch (id) {
    case "copy":
      void F.copySelection(false);
      break;
    case "cut":
      void F.copySelection(true);
      break;
    case "paste":
      void F.paste();
      break;
    case "undo":
      void F.undo();
      break;
    case "redo":
      void F.redo();
      break;
    case "selectAll":
      selectAll();
      break;
    case "invertSelection":
      invertSelection();
      break;
    case "copyPath":
      void F.copyPaths();
      break;
    case "focusLocation":
      ui.requestFocus("location");
      break;
    case "search":
      ui.requestFocus("search");
      break;
    case "newTab":
      N.openTab();
      break;
    case "closeTab":
      N.closeTab();
      break;
    case "reopenTab":
      N.reopenTab();
      break;
    case "nextTab":
      useTabs.getState().cycleTab(1);
      break;
    case "prevTab":
      useTabs.getState().cycleTab(-1);
      break;
    case "newWindow":
      void N.openWindow(useTabs.getState().activePane().path);
      break;
    case "newFolder":
      F.newFolder();
      break;
    case "newFile":
      F.newFile();
      break;
    case "rename":
      F.startRename();
      break;
    case "trash":
      void F.trashSelection();
      break;
    case "deletePermanently":
      void F.deletePermanently();
      break;
    case "back":
      void N.goBack();
      break;
    case "forward":
      void N.goForward();
      break;
    case "up":
      void N.goUp();
      break;
    case "home":
      void N.goHome();
      break;
    case "refresh":
      void N.refresh();
      break;
    case "toggleHidden":
      toggle.hidden();
      break;
    case "toggleSplit":
      N.toggleSplit();
      break;
    case "togglePreview":
      toggle.preview();
      break;
    case "toggleSidebar":
      toggle.sidebar();
      break;
    case "toggleTerminal":
      toggle.terminal();
      break;
    case "toggleStatusBar":
      toggle.statusBar();
      break;
    case "fullscreen":
      void toggleFullscreen();
      break;
    case "properties": {
      const paths = F.selectedPaths();
      ui.openDialog({ type: "properties", paths: paths.length ? paths : [F.paneDir()] });
      break;
    }
    case "viewGrid":
      setViewMode("grid");
      break;
    case "viewList":
      setViewMode("list");
      break;
    case "viewCompact":
      setViewMode("compact");
      break;
    case "zoomIn":
      zoom(1);
      break;
    case "zoomOut":
      zoom(-1);
      break;
    case "settings":
      ui.openDialog({ type: "settings" });
      break;
    case "switchPane": {
      const t = useTabs.getState().activeTab();
      if (!t.split) return false;
      useTabs.getState().setActivePane(t.active === 0 ? 1 : 0);
      break;
    }
    case "quickPreview": {
      const [e] = F.selectedEntries();
      if (!e) return false;
      useSettings.getState().update((d) => void (d.previews.panelVisible = !d.previews.panelVisible));
      break;
    }
    default:
      return false;
  }
  return true;
}

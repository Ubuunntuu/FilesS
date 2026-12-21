// Navigation controller: loading directories, watching, tabs, windows, search.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, AppError } from "../lib/ipc";
import { basename, dirname, isSpecial, RECENT, TRASH } from "../lib/paths";
import type { FileEntry, SearchQuery } from "../lib/types";
import { emptyDir, useDirs, useSelection } from "../store/dirs";
import { resolveToken, useEnv } from "../store/env";
import { useSettings } from "../store/settings";
import { makeTab, useTabs, type PaneState } from "../store/tabs";
import { useUi } from "../store/ui";

const watched = new Map<string, string>(); // paneId -> watched path
const loadSeq = new Map<string, number>();

function setWatch(paneId: string, path: string | null) {
  const prev = watched.get(paneId);
  if (prev === path) return;
  if (prev) api.unwatchDir(prev).catch(() => {});
  if (path && !isSpecial(path)) {
    watched.set(paneId, path);
    api.watchDir(path).catch(() => {});
  } else {
    watched.delete(paneId);
  }
}

/** Forget a pane that was closed: stop watching and drop its data. */
export function disposePane(paneId: string) {
  setWatch(paneId, null);
  useDirs.getState().remove(paneId);
  useSelection.getState().clear(paneId);
  loadSeq.delete(paneId);
}

export function trashEntryToFile(t: { id: string; name: string; originalPath: string; deletedAt: number; entry: FileEntry | null }): FileEntry {
  const base: FileEntry = t.entry ?? {
    name: t.name,
    path: t.id,
    isDir: false,
    isSymlink: false,
    brokenLink: false,
    size: 0,
    modified: t.deletedAt,
    created: null,
    accessed: null,
    mode: 0o644,
    hidden: t.name.startsWith("."),
    mime: "application/octet-stream",
    kind: "other",
    uid: 0,
    gid: 0,
  };
  return { ...base, name: t.name, trash: { id: t.id, originalPath: t.originalPath, deletedAt: t.deletedAt } };
}

async function fetchEntries(path: string): Promise<{ entries: FileEntry[]; writable: boolean }> {
  if (path === TRASH) {
    const items = await api.trashList();
    return { entries: items.map(trashEntryToFile), writable: false };
  }
  if (path === RECENT) {
    return { entries: await api.recentFiles(300), writable: false };
  }
  const l = await api.listDir(path, true);
  return { entries: l.entries, writable: l.writable };
}

/** (Re)load the directory shown in a pane. `silent` keeps old content visible. */
export async function loadPane(paneId: string, silent = false) {
  const pane = useTabs.getState().findPane(paneId);
  if (!pane) return;
  const path = pane.path;
  const seq = (loadSeq.get(paneId) ?? 0) + 1;
  loadSeq.set(paneId, seq);
  const dirs = useDirs.getState();
  const current = dirs.data[paneId];
  if (!silent || !current || current.path !== path) {
    dirs.patch(paneId, { ...emptyDir(path), entries: current?.path === path ? current.entries : [] });
  }
  setWatch(paneId, path);
  try {
    const [{ entries, writable }, meta] = await Promise.all([
      fetchEntries(path),
      isSpecial(path) ? Promise.resolve({}) : api.metaForDir(path).catch(() => ({})),
    ]);
    if (loadSeq.get(paneId) !== seq) return;
    const metaAll = isSpecial(path) && entries.length ? await api.metaForPaths(entries.map((e) => e.path)).catch(() => ({})) : meta;
    useDirs.getState().patch(paneId, { path, entries, writable, meta: metaAll, loading: false, error: null, stamp: Date.now() });
    // Apply pending selection (e.g. the folder we just came out of, or a created file).
    const p = useTabs.getState().findPane(paneId);
    const sel = useSelection.getState();
    if (p?.selectOnLoad?.length) {
      const want = p.selectOnLoad.filter((x) => entries.some((e) => e.path === x));
      if (want.length) sel.setSel(paneId, want, want[0]!, want[want.length - 1]!);
      useTabs.getState().updatePane(paneId, (x) => ({ ...x, selectOnLoad: null }));
    } else if (!silent) {
      sel.clear(paneId);
    } else {
      // Drop selected paths that no longer exist.
      const cur = sel.get(paneId);
      const present = new Set(entries.map((e) => e.path));
      const kept = [...cur.paths].filter((x) => present.has(x));
      if (kept.length !== cur.paths.size) sel.setSel(paneId, kept);
    }
  } catch (e) {
    if (loadSeq.get(paneId) !== seq) return;
    useDirs.getState().patch(paneId, { path, entries: [], loading: false, error: e as AppError });
  }
}

/** Reload every pane currently showing one of `paths` (or a special location). */
export function reloadPanesShowing(paths: string[], specials = false) {
  const set = new Set(paths);
  for (const t of useTabs.getState().tabs) {
    for (const p of t.panes) {
      if (set.has(p.path) || (specials && isSpecial(p.path))) void loadPane(p.id, true);
    }
  }
}

export function reloadAll() {
  for (const t of useTabs.getState().tabs) for (const p of t.panes) void loadPane(p.id, true);
}

export async function navigate(paneId: string, rawPath: string, select: string[] | null = null) {
  let path = resolveToken(rawPath) ?? rawPath;
  if (!isSpecial(path)) {
    if (!path.startsWith("/")) {
      useUi.getState().toast(`“${rawPath}” is not an absolute path`, "error");
      return;
    }
    try {
      const r = await api.resolveLocation(path);
      if (r.select) select = [`${r.dir === "/" ? "" : r.dir}/${r.select}`];
      path = r.dir;
    } catch (e) {
      useUi.getState().toast((e as AppError).message, "error");
      return;
    }
  }
  const pane = useTabs.getState().findPane(paneId);
  if (pane?.search?.taskId != null) api.cancelTask(pane.search.taskId).catch(() => {});
  useTabs.getState().go(paneId, path, select);
  await loadPane(paneId);
}

export const activePaneId = () => useTabs.getState().activePane().id;

export async function goBack(paneId = activePaneId()) {
  if (useTabs.getState().back(paneId) !== null) await loadPane(paneId);
}
export async function goForward(paneId = activePaneId()) {
  if (useTabs.getState().forward(paneId) !== null) await loadPane(paneId);
}
export async function goUp(paneId = activePaneId()) {
  const p = useTabs.getState().findPane(paneId);
  if (!p || p.path === "/" || isSpecial(p.path)) return;
  await navigate(paneId, dirname(p.path), [p.path]);
}
export async function goHome(paneId = activePaneId()) {
  await navigate(paneId, useEnv.getState().home);
}
export async function refresh(paneId = activePaneId()) {
  await loadPane(paneId, true);
}

function newTabPath(): string {
  const s = useSettings.getState().settings.tabs;
  if (s.newTabLocation === "home") return useEnv.getState().home;
  if (s.newTabLocation === "custom") return resolveToken(s.customNewTabPath) ?? useEnv.getState().home;
  const cur = useTabs.getState().activePane().path;
  return cur;
}

export function openTab(path?: string, activate = true) {
  const s = useSettings.getState().settings;
  const resolved = path ? resolveToken(path) ?? path : newTabPath();
  const tab = makeTab(resolved, s.general.defaultViewMode, s.files.defaultSort);
  const tabs = useTabs.getState();
  const idx = tabs.tabs.findIndex((t) => t.id === tabs.activeTabId);
  tabs.addTab(tab, idx + 1, activate);
  void loadPane(tab.panes[0]!.id);
  return tab;
}

export function closeTab(tabId = useTabs.getState().activeTabId) {
  const tabs = useTabs.getState();
  if (tabs.tabs.length <= 1) {
    if (useSettings.getState().settings.tabs.closeLastTabClosesWindow) {
      void getCurrentWindow().close();
    }
    return;
  }
  const closed = tabs.closeTab(tabId);
  closed?.panes.forEach((p) => disposePane(p.id));
}

export function closeOtherTabs(tabId: string) {
  useTabs.getState().closeOtherTabs(tabId).forEach((t) => t.panes.forEach((p) => disposePane(p.id)));
}

export function reopenTab() {
  const t = useTabs.getState().reopenTab();
  t?.panes.forEach((p) => void loadPane(p.id));
}

export function duplicateTab(tabId = useTabs.getState().activeTabId) {
  const t = useTabs.getState().duplicateTab(tabId);
  t?.panes.forEach((p) => void loadPane(p.id));
}

export function toggleSplit() {
  const tabs = useTabs.getState();
  const tab = tabs.activeTab();
  const changed = tabs.toggleSplit(tab.id);
  if (!changed) return;
  if (tab.split) disposePane(changed.id);
  else void loadPane(changed.id);
}

export async function openWindow(path: string | null) {
  try {
    await api.newWindow(path ? resolveToken(path) ?? path : null);
  } catch (e) {
    useUi.getState().toast((e as AppError).message, "error");
  }
}

/** Open a folder according to the user's folder-opening preference. */
export function openFolder(paneId: string, path: string, how: "default" | "tab" | "window" = "default") {
  const pref = useSettings.getState().settings.navigation.folderOpen;
  if (how === "window") return void openWindow(path);
  if (how === "tab" || (how === "default" && pref === "newTab")) return void openTab(path, how !== "tab");
  void navigate(paneId, path);
}

// ---------------------------------------------------------------- search

export function buildQuery(pane: PaneState, text: string, overrides: Partial<SearchQuery> = {}): SearchQuery {
  const s = useSettings.getState().settings.search;
  return {
    root: pane.search?.query.root ?? pane.path,
    text,
    regex: false,
    caseSensitive: s.caseSensitive,
    recursive: s.recursiveDefault,
    includeHidden: s.includeHidden,
    extensions: [],
    kinds: [],
    minSize: null,
    maxSize: null,
    modifiedAfter: null,
    modifiedBefore: null,
    createdAfter: null,
    createdBefore: null,
    pathWhitelist: null,
    maxResults: s.maxResults,
    maxDepth: null,
    ...overrides,
  };
}

export async function runSearch(paneId: string, query: SearchQuery) {
  const tabs = useTabs.getState();
  const pane = tabs.findPane(paneId);
  if (!pane || isSpecial(query.root)) {
    useUi.getState().toast("Search works inside folders", "info");
    return;
  }
  if (pane.search?.taskId != null) api.cancelTask(pane.search.taskId).catch(() => {});
  const settings = useSettings.getState();
  if (settings.settings.search.saveHistory && query.text.trim()) {
    settings.update((d) => {
      d.search.history = [query.text.trim(), ...d.search.history.filter((h) => h !== query.text.trim())].slice(0, 30);
    });
  }
  tabs.updatePane(paneId, (p) => ({
    ...p,
    search: { query, results: [], running: true, taskId: null, found: 0, complete: false, error: null },
  }));
  useSelection.getState().clear(paneId);
  const buffer: FileEntry[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    flushTimer = null;
    const items = buffer.splice(0);
    useTabs.getState().updatePane(paneId, (p) =>
      p.search && p.search.query === query ? { ...p, search: { ...p.search, results: [...p.search.results, ...items], found: p.search.results.length + items.length } } : p,
    );
  };
  const t = api.search(query, (items) => {
    buffer.push(...items);
    if (!flushTimer) flushTimer = setTimeout(flush, 100);
  });
  t.id
    .then((id) =>
      useTabs.getState().updatePane(paneId, (p) => (p.search && p.search.query === query ? { ...p, search: { ...p.search, taskId: id } } : p)),
    )
    .catch(() => {});
  try {
    const res = await t.done;
    if (flushTimer) clearTimeout(flushTimer);
    flush();
    useTabs.getState().updatePane(paneId, (p) =>
      p.search && p.search.query === query ? { ...p, search: { ...p.search, running: false, complete: res.complete, taskId: null } } : p,
    );
  } catch (e) {
    useTabs.getState().updatePane(paneId, (p) =>
      p.search && p.search.query === query ? { ...p, search: { ...p.search, running: false, error: (e as AppError).message, taskId: null } } : p,
    );
  }
}

export function stopSearch(paneId: string, clear: boolean) {
  const pane = useTabs.getState().findPane(paneId);
  if (pane?.search?.taskId != null) api.cancelTask(pane.search.taskId).catch(() => {});
  useTabs.getState().updatePane(paneId, (p) =>
    clear ? { ...p, search: null } : p.search ? { ...p, search: { ...p.search, running: false, taskId: null } } : p,
  );
  if (clear) useSelection.getState().clear(paneId);
}

export function locationTitle(path: string): string {
  return path === useEnv.getState().home ? "Home" : basename(path);
}

// Tabs, panes (split view) and per-pane navigation history.

import { create } from "zustand";
import type { SortSpec } from "../lib/sort";
import type { FileEntry, SearchQuery } from "../lib/types";
import type { ViewMode } from "./settings";

export interface SearchState {
  query: SearchQuery;
  results: FileEntry[];
  running: boolean;
  taskId: number | null;
  found: number;
  complete: boolean;
  error: string | null;
}

export interface PaneState {
  id: string;
  path: string;
  history: string[];
  historyIndex: number;
  sort: SortSpec;
  viewMode: ViewMode;
  filter: string;
  labelFilter: string | null;
  tagFilter: string | null;
  search: SearchState | null;
  /** Paths to select once the directory has loaded. */
  selectOnLoad: string[] | null;
}

export interface Tab {
  id: string;
  panes: PaneState[];
  split: boolean;
  active: number;
}

let seq = 0;
export const newId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function makePane(path: string, viewMode: ViewMode, sort: SortSpec): PaneState {
  return {
    id: newId("p"),
    path,
    history: [path],
    historyIndex: 0,
    sort: { ...sort },
    viewMode,
    filter: "",
    labelFilter: null,
    tagFilter: null,
    search: null,
    selectOnLoad: null,
  };
}

export function makeTab(path: string, viewMode: ViewMode, sort: SortSpec): Tab {
  return { id: newId("t"), panes: [makePane(path, viewMode, sort)], split: false, active: 0 };
}

interface TabsStore {
  tabs: Tab[];
  activeTabId: string;
  closed: Tab[];
  historyLimit: number;

  init: (tabs: Tab[], activeIndex: number) => void;
  activeTab: () => Tab;
  activePane: () => PaneState;
  findPane: (paneId: string) => PaneState | undefined;
  updatePane: (paneId: string, fn: (p: PaneState) => PaneState) => void;

  /** Change a pane's location, recording history. */
  go: (paneId: string, path: string, select?: string[] | null) => void;
  back: (paneId: string) => string | null;
  forward: (paneId: string) => string | null;
  goHistory: (paneId: string, index: number) => string | null;

  addTab: (tab: Tab, index?: number, activate?: boolean) => void;
  closeTab: (tabId: string) => Tab | null;
  reopenTab: () => Tab | null;
  duplicateTab: (tabId: string) => Tab | null;
  moveTab: (from: number, to: number) => void;
  setActiveTab: (tabId: string) => void;
  cycleTab: (delta: number) => void;
  closeOtherTabs: (tabId: string) => Tab[];

  toggleSplit: (tabId?: string) => PaneState | null;
  setActivePane: (index: number) => void;
}

const replaceTab = (tabs: Tab[], id: string, fn: (t: Tab) => Tab) => tabs.map((t) => (t.id === id ? fn(t) : t));

export const useTabs = create<TabsStore>((set, get) => ({
  tabs: [],
  activeTabId: "",
  closed: [],
  historyLimit: 100,

  init: (tabs, activeIndex) => set({ tabs, activeTabId: tabs[Math.min(activeIndex, tabs.length - 1)]?.id ?? "" }),

  activeTab: () => {
    const s = get();
    return s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0]!;
  },
  activePane: () => {
    const t = get().activeTab();
    return t.panes[t.split ? t.active : 0] ?? t.panes[0]!;
  },
  findPane: (paneId) => {
    for (const t of get().tabs) for (const p of t.panes) if (p.id === paneId) return p;
    return undefined;
  },
  updatePane: (paneId, fn) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.panes.some((p) => p.id === paneId) ? { ...t, panes: t.panes.map((p) => (p.id === paneId ? fn(p) : p)) } : t,
      ),
    })),

  go: (paneId, path, select = null) => {
    const limit = get().historyLimit;
    get().updatePane(paneId, (p) => {
      if (p.path === path && !p.search) return { ...p, selectOnLoad: select };
      let history = [...p.history.slice(0, p.historyIndex + 1), path];
      if (history.length > limit) history = history.slice(history.length - limit);
      return { ...p, path, history, historyIndex: history.length - 1, filter: "", search: null, selectOnLoad: select };
    });
  },
  back: (paneId) => {
    const p = get().findPane(paneId);
    if (!p || p.historyIndex <= 0) return null;
    return get().goHistory(paneId, p.historyIndex - 1);
  },
  forward: (paneId) => {
    const p = get().findPane(paneId);
    if (!p || p.historyIndex >= p.history.length - 1) return null;
    return get().goHistory(paneId, p.historyIndex + 1);
  },
  goHistory: (paneId, index) => {
    const p = get().findPane(paneId);
    const target = p?.history[index];
    if (!p || target === undefined) return null;
    // Select the folder we came from when going back up.
    const from = p.path;
    get().updatePane(paneId, (x) => ({ ...x, path: target, historyIndex: index, filter: "", search: null, selectOnLoad: [from] }));
    return target;
  },

  addTab: (tab, index, activate = true) =>
    set((s) => {
      const tabs = [...s.tabs];
      tabs.splice(index ?? tabs.length, 0, tab);
      return { tabs, activeTabId: activate ? tab.id : s.activeTabId };
    }),
  closeTab: (tabId) => {
    const s = get();
    const idx = s.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0 || s.tabs.length <= 1) return null;
    const tab = s.tabs[idx]!;
    const tabs = s.tabs.filter((t) => t.id !== tabId);
    const activeTabId = s.activeTabId === tabId ? tabs[Math.min(idx, tabs.length - 1)]!.id : s.activeTabId;
    set({ tabs, activeTabId, closed: [tab, ...s.closed].slice(0, 20) });
    return tab;
  },
  reopenTab: () => {
    const [tab, ...rest] = get().closed;
    if (!tab) return null;
    const fresh: Tab = { ...tab, id: newId("t"), panes: tab.panes.map((p) => ({ ...p, id: newId("p"), search: null })) };
    set({ closed: rest });
    get().addTab(fresh);
    return fresh;
  },
  duplicateTab: (tabId) => {
    const s = get();
    const idx = s.tabs.findIndex((t) => t.id === tabId);
    const tab = s.tabs[idx];
    if (!tab) return null;
    const copy: Tab = { ...tab, id: newId("t"), panes: tab.panes.map((p) => ({ ...p, id: newId("p"), search: null, filter: "" })) };
    get().addTab(copy, idx + 1);
    return copy;
  },
  moveTab: (from, to) =>
    set((s) => {
      if (from === to || from < 0 || to < 0 || from >= s.tabs.length || to >= s.tabs.length) return s;
      const tabs = [...s.tabs];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t!);
      return { tabs };
    }),
  setActiveTab: (tabId) => set({ activeTabId: tabId }),
  cycleTab: (delta) => {
    const s = get();
    const idx = s.tabs.findIndex((t) => t.id === s.activeTabId);
    const next = s.tabs[(idx + delta + s.tabs.length) % s.tabs.length];
    if (next) set({ activeTabId: next.id });
  },
  closeOtherTabs: (tabId) => {
    const s = get();
    const closed = s.tabs.filter((t) => t.id !== tabId);
    set({ tabs: s.tabs.filter((t) => t.id === tabId), activeTabId: tabId, closed: [...closed, ...s.closed].slice(0, 20) });
    return closed;
  },

  toggleSplit: (tabId) => {
    const s = get();
    const id = tabId ?? s.activeTabId;
    const tab = s.tabs.find((t) => t.id === id);
    if (!tab) return null;
    if (tab.split) {
      // Keep the active pane as the remaining one.
      const keep = tab.panes[tab.active] ?? tab.panes[0]!;
      const removed = tab.panes.find((p) => p.id !== keep.id) ?? null;
      set({ tabs: replaceTab(s.tabs, id, (t) => ({ ...t, split: false, active: 0, panes: [keep] })) });
      return removed;
    }
    const first = tab.panes[0]!;
    const second = tab.panes[1] ?? { ...makePane(first.path, first.viewMode, first.sort) };
    set({ tabs: replaceTab(s.tabs, id, (t) => ({ ...t, split: true, active: 1, panes: [first, second] })) });
    return second;
  },
  setActivePane: (index) =>
    set((s) => ({ tabs: replaceTab(s.tabs, s.activeTabId, (t) => (t.split ? { ...t, active: index } : t)) })),
}));

/** Serializable session form of the tabs (no transient state). */
export interface SessionDoc {
  tabs: { panes: { path: string; viewMode: ViewMode; sort: SortSpec; history: string[]; historyIndex: number }[]; split: boolean; active: number }[];
  active: number;
}

export function toSession(tabs: Tab[], activeTabId: string): SessionDoc {
  return {
    tabs: tabs.map((t) => ({
      split: t.split,
      active: t.active,
      panes: t.panes.map((p) => {
        const start = Math.max(0, p.history.length - 30);
        return {
          path: p.path,
          viewMode: p.viewMode,
          sort: p.sort,
          history: p.history.slice(start),
          historyIndex: Math.max(0, p.historyIndex - start),
        };
      }),
    })),
    active: Math.max(0, tabs.findIndex((t) => t.id === activeTabId)),
  };
}

export function fromSession(doc: unknown, fallback: () => Tab): { tabs: Tab[]; active: number } {
  const d = doc as SessionDoc | null;
  if (!d || !Array.isArray(d.tabs) || d.tabs.length === 0) return { tabs: [fallback()], active: 0 };
  const tabs: Tab[] = [];
  for (const t of d.tabs.slice(0, 50)) {
    if (!t || !Array.isArray(t.panes) || t.panes.length === 0) continue;
    const panes = t.panes.slice(0, 2).map((p) => {
      const pane = makePane(String(p.path), p.viewMode ?? "grid", p.sort ?? { key: "name", dir: "asc" });
      if (Array.isArray(p.history) && p.history.length) {
        pane.history = p.history.map(String);
        pane.historyIndex = Math.min(Math.max(0, p.historyIndex | 0), pane.history.length - 1);
        pane.history[pane.historyIndex] = pane.path;
      }
      return pane;
    });
    tabs.push({ id: newId("t"), panes, split: !!t.split && panes.length === 2, active: t.split ? Math.min(t.active | 0, 1) : 0 });
  }
  if (!tabs.length) return { tabs: [fallback()], active: 0 };
  return { tabs, active: Math.min(d.active | 0, tabs.length - 1) };
}

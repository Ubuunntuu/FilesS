// Settings: typed schema, defaults, deep-merge loading, debounced persistence
// and live synchronization across windows.

import { create } from "zustand";
import { api } from "../lib/ipc";
import type { ShortcutMap } from "../lib/shortcuts";
import type { FolderPlacement, GroupBy, SortSpec } from "../lib/sort";

export type ViewMode = "grid" | "list" | "compact";
export type Theme = "system" | "light" | "dark";
export type Density = "compact" | "comfortable" | "spacious";

export interface SidebarItem {
  id: string;
  label: string;
  /** Absolute path, "trash:", "recent:", or an "xdg:<name>" token resolved at runtime. */
  path: string;
  icon?: string;
}

export interface SidebarSection {
  id: string;
  title: string;
  /** Built-in dynamic sections fill their own items. */
  kind: "places" | "bookmarks" | "devices" | "network" | "tags" | "custom";
  items: SidebarItem[];
}

export type ToolbarItemId =
  | "back"
  | "forward"
  | "up"
  | "refresh"
  | "location"
  | "search"
  | "newTab"
  | "split"
  | "viewMode"
  | "preview"
  | "terminal"
  | "settings"
  | "newFolder"
  | "home"
  | "hidden"
  | "operations"
  | "quickSettings"
  | "spacer";

export interface CustomAction {
  id: string;
  name: string;
  /** Exec-style template; %f first path, %F all paths, %d folder, %n name. */
  command: string;
  /** "any" | "files" | "folders" */
  appliesTo: "any" | "files" | "folders";
  /** Comma-separated extensions; empty = all. */
  extensions: string;
  terminal: boolean;
}

export interface Settings {
  version: number;
  appearance: {
    theme: Theme;
    accent: string;
    animations: boolean;
    reducedMotion: "system" | "on" | "off";
    transparency: boolean;
    opacity: number;
    density: Density;
    fontSize: number;
    gridIconSize: number;
    listIconSize: number;
  };
  general: {
    startupBehavior: "home" | "restore" | "custom";
    startupLocation: string;
    defaultViewMode: ViewMode;
    windowWidth: number;
    windowHeight: number;
    confirmTrash: boolean;
    confirmDelete: boolean;
  };
  navigation: {
    clickMode: "single" | "double";
    breadcrumbs: boolean;
    folderOpen: "same" | "newTab";
    middleClick: "newTab" | "newWindow";
    historyLimit: number;
    typeAhead: boolean;
    autoExpandOnHover: boolean;
  };
  files: {
    showHidden: boolean;
    showExtensions: boolean;
    defaultSort: SortSpec;
    folders: FolderPlacement;
    groupBy: GroupBy;
    showThumbnails: boolean;
    showFolderSizes: boolean;
    selectionCheckboxes: boolean;
    renameSelectsBaseName: boolean;
  };
  previews: {
    panelVisible: boolean;
    panelWidth: number;
    formats: { image: boolean; video: boolean; audio: boolean; pdf: boolean; text: boolean; code: boolean; document: boolean };
    maxTextKb: number;
    thumbnailQuality: "low" | "normal" | "high";
    videoThumbnails: boolean;
    pdfThumbnails: boolean;
    autoplayMedia: boolean;
  };
  performance: {
    thumbnailCacheMb: number;
    thumbnailConcurrency: number;
    virtualization: boolean;
    maxThumbnailSourceMb: number;
    folderSizeConcurrency: number;
  };
  sidebar: {
    visible: boolean;
    width: number;
    sections: SidebarSection[];
    hiddenSections: string[];
    collapsedSections: string[];
    networkLocations: SidebarItem[];
  };
  tabs: {
    restore: boolean;
    newTabLocation: "current" | "home" | "custom";
    customNewTabPath: string;
    placement: "top" | "bottom";
    startupTabs: string[];
    closeLastTabClosesWindow: boolean;
  };
  search: {
    recursiveDefault: boolean;
    caseSensitive: boolean;
    includeHidden: boolean;
    saveHistory: boolean;
    history: string[];
    maxResults: number;
  };
  advanced: {
    externalTerminal: string;
    shell: string;
    terminalSyncCwd: boolean;
    customActions: CustomAction[];
    hiddenMenuItems: string[];
    archiveFormat: "zip" | "tarGz" | "sevenZ" | "tar";
    archiveLevel: number;
    watcherEnabled: boolean;
    watcherDebounceMs: number;
    debugLogging: boolean;
    permissionWarnings: boolean;
  };
  toolbar: {
    items: ToolbarItemId[];
    iconSize: number;
    showLabels: boolean;
    density: Density;
  };
  view: {
    statusBar: boolean;
    terminal: boolean;
    terminalHeight: number;
  };
  shortcuts: ShortcutMap;
}

export const DEFAULT_TOOLBAR: ToolbarItemId[] = [
  "back",
  "forward",
  "up",
  "location",
  "search",
  "viewMode",
  "split",
  "preview",
  "terminal",
  "quickSettings",
  "operations",
  "settings",
];

export const ALL_TOOLBAR_ITEMS: { id: ToolbarItemId; label: string }[] = [
  { id: "back", label: "Back" },
  { id: "forward", label: "Forward" },
  { id: "up", label: "Parent folder" },
  { id: "home", label: "Home" },
  { id: "refresh", label: "Refresh" },
  { id: "location", label: "Location bar" },
  { id: "search", label: "Search" },
  { id: "newTab", label: "New tab" },
  { id: "newFolder", label: "New folder" },
  { id: "split", label: "Split view" },
  { id: "viewMode", label: "View mode" },
  { id: "hidden", label: "Hidden files" },
  { id: "preview", label: "Preview panel" },
  { id: "terminal", label: "Terminal" },
  { id: "quickSettings", label: "Quick settings" },
  { id: "operations", label: "File operations" },
  { id: "settings", label: "Settings" },
  { id: "spacer", label: "Flexible space" },
];

export const DEFAULT_SECTIONS: SidebarSection[] = [
  {
    id: "places",
    title: "Places",
    kind: "places",
    items: [
      { id: "home", label: "Home", path: "xdg:home", icon: "home" },
      { id: "desktop", label: "Desktop", path: "xdg:desktop", icon: "desktop" },
      { id: "downloads", label: "Downloads", path: "xdg:downloads", icon: "downloads" },
      { id: "documents", label: "Documents", path: "xdg:documents", icon: "documents" },
      { id: "pictures", label: "Pictures", path: "xdg:pictures", icon: "pictures" },
      { id: "videos", label: "Videos", path: "xdg:videos", icon: "videos" },
      { id: "music", label: "Music", path: "xdg:music", icon: "music" },
      { id: "recent", label: "Recent", path: "recent:", icon: "recent" },
      { id: "trash", label: "Trash", path: "trash:", icon: "trash" },
    ],
  },
  { id: "bookmarks", title: "Bookmarks", kind: "bookmarks", items: [] },
  { id: "devices", title: "Devices", kind: "devices", items: [] },
  { id: "network", title: "Network", kind: "network", items: [] },
  { id: "tags", title: "Tags", kind: "tags", items: [] },
];

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  appearance: {
    theme: "system",
    accent: "#5b6cff",
    animations: true,
    reducedMotion: "system",
    transparency: false,
    opacity: 0.92,
    density: "comfortable",
    fontSize: 13,
    gridIconSize: 72,
    listIconSize: 20,
  },
  general: {
    startupBehavior: "restore",
    startupLocation: "~",
    defaultViewMode: "grid",
    windowWidth: 1200,
    windowHeight: 760,
    confirmTrash: false,
    confirmDelete: true,
  },
  navigation: {
    clickMode: "double",
    breadcrumbs: true,
    folderOpen: "same",
    middleClick: "newTab",
    historyLimit: 100,
    typeAhead: true,
    autoExpandOnHover: true,
  },
  files: {
    showHidden: false,
    showExtensions: true,
    defaultSort: { key: "name", dir: "asc" },
    folders: "first",
    groupBy: "none",
    showThumbnails: true,
    showFolderSizes: false,
    selectionCheckboxes: false,
    renameSelectsBaseName: true,
  },
  previews: {
    panelVisible: false,
    panelWidth: 320,
    formats: { image: true, video: true, audio: true, pdf: true, text: true, code: true, document: true },
    maxTextKb: 512,
    thumbnailQuality: "normal",
    videoThumbnails: true,
    pdfThumbnails: true,
    autoplayMedia: false,
  },
  performance: {
    thumbnailCacheMb: 512,
    thumbnailConcurrency: 3,
    virtualization: true,
    maxThumbnailSourceMb: 64,
    folderSizeConcurrency: 2,
  },
  sidebar: {
    visible: true,
    width: 232,
    sections: DEFAULT_SECTIONS,
    hiddenSections: [],
    collapsedSections: [],
    networkLocations: [],
  },
  tabs: {
    restore: true,
    newTabLocation: "current",
    customNewTabPath: "~",
    placement: "top",
    startupTabs: [],
    closeLastTabClosesWindow: false,
  },
  search: {
    recursiveDefault: true,
    caseSensitive: false,
    includeHidden: false,
    saveHistory: true,
    history: [],
    maxResults: 5000,
  },
  advanced: {
    externalTerminal: "",
    shell: "",
    terminalSyncCwd: true,
    customActions: [],
    hiddenMenuItems: [],
    archiveFormat: "zip",
    archiveLevel: 6,
    watcherEnabled: true,
    watcherDebounceMs: 200,
    debugLogging: false,
    permissionWarnings: true,
  },
  toolbar: {
    items: DEFAULT_TOOLBAR,
    iconSize: 18,
    showLabels: false,
    density: "comfortable",
  },
  view: {
    statusBar: true,
    terminal: false,
    terminalHeight: 240,
  },
  shortcuts: {},
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Merge saved values over defaults, ignoring unknown keys and wrong types. */
export function mergeSettings<T>(defaults: T, saved: unknown): T {
  if (!isObj(saved) || !isObj(defaults)) return defaults;
  const out: Obj = { ...defaults };
  for (const [k, dv] of Object.entries(defaults)) {
    const sv = saved[k];
    if (sv === undefined) continue;
    if (k === "shortcuts" && isObj(sv)) out[k] = sv;
    else if (isObj(dv)) out[k] = mergeSettings(dv, sv);
    else if (Array.isArray(dv)) out[k] = Array.isArray(sv) ? sv : dv;
    else if (typeof sv === typeof dv) out[k] = sv;
  }
  return out as T;
}

/** Clamp values to safe ranges so a hand-edited file cannot break the UI. */
export function sanitizeSettings(s: Settings): Settings {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  s.appearance.fontSize = clamp(s.appearance.fontSize, 10, 20);
  s.appearance.gridIconSize = clamp(s.appearance.gridIconSize, 40, 256);
  s.appearance.listIconSize = clamp(s.appearance.listIconSize, 14, 40);
  s.appearance.opacity = clamp(s.appearance.opacity, 0.6, 1);
  if (!/^#[0-9a-fA-F]{6}$/.test(s.appearance.accent)) s.appearance.accent = DEFAULT_SETTINGS.appearance.accent;
  s.sidebar.width = clamp(s.sidebar.width, 160, 480);
  s.previews.panelWidth = clamp(s.previews.panelWidth, 220, 900);
  s.previews.maxTextKb = clamp(s.previews.maxTextKb, 4, 16384);
  s.view.terminalHeight = clamp(s.view.terminalHeight, 100, 1200);
  s.performance.thumbnailConcurrency = clamp(s.performance.thumbnailConcurrency, 1, 8);
  s.performance.thumbnailCacheMb = clamp(s.performance.thumbnailCacheMb, 16, 16384);
  s.performance.maxThumbnailSourceMb = clamp(s.performance.maxThumbnailSourceMb, 1, 1024);
  s.performance.folderSizeConcurrency = clamp(s.performance.folderSizeConcurrency, 1, 6);
  s.advanced.watcherDebounceMs = clamp(s.advanced.watcherDebounceMs, 50, 5000);
  s.advanced.archiveLevel = clamp(s.advanced.archiveLevel, 0, 9);
  s.navigation.historyLimit = clamp(s.navigation.historyLimit, 10, 1000);
  s.search.maxResults = clamp(s.search.maxResults, 100, 100000);
  s.search.history = s.search.history.slice(0, 50);
  s.toolbar.iconSize = clamp(s.toolbar.iconSize, 14, 28);
  if (!s.toolbar.items.length) s.toolbar.items = DEFAULT_TOOLBAR;
  for (const def of DEFAULT_SECTIONS) {
    if (def.kind !== "custom" && !s.sidebar.sections.some((x) => x.id === def.id)) s.sidebar.sections.push(def);
  }
  return s;
}

interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  load: () => Promise<void>;
  update: (fn: (draft: Settings) => void) => void;
  replace: (s: Settings, persist?: boolean) => void;
  reset: (section?: keyof Settings) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function cloneSettings(s: Settings): Settings {
  return structuredClone(s);
}

export const useSettings = create<SettingsStore>((set, get) => ({
  settings: cloneSettings(DEFAULT_SETTINGS),
  loaded: false,
  load: async () => {
    let saved: unknown = null;
    try {
      saved = await api.loadDoc("settings");
    } catch {
      saved = null;
    }
    const merged = sanitizeSettings(mergeSettings(cloneSettings(DEFAULT_SETTINGS), saved));
    set({ settings: merged, loaded: true });
  },
  update: (fn) => {
    const next = cloneSettings(get().settings);
    fn(next);
    get().replace(sanitizeSettings(next));
  },
  replace: (s, persist = true) => {
    set({ settings: s });
    if (!persist) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api.saveDoc("settings", get().settings, true).catch((e) => console.error("saving settings failed", e));
    }, 300);
  },
  reset: (section) => {
    if (!section) {
      get().replace(cloneSettings(DEFAULT_SETTINGS));
      return;
    }
    get().update((d) => {
      (d as unknown as Obj)[section] = structuredClone(DEFAULT_SETTINGS[section]);
    });
  },
}));

/** Selector helper that avoids re-rendering on unrelated changes. */
export const useSetting = <T>(sel: (s: Settings) => T) => useSettings((st) => sel(st.settings));

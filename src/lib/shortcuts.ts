// Keyboard shortcut registry: defaults, normalization and matching.

export type ActionId =
  | "copy"
  | "cut"
  | "paste"
  | "undo"
  | "redo"
  | "selectAll"
  | "invertSelection"
  | "focusLocation"
  | "search"
  | "newTab"
  | "closeTab"
  | "reopenTab"
  | "nextTab"
  | "prevTab"
  | "newWindow"
  | "newFolder"
  | "newFile"
  | "rename"
  | "trash"
  | "deletePermanently"
  | "back"
  | "forward"
  | "up"
  | "home"
  | "refresh"
  | "toggleHidden"
  | "toggleSplit"
  | "togglePreview"
  | "toggleSidebar"
  | "toggleTerminal"
  | "toggleStatusBar"
  | "fullscreen"
  | "properties"
  | "copyPath"
  | "viewGrid"
  | "viewList"
  | "viewCompact"
  | "zoomIn"
  | "zoomOut"
  | "settings"
  | "switchPane"
  | "quickPreview";

export interface ActionInfo {
  id: ActionId;
  label: string;
  category: "Files" | "Navigation" | "View" | "Tabs & Windows" | "Edit";
  defaults: string[];
}

export const ACTIONS: ActionInfo[] = [
  { id: "copy", label: "Copy", category: "Edit", defaults: ["Ctrl+C"] },
  { id: "cut", label: "Cut", category: "Edit", defaults: ["Ctrl+X"] },
  { id: "paste", label: "Paste", category: "Edit", defaults: ["Ctrl+V"] },
  { id: "undo", label: "Undo", category: "Edit", defaults: ["Ctrl+Z"] },
  { id: "redo", label: "Redo", category: "Edit", defaults: ["Ctrl+Shift+Z", "Ctrl+Y"] },
  { id: "selectAll", label: "Select all", category: "Edit", defaults: ["Ctrl+A"] },
  { id: "invertSelection", label: "Invert selection", category: "Edit", defaults: ["Ctrl+Shift+A"] },
  { id: "copyPath", label: "Copy location", category: "Edit", defaults: ["Ctrl+Shift+C"] },
  { id: "newFolder", label: "New folder", category: "Files", defaults: ["Ctrl+Shift+N"] },
  { id: "newFile", label: "New file", category: "Files", defaults: ["Ctrl+Alt+N"] },
  { id: "rename", label: "Rename", category: "Files", defaults: ["F2"] },
  { id: "trash", label: "Move to trash", category: "Files", defaults: ["Delete"] },
  { id: "deletePermanently", label: "Delete permanently", category: "Files", defaults: ["Shift+Delete"] },
  { id: "properties", label: "Properties", category: "Files", defaults: ["Alt+Enter"] },
  { id: "quickPreview", label: "Toggle preview of selection", category: "Files", defaults: ["Space"] },
  { id: "back", label: "Back", category: "Navigation", defaults: ["Alt+Left", "Backspace"] },
  { id: "forward", label: "Forward", category: "Navigation", defaults: ["Alt+Right"] },
  { id: "up", label: "Parent folder", category: "Navigation", defaults: ["Alt+Up"] },
  { id: "home", label: "Home folder", category: "Navigation", defaults: ["Alt+Home"] },
  { id: "refresh", label: "Refresh", category: "Navigation", defaults: ["F5", "Ctrl+R"] },
  { id: "focusLocation", label: "Edit location", category: "Navigation", defaults: ["Ctrl+L"] },
  { id: "search", label: "Search", category: "Navigation", defaults: ["Ctrl+F"] },
  { id: "switchPane", label: "Switch split pane", category: "Navigation", defaults: ["Tab"] },
  { id: "newTab", label: "New tab", category: "Tabs & Windows", defaults: ["Ctrl+T"] },
  { id: "closeTab", label: "Close tab", category: "Tabs & Windows", defaults: ["Ctrl+W"] },
  { id: "reopenTab", label: "Reopen closed tab", category: "Tabs & Windows", defaults: ["Ctrl+Shift+T"] },
  { id: "nextTab", label: "Next tab", category: "Tabs & Windows", defaults: ["Ctrl+Tab", "Ctrl+PageDown"] },
  { id: "prevTab", label: "Previous tab", category: "Tabs & Windows", defaults: ["Ctrl+Shift+Tab", "Ctrl+PageUp"] },
  { id: "newWindow", label: "New window", category: "Tabs & Windows", defaults: ["Ctrl+N"] },
  { id: "toggleHidden", label: "Show hidden files", category: "View", defaults: ["Ctrl+H"] },
  { id: "toggleSplit", label: "Split view", category: "View", defaults: ["F3"] },
  { id: "togglePreview", label: "Preview panel", category: "View", defaults: ["F11"] },
  { id: "toggleSidebar", label: "Sidebar", category: "View", defaults: ["F9"] },
  { id: "toggleTerminal", label: "Terminal", category: "View", defaults: ["F4"] },
  { id: "toggleStatusBar", label: "Status bar", category: "View", defaults: [] },
  { id: "fullscreen", label: "Fullscreen", category: "View", defaults: ["Ctrl+Shift+F"] },
  { id: "viewGrid", label: "Grid view", category: "View", defaults: ["Ctrl+1"] },
  { id: "viewList", label: "List view", category: "View", defaults: ["Ctrl+2"] },
  { id: "viewCompact", label: "Compact view", category: "View", defaults: ["Ctrl+3"] },
  { id: "zoomIn", label: "Larger icons", category: "View", defaults: ["Ctrl+=", "Ctrl++"] },
  { id: "zoomOut", label: "Smaller icons", category: "View", defaults: ["Ctrl+-"] },
  { id: "settings", label: "Settings", category: "View", defaults: ["Ctrl+,"] },
];

export type ShortcutMap = Partial<Record<ActionId, string[]>>;

const KEY_ALIASES: Record<string, string> = {
  " ": "Space",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  Esc: "Escape",
  Return: "Enter",
  Del: "Delete",
};

/** Turn a keyboard event into a canonical combo string like "Ctrl+Shift+Z". */
export function comboFromEvent(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): string | null {
  let key = e.key;
  if (["Control", "Shift", "Alt", "Meta", "AltGraph", "Dead", "Unidentified"].includes(key)) return null;
  key = KEY_ALIASES[key] ?? key;
  if (key.length === 1) key = key.toUpperCase();
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // Shift is implied by symbols such as "+"; keep it only for letters, named keys and Tab.
  if (e.shiftKey && (key.length > 1 || /[A-Z0-9]/.test(key))) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

export function normalizeCombo(combo: string): string {
  const parts = combo.split("+").map((p) => p.trim());
  // "Ctrl++" splits into ["Ctrl", "", ""]: the key is "+".
  let key = parts.pop() ?? "";
  if (key === "" && combo.endsWith("+")) {
    key = "+";
    while (parts.length && parts[parts.length - 1] === "") parts.pop();
  }
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  key = KEY_ALIASES[key] ?? key;
  if (key.length === 1) key = key.toUpperCase();
  const out: string[] = [];
  if (mods.has("ctrl") || mods.has("control")) out.push("Ctrl");
  if (mods.has("alt")) out.push("Alt");
  if (mods.has("shift")) out.push("Shift");
  if (mods.has("meta") || mods.has("super")) out.push("Meta");
  out.push(key);
  return out.join("+");
}

export function effectiveShortcuts(custom: ShortcutMap): Record<ActionId, string[]> {
  const out = {} as Record<ActionId, string[]>;
  for (const a of ACTIONS) out[a.id] = (custom[a.id] ?? a.defaults).map(normalizeCombo);
  return out;
}

/** Build a combo→action lookup; later duplicates do not override earlier ones. */
export function buildLookup(map: Record<ActionId, string[]>): Map<string, ActionId> {
  const m = new Map<string, ActionId>();
  for (const a of ACTIONS) for (const c of map[a.id]) if (!m.has(c)) m.set(c, a.id);
  return m;
}

export function findConflicts(map: Record<ActionId, string[]>): [string, ActionId[]][] {
  const by = new Map<string, ActionId[]>();
  for (const a of ACTIONS) for (const c of map[a.id]) by.set(c, [...(by.get(c) ?? []), a.id]);
  return [...by.entries()].filter(([, ids]) => ids.length > 1);
}

/** Actions that must not fire while typing in a text field. */
export const TEXT_SAFE: ReadonlySet<ActionId> = new Set<ActionId>([
  "newTab",
  "closeTab",
  "reopenTab",
  "nextTab",
  "prevTab",
  "newWindow",
  "focusLocation",
  "search",
  "fullscreen",
  "settings",
  "toggleSplit",
  "togglePreview",
  "toggleSidebar",
  "toggleTerminal",
  "refresh",
]);

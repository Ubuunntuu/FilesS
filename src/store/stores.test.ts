import { beforeEach, describe, expect, it } from "vitest";
import { computeClickSelection, moveFocus } from "./dirs";
import { DEFAULT_SETTINGS, cloneSettings, mergeSettings, sanitizeSettings, useSettings } from "./settings";
import { fromSession, makeTab, toSession, useTabs } from "./tabs";

const sort = { key: "name", dir: "asc" } as const;

describe("selection logic", () => {
  const ordered = ["a", "b", "c", "d", "e"];
  const empty = { paths: new Set<string>(), anchor: null, focus: null };
  it("click, ctrl-click and shift-click", () => {
    const s1 = computeClickSelection(empty, ordered, "b", { ctrl: false, shift: false });
    expect([...s1.paths]).toEqual(["b"]);
    const s2 = computeClickSelection(s1, ordered, "d", { ctrl: false, shift: true });
    expect([...s2.paths]).toEqual(["b", "c", "d"]);
    const s3 = computeClickSelection(s2, ordered, "c", { ctrl: true, shift: false });
    expect([...s3.paths].sort()).toEqual(["b", "d"]);
    const s4 = computeClickSelection({ ...s3, anchor: "a" }, ordered, "b", { ctrl: true, shift: true });
    expect([...s4.paths].sort()).toEqual(["a", "b", "d"]);
  });
  it("keyboard focus movement in grids", () => {
    expect(moveFocus(0, 10, 4, "Right")).toBe(1);
    expect(moveFocus(1, 10, 4, "Down")).toBe(5);
    expect(moveFocus(8, 10, 4, "Down")).toBe(9);
    expect(moveFocus(2, 10, 4, "Up")).toBe(0);
    expect(moveFocus(5, 10, 1, "End")).toBe(9);
    expect(moveFocus(-1, 10, 1, "Down")).toBe(0);
    expect(moveFocus(0, 0, 1, "Down")).toBe(-1);
  });
});

describe("settings", () => {
  it("merges saved values over defaults and ignores junk", () => {
    const merged = mergeSettings(cloneSettings(DEFAULT_SETTINGS), {
      appearance: { theme: "dark", fontSize: "huge", bogus: 1 },
      files: { showHidden: true },
      shortcuts: { copy: ["Ctrl+K"] },
    });
    expect(merged.appearance.theme).toBe("dark");
    expect(merged.appearance.fontSize).toBe(DEFAULT_SETTINGS.appearance.fontSize);
    expect((merged.appearance as unknown as Record<string, unknown>).bogus).toBeUndefined();
    expect(merged.files.showHidden).toBe(true);
    expect(merged.shortcuts.copy).toEqual(["Ctrl+K"]);
  });
  it("clamps unsafe values", () => {
    const s = cloneSettings(DEFAULT_SETTINGS);
    s.appearance.fontSize = 400;
    s.appearance.accent = "javascript:alert(1)";
    s.advanced.watcherDebounceMs = 1;
    s.toolbar.items = [];
    s.sidebar.sections = [];
    const out = sanitizeSettings(s);
    expect(out.appearance.fontSize).toBe(20);
    expect(out.appearance.accent).toBe(DEFAULT_SETTINGS.appearance.accent);
    expect(out.advanced.watcherDebounceMs).toBe(50);
    expect(out.toolbar.items.length).toBeGreaterThan(0);
    expect(out.sidebar.sections.map((x) => x.id)).toContain("places");
  });
  it("persists through the backend and resets sections", async () => {
    const { docs, resetFs } = await import("../test/fakeBackend");
    resetFs();
    useSettings.getState().update((d) => void (d.toolbar.items = ["back", "settings"]));
    await new Promise((r) => setTimeout(r, 350));
    const saved = (await import("../test/fakeBackend")).docs.settings as typeof DEFAULT_SETTINGS;
    expect(saved?.toolbar.items ?? docs.settings).toEqual(["back", "settings"]);
    useSettings.getState().reset("toolbar");
    expect(useSettings.getState().settings.toolbar.items).toEqual(DEFAULT_SETTINGS.toolbar.items);
    await useSettings.getState().load();
    expect(useSettings.getState().loaded).toBe(true);
  });
});

describe("tabs and history", () => {
  beforeEach(() => {
    useTabs.getState().init([makeTab("/a", "grid", sort)], 0);
    useTabs.setState({ closed: [], historyLimit: 100 });
  });

  it("navigates with back and forward", () => {
    const t = useTabs.getState();
    const id = t.activePane().id;
    t.go(id, "/a/b");
    t.go(id, "/a/b/c");
    expect(useTabs.getState().activePane().path).toBe("/a/b/c");
    expect(t.back(id)).toBe("/a/b");
    expect(t.back(id)).toBe("/a");
    expect(t.back(id)).toBeNull();
    expect(t.forward(id)).toBe("/a/b");
    // Navigating after going back drops the forward history.
    t.go(id, "/x");
    expect(t.forward(id)).toBeNull();
    expect(useTabs.getState().activePane().history).toEqual(["/a", "/a/b", "/x"]);
  });

  it("caps history length", () => {
    useTabs.setState({ historyLimit: 3 });
    const t = useTabs.getState();
    const id = t.activePane().id;
    for (const p of ["/1", "/2", "/3", "/4"]) t.go(id, p);
    expect(useTabs.getState().activePane().history).toEqual(["/2", "/3", "/4"]);
  });

  it("opens, duplicates, reorders, closes and reopens tabs", () => {
    const t = useTabs.getState();
    t.addTab(makeTab("/b", "list", sort));
    t.addTab(makeTab("/c", "list", sort));
    expect(useTabs.getState().tabs).toHaveLength(3);
    expect(useTabs.getState().activePane().path).toBe("/c");
    t.moveTab(2, 0);
    expect(useTabs.getState().tabs[0]!.panes[0]!.path).toBe("/c");
    const dup = t.duplicateTab(useTabs.getState().tabs[0]!.id)!;
    expect(dup.panes[0]!.path).toBe("/c");
    expect(dup.panes[0]!.id).not.toBe(useTabs.getState().tabs[0]!.panes[0]!.id);
    const closed = t.closeTab(dup.id)!;
    expect(closed.id).toBe(dup.id);
    expect(useTabs.getState().tabs).toHaveLength(3);
    const re = t.reopenTab()!;
    expect(re.panes[0]!.path).toBe("/c");
    t.cycleTab(1);
    // The last tab is never closed.
    for (const tab of [...useTabs.getState().tabs]) t.closeTab(tab.id);
    expect(useTabs.getState().tabs).toHaveLength(1);
  });

  it("splits with independent panes", () => {
    const t = useTabs.getState();
    const second = t.toggleSplit()!;
    const tab = useTabs.getState().activeTab();
    expect(tab.split).toBe(true);
    expect(tab.panes).toHaveLength(2);
    expect(tab.active).toBe(1);
    t.go(second.id, "/elsewhere");
    t.updatePane(second.id, (p) => ({ ...p, viewMode: "list", sort: { key: "size", dir: "desc" } }));
    const [a, b] = useTabs.getState().activeTab().panes;
    expect(a!.path).toBe("/a");
    expect(b!.path).toBe("/elsewhere");
    expect(a!.viewMode).toBe("grid");
    expect(b!.sort.key).toBe("size");
    expect(a!.history).toEqual(["/a"]);
    t.setActivePane(0);
    expect(useTabs.getState().activePane().id).toBe(a!.id);
    const removed = t.toggleSplit()!;
    expect(removed.id).toBe(b!.id);
    expect(useTabs.getState().activeTab().panes).toHaveLength(1);
  });

  it("round-trips sessions and survives garbage", () => {
    const t = useTabs.getState();
    t.addTab(makeTab("/b", "list", sort));
    t.toggleSplit();
    const doc = toSession(useTabs.getState().tabs, useTabs.getState().activeTabId);
    const back = fromSession(JSON.parse(JSON.stringify(doc)), () => makeTab("/fallback", "grid", sort));
    expect(back.tabs.map((x) => x.panes.map((p) => p.path))).toEqual([["/a"], ["/b", "/b"]]);
    expect(back.tabs[1]!.split).toBe(true);
    expect(back.active).toBe(1);
    expect(fromSession("nonsense", () => makeTab("/fallback", "grid", sort)).tabs[0]!.panes[0]!.path).toBe("/fallback");
    expect(fromSession({ tabs: [{ panes: [] }] }, () => makeTab("/f", "grid", sort)).tabs[0]!.panes[0]!.path).toBe("/f");
  });
});

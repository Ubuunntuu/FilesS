import { describe, expect, it } from "vitest";
import { applyRules, defaultRules, previewRenames } from "./batchRename";
import { formatBytes, permissionString } from "./format";
import { basename, breadcrumbs, crumbsToHide, dirname, expandHome, isWithin, join, splitExt, uniqueName } from "./paths";
import { buildLookup, comboFromEvent, effectiveShortcuts, findConflicts, normalizeCombo } from "./shortcuts";
import { filterEntries, groupEntries, sortEntries } from "./sort";
import type { FileEntry } from "./types";

const e = (name: string, o: Partial<FileEntry> = {}): FileEntry => ({
  name,
  path: `/d/${name}`,
  isDir: false,
  isSymlink: false,
  brokenLink: false,
  size: 0,
  modified: 0,
  created: null,
  accessed: null,
  mode: 0o644,
  hidden: name.startsWith("."),
  mime: "text/plain",
  kind: "text",
  uid: 0,
  gid: 0,
  ...o,
});

describe("paths", () => {
  it("folds middle breadcrumbs only when they do not fit", () => {
    const w = [30, 80, 80, 80, 100];
    expect(crumbsToHide(w, 400, 40)).toBe(0);
    // 370 + 40 ellipsis: hide 80 -> 330 > 300, hide another -> 250 fits.
    expect(crumbsToHide(w, 300, 40)).toBe(2);
    expect(crumbsToHide(w, 100, 40)).toBe(3);
    expect(crumbsToHide([30, 500], 100, 40)).toBe(0);
  });

  it("splits and joins", () => {
    expect(basename("/a/b/c.txt")).toBe("c.txt");
    expect(dirname("/a/b/c.txt")).toBe("/a/b");
    expect(dirname("/a")).toBe("/");
    expect(join("/", "x")).toBe("/x");
    expect(join("/a", "x")).toBe("/a/x");
    expect(isWithin("/a/b", "/a")).toBe(true);
    expect(isWithin("/ab", "/a")).toBe(false);
    expect(expandHome("~/x", "/home/u")).toBe("/home/u/x");
  });
  it("splits extensions like the backend", () => {
    expect(splitExt("a.tar.gz")).toEqual(["a", ".tar.gz"]);
    expect(splitExt(".bashrc")).toEqual([".bashrc", ""]);
    expect(splitExt("dir.d", true)).toEqual(["dir.d", ""]);
  });
  it("builds breadcrumbs relative to home", () => {
    expect(breadcrumbs("/home/u/Docs/x", "/home/u").map((c) => c.label)).toEqual(["Home", "Docs", "x"]);
    expect(breadcrumbs("/etc/x", "/home/u").map((c) => c.path)).toEqual(["/", "/etc", "/etc/x"]);
  });
  it("finds unique names", () => {
    expect(uniqueName("New Folder", new Set(["New Folder", "New Folder 2"]))).toBe("New Folder 3");
    expect(uniqueName("a", new Set(), ".txt")).toBe("a.txt");
  });
});

describe("format", () => {
  it("formats bytes and permissions", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1500)).toBe("1.5 KB");
    expect(formatBytes(2_500_000_000)).toBe("2.5 GB");
    expect(permissionString(0o755, true)).toBe("drwxr-xr-x");
    expect(permissionString(0o640, false)).toBe("-rw-r-----");
  });
});

describe("sorting, filtering and grouping", () => {
  const list = [e("b10.txt", { size: 5 }), e("b2.txt", { size: 50 }), e("A", { isDir: true, kind: "folder" }), e(".hidden")];
  it("sorts naturally with folders first", () => {
    expect(sortEntries(list, { key: "name", dir: "asc" }).map((x) => x.name)).toEqual(["A", ".hidden", "b2.txt", "b10.txt"]);
    expect(sortEntries(list, { key: "size", dir: "desc" }, "mixed")[0]!.name).toBe("b2.txt");
    expect(sortEntries(list, { key: "name", dir: "asc" }, "last").at(-1)!.name).toBe("A");
  });
  it("filters hidden, text, labels and tags", () => {
    const meta = { "/d/b2.txt": { label: "red", tags: ["work"] } };
    expect(filterEntries(list, { showHidden: false, text: "", label: null, tag: null, meta }).length).toBe(3);
    expect(filterEntries(list, { showHidden: true, text: "B1", label: null, tag: null, meta }).map((x) => x.name)).toEqual(["b10.txt"]);
    expect(filterEntries(list, { showHidden: true, text: "", label: "red", tag: null, meta }).map((x) => x.name)).toEqual(["b2.txt"]);
    expect(filterEntries(list, { showHidden: true, text: "", label: null, tag: "work", meta }).length).toBe(1);
  });
  it("groups by type in a stable order", () => {
    const g = groupEntries(list, "type");
    expect(g[0]!.label).toBe("Folders");
    expect(groupEntries(list, "none")).toHaveLength(1);
    const now = Date.now();
    const byDate = groupEntries([e("x", { modified: now }), e("y", { modified: 0 })], "modified", {}, now);
    expect(byDate.map((x) => x.label)).toEqual(["Today", "Older"]);
  });
});

describe("shortcuts", () => {
  it("normalizes combos", () => {
    expect(normalizeCombo("shift+ctrl+z")).toBe("Ctrl+Shift+Z");
    expect(normalizeCombo("Ctrl++")).toBe("Ctrl++");
    expect(normalizeCombo("alt+ArrowLeft")).toBe("Alt+Left");
  });
  it("maps events to combos", () => {
    expect(comboFromEvent({ key: "z", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false })).toBe("Ctrl+Shift+Z");
    expect(comboFromEvent({ key: "Delete", ctrlKey: false, shiftKey: true, altKey: false, metaKey: false })).toBe("Shift+Delete");
    expect(comboFromEvent({ key: "+", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false })).toBe("Ctrl++");
    expect(comboFromEvent({ key: "Control", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })).toBeNull();
  });
  it("has every required default and supports overrides", () => {
    const m = effectiveShortcuts({});
    const lookup = buildLookup(m);
    const required: [string, string][] = [
      ["Ctrl+C", "copy"],
      ["Ctrl+X", "cut"],
      ["Ctrl+V", "paste"],
      ["Ctrl+Z", "undo"],
      ["Ctrl+Shift+Z", "redo"],
      ["Ctrl+A", "selectAll"],
      ["Ctrl+L", "focusLocation"],
      ["Ctrl+F", "search"],
      ["Ctrl+T", "newTab"],
      ["Ctrl+W", "closeTab"],
      ["Ctrl+Shift+N", "newFolder"],
      ["F2", "rename"],
      ["Delete", "trash"],
      ["Alt+Left", "back"],
      ["Alt+Right", "forward"],
      ["Alt+Up", "up"],
      ["F5", "refresh"],
      ["Ctrl+H", "toggleHidden"],
    ];
    for (const [combo, action] of required) expect(lookup.get(combo), combo).toBe(action);
    expect(findConflicts(m)).toEqual([]);
    const custom = buildLookup(effectiveShortcuts({ copy: ["Ctrl+K"] }));
    expect(custom.get("Ctrl+K")).toBe("copy");
    expect(custom.get("Ctrl+C")).toBeUndefined();
    expect(findConflicts(effectiveShortcuts({ copy: ["Ctrl+V"] }))).toHaveLength(1);
  });
});

describe("batch rename", () => {
  it("applies rules", () => {
    expect(applyRules("photo.JPG", false, 0, { ...defaultRules, prefix: "x_" })).toBe("x_photo.JPG");
    expect(applyRules("IMG_001.jpg", false, 2, { ...defaultRules, numbering: true, numberPattern: "Trip {n}", start: 1, padding: 3 })).toBe("Trip 003.jpg");
    expect(applyRules("a-b.txt", false, 0, { ...defaultRules, find: "(\\w)-(\\w)", replace: "$2-$1", useRegex: true })).toBe("b-a.txt");
    expect(applyRules("hello world.md", false, 0, { ...defaultRules, caseMode: "title" })).toBe("Hello World.md");
    expect(applyRules("A.TXT", false, 0, { ...defaultRules, caseMode: "lower" })).toBe("a.txt");
  });
  it("flags collisions and invalid names", () => {
    const items = [
      { path: "/d/a.txt", name: "a.txt", isDir: false },
      { path: "/d/b.txt", name: "b.txt", isDir: false },
    ];
    const dup = previewRenames(items, { ...defaultRules, find: ".*", replace: "same", useRegex: true }, new Set(["a.txt", "b.txt"]));
    expect(dup.every((p) => p.error === "Duplicate name")).toBe(true);
    const exists = previewRenames(items.slice(0, 1), { ...defaultRules, find: "a", replace: "c" }, new Set(["a.txt", "c.txt"]));
    expect(exists[0]!.error).toBe("Already exists");
    const slash = previewRenames(items.slice(0, 1), { ...defaultRules, prefix: "x/" }, new Set());
    expect(slash[0]!.error).toContain("/");
    const badRe = previewRenames(items, { ...defaultRules, find: "(", useRegex: true }, new Set());
    expect(badRe[0]!.error).toContain("regular expression");
    // Swapping names within the selection is allowed.
    const swap = previewRenames(items, { ...defaultRules, find: "^(a|b)", replace: "$1", useRegex: true }, new Set(["a.txt", "b.txt"]));
    expect(swap.every((p) => !p.error)).toBe(true);
  });
});

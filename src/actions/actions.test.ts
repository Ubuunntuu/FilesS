import { beforeEach, describe, expect, it } from "vitest";
import { calls, resetFs } from "../test/fakeBackend";
import { useDirs, useSelection } from "../store/dirs";
import { useEnv } from "../store/env";
import { DEFAULT_SETTINGS, cloneSettings, useSettings } from "../store/settings";
import { makeTab, useTabs } from "../store/tabs";
import { useUi } from "../store/ui";
import { runAction } from "./dispatch";
import { copySelection, paste, selectedPaths } from "./files";
import { buildMenu, customActionsFor, tidy, SEP } from "./menus";
import { activePaneId, goBack, goForward, goUp, loadPane, navigate } from "./nav";
import { visibleNow } from "./view";

const sort = { key: "name", dir: "asc" } as const;

async function setup() {
  resetFs({
    "/home/u/Docs": "dir",
    "/home/u/Docs/report.txt": 10,
    "/home/u/Docs/data.zip": 200,
    "/home/u/.secret": 1,
    "/home/u/a.txt": 5,
    "/home/u/b.png": 7,
  });
  useSettings.setState({ settings: cloneSettings(DEFAULT_SETTINGS), loaded: true });
  useEnv.getState().setEnv({ home: "/home/u" });
  useUi.setState({ dialogs: [], clipboard: null, menu: null, toasts: [] });
  const tab = makeTab("/home/u", "grid", sort);
  useTabs.getState().init([tab], 0);
  await loadPane(tab.panes[0]!.id);
  return tab.panes[0]!.id;
}

describe("navigation actions", () => {
  beforeEach(async () => {
    await setup();
  });

  it("browses real directory listings", () => {
    const names = visibleNow(activePaneId()).map((e) => e.name);
    expect(names).toEqual(["Docs", "a.txt", "b.png"]);
  });

  it("navigates, goes up with the previous folder selected, and uses history", async () => {
    const id = activePaneId();
    await navigate(id, "/home/u/Docs");
    expect(visibleNow(id).map((e) => e.name)).toEqual(["data.zip", "report.txt"]);
    await goUp(id);
    expect(useTabs.getState().activePane().path).toBe("/home/u");
    expect([...useSelection.getState().get(id).paths]).toEqual(["/home/u/Docs"]);
    await goBack(id);
    expect(useTabs.getState().activePane().path).toBe("/home/u/Docs");
    await goForward(id);
    expect(useTabs.getState().activePane().path).toBe("/home/u");
  });

  it("opening a file path selects it in its folder", async () => {
    const id = activePaneId();
    await navigate(id, "/home/u/Docs/report.txt");
    expect(useTabs.getState().activePane().path).toBe("/home/u/Docs");
    expect([...useSelection.getState().get(id).paths]).toEqual(["/home/u/Docs/report.txt"]);
  });

  it("reports missing folders without navigating", async () => {
    const id = activePaneId();
    await navigate(id, "/nope");
    expect(useTabs.getState().activePane().path).toBe("/home/u");
    expect(useUi.getState().toasts.at(-1)?.kind).toBe("error");
    await navigate(id, "relative/path");
    expect(useUi.getState().toasts.at(-1)?.message).toContain("absolute");
  });

  it("shows load errors in the pane", async () => {
    const id = activePaneId();
    useTabs.getState().go(id, "/home/u/a.txt");
    await loadPane(id);
    expect(useDirs.getState().data[id]?.error?.kind).toBe("not_dir");
  });
});

describe("keyboard shortcut actions", () => {
  beforeEach(async () => {
    await setup();
  });

  it("toggles hidden files", () => {
    const id = activePaneId();
    expect(visibleNow(id).some((e) => e.name === ".secret")).toBe(false);
    expect(runAction("toggleHidden")).toBe(true);
    expect(visibleNow(id).some((e) => e.name === ".secret")).toBe(true);
  });

  it("switches views, opens and closes tabs, splits", () => {
    runAction("viewList");
    expect(useTabs.getState().activePane().viewMode).toBe("list");
    runAction("viewCompact");
    expect(useTabs.getState().activePane().viewMode).toBe("compact");
    runAction("newTab");
    expect(useTabs.getState().tabs).toHaveLength(2);
    runAction("closeTab");
    expect(useTabs.getState().tabs).toHaveLength(1);
    runAction("reopenTab");
    expect(useTabs.getState().tabs).toHaveLength(2);
    runAction("toggleSplit");
    expect(useTabs.getState().activeTab().split).toBe(true);
    expect(runAction("switchPane")).toBe(true);
    expect(useTabs.getState().activeTab().active).toBe(0);
  });

  it("selects all and copies/pastes through a copy job", async () => {
    runAction("selectAll");
    expect(selectedPaths()).toHaveLength(3);
    await copySelection(false);
    expect(useUi.getState().clipboard?.paths).toHaveLength(3);
    await paste(activePaneId(), "/home/u/Docs");
    const job = calls.find((c) => c.cmd === "start_job");
    expect(job?.args.spec).toMatchObject({ type: "copy", dest: "/home/u/Docs" });
  });

  it("cut + paste starts a move and clears the clipboard", async () => {
    runAction("selectAll");
    await copySelection(true);
    await paste(activePaneId(), "/home/u/Docs");
    const job = calls.filter((c) => c.cmd === "start_job").at(-1);
    expect(job?.args.spec).toMatchObject({ type: "move" });
    expect(useUi.getState().clipboard).toBeNull();
  });

  it("trash sends selected paths; permanent delete asks first", async () => {
    const id = activePaneId();
    useSelection.getState().setSel(id, ["/home/u/a.txt"]);
    runAction("trash");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => c.cmd === "start_job").at(-1)?.args.spec).toEqual({ type: "trash", paths: ["/home/u/a.txt"] });
    useSelection.getState().setSel(id, ["/home/u/a.txt"]);
    runAction("deletePermanently");
    await new Promise((r) => setTimeout(r, 0));
    const d = useUi.getState().dialogs.at(-1);
    expect(d?.type).toBe("confirm");
  });

  it("new folder opens a prompt with a unique default name and creates it", async () => {
    runAction("newFolder");
    const d = useUi.getState().dialogs.at(-1);
    expect(d?.type).toBe("prompt");
    if (d?.type !== "prompt") return;
    expect(d.initial).toBe("New Folder");
    await d.onSubmit("Fresh");
    expect(visibleNow(activePaneId()).some((e) => e.name === "Fresh")).toBe(true);
  });

  it("rename of one item starts inline rename, several opens batch rename", () => {
    const id = activePaneId();
    useSelection.getState().setSel(id, ["/home/u/a.txt"]);
    runAction("rename");
    expect(useUi.getState().renaming).toEqual({ paneId: id, path: "/home/u/a.txt" });
    useSelection.getState().setSel(id, ["/home/u/a.txt", "/home/u/b.png"]);
    runAction("rename");
    expect(useUi.getState().dialogs.at(-1)?.type).toBe("batchRename");
  });
});

describe("context menus", () => {
  beforeEach(async () => {
    await setup();
  });

  const ids = (items: ReturnType<typeof buildMenu>) => items.map((i) => i.id);

  it("adapts to folders, files, archives and the background", () => {
    const id = activePaneId();
    const docs = visibleNow(id).find((e) => e.name === "Docs")!;
    useSelection.getState().setSel(id, [docs.path]);
    const folder = ids(buildMenu({ x: 0, y: 0, paneId: id, target: docs, kind: "pane" }));
    expect(folder).toEqual(expect.arrayContaining(["open", "openTab", "openWindow", "terminalHere", "folderSize", "bookmark", "compress", "properties"]));
    expect(folder).not.toContain("checksum");

    const file = visibleNow(id).find((e) => e.name === "a.txt")!;
    useSelection.getState().setSel(id, [file.path]);
    const fileMenu = ids(buildMenu({ x: 0, y: 0, paneId: id, target: file, kind: "pane" }));
    expect(fileMenu).toEqual(expect.arrayContaining(["openWith", "preview", "checksum", "copyPath", "rename", "trash", "delete"]));
    expect(fileMenu).not.toContain("extractHere");

    const bg = ids(buildMenu({ x: 0, y: 0, paneId: id, target: null, kind: "pane" }));
    expect(bg).toEqual(expect.arrayContaining(["newFolder", "newFile", "paste", "selectAll", "terminalHere", "properties"]));
    expect(bg).not.toContain("rename");

    const b = visibleNow(id).find((e) => e.name === "b.png")!;
    useSelection.getState().setSel(id, [file.path, b.path]);
    expect(ids(buildMenu({ x: 0, y: 0, paneId: id, target: file, kind: "pane" }))).toContain("compare");
  });

  it("offers extraction for archives", async () => {
    const id = activePaneId();
    await navigate(id, "/home/u/Docs");
    const zip = visibleNow(id).find((e) => e.name === "data.zip")!;
    useSelection.getState().setSel(id, [zip.path]);
    expect(ids(buildMenu({ x: 0, y: 0, paneId: id, target: zip, kind: "pane" }))).toEqual(expect.arrayContaining(["extractHere", "extractFolder", "browseArchive"]));
  });

  it("respects hidden menu items and runs actions", () => {
    useSettings.getState().update((d) => void (d.advanced.hiddenMenuItems = ["checksum", "copyName"]));
    const id = activePaneId();
    const file = visibleNow(id).find((e) => e.name === "a.txt")!;
    useSelection.getState().setSel(id, [file.path]);
    const items = buildMenu({ x: 0, y: 0, paneId: id, target: file, kind: "pane" });
    expect(ids(items)).not.toContain("checksum");
    expect(ids(items)).not.toContain("copyName");
    items.find((i) => i.id === "properties")!.run!();
    expect(useUi.getState().dialogs.at(-1)).toEqual({ type: "properties", paths: [file.path] });
  });

  it("tab and sidebar menus", () => {
    const tabId = useTabs.getState().activeTabId;
    const t = ids(buildMenu({ x: 0, y: 0, paneId: activePaneId(), target: null, kind: "tab", tabId }));
    expect(t).toEqual(expect.arrayContaining(["newTab", "dupTab", "splitTab", "reopen"]));
    const s = ids(buildMenu({ x: 0, y: 0, paneId: activePaneId(), target: null, kind: "sidebar", sidebar: { sectionId: "places", itemId: "home", path: "/home/u" } }));
    expect(s).toEqual(expect.arrayContaining(["open", "openTab", "renameBookmark", "moveDown", "removeBookmark", "newSection", "hideSection"]));
  });

  it("filters custom actions by type and extension", () => {
    const acts = [
      { id: "1", name: "Images", command: "x %F", appliesTo: "files" as const, extensions: "png, jpg", terminal: false },
      { id: "2", name: "Folders", command: "x %f", appliesTo: "folders" as const, extensions: "", terminal: false },
      { id: "3", name: "Any", command: "x", appliesTo: "any" as const, extensions: "", terminal: false },
    ];
    const id = activePaneId();
    const all = visibleNow(id);
    const png = all.filter((e) => e.name === "b.png");
    const txt = all.filter((e) => e.name === "a.txt");
    const dir = all.filter((e) => e.isDir);
    expect(customActionsFor(acts, png).map((a) => a.name)).toEqual(["Images", "Any"]);
    expect(customActionsFor(acts, txt).map((a) => a.name)).toEqual(["Any"]);
    expect(customActionsFor(acts, dir).map((a) => a.name)).toEqual(["Folders", "Any"]);
    expect(customActionsFor(acts, []).map((a) => a.name)).toEqual(["Folders", "Any"]);
  });

  it("tidies separators", () => {
    expect(tidy([SEP, { id: "a", label: "A" }, SEP, SEP, { id: "b", label: "B" }, SEP]).map((i) => i.id)).toEqual(["a", "-", "b"]);
  });
});

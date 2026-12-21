import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { labels, resetFs } from "./test/fakeBackend";
import { useSelection } from "./store/dirs";
import { DEFAULT_SETTINGS, cloneSettings, useSettings } from "./store/settings";
import { useTabs } from "./store/tabs";
import { useUi } from "./store/ui";

beforeEach(() => {
  resetFs({ "/home/u/Docs": "dir", "/home/u/a.txt": 5, "/home/u/b.txt": 9, "/home/u/.hidden": 1 });
  useSettings.setState({ settings: cloneSettings(DEFAULT_SETTINGS), loaded: false });
  useUi.setState({ dialogs: [], menu: null, toasts: [], clipboard: null, quickOpen: false, opsOpen: false });
  useTabs.setState({ tabs: [], activeTabId: "", closed: [] });
  window.__FILESS_INIT__ = { path: "/home/u", label: "main", main: true };
});

async function renderApp() {
  const r = render(<App />);
  await screen.findByText("a.txt");
  return r;
}

describe("App", () => {
  it("renders the folder contents, sidebar, toolbar and status bar", async () => {
    await renderApp();
    expect(screen.getByText("Docs")).toBeTruthy();
    expect(screen.queryByText(".hidden")).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Main toolbar" })).toBeTruthy();
    expect(screen.getByLabelText("Sidebar")).toBeTruthy();
    expect(screen.getByText(/1 folder, 2 files/)).toBeTruthy();
  });

  it("view switching via the toolbar", async () => {
    await renderApp();
    const radios = screen.getAllByRole("radio");
    fireEvent.click(radios[1]!);
    expect(useTabs.getState().activePane().viewMode).toBe("list");
    expect(await screen.findByText("Name")).toBeTruthy();
    fireEvent.click(radios[2]!);
    expect(useTabs.getState().activePane().viewMode).toBe("compact");
  });

  it("toolbar toggles really change the layout", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Preview panel" }));
    expect(await screen.findByLabelText("Preview")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Split view" }));
    await waitFor(() => expect(useTabs.getState().activeTab().split).toBe(true));
    expect(document.querySelectorAll("[data-pane]").length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Split view" }));
    await waitFor(() => expect(document.querySelectorAll("[data-pane]").length).toBe(1));
  });

  it("quick settings toggles hidden files and the status bar", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Quick settings" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Hidden files" }));
    expect(await screen.findByText(".hidden")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Status bar" }));
    await waitFor(() => expect(screen.queryByText(/1 folder, 3 files/)).toBeNull());
  });

  it("customized toolbar renders only the chosen buttons", async () => {
    await renderApp();
    act(() => useSettings.getState().update((d) => void (d.toolbar.items = ["back", "settings"])));
    expect(screen.queryByRole("button", { name: "Split view" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    act(() => useSettings.getState().update((d) => void (d.toolbar.showLabels = true)));
    expect(screen.getAllByText("Settings").length).toBeGreaterThan(0);
  });

  it("keyboard: Ctrl+T opens a tab, Ctrl+W closes it, Ctrl+H shows hidden files", async () => {
    await renderApp();
    fireEvent.keyDown(window, { key: "t", ctrlKey: true });
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(2));
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(useTabs.getState().tabs).toHaveLength(1));
    fireEvent.keyDown(window, { key: "h", ctrlKey: true });
    expect(await screen.findByText(".hidden")).toBeTruthy();
  });

  it("clicking selects; right-click opens an adapted context menu", async () => {
    await renderApp();
    const item = screen.getByText("a.txt").closest("[data-path]")!;
    fireEvent.mouseDown(item, { button: 0 });
    fireEvent.mouseUp(window);
    const paneId = useTabs.getState().activePane().id;
    expect([...useSelection.getState().get(paneId).paths]).toEqual(["/home/u/a.txt"]);
    fireEvent.contextMenu(item, { clientX: 10, clientY: 10 });
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Calculate checksum/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Properties/ }));
    expect(useUi.getState().dialogs.at(-1)?.type).toBe("properties");
  });

  it("applies a color label through the context submenu", async () => {
    await renderApp();
    const item = screen.getByText("a.txt").closest("[data-path]")!;
    fireEvent.mouseDown(item, { button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.contextMenu(item, { clientX: 10, clientY: 10 });
    // "Color label" sits below several separators (regression: its submenu never opened).
    fireEvent.mouseEnter(await screen.findByRole("menuitem", { name: /Color label/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Red/ }));
    await waitFor(() => expect(labels.get("/home/u/a.txt")).toBe("red"));
    expect(await screen.findByTitle("Label: red")).toBeTruthy();
  });

  it("opens the settings window with categories", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keyboard" }));
    expect(await screen.findByText("Move to trash")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Toolbar" }));
    expect(await screen.findByText("Add a button")).toBeTruthy();
  });
});

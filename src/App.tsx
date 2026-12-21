import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { runAction } from "./actions/dispatch";
import { refreshUndo, transfer } from "./actions/files";
import { loadPane, reloadAll, reloadPanesShowing } from "./actions/nav";
import { ContextMenu } from "./components/layout/ContextMenu";
import { DragLayer, Toasts } from "./components/layout/Overlays";
import { Sidebar } from "./components/layout/Sidebar";
import { StatusBar } from "./components/layout/StatusBar";
import { TabBar } from "./components/layout/TabBar";
import { Toolbar } from "./components/layout/Toolbar";
// Heavy, rarely needed UI is loaded on demand to keep startup fast.
const DialogHost = lazy(() => import("./components/dialogs/DialogHost").then((m) => ({ default: m.DialogHost })));
const TerminalPanel = lazy(() => import("./components/panels/TerminalPanel").then((m) => ({ default: m.TerminalPanel })));
import { Pane } from "./components/panes/Pane";
import { OperationsPanel } from "./components/panels/OperationsPanel";
import { PreviewPanel } from "./components/panels/PreviewPanel";
import { invalidateFolderSize, setFolderSizeConcurrency } from "./hooks/useFolderSize";
import { api } from "./lib/ipc";
import { basename, dirname, isSpecial } from "./lib/paths";
import { buildLookup, comboFromEvent, effectiveShortcuts, TEXT_SAFE } from "./lib/shortcuts";
import { setThumbnailConcurrency } from "./lib/thumbs";
import type { JobSnapshot, OpEvent } from "./lib/types";
import { resolveToken, useEnv } from "./store/env";
import { isActive, useOps } from "./store/ops";
import { cloneSettings, mergeSettings, sanitizeSettings, DEFAULT_SETTINGS, useSettings } from "./store/settings";
import { fromSession, makeTab, toSession, useTabs } from "./store/tabs";
import { useUi } from "./store/ui";

declare global {
  interface Window {
    __FILESS_INIT__?: { path: string | null; label: string; main: boolean };
  }
}

function useTheme() {
  const a = useSettings((s) => s.settings.appearance);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [systemReduce, setSystemReduce] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const rq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setSystemDark(mq.matches);
    const onR = () => setSystemReduce(rq.matches);
    mq.addEventListener("change", on);
    rq.addEventListener("change", onR);
    // The window theme from the desktop is more reliable than the media query on some setups.
    const w = getCurrentWindow();
    void w.theme().then((t) => t && setSystemDark(t === "dark"));
    const un = w.onThemeChanged(({ payload }) => setSystemDark(payload === "dark"));
    return () => {
      mq.removeEventListener("change", on);
      rq.removeEventListener("change", onR);
      void un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const dark = a.theme === "dark" || (a.theme === "system" && systemDark);
    root.classList.toggle("dark", dark);
    root.style.setProperty("--accent", a.accent);
    root.style.fontSize = `${a.fontSize}px`;
    root.dataset.density = a.density;
    const reduce = a.reducedMotion === "on" || (a.reducedMotion === "system" && systemReduce) || !a.animations;
    root.classList.toggle("reduce-motion", reduce);
    root.style.setProperty("--surface-alpha", a.transparency ? String(a.opacity) : "1");
    // Readable text on the accent color.
    const hex = a.accent.replace("#", "");
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    root.style.setProperty("--accent-fg", lum > 0.62 ? "#111" : "#fff");
  }, [a, systemDark, systemReduce]);
}

function useBackendSync() {
  const adv = useSettings((s) => s.settings.advanced);
  const perf = useSettings((s) => s.settings.performance);
  const historyLimit = useSettings((s) => s.settings.navigation.historyLimit);
  useEffect(() => {
    void api.setBackendConfig({
      debugLogging: adv.debugLogging,
      watcherEnabled: adv.watcherEnabled,
      watcherDebounceMs: adv.watcherDebounceMs,
      maxThumbnailSourceMb: perf.maxThumbnailSourceMb,
    });
  }, [adv.debugLogging, adv.watcherEnabled, adv.watcherDebounceMs, perf.maxThumbnailSourceMb]);
  useEffect(() => {
    setThumbnailConcurrency(perf.thumbnailConcurrency);
    setFolderSizeConcurrency(perf.folderSizeConcurrency);
  }, [perf.thumbnailConcurrency, perf.folderSizeConcurrency]);
  useEffect(() => useTabs.setState({ historyLimit }), [historyLimit]);
}

function onJobUpdate(j: JobSnapshot, prev: JobSnapshot | undefined) {
  useOps.getState().upsert(j);
  const finished = !isActive(j) && (!prev || isActive(prev));
  if (!finished) return;
  const ui = useUi.getState();
  // Refresh views that may not be watched (watcher disabled, special locations).
  if (!useSettings.getState().settings.advanced.watcherEnabled) reloadAll();
  else reloadPanesShowing([], true);
  void refreshUndo();
  if (j.kind === "trash" || j.kind === "delete") void useEnv.getState().refreshTrash();
  for (const t of useTabs.getState().tabs) for (const p of t.panes) invalidateFolderSize(p.path);
  if (j.state === "failed") {
    ui.toast(j.fatal ?? `${j.label}: ${j.errors.length} problem(s)`, "error", { label: "Details", run: () => ui.setOpsOpen(true) });
  } else if (j.state === "done") {
    if (j.kind === "trash") ui.toast(`${j.label.replace("Moving", "Moved")}`, "success", { label: "Undo", run: () => void runAction("undo") });
    else if (j.doneBytes > 50_000_000 || Date.now() - j.started > 3000) ui.toast(`${j.label} — done`, "success");
  }
}

function useBackendEvents() {
  useEffect(() => {
    const unsubs: Promise<() => void>[] = [];
    unsubs.push(
      listen<OpEvent>("op-event", ({ payload }) => {
        if (payload.type === "update") {
          const prev = useOps.getState().jobs[payload.id];
          onJobUpdate(payload, prev);
        } else if (payload.type === "conflict") {
          // Only the window that started the job sees it in its list, but any window may answer.
          if (document.hasFocus() || useEnv.getState().isMain) {
            const ui = useUi.getState();
            if (!ui.dialogs.some((d) => d.type === "conflict" && d.info.jobId === payload.jobId)) ui.openDialog({ type: "conflict", info: payload });
          }
        }
      }),
    );
    unsubs.push(
      listen<string[]>("fs-changed", ({ payload }) => {
        payload.forEach(invalidateFolderSize);
        reloadPanesShowing(payload);
      }),
    );
    unsubs.push(
      listen<{ name: string; value: unknown }>("doc-changed", ({ payload }) => {
        if (payload.name === "settings") {
          useSettings.getState().replace(sanitizeSettings(mergeSettings(cloneSettings(DEFAULT_SETTINGS), payload.value)), false);
        }
      }),
    );
    // Files dropped from other applications are copied into the folder under the pointer.
    unsubs.push(
      getCurrentWebview().onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "drop") {
          const ratio = window.devicePixelRatio || 1;
          const el = document.elementFromPoint(p.position.x / ratio, p.position.y / ratio) as HTMLElement | null;
          const dir = (el?.closest("[data-drop-dir]") as HTMLElement | null)?.dataset.dropDir ?? useTabs.getState().activePane().path;
          if (!isSpecial(dir) && p.paths.length) void transfer(p.paths, dir, true);
        }
      }),
    );
    return () => unsubs.forEach((u) => void u.then((f) => f()));
  }, []);
}

function useShortcuts() {
  const custom = useSettings((s) => s.settings.shortcuts);
  const lookup = useMemo(() => buildLookup(effectiveShortcuts(custom)), [custom]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : document.body;
      if (target.closest(".xterm") || target.closest('[role="dialog"]') || target.closest('[role="menu"]')) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const action = lookup.get(combo);
      if (!action) return;
      const typing = target.closest("input, textarea, select, [contenteditable=true]");
      if (typing && !TEXT_SAFE.has(action)) return;
      if (useUi.getState().dialogs.length) return;
      if (runAction(action)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lookup]);
}

/** Load settings and environment, restore or create tabs. */
async function bootstrap() {
  const init = window.__FILESS_INIT__ ?? { path: null, label: "main", main: true };
  await useSettings.getState().load();
  const [dirs] = await Promise.all([api.userDirs().catch(() => null)]);
  useEnv.getState().setEnv({ home: dirs?.home ?? "/", dirs, isMain: init.main, label: init.label });
  const s = useSettings.getState().settings;
  useTabs.setState({ historyLimit: s.navigation.historyLimit });
  const home = dirs?.home ?? "/";
  const startPath = () => {
    if (s.general.startupBehavior === "custom") return resolveToken(s.general.startupLocation) ?? home;
    return home;
  };
  const fresh = () => makeTab(startPath(), s.general.defaultViewMode, s.files.defaultSort);

  let tabs: ReturnType<typeof fromSession>;
  if (init.path) {
    tabs = { tabs: [makeTab(init.path, s.general.defaultViewMode, s.files.defaultSort)], active: 0 };
  } else if (init.main && s.general.startupBehavior === "restore" && s.tabs.restore) {
    tabs = fromSession(await api.loadDoc("session").catch(() => null), fresh);
  } else if (s.tabs.startupTabs.length) {
    tabs = {
      tabs: s.tabs.startupTabs.map((p) => makeTab(resolveToken(p) ?? p, s.general.defaultViewMode, s.files.defaultSort)),
      active: 0,
    };
  } else {
    tabs = { tabs: [fresh()], active: 0 };
  }
  useTabs.getState().init(tabs.tabs, tabs.active);
  // Load the visible panes first, the rest lazily.
  const active = useTabs.getState().activeTab();
  await Promise.all(active.panes.map((p) => loadPane(p.id)));
  for (const t of tabs.tabs) if (t.id !== active.id) for (const p of t.panes) void loadPane(p.id);
  void refreshUndo();
  void api.jobsList().then((l) => useOps.getState().setAll(l));
}

function useSessionPersistence(ready: boolean) {
  useEffect(() => {
    if (!ready || !useEnv.getState().isMain) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = useTabs.subscribe((s, prev) => {
      if (s.tabs === prev.tabs && s.activeTabId === prev.activeTabId) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void api.saveDoc("session", toSession(s.tabs, s.activeTabId), false), 500);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [ready]);
}

function useWindowTitle() {
  const pane = useTabs((s) => (s.tabs.length ? s.activePane() : null));
  const home = useEnv((s) => s.home);
  useEffect(() => {
    if (!pane) return;
    const name = pane.search ? `Search — ${basename(pane.search.query.root)}` : pane.path === home ? "Home" : basename(pane.path) || "/";
    void getCurrentWindow().setTitle(`${name} — FilesS`);
    // Keep the newest location on top of the recent folder list used by sidebar tokens.
    void dirname;
  }, [pane?.path, pane?.search, home]); // eslint-disable-line react-hooks/exhaustive-deps
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef(false);
  useTheme();
  useBackendSync();
  useBackendEvents();
  useShortcuts();
  useSessionPersistence(ready);
  useWindowTitle();

  useEffect(() => {
    bootstrap()
      .then(() => setReady(true))
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);

  useEffect(() => {
    if ((ready || error) && !shown.current) {
      shown.current = true;
      // Not requestAnimationFrame: WebKit doesn't run frame callbacks while the
      // window is still hidden, which would delay showing it until the fallback.
      // Effects run after the DOM is committed, so the first frame is ready.
      void api.windowReady().catch(() => getCurrentWindow().show());
    }
  }, [ready, error]);

  const s = useSettings((st) => st.settings);
  const tab = useTabs((st) => (st.tabs.length ? st.activeTab() : null));
  const [termMounted, setTermMounted] = useState(false);
  useEffect(() => {
    if (s.view.terminal) setTermMounted(true);
  }, [s.view.terminal]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center bg-bg p-8 text-center">
        <div>
          <div className="mb-2 text-[16px] font-semibold">FilesS could not start</div>
          <div className="selectable text-muted">{error}</div>
        </div>
      </div>
    );
  }
  if (!ready || !tab) return <div className="app-surface h-full" />;

  return (
    <div className="app-surface flex h-full flex-col text-fg" onContextMenu={(e) => e.preventDefault()}>
      {s.tabs.placement === "top" && <TabBar />}
      <div className="panel-surface">
        <Toolbar />
      </div>
      {s.tabs.placement === "bottom" && <TabBar />}
      <div className="flex min-h-0 flex-1">
        {s.sidebar.visible && <Sidebar />}
        <main className="flex min-w-0 flex-1 flex-col panel-surface">
          <div className={`flex min-h-0 flex-1 ${tab.split ? "gap-2 p-2" : ""}`}>
            {(tab.split ? tab.panes : tab.panes.slice(0, 1)).map((p, i) => (
              <Pane key={p.id} paneId={p.id} index={i} split={tab.split} active={!tab.split || tab.active === i} />
            ))}
          </div>
          {termMounted && (
            <div style={{ display: s.view.terminal ? "contents" : "none" }}>
              <Suspense fallback={null}>
                <TerminalPanel />
              </Suspense>
            </div>
          )}
        </main>
        {s.previews.panelVisible && <PreviewPanel />}
      </div>
      {s.view.statusBar && <StatusBar />}
      <OperationsPanel />
      <ContextMenu />
      <Suspense fallback={null}>
        <DialogHost />
      </Suspense>
      <DragLayer />
      <Toasts />
    </div>
  );
}

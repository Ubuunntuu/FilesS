import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { commitRename, openEntry, openSelection, selectedEntries } from "../../actions/files";
import { openFolder } from "../../actions/nav";
import { useVisible } from "../../actions/view";
import { isSpecial, TRASH } from "../../lib/paths";
import type { SortKey } from "../../lib/sort";
import type { FileEntry } from "../../lib/types";
import { computeClickSelection, moveFocus, useDirs, useSelection } from "../../store/dirs";
import { useSettings } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { useUi } from "../../store/ui";
import { CompactItem, GridItem, ListItem, listColumns, type ItemDisplay } from "./FileItem";

type Row = { kind: "header"; label: string; count: number } | { kind: "items"; start: number; entries: FileEntry[] };

const DENSITY_ROW = { compact: 24, comfortable: 30, spacious: 36 } as const;
const QUALITY = { low: 128, normal: 256, high: 512 } as const;

interface Props {
  paneId: string;
  active: boolean;
  onActivate: () => void;
}

export function FileView({ paneId, active, onActivate }: Props) {
  const pane = useTabs((s) => s.findPane(paneId))!;
  const { entries, groups } = useVisible(paneId);
  const dir = useDirs((s) => s.data[paneId]);
  const sel = useSelection((s) => s.sel[paneId]);
  const s = useSettings((st) => st.settings);
  const renaming = useUi((u) => (u.renaming?.paneId === paneId ? u.renaming.path : null));
  const clipboard = useUi((u) => u.clipboard);
  const dragOver = useUi((u) => u.dragging?.over ?? null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const typeAhead = useRef({ text: "", at: 0 });

  const mode = pane.viewMode;
  const trashMode = pane.path === TRASH;
  const rowH = Math.max(DENSITY_ROW[s.appearance.density], s.appearance.listIconSize + 10);
  const iconSize = mode === "grid" ? s.appearance.gridIconSize : s.appearance.listIconSize;

  const display: ItemDisplay = useMemo(
    () => ({
      iconSize,
      thumbnails: s.files.showThumbnails && (mode === "grid" || s.appearance.listIconSize >= 28),
      thumbSize: Math.min(QUALITY[s.previews.thumbnailQuality], Math.max(128, iconSize * 2 > 256 ? 512 : iconSize * 2 > 128 ? 256 : 128)),
      video: s.previews.videoThumbnails,
      pdf: s.previews.pdfThumbnails,
      showExtensions: s.files.showExtensions,
      folderSizes: s.files.showFolderSizes && mode === "list",
      checkboxes: s.files.selectionCheckboxes,
      renameSelectsBase: s.files.renameSelectsBaseName,
    }),
    [iconSize, mode, s.files, s.previews, s.appearance.listIconSize],
  );

  // Layout metrics.
  const gridCellW = Math.max(iconSize + 40, 96);
  const gridCellH = iconSize + 58;
  const compactW = 250;
  const cols = mode === "list" ? 1 : Math.max(1, Math.floor((width - 12) / (mode === "grid" ? gridCellW : compactW)));
  const cellW = mode === "list" ? width : (width - 12) / cols;
  const cellH = mode === "grid" ? gridCellH : rowH;

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    let index = 0;
    for (const g of groups) {
      if (g.label) out.push({ kind: "header", label: g.label, count: g.entries.length });
      for (let i = 0; i < g.entries.length; i += cols) {
        out.push({ kind: "items", start: index + i, entries: g.entries.slice(i, i + cols) });
      }
      index += g.entries.length;
    }
    return out;
  }, [groups, cols]);

  const indexToRow = useMemo(() => {
    const m = new Map<number, number>();
    rows.forEach((r, ri) => {
      if (r.kind === "items") for (let k = 0; k < r.entries.length; k++) m.set(r.start + k, ri);
    });
    return m;
  }, [rows]);

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i]?.kind === "header" ? 34 : cellH),
    overscan: s.performance.virtualization ? 6 : 100000,
    paddingStart: 6,
    paddingEnd: 24,
  });

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    virt.measure();
  }, [cellH, cols, virt]);

  // Reset scroll when the folder changes.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [pane.path]);

  const ordered = useMemo(() => entries.map((e) => e.path), [entries]);
  const byPath = useMemo(() => new Map(entries.map((e, i) => [e.path, { e, i }])), [entries]);

  // Keep the focused item visible.
  const focusIndex = sel?.focus ? byPath.get(sel.focus)?.i ?? -1 : -1;
  useEffect(() => {
    if (focusIndex >= 0) {
      const r = indexToRow.get(focusIndex);
      if (r !== undefined) virt.scrollToIndex(r, { align: "auto" });
    }
  }, [focusIndex, indexToRow, virt]);

  // Focus the view when it becomes active so keyboard navigation works.
  useEffect(() => {
    if (active && document.activeElement === document.body) scrollRef.current?.focus({ preventScroll: true });
  }, [active, pane.path]);

  const setSel = useSelection.getState().setSel;
  const cutSet = useMemo(() => new Set(clipboard?.mode === "cut" ? clipboard.paths : []), [clipboard]);

  const pressed = useRef<{ x: number; y: number; path: string | null; pendingSingle: boolean; dragging: boolean } | null>(null);

  const entryAt = (target: EventTarget | null): FileEntry | null => {
    const el = (target as HTMLElement | null)?.closest?.("[data-path]") as HTMLElement | null;
    const p = el?.dataset.path;
    return p ? byPath.get(p)?.e ?? null : null;
  };

  const onRename = useCallback(
    (entry: FileEntry, name: string | null) => {
      if (name === null) useUi.getState().setRenaming(null);
      else void commitRename(paneId, entry.path, name);
      scrollRef.current?.focus({ preventScroll: true });
    },
    [paneId],
  );

  const onMouseDown = (ev: React.MouseEvent) => {
    onActivate();
    if (ev.button === 1) {
      const e = entryAt(ev.target);
      if (e?.isDir) {
        ev.preventDefault();
        openFolder(paneId, e.path, s.navigation.middleClick === "newWindow" ? "window" : "tab");
      }
      return;
    }
    if (ev.button !== 0) return;
    if ((ev.target as HTMLElement).closest("textarea,input")) return;
    scrollRef.current?.focus({ preventScroll: true });
    const e = entryAt(ev.target);
    const cur = useSelection.getState().get(paneId);
    if (!e) {
      // Background: start rubber-band selection.
      if (!ev.ctrlKey && !ev.shiftKey) useSelection.getState().clear(paneId);
      const r = scrollRef.current!.getBoundingClientRect();
      const x = ev.clientX - r.left + scrollRef.current!.scrollLeft;
      const y = ev.clientY - r.top + scrollRef.current!.scrollTop;
      const base = ev.ctrlKey || ev.shiftKey ? new Set(cur.paths) : new Set<string>();
      bandBase.current = base;
      setBand({ x0: x, y0: y, x1: x, y1: y });
      pressed.current = null;
      return;
    }
    const mods = { ctrl: ev.ctrlKey, shift: ev.shiftKey };
    let pendingSingle = false;
    if (mods.ctrl || mods.shift) {
      const next = computeClickSelection(cur, ordered, e.path, mods);
      setSel(paneId, next.paths, next.anchor, next.focus);
    } else if (!cur.paths.has(e.path)) {
      setSel(paneId, [e.path], e.path, e.path);
    } else {
      pendingSingle = true;
      useSelection.getState().setFocus(paneId, e.path);
    }
    pressed.current = { x: ev.clientX, y: ev.clientY, path: e.path, pendingSingle, dragging: false };
  };

  const bandBase = useRef<Set<string>>(new Set());

  // Rubber band + drag start, tracked on the window so leaving the view works.
  useEffect(() => {
    const move = (ev: MouseEvent) => {
      const p = pressed.current;
      if (p && !p.dragging && Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > 6 && p.path) {
        p.dragging = true;
        const paths = [...useSelection.getState().get(paneId).paths];
        if (paths.length && !trashMode) useUi.getState().setDragging({ paths, copy: ev.ctrlKey, over: null, x: ev.clientX, y: ev.clientY });
      }
      if (band && scrollRef.current) {
        const el = scrollRef.current;
        const r = el.getBoundingClientRect();
        if (ev.clientY > r.bottom - 20) el.scrollTop += 16;
        else if (ev.clientY < r.top + 20) el.scrollTop -= 16;
        const x1 = ev.clientX - r.left + el.scrollLeft;
        const y1 = ev.clientY - r.top + el.scrollTop;
        const nb = { ...band, x1, y1 };
        setBand(nb);
        const L = Math.min(nb.x0, nb.x1) + r.left - el.scrollLeft;
        const R = Math.max(nb.x0, nb.x1) + r.left - el.scrollLeft;
        const T = Math.min(nb.y0, nb.y1) + r.top - el.scrollTop;
        const B = Math.max(nb.y0, nb.y1) + r.top - el.scrollTop;
        const hit = new Set(bandBase.current);
        el.querySelectorAll<HTMLElement>("[data-path]").forEach((node) => {
          const b = node.getBoundingClientRect();
          if (b.right >= L && b.left <= R && b.bottom >= T && b.top <= B) hit.add(node.dataset.path!);
        });
        setSel(paneId, hit, null, null);
      }
    };
    const up = (ev: MouseEvent) => {
      const p = pressed.current;
      if (p && !p.dragging && p.pendingSingle && p.path && !ev.ctrlKey && !ev.shiftKey) {
        setSel(paneId, [p.path], p.path, p.path);
      }
      pressed.current = null;
      if (band) setBand(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [band, paneId, setSel, trashMode]);

  const onClick = (ev: React.MouseEvent) => {
    if (s.navigation.clickMode !== "single" || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
    const e = entryAt(ev.target);
    if (e && !useUi.getState().dragging) void openEntry(paneId, e);
  };

  const onDoubleClick = (ev: React.MouseEvent) => {
    if (s.navigation.clickMode !== "double" || ev.ctrlKey || ev.shiftKey) return;
    const e = entryAt(ev.target);
    if (e) void openEntry(paneId, e);
  };

  const onContextMenu = (ev: React.MouseEvent) => {
    ev.preventDefault();
    onActivate();
    const e = entryAt(ev.target);
    const cur = useSelection.getState().get(paneId);
    if (e && !cur.paths.has(e.path)) setSel(paneId, [e.path], e.path, e.path);
    if (!e) useSelection.getState().clear(paneId);
    useUi.getState().setMenu({ x: ev.clientX, y: ev.clientY, paneId, target: e, kind: "pane" });
  };

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if ((ev.target as HTMLElement).closest("textarea,input")) return;
    const keyMap: Record<string, string> = {
      ArrowLeft: "Left",
      ArrowRight: "Right",
      ArrowUp: "Up",
      ArrowDown: "Down",
      Home: "Home",
      End: "End",
      PageUp: "PageUp",
      PageDown: "PageDown",
    };
    const k = keyMap[ev.key];
    if (k && !ev.altKey) {
      ev.preventDefault();
      const cur = useSelection.getState().get(paneId);
      const idx = cur.focus ? byPath.get(cur.focus)?.i ?? -1 : -1;
      const effCols = mode === "list" ? 1 : cols;
      const key = mode === "list" && (k === "Left" || k === "Right") ? null : k;
      if (!key) return;
      const pageRows = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / cellH) - 1);
      const next = moveFocus(idx, entries.length, effCols, key, pageRows);
      const target = entries[next];
      if (!target) return;
      if (ev.shiftKey) {
        const n = computeClickSelection({ ...cur, anchor: cur.anchor ?? target.path }, ordered, target.path, { ctrl: false, shift: true });
        setSel(paneId, n.paths, n.anchor, target.path);
      } else if (ev.ctrlKey) {
        useSelection.getState().setFocus(paneId, target.path);
      } else {
        setSel(paneId, [target.path], target.path, target.path);
      }
      return;
    }
    if (ev.key === "Enter" && !ev.altKey && !ev.ctrlKey) {
      ev.preventDefault();
      openSelection(paneId);
      return;
    }
    if (ev.key === " " && ev.ctrlKey) {
      ev.preventDefault();
      const cur = useSelection.getState().get(paneId);
      if (cur.focus) {
        const n = computeClickSelection(cur, ordered, cur.focus, { ctrl: true, shift: false });
        setSel(paneId, n.paths, n.anchor, n.focus);
      }
      return;
    }
    if (ev.key === "Escape") {
      if (useSelection.getState().get(paneId).paths.size) {
        ev.preventDefault();
        ev.stopPropagation();
        useSelection.getState().clear(paneId);
      }
      return;
    }
    // Type-ahead find.
    if (s.navigation.typeAhead && ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.key !== " ") {
      const now = Date.now();
      const ta = typeAhead.current;
      ta.text = now - ta.at > 900 ? ev.key.toLowerCase() : ta.text + ev.key.toLowerCase();
      ta.at = now;
      const found = entries.find((e) => e.name.toLowerCase().startsWith(ta.text));
      if (found) {
        ev.preventDefault();
        ev.stopPropagation();
        setSel(paneId, [found.path], found.path, found.path);
      }
    }
  };

  const sortBy = (key: SortKey) =>
    useTabs.getState().updatePane(paneId, (p) => ({
      ...p,
      sort: { key, dir: p.sort.key === key && p.sort.dir === "asc" ? "desc" : "asc" },
    }));

  const SortHead = ({ k, label, right }: { k: SortKey; label: string; right?: boolean }) => (
    <button
      className={`flex items-center gap-1 truncate rounded px-1 py-0.5 hover:bg-hover hover:text-fg ${right ? "justify-end" : ""} ${pane.sort.key === k ? "text-fg" : ""}`}
      onClick={() => sortBy(k)}
    >
      {label}
      {pane.sort.key === k && (pane.sort.dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );

  const items = virt.getVirtualItems();
  const selPaths = sel?.paths;
  const stamp = dir?.stamp ?? 0;
  const meta = dir?.meta ?? {};
  const columns = listColumns(width);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {mode === "list" && (
        <div
          className="mx-1.5 grid shrink-0 items-center gap-3 border-b border-line px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted"
          style={{ gridTemplateColumns: columns.template }}
        >
          <SortHead k="name" label="Name" />
          <div className="flex justify-end">
            <SortHead k="size" label="Size" right />
          </div>
          {columns.type && (trashMode ? <span className="px-1">Original location</span> : <SortHead k="type" label="Type" />)}
          {columns.date && <SortHead k="modified" label={trashMode ? "Deleted" : "Modified"} />}
        </div>
      )}
      <div
        ref={scrollRef}
        tabIndex={0}
        data-drop-dir={!isSpecial(pane.path) ? pane.path : undefined}
        data-pane={paneId}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden outline-none focus-visible:outline-none"
        onMouseDown={onMouseDown}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        aria-label={`Files in ${pane.path}`}
        role="listbox"
        aria-multiselectable="true"
      >
        <div style={{ height: virt.getTotalSize(), position: "relative", width: "100%" }}>
          {items.map((vi) => {
            const row = rows[vi.index]!;
            if (row.kind === "header") {
              return (
                <div
                  key={vi.key}
                  className="absolute left-0 right-0 flex items-end gap-2 px-4 pb-1 text-[12px] font-semibold text-muted"
                  style={{ top: vi.start, height: vi.size }}
                >
                  {row.label}
                  <span className="font-normal text-faint">{row.count}</span>
                  <span className="mb-1.5 ml-2 h-px flex-1 bg-line" />
                </div>
              );
            }
            return (
              <div
                key={vi.key}
                className="absolute left-0 right-0 flex"
                style={{ top: vi.start, height: vi.size, paddingLeft: mode === "list" ? 0 : 6 }}
              >
                {row.entries.map((e) => {
                  const common = {
                    entry: e,
                    selected: !!selPaths?.has(e.path),
                    focused: active && sel?.focus === e.path,
                    cut: cutSet.has(e.path),
                    dropTarget: dragOver === e.path,
                    renaming: renaming === e.path,
                    meta: meta[e.path],
                    display,
                    stamp,
                    onRename,
                  };
                  if (mode === "grid") return <GridItem key={e.path} {...common} width={cellW} height={cellH} />;
                  if (mode === "compact") return <CompactItem key={e.path} {...common} width={cellW} height={cellH} />;
                  return (
                    <div key={e.path} className="w-full">
                      <ListItem {...common} height={cellH} trashMode={trashMode} columns={columns} />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {band && (
          <div
            className="pointer-events-none absolute rounded-sm border border-accent bg-accent/15"
            style={{
              left: Math.min(band.x0, band.x1),
              top: Math.min(band.y0, band.y1),
              width: Math.abs(band.x1 - band.x0),
              height: Math.abs(band.y1 - band.y0),
            }}
          />
        )}
      </div>
    </div>
  );
}

export { selectedEntries };

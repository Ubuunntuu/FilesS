import { wheelToHorizontal } from "../../lib/format";
import { Clock, Columns2, Folder, Home, Plus, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { closeTab, openTab } from "../../actions/nav";
import { basename, RECENT, TRASH } from "../../lib/paths";
import { useEnv } from "../../store/env";
import { useTabs, type Tab } from "../../store/tabs";
import { useUi } from "../../store/ui";

function tabTitle(t: Tab, home: string) {
  const p = t.panes[t.split ? t.active : 0]!;
  if (p.search) return `Search: ${p.search.query.text || basename(p.search.query.root)}`;
  return p.path === home ? "Home" : basename(p.path) || "/";
}

export function TabBar() {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeTabId);
  const home = useEnv((s) => s.home);
  const dragOver = useUi((u) => u.dragging?.over);
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const startX = useRef(0);

  return (
    <div className="flex h-9 shrink-0 items-end gap-0.5 overflow-x-auto px-2 pt-1 no-scrollbar" onWheel={wheelToHorizontal} role="tablist" aria-label="Tabs">
      {tabs.map((t, i) => {
        const active = t.id === activeId;
        const pane = t.panes[t.split ? t.active : 0]!;
        const Icon = pane.path === TRASH ? Trash2 : pane.path === RECENT ? Clock : pane.path === home ? Home : Folder;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={active}
            data-drop-dir={pane.path.startsWith("/") ? pane.path : undefined}
            className={`group relative flex h-8 min-w-[110px] max-w-[220px] flex-1 cursor-default items-center gap-2 rounded-t-lg px-3 text-[12.5px] transition-colors ${
              active ? "bg-panel text-fg shadow-[0_-1px_0_var(--line),1px_0_0_var(--line),-1px_0_0_var(--line)]" : "text-muted hover:bg-hover hover:text-fg"
            } ${drag && drag.over === i && drag.from !== i ? "ring-2 ring-accent/60" : ""} ${dragOver === pane.path ? "bg-accent/20" : ""}`}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                closeTab(t.id);
                return;
              }
              if (e.button !== 0) return;
              useTabs.getState().setActiveTab(t.id);
              startX.current = e.clientX;
              const from = i;
              let moved = false;
              const move = (ev: MouseEvent) => {
                if (!moved && Math.abs(ev.clientX - startX.current) < 8) return;
                moved = true;
                const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-tab-index]") as HTMLElement | null;
                const over = el ? Number(el.dataset.tabIndex) : from;
                setDrag({ from, over });
              };
              const up = () => {
                window.removeEventListener("mousemove", move);
                window.removeEventListener("mouseup", up);
                setDrag((d) => {
                  if (d && d.from !== d.over) useTabs.getState().moveTab(d.from, d.over);
                  return null;
                });
              };
              window.addEventListener("mousemove", move);
              window.addEventListener("mouseup", up);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              useUi.getState().setMenu({ x: e.clientX, y: e.clientY, paneId: pane.id, target: null, kind: "tab", tabId: t.id });
            }}
            data-tab-index={i}
            title={pane.path}
          >
            <Icon size={14} className={active ? "text-accent" : ""} />
            <span className="min-w-0 flex-1 truncate">{tabTitle(t, home)}</span>
            {t.split && <Columns2 size={12} className="text-faint" />}
            {tabs.length > 1 && (
              <button
                className={`rounded p-0.5 hover:bg-hover ${active ? "opacity-70" : "opacity-0 group-hover:opacity-70"} hover:!opacity-100`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => closeTab(t.id)}
                aria-label="Close tab"
              >
                <X size={12} />
              </button>
            )}
          </div>
        );
      })}
      <button className="icon-btn mb-0.5 !h-7 !min-w-7" onClick={() => openTab()} title="New tab (Ctrl+T)" aria-label="New tab">
        <Plus size={15} />
      </button>
    </div>
  );
}

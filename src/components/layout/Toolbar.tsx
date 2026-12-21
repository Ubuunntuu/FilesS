import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Columns2,
  Eye,
  EyeOff,
  FolderPlus,
  Home,
  LayoutGrid,
  List,
  ListTree,
  Loader2,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setViewMode, toggle } from "../../actions/dispatch";
import { newFolder } from "../../actions/files";
import { buildQuery, goBack, goForward, goHome, goUp, openTab, refresh, runSearch, stopSearch, toggleSplit } from "../../actions/nav";
import { isSpecial } from "../../lib/paths";
import { isActive, useOps } from "../../store/ops";
import { useSettings, type ToolbarItemId, type ViewMode } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { useUi } from "../../store/ui";
import { SearchFilters } from "../panes/SearchFilters";
import { LocationBar } from "./LocationBar";
import { QuickSettings } from "./QuickSettings";

function Btn({
  icon,
  label,
  onClick,
  disabled,
  active,
  showLabel,
  badge,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  showLabel: boolean;
  badge?: ReactNode;
}) {
  return (
    <button className="icon-btn relative" onClick={onClick} disabled={disabled} data-active={active} title={label} aria-label={label} aria-pressed={active}>
      {icon}
      {showLabel && <span className="text-[12px]">{label}</span>}
      {badge}
    </button>
  );
}

const VIEW_ICONS: Record<ViewMode, typeof LayoutGrid> = { grid: LayoutGrid, list: List, compact: ListTree };

function ViewModeSwitch({ size }: { size: number }) {
  const pane = useTabs((s) => s.activePane());
  return (
    <div className="flex items-center rounded-lg bg-hover p-0.5" role="radiogroup" aria-label="View mode">
      {(["grid", "list", "compact"] as ViewMode[]).map((m) => {
        const I = VIEW_ICONS[m];
        return (
          <button
            key={m}
            role="radio"
            aria-checked={pane.viewMode === m}
            className={`flex h-[26px] w-8 items-center justify-center rounded-md transition-colors ${
              pane.viewMode === m ? "bg-panel text-fg shadow-sm" : "text-muted hover:text-fg"
            }`}
            onClick={() => setViewMode(m, pane.id)}
            title={`${m[0]!.toUpperCase() + m.slice(1)} view`}
          >
            <I size={size - 2} />
          </button>
        );
      })}
    </div>
  );
}

function SortMenu({ size }: { size: number }) {
  const [open, setOpen] = useState(false);
  const pane = useTabs((s) => s.activePane());
  const groupBy = useSettings((s) => s.settings.files.groupBy);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const keys = [
    ["name", "Name"],
    ["size", "Size"],
    ["type", "Type"],
    ["modified", "Modified"],
    ["created", "Created"],
    ["accessed", "Accessed"],
  ] as const;
  const groups = [
    ["none", "No grouping"],
    ["type", "Type"],
    ["modified", "Date modified"],
    ["size", "Size"],
    ["label", "Color label"],
  ] as const;
  return (
    <div className="relative" ref={ref}>
      <button className="icon-btn" onClick={() => setOpen(!open)} title="Sort and group" aria-label="Sort and group" data-active={open}>
        <ArrowDownUp size={size} />
      </button>
      {open && (
        <div className="animate-pop absolute right-0 top-9 z-40 w-52 rounded-xl border border-line bg-raised p-1 shadow-xl">
          <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase text-faint">Sort by</div>
          {keys.map(([k, l]) => (
            <button
              key={k}
              className="menu-item"
              data-active={pane.sort.key === k}
              onClick={() => useTabs.getState().updatePane(pane.id, (p) => ({ ...p, sort: { ...p.sort, key: k } }))}
            >
              {l}
            </button>
          ))}
          <div className="my-1 h-px bg-line" />
          {(["asc", "desc"] as const).map((d) => (
            <button key={d} className="menu-item" data-active={pane.sort.dir === d} onClick={() => useTabs.getState().updatePane(pane.id, (p) => ({ ...p, sort: { ...p.sort, dir: d } }))}>
              {d === "asc" ? "Ascending" : "Descending"}
            </button>
          ))}
          <div className="my-1 h-px bg-line" />
          <div className="px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase text-faint">Group by</div>
          {groups.map(([g, l]) => (
            <button key={g} className="menu-item" data-active={groupBy === g} onClick={() => useSettings.getState().update((d) => void (d.files.groupBy = g))}>
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SearchBox({ size }: { size: number }) {
  const pane = useTabs((s) => s.activePane());
  const focusSignal = useUi((u) => u.focusSearch);
  const history = useSettings((s) => s.settings.search.history);
  const [value, setValue] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);
  // Reset when the pane navigates.
  useEffect(() => {
    if (!pane.search && !pane.filter) setValue("");
  }, [pane.path, pane.search, pane.filter]);

  const active = !!pane.search || !!pane.filter;
  const disabled = isSpecial(pane.path) && !pane.search;
  // Compact until used, so the location bar gets the room.
  const expanded = focused || active || !!value || advanced;

  return (
    <div
      className={`relative flex shrink-0 items-center transition-[width] duration-150 ${
        expanded ? "w-[clamp(180px,24vw,280px)]" : "w-[34px]"
      }`}
    >
      <Search size={14} className="pointer-events-none absolute left-2.5 text-faint" />
      <input
        ref={inputRef}
        className={`field selectable !h-[30px] !pl-8 ${expanded ? "!pr-14" : "cursor-pointer !pr-0 placeholder:text-transparent"}`}
        placeholder={disabled ? "Filter" : "Filter or search…"}
        title={expanded ? undefined : "Filter or search"}
        value={value}
        onFocus={() => {
          setFocused(true);
          setShowHistory(true);
        }}
        onBlur={() => {
          setFocused(false);
          setTimeout(() => setShowHistory(false), 150);
        }}
        onChange={(e) => {
          setValue(e.target.value);
          if (!pane.search) useTabs.getState().updatePane(pane.id, (p) => ({ ...p, filter: e.target.value }));
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && value.trim() && !disabled) {
            useTabs.getState().updatePane(pane.id, (p) => ({ ...p, filter: "" }));
            void runSearch(pane.id, buildQuery({ ...pane, search: null }, value.trim()));
            setShowHistory(false);
          } else if (e.key === "Escape") {
            setValue("");
            stopSearch(pane.id, true);
            useTabs.getState().updatePane(pane.id, (p) => ({ ...p, filter: "" }));
            (document.querySelector(`[data-pane="${pane.id}"]`) as HTMLElement | null)?.focus();
          } else if (e.key === "ArrowDown") {
            (document.querySelector(`[data-pane="${pane.id}"]`) as HTMLElement | null)?.focus();
          }
        }}
        aria-label="Filter or search"
      />
      <div className={`absolute right-1 items-center ${expanded ? "flex" : "hidden"}`}>
        {pane.search?.running && <Loader2 size={13} className="mr-1 animate-spin text-accent" />}
        {active && (
          <button
            className="icon-btn !h-6 !min-w-6"
            onClick={() => {
              setValue("");
              stopSearch(pane.id, true);
              useTabs.getState().updatePane(pane.id, (p) => ({ ...p, filter: "" }));
            }}
            aria-label="Clear"
          >
            <X size={13} />
          </button>
        )}
        <button className="icon-btn !h-6 !min-w-6" onMouseDown={(e) => e.preventDefault()} onClick={() => setAdvanced(true)} title="Advanced search" aria-label="Advanced search" disabled={disabled}>
          <SlidersHorizontal size={Math.min(size - 4, 14)} />
        </button>
      </div>
      {showHistory && !value && history.length > 0 && !disabled && (
        <div className="animate-pop absolute left-0 right-0 top-[34px] z-40 rounded-lg border border-line bg-raised p-1 shadow-xl">
          <div className="px-2 py-1 text-[11px] font-semibold uppercase text-faint">Recent searches</div>
          {history.slice(0, 8).map((h) => (
            <button
              key={h}
              className="menu-item"
              onMouseDown={(e) => {
                e.preventDefault();
                setValue(h);
                void runSearch(pane.id, buildQuery({ ...pane, search: null }, h));
                setShowHistory(false);
              }}
            >
              <Search size={12} className="opacity-60" /> {h}
            </button>
          ))}
          <button className="menu-item text-muted" onMouseDown={() => useSettings.getState().update((d) => void (d.search.history = []))}>
            Clear history
          </button>
        </div>
      )}
      {advanced && (
        <SearchFilters
          initial={pane.search?.query ?? buildQuery({ ...pane, search: null }, value)}
          onClose={() => setAdvanced(false)}
          onSearch={(q) => {
            setAdvanced(false);
            setValue(q.text);
            void runSearch(pane.id, q);
          }}
        />
      )}
    </div>
  );
}

function OpsButton({ size, showLabel }: { size: number; showLabel: boolean }) {
  const count = useOps((s) => s.order.filter((id) => s.jobs[id] && isActive(s.jobs[id]!)).length);
  const hasConflict = useOps((s) => s.order.some((id) => s.jobs[id]?.state === "conflict"));
  const open = useUi((u) => u.opsOpen);
  return (
    <Btn
      icon={count ? <Loader2 size={size} className="animate-spin" /> : <ArrowDownUp size={size} className="rotate-90" />}
      label="File operations"
      showLabel={showLabel}
      active={open}
      onClick={() => useUi.getState().setOpsOpen(!open)}
      badge={
        count > 0 ? (
          <span className={`absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white ${hasConflict ? "bg-warn" : "bg-accent"}`}>
            {count}
          </span>
        ) : null
      }
    />
  );
}

export function Toolbar() {
  const t = useSettings((s) => s.settings.toolbar);
  const view = useSettings((s) => s.settings.view);
  const previewOn = useSettings((s) => s.settings.previews.panelVisible);
  const hidden = useSettings((s) => s.settings.files.showHidden);
  const pane = useTabs((s) => s.activePane());
  const split = useTabs((s) => s.activeTab().split);
  const focusLoc = useUi((u) => u.focusLocation);
  const quickOpen = useUi((u) => u.quickOpen);
  const size = t.iconSize;
  const L = t.showLabels;
  const pad = t.density === "compact" ? "py-1" : t.density === "spacious" ? "py-2.5" : "py-1.5";

  const render = (id: ToolbarItemId, i: number): ReactNode => {
    switch (id) {
      case "back":
        return <Btn key={i} icon={<ArrowLeft size={size} />} label="Back" showLabel={L} onClick={() => goBack()} disabled={pane.historyIndex <= 0} />;
      case "forward":
        return (
          <Btn key={i} icon={<ArrowRight size={size} />} label="Forward" showLabel={L} onClick={() => goForward()} disabled={pane.historyIndex >= pane.history.length - 1} />
        );
      case "up":
        return <Btn key={i} icon={<ArrowUp size={size} />} label="Parent folder" showLabel={L} onClick={() => goUp()} disabled={pane.path === "/" || isSpecial(pane.path)} />;
      case "home":
        return <Btn key={i} icon={<Home size={size} />} label="Home" showLabel={L} onClick={() => goHome()} />;
      case "refresh":
        return <Btn key={i} icon={<RefreshCw size={size} />} label="Refresh" showLabel={L} onClick={() => refresh()} />;
      case "location":
        return split ? (
          <div key={i} className="flex-1" />
        ) : (
          <div key={i} className="flex min-w-[120px] flex-1">
            <LocationBar paneId={pane.id} focusSignal={focusLoc} />
          </div>
        );
      case "search":
        return <SearchBox key={i} size={size} />;
      case "newTab":
        return <Btn key={i} icon={<Plus size={size} />} label="New tab" showLabel={L} onClick={() => openTab()} />;
      case "newFolder":
        return <Btn key={i} icon={<FolderPlus size={size} />} label="New folder" showLabel={L} onClick={() => newFolder()} disabled={isSpecial(pane.path)} />;
      case "split":
        return <Btn key={i} icon={<Columns2 size={size} />} label="Split view" showLabel={L} onClick={toggleSplit} active={split} />;
      case "viewMode":
        return (
          <div key={i} className="flex items-center gap-1">
            <ViewModeSwitch size={size} />
            <SortMenu size={size} />
          </div>
        );
      case "hidden":
        return <Btn key={i} icon={hidden ? <Eye size={size} /> : <EyeOff size={size} />} label="Hidden files" showLabel={L} onClick={toggle.hidden} active={hidden} />;
      case "preview":
        return <Btn key={i} icon={<PanelRight size={size} />} label="Preview panel" showLabel={L} onClick={toggle.preview} active={previewOn} />;
      case "terminal":
        return <Btn key={i} icon={<SquareTerminal size={size} />} label="Terminal" showLabel={L} onClick={toggle.terminal} active={view.terminal} />;
      case "quickSettings":
        return (
          <div key={i} className="relative">
            <Btn icon={<SlidersHorizontal size={size} />} label="Quick settings" showLabel={L} onClick={() => useUi.getState().setQuickOpen(!quickOpen)} active={quickOpen} />
            {quickOpen && <QuickSettings onClose={() => useUi.getState().setQuickOpen(false)} />}
          </div>
        );
      case "operations":
        return <OpsButton key={i} size={size} showLabel={L} />;
      case "settings":
        return <Btn key={i} icon={<Settings size={size} />} label="Settings" showLabel={L} onClick={() => useUi.getState().openDialog({ type: "settings" })} />;
      case "spacer":
        return <div key={i} className="flex-1" />;
    }
  };

  return (
    <header className={`flex items-center gap-1 border-b border-line px-2 ${pad}`} role="toolbar" aria-label="Main toolbar">
      {t.items.map(render)}
    </header>
  );
}

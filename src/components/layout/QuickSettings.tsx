import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useRef } from "react";
import { setViewMode, toggle } from "../../actions/dispatch";
import { useSettings, type Theme, type ViewMode } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { useUi } from "../../store/ui";
import { Toggle } from "../ui/Dialog";

/** Level-1 settings: the most used toggles, one click from the toolbar. */
export function QuickSettings({ onClose }: { onClose: () => void }) {
  const s = useSettings((st) => st.settings);
  const update = useSettings((st) => st.update);
  const pane = useTabs((st) => st.activePane());
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest('[aria-label="Quick settings"]')) onClose();
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [onClose]);

  const themes: [Theme, typeof Sun, string][] = [
    ["light", Sun, "Light"],
    ["dark", Moon, "Dark"],
    ["system", Monitor, "System"],
  ];
  const Row = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) => (
    <label className="flex h-8 items-center justify-between gap-3 rounded-md px-2 hover:bg-hover">
      <span>{label}</span>
      <Toggle checked={checked} onChange={onChange} label={label} />
    </label>
  );

  const iconSize = pane.viewMode === "grid" ? s.appearance.gridIconSize : s.appearance.listIconSize;
  const [min, max, step] = pane.viewMode === "grid" ? [40, 256, 8] : [14, 40, 2];

  return (
    <div
      ref={ref}
      className="animate-pop absolute right-0 top-9 z-40 w-72 rounded-xl border border-line bg-raised p-2 shadow-xl"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="mb-2 grid grid-cols-3 gap-1 rounded-lg bg-hover p-1">
        {themes.map(([t, I, l]) => (
          <button
            key={t}
            className={`flex flex-col items-center gap-1 rounded-md py-1.5 text-[11px] ${s.appearance.theme === t ? "bg-panel text-fg shadow-sm" : "text-muted hover:text-fg"}`}
            onClick={() => update((d) => void (d.appearance.theme = t))}
          >
            <I size={16} />
            {l}
          </button>
        ))}
      </div>
      <div className="mb-2 grid grid-cols-3 gap-1">
        {(["grid", "list", "compact"] as ViewMode[]).map((m) => (
          <button key={m} className={`btn !h-7 text-[12px] ${pane.viewMode === m ? "!border-accent !text-accent" : ""}`} onClick={() => setViewMode(m)}>
            {m[0]!.toUpperCase() + m.slice(1)}
          </button>
        ))}
      </div>
      <div className="px-2 pb-2">
        <div className="mb-1 flex justify-between text-[12px] text-muted">
          <span>Icon size</span>
          <span>{iconSize}px</span>
        </div>
        <input
          type="range"
          className="w-full accent-[var(--accent)]"
          min={min}
          max={max}
          step={step}
          value={iconSize}
          onChange={(e) =>
            update((d) => {
              if (pane.viewMode === "grid") d.appearance.gridIconSize = Number(e.target.value);
              else d.appearance.listIconSize = Number(e.target.value);
            })
          }
          aria-label="Icon size"
        />
      </div>
      <Row label="Hidden files" checked={s.files.showHidden} onChange={toggle.hidden} />
      <Row label="Thumbnails" checked={s.files.showThumbnails} onChange={toggle.thumbnails} />
      <Row label="Preview panel" checked={s.previews.panelVisible} onChange={toggle.preview} />
      <Row label="Sidebar" checked={s.sidebar.visible} onChange={toggle.sidebar} />
      <Row label="Terminal" checked={s.view.terminal} onChange={toggle.terminal} />
      <Row label="Status bar" checked={s.view.statusBar} onChange={toggle.statusBar} />
      <Row label="File extensions" checked={s.files.showExtensions} onChange={toggle.extensions} />
      <div className="mt-1 border-t border-line pt-1">
        <button
          className="menu-item"
          onClick={() => {
            onClose();
            useUi.getState().openDialog({ type: "settings" });
          }}
        >
          All settings…
        </button>
      </div>
    </div>
  );
}

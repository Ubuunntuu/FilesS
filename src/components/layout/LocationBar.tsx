import { wheelToHorizontal } from "../../lib/format";
import { ChevronRight, Clock, HardDrive, Home, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../../actions/nav";
import { api } from "../../lib/ipc";
import { breadcrumbs, dirname, expandHome, join, RECENT, TRASH } from "../../lib/paths";
import { useEnv } from "../../store/env";
import { useSetting } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { useUi } from "../../store/ui";

/** Breadcrumbs that turn into an editable path field (Ctrl+L or click on empty space). */
export function LocationBar({ paneId, compact = false, focusSignal = 0 }: { paneId: string; compact?: boolean; focusSignal?: number }) {
  const path = useTabs((s) => s.findPane(paneId)?.path ?? "/");
  const home = useEnv((s) => s.home);
  const showCrumbs = useSetting((s) => s.navigation.breadcrumbs);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(path);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [sugIdx, setSugIdx] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);
  const crumbs = useMemo(() => breadcrumbs(path, home), [path, home]);
  const dragging = useUi((u) => u.dragging);

  useEffect(() => {
    if (focusSignal) {
      setEditing(true);
    }
  }, [focusSignal]);

  useEffect(() => {
    if (editing) {
      setValue(path === TRASH || path === RECENT ? "" : path);
      requestAnimationFrame(() => inputRef.current?.select());
    }
  }, [editing, path]);

  useEffect(() => {
    crumbsRef.current?.scrollTo({ left: crumbsRef.current.scrollWidth });
  }, [crumbs]);

  // Folder completion for the typed path.
  useEffect(() => {
    if (!editing) return;
    const v = expandHome(value, home);
    if (!v.startsWith("/")) {
      setSuggestions([]);
      return;
    }
    const base = v.endsWith("/") ? v : dirname(v);
    const prefix = v.endsWith("/") ? "" : v.slice(base.length + (base === "/" ? 0 : 1)).toLowerCase();
    let cancelled = false;
    const t = setTimeout(() => {
      api
        .listDir(base, prefix.startsWith("."))
        .then((l) => {
          if (cancelled) return;
          setSuggestions(
            l.entries
              .filter((e) => e.isDir && e.name.toLowerCase().startsWith(prefix))
              .map((e) => join(base, e.name))
              .sort()
              .slice(0, 8),
          );
          setSugIdx(-1);
        })
        .catch(() => setSuggestions([]));
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value, editing, home]);

  const submit = (v: string) => {
    setEditing(false);
    const target = expandHome(v.trim(), home);
    if (target && target !== path) void navigate(paneId, target);
  };

  if (editing || !showCrumbs) {
    return (
      <div className="relative min-w-0 flex-1">
        <input
          ref={inputRef}
          className="field selectable !h-[30px] font-mono !text-[12px]"
          value={editing ? value : path}
          spellCheck={false}
          onFocus={() => setEditing(true)}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setTimeout(() => setEditing(false), 120)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") submit(sugIdx >= 0 ? suggestions[sugIdx]! : value);
            else if (e.key === "Escape") {
              setEditing(false);
              (document.querySelector(`[data-pane="${paneId}"]`) as HTMLElement | null)?.focus();
            } else if (e.key === "Tab" && suggestions.length) {
              e.preventDefault();
              setValue((suggestions[Math.max(0, sugIdx)] ?? suggestions[0]!) + "/");
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSugIdx((i) => Math.min(suggestions.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSugIdx((i) => Math.max(-1, i - 1));
            }
          }}
          aria-label="Location"
        />
        {editing && suggestions.length > 0 && (
          <div className="animate-pop absolute left-0 right-0 top-[34px] z-40 overflow-hidden rounded-lg border border-line bg-raised p-1 shadow-xl">
            {suggestions.map((s, i) => (
              <button
                key={s}
                className="menu-item font-mono text-[12px]"
                data-active={i === sugIdx}
                onMouseDown={(e) => {
                  e.preventDefault();
                  submit(s);
                }}
              >
                {s}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const first = crumbs[0]!;
  const FirstIcon = path === TRASH ? Trash2 : path === RECENT ? Clock : first.path === home ? Home : HardDrive;
  return (
    <div
      className={`flex min-w-0 flex-1 items-center rounded-lg border border-line bg-raised ${compact ? "h-7" : "h-[30px]"}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          setEditing(true);
        }
      }}
    >
      <div ref={crumbsRef} className="flex min-w-0 flex-1 items-center overflow-x-auto px-1 no-scrollbar" onWheel={wheelToHorizontal} onDoubleClick={() => setEditing(true)}>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <div key={c.path} className="flex shrink-0 items-center">
              {i > 0 && <ChevronRight size={13} className="mx-0.5 text-faint" />}
              <button
                data-drop-dir={c.path !== TRASH && c.path !== RECENT ? c.path : undefined}
                className={`flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-hover ${
                  last ? "font-semibold text-fg" : "text-muted"
                } ${dragging?.over === c.path ? "bg-accent/20 ring-1 ring-accent" : ""}`}
                onClick={() => !last && navigate(paneId, c.path)}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              >
                {i === 0 && <FirstIcon size={14} />}
                {i === 0 && first.label === "/" ? null : <span className="max-w-[220px] truncate">{c.label}</span>}
              </button>
            </div>
          );
        })}
      </div>
      <button className="h-full w-6 shrink-0 cursor-text" onClick={() => setEditing(true)} aria-label="Edit location" />
    </div>
  );
}

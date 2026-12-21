import {
  AppWindow,
  Archive,
  BarChart3,
  Bookmark,
  Check,
  ChevronRight,
  Clipboard,
  ClipboardPaste,
  Columns2,
  Copy,
  CopyPlus,
  Diff,
  Eye,
  ExternalLink,
  FilePlus,
  FileUp,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Hash,
  Info,
  Link,
  Palette,
  PanelTop,
  Pencil,
  Scissors,
  SquareTerminal,
  Tag,
  Trash2,
  Undo2,
  X,
  Zap,
  ArrowUpFromLine,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildMenu, type MenuItem } from "../../actions/menus";
import { useUi } from "../../store/ui";
import { LABEL_HEX } from "../panes/FileItem";

const ICONS: Record<string, LucideIcon> = {
  open: ExternalLink,
  folderOpen: FolderOpen,
  tab: PanelTop,
  window: AppWindow,
  apps: AppWindow,
  eye: Eye,
  cut: Scissors,
  copy: Copy,
  paste: ClipboardPaste,
  rename: Pencil,
  trash: Trash2,
  trashX: Trash2,
  archive: Archive,
  extract: FileUp,
  chart: BarChart3,
  copies: CopyPlus,
  hash: Hash,
  diff: Diff,
  link: Link,
  bookmark: Bookmark,
  clipboard: Clipboard,
  palette: Palette,
  tag: Tag,
  info: Info,
  terminal: SquareTerminal,
  folderPlus: FolderPlus,
  filePlus: FilePlus,
  undo: Undo2,
  x: X,
  zap: Zap,
  columns: Columns2,
  drive: HardDrive,
  eject: ArrowUpFromLine,
};

function MenuList({ items, x, y, onDone, level = 0 }: { items: MenuItem[]; x: number; y: number; onDone: () => void; level?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ index: number; x: number; y: number } | null>(null);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + r.width > window.innerWidth - 4) nx = level ? x - r.width - 200 + 8 : window.innerWidth - r.width - 4;
    if (ny + r.height > window.innerHeight - 4) ny = Math.max(4, window.innerHeight - r.height - 4);
    setPos({ x: Math.max(4, nx), y: ny });
  }, [x, y, level]);

  useEffect(() => {
    if (level === 0) ref.current?.focus();
  }, [level]);

  const selectable = items.map((it, i) => (it.id !== "-" && !it.disabled ? i : -1)).filter((i) => i >= 0);

  const openSub = (i: number) => {
    // Look up by item index: separators are not buttons, so a positional
    // lookup among buttons would be off by one per separator above the item.
    const el = ref.current?.querySelector<HTMLElement>(`[data-mi="${i}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    setSub({ index: i, x: r.right - 4, y: r.top - 5 });
  };

  const activate = (it: MenuItem, i: number) => {
    if (it.disabled) return;
    if (it.children) return openSub(i);
    onDone();
    it.run?.();
  };

  return (
    <>
      <div
        ref={ref}
        role="menu"
        tabIndex={-1}
        className="animate-pop fixed z-[80] min-w-[220px] max-w-[340px] rounded-xl border border-line bg-raised p-1 text-[13px] shadow-2xl outline-none"
        style={{ left: pos.x, top: pos.y }}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          e.stopPropagation();
          const cur = selectable.indexOf(active);
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive(selectable[(cur + 1) % selectable.length] ?? -1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive(selectable[(cur - 1 + selectable.length) % selectable.length] ?? -1);
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            const it = items[active];
            if (it) activate(it, active);
          } else if (e.key === "ArrowRight" && items[active]?.children) {
            openSub(active);
          } else if (e.key === "Escape" || (e.key === "ArrowLeft" && level > 0)) {
            e.preventDefault();
            onDone();
          }
        }}
      >
        {items.map((it, i) =>
          it.id === "-" ? (
            <div key={`sep${i}`} className="mx-2 my-1 h-px bg-line" />
          ) : (
            <button
              key={it.id}
              data-mi={i}
              role="menuitem"
              disabled={it.disabled}
              className={`menu-item ${it.danger ? "!text-danger hover:!text-white" : ""}`}
              data-active={active === i || sub?.index === i}
              onMouseEnter={() => {
                setActive(i);
                if (it.children) openSub(i);
                else setSub(null);
              }}
              onClick={() => activate(it, i)}
            >
              <span className="flex w-4 justify-center">
                {it.checked !== undefined ? (
                  it.checked ? <Check size={14} /> : null
                ) : it.color ? (
                  <span className="h-3 w-3 rounded-full" style={{ background: LABEL_HEX[it.color] }} />
                ) : it.icon && ICONS[it.icon] ? (
                  (() => {
                    const I = ICONS[it.icon]!;
                    return <I size={15} strokeWidth={1.75} />;
                  })()
                ) : null}
              </span>
              <span className="flex-1 truncate">{it.label}</span>
              {it.hint && <span className="menu-hint">{it.hint}</span>}
              {it.children && <ChevronRight size={14} className="opacity-60" />}
            </button>
          ),
        )}
      </div>
      {sub && items[sub.index]?.children && (
        <MenuList items={items[sub.index]!.children!} x={sub.x} y={sub.y} onDone={onDone} level={level + 1} />
      )}
    </>
  );
}

export function ContextMenu() {
  const menu = useUi((u) => u.menu);
  const close = () => useUi.getState().setMenu(null);
  const items = useMemo(() => (menu ? buildMenu(menu) : []), [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[role="menu"]')) close();
    };
    const onBlur = () => close();
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [menu]);

  if (!menu || !items.length) return null;
  return <MenuList items={items} x={menu.x} y={menu.y} onDone={close} />;
}

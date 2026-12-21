import { CheckCircle2, Copy, FolderInput, Info, XCircle } from "lucide-react";
import { useEffect } from "react";
import { transfer } from "../../actions/files";
import { basename } from "../../lib/paths";
import { useSettings } from "../../store/settings";
import { useUi } from "../../store/ui";

export function Toasts() {
  const toasts = useUi((u) => u.toasts);
  const dismiss = useUi((u) => u.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-10 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="animate-pop pointer-events-auto flex max-w-[560px] items-center gap-2.5 rounded-xl border border-line bg-raised px-3.5 py-2 text-[13px] shadow-xl"
        >
          {t.kind === "success" ? (
            <CheckCircle2 size={16} className="shrink-0 text-ok" />
          ) : t.kind === "error" ? (
            <XCircle size={16} className="shrink-0 text-danger" />
          ) : (
            <Info size={16} className="shrink-0 text-accent" />
          )}
          <span className="selectable min-w-0 flex-1">{t.message}</span>
          {t.action && (
            <button
              className="btn !h-6 !px-2 text-[12px]"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Pointer-driven drag and drop between views, sidebar, breadcrumbs and tabs. */
export function DragLayer() {
  const drag = useUi((u) => u.dragging);

  useEffect(() => {
    if (!drag) return;
    const findTarget = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const bm = el?.closest("[data-bookmark-section]") as HTMLElement | null;
      if (bm) return { bookmark: bm.dataset.bookmarkSection!, dir: null as string | null };
      const d = el?.closest("[data-drop-dir]") as HTMLElement | null;
      return { bookmark: null as string | null, dir: d?.dataset.dropDir ?? null };
    };
    const move = (e: MouseEvent) => {
      const { dir, bookmark } = findTarget(e.clientX, e.clientY);
      const cur = useUi.getState().dragging;
      if (!cur) return;
      const valid = dir && !cur.paths.includes(dir) ? dir : null;
      useUi.getState().setDragging({ ...cur, over: bookmark ? `bookmark:${bookmark}` : valid, copy: e.ctrlKey, x: e.clientX, y: e.clientY });
    };
    const up = (e: MouseEvent) => {
      const cur = useUi.getState().dragging;
      useUi.getState().setDragging(null);
      if (!cur) return;
      const { dir, bookmark } = findTarget(e.clientX, e.clientY);
      if (bookmark) {
        useSettings.getState().update((d) => {
          const sec = d.sidebar.sections.find((s) => s.id === bookmark);
          if (!sec) return;
          for (const p of cur.paths) {
            if (!sec.items.some((i) => i.path === p)) sec.items.push({ id: `b${Date.now().toString(36)}${sec.items.length}`, label: basename(p), path: p, icon: "folder" });
          }
        });
        return;
      }
      if (dir && !cur.paths.includes(dir)) void transfer(cur.paths, dir, e.ctrlKey);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") useUi.getState().setDragging(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("keydown", key);
    };
    // Re-bind only when a drag starts or ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag]);

  if (!drag) return null;
  const label = drag.paths.length === 1 ? basename(drag.paths[0]!) : `${drag.paths.length} items`;
  const action = drag.over?.startsWith("bookmark:") ? "Add bookmark" : drag.over ? (drag.copy ? `Copy to ${basename(drag.over)}` : `Move to ${basename(drag.over)}`) : null;
  return (
    <div className="pointer-events-none fixed z-[70]" style={{ left: drag.x + 14, top: drag.y + 10 }}>
      <div className="flex items-center gap-2 rounded-lg border border-line bg-raised/95 px-2.5 py-1.5 text-[12px] shadow-xl">
        {drag.copy ? <Copy size={13} className="text-accent" /> : <FolderInput size={13} className="text-accent" />}
        <span className="max-w-[240px] truncate font-medium">{label}</span>
        {action && <span className="text-muted">→ {action}</span>}
      </div>
      {!action && <div className="mt-1 pl-1 text-[10px] text-faint">Hold Ctrl to copy</div>}
    </div>
  );
}

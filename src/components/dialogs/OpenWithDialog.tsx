import { AppWindow, Loader2, Search, Star } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, assetUrl, AppError } from "../../lib/ipc";
import type { AppsForMime, DesktopApp } from "../../lib/types";
import { useUi } from "../../store/ui";
import { Dialog } from "../ui/Dialog";

export function AppIcon({ app, size = 24 }: { app: DesktopApp; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (app.iconPath && !failed) {
    return <img src={assetUrl(app.iconPath)} width={size} height={size} alt="" className="shrink-0 object-contain" onError={() => setFailed(true)} draggable={false} />;
  }
  return <AppWindow size={size} className="shrink-0 text-muted" strokeWidth={1.5} />;
}

/** Choose an application for the selection; optionally make it the default for the type. */
export function OpenWithDialog({ paths, mime, onClose }: { paths: string[]; mime: string; onClose: () => void }) {
  const [data, setData] = useState<AppsForMime | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [makeDefault, setMakeDefault] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .appsForMime(mime)
      .then((d) => {
        setData(d);
        setChosen(d.defaultId ?? d.recommended[0]?.id ?? null);
      })
      .catch((e: AppError) => setErr(e.message));
  }, [mime]);

  const q = query.trim().toLowerCase();
  const filter = (l: DesktopApp[]) => (q ? l.filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)) : l);
  const rec = useMemo(() => filter(data?.recommended ?? []), [data, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const other = useMemo(() => filter(data?.other ?? []), [data, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async () => {
    if (!chosen) return;
    try {
      if (makeDefault) await api.setDefaultApp(mime, chosen);
      await api.openWith(chosen, paths);
      onClose();
    } catch (e) {
      setErr((e as AppError).message);
    }
  };

  const item = (a: DesktopApp) => (
    <button
      key={a.id}
      className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left ${chosen === a.id ? "bg-accent text-accent-fg" : "hover:bg-hover"}`}
      onClick={() => setChosen(a.id)}
      onDoubleClick={() => {
        setChosen(a.id);
        void open();
      }}
    >
      <AppIcon app={a} />
      <span className="min-w-0 flex-1 truncate">{a.name}</span>
      {data?.defaultId === a.id && <Star size={13} className={chosen === a.id ? "" : "text-warn"} fill="currentColor" />}
    </button>
  );

  return (
    <Dialog
      title="Open with"
      icon={<AppWindow size={16} />}
      onClose={onClose}
      width={480}
      height={420}
      footer={
        <>
          <label className="mr-auto flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" className="accent-[var(--accent)]" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
            Always use for <code className="kbd">{mime}</code>
          </label>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!chosen} onClick={open}>
            Open
          </button>
        </>
      }
    >
      <div className="relative mb-3">
        <Search size={14} className="absolute left-2.5 top-2 text-faint" />
        <input className="field selectable !pl-8" placeholder="Search applications" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {err && <div className="mb-2 text-[12px] text-danger">{err}</div>}
      {!data && !err && <Loader2 className="mx-auto mt-10 animate-spin text-faint" />}
      {data && (
        <>
          {rec.length > 0 && <div className="mb-1 px-1 text-[11px] font-semibold uppercase text-faint">Recommended</div>}
          {rec.map(item)}
          {other.length > 0 && <div className="mb-1 mt-3 px-1 text-[11px] font-semibold uppercase text-faint">Other applications</div>}
          {other.map(item)}
        </>
      )}
    </Dialog>
  );
}

export function useToast() {
  return useUi.getState().toast;
}

import { Files, Info, Loader2, Lock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { reloadPanesShowing } from "../../actions/nav";
import { api, AppError } from "../../lib/ipc";
import { formatBytes, formatDateFull, kindLabel } from "../../lib/format";
import { dirname } from "../../lib/paths";
import type { FileProperties, SizeInfo } from "../../lib/types";
import { useSettings } from "../../store/settings";
import { useUi } from "../../store/ui";
import { Dialog } from "../ui/Dialog";
import { FileIcon } from "../ui/FileIcon";

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex gap-4 py-1.5">
      <div className="w-32 shrink-0 text-muted">{k}</div>
      <div className={`selectable min-w-0 flex-1 break-all ${mono ? "font-mono text-[12px]" : ""}`}>{v}</div>
    </div>
  );
}

const WHO = [
  ["Owner", 6],
  ["Group", 3],
  ["Others", 0],
] as const;
const BITS = [
  ["Read", 4],
  ["Write", 2],
  ["Execute", 1],
] as const;

function PermissionsEditor({ props, onChange }: { props: FileProperties; onChange: (p: FileProperties) => void }) {
  const [mode, setMode] = useState(parseInt(props.permissionsOctal, 8));
  const [recursive, setRecursive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const warn = useSettings((s) => s.settings.advanced.permissionWarnings);
  const original = parseInt(props.permissionsOctal, 8);
  const isDir = props.entry.isDir;
  const symbolic = (m: number) =>
    WHO.map(([, sh]) => BITS.map(([l, b]) => ((m >> sh) & b ? l[0]!.toLowerCase() : "-")).join("")).join("");
  const apply = async () => {
    setBusy(true);
    setErr(null);
    try {
      const p = await api.setPermissions(props.entry.path, mode, recursive);
      onChange(p);
      reloadPanesShowing([dirname(props.entry.path)]);
      useUi.getState().toast("Permissions updated", "success");
    } catch (e) {
      setErr((e as AppError).message);
    } finally {
      setBusy(false);
    }
  };
  const risky = warn && ((mode & 0o002) !== 0 || (!isDir && (mode & 0o400) === 0));
  return (
    <div>
      {!props.canChmod && (
        <div className="mb-3 flex items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-[12px]">
          <Lock size={14} className="text-warn" />
          Only the owner ({props.owner}) can change these permissions. FilesS never elevates privileges.
        </div>
      )}
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-[11px] uppercase text-faint">
            <th className="py-1 text-left font-semibold" />
            {BITS.map(([l]) => (
              <th key={l} className="py-1 font-semibold">
                {isDir && l === "Execute" ? "Enter" : isDir && l === "Read" ? "List" : l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WHO.map(([who, shift]) => (
            <tr key={who} className="border-t border-line">
              <td className="py-2">
                {who}
                <span className="ml-1.5 text-faint">{who === "Owner" ? props.owner : who === "Group" ? props.group : ""}</span>
              </td>
              {BITS.map(([l, bit]) => {
                const m = bit << shift;
                return (
                  <td key={l} className="py-2 text-center">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--accent)]"
                      checked={(mode & m) !== 0}
                      disabled={!props.canChmod}
                      onChange={(e) => setMode(e.target.checked ? mode | m : mode & ~m)}
                      aria-label={`${who} ${l}`}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex items-center gap-4 text-[12px]">
        <span>
          Symbolic: <code className="kbd">{symbolic(mode)}</code>
        </span>
        <span>
          Octal:{" "}
          <input
            className="field !inline-block !h-6 !w-16 font-mono !text-[12px]"
            value={(mode & 0o7777).toString(8).padStart(4, "0")}
            disabled={!props.canChmod}
            onChange={(e) => {
              const v = parseInt(e.target.value || "0", 8);
              if (!isNaN(v) && v <= 0o7777) setMode(v);
            }}
            aria-label="Octal permissions"
          />
        </span>
      </div>
      {isDir && props.canChmod && (
        <label className="mt-3 flex items-center gap-2 text-[12px]">
          <input type="checkbox" className="accent-[var(--accent)]" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
          Apply to all contained files and folders (folders keep their “Enter” permission)
        </label>
      )}
      {risky && <div className="mt-2 text-[12px] text-warn">Warning: this makes the item writable by everyone or unreadable by its owner.</div>}
      {err && <div className="mt-2 text-[12px] text-danger">{err}</div>}
      {props.canChmod && (
        <div className="mt-3 flex justify-end gap-2">
          <button className="btn" disabled={mode === original && !recursive} onClick={() => setMode(original)}>
            Reset
          </button>
          <button className="btn btn-primary" disabled={busy || (mode === original && !recursive)} onClick={apply}>
            Apply
          </button>
        </div>
      )}
    </div>
  );
}

export function PropertiesDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const [props, setProps] = useState<FileProperties[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"general" | "permissions">("general");
  const [size, setSize] = useState<SizeInfo | null>(null);
  const [sizeTask, setSizeTask] = useState<number | null>(null);

  useEffect(() => {
    Promise.all(paths.slice(0, 500).map((p) => api.properties(p)))
      .then(setProps)
      .catch((e: AppError) => setErr(e.message));
  }, [paths]);

  // Folder sizes are computed in the background and can be cancelled.
  const hasDirs = props?.some((p) => p.entry.isDir) ?? false;
  useEffect(() => {
    if (!props || !hasDirs) return;
    let live = true;
    const dirs = props.filter((p) => p.entry.isDir);
    const totals: SizeInfo[] = [];
    const ids: number[] = [];
    (async () => {
      for (const d of dirs) {
        const t = api.folderSize(d.entry.path, (data) => {
          if (!live) return;
          const cur = data as SizeInfo;
          setSize(sum([...totals, cur], false));
        });
        void t.id.then((id) => {
          ids.push(id);
          if (live) setSizeTask(id);
        });
        const res = (await t.done.catch(() => null)) as SizeInfo | null;
        if (!live) return;
        if (res && (res as unknown as { cancelled?: boolean }).cancelled) return;
        if (res) totals.push(res);
      }
      if (live) {
        setSize(sum(totals, true));
        setSizeTask(null);
      }
    })();
    return () => {
      live = false;
      ids.forEach((id) => void api.cancelTask(id));
    };
  }, [props, hasDirs]);

  const single = props?.length === 1 ? props[0]! : null;
  const fileBytes = useMemo(() => props?.filter((p) => !p.entry.isDir).reduce((a, p) => a + p.entry.size, 0) ?? 0, [props]);

  return (
    <Dialog
      title={single ? `${single.entry.name} — Properties` : `${paths.length} items — Properties`}
      icon={<Info size={16} />}
      onClose={onClose}
      width={540}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      }
    >
      {err && <div className="text-danger">{err}</div>}
      {!props && !err && <Loader2 className="mx-auto animate-spin text-faint" />}
      {props && (
        <>
          <div className="mb-3 flex items-center gap-3">
            {single ? (
              <FileIcon entry={single.entry} size={52} thumbnails thumbSize={128} video pdf />
            ) : (
              <Files size={44} strokeWidth={1.25} className="text-accent" />
            )}
            <div className="min-w-0">
              <div className="selectable truncate text-[15px] font-semibold">{single ? single.entry.name : `${props.length} items`}</div>
              <div className="text-muted">{single ? (single.entry.isDir ? "Folder" : kindLabel(single.entry.kind, single.entry.mime, single.entry.name)) : "Multiple items"}</div>
            </div>
          </div>
          {single && (
            <div className="mb-3 flex gap-1 rounded-lg bg-hover p-0.5">
              {(["general", "permissions"] as const).map((t) => (
                <button
                  key={t}
                  className={`flex-1 rounded-md py-1 text-[12.5px] ${tab === t ? "bg-panel font-medium shadow-sm" : "text-muted"}`}
                  onClick={() => setTab(t)}
                >
                  {t === "general" ? "General" : "Permissions"}
                </button>
              ))}
            </div>
          )}
          {tab === "general" || !single ? (
            <div className="divide-y divide-line/60">
              {single && <Row k="Location" v={single.entry.path} mono />}
              {single && <Row k="MIME type" v={single.entry.mime} mono />}
              {single?.symlinkTarget != null && <Row k="Link target" v={single.symlinkTarget + (single.entry.brokenLink ? " (missing)" : "")} mono />}
              <Row
                k="Size"
                v={
                  hasDirs ? (
                    size ? (
                      <span>
                        {formatBytes(size.apparent + fileBytes)} ({(size.apparent + fileBytes).toLocaleString()} bytes)
                        <span className="text-muted">
                          {" "}
                          — {size.files.toLocaleString()} files, {Math.max(0, size.dirs - props.filter((p) => p.entry.isDir).length).toLocaleString()} folders
                        </span>
                        {sizeTask !== null && <Loader2 size={12} className="ml-2 inline animate-spin text-accent" />}
                        {size.errors > 0 && <span className="text-warn"> ({size.errors} unreadable)</span>}
                      </span>
                    ) : (
                      <span className="text-muted">
                        Calculating… <Loader2 size={12} className="inline animate-spin" />
                      </span>
                    )
                  ) : (
                    `${formatBytes(fileBytes)} (${fileBytes.toLocaleString()} bytes)`
                  )
                }
              />
              {single && <Row k="Disk usage" v={single.entry.isDir && size ? formatBytes(size.disk) : formatBytes(single.diskUsage)} />}
              {single && <Row k="Created" v={formatDateFull(single.entry.created)} />}
              {single && <Row k="Modified" v={formatDateFull(single.entry.modified)} />}
              {single && <Row k="Accessed" v={formatDateFull(single.entry.accessed)} />}
              {single && <Row k="Owner" v={`${single.owner} (uid ${single.entry.uid})`} />}
              {single && <Row k="Group" v={`${single.group} (gid ${single.entry.gid})`} />}
              {single && (
                <Row
                  k="Permissions"
                  v={
                    <span>
                      <code className="kbd">{single.permissionsSymbolic}</code> <code className="kbd">{single.permissionsOctal}</code>
                      <span className="ml-2 text-muted">
                        {single.readable ? "readable" : "not readable"}, {single.writable ? "writable" : "read-only"} for you
                      </span>
                    </span>
                  }
                />
              )}
              {single && <Row k="Inode" v={`${single.inode} (${single.hardLinks} link${single.hardLinks === 1 ? "" : "s"})`} />}
            </div>
          ) : (
            <PermissionsEditor props={single} onChange={(p) => setProps([p])} />
          )}
        </>
      )}
    </Dialog>
  );
}

function sum(list: SizeInfo[], complete: boolean): SizeInfo {
  return list.reduce(
    (a, b) => ({ ...a, apparent: a.apparent + b.apparent, disk: a.disk + b.disk, files: a.files + b.files, dirs: a.dirs + b.dirs, errors: a.errors + b.errors }),
    { path: "", apparent: 0, disk: 0, files: 0, dirs: 0, errors: 0, complete },
  );
}

import { BarChart3, Check, CopyPlus, Diff, Folder, Hash, Loader2, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { startJob } from "../../actions/files";
import { navigate, activePaneId } from "../../actions/nav";
import { copyText } from "../../lib/clipboard";
import { api, AppError } from "../../lib/ipc";
import { formatBytes } from "../../lib/format";
import { basename, dirname } from "../../lib/paths";
import type { Comparison, DistributionItem, DuplicateGroup, SizeInfo } from "../../lib/types";
import { useUi } from "../../store/ui";
import { Dialog, Field, ProgressBar } from "../ui/Dialog";

const toast = (m: string, k: "info" | "success" | "error" = "info") => useUi.getState().toast(m, k);

export function ChecksumDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [algo, setAlgo] = useState<"sha256" | "sha512" | "md5">("sha256");
  const [hash, setHash] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [compare, setCompare] = useState("");
  const task = useRef<number | null>(null);

  useEffect(() => {
    setHash(null);
    setErr(null);
    setProgress(0);
    let live = true;
    const t = api.checksum(path, algo, (d) => {
      const p = d as { done: number; total: number };
      if (live) setProgress(p.total ? p.done / p.total : 1);
    });
    void t.id.then((id) => (task.current = id));
    t.done.then((r) => live && setHash(r.hash)).catch((e: AppError) => live && setErr(e.message));
    return () => {
      live = false;
      if (task.current != null) void api.cancelTask(task.current);
    };
  }, [path, algo]);

  const cmp = compare.trim().toLowerCase();
  const match = cmp && hash ? cmp === hash : null;

  return (
    <Dialog title={`Checksum — ${basename(path)}`} icon={<Hash size={16} />} onClose={onClose} width={560} footer={<button className="btn btn-primary" onClick={onClose}>Close</button>}>
      <div className="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-hover p-0.5">
        {(["sha256", "sha512", "md5"] as const).map((a) => (
          <button key={a} className={`rounded-md py-1 text-[12px] uppercase ${algo === a ? "bg-panel font-medium shadow-sm" : "text-muted"}`} onClick={() => setAlgo(a)}>
            {a.replace("sha", "SHA-")}
          </button>
        ))}
      </div>
      {err ? (
        <div className="text-danger">{err}</div>
      ) : hash ? (
        <div className="flex items-start gap-2">
          <code className="selectable flex-1 break-all rounded-lg border border-line bg-bg p-2.5 font-mono text-[12px]">{hash}</code>
          <button className="btn" onClick={() => copyText(hash).then(() => toast("Checksum copied", "success"))}>
            Copy
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <ProgressBar value={progress} />
          <span className="text-[12px] text-muted">Calculating… {Math.round(progress * 100)}%</span>
        </div>
      )}
      <div className="mt-4">
        <Field label="Compare with a known checksum">
          <input className="field selectable font-mono text-[12px]" value={compare} onChange={(e) => setCompare(e.target.value)} placeholder="Paste checksum here" />
        </Field>
        {match !== null && (
          <div className={`mt-2 flex items-center gap-1.5 text-[12.5px] font-medium ${match ? "text-ok" : "text-danger"}`}>
            {match ? <Check size={15} /> : <X size={15} />}
            {match ? "Checksums match" : "Checksums do NOT match"}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function DuplicatesDialog({ roots, onClose }: { roots: string[]; onClose: () => void }) {
  const [minKb, setMinKb] = useState(1);
  const [hidden, setHidden] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ phase: string; scanned: number; candidates: number; hashed: number } | null>(null);
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const task = useRef<number | null>(null);

  useEffect(() => () => void (task.current != null && api.cancelTask(task.current)), []);

  const start = () => {
    setRunning(true);
    setGroups(null);
    setErr(null);
    setChecked(new Set());
    const t = api.findDuplicates(roots, minKb * 1024, hidden, (d) => setProgress(d as typeof progress));
    void t.id.then((id) => (task.current = id));
    t.done
      .then((g) => {
        if (Array.isArray(g)) setGroups(g as DuplicateGroup[]);
      })
      .catch((e: AppError) => setErr(e.message))
      .finally(() => {
        setRunning(false);
        task.current = null;
      });
  };

  const wasted = useMemo(() => (groups ?? []).reduce((a, g) => a + g.size * (g.paths.length - 1), 0), [groups]);

  // Never deletes automatically: the user picks copies and they go to the trash.
  const trashChecked = async () => {
    const paths = [...checked];
    const id = await startJob({ type: "trash", paths });
    if (id !== null) {
      setGroups((gs) => (gs ?? []).map((g) => ({ ...g, paths: g.paths.filter((p) => !checked.has(p)) })).filter((g) => g.paths.length > 1));
      setChecked(new Set());
    }
  };

  const selectAllButFirst = () => {
    const s = new Set<string>();
    for (const g of groups ?? []) g.paths.slice(1).forEach((p) => s.add(p));
    setChecked(s);
  };

  return (
    <Dialog
      title="Find duplicate files"
      icon={<CopyPlus size={16} />}
      onClose={onClose}
      width={720}
      height={480}
      footer={
        <>
          {groups && (
            <span className="mr-auto text-[12px] text-muted">
              {groups.length} groups — {formatBytes(wasted)} reclaimable
            </span>
          )}
          {groups && groups.length > 0 && (
            <button className="btn" onClick={selectAllButFirst}>
              Select all but one in each group
            </button>
          )}
          {checked.size > 0 && (
            <button className="btn btn-danger" onClick={trashChecked}>
              <Trash2 size={14} /> Move {checked.size} to Trash
            </button>
          )}
          <button className="btn btn-primary" onClick={running ? () => task.current != null && api.cancelTask(task.current) : start}>
            {running ? "Stop" : groups ? "Scan Again" : "Scan"}
          </button>
        </>
      }
    >
      <div className="mb-3 flex items-end gap-3">
        <div className="min-w-0 flex-1 truncate text-[12px] text-muted">
          In: <span className="font-mono">{roots.join(", ")}</span>
        </div>
        <label className="flex items-center gap-2 text-[12px]">
          Min size (KB)
          <input type="number" min={0} className="field !h-7 !w-20" value={minKb} onChange={(e) => setMinKb(Math.max(0, Number(e.target.value)))} />
        </label>
        <label className="flex items-center gap-2 text-[12px]">
          <input type="checkbox" className="accent-[var(--accent)]" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hidden files
        </label>
      </div>
      {running && progress && (
        <div className="mb-3 flex flex-col gap-1.5">
          <ProgressBar value={progress.candidates ? progress.hashed / progress.candidates : 0} indeterminate={progress.phase === "scanning"} />
          <span className="text-[12px] text-muted">
            {progress.phase === "scanning" ? `Scanning… ${progress.scanned.toLocaleString()} files` : `Verifying with SHA-256… ${progress.hashed} of ${progress.candidates} candidates`}
          </span>
        </div>
      )}
      {err && <div className="text-danger">{err}</div>}
      {groups && groups.length === 0 && <div className="py-10 text-center text-muted">No duplicates found.</div>}
      <div className="space-y-2">
        {groups?.map((g) => (
          <div key={g.hash} className="rounded-lg border border-line">
            <div className="flex items-center gap-2 border-b border-line bg-bg/50 px-3 py-1.5 text-[12px]">
              <span className="font-medium">{g.paths.length} identical files</span>
              <span className="text-muted">— {formatBytes(g.size)} each</span>
              <code className="ml-auto truncate text-[10.5px] text-faint">{g.hash.slice(0, 16)}…</code>
            </div>
            {g.paths.map((p) => (
              <label key={p} className="flex items-center gap-2.5 px-3 py-1 hover:bg-hover">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={checked.has(p)}
                  onChange={(e) =>
                    setChecked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(p);
                      else n.delete(p);
                      return n;
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={p}>
                  {p}
                </span>
                <button
                  className="icon-btn !h-6 !min-w-6"
                  title="Show in folder"
                  onClick={() => {
                    void navigate(activePaneId(), dirname(p), [p]);
                    onClose();
                  }}
                >
                  <Folder size={13} />
                </button>
              </label>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

export function CompareDialog({ a, b, onClose }: { a: string; b: string; onClose: () => void }) {
  const [c, setC] = useState<Comparison | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [onlyChanges, setOnlyChanges] = useState(true);
  useEffect(() => {
    api.compareFiles(a, b).then(setC).catch((e: AppError) => setErr(e.message));
  }, [a, b]);
  const lines = useMemo(() => {
    if (!c) return [];
    if (!onlyChanges) return c.lines;
    // Keep 2 lines of context around changes.
    const keep = new Set<number>();
    c.lines.forEach((l, i) => {
      if (l.tag !== "equal") for (let k = i - 2; k <= i + 2; k++) keep.add(k);
    });
    return c.lines.filter((_, i) => keep.has(i));
  }, [c, onlyChanges]);
  return (
    <Dialog title="Compare files" icon={<Diff size={16} />} onClose={onClose} width={820} height={520} footer={<button className="btn btn-primary" onClick={onClose}>Close</button>}>
      <div className="mb-3 grid grid-cols-2 gap-2 text-[12px]">
        <div className="truncate rounded-md bg-danger/10 px-2 py-1 font-mono" title={a}>
          − {a} {c && `(${formatBytes(c.sizeA)})`}
        </div>
        <div className="truncate rounded-md bg-ok/10 px-2 py-1 font-mono" title={b}>
          + {b} {c && `(${formatBytes(c.sizeB)})`}
        </div>
      </div>
      {err && <div className="text-danger">{err}</div>}
      {!c && !err && <Loader2 className="mx-auto mt-10 animate-spin text-faint" />}
      {c && c.identical && <div className="py-8 text-center font-medium text-ok">The files are identical (SHA-256 verified).</div>}
      {c && !c.identical && !c.text && <div className="py-8 text-center text-muted">The files differ. They are binary or too large for a line-by-line comparison.</div>}
      {c && !c.identical && c.text && (
        <>
          <label className="mb-2 flex items-center gap-2 text-[12px]">
            <input type="checkbox" className="accent-[var(--accent)]" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} /> Only show changes with context
          </label>
          <div className="selectable overflow-auto rounded-lg border border-line bg-bg font-mono text-[11.5px] leading-[1.55]">
            {lines.map((l, i) => (
              <div
                key={i}
                className={`grid grid-cols-[44px_44px_14px_1fr] ${l.tag === "insert" ? "bg-ok/12 text-fg" : l.tag === "delete" ? "bg-danger/12 text-fg" : "text-muted"}`}
              >
                <span className="pr-2 text-right text-faint">{l.oldLine ?? ""}</span>
                <span className="pr-2 text-right text-faint">{l.newLine ?? ""}</span>
                <span>{l.tag === "insert" ? "+" : l.tag === "delete" ? "−" : " "}</span>
                <span className="whitespace-pre-wrap break-all">{l.text || " "}</span>
              </div>
            ))}
          </div>
          {c.truncated && <div className="mt-1 text-[11px] text-faint">Diff truncated.</div>}
        </>
      )}
    </Dialog>
  );
}

export function AnalyzeDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const [size, setSize] = useState<SizeInfo | null>(null);
  const [items, setItems] = useState<DistributionItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const task = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    const t = api.folderSize(path, (d) => live && setSize(d as SizeInfo));
    void t.id.then((id) => (task.current = id));
    t.done.then((d) => live && setSize(d as SizeInfo)).catch((e: AppError) => live && setErr(e.message));
    api
      .distribution(path)
      .then((d) => live && setItems(d))
      .catch((e: AppError) => live && setErr(e.message));
    return () => {
      live = false;
      if (task.current != null) void api.cancelTask(task.current);
    };
  }, [path]);

  const total = items?.reduce((a, i) => a + i.size, 0) ?? 0;
  const colors = ["var(--accent)", "#e5a00d", "#d6409f", "#12a594", "#8e4ec6", "#3e63dd", "#f76b15", "#30a46c"];

  return (
    <Dialog title={`Storage — ${basename(path) || "/"}`} icon={<BarChart3 size={16} />} onClose={onClose} width={620} height={480} footer={<button className="btn btn-primary" onClick={onClose}>Close</button>}>
      <div className="mb-4 grid grid-cols-3 gap-2">
        {[
          ["Total size", size ? formatBytes(size.apparent) : "…"],
          ["On disk", size ? formatBytes(size.disk) : "…"],
          ["Contents", size ? `${size.files.toLocaleString()} files, ${Math.max(0, size.dirs - 1).toLocaleString()} folders` : "…"],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-line bg-bg p-2.5">
            <div className="text-[11px] text-muted">{k}</div>
            <div className="text-[14px] font-semibold">
              {v}
              {size && !size.complete && <Loader2 size={12} className="ml-1.5 inline animate-spin text-accent" />}
            </div>
          </div>
        ))}
      </div>
      {err && <div className="text-danger">{err}</div>}
      {!items && !err && (
        <div className="flex items-center gap-2 text-muted">
          <Loader2 size={14} className="animate-spin" /> Measuring folders…
        </div>
      )}
      {items && total > 0 && (
        <>
          <div className="mb-3 flex h-3 overflow-hidden rounded-full">
            {items.slice(0, 8).map((it, i) => (
              <div key={it.path} style={{ width: `${(it.size / total) * 100}%`, background: colors[i] }} title={`${it.name}: ${formatBytes(it.size)}`} />
            ))}
            <div className="flex-1 bg-hover" />
          </div>
          <div className="space-y-0.5">
            {items.slice(0, 200).map((it, i) => (
              <button
                key={it.path}
                className="grid w-full grid-cols-[14px_1fr_80px_90px] items-center gap-3 rounded-md px-2 py-1 text-left hover:bg-hover"
                onClick={() => {
                  if (it.isDir) {
                    void navigate(activePaneId(), it.path);
                    onClose();
                  }
                }}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: i < 8 ? colors[i] : "var(--line)" }} />
                <span className="truncate">{it.name}</span>
                <span className="text-right text-[12px] tabular-nums text-muted">{((it.size / total) * 100).toFixed(1)}%</span>
                <span className="text-right text-[12px] tabular-nums">{formatBytes(it.size)}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {items && total === 0 && <div className="py-6 text-center text-muted">This folder is empty.</div>}
    </Dialog>
  );
}

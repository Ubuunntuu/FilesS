import { Archive, File, Folder, KeyRound, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { startJob, suggestArchiveName } from "../../actions/files";
import { api, AppError } from "../../lib/ipc";
import { formatBytes } from "../../lib/format";
import { basename, join } from "../../lib/paths";
import type { ArchiveFormat, ArchiveInfo } from "../../lib/types";
import { useSettings } from "../../store/settings";
import { useUi } from "../../store/ui";
import { Dialog, Field } from "../ui/Dialog";

const FORMATS: { id: ArchiveFormat; label: string; ext: string; password: boolean }[] = [
  { id: "zip", label: "ZIP", ext: ".zip", password: true },
  { id: "sevenZ", label: "7-Zip", ext: ".7z", password: true },
  { id: "tarGz", label: "TAR.GZ", ext: ".tar.gz", password: false },
  { id: "tar", label: "TAR (uncompressed)", ext: ".tar", password: false },
];

export function CompressDialog({ paths, dir, onClose }: { paths: string[]; dir: string; onClose: () => void }) {
  const adv = useSettings((s) => s.settings.advanced);
  const [format, setFormat] = useState<ArchiveFormat>(adv.archiveFormat);
  const fmt = FORMATS.find((f) => f.id === format)!;
  const [name, setName] = useState(() => suggestArchiveName(paths, dir, fmt.ext));
  const [level, setLevel] = useState(adv.archiveLevel);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    // Swap the extension when the format changes.
    setName((n) => {
      const base = FORMATS.reduce((acc, f) => (acc.toLowerCase().endsWith(f.ext) ? acc.slice(0, -f.ext.length) : acc), n);
      return base + fmt.ext;
    });
  }, [fmt.ext]);

  const submit = async () => {
    if (!name.trim() || name.includes("/")) return setErr("Enter a valid file name");
    if (password && password !== confirm) return setErr("The passwords do not match");
    const id = await startJob({
      type: "compress",
      sources: paths,
      output: join(dir, name.trim()),
      format,
      level,
      password: fmt.password && password ? password : null,
    });
    if (id !== null) {
      useSettings.getState().update((d) => {
        d.advanced.archiveFormat = format;
        d.advanced.archiveLevel = level;
      });
      onClose();
    }
  };

  return (
    <Dialog
      title="Compress"
      icon={<Archive size={16} />}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit}>
            Create Archive
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="text-muted">{paths.length === 1 ? `“${basename(paths[0]!)}”` : `${paths.length} items`}</div>
        <Field label="Archive name">
          <input className="field selectable" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Format">
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-hover p-0.5">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`rounded-md py-1 text-[12px] ${format === f.id ? "bg-panel font-medium shadow-sm" : "text-muted"}`}
                onClick={() => setFormat(f.id)}
              >
                {f.label.split(" ")[0]}
              </button>
            ))}
          </div>
        </Field>
        {format !== "tar" && (
          <Field label={`Compression level: ${level} (${level === 0 ? "store only" : level <= 3 ? "fast" : level <= 6 ? "balanced" : "smallest"})`}>
            <input type="range" min={0} max={9} value={level} onChange={(e) => setLevel(Number(e.target.value))} className="accent-[var(--accent)]" />
          </Field>
        )}
        {fmt.password ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Password (optional)" hint={format === "zip" ? "AES-256 encryption" : "AES-256, file names included"}>
              <input type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Confirm password">
              <input type="password" className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={!password} autoComplete="new-password" />
            </Field>
          </div>
        ) : (
          <div className="text-[12px] text-faint">TAR archives do not support passwords.</div>
        )}
        {err && <div className="text-[12px] text-danger">{err}</div>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** Starts an extraction; asks for a password when the archive needs one. */
export function ExtractDialog({ archive, dir, intoFolder, onClose }: { archive: string; dir: string; intoFolder: boolean; onClose: () => void }) {
  const [info, setInfo] = useState<ArchiveInfo | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Guard: start at most one job per dialog, whatever re-renders happen.
    if (started.current) return;
    started.current = true;
    api
      .archiveList(archive, null)
      .then((i) => {
        setInfo(i);
        if (i.encrypted) setNeedsPassword(true);
        else {
          // Nothing to ask: start right away.
          void startJob({ type: "extract", archive, dest: dir, password: null, intoFolder }).then(() => onClose());
        }
      })
      .catch((e: AppError) => {
        if (e.kind === "password" || /password|encrypt/i.test(e.message)) setNeedsPassword(true);
        else setErr(e.message);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archive]);

  if (!needsPassword && !err) {
    return (
      <Dialog title="Extract" onClose={onClose} width={360}>
        <div className="flex items-center gap-2 text-muted">
          <Loader2 size={16} className="animate-spin" /> Reading archive…
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={`Extract “${basename(archive)}”`}
      icon={<KeyRound size={16} />}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          {needsPassword && (
            <button
              className="btn btn-primary"
              onClick={async () => {
                const id = await startJob({ type: "extract", archive, dest: dir, password, intoFolder });
                if (id !== null) onClose();
              }}
            >
              Extract
            </button>
          )}
        </>
      }
    >
      {err ? (
        <div className="text-danger">{err}</div>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const id = await startJob({ type: "extract", archive, dest: dir, password, intoFolder });
            if (id !== null) onClose();
          }}
        >
          <Field label="This archive is password-protected" hint={info ? `${info.fileCount} files` : undefined}>
            <input type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
        </form>
      )}
    </Dialog>
  );
}

const FORMAT_NAME: Record<ArchiveInfo["format"], string> = {
  zip: "ZIP",
  tar: "TAR",
  tarGz: "TAR.GZ",
  sevenZ: "7-Zip",
  rar: "RAR",
  external: "Archive",
};

/** Read-only archive browser with extraction shortcuts. */
export function ArchiveBrowser({ path, onClose }: { path: string; onClose: () => void }) {
  const [info, setInfo] = useState<ArchiveInfo | null>(null);
  const [password, setPassword] = useState("");
  const [needPw, setNeedPw] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [prefix, setPrefix] = useState("");

  const load = (pw: string | null) => {
    setErr(null);
    api
      .archiveList(path, pw)
      .then((i) => {
        setInfo(i);
        setNeedPw(false);
      })
      .catch((e: AppError) => {
        if (e.kind === "password" || /password/i.test(e.message)) setNeedPw(true);
        else setErr(e.message);
      });
  };
  useEffect(() => load(null), [path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Show one directory level at a time.
  const view = useMemo(() => {
    if (!info) return [];
    const seen = new Map<string, { name: string; isDir: boolean; size: number; count: number }>();
    for (const it of info.items) {
      const n = it.name.replace(/^\.\//, "");
      if (!n.startsWith(prefix) || n === prefix) continue;
      const rest = n.slice(prefix.length);
      const [head, ...tail] = rest.split("/");
      if (!head) continue;
      const isDir = tail.length > 0 || it.isDir;
      const cur = seen.get(head) ?? { name: head, isDir, size: 0, count: 0 };
      cur.size += it.size;
      cur.count += 1;
      cur.isDir = cur.isDir || isDir;
      seen.set(head, cur);
    }
    return [...seen.values()].sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  }, [info, prefix]);

  const extract = async (intoFolder: boolean) => {
    const dir = path.slice(0, path.lastIndexOf("/")) || "/";
    const id = await startJob({ type: "extract", archive: path, dest: dir, password: password || null, intoFolder });
    if (id !== null) {
      useUi.getState().toast("Extraction started", "info");
      onClose();
    }
  };

  return (
    <Dialog
      title={basename(path)}
      icon={<Archive size={16} />}
      onClose={onClose}
      width={620}
      height={440}
      padded={false}
      footer={
        <>
          {info && (
            <span className="mr-auto text-[12px] text-muted">
              {FORMAT_NAME[info.format]} — {info.fileCount.toLocaleString()} files{info.sizesKnown ? `, ${formatBytes(info.totalSize)} uncompressed` : ""}
              {info.encrypted ? " — encrypted" : ""}
            </span>
          )}
          <button className="btn" onClick={() => extract(false)} disabled={!info}>
            Extract Here
          </button>
          <button className="btn btn-primary" onClick={() => extract(true)} disabled={!info}>
            Extract to Folder
          </button>
        </>
      }
    >
      {needPw && (
        <form
          className="flex gap-2 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            load(password);
          }}
        >
          <input type="password" className="field" placeholder="Archive password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          <button className="btn btn-primary">Unlock</button>
        </form>
      )}
      {err && <div className="p-4 text-danger">{err}</div>}
      {!info && !needPw && !err && <Loader2 className="mx-auto mt-16 animate-spin text-faint" />}
      {info && (
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-1 border-b border-line px-3 py-1.5 font-mono text-[12px]">
            <button className="rounded px-1 hover:bg-hover" onClick={() => setPrefix("")}>
              /
            </button>
            {prefix
              .split("/")
              .filter(Boolean)
              .map((part, i, arr) => (
                <button key={i} className="rounded px-1 hover:bg-hover" onClick={() => setPrefix(arr.slice(0, i + 1).join("/") + "/")}>
                  {part}/
                </button>
              ))}
          </div>
          <div className="flex-1 overflow-auto p-1.5">
            {view.map((v) => (
              <div
                key={v.name}
                className="flex items-center gap-2.5 rounded-md px-2 py-1 hover:bg-hover"
                onDoubleClick={() => v.isDir && setPrefix(prefix + v.name + "/")}
              >
                {v.isDir ? <Folder size={16} className="text-accent" /> : <File size={16} className="text-muted" />}
                <span className="min-w-0 flex-1 truncate">{v.name}</span>
                <span className="text-[12px] text-muted">{v.isDir ? `${v.count} items` : info.sizesKnown ? formatBytes(v.size) : ""}</span>
              </div>
            ))}
            {!view.length && <div className="p-6 text-center text-muted">Empty</div>}
          </div>
        </div>
      )}
    </Dialog>
  );
}

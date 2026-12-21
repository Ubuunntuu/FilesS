import { AlertTriangle, ArrowRight, Copy, Link } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { makeSymlink } from "../../actions/files";
import { api, AppError } from "../../lib/ipc";
import { formatBytes, formatDateFull } from "../../lib/format";
import { basename, splitExt } from "../../lib/paths";
import type { ConflictAction, ConflictInfo, FileEntry } from "../../lib/types";
import { useUi } from "../../store/ui";
import { FileIcon } from "../ui/FileIcon";
import { Dialog, Field } from "../ui/Dialog";

export function PromptDialog({
  title,
  label,
  initial,
  confirm,
  selectBase,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial: string;
  confirm: string;
  selectBase?: boolean;
  onSubmit: (v: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const end = selectBase ? splitExt(initial)[0].length : initial.length;
    el.setSelectionRange(0, end || initial.length);
  }, [initial, selectBase]);
  const submit = async () => {
    const v = value.trim();
    if (!v) return setError("Please enter a name");
    if (v.includes("/") && !title.toLowerCase().includes("section") && !title.toLowerCase().includes("sidebar")) return setError("Names cannot contain “/”");
    setBusy(true);
    try {
      await onSubmit(v);
      onClose();
    } catch (e) {
      setError((e as AppError).message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {confirm}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={label}>
          <input
            ref={ref}
            className="field selectable"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            spellCheck={false}
          />
        </Field>
        {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
      </form>
    </Dialog>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirm,
  danger,
  detail,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirm: string;
  danger?: boolean;
  detail?: string[];
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={title}
      icon={danger ? <AlertTriangle size={16} className="text-danger" /> : undefined}
      onClose={onClose}
      width={440}
      footer={
        <>
          <button className="btn" onClick={onClose} data-autofocus>
            Cancel
          </button>
          <button
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                onClose();
              }
            }}
          >
            {confirm}
          </button>
        </>
      }
    >
      <p className="leading-relaxed">{message}</p>
      {detail && (
        <ul className="mt-3 max-h-40 overflow-auto rounded-lg border border-line bg-bg p-2 font-mono text-[11.5px]">
          {detail.map((d) => (
            <li key={d} className="truncate">
              {d}
            </li>
          ))}
          {detail.length >= 12 && <li className="text-faint">…</li>}
        </ul>
      )}
    </Dialog>
  );
}

function Side({ e, title, newer }: { e: FileEntry; title: string; newer: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-2 rounded-lg border border-line bg-bg p-3 text-center">
      <div className="text-[11px] font-semibold uppercase text-faint">{title}</div>
      <FileIcon entry={e} size={56} thumbnails thumbSize={128} video pdf />
      <div className="w-full truncate font-medium" title={e.path}>
        {e.name}
      </div>
      <div className="text-[12px] text-muted">{e.isDir ? "Folder" : formatBytes(e.size)}</div>
      <div className={`text-[12px] ${newer ? "font-medium text-ok" : "text-muted"}`}>
        {formatDateFull(e.modified)}
        {newer && " (newer)"}
      </div>
    </div>
  );
}

/** Asked by the backend whenever a target already exists. Never auto-overwrites. */
export function ConflictDialog({ info, onClose }: { info: ConflictInfo; onClose: () => void }) {
  const [all, setAll] = useState(false);
  const bothDirs = info.source.isDir && info.target.isDir;
  const answer = async (a: ConflictAction) => {
    try {
      await api.jobResolve(info.jobId, a, all);
    } catch (e) {
      useUi.getState().toast((e as AppError).message, "error");
    }
    onClose();
  };
  const sNew = (info.source.modified ?? 0) > (info.target.modified ?? 0);
  return (
    <Dialog
      title={bothDirs ? "Folder already exists" : "File already exists"}
      icon={<Copy size={16} />}
      onClose={() => void answer("cancel")}
      width={560}
      footer={
        <>
          <label className="mr-auto flex items-center gap-2 text-[12.5px]">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--accent)]" />
            Apply to all remaining conflicts
          </label>
          <button className="btn" onClick={() => answer("cancel")}>
            Cancel
          </button>
          <button className="btn" onClick={() => answer("skip")} data-autofocus>
            Skip
          </button>
          <button className="btn" onClick={() => answer("rename")}>
            Keep Both
          </button>
          <button className={`btn ${bothDirs ? "btn-primary" : "btn-danger"}`} onClick={() => answer("overwrite")}>
            {bothDirs ? "Merge" : "Replace"}
          </button>
        </>
      }
    >
      <p className="mb-3 leading-relaxed">
        {bothDirs ? (
          <>
            A folder named <b>“{info.target.name}”</b> already exists. <i>Merge</i> combines their contents; you will be asked about any files that exist in both.
          </>
        ) : (
          <>
            <b>“{info.target.name}”</b> already exists in this location. <i>Replace</i> overwrites it; <i>Keep Both</i> gives the new item a numbered name.
          </>
        )}
      </p>
      <div className="flex items-stretch gap-3">
        <Side e={info.source} title="New" newer={sNew} />
        <div className="flex items-center text-faint">
          <ArrowRight size={18} />
        </div>
        <Side e={info.target} title="Existing" newer={!sNew && info.source.modified !== info.target.modified} />
      </div>
      <div className="mt-2 truncate text-center font-mono text-[11px] text-faint">{info.target.path}</div>
    </Dialog>
  );
}

export function SymlinkDialog({ target, dir, onClose }: { target: string; dir: string; onClose: () => void }) {
  return (
    <PromptDialog
      title="Create link"
      label={`Name of the link to “${basename(target)}”`}
      initial={`Link to ${basename(target)}`}
      confirm="Create Link"
      onClose={onClose}
      onSubmit={async (name) => {
        await makeSymlink(target, dir, name);
        useUi.getState().toast("Link created", "success");
      }}
    />
  );
}

export const LinkIcon = Link;

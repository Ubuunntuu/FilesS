import { ArrowRight, TextCursorInput } from "lucide-react";
import { useMemo, useState } from "react";
import { refreshUndo } from "../../actions/files";
import { reloadPanesShowing } from "../../actions/nav";
import { defaultRules, previewRenames, type RenameRules } from "../../lib/batchRename";
import { api, AppError } from "../../lib/ipc";
import type { FileEntry } from "../../lib/types";
import { useDirs } from "../../store/dirs";
import { useUi } from "../../store/ui";
import { Dialog, Field, Toggle } from "../ui/Dialog";

export function BatchRenameDialog({ entries, dir, onClose }: { entries: FileEntry[]; dir: string; onClose: () => void }) {
  const [r, setR] = useState<RenameRules>(defaultRules);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof RenameRules>(k: K, v: RenameRules[K]) => setR((x) => ({ ...x, [k]: v }));

  const existing = useMemo(() => {
    const d = Object.values(useDirs.getState().data).find((x) => x.path === dir);
    return new Set((d?.entries ?? []).map((e) => e.name));
  }, [dir]);
  const preview = useMemo(() => previewRenames(entries.map((e) => ({ path: e.path, name: e.name, isDir: e.isDir })), r, existing), [entries, r, existing]);
  const changes = preview.filter((p) => p.newName !== p.oldName);
  const errors = preview.filter((p) => p.error);

  const apply = async () => {
    setBusy(true);
    setErr(null);
    try {
      const n = await api.batchRename(changes.map((c) => [c.path, c.newName]));
      useUi.getState().toast(`Renamed ${n} item${n === 1 ? "" : "s"}`, "success");
      reloadPanesShowing([dir]);
      void refreshUndo();
      onClose();
    } catch (e) {
      setErr((e as AppError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Rename ${entries.length} items`}
      icon={<TextCursorInput size={16} />}
      onClose={onClose}
      width={760}
      footer={
        <>
          <span className="mr-auto text-[12px] text-muted">
            {changes.length} will change{errors.length ? <span className="text-danger"> — {errors.length} problem(s)</span> : ""}
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !changes.length || errors.length > 0} onClick={apply}>
            Rename
          </button>
        </>
      }
    >
      <div className="grid grid-cols-[280px_1fr] gap-4">
        <div className="flex flex-col gap-3">
          <Field label="Find">
            <input className="field selectable" value={r.find} onChange={(e) => set("find", e.target.value)} placeholder="Text to replace" />
          </Field>
          <Field label="Replace with">
            <input className="field selectable" value={r.replace} onChange={(e) => set("replace", e.target.value)} placeholder={r.useRegex ? "Use $1 for groups" : ""} />
          </Field>
          <div className="flex gap-4 text-[12px]">
            <label className="flex items-center gap-2">
              <Toggle checked={r.useRegex} onChange={(v) => set("useRegex", v)} label="Regular expression" /> Regex
            </label>
            <label className="flex items-center gap-2">
              <Toggle checked={r.caseSensitive} onChange={(v) => set("caseSensitive", v)} label="Match case" /> Match case
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Prefix">
              <input className="field selectable" value={r.prefix} onChange={(e) => set("prefix", e.target.value)} />
            </Field>
            <Field label="Suffix">
              <input className="field selectable" value={r.suffix} onChange={(e) => set("suffix", e.target.value)} />
            </Field>
          </div>
          <Field label="Letter case">
            <select className="field" value={r.caseMode} onChange={(e) => set("caseMode", e.target.value as RenameRules["caseMode"])}>
              <option value="keep">Keep</option>
              <option value="lower">lowercase</option>
              <option value="upper">UPPERCASE</option>
              <option value="title">Title Case</option>
            </select>
          </Field>
          <label className="flex items-center gap-2 text-[12px]">
            <Toggle checked={r.numbering} onChange={(v) => set("numbering", v)} label="Sequential numbering" /> Sequential numbering
          </label>
          {r.numbering && (
            <>
              <Field label="Pattern" hint="{name} = current name, {n} = number">
                <input className="field selectable font-mono" value={r.numberPattern} onChange={(e) => set("numberPattern", e.target.value)} />
              </Field>
              <div className="grid grid-cols-3 gap-2">
                <Field label="Start">
                  <input type="number" className="field" value={r.start} onChange={(e) => set("start", Number(e.target.value) || 0)} />
                </Field>
                <Field label="Step">
                  <input type="number" className="field" value={r.step} onChange={(e) => set("step", Number(e.target.value) || 1)} />
                </Field>
                <Field label="Digits">
                  <input type="number" min={1} max={10} className="field" value={r.padding} onChange={(e) => set("padding", Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
                </Field>
              </div>
            </>
          )}
          <label className="flex items-center gap-2 text-[12px]">
            <Toggle checked={r.applyToExtension} onChange={(v) => set("applyToExtension", v)} label="Include extension" /> Apply rules to the extension too
          </label>
        </div>
        <div className="flex min-h-0 flex-col">
          <div className="mb-1.5 text-[12px] font-medium text-muted">Preview</div>
          <div className="max-h-[420px] flex-1 overflow-auto rounded-lg border border-line bg-bg">
            {preview.map((p) => (
              <div key={p.path} className="grid grid-cols-[1fr_16px_1fr] items-center gap-2 border-b border-line/50 px-2.5 py-1.5 text-[12px] last:border-0">
                <span className="truncate text-muted" title={p.oldName}>
                  {p.oldName}
                </span>
                <ArrowRight size={12} className="text-faint" />
                <span className={`truncate ${p.error ? "text-danger" : p.newName !== p.oldName ? "font-medium" : "text-faint"}`} title={p.error ?? p.newName}>
                  {p.newName}
                  {p.error && <span className="ml-1 text-[11px]">({p.error})</span>}
                </span>
              </div>
            ))}
          </div>
          {err && <div className="mt-2 text-[12px] text-danger">{err}</div>}
        </div>
      </div>
    </Dialog>
  );
}

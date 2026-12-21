import { Search } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/ipc";
import type { SearchQuery } from "../../lib/types";
import { useEnv } from "../../store/env";
import { Dialog, Field, Toggle } from "../ui/Dialog";
import { LABEL_HEX } from "./FileItem";

const KINDS = ["folder", "image", "video", "audio", "pdf", "document", "text", "code", "archive", "executable"];
const UNITS = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9 } as const;
type Unit = keyof typeof UNITS;

const toDate = (ms: number | null) => (ms == null ? "" : new Date(ms).toISOString().slice(0, 10));
const fromDate = (s: string, endOfDay = false) => (s ? new Date(s + (endOfDay ? "T23:59:59" : "T00:00:00")).getTime() : null);

/** Advanced search form: name, type, size, dates, location, tags and labels. */
export function SearchFilters({ initial, onSearch, onClose }: { initial: SearchQuery; onSearch: (q: SearchQuery) => void; onClose: () => void }) {
  const [q, setQ] = useState<SearchQuery>(initial);
  const [minUnit, setMinUnit] = useState<Unit>("MB");
  const [maxUnit, setMaxUnit] = useState<Unit>("MB");
  const [minVal, setMinVal] = useState(initial.minSize != null ? String(initial.minSize / 1e6) : "");
  const [maxVal, setMaxVal] = useState(initial.maxSize != null ? String(initial.maxSize / 1e6) : "");
  const [tag, setTag] = useState("");
  const [label, setLabel] = useState("");
  const tags = useEnv((s) => s.tags);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof SearchQuery>(k: K, v: SearchQuery[K]) => setQ((x) => ({ ...x, [k]: v }));

  const submit = async () => {
    setBusy(true);
    let whitelist: string[] | null = null;
    if (tag || label) {
      try {
        whitelist = await api.pathsWith(tag || null, label || null);
      } catch {
        whitelist = [];
      }
    }
    const num = (v: string, u: Unit) => (v.trim() === "" || isNaN(Number(v)) ? null : Math.round(Number(v) * UNITS[u]));
    onSearch({ ...q, minSize: num(minVal, minUnit), maxSize: num(maxVal, maxUnit), pathWhitelist: whitelist });
    setBusy(false);
  };

  return (
    <Dialog
      title="Search"
      icon={<Search size={16} />}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            Search
          </button>
        </>
      }
    >
      <form
        className="grid grid-cols-2 gap-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="col-span-2">
          <Field label="Name contains" hint="Use * and ? as wildcards, or enable regular expressions.">
            <input className="field selectable" value={q.text} onChange={(e) => set("text", e.target.value)} placeholder="e.g. report or *.pdf" />
          </Field>
        </div>
        <div className="col-span-2">
          <Field label="Look in">
            <input className="field selectable font-mono text-[12px]" value={q.root} onChange={(e) => set("root", e.target.value)} />
          </Field>
        </div>
        <Field label="Extensions" hint="Comma-separated, e.g. jpg, png">
          <input
            className="field selectable"
            value={q.extensions.join(", ")}
            onChange={(e) => set("extensions", e.target.value.split(",").map((x) => x.trim()).filter(Boolean))}
          />
        </Field>
        <Field label="Type">
          <select className="field" value={q.kinds[0] ?? ""} onChange={(e) => set("kinds", e.target.value ? [e.target.value] : [])}>
            <option value="">Any type</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k[0]!.toUpperCase() + k.slice(1)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Minimum size">
          <div className="flex gap-1.5">
            <input className="field selectable" inputMode="decimal" value={minVal} onChange={(e) => setMinVal(e.target.value)} />
            <select className="field !w-20" value={minUnit} onChange={(e) => setMinUnit(e.target.value as Unit)}>
              {Object.keys(UNITS).map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
          </div>
        </Field>
        <Field label="Maximum size">
          <div className="flex gap-1.5">
            <input className="field selectable" inputMode="decimal" value={maxVal} onChange={(e) => setMaxVal(e.target.value)} />
            <select className="field !w-20" value={maxUnit} onChange={(e) => setMaxUnit(e.target.value as Unit)}>
              {Object.keys(UNITS).map((u) => (
                <option key={u}>{u}</option>
              ))}
            </select>
          </div>
        </Field>
        <Field label="Modified after">
          <input type="date" className="field" value={toDate(q.modifiedAfter)} onChange={(e) => set("modifiedAfter", fromDate(e.target.value))} />
        </Field>
        <Field label="Modified before">
          <input type="date" className="field" value={toDate(q.modifiedBefore)} onChange={(e) => set("modifiedBefore", fromDate(e.target.value, true))} />
        </Field>
        <Field label="Created after" hint="Only on filesystems that record creation time">
          <input type="date" className="field" value={toDate(q.createdAfter)} onChange={(e) => set("createdAfter", fromDate(e.target.value))} />
        </Field>
        <Field label="Created before">
          <input type="date" className="field" value={toDate(q.createdBefore)} onChange={(e) => set("createdBefore", fromDate(e.target.value, true))} />
        </Field>
        <Field label="Tag">
          <select className="field" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">Any</option>
            {tags.map((t) => (
              <option key={t.name}>{t.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Color label">
          <select className="field" value={label} onChange={(e) => setLabel(e.target.value)}>
            <option value="">Any</option>
            {Object.keys(LABEL_HEX).map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </Field>
        <div className="col-span-2 grid grid-cols-2 gap-2.5 pt-1">
          {(
            [
              ["recursive", "Include subfolders"],
              ["includeHidden", "Include hidden files"],
              ["caseSensitive", "Match case"],
              ["regex", "Regular expression"],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2.5">
              <Toggle checked={q[k]} onChange={(v) => set(k, v)} label={l} />
              {l}
            </label>
          ))}
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

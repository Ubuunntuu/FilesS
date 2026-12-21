import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MENU_ITEM_IDS } from "../../actions/menus";
import { api, AppError } from "../../lib/ipc";
import { ACTIONS, comboFromEvent, effectiveShortcuts, findConflicts, type ActionId } from "../../lib/shortcuts";
import type { AppsForMime, DesktopApp } from "../../lib/types";
import { ALL_TOOLBAR_ITEMS, DEFAULT_TOOLBAR, useSettings, type CustomAction, type ToolbarItemId } from "../../store/settings";
import { useUi } from "../../store/ui";
import { AppIcon } from "../dialogs/OpenWithDialog";
import { Toggle } from "../ui/Dialog";
import { NumberRow, Row, Section, SelectRow, SwitchRow } from "./controls";

export function ToolbarEditor() {
  const t = useSettings((s) => s.settings.toolbar);
  const up = useSettings((s) => s.update);
  const label = (id: ToolbarItemId) => ALL_TOOLBAR_ITEMS.find((x) => x.id === id)?.label ?? id;
  const available = ALL_TOOLBAR_ITEMS.filter((x) => x.id === "spacer" || !t.items.includes(x.id));
  const move = (i: number, d: number) =>
    up((s) => {
      const it = s.toolbar.items;
      const j = i + d;
      if (j < 0 || j >= it.length) return;
      [it[i], it[j]] = [it[j]!, it[i]!];
    });
  return (
    <>
      <Section title="Buttons" desc="Arrange the toolbar. Changes apply immediately.">
        {t.items.map((id, i) => (
          <Row key={`${id}${i}`} label={label(id)}>
            <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move left">
              <ArrowUp size={14} />
            </button>
            <button className="icon-btn" disabled={i === t.items.length - 1} onClick={() => move(i, 1)} aria-label="Move right">
              <ArrowDown size={14} />
            </button>
            <button className="icon-btn" onClick={() => up((s) => void s.toolbar.items.splice(i, 1))} aria-label="Remove">
              <X size={14} />
            </button>
          </Row>
        ))}
      </Section>
      {available.length > 0 && (
        <Section title="Add a button">
          <div className="flex flex-wrap gap-2 p-3">
            {available.map((a) => (
              <button key={a.id} className="btn !h-7 text-[12px]" onClick={() => up((s) => void s.toolbar.items.push(a.id))}>
                <Plus size={13} /> {a.label}
              </button>
            ))}
          </div>
        </Section>
      )}
      <Section title="Appearance">
        <NumberRow label="Icon size" value={t.iconSize} min={14} max={28} unit="px" slider onChange={(v) => up((s) => void (s.toolbar.iconSize = v))} />
        <SwitchRow label="Show text labels" value={t.showLabels} onChange={(v) => up((s) => void (s.toolbar.showLabels = v))} />
        <SelectRow
          label="Toolbar density"
          value={t.density}
          options={[
            ["compact", "Compact"],
            ["comfortable", "Comfortable"],
            ["spacious", "Spacious"],
          ]}
          onChange={(v) => up((s) => void (s.toolbar.density = v))}
        />
        <Row label="Restore the default toolbar">
          <button className="btn" onClick={() => up((s) => void (s.toolbar.items = [...DEFAULT_TOOLBAR]))}>
            <RotateCcw size={13} /> Restore
          </button>
        </Row>
      </Section>
    </>
  );
}

export function KeyboardShortcuts() {
  const custom = useSettings((s) => s.settings.shortcuts);
  const up = useSettings((s) => s.update);
  const map = useMemo(() => effectiveShortcuts(custom), [custom]);
  const conflicts = useMemo(() => findConflicts(map), [map]);
  const [capturing, setCapturing] = useState<ActionId | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setCapturing(null);
      const combo = comboFromEvent(e);
      if (!combo) return;
      up((s) => void (s.shortcuts[capturing] = [combo]));
      setCapturing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, up]);

  const categories = [...new Set(ACTIONS.map((a) => a.category))];
  const q = filter.toLowerCase();
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <input className="field selectable" placeholder="Search shortcuts" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn" onClick={() => up((s) => void (s.shortcuts = {}))}>
          <RotateCcw size={13} /> Reset All
        </button>
      </div>
      {conflicts.length > 0 && (
        <div className="mb-3 rounded-lg bg-warn/10 px-3 py-2 text-[12px]">
          Conflicts:{" "}
          {conflicts.map(([c, ids]) => (
            <span key={c} className="mr-2">
              <code className="kbd">{c}</code> → {ids.map((i) => ACTIONS.find((a) => a.id === i)?.label).join(", ")}
            </span>
          ))}
          (the first listed action wins)
        </div>
      )}
      {categories.map((cat) => {
        const acts = ACTIONS.filter((a) => a.category === cat && (!q || a.label.toLowerCase().includes(q)));
        if (!acts.length) return null;
        return (
          <Section key={cat} title={cat}>
            {acts.map((a) => (
              <Row key={a.id} label={a.label}>
                <div className="flex flex-wrap justify-end gap-1" data-capturing={capturing === a.id ? "" : undefined}>
                  {capturing === a.id ? (
                    <span className="kbd animate-pulse !border-accent !text-accent">Press keys… (Esc to cancel)</span>
                  ) : map[a.id].length ? (
                    map[a.id].map((c) => (
                      <code key={c} className="kbd">
                        {c}
                      </code>
                    ))
                  ) : (
                    <span className="text-[12px] text-faint">None</span>
                  )}
                </div>
                <button className="btn !h-7 text-[12px]" onClick={() => setCapturing(a.id)}>
                  Change
                </button>
                <button className="icon-btn" title="Remove shortcut" onClick={() => up((s) => void (s.shortcuts[a.id] = []))}>
                  <X size={13} />
                </button>
                <button
                  className="icon-btn"
                  title="Reset to default"
                  disabled={!custom[a.id]}
                  onClick={() =>
                    up((s) => {
                      delete s.shortcuts[a.id];
                    })
                  }
                >
                  <RotateCcw size={13} />
                </button>
              </Row>
            ))}
          </Section>
        );
      })}
    </>
  );
}

const COMMON_TYPES: [string, string][] = [
  ["inode/directory", "Folders"],
  ["text/plain", "Plain text"],
  ["image/png", "PNG image"],
  ["image/jpeg", "JPEG image"],
  ["application/pdf", "PDF document"],
  ["video/mp4", "MP4 video"],
  ["audio/mpeg", "MP3 audio"],
  ["application/zip", "ZIP archive"],
  ["text/html", "HTML page"],
  ["text/markdown", "Markdown"],
];

export function Associations() {
  const [mime, setMime] = useState("text/plain");
  const [data, setData] = useState<AppsForMime | null>(null);
  const [apps, setApps] = useState<DesktopApp[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const toast = useUi.getState().toast;

  const load = (m: string) => {
    setErr(null);
    api.appsForMime(m).then(setData).catch((e: AppError) => setErr(e.message));
  };
  useEffect(() => load(mime), [mime]);

  return (
    <>
      <Section title="Default applications" desc="Stored in ~/.config/mimeapps.list, shared with every desktop application.">
        <Row label="File type">
          <select className="field !w-48" value={COMMON_TYPES.some((c) => c[0] === mime) ? mime : ""} onChange={(e) => e.target.value && setMime(e.target.value)}>
            <option value="">Custom…</option>
            {COMMON_TYPES.map(([m, l]) => (
              <option key={m} value={m}>
                {l}
              </option>
            ))}
          </select>
          <input className="field selectable !w-48 font-mono text-[12px]" value={mime} onChange={(e) => setMime(e.target.value.trim())} aria-label="MIME type" />
        </Row>
        {err && <div className="px-3.5 py-2 text-[12px] text-danger">{err}</div>}
        {data && (
          <>
            <Row label="Current default" desc={data.defaultId ?? "None set — the desktop decides"}>
              <button
                className="btn"
                disabled={!data.defaultId}
                onClick={() =>
                  void api
                    .resetDefaultApp(mime)
                    .then(() => {
                      toast("Association reset", "success");
                      load(mime);
                    })
                    .catch((e: AppError) => toast(e.message, "error"))
                }
              >
                <RotateCcw size={13} /> Reset
              </button>
            </Row>
            {[...data.recommended, ...data.other.slice(0, 0)].map((a) => (
              <Row key={a.id} label={<span className="flex items-center gap-2"><AppIcon app={a} size={20} />{a.name}</span>} desc={a.id}>
                {data.defaultId === a.id ? (
                  <span className="text-[12px] font-medium text-accent">Default</span>
                ) : (
                  <button
                    className="btn !h-7 text-[12px]"
                    onClick={() =>
                      void api
                        .setDefaultApp(mime, a.id)
                        .then(() => {
                          toast(`${a.name} is now the default`, "success");
                          load(mime);
                        })
                        .catch((e: AppError) => toast(e.message, "error"))
                    }
                  >
                    Set as Default
                  </button>
                )}
              </Row>
            ))}
            {!data.recommended.length && <div className="px-3.5 py-3 text-[12px] text-muted">No installed application declares support for this type.</div>}
          </>
        )}
      </Section>
      <Section title="Installed applications">
        {!apps ? (
          <Row label="Applications found in your XDG data directories">
            <button className="btn" onClick={() => void api.allApps().then(setApps)}>
              Show
            </button>
          </Row>
        ) : (
          <div className="max-h-80 overflow-auto">
            {apps.map((a) => (
              <div key={a.id} className="flex items-center gap-2.5 border-b border-line/60 px-3.5 py-1.5 last:border-0">
                <AppIcon app={a} size={20} />
                <span className="flex-1 truncate">{a.name}</span>
                <span className="truncate text-[11px] text-faint">{a.mimeTypes.length} types</span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

const newAction = (): CustomAction => ({ id: `a${Date.now().toString(36)}`, name: "New action", command: "", appliesTo: "any", extensions: "", terminal: false });

export function ContextMenus() {
  const s = useSettings((st) => st.settings.advanced);
  const up = useSettings((st) => st.update);
  return (
    <>
      <Section title="Menu items" desc="Hide entries you never use. Essential items (open, copy, paste, rename, trash, properties) are always shown.">
        {MENU_ITEM_IDS.map(([id, label]) => (
          <SwitchRow
            key={id}
            label={label}
            value={!s.hiddenMenuItems.includes(id)}
            onChange={(v) => up((d) => void (d.advanced.hiddenMenuItems = v ? d.advanced.hiddenMenuItems.filter((x) => x !== id) : [...d.advanced.hiddenMenuItems, id]))}
          />
        ))}
      </Section>
      <Section
        title="Custom actions"
        desc={
          <>
            Commands run directly (no shell) with your permissions. Placeholders: <code className="kbd">%f</code> first item, <code className="kbd">%F</code> all items,{" "}
            <code className="kbd">%d</code> folder, <code className="kbd">%n</code> name. Use <code className="kbd">sh -c '…' _ %F</code> if you need a shell.
          </>
        }
      >
        {s.customActions.map((a, i) => (
          <div key={a.id} className="grid grid-cols-2 gap-2 px-3.5 py-3">
            <input className="field selectable" value={a.name} placeholder="Name" onChange={(e) => up((d) => void (d.advanced.customActions[i]!.name = e.target.value))} />
            <input
              className="field selectable font-mono text-[12px]"
              value={a.command}
              placeholder="e.g. code %F"
              onChange={(e) => up((d) => void (d.advanced.customActions[i]!.command = e.target.value))}
            />
            <select className="field" value={a.appliesTo} onChange={(e) => up((d) => void (d.advanced.customActions[i]!.appliesTo = e.target.value as CustomAction["appliesTo"]))}>
              <option value="any">Files and folders</option>
              <option value="files">Files only</option>
              <option value="folders">Folders only</option>
            </select>
            <input
              className="field selectable"
              value={a.extensions}
              placeholder="Extensions (e.g. jpg, png) — empty for all"
              onChange={(e) => up((d) => void (d.advanced.customActions[i]!.extensions = e.target.value))}
            />
            <label className="flex items-center gap-2 text-[12px]">
              <Toggle checked={a.terminal} onChange={(v) => up((d) => void (d.advanced.customActions[i]!.terminal = v))} label="Run in terminal" /> Run in a terminal
            </label>
            <div className="flex justify-end">
              <button className="btn !h-7 text-[12px]" onClick={() => up((d) => void d.advanced.customActions.splice(i, 1))}>
                <Trash2 size={13} /> Remove
              </button>
            </div>
          </div>
        ))}
        <Row label={s.customActions.length ? "Add another action" : "No custom actions yet"}>
          <button className="btn" onClick={() => up((d) => void d.advanced.customActions.push(newAction()))}>
            <Plus size={13} /> Add Action
          </button>
        </Row>
      </Section>
    </>
  );
}

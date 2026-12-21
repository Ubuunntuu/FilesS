import { Globe, Loader2, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { useUi } from "../../store/ui";
import { useEffect, useMemo, useState } from "react";
import { toggleTag } from "../../actions/files";
import { activePaneId, navigate } from "../../actions/nav";
import { api, AppError } from "../../lib/ipc";
import { useDirs } from "../../store/dirs";
import { useEnv } from "../../store/env";
import { useSettings } from "../../store/settings";
import { Dialog, Field, Toggle } from "../ui/Dialog";
import { LABEL_HEX } from "../panes/FileItem";

export function NetworkDialog({ onClose, initialUri }: { onClose: () => void; initialUri?: string }) {
  const saved = useSettings((s) => s.settings.sidebar.networkLocations);
  const [uri, setUri] = useState(initialUri ?? "smb://");
  const [user, setUser] = useState("");
  const [domain, setDomain] = useState("");
  const [password, setPassword] = useState("");
  const [anonymous, setAnonymous] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const connect = async (target = uri) => {
    setBusy(true);
    setErr(null);
    try {
      const local = await api.netConnect({ uri: target, username: user || null, domain: domain || null, password: password || null, anonymous });
      if (remember && !saved.some((s) => s.path === target)) {
        // Only the address is stored — never the password.
        useSettings.getState().update((d) => void d.sidebar.networkLocations.push({ id: `n${Date.now().toString(36)}`, label: target.replace(/^\w+:\/\//, ""), path: target, icon: "network" }));
      }
      await useEnv.getState().refreshVolumes();
      await navigate(activePaneId(), local);
      onClose();
    } catch (e) {
      setErr((e as AppError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Connect to server"
      icon={<Globe size={16} />}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => connect()}>
            {busy && <Loader2 size={14} className="animate-spin" />} Connect
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
        }}
      >
        <Field label="Server address" hint="smb://server/share, sftp://user@host/path, ftp://, dav://, davs://, nfs://">
          <input className="field selectable font-mono text-[12px]" value={uri} onChange={(e) => setUri(e.target.value)} autoFocus />
        </Field>
        <label className="flex items-center gap-2 text-[12.5px]">
          <Toggle checked={anonymous} onChange={setAnonymous} label="Connect anonymously" /> Connect anonymously
        </label>
        {!anonymous && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="User name">
              <input className="field selectable" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" />
            </Field>
            <Field label="Domain (SMB)">
              <input className="field selectable" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="WORKGROUP" />
            </Field>
            <div className="col-span-2">
              <Field label="Password" hint="Sent to GVfs for this connection only; FilesS does not store it.">
                <input type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              </Field>
            </div>
          </div>
        )}
        <label className="flex items-center gap-2 text-[12.5px]">
          <Toggle checked={remember} onChange={setRemember} label="Remember address" /> Add this address to the sidebar
        </label>
        {err && <div className="selectable rounded-lg bg-danger/10 px-3 py-2 text-[12.5px] text-danger">{err}</div>}
        {saved.length > 0 && (
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase text-faint">Saved locations</div>
            {saved.map((s) => (
              <div key={s.id} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover">
                <Globe size={14} className="text-muted" />
                <button type="button" className="min-w-0 flex-1 truncate text-left font-mono text-[12px]" onClick={() => setUri(s.path)}>
                  {s.path}
                </button>
                <button
                  type="button"
                  className="icon-btn !h-6 !min-w-6"
                  onClick={() => useSettings.getState().update((d) => void (d.sidebar.networkLocations = d.sidebar.networkLocations.filter((x) => x.id !== s.id)))}
                  aria-label="Forget"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** Assign tags to files and manage the tag list. */
export function TagsDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const tags = useEnv((s) => s.tags);
  const [current, setCurrent] = useState<Record<string, number>>({});
  const [newTag, setNewTag] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const meta = useDirs((s) => s.data);

  const load = async () => {
    if (!paths.length) return;
    const m = await api.metaForPaths(paths).catch(() => ({}) as Record<string, { tags: string[] }>);
    const counts: Record<string, number> = {};
    for (const p of paths) for (const t of m[p]?.tags ?? []) counts[t] = (counts[t] ?? 0) + 1;
    setCurrent(counts);
  };
  useEffect(() => {
    void load();
    void useEnv.getState().refreshTags();
  }, [paths, meta]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => tags.map((t) => t.name), [tags]);

  const set = async (tag: string, on: boolean) => {
    if (!paths.length) return;
    await toggleTag(paths, tag, on);
    await load();
  };

  const create = async () => {
    const t = newTag.trim();
    if (!t) return;
    try {
      await api.upsertTag(null, t, "blue");
      if (paths.length) await set(t, true);
      setNewTag("");
      void useEnv.getState().refreshTags();
    } catch (e) {
      setErr((e as AppError).message);
    }
  };

  return (
    <Dialog title={paths.length ? `Tags for ${paths.length === 1 ? "1 item" : `${paths.length} items`}` : "Manage tags"} icon={<Tag size={16} />} onClose={onClose} width={440} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <form
        className="mb-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input className="field selectable" placeholder="New tag name" value={newTag} onChange={(e) => setNewTag(e.target.value)} />
        <button className="btn" disabled={!newTag.trim()}>
          <Plus size={14} /> Add
        </button>
      </form>
      {err && <div className="mb-2 text-[12px] text-danger">{err}</div>}
      {!all.length && <div className="py-4 text-center text-muted">No tags yet.</div>}
      <div className="space-y-0.5">
        {tags.map((t) => {
          const n = current[t.name] ?? 0;
          const state = n === 0 ? false : n === paths.length ? true : "mixed";
          return (
            <div key={t.name} className="flex items-center gap-2.5 rounded-md px-2 py-1 hover:bg-hover">
              {paths.length > 0 && (
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={state === true}
                  ref={(el) => {
                    if (el) el.indeterminate = state === "mixed";
                  }}
                  onChange={(e) => void set(t.name, e.target.checked)}
                />
              )}
              <select
                className="h-5 w-5 cursor-pointer appearance-none rounded-full border-0"
                style={{ background: LABEL_HEX[t.color] ?? t.color }}
                value={t.color}
                onChange={(e) => void api.upsertTag(t.name, t.name, e.target.value).then(() => useEnv.getState().refreshTags())}
                aria-label="Tag color"
              >
                {Object.keys(LABEL_HEX).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <span className="flex-1">{t.name}</span>
              <span className="text-[11px] text-faint">{t.count}</span>
              <button
                className="icon-btn !h-6 !min-w-6"
                title="Rename tag"
                onClick={() =>
                  useUi.getState().openDialog({
                    type: "prompt",
                    title: "Rename tag",
                    label: "Tag name",
                    initial: t.name,
                    confirm: "Rename",
                    onSubmit: async (name) => {
                      if (name !== t.name) await api.upsertTag(t.name, name, t.color);
                      await useEnv.getState().refreshTags();
                    },
                  })
                }
              >
                <Pencil size={12} />
              </button>
              <button className="icon-btn !h-6 !min-w-6" title="Delete tag" onClick={() => void api.deleteTag(t.name).then(() => useEnv.getState().refreshTags())}>
                <Trash2 size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}

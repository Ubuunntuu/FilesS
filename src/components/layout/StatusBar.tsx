import { Lock } from "lucide-react";
import { useMemo } from "react";
import { useVisible } from "../../actions/view";
import { formatBytes } from "../../lib/format";
import { isSpecial, isWithin } from "../../lib/paths";
import { useDirs, useSelection } from "../../store/dirs";
import { useEnv } from "../../store/env";
import { useSettings } from "../../store/settings";
import { useTabs } from "../../store/tabs";

export function StatusBar() {
  const pane = useTabs((s) => s.activePane());
  const { entries } = useVisible(pane.id);
  const sel = useSelection((s) => s.sel[pane.id]?.paths);
  const dir = useDirs((s) => s.data[pane.id]);
  const volumes = useEnv((s) => s.volumes);
  const s = useSettings((st) => st.settings);

  const info = useMemo(() => {
    const folders = entries.filter((e) => e.isDir).length;
    const files = entries.length - folders;
    let selCount = 0;
    let selSize = 0;
    let selFolders = 0;
    if (sel?.size) {
      for (const e of entries) {
        if (sel.has(e.path)) {
          selCount++;
          if (e.isDir) selFolders++;
          else selSize += e.size;
        }
      }
    }
    return { folders, files, selCount, selSize, selFolders };
  }, [entries, sel]);

  const vol = useMemo(() => {
    if (isSpecial(pane.path)) return null;
    let best: (typeof volumes)[number] | null = null;
    for (const v of volumes) {
      if (v.mountPoint && isWithin(pane.path, v.mountPoint) && (!best || v.mountPoint.length > best.mountPoint!.length)) best = v;
    }
    return best;
  }, [volumes, pane.path]);

  const hiddenCount = s.files.showHidden || pane.search ? 0 : (dir?.entries.filter((e) => e.hidden).length ?? 0);

  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line px-3 text-[11.5px] text-muted" aria-live="polite">
      <span>
        {info.folders > 0 && `${info.folders.toLocaleString()} folder${info.folders === 1 ? "" : "s"}`}
        {info.folders > 0 && info.files > 0 && ", "}
        {info.files > 0 && `${info.files.toLocaleString()} file${info.files === 1 ? "" : "s"}`}
        {!entries.length && "Empty"}
        {hiddenCount > 0 && <span className="text-faint"> ({hiddenCount} hidden)</span>}
      </span>
      {info.selCount > 0 && (
        <span className="text-fg">
          {info.selCount.toLocaleString()} selected
          {info.selCount - info.selFolders > 0 && ` (${formatBytes(info.selSize)})`}
        </span>
      )}
      <span className="flex-1" />
      {dir && !dir.writable && !isSpecial(pane.path) && !dir.loading && !dir.error && (
        <span className="flex items-center gap-1 text-warn" title="You can't change the contents of this folder">
          <Lock size={11} /> Read-only
        </span>
      )}
      {vol && vol.total > 0 && (
        <span title={vol.mountPoint ?? ""}>
          {formatBytes(vol.free)} free of {formatBytes(vol.total)}
        </span>
      )}
    </footer>
  );
}

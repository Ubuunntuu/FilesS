import { AlertTriangle, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { clearThumbCache } from "../../lib/thumbs";
import { copyText } from "../../lib/clipboard";
import { api, AppError } from "../../lib/ipc";
import { formatBytes } from "../../lib/format";
import type { CacheInfo, Diagnostics } from "../../lib/types";
import { useSettings } from "../../store/settings";
import { useUi } from "../../store/ui";
import { NumberRow, Row, Section, SelectRow, SwitchRow, TextRow } from "./controls";

/** Level-3 settings for experienced users. Every value is range-checked. */
export function Advanced() {
  const s = useSettings((st) => st.settings);
  const up = useSettings((st) => st.update);
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const toast = useUi.getState().toast;

  const refresh = () => {
    void api.cacheInfo().then(setCache);
    void api.diagnostics().then(setDiag);
  };
  useEffect(refresh, []);

  return (
    <>
      <div className="mb-4 flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2.5 text-[12px]">
        <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warn" />
        These options are for troubleshooting and tuning. Values are limited to safe ranges; “Restore defaults” is available on each page.
      </div>

      <Section title="Filesystem monitoring" desc="FilesS watches only the folders that are open (inotify), and stops watching when you leave them.">
        <SwitchRow
          label="Watch open folders for changes"
          desc="When off, press F5 to see changes made by other programs."
          value={s.advanced.watcherEnabled}
          onChange={(v) => up((d) => void (d.advanced.watcherEnabled = v))}
        />
        <NumberRow
          label="Change batching delay"
          desc="Bursts of changes within this window cause a single refresh. Lower is snappier; higher is lighter on busy folders."
          value={s.advanced.watcherDebounceMs}
          min={50}
          max={5000}
          step={50}
          unit="ms"
          onChange={(v) => up((d) => void (d.advanced.watcherDebounceMs = v))}
        />
      </Section>

      <Section title="Thumbnail cache">
        <Row label={cache ? `${formatBytes(cache.bytes)} in ${cache.files.toLocaleString()} files` : "…"} desc={cache?.path}>
          <button
            className="btn"
            onClick={() =>
              void api
                .cachePrune(s.performance.thumbnailCacheMb * 1024 * 1024)
                .then((c) => {
                  setCache(c);
                  toast("Cache trimmed to its size limit", "success");
                })
            }
          >
            Trim
          </button>
          <button
            className="btn"
            onClick={() =>
              void api.cacheClear().then((c) => {
                setCache(c);
                clearThumbCache();
                toast("Thumbnail cache cleared", "success");
              })
            }
          >
            <Trash2 size={13} /> Clear
          </button>
        </Row>
      </Section>

      <Section title="File operations & archives">
        <SelectRow
          label="Default archive format"
          value={s.advanced.archiveFormat}
          options={[
            ["zip", "ZIP"],
            ["sevenZ", "7-Zip"],
            ["tarGz", "TAR.GZ"],
            ["tar", "TAR"],
          ]}
          onChange={(v) => up((d) => void (d.advanced.archiveFormat = v))}
        />
        <NumberRow label="Default compression level" value={s.advanced.archiveLevel} min={0} max={9} onChange={(v) => up((d) => void (d.advanced.archiveLevel = v))} />
        <SwitchRow
          label="Warn about risky permissions"
          desc="Show a warning when making files world-writable or unreadable by their owner."
          value={s.advanced.permissionWarnings}
          onChange={(v) => up((d) => void (d.advanced.permissionWarnings = v))}
        />
        <Row label="Copy safety" desc="Files are written to a temporary name and renamed into place, so interrupted copies never leave half-written files. Existing files are never replaced without asking.">
          <span className="text-[12px] text-muted">Always on</span>
        </Row>
      </Section>

      <Section title="Terminal">
        <TextRow label="External terminal" desc="Program for “Open terminal here”. Empty = auto-detect." value={s.advanced.externalTerminal} placeholder="konsole" mono onChange={(v) => up((d) => void (d.advanced.externalTerminal = v))} />
        <TextRow label="Embedded terminal shell" desc="Empty = your login shell." value={s.advanced.shell} placeholder="/bin/bash" mono onChange={(v) => up((d) => void (d.advanced.shell = v))} />
        <SwitchRow label="Follow the active folder" desc="The embedded terminal changes directory when you navigate." value={s.advanced.terminalSyncCwd} onChange={(v) => up((d) => void (d.advanced.terminalSyncCwd = v))} />
      </Section>

      <Section title="Debugging">
        <SwitchRow label="Debug logging" desc={diag ? `Written to ${diag.logPath}` : undefined} value={s.advanced.debugLogging} onChange={(v) => up((d) => void (d.advanced.debugLogging = v))} />
      </Section>

      <Section title="Resource diagnostics">
        {diag ? (
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 px-3.5 py-3 text-[12px]">
            {(
              [
                ["Version", diag.version],
                ["Backend memory (RSS)", formatBytes(diag.rssKb * 1024)],
                ["Web view memory (RSS)", `${formatBytes(diag.childRssKb * 1024)} in ${diag.childProcesses} processes`],
                ["Backend threads", diag.threads],
                ["Watched folders", diag.watchedDirs],
                ["Running operations", diag.activeJobs],
                ["Background tasks", diag.backgroundTasks],
                ["Terminal sessions", diag.terminals],
                ["Uptime", `${Math.floor(diag.uptimeSec / 60)} min`],
                ["CPU time used", `${(diag.cpuTicks / 100).toFixed(1)} s`],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2 border-b border-line/40 py-1">
                <span className="text-muted">{k}</span>
                <span className="font-medium tabular-nums">{v}</span>
              </div>
            ))}
            <div className="col-span-2 mt-2 flex flex-wrap gap-1.5">
              {Object.entries(diag.tools).map(([t, ok]) => (
                <span key={t} className={`rounded-full px-2 py-0.5 text-[11px] ${ok ? "bg-ok/15 text-ok" : "bg-hover text-faint line-through"}`}>
                  {t}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="px-3.5 py-3 text-muted">Loading…</div>
        )}
        <Row label="Diagnostics">
          <button className="btn" onClick={refresh}>
            <RefreshCw size={13} /> Refresh
          </button>
          <button
            className="btn"
            onClick={() =>
              diag &&
              copyText(JSON.stringify(diag, null, 2))
                .then(() => toast("Diagnostics copied", "success"))
                .catch((e: AppError) => toast(e.message, "error"))
            }
          >
            Copy
          </button>
        </Row>
      </Section>
    </>
  );
}

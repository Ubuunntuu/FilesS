import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Loader2, Pause, Play, RotateCcw, Square, X, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, AppError } from "../../lib/ipc";
import { formatBytes, formatDuration } from "../../lib/format";
import type { JobSnapshot } from "../../lib/types";
import { isActive, useOps } from "../../store/ops";
import { useUi } from "../../store/ui";
import { ProgressBar } from "../ui/Dialog";

function JobRow({ j }: { j: JobSnapshot }) {
  const [showErrors, setShowErrors] = useState(false);
  const active = isActive(j);
  const pct = j.totalBytes > 0 ? j.doneBytes / j.totalBytes : j.totalFiles > 0 ? j.doneFiles / j.totalFiles : 0;
  const toast = useUi.getState().toast;
  const act = (p: Promise<unknown>) => p.catch((e: AppError) => toast(e.message, "error"));

  const status = (() => {
    switch (j.state) {
      case "running":
        return j.totalBytes > 0
          ? `${formatBytes(j.doneBytes)} of ${formatBytes(j.totalBytes)}${j.speed > 0 ? ` — ${formatBytes(j.speed)}/s` : ""}${j.eta ? ` — ${formatDuration(j.eta)} left` : ""}`
          : `${j.doneFiles.toLocaleString()} of ${j.totalFiles.toLocaleString()} items`;
      case "paused":
        return "Paused";
      case "conflict":
        return "Waiting for your decision…";
      case "done":
        return `Done${j.skipped ? ` — ${j.skipped} skipped` : ""}`;
      case "cancelled":
        return "Cancelled";
      case "failed":
        return j.fatal ?? `${j.errors.length} error${j.errors.length === 1 ? "" : "s"}`;
    }
  })();

  return (
    <div className="rounded-lg border border-line bg-panel p-2.5">
      <div className="flex items-center gap-2">
        {j.state === "done" ? (
          <CheckCircle2 size={15} className="shrink-0 text-ok" />
        ) : j.state === "failed" ? (
          <XCircle size={15} className="shrink-0 text-danger" />
        ) : j.state === "conflict" ? (
          <AlertTriangle size={15} className="shrink-0 text-warn" />
        ) : j.state === "cancelled" ? (
          <Square size={13} className="shrink-0 text-muted" />
        ) : (
          <Loader2 size={15} className={`shrink-0 text-accent ${j.state === "running" ? "animate-spin" : ""}`} />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">{j.label}</span>
        {active && j.canPause && j.state !== "conflict" && (
          <button className="icon-btn !h-6 !min-w-6" title={j.state === "paused" ? "Resume" : "Pause"} onClick={() => act(api.jobPause(j.id, j.state !== "paused"))}>
            {j.state === "paused" ? <Play size={13} /> : <Pause size={13} />}
          </button>
        )}
        {active && (
          <button className="icon-btn !h-6 !min-w-6" title="Cancel" onClick={() => act(api.jobCancel(j.id))}>
            <X size={14} />
          </button>
        )}
        {(j.state === "failed" || j.state === "cancelled") && (
          <button className="icon-btn !h-6 !min-w-6" title="Retry" onClick={() => act(api.jobRetry(j.id))}>
            <RotateCcw size={13} />
          </button>
        )}
      </div>
      {active && (
        <div className="mt-2">
          <ProgressBar value={pct} indeterminate={j.totalBytes === 0 && j.totalFiles === 0} />
        </div>
      )}
      <div className="mt-1.5 truncate text-[11.5px] text-muted" title={j.current || status}>
        {status}
      </div>
      {active && j.current && <div className="truncate font-mono text-[10.5px] text-faint">{j.current}</div>}
      {j.errors.length > 0 && (
        <div className="mt-1.5">
          <button className="flex items-center gap-1 text-[11.5px] text-danger" onClick={() => setShowErrors(!showErrors)}>
            {showErrors ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {j.errors.length} problem{j.errors.length === 1 ? "" : "s"}
          </button>
          {showErrors && (
            <ul className="selectable mt-1 max-h-40 space-y-1 overflow-auto text-[11px]">
              {j.errors.map((e, i) => (
                <li key={i} className="rounded bg-danger/10 px-2 py-1">
                  <div className="text-fg">{e.message}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function OperationsPanel() {
  const open = useUi((u) => u.opsOpen);
  const order = useOps((s) => s.order);
  const jobs = useOps((s) => s.jobs);
  const ref = useRef<HTMLDivElement>(null);
  const list = order.map((id) => jobs[id]).filter(Boolean) as JobSnapshot[];
  const activeJobs = list.filter(isActive);
  const done = list.filter((j) => !isActive(j));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest('[aria-label="File operations"]') && !t.closest('[role="dialog"]')) useUi.getState().setOpsOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  if (!open) return null;
  return (
    <div ref={ref} className="animate-pop fixed right-3 top-[86px] z-40 flex max-h-[70vh] w-[380px] flex-col rounded-xl border border-line bg-raised shadow-2xl" role="region" aria-label="File operations">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="flex-1 font-semibold">File operations</span>
        {done.length > 0 && (
          <button
            className="btn !h-6 !px-2 text-[12px]"
            onClick={() => {
              useOps.getState().clearFinished();
              void api.jobsClear();
            }}
          >
            Clear finished
          </button>
        )}
      </div>
      <div className="flex-1 space-y-2 overflow-auto p-2.5">
        {!list.length && <div className="py-8 text-center text-muted">No file operations yet</div>}
        {activeJobs.map((j) => (
          <JobRow key={j.id} j={j} />
        ))}
        {done.length > 0 && activeJobs.length > 0 && <div className="pt-1 text-[11px] font-semibold uppercase text-faint">History</div>}
        {done.map((j) => (
          <JobRow key={j.id} j={j} />
        ))}
      </div>
    </div>
  );
}

import { AlertTriangle, FolderOpen, Loader2, RefreshCw, Search, SlidersHorizontal, Square, Trash2, X } from "lucide-react";
import { emptyTrash, restoreFromTrash } from "../../actions/files";
import { goUp, refresh, runSearch, stopSearch } from "../../actions/nav";
import { useVisible } from "../../actions/view";
import { basename, TRASH } from "../../lib/paths";
import { useDirs, useSelection } from "../../store/dirs";
import { useTabs } from "../../store/tabs";
import { LocationBar } from "../layout/LocationBar";
import { FileView } from "./FileView";
import { LABEL_HEX } from "./FileItem";
import { useState } from "react";
import { SearchFilters } from "./SearchFilters";

export function Pane({ paneId, active, split, index }: { paneId: string; active: boolean; split: boolean; index: number }) {
  const pane = useTabs((s) => s.findPane(paneId));
  const dir = useDirs((s) => s.data[paneId]);
  const { entries } = useVisible(paneId);
  const hasSel = useSelection((s) => (s.sel[paneId]?.paths.size ?? 0) > 0);
  const [editFilters, setEditFilters] = useState(false);
  if (!pane) return null;
  const activate = () => {
    if (split && !active) useTabs.getState().setActivePane(index);
  };
  const search = pane.search;
  const loading = dir?.loading && !dir.entries.length;

  return (
    <section
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${split ? "rounded-lg border" : ""} ${
        split ? (active ? "border-accent/50" : "border-line opacity-[0.97]") : "border-transparent"
      } panel-surface`}
      onMouseDownCapture={activate}
    >
      {split && (
        <div className="flex items-center gap-2 border-b border-line px-2 py-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${active ? "bg-accent" : "bg-line"}`} />
          <LocationBar paneId={paneId} compact />
        </div>
      )}

      {search && (
        <div className="flex items-center gap-2 border-b border-line bg-accent/5 px-3 py-1.5 text-[12px]">
          {search.running ? <Loader2 size={14} className="animate-spin text-accent" /> : <Search size={14} className="text-accent" />}
          <span className="min-w-0 flex-1 truncate">
            {search.query.text ? <>Results for “<b>{search.query.text}</b>”</> : "Filtered results"} in{" "}
            <b>{basename(search.query.root)}</b>
            {search.query.recursive ? " and subfolders" : ""} — {search.found.toLocaleString()} found
            {!search.running && !search.complete && !search.error ? " (stopped or limit reached)" : ""}
            {search.error && <span className="text-danger"> — {search.error}</span>}
          </span>
          {search.running && (
            <button className="btn !h-6 !px-2 text-[12px]" onClick={() => stopSearch(paneId, false)}>
              <Square size={11} /> Stop
            </button>
          )}
          <button className="btn !h-6 !px-2 text-[12px]" onClick={() => setEditFilters(true)}>
            <SlidersHorizontal size={12} /> Filters
          </button>
          <button className="icon-btn !h-6 !min-w-6" onClick={() => stopSearch(paneId, true)} aria-label="Close search">
            <X size={14} />
          </button>
        </div>
      )}
      {editFilters && search && (
        <SearchFilters
          initial={search.query}
          onClose={() => setEditFilters(false)}
          onSearch={(q) => {
            setEditFilters(false);
            void runSearch(paneId, q);
          }}
        />
      )}

      {(pane.labelFilter || pane.tagFilter || pane.filter) && !search && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-1 text-[12px] text-muted">
          Showing only:
          {pane.filter && <Chip label={`name contains “${pane.filter}”`} onClear={() => useTabs.getState().updatePane(paneId, (p) => ({ ...p, filter: "" }))} />}
          {pane.labelFilter && (
            <Chip
              label={pane.labelFilter}
              color={LABEL_HEX[pane.labelFilter]}
              onClear={() => useTabs.getState().updatePane(paneId, (p) => ({ ...p, labelFilter: null }))}
            />
          )}
          {pane.tagFilter && <Chip label={`#${pane.tagFilter}`} onClear={() => useTabs.getState().updatePane(paneId, (p) => ({ ...p, tagFilter: null }))} />}
        </div>
      )}

      {pane.path === TRASH && !search && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px] text-muted">
          <Trash2 size={14} />
          <span className="flex-1">Items in the trash can be restored to their original location.</span>
          <button className="btn !h-6 !px-2 text-[12px]" disabled={!hasSel} onClick={() => restoreFromTrash(paneId)}>
            Restore
          </button>
          <button className="btn btn-danger !h-6 !px-2 text-[12px]" disabled={!dir?.entries.length} onClick={emptyTrash}>
            Empty Trash
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {dir?.error ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <AlertTriangle size={40} className="text-warn" strokeWidth={1.5} />
            <div className="text-[15px] font-semibold">Can't open this folder</div>
            <div className="selectable max-w-md text-muted">{dir.error.message}</div>
            <div className="flex gap-2">
              <button className="btn" onClick={() => goUp(paneId)}>
                Go to parent
              </button>
              <button className="btn" onClick={() => refresh(paneId)}>
                <RefreshCw size={14} /> Try again
              </button>
            </div>
          </div>
        ) : (
          <>
            <FileView paneId={paneId} active={active} onActivate={activate} />
            {loading && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <Loader2 size={26} className="animate-spin text-faint" />
              </div>
            )}
            {!dir?.loading && entries.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-faint">
                {search ? <Search size={40} strokeWidth={1.25} /> : pane.path === TRASH ? <Trash2 size={40} strokeWidth={1.25} /> : <FolderOpen size={40} strokeWidth={1.25} />}
                <div className="text-[13px]">
                  {search ? (search.running ? "Searching…" : "No matching files") : pane.path === TRASH ? "The trash is empty" : pane.filter ? "Nothing matches the filter" : "This folder is empty"}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Chip({ label, color, onClear }: { label: string; color?: string; onClear: () => void }) {
  return (
    <span className="flex items-center gap-1 rounded-full bg-hover py-0.5 pl-2 pr-1 text-fg">
      {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} />}
      {label}
      <button className="rounded-full p-0.5 hover:bg-hover" onClick={onClear} aria-label="Clear filter">
        <X size={11} />
      </button>
    </span>
  );
}

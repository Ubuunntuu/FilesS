import { memo, useEffect, useRef, useState } from "react";
import { formatBytes, formatDate, kindLabel } from "../../lib/format";
import { splitExt } from "../../lib/paths";
import type { FileEntry, FileMeta } from "../../lib/types";
import { useFolderSize } from "../../hooks/useFolderSize";
import { FileIcon } from "../ui/FileIcon";

export const LABEL_HEX: Record<string, string> = {
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#f5c400",
  green: "#30a46c",
  blue: "#3e63dd",
  purple: "#8e4ec6",
  gray: "#8b93a1",
};

export interface ItemDisplay {
  iconSize: number;
  thumbnails: boolean;
  thumbSize: number;
  video: boolean;
  pdf: boolean;
  showExtensions: boolean;
  folderSizes: boolean;
  checkboxes: boolean;
  renameSelectsBase: boolean;
}

interface ItemProps {
  entry: FileEntry;
  selected: boolean;
  focused: boolean;
  cut: boolean;
  dropTarget: boolean;
  renaming: boolean;
  meta: FileMeta | undefined;
  display: ItemDisplay;
  stamp: number;
  onRename: (entry: FileEntry, name: string | null) => void;
}

function displayName(e: FileEntry, showExt: boolean) {
  if (showExt || e.isDir) return e.name;
  const [base] = splitExt(e.name, e.isDir);
  return base || e.name;
}

function RenameInput({ entry, selectBase, onDone, className }: { entry: FileEntry; selectBase: boolean; onDone: (v: string | null) => void; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(entry.name);
  const done = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const end = selectBase ? splitExt(entry.name, entry.isDir)[0].length : entry.name.length;
    el.setSelectionRange(0, end || entry.name.length);
  }, [entry, selectBase]);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <textarea
      ref={ref}
      rows={1}
      spellCheck={false}
      value={value}
      className={`field selectable !h-auto resize-none !px-1.5 !py-0.5 text-center ${className ?? ""}`}
      onChange={(e) => setValue(e.target.value.replace(/\n/g, ""))}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(value.trim());
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(value.trim())}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}

function LabelDot({ meta }: { meta: FileMeta | undefined }) {
  if (!meta?.label) return null;
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: LABEL_HEX[meta.label] }} title={`Label: ${meta.label}`} />;
}

const stateClass = (p: { selected: boolean; focused: boolean; dropTarget: boolean; cut: boolean }) =>
  [
    p.dropTarget ? "!bg-accent/25 ring-2 ring-accent" : p.selected ? "bg-sel" : "hover:bg-hover",
    p.focused ? "ring-1 ring-accent/60" : "",
    p.cut ? "opacity-50" : "",
  ].join(" ");

/** Grid cell: large icon or thumbnail with up to two lines of name. */
export const GridItem = memo(function GridItem(p: ItemProps & { width: number; height: number }) {
  const { entry, display } = p;
  return (
    <div
      data-path={entry.path}
      data-drop-dir={entry.isDir && !entry.trash ? entry.path : undefined}
      className={`group flex flex-col items-center gap-1.5 rounded-lg px-1.5 pb-1.5 pt-2 transition-colors duration-100 ${stateClass(p)}`}
      style={{ width: p.width - 6, height: p.height - 6, margin: 3 }}
      title={entry.name}
    >
      <div className="flex shrink-0 items-center justify-center" style={{ height: display.iconSize, width: display.iconSize }}>
        <FileIcon
          entry={entry}
          size={display.iconSize}
          thumbnails={display.thumbnails}
          thumbSize={display.thumbSize}
          video={display.video}
          pdf={display.pdf}
          open={p.dropTarget}
        />
      </div>
      {p.renaming ? (
        <RenameInput entry={entry} selectBase={display.renameSelectsBase} onDone={(v) => p.onRename(entry, v)} className="w-full text-[12px]" />
      ) : (
        <div className="flex w-full min-w-0 items-start justify-center gap-1">
          <LabelDot meta={p.meta} />
          <span
            className={`line-clamp-2 break-all text-center text-[12px] leading-[1.3] ${p.selected ? "font-medium" : ""} ${entry.hidden ? "opacity-70" : ""}`}
          >
            {displayName(entry, display.showExtensions)}
          </span>
        </div>
      )}
    </div>
  );
});

function SizeCell({ entry, display, stamp }: { entry: FileEntry; display: ItemDisplay; stamp: number }) {
  const folder = useFolderSize(entry.path, entry.isDir && display.folderSizes && !entry.trash, stamp);
  if (entry.isDir) {
    if (!display.folderSizes) return <span className="text-faint">—</span>;
    if (folder === undefined) return <span className="animate-pulse text-faint">…</span>;
    if (folder === null) return <span className="text-faint">—</span>;
    return <span>{formatBytes(folder.apparent)}</span>;
  }
  return <span>{formatBytes(entry.size)}</span>;
}

export interface ListColumns {
  template: string;
  type: boolean;
  date: boolean;
}

/** Columns adapt to the pane width so narrow split panes stay readable. */
export function listColumns(width: number): ListColumns {
  if (width >= 660) return { template: "minmax(180px,1fr) 96px 150px 170px", type: true, date: true };
  if (width >= 470) return { template: "minmax(160px,1fr) 84px 160px", type: false, date: true };
  return { template: "minmax(120px,1fr) 80px", type: false, date: false };
}

/** List row: icon + name + size + type + date. */
export const ListItem = memo(function ListItem(p: ItemProps & { height: number; trashMode: boolean; columns: ListColumns }) {
  const { entry, display, columns } = p;
  const date = entry.trash ? entry.trash.deletedAt : entry.modified;
  return (
    <div
      data-path={entry.path}
      data-drop-dir={entry.isDir && !entry.trash ? entry.path : undefined}
      className={`mx-1.5 grid items-center gap-3 rounded-md px-2 transition-colors duration-100 ${stateClass(p)}`}
      style={{ height: p.height - 2, marginTop: 1, gridTemplateColumns: columns.template }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0">
          <FileIcon entry={entry} size={display.iconSize} thumbnails={display.thumbnails} thumbSize={64} video={display.video} pdf={display.pdf} />
        </span>
        {p.renaming ? (
          <RenameInput entry={entry} selectBase={display.renameSelectsBase} onDone={(v) => p.onRename(entry, v)} className="!text-left" />
        ) : (
          <>
            <span className={`truncate ${entry.hidden ? "opacity-70" : ""}`}>{displayName(entry, display.showExtensions)}</span>
            <LabelDot meta={p.meta} />
            {p.meta?.tags.slice(0, 3).map((t) => (
              <span key={t} className="shrink-0 rounded-full bg-hover px-1.5 text-[10px] text-muted">
                {t}
              </span>
            ))}
          </>
        )}
      </div>
      <div className="truncate text-right tabular-nums text-muted">
        <SizeCell entry={entry} display={display} stamp={p.stamp} />
      </div>
      {columns.type && <div className="truncate text-muted">{p.trashMode && entry.trash ? entry.trash.originalPath : kindLabel(entry.kind, entry.mime, entry.name)}</div>}
      {columns.date && <div className="truncate tabular-nums text-muted">{formatDate(date)}</div>}
    </div>
  );
});

/** Compact cell: small icon and a single-line name. */
export const CompactItem = memo(function CompactItem(p: ItemProps & { width: number; height: number }) {
  const { entry, display } = p;
  return (
    <div
      data-path={entry.path}
      data-drop-dir={entry.isDir && !entry.trash ? entry.path : undefined}
      className={`flex items-center gap-2 rounded-md px-2 transition-colors duration-100 ${stateClass(p)}`}
      style={{ width: p.width - 4, height: p.height - 2, margin: "1px 2px" }}
      title={entry.name}
    >
      <FileIcon entry={entry} size={Math.min(display.iconSize, 20)} thumbnails={false} thumbSize={0} video={false} pdf={false} />
      {p.renaming ? (
        <RenameInput entry={entry} selectBase={display.renameSelectsBase} onDone={(v) => p.onRename(entry, v)} className="!text-left" />
      ) : (
        <>
          <span className={`truncate ${entry.hidden ? "opacity-70" : ""}`}>{displayName(entry, display.showExtensions)}</span>
          <LabelDot meta={p.meta} />
        </>
      )}
    </div>
  );
});

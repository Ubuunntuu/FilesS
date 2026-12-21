import { ChevronLeft, ChevronRight, FileQuestion, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { selectedEntries } from "../../actions/files";
import { useVisible } from "../../actions/view";
import { api, assetUrl, AppError } from "../../lib/ipc";
import { formatBytes, formatDateFull, kindLabel, permissionString } from "../../lib/format";
import type { FileEntry, PdfPage, TextPreview } from "../../lib/types";
import { useSelection } from "../../store/dirs";
import { useSettings } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { FileIcon } from "../ui/FileIcon";

function Meta({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex gap-3 py-[3px] text-[12px]">
      <span className="w-[86px] shrink-0 text-muted">{k}</span>
      <span className="selectable min-w-0 flex-1 break-words">{v}</span>
    </div>
  );
}

function TextView({ entry, maxKb }: { entry: FileEntry; maxKb: number }) {
  const [t, setT] = useState<TextPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setT(null);
    setErr(null);
    api
      .textPreview(entry.path, maxKb * 1024)
      .then((r) => live && setT(r))
      .catch((e: AppError) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [entry.path, entry.modified, maxKb]);
  if (err) return <div className="p-3 text-[12px] text-danger">{err}</div>;
  if (!t) return <Loader2 className="m-4 animate-spin text-faint" size={18} />;
  if (t.binary) return <div className="p-3 text-[12px] text-muted">Binary file — no text preview.</div>;
  return (
    <div className="relative">
      <pre className="selectable max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-bg p-2.5 font-mono text-[11.5px] leading-[1.5]">
        {t.text || <span className="text-faint">(empty file)</span>}
      </pre>
      {t.truncated && <div className="mt-1 text-[11px] text-faint">Showing the first {formatBytes(maxKb * 1024)} of {formatBytes(t.totalSize)}.</div>}
    </div>
  );
}

function DocView({ entry }: { entry: FileEntry }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setText(null);
    setErr(null);
    api
      .documentText(entry.path)
      .then((r) => live && setText(r))
      .catch((e: AppError) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [entry.path, entry.modified]);
  if (err) return <div className="p-3 text-[12px] text-muted">{err}</div>;
  if (text === null) return <Loader2 className="m-4 animate-spin text-faint" size={18} />;
  return <div className="selectable max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 text-[12px] leading-relaxed">{text || "(no text)"}</div>;
}

function PdfView({ entry, width }: { entry: FileEntry; width: number }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PdfPage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setPage(1), [entry.path]);
  useEffect(() => {
    let live = true;
    setErr(null);
    api
      .pdfPage(entry.path, page, Math.round(width * window.devicePixelRatio))
      .then((d) => live && setData(d))
      .catch((e: AppError) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [entry.path, entry.modified, page, width]);
  if (err) return <div className="p-3 text-[12px] text-muted">{err}</div>;
  if (!data) return <Loader2 className="m-4 animate-spin text-faint" size={18} />;
  return (
    <div>
      <img src={assetUrl(data.image)} alt={`Page ${data.page}`} className="w-full rounded-lg border border-line bg-white shadow-sm" draggable={false} />
      {data.pages > 1 && (
        <div className="mt-2 flex items-center justify-center gap-2 text-[12px]">
          <button className="icon-btn !h-6" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
            <ChevronLeft size={14} />
          </button>
          Page {data.page} of {data.pages}
          <button className="icon-btn !h-6" disabled={page >= data.pages} onClick={() => setPage(page + 1)} aria-label="Next page">
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

function ImageView({ entry }: { entry: FileEntry }) {
  const [dims, setDims] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    setDims(null);
    api
      .imageInfo(entry.path)
      .then((d) => d.width && setDims(`${d.width} × ${d.height} px`))
      .catch(() => {});
  }, [entry.path, entry.modified]);
  return (
    <>
      {failed ? (
        <div className="p-3 text-[12px] text-muted">This image format can't be displayed.</div>
      ) : (
        <img
          src={`${assetUrl(entry.path)}?v=${entry.modified}`}
          alt={entry.name}
          className="max-h-[360px] w-full rounded-lg object-contain"
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
      {dims && <Meta k="Dimensions" v={dims} />}
    </>
  );
}

export function PreviewPanel() {
  const pane = useTabs((s) => s.activePane());
  const sel = useSelection((s) => s.sel[pane.id]);
  const { entries } = useVisible(pane.id);
  const p = useSettings((s) => s.settings.previews);
  const [width, setWidth] = useState(p.panelWidth);
  useEffect(() => setWidth(p.panelWidth), [p.panelWidth]);

  const entry = useMemo(() => {
    void entries;
    const sel2 = selectedEntries(pane.id);
    if (sel2.length === 1) return sel2[0]!;
    return null;
  }, [pane.id, sel, entries]);
  const count = sel?.paths.size ?? 0;
  const tooBig = entry && entry.size > 2_000_000_000;
  const f = p.formats;

  let body: React.ReactNode = null;
  if (entry && !entry.isDir && !entry.trash) {
    if (entry.kind === "image" && f.image) body = <ImageView entry={entry} />;
    else if (entry.kind === "video" && f.video && !tooBig)
      body = <video key={entry.path} src={assetUrl(entry.path)} controls autoPlay={p.autoplayMedia} preload="metadata" className="w-full rounded-lg bg-black" />;
    else if (entry.kind === "audio" && f.audio) body = <audio key={entry.path} src={assetUrl(entry.path)} controls autoPlay={p.autoplayMedia} preload="metadata" className="w-full" />;
    else if (entry.kind === "pdf" && f.pdf) body = <PdfView entry={entry} width={width - 28} />;
    else if (entry.kind === "code" && f.code) body = <TextView entry={entry} maxKb={p.maxTextKb} />;
    else if (entry.kind === "text" && f.text) body = <TextView entry={entry} maxKb={p.maxTextKb} />;
    else if (entry.kind === "document" && f.document && /\.(docx|odt|odp|ods|pptx|xlsx)$/i.test(entry.name)) body = <DocView entry={entry} />;
  }

  return (
    <aside className="relative flex shrink-0 flex-col border-l border-line" style={{ width }} aria-label="Preview">
      <div
        className="absolute -left-1 top-0 z-10 h-full w-2 cursor-col-resize"
        onMouseDown={(e) => {
          e.preventDefault();
          const startX = e.clientX;
          const startW = width;
          let w = startW;
          const move = (ev: MouseEvent) => {
            w = Math.min(900, Math.max(220, startW - (ev.clientX - startX)));
            setWidth(w);
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            useSettings.getState().update((d) => void (d.previews.panelWidth = w));
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
      <div className="flex-1 overflow-y-auto p-3.5">
        {!entry ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-faint">
            <FileQuestion size={36} strokeWidth={1.25} />
            <div className="text-[12.5px]">{count > 1 ? `${count} items selected` : "Select a file to preview it"}</div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {body ?? (
              <div className="flex justify-center py-4">
                <FileIcon entry={entry} size={96} thumbnails={false} thumbSize={0} video={false} pdf={false} />
              </div>
            )}
            <div>
              <div className="selectable mb-2 break-words text-[14px] font-semibold">{entry.name}</div>
              <Meta k="Type" v={entry.isDir ? "Folder" : kindLabel(entry.kind, entry.mime, entry.name)} />
              <Meta k="MIME" v={<span className="font-mono text-[11px]">{entry.mime}</span>} />
              {!entry.isDir && <Meta k="Size" v={`${formatBytes(entry.size)} (${entry.size.toLocaleString()} bytes)`} />}
              <Meta k="Modified" v={formatDateFull(entry.modified)} />
              {entry.created != null && <Meta k="Created" v={formatDateFull(entry.created)} />}
              <Meta k="Accessed" v={formatDateFull(entry.accessed)} />
              <Meta k="Permissions" v={<span className="font-mono text-[11px]">{permissionString(entry.mode, entry.isDir, entry.isSymlink)}</span>} />
              {entry.trash && <Meta k="Original" v={entry.trash.originalPath} />}
              <Meta k="Location" v={<span className="font-mono text-[11px]">{entry.path}</span>} />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

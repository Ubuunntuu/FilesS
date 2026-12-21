import {
  AppWindow,
  Archive,
  File,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  Link2,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import { assetUrl } from "../../lib/ipc";
import { cachedThumb, canThumbnail, isDirectImage, requestThumb } from "../../lib/thumbs";
import type { FileEntry, FileKind } from "../../lib/types";

const KIND_ICON: Record<FileKind, LucideIcon> = {
  folder: Folder,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  pdf: FileText,
  archive: Archive,
  document: FileText,
  text: FileText,
  code: FileCode2,
  executable: AppWindow,
  other: File,
};

const KIND_COLOR: Record<FileKind, string> = {
  folder: "var(--accent)",
  image: "#e5a00d",
  video: "#d6409f",
  audio: "#8e4ec6",
  pdf: "#e5484d",
  archive: "#a18072",
  document: "#3e63dd",
  text: "#6e7a8a",
  code: "#12a594",
  executable: "#30a46c",
  other: "#8b93a1",
};

export const iconFor = (kind: FileKind) => KIND_ICON[kind] ?? File;

/** Large, colored folder glyph used in grid view. */
function FolderGlyph({ size, open }: { size: number; open?: boolean }) {
  const Icon = open ? FolderOpen : Folder;
  return <Icon size={size} strokeWidth={1.25} style={{ color: "var(--accent)", fill: "color-mix(in srgb, var(--accent) 22%, transparent)" }} />;
}

interface Props {
  entry: FileEntry;
  size: number;
  thumbnails: boolean;
  thumbSize: number;
  video: boolean;
  pdf: boolean;
  open?: boolean;
}

export const FileIcon = memo(function FileIcon({ entry, size, thumbnails, thumbSize, video, pdf, open }: Props) {
  const wantThumb = thumbnails && size >= 28 && canThumbnail(entry, video, pdf);
  const direct = thumbnails && size >= 28 && isDirectImage(entry) && !entry.trash;
  const [url, setUrl] = useState<string | null | undefined>(() => (wantThumb ? cachedThumb(entry, thumbSize) : undefined));

  useEffect(() => {
    if (!wantThumb) {
      setUrl(undefined);
      return;
    }
    // Defer slightly so fast scrolling does not enqueue every row.
    let unsub = () => {};
    const t = setTimeout(() => {
      unsub = requestThumb(entry, thumbSize, video, pdf, setUrl);
    }, 60);
    return () => {
      clearTimeout(t);
      unsub();
    };
  }, [wantThumb, entry, thumbSize, video, pdf]);

  const img = direct ? assetUrl(entry.path) : url;
  const link = entry.isSymlink ? (
    <span
      className="absolute bottom-0 right-0 rounded-full bg-panel p-[1px] shadow"
      style={{ color: entry.brokenLink ? "var(--danger)" : "var(--muted)" }}
    >
      <Link2 size={Math.max(9, size * 0.28)} />
    </span>
  ) : null;

  if (img) {
    return (
      <span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <img
          src={img}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="max-h-full max-w-full rounded-[4px] object-contain shadow-sm"
          onError={() => setUrl(null)}
        />
        {entry.kind === "video" && (
          <span className="absolute inset-x-0 bottom-0 mx-auto h-1 w-1/2 rounded-full bg-black/40" />
        )}
        {link}
      </span>
    );
  }
  if (entry.isDir) {
    return (
      <span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
        <FolderGlyph size={size} open={open} />
        {link}
      </span>
    );
  }
  const Icon = KIND_ICON[entry.kind] ?? File;
  return (
    <span className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <Icon size={size * 0.92} strokeWidth={size > 40 ? 1.1 : 1.6} style={{ color: KIND_COLOR[entry.kind] }} />
      {link}
    </span>
  );
});

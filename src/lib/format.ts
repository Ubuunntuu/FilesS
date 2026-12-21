// Formatting helpers for sizes, dates, durations and permissions.

export function formatBytes(n: number, decimals = 1): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1000) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let v = n;
  let i = -1;
  do {
    v /= 1000;
    i++;
  } while (v >= 1000 && i < units.length - 1);
  return `${v.toFixed(v >= 100 ? 0 : decimals)} ${units[i]}`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const timeFmt = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "long" });

export function formatDate(ms: number | null | undefined, now = Date.now()): string {
  if (ms == null) return "—";
  const d = new Date(ms);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((today.getTime() - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000);
  if (diffDays === 0) return `Today, ${timeFmt.format(d)}`;
  if (diffDays === 1) return `Yesterday, ${timeFmt.format(d)}`;
  if (diffDays > 1 && diffDays < 7) return `${dayFmt.format(d)}, ${timeFmt.format(d)}`;
  return dateFmt.format(d);
}

export function formatDateFull(ms: number | null | undefined): string {
  if (ms == null) return "Not available";
  return new Date(ms).toLocaleString();
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${Math.ceil(seconds)} s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min ${Math.round(seconds % 60)} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export function permissionString(mode: number, isDir: boolean, isLink = false): string {
  const t = isLink ? "l" : isDir ? "d" : "-";
  const bits = ["r", "w", "x"];
  let s = t;
  for (let shift = 6; shift >= 0; shift -= 3) {
    for (let b = 0; b < 3; b++) {
      s += (mode >> (shift + 2 - b)) & 1 ? bits[b] : "-";
    }
  }
  return s;
}

export function kindLabel(kind: string, mime: string, name: string): string {
  const ext = name.includes(".") ? name.split(".").pop()!.toUpperCase() : "";
  switch (kind) {
    case "folder":
      return "Folder";
    case "image":
      return `${ext || "Image"} image`;
    case "video":
      return `${ext || "Video"} video`;
    case "audio":
      return `${ext || "Audio"} audio`;
    case "pdf":
      return "PDF document";
    case "archive":
      return `${ext || "Archive"} archive`;
    case "document":
      return `${ext} document`;
    case "code":
      return `${ext || "Source"} source`;
    case "text":
      return ext ? `${ext} text` : "Text";
    case "executable":
      return "Program";
    default:
      return ext ? `${ext} file` : mime === "application/octet-stream" ? "File" : mime;
  }
}

/** Let a vertical mouse wheel scroll a horizontal strip (breadcrumbs, tabs). */
export function wheelToHorizontal(e: { deltaX: number; deltaY: number; currentTarget: HTMLElement }) {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
}

// Pure path helpers (POSIX). Special locations use the scheme form "trash:" / "recent:".

export const TRASH = "trash:";
export const RECENT = "recent:";

export const isSpecial = (p: string) => p === TRASH || p === RECENT;

export function basename(p: string): string {
  if (p === "/") return "/";
  if (p === TRASH) return "Trash";
  if (p === RECENT) return "Recent";
  const trimmed = p.endsWith("/") ? p.slice(0, -1) : p;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

export function dirname(p: string): string {
  if (isSpecial(p) || p === "/") return p;
  const trimmed = p.endsWith("/") ? p.slice(0, -1) : p;
  const i = trimmed.lastIndexOf("/");
  return i <= 0 ? "/" : trimmed.slice(0, i);
}

export function join(dir: string, name: string): string {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

export function isWithin(inner: string, outer: string): boolean {
  if (outer === "/") return inner.startsWith("/");
  return inner === outer || inner.startsWith(outer + "/");
}

export interface Crumb {
  label: string;
  path: string;
}

/** Breadcrumb segments; the home folder is shown as a single "Home" crumb. */
export function breadcrumbs(p: string, home: string): Crumb[] {
  if (p === TRASH) return [{ label: "Trash", path: TRASH }];
  if (p === RECENT) return [{ label: "Recent", path: RECENT }];
  const crumbs: Crumb[] = [];
  let rest = p;
  if (home && isWithin(p, home)) {
    crumbs.push({ label: "Home", path: home });
    rest = p.slice(home.length);
  } else {
    crumbs.push({ label: "/", path: "/" });
  }
  let acc = crumbs[0]!.path;
  for (const part of rest.split("/").filter(Boolean)) {
    acc = join(acc, part);
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

/**
 * How many crumbs after the first to fold into a "…" menu so the rest fit in
 * `available` pixels. The first (root/home) and last (current) crumb always
 * stay visible; when even that is too wide, the last crumb truncates instead.
 */
export function crumbsToHide(widths: number[], available: number, ellipsisWidth: number): number {
  const total = widths.reduce((a, b) => a + b, 0);
  if (total <= available || widths.length <= 2) return 0;
  let shown = total + ellipsisWidth;
  const max = widths.length - 2;
  for (let h = 1; h <= max; h++) {
    shown -= widths[h]!;
    if (shown <= available) return h;
  }
  return max;
}

/** "photo.jpg" → ["photo", ".jpg"]; handles .tar.gz and dotfiles. */
export function splitExt(name: string, isDir = false): [string, string] {
  if (isDir) return [name, ""];
  if (name.startsWith(".") && name.indexOf(".", 1) === -1) return [name, ""];
  const lower = name.toLowerCase();
  for (const multi of [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"]) {
    if (lower.endsWith(multi) && lower.length > multi.length) {
      return [name.slice(0, -multi.length), name.slice(-multi.length)];
    }
  }
  const i = name.lastIndexOf(".");
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ""];
}

/** Pick a non-colliding name like "New Folder 2". */
export function uniqueName(base: string, taken: Set<string>, ext = ""): string {
  if (!taken.has(base + ext)) return base + ext;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function expandHome(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return join(home, p.slice(2));
  return p;
}

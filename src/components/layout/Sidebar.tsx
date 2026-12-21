import {
  Bookmark,
  ChevronDown,
  Clock,
  Disc,
  Download,
  Eject,
  FileText,
  Folder,
  Globe,
  HardDrive,
  Home,
  Image,
  Monitor,
  Music,
  Plus,
  Server,
  Tag,
  Trash2,
  Usb,
  Video,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { navigate, openFolder, activePaneId } from "../../actions/nav";
import { api, AppError } from "../../lib/ipc";
import { formatBytes } from "../../lib/format";
import { TRASH } from "../../lib/paths";
import type { Volume } from "../../lib/types";
import { resolveToken, useEnv } from "../../store/env";
import { useSettings, type SidebarItem, type SidebarSection } from "../../store/settings";
import { useTabs } from "../../store/tabs";
import { useUi } from "../../store/ui";
import { LABEL_HEX } from "../panes/FileItem";

const PLACE_ICONS: Record<string, LucideIcon> = {
  home: Home,
  desktop: Monitor,
  downloads: Download,
  documents: FileText,
  pictures: Image,
  videos: Video,
  music: Music,
  recent: Clock,
  trash: Trash2,
  bookmark: Bookmark,
  folder: Folder,
  network: Globe,
};

function Row({
  icon: Icon,
  label,
  active,
  onClick,
  onAux,
  onContext,
  dropDir,
  right,
  sub,
  color,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick: () => void;
  onAux?: () => void;
  onContext?: (e: React.MouseEvent) => void;
  dropDir?: string;
  right?: React.ReactNode;
  sub?: React.ReactNode;
  color?: string;
}) {
  const over = useUi((u) => (dropDir && u.dragging?.over === dropDir ? true : false));
  return (
    <div
      role="button"
      tabIndex={0}
      data-drop-dir={dropDir}
      className={`group flex cursor-default flex-col justify-center rounded-lg px-2 py-[5px] transition-colors ${
        over ? "bg-accent/25 ring-1 ring-accent" : active ? "bg-sel font-medium text-fg" : "text-fg/90 hover:bg-hover"
      }`}
      onClick={onClick}
      onKeyDown={(e) => e.key === "Enter" && onClick()}
      onMouseDown={(e) => {
        if (e.button === 1 && onAux) {
          e.preventDefault();
          onAux();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContext?.(e);
      }}
      title={label}
    >
      <div className="flex items-center gap-2.5">
        <Icon size={16} className={active ? "text-accent" : "text-muted"} style={color ? { color } : undefined} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {right}
      </div>
      {sub}
    </div>
  );
}

function volumeIcon(v: Volume): LucideIcon {
  switch (v.kind) {
    case "removable":
      return Usb;
    case "optical":
      return Disc;
    case "network":
      return Server;
    default:
      return HardDrive;
  }
}

function CapacityBar({ v }: { v: Volume }) {
  if (!v.total || !v.mountPoint || v.kind === "network") return null;
  const used = 1 - v.free / v.total;
  return (
    <div className="ml-[26px] mt-1 flex items-center gap-2">
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-hover">
        <div className="h-full rounded-full" style={{ width: `${used * 100}%`, background: used > 0.9 ? "var(--danger)" : "var(--accent)" }} />
      </div>
      <span className="shrink-0 text-[10px] text-faint">{formatBytes(v.free)} free</span>
    </div>
  );
}

export function Sidebar() {
  const sb = useSettings((s) => s.settings.sidebar);
  const update = useSettings((s) => s.update);
  const path = useTabs((s) => s.activePane().path);
  const volumes = useEnv((s) => s.volumes);
  const tags = useEnv((s) => s.tags);
  const trashCount = useEnv((s) => s.trashCount);
  const dirs = useEnv((s) => s.dirs);
  const resizing = useRef(false);

  useEffect(() => {
    void useEnv.getState().refreshVolumes();
    void useEnv.getState().refreshTags();
    void useEnv.getState().refreshTrash();
    // Device changes are rare; refresh on focus instead of polling constantly.
    const onFocus = () => void useEnv.getState().refreshVolumes();
    window.addEventListener("focus", onFocus);
    const t = setInterval(() => document.hasFocus() && void useEnv.getState().refreshVolumes(), 15000);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearInterval(t);
    };
  }, []);

  const go = (p: string) => void navigate(activePaneId(), p);
  const goNew = (p: string) => openFolder(activePaneId(), resolveToken(p) ?? p, "tab");
  const toast = useUi.getState().toast;

  const mountAndGo = async (v: Volume) => {
    if (v.mountPoint) return go(v.mountPoint);
    if (!v.device) return;
    try {
      const mp = await api.mount(v.device);
      await useEnv.getState().refreshVolumes();
      go(mp);
    } catch (e) {
      toast(`Could not mount ${v.label}: ${(e as AppError).message}`, "error");
    }
  };

  const unmount = async (v: Volume, eject: boolean) => {
    try {
      // Leave the volume first so we do not keep it busy.
      for (const t of useTabs.getState().tabs)
        for (const p of t.panes) if (v.mountPoint && (p.path === v.mountPoint || p.path.startsWith(v.mountPoint + "/"))) await navigate(p.id, useEnv.getState().home);
      // udisks resolves the drive that owns the partition when powering off.
      if (eject && v.device) await api.eject(v.device);
      else await api.unmount(v.device ?? v.mountPoint!);
      toast(eject ? `${v.label} can be safely removed` : `${v.label} unmounted`, "success");
    } catch (e) {
      toast((e as AppError).message, "error");
    }
    void useEnv.getState().refreshVolumes();
  };

  const sectionMenu = (e: React.MouseEvent, sec: SidebarSection, item?: SidebarItem) =>
    useUi.getState().setMenu({
      x: e.clientX,
      y: e.clientY,
      paneId: activePaneId(),
      target: null,
      kind: "sidebar",
      sidebar: { sectionId: sec.id, itemId: item?.id, path: item ? resolveToken(item.path) ?? item.path : undefined },
    });

  const header = (sec: SidebarSection, extra?: React.ReactNode) => {
    const collapsed = sb.collapsedSections.includes(sec.id);
    const isBookmarkTarget = sec.kind === "bookmarks" || sec.kind === "custom";
    return (
      <div
        className="group mb-0.5 mt-3 flex items-center gap-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-faint first:mt-1"
        data-bookmark-section={isBookmarkTarget ? sec.id : undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          sectionMenu(e, sec);
        }}
      >
        <button
          className="flex flex-1 items-center gap-1 text-left hover:text-muted"
          onClick={() =>
            update((d) => {
              const c = d.sidebar.collapsedSections;
              d.sidebar.collapsedSections = c.includes(sec.id) ? c.filter((x) => x !== sec.id) : [...c, sec.id];
            })
          }
          aria-expanded={!collapsed}
        >
          <span className="truncate">{sec.title}</span>
          <ChevronDown size={12} className={`opacity-0 transition group-hover:opacity-100 ${collapsed ? "-rotate-90" : ""}`} />
        </button>
        {extra}
      </div>
    );
  };

  const renderSection = (sec: SidebarSection) => {
    if (sb.hiddenSections.includes(sec.id)) return null;
    const collapsed = sb.collapsedSections.includes(sec.id);
    switch (sec.kind) {
      case "places":
      case "bookmarks":
      case "custom": {
        const items = sec.items
          .map((it) => ({ it, resolved: resolveToken(it.path) }))
          .filter((x) => x.resolved !== null || !x.it.path.startsWith("xdg:"));
        if (sec.kind !== "places" && !items.length && collapsed) return <div key={sec.id}>{header(sec)}</div>;
        return (
          <div key={sec.id}>
            {header(sec)}
            {!collapsed && items.length === 0 && (
              <div className="px-2 py-1 text-[12px] text-faint" data-bookmark-section={sec.id}>
                Drag folders here, or right-click a folder → Add to {sec.title}
              </div>
            )}
            {!collapsed &&
              items.map(({ it, resolved }) => {
                const target = resolved ?? it.path;
                const Icon = PLACE_ICONS[it.icon ?? "folder"] ?? Folder;
                return (
                  <Row
                    key={it.id}
                    icon={Icon}
                    label={it.label}
                    active={path === target}
                    onClick={() => go(target)}
                    onAux={() => goNew(target)}
                    onContext={(e) => sectionMenu(e, sec, it)}
                    dropDir={target === TRASH || target.startsWith("recent") ? undefined : target}
                    right={it.id === "trash" && trashCount > 0 ? <span className="text-[11px] text-faint">{trashCount}</span> : undefined}
                  />
                );
              })}
          </div>
        );
      }
      case "devices": {
        const devs = volumes.filter((v) => v.kind !== "network");
        if (!devs.length) return null;
        return (
          <div key={sec.id}>
            {header(sec)}
            {!collapsed &&
              devs.map((v) => (
                <Row
                  key={v.id}
                  icon={volumeIcon(v)}
                  label={v.label}
                  active={!!v.mountPoint && path === v.mountPoint}
                  onClick={() => void mountAndGo(v)}
                  onAux={() => v.mountPoint && goNew(v.mountPoint)}
                  dropDir={v.mountPoint ?? undefined}
                  onContext={(e) =>
                    useUi.getState().setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      paneId: activePaneId(),
                      target: null,
                      kind: "sidebar",
                      sidebar: { sectionId: sec.id, volumeId: v.id, path: v.mountPoint ?? undefined },
                    })
                  }
                  right={
                    v.canUnmount || v.canEject ? (
                      <button
                        className="rounded p-0.5 text-muted opacity-60 hover:bg-hover hover:opacity-100"
                        title={v.canEject ? "Safely remove" : "Unmount"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void unmount(v, v.canEject);
                        }}
                      >
                        <Eject size={13} />
                      </button>
                    ) : !v.mountPoint ? (
                      <span className="text-[10px] text-faint">not mounted</span>
                    ) : undefined
                  }
                  sub={<CapacityBar v={v} />}
                />
              ))}
          </div>
        );
      }
      case "network": {
        const mounts = volumes.filter((v) => v.kind === "network");
        return (
          <div key={sec.id}>
            {header(
              sec,
              <button className="rounded p-0.5 opacity-0 hover:bg-hover group-hover:opacity-100" title="Connect to server" onClick={() => useUi.getState().openDialog({ type: "network" })}>
                <Plus size={12} />
              </button>,
            )}
            {!collapsed && (
              <>
                {mounts.map((v) => (
                  <Row
                    key={v.id}
                    icon={Server}
                    label={v.label}
                    active={path === v.mountPoint}
                    onClick={() => v.mountPoint && go(v.mountPoint)}
                    dropDir={v.mountPoint ?? undefined}
                    right={
                      v.canUnmount ? (
                        <button
                          className="rounded p-0.5 text-muted opacity-60 hover:bg-hover hover:opacity-100"
                          title="Disconnect"
                          onClick={(e) => {
                            e.stopPropagation();
                            void unmount(v, false);
                          }}
                        >
                          <Eject size={13} />
                        </button>
                      ) : undefined
                    }
                  />
                ))}
                {sb.networkLocations.map((n) => (
                  <Row
                    key={n.id}
                    icon={Globe}
                    label={n.label}
                    onClick={() => useUi.getState().openDialog({ type: "network", uri: n.path })}
                    onContext={(e) => sectionMenu(e, { ...sec, items: sb.networkLocations }, n)}
                  />
                ))}
                <Row icon={Plus} label="Connect to server…" onClick={() => useUi.getState().openDialog({ type: "network" })} />
              </>
            )}
          </div>
        );
      }
      case "tags": {
        const pane = useTabs.getState().activePane();
        return (
          <div key={sec.id}>
            {header(sec)}
            {!collapsed && (
              <>
                <div className="flex flex-wrap gap-1.5 px-2 py-1.5">
                  {Object.entries(LABEL_HEX).map(([name, hex]) => (
                    <button
                      key={name}
                      title={`Show ${name}-labeled items`}
                      className={`h-4 w-4 rounded-full transition-transform hover:scale-125 ${pane.labelFilter === name ? "ring-2 ring-fg/50 ring-offset-1 ring-offset-panel" : ""}`}
                      style={{ background: hex }}
                      onClick={() => useTabs.getState().updatePane(pane.id, (p) => ({ ...p, labelFilter: p.labelFilter === name ? null : name }))}
                    />
                  ))}
                </div>
                {tags.map((t) => (
                  <Row
                    key={t.name}
                    icon={Tag}
                    color={LABEL_HEX[t.color] ?? t.color}
                    label={t.name}
                    active={pane.tagFilter === t.name}
                    onClick={() => useTabs.getState().updatePane(pane.id, (p) => ({ ...p, tagFilter: p.tagFilter === t.name ? null : t.name }))}
                    right={<span className="text-[11px] text-faint">{t.count}</span>}
                    onContext={() => useUi.getState().openDialog({ type: "tags", paths: [] })}
                  />
                ))}
                {!tags.length && <div className="px-2 py-1 text-[12px] text-faint">Right-click files → Tags to create one</div>}
              </>
            )}
          </div>
        );
      }
    }
  };

  void dirs;
  return (
    <aside className="relative flex shrink-0 flex-col border-r border-line" style={{ width: sb.width }} aria-label="Sidebar">
      <nav className="flex-1 overflow-y-auto px-2 pb-4 pt-1 text-[13px]">{sb.sections.map(renderSection)}</nav>
      <div
        className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize"
        onMouseDown={(e) => {
          e.preventDefault();
          resizing.current = true;
          const startX = e.clientX;
          const startW = sb.width;
          const move = (ev: MouseEvent) => {
            const w = Math.min(480, Math.max(160, startW + ev.clientX - startX));
            useSettings.getState().replace({ ...useSettings.getState().settings, sidebar: { ...useSettings.getState().settings.sidebar, width: w } }, false);
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            useSettings.getState().update(() => {});
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
        aria-hidden
      />
    </aside>
  );
}

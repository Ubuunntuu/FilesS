import {
  Columns3,
  Cpu,
  FileCog,
  Files,
  Gauge,
  Keyboard,
  LayoutPanelLeft,
  MousePointerClick,
  Palette,
  PanelTop,
  Search,
  Settings2,
  SlidersHorizontal,
  Wrench,
  Eye,
  X,
} from "lucide-react";
import { useState } from "react";
import { useSettings, type Settings } from "../../store/settings";
import { Advanced } from "./Advanced";
import { Associations, ContextMenus, KeyboardShortcuts, ToolbarEditor } from "./Editors";
import { NumberRow, Row, Section, SelectRow, SwitchRow, TextRow } from "./controls";

const CATEGORIES = [
  ["appearance", "Appearance", Palette],
  ["general", "General", Settings2],
  ["navigation", "Navigation", MousePointerClick],
  ["files", "Files & folders", Files],
  ["previews", "Previews", Eye],
  ["performance", "Performance", Gauge],
  ["sidebar", "Sidebar", LayoutPanelLeft],
  ["tabs", "Tabs", PanelTop],
  ["search", "Search", Search],
  ["toolbar", "Toolbar", SlidersHorizontal],
  ["keyboard", "Keyboard", Keyboard],
  ["associations", "File associations", FileCog],
  ["menus", "Context menu & actions", Columns3],
  ["advanced", "Advanced", Wrench],
] as const;

type Cat = (typeof CATEGORIES)[number][0];

const ACCENTS = ["#5b6cff", "#3e63dd", "#0090ff", "#12a594", "#30a46c", "#e5a00d", "#f76b15", "#e5484d", "#d6409f", "#8e4ec6", "#6e7a8a"];

export function SettingsDialog({ onClose, section }: { onClose: () => void; section?: string }) {
  const [cat, setCat] = useState<Cat>((section as Cat) ?? "appearance");
  const s = useSettings((st) => st.settings);
  const update = useSettings((st) => st.update);
  const reset = useSettings((st) => st.reset);
  const up = (fn: (d: Settings) => void) => update(fn);

  const resettable: Partial<Record<Cat, keyof Settings>> = {
    appearance: "appearance",
    general: "general",
    navigation: "navigation",
    files: "files",
    previews: "previews",
    performance: "performance",
    sidebar: "sidebar",
    tabs: "tabs",
    search: "search",
    toolbar: "toolbar",
    keyboard: "shortcuts",
  };

  const page = () => {
    switch (cat) {
      case "appearance":
        return (
          <>
            <Section title="Theme">
              <SelectRow
                label="Color scheme"
                value={s.appearance.theme}
                options={[
                  ["system", "Follow system"],
                  ["light", "Light"],
                  ["dark", "Dark"],
                ]}
                onChange={(v) => up((d) => void (d.appearance.theme = v))}
              />
              <Row label="Accent color">
                <div className="flex flex-wrap items-center gap-1.5">
                  {ACCENTS.map((c) => (
                    <button
                      key={c}
                      className={`h-6 w-6 rounded-full transition-transform hover:scale-110 ${s.appearance.accent === c ? "ring-2 ring-fg/60 ring-offset-2 ring-offset-panel" : ""}`}
                      style={{ background: c }}
                      onClick={() => up((d) => void (d.appearance.accent = c))}
                      aria-label={`Accent ${c}`}
                    />
                  ))}
                  <input type="color" className="h-7 w-9 cursor-pointer rounded border border-line bg-transparent" value={s.appearance.accent} onChange={(e) => up((d) => void (d.appearance.accent = e.target.value))} aria-label="Custom accent" />
                </div>
              </Row>
            </Section>
            <Section title="Motion">
              <SwitchRow label="Animations" desc="Subtle transitions for menus, dialogs and hover states." value={s.appearance.animations} onChange={(v) => up((d) => void (d.appearance.animations = v))} />
              <SelectRow
                label="Reduced motion"
                desc="Accessibility: remove animations entirely."
                value={s.appearance.reducedMotion}
                options={[
                  ["system", "Follow system"],
                  ["on", "Always reduce"],
                  ["off", "Never reduce"],
                ]}
                onChange={(v) => up((d) => void (d.appearance.reducedMotion = v))}
              />
            </Section>
            <Section title="Layout">
              <SelectRow
                label="Interface density"
                value={s.appearance.density}
                options={[
                  ["compact", "Compact"],
                  ["comfortable", "Comfortable"],
                  ["spacious", "Spacious"],
                ]}
                onChange={(v) => up((d) => void (d.appearance.density = v))}
              />
              <NumberRow label="Font size" value={s.appearance.fontSize} min={10} max={20} unit="px" slider onChange={(v) => up((d) => void (d.appearance.fontSize = v))} />
              <NumberRow label="Grid icon size" value={s.appearance.gridIconSize} min={40} max={256} step={8} unit="px" slider onChange={(v) => up((d) => void (d.appearance.gridIconSize = v))} />
              <NumberRow label="List icon size" value={s.appearance.listIconSize} min={14} max={40} step={2} unit="px" slider onChange={(v) => up((d) => void (d.appearance.listIconSize = v))} />
            </Section>
            <Section title="Transparency" desc="Uses a translucent window background where the compositor supports it. Takes effect for new windows after a restart.">
              <SwitchRow label="Translucent background" value={s.appearance.transparency} onChange={(v) => up((d) => void (d.appearance.transparency = v))} />
              <NumberRow
                label="Opacity"
                value={Math.round(s.appearance.opacity * 100)}
                min={60}
                max={100}
                unit="%"
                slider
                onChange={(v) => up((d) => void (d.appearance.opacity = v / 100))}
              />
            </Section>
          </>
        );
      case "general":
        return (
          <>
            <Section title="Startup">
              <SelectRow
                label="When FilesS starts"
                value={s.general.startupBehavior}
                options={[
                  ["restore", "Restore previous session"],
                  ["home", "Open the home folder"],
                  ["custom", "Open a specific folder"],
                ]}
                onChange={(v) => up((d) => void (d.general.startupBehavior = v))}
              />
              {s.general.startupBehavior === "custom" && (
                <TextRow label="Startup folder" value={s.general.startupLocation} mono onChange={(v) => up((d) => void (d.general.startupLocation = v))} />
              )}
              <SelectRow
                label="Default view"
                desc="Used for new tabs and folders."
                value={s.general.defaultViewMode}
                options={[
                  ["grid", "Grid"],
                  ["list", "List"],
                  ["compact", "Compact"],
                ]}
                onChange={(v) => up((d) => void (d.general.defaultViewMode = v))}
              />
            </Section>
            <Section title="Window" desc="Size of newly opened windows.">
              <NumberRow label="Default width" value={s.general.windowWidth} min={640} max={7680} step={10} unit="px" onChange={(v) => up((d) => void (d.general.windowWidth = v))} />
              <NumberRow label="Default height" value={s.general.windowHeight} min={420} max={4320} step={10} unit="px" onChange={(v) => up((d) => void (d.general.windowHeight = v))} />
            </Section>
            <Section title="Safety">
              <SwitchRow label="Confirm before moving to trash" value={s.general.confirmTrash} onChange={(v) => up((d) => void (d.general.confirmTrash = v))} />
              <SwitchRow
                label="Confirm permanent deletion"
                desc="Strongly recommended. Permanently deleted files cannot be recovered."
                value={s.general.confirmDelete}
                onChange={(v) => up((d) => void (d.general.confirmDelete = v))}
              />
            </Section>
          </>
        );
      case "navigation":
        return (
          <Section title="Navigation">
            <SelectRow
              label="Open items with"
              value={s.navigation.clickMode}
              options={[
                ["double", "Double click"],
                ["single", "Single click"],
              ]}
              onChange={(v) => up((d) => void (d.navigation.clickMode = v))}
            />
            <SwitchRow label="Breadcrumb location bar" desc="Off shows an editable path field instead." value={s.navigation.breadcrumbs} onChange={(v) => up((d) => void (d.navigation.breadcrumbs = v))} />
            <SelectRow
              label="Opening folders"
              value={s.navigation.folderOpen}
              options={[
                ["same", "In the same tab"],
                ["newTab", "In a new tab"],
              ]}
              onChange={(v) => up((d) => void (d.navigation.folderOpen = v))}
            />
            <SelectRow
              label="Middle click on a folder"
              value={s.navigation.middleClick}
              options={[
                ["newTab", "Opens a new tab"],
                ["newWindow", "Opens a new window"],
              ]}
              onChange={(v) => up((d) => void (d.navigation.middleClick = v))}
            />
            <NumberRow label="History length" desc="Back/forward entries kept per panel." value={s.navigation.historyLimit} min={10} max={1000} step={10} onChange={(v) => up((d) => void (d.navigation.historyLimit = v))} />
            <SwitchRow label="Type to select" desc="Typing a name jumps to the first match." value={s.navigation.typeAhead} onChange={(v) => up((d) => void (d.navigation.typeAhead = v))} />
          </Section>
        );
      case "files":
        return (
          <>
            <Section title="Display">
              <SwitchRow label="Show hidden files" value={s.files.showHidden} onChange={(v) => up((d) => void (d.files.showHidden = v))} />
              <SwitchRow label="Show file extensions" value={s.files.showExtensions} onChange={(v) => up((d) => void (d.files.showExtensions = v))} />
              <SwitchRow label="Show thumbnails" value={s.files.showThumbnails} onChange={(v) => up((d) => void (d.files.showThumbnails = v))} />
              <SwitchRow
                label="Show folder sizes in list view"
                desc="Calculated in the background, a few folders at a time."
                value={s.files.showFolderSizes}
                onChange={(v) => up((d) => void (d.files.showFolderSizes = v))}
              />
            </Section>
            <Section title="Sorting">
              <SelectRow
                label="Default sort"
                value={s.files.defaultSort.key}
                options={[
                  ["name", "Name"],
                  ["size", "Size"],
                  ["type", "Type"],
                  ["modified", "Modified"],
                  ["created", "Created"],
                  ["accessed", "Accessed"],
                ]}
                onChange={(v) => up((d) => void (d.files.defaultSort.key = v))}
              />
              <SelectRow
                label="Default order"
                value={s.files.defaultSort.dir}
                options={[
                  ["asc", "Ascending"],
                  ["desc", "Descending"],
                ]}
                onChange={(v) => up((d) => void (d.files.defaultSort.dir = v))}
              />
              <SelectRow
                label="Folders"
                value={s.files.folders}
                options={[
                  ["first", "Before files"],
                  ["last", "After files"],
                  ["mixed", "Mixed with files"],
                ]}
                onChange={(v) => up((d) => void (d.files.folders = v))}
              />
              <SelectRow
                label="Group by"
                value={s.files.groupBy}
                options={[
                  ["none", "Nothing"],
                  ["type", "Type"],
                  ["modified", "Date modified"],
                  ["size", "Size"],
                  ["label", "Color label"],
                ]}
                onChange={(v) => up((d) => void (d.files.groupBy = v))}
              />
            </Section>
            <Section title="Selection & renaming">
              <SwitchRow label="Rename selects only the name" desc="The extension is left unselected when renaming." value={s.files.renameSelectsBaseName} onChange={(v) => up((d) => void (d.files.renameSelectsBaseName = v))} />
            </Section>
          </>
        );
      case "previews":
        return (
          <>
            <Section title="Preview panel">
              <SwitchRow label="Show preview panel" value={s.previews.panelVisible} onChange={(v) => up((d) => void (d.previews.panelVisible = v))} />
              <NumberRow label="Panel width" value={s.previews.panelWidth} min={220} max={900} step={10} unit="px" onChange={(v) => up((d) => void (d.previews.panelWidth = v))} />
              <NumberRow label="Maximum text preview" desc="Only this much of a text file is read." value={s.previews.maxTextKb} min={4} max={16384} step={64} unit="KB" onChange={(v) => up((d) => void (d.previews.maxTextKb = v))} />
              <SwitchRow label="Autoplay audio and video" value={s.previews.autoplayMedia} onChange={(v) => up((d) => void (d.previews.autoplayMedia = v))} />
            </Section>
            <Section title="Enabled preview formats">
              {(
                [
                  ["image", "Images"],
                  ["video", "Videos"],
                  ["audio", "Audio"],
                  ["pdf", "PDF documents", "Requires poppler-utils (pdftoppm)."],
                  ["text", "Plain text"],
                  ["code", "Source code"],
                  ["document", "Office documents (text only)", "ODT, ODS, ODP, DOCX, XLSX, PPTX."],
                ] as const
              ).map(([k, l, desc]) => (
                <SwitchRow key={k} label={l} desc={desc} value={s.previews.formats[k]} onChange={(v) => up((d) => void (d.previews.formats[k] = v))} />
              ))}
            </Section>
            <Section title="Thumbnails">
              <SelectRow
                label="Thumbnail quality"
                value={s.previews.thumbnailQuality}
                options={[
                  ["low", "Low (128 px, fastest)"],
                  ["normal", "Normal (256 px)"],
                  ["high", "High (512 px)"],
                ]}
                onChange={(v) => up((d) => void (d.previews.thumbnailQuality = v))}
              />
              <SwitchRow label="Video thumbnails" desc="Uses ffmpeg when installed." value={s.previews.videoThumbnails} onChange={(v) => up((d) => void (d.previews.videoThumbnails = v))} />
              <SwitchRow label="PDF thumbnails" desc="Uses pdftoppm when installed." value={s.previews.pdfThumbnails} onChange={(v) => up((d) => void (d.previews.pdfThumbnails = v))} />
            </Section>
          </>
        );
      case "performance":
        return (
          <>
            <Section title="Thumbnails">
              <NumberRow label="Thumbnail cache size" desc="Oldest thumbnails are removed beyond this size." value={s.performance.thumbnailCacheMb} min={16} max={16384} step={64} unit="MB" onChange={(v) => up((d) => void (d.performance.thumbnailCacheMb = v))} />
              <NumberRow label="Parallel thumbnail loading" desc="Higher is faster but uses more CPU." value={s.performance.thumbnailConcurrency} min={1} max={8} onChange={(v) => up((d) => void (d.performance.thumbnailConcurrency = v))} />
              <NumberRow label="Largest image to thumbnail" value={s.performance.maxThumbnailSourceMb} min={1} max={1024} unit="MB" onChange={(v) => up((d) => void (d.performance.maxThumbnailSourceMb = v))} />
            </Section>
            <Section title="Folders">
              <SwitchRow
                label="Directory virtualization"
                desc="Only render visible items. Turning this off is not recommended for large folders."
                value={s.performance.virtualization}
                onChange={(v) => up((d) => void (d.performance.virtualization = v))}
              />
              <NumberRow label="Parallel folder-size calculations" value={s.performance.folderSizeConcurrency} min={1} max={6} onChange={(v) => up((d) => void (d.performance.folderSizeConcurrency = v))} />
            </Section>
          </>
        );
      case "sidebar":
        return (
          <>
            <Section title="Sidebar">
              <SwitchRow label="Show sidebar" value={s.sidebar.visible} onChange={(v) => up((d) => void (d.sidebar.visible = v))} />
              <NumberRow label="Width" value={s.sidebar.width} min={160} max={480} step={4} unit="px" onChange={(v) => up((d) => void (d.sidebar.width = v))} />
            </Section>
            <Section title="Sections" desc="Order, visibility and names. Right-click the sidebar to rename, reorder or add bookmarks.">
              {s.sidebar.sections.map((sec, i) => (
                <Row key={sec.id} label={sec.title} desc={sec.kind === "custom" ? `Custom section — ${sec.items.length} items` : sec.kind === "bookmarks" ? `${sec.items.length} bookmarks` : undefined}>
                  <button className="btn !h-7 !px-2" disabled={i === 0} onClick={() => up((d) => void ([d.sidebar.sections[i - 1], d.sidebar.sections[i]] = [d.sidebar.sections[i]!, d.sidebar.sections[i - 1]!]))}>
                    ↑
                  </button>
                  <button
                    className="btn !h-7 !px-2"
                    disabled={i === s.sidebar.sections.length - 1}
                    onClick={() => up((d) => void ([d.sidebar.sections[i + 1], d.sidebar.sections[i]] = [d.sidebar.sections[i]!, d.sidebar.sections[i + 1]!]))}
                  >
                    ↓
                  </button>
                  <SwitchVisible id={sec.id} />
                  {sec.kind === "custom" && (
                    <button className="icon-btn" onClick={() => up((d) => void (d.sidebar.sections = d.sidebar.sections.filter((x) => x.id !== sec.id)))} aria-label="Delete section">
                      <X size={14} />
                    </button>
                  )}
                </Row>
              ))}
              <Row label="Add a custom section">
                <button
                  className="btn"
                  onClick={() => up((d) => void d.sidebar.sections.push({ id: `s${Date.now().toString(36)}`, title: "New Section", kind: "custom", items: [] }))}
                >
                  Add Section
                </button>
              </Row>
            </Section>
          </>
        );
      case "tabs":
        return (
          <Section title="Tabs">
            <SwitchRow label="Restore tabs on startup" value={s.tabs.restore} onChange={(v) => up((d) => void (d.tabs.restore = v))} />
            <TextRow
              label="Startup tabs"
              desc="Folders to open when not restoring a session, separated by “;”. Leave empty for the startup folder."
              value={s.tabs.startupTabs.join("; ")}
              mono
              onChange={(v) => up((d) => void (d.tabs.startupTabs = v.split(";").map((x) => x.trim()).filter(Boolean)))}
            />
            <SelectRow
              label="New tabs open"
              value={s.tabs.newTabLocation}
              options={[
                ["current", "The current folder"],
                ["home", "The home folder"],
                ["custom", "A specific folder"],
              ]}
              onChange={(v) => up((d) => void (d.tabs.newTabLocation = v))}
            />
            {s.tabs.newTabLocation === "custom" && <TextRow label="New tab folder" value={s.tabs.customNewTabPath} mono onChange={(v) => up((d) => void (d.tabs.customNewTabPath = v))} />}
            <SelectRow
              label="Tab bar position"
              value={s.tabs.placement}
              options={[
                ["top", "Above the toolbar"],
                ["bottom", "Below the toolbar"],
              ]}
              onChange={(v) => up((d) => void (d.tabs.placement = v))}
            />
            <SwitchRow label="Closing the last tab closes the window" value={s.tabs.closeLastTabClosesWindow} onChange={(v) => up((d) => void (d.tabs.closeLastTabClosesWindow = v))} />
          </Section>
        );
      case "search":
        return (
          <>
            <Section title="Search defaults">
              <SwitchRow label="Search subfolders" value={s.search.recursiveDefault} onChange={(v) => up((d) => void (d.search.recursiveDefault = v))} />
              <SwitchRow label="Match case" value={s.search.caseSensitive} onChange={(v) => up((d) => void (d.search.caseSensitive = v))} />
              <SwitchRow label="Include hidden files" value={s.search.includeHidden} onChange={(v) => up((d) => void (d.search.includeHidden = v))} />
              <NumberRow label="Maximum results" value={s.search.maxResults} min={100} max={100000} step={100} onChange={(v) => up((d) => void (d.search.maxResults = v))} />
            </Section>
            <Section title="History">
              <SwitchRow label="Remember searches" value={s.search.saveHistory} onChange={(v) => up((d) => void (d.search.saveHistory = v))} />
              <Row label={`${s.search.history.length} saved searches`}>
                <button className="btn" disabled={!s.search.history.length} onClick={() => up((d) => void (d.search.history = []))}>
                  Clear History
                </button>
              </Row>
            </Section>
            <Section title="Indexing">
              <Row
                label="Background indexing: off"
                desc="FilesS searches the disk live and never runs a background indexer, so no CPU or disk is used while idle. There is nothing to disable."
              >
                <span className="text-[12px] text-muted">Not used</span>
              </Row>
            </Section>
          </>
        );
      case "toolbar":
        return <ToolbarEditor />;
      case "keyboard":
        return <KeyboardShortcuts />;
      case "associations":
        return <Associations />;
      case "menus":
        return <ContextMenus />;
      case "advanced":
        return <Advanced />;
    }
  };

  const resetKey = resettable[cat];
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="animate-pop flex h-[min(720px,100%)] w-[min(980px,100%)] overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" && !(e.target as HTMLElement).closest("[data-capturing]")) onClose();
        }}
      >
        <nav className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-bg/50 p-2">
          <div className="px-2.5 pb-2 pt-1.5 text-[15px] font-semibold">Settings</div>
          {CATEGORIES.map(([id, label, Icon]) => (
            <button
              key={id}
              className={`flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left ${cat === id ? "bg-sel font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg"}`}
              onClick={() => setCat(id)}
            >
              <Icon size={15} className={cat === id ? "text-accent" : ""} />
              {label}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-line px-5 py-3">
            <h2 className="flex-1 text-[15px] font-semibold">{CATEGORIES.find((c) => c[0] === cat)?.[1]}</h2>
            {resetKey && (
              <button className="btn !h-7 text-[12px]" onClick={() => reset(resetKey)}>
                Restore Defaults
              </button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label="Close settings">
              <X size={16} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{page()}</div>
        </div>
      </div>
    </div>
  );
}

function SwitchVisible({ id }: { id: string }) {
  const hidden = useSettings((s) => s.settings.sidebar.hiddenSections.includes(id));
  return (
    <button
      className={`btn !h-7 text-[12px] ${hidden ? "" : "!border-accent/50"}`}
      onClick={() =>
        useSettings.getState().update((d) => {
          d.sidebar.hiddenSections = hidden ? d.sidebar.hiddenSections.filter((x) => x !== id) : [...d.sidebar.hiddenSections, id];
        })
      }
    >
      {hidden ? "Hidden" : "Visible"}
    </button>
  );
}

export { Cpu };

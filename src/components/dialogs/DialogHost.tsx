import { useUi, type Dialog } from "../../store/ui";
import { SettingsDialog } from "../settings/SettingsDialog";
import { ArchiveBrowser, CompressDialog, ExtractDialog } from "./ArchiveDialogs";
import { ConfirmDialog, ConflictDialog, PromptDialog, SymlinkDialog } from "./Basic";
import { BatchRenameDialog } from "./BatchRenameDialog";
import { NetworkDialog, TagsDialog } from "./NetworkTags";
import { OpenWithDialog } from "./OpenWithDialog";
import { PropertiesDialog } from "./PropertiesDialog";
import { AnalyzeDialog, ChecksumDialog, CompareDialog, DuplicatesDialog } from "./ToolDialogs";

function render(d: Dialog, close: () => void) {
  switch (d.type) {
    case "properties":
      return <PropertiesDialog paths={d.paths} onClose={close} />;
    case "prompt":
      return <PromptDialog {...d} onClose={close} />;
    case "confirm":
      return <ConfirmDialog {...d} onClose={close} />;
    case "conflict":
      return <ConflictDialog info={d.info} onClose={close} />;
    case "openWith":
      return <OpenWithDialog paths={d.paths} mime={d.mime} onClose={close} />;
    case "compress":
      return <CompressDialog paths={d.paths} dir={d.dir} onClose={close} />;
    case "extract":
      return <ExtractDialog archive={d.archive} dir={d.dir} intoFolder={d.intoFolder} onClose={close} />;
    case "archive":
      return <ArchiveBrowser path={d.path} onClose={close} />;
    case "batchRename":
      return <BatchRenameDialog entries={d.entries} dir={d.dir} onClose={close} />;
    case "duplicates":
      return <DuplicatesDialog roots={d.roots} onClose={close} />;
    case "checksum":
      return <ChecksumDialog path={d.path} onClose={close} />;
    case "compare":
      return <CompareDialog a={d.a} b={d.b} onClose={close} />;
    case "network":
      return <NetworkDialog onClose={close} initialUri={d.uri} />;
    case "tags":
      return <TagsDialog paths={d.paths} onClose={close} />;
    case "analyze":
      return <AnalyzeDialog path={d.path} onClose={close} />;
    case "settings":
      return <SettingsDialog onClose={close} section={d.section} />;
    case "symlink":
      return <SymlinkDialog target={d.target} dir={d.dir} onClose={close} />;
    case "about":
      return null;
  }
}

/** Renders the dialog stack; only the topmost dialog is interactive. */
export function DialogHost() {
  const dialogs = useUi((u) => u.dialogs);
  const closeDialog = useUi((u) => u.closeDialog);
  if (!dialogs.length) return null;
  return (
    <>
      {dialogs.map((d, i) => (
        <div key={i} style={{ display: i === dialogs.length - 1 ? "contents" : "none" }}>
          {render(d, () => closeDialog(d))}
        </div>
      ))}
    </>
  );
}

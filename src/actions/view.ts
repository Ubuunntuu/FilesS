// Derive what a pane shows: entries (or search results) filtered, sorted, grouped.

import { useMemo } from "react";
import { filterEntries, groupEntries, sortEntries, type Group } from "../lib/sort";
import type { FileEntry, FileMeta } from "../lib/types";
import { useDirs } from "../store/dirs";
import { useSettings } from "../store/settings";
import type { PaneState } from "../store/tabs";
import { useTabs } from "../store/tabs";

export interface VisibleResult {
  entries: FileEntry[];
  groups: Group[];
}

export function computeVisible(
  pane: PaneState,
  entries: FileEntry[],
  meta: Record<string, FileMeta>,
  opts: { showHidden: boolean; folders: "first" | "last" | "mixed"; groupBy: "none" | "type" | "modified" | "size" | "label" },
): VisibleResult {
  const source = pane.search ? pane.search.results : entries;
  const filtered = filterEntries(source, {
    showHidden: opts.showHidden || !!pane.search,
    text: pane.search ? "" : pane.filter,
    label: pane.labelFilter,
    tag: pane.tagFilter,
    meta,
  });
  const sorted = sortEntries(filtered, pane.sort, opts.folders);
  const groups = groupEntries(sorted, opts.groupBy, meta);
  // Flatten in group order so keyboard navigation matches what is on screen.
  const ordered = groups.length === 1 ? sorted : groups.flatMap((g) => g.entries);
  return { entries: ordered, groups };
}

export function useVisible(paneId: string): VisibleResult {
  const pane = useTabs((s) => s.findPane(paneId));
  const dir = useDirs((s) => s.data[paneId]);
  const showHidden = useSettings((s) => s.settings.files.showHidden);
  const folders = useSettings((s) => s.settings.files.folders);
  const groupBy = useSettings((s) => s.settings.files.groupBy);
  return useMemo(() => {
    if (!pane) return { entries: [], groups: [] };
    return computeVisible(pane, dir?.entries ?? [], dir?.meta ?? {}, { showHidden, folders, groupBy });
    // Only the fields that influence the result are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane?.search, pane?.filter, pane?.sort, pane?.labelFilter, pane?.tagFilter, dir?.entries, dir?.meta, showHidden, folders, groupBy]);
}

/** Non-hook version for actions and keyboard handling. */
export function visibleNow(paneId: string): FileEntry[] {
  const pane = useTabs.getState().findPane(paneId);
  const dir = useDirs.getState().data[paneId];
  const s = useSettings.getState().settings;
  if (!pane) return [];
  return computeVisible(pane, dir?.entries ?? [], dir?.meta ?? {}, {
    showHidden: s.files.showHidden,
    folders: s.files.folders,
    groupBy: s.files.groupBy,
  }).entries;
}

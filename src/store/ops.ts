// File operation jobs mirrored from the backend, plus undo/redo state.

import { create } from "zustand";
import type { JobSnapshot, UndoState } from "../lib/types";

interface OpsStore {
  jobs: Record<number, JobSnapshot>;
  order: number[];
  undo: UndoState;
  upsert: (j: JobSnapshot) => void;
  setAll: (list: JobSnapshot[]) => void;
  clearFinished: () => void;
  setUndo: (u: UndoState) => void;
}

export const isActive = (j: JobSnapshot) => j.state === "running" || j.state === "paused" || j.state === "conflict";

export const useOps = create<OpsStore>((set) => ({
  jobs: {},
  order: [],
  undo: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
  upsert: (j) =>
    set((s) => ({
      jobs: { ...s.jobs, [j.id]: j },
      order: s.order.includes(j.id) ? s.order : [j.id, ...s.order],
    })),
  setAll: (list) =>
    set(() => {
      const jobs: Record<number, JobSnapshot> = {};
      for (const j of list) jobs[j.id] = j;
      return { jobs, order: list.map((j) => j.id).sort((a, b) => b - a) };
    }),
  clearFinished: () =>
    set((s) => {
      const jobs: Record<number, JobSnapshot> = {};
      for (const id of s.order) if (s.jobs[id] && isActive(s.jobs[id]!)) jobs[id] = s.jobs[id]!;
      return { jobs, order: s.order.filter((id) => jobs[id]) };
    }),
  setUndo: (undo) => set({ undo }),
}));

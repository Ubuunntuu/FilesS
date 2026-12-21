// Environment data shared by the whole window: user folders, devices, tags.

import { create } from "zustand";
import { api } from "../lib/ipc";
import type { TagInfo, UserDirs, Volume } from "../lib/types";

interface EnvStore {
  home: string;
  dirs: UserDirs | null;
  volumes: Volume[];
  tags: TagInfo[];
  trashCount: number;
  isMain: boolean;
  label: string;
  setEnv: (p: Partial<EnvStore>) => void;
  refreshVolumes: () => Promise<void>;
  refreshTags: () => Promise<void>;
  refreshTrash: () => Promise<void>;
}

export const useEnv = create<EnvStore>((set) => ({
  home: "/",
  dirs: null,
  volumes: [],
  tags: [],
  trashCount: 0,
  isMain: true,
  label: "main",
  setEnv: (p) => set(p),
  refreshVolumes: async () => {
    try {
      set({ volumes: await api.volumes() });
    } catch {
      /* lsblk missing: leave the list empty */
    }
  },
  refreshTags: async () => {
    try {
      set({ tags: await api.tagDefs() });
    } catch {
      /* ignore */
    }
  },
  refreshTrash: async () => {
    try {
      set({ trashCount: await api.trashCount() });
    } catch {
      /* ignore */
    }
  },
}));

/** Resolve "xdg:<name>" sidebar tokens and "~" to real paths. */
export function resolveToken(path: string): string | null {
  const { dirs, home } = useEnv.getState();
  if (path === "~") return home;
  if (path.startsWith("~/")) return home + path.slice(1);
  if (!path.startsWith("xdg:")) return path;
  const key = path.slice(4) as keyof UserDirs;
  if (key === "home") return home;
  return dirs?.[key] ?? null;
}

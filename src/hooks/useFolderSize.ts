// Background folder-size calculation with a small concurrency limit and cache.

import { useEffect, useState } from "react";
import { api } from "../lib/ipc";
import type { SizeInfo } from "../lib/types";

const cache = new Map<string, { info: SizeInfo; at: number }>();
const waiting: { path: string; resolve: (s: SizeInfo | null) => void; cancelled: boolean }[] = [];
let running = 0;
let limit = 2;

export function setFolderSizeConcurrency(n: number) {
  limit = Math.max(1, n);
}

function pump() {
  while (running < limit && waiting.length) {
    const job = waiting.pop()!;
    if (job.cancelled) continue;
    running++;
    const t = api.folderSize(job.path, () => {});
    t.done
      .then((d) => {
        const info = d as SizeInfo & { cancelled?: boolean };
        if (info && !info.cancelled) {
          cache.set(job.path, { info, at: Date.now() });
          job.resolve(info);
        } else job.resolve(null);
      })
      .catch(() => job.resolve(null))
      .finally(() => {
        running--;
        pump();
      });
  }
}

export function invalidateFolderSize(path: string) {
  for (const k of [...cache.keys()]) if (k === path || k.startsWith(path + "/") || path.startsWith(k + "/")) cache.delete(k);
}

/** Size of a folder, computed lazily; `enabled` false skips work entirely. */
export function useFolderSize(path: string, enabled: boolean, stamp: number): SizeInfo | null | undefined {
  const [info, setInfo] = useState<SizeInfo | null | undefined>(() => cache.get(path)?.info);
  useEffect(() => {
    if (!enabled) return;
    const c = cache.get(path);
    if (c && c.at >= stamp - 1000) {
      setInfo(c.info);
      return;
    }
    const job = { path, resolve: (s: SizeInfo | null) => setInfo(s), cancelled: false };
    waiting.push(job);
    pump();
    return () => {
      job.cancelled = true;
    };
  }, [path, enabled, stamp]);
  return enabled ? info : undefined;
}

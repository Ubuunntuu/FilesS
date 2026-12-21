// Lazy thumbnail loading: a small concurrency-limited queue with an in-memory
// cache. Requests from items scrolled out of view are dropped before they start.

import { api, assetUrl } from "./ipc";
import type { FileEntry } from "./types";

type Listener = (url: string | null) => void;

interface Job {
  key: string;
  entry: FileEntry;
  size: number;
  video: boolean;
  pdf: boolean;
  listeners: Set<Listener>;
}

const cache = new Map<string, string | null>();
const pending = new Map<string, Job>();
const queue: Job[] = [];
let running = 0;
let limit = 3;

export function setThumbnailConcurrency(n: number) {
  limit = Math.max(1, Math.min(8, n));
  pump();
}

export function thumbKey(e: FileEntry, size: number) {
  return `${e.path}|${e.modified}|${e.size}|${size}`;
}

export function canThumbnail(e: FileEntry, video: boolean, pdf: boolean): boolean {
  if (e.isDir || e.trash) return false;
  if (e.kind === "image") return true;
  if (e.kind === "video") return video;
  if (e.kind === "pdf") return pdf;
  return false;
}

/** SVGs are rendered directly by the webview. */
export const isDirectImage = (e: FileEntry) => e.mime === "image/svg+xml";

export function cachedThumb(e: FileEntry, size: number): string | null | undefined {
  return cache.get(thumbKey(e, size));
}

function pump() {
  while (running < limit && queue.length) {
    // Newest requests first: they are what the user is looking at.
    const job = queue.pop()!;
    if (!job.listeners.size) {
      pending.delete(job.key);
      continue;
    }
    running++;
    api
      .thumbnail(job.entry.path, job.size, job.video, job.pdf)
      .then((p) => (p ? assetUrl(p) : null))
      .catch(() => null)
      .then((url) => {
        if (cache.size > 5000) cache.delete(cache.keys().next().value as string);
        cache.set(job.key, url);
        pending.delete(job.key);
        job.listeners.forEach((l) => l(url));
      })
      .finally(() => {
        running--;
        pump();
      });
  }
}

/** Request a thumbnail; returns an unsubscribe function. */
export function requestThumb(e: FileEntry, size: number, video: boolean, pdf: boolean, cb: Listener): () => void {
  const key = thumbKey(e, size);
  if (cache.has(key)) {
    cb(cache.get(key)!);
    return () => {};
  }
  let job = pending.get(key);
  if (!job) {
    job = { key, entry: e, size, video, pdf, listeners: new Set() };
    pending.set(key, job);
    queue.push(job);
  }
  job.listeners.add(cb);
  pump();
  const j = job;
  return () => {
    j.listeners.delete(cb);
  };
}

export function clearThumbCache() {
  cache.clear();
}

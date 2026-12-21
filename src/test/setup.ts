// Test setup: a fake Tauri IPC backed by an in-memory filesystem, so stores,
// actions and components can be tested without a running backend.

import { vi } from "vitest";
import { fakeInvoke } from "./fakeBackend";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => fakeInvoke(cmd, args ?? {}),
  convertFileSrc: (p: string) => `asset://localhost${p}`,
  Channel: class {
    onmessage: (m: unknown) => void = () => {};
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    setTitle: async () => {},
    setFullscreen: async () => {},
    isFullscreen: async () => false,
    theme: async () => "light",
    onThemeChanged: async () => () => {},
    show: async () => {},
    close: async () => {},
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO;

// jsdom does not implement layout scrolling.
Element.prototype.scrollTo ??= function () {} as Element["scrollTo"];
Element.prototype.scrollIntoView ??= function () {};

// Give elements a viewport-sized box so virtualized lists render rows.
Object.defineProperties(HTMLElement.prototype, {
  clientWidth: { configurable: true, get: () => 1000 },
  clientHeight: { configurable: true, get: () => 800 },
  offsetWidth: { configurable: true, get: () => 1000 },
  offsetHeight: { configurable: true, get: () => 800 },
});
HTMLElement.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 800, width: 1000, height: 800, toJSON() {} } as DOMRect;
};

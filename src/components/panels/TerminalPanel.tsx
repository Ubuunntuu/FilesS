import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Plus, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, AppError } from "../../lib/ipc";
import { isSpecial } from "../../lib/paths";
import { useEnv } from "../../store/env";
import { useSettings } from "../../store/settings";
import { useTabs } from "../../store/tabs";

interface Session {
  key: number;
  title: string;
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function readTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return {
    background: v("--panel"),
    foreground: v("--fg"),
    cursor: v("--accent"),
    selectionBackground: "rgba(91,108,255,0.35)",
  };
}

/** One real PTY session rendered with xterm.js. */
function TermView({ visible, cwd, onTitle, onExit }: { visible: boolean; cwd: string; onTitle: (t: string) => void; onExit: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const id = useRef<number | null>(null);
  const lastCwd = useRef(cwd);
  const shell = useSettings((s) => s.settings.advanced.shell);
  const sync = useSettings((s) => s.settings.advanced.terminalSyncCwd);
  const fontSize = useSettings((s) => s.settings.appearance.fontSize);

  useEffect(() => {
    const t = new Terminal({
      fontFamily: "'JetBrains Mono', 'Fira Code', 'DejaVu Sans Mono', monospace",
      fontSize: fontSize,
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000,
      theme: readTheme(),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    term.current = t;
    fit.current = f;
    try {
      f.fit();
    } catch {
      /* hidden */
    }
    const decoder = new TextDecoder();
    let disposed = false;
    api
      .termSpawn(cwd, t.cols, t.rows, shell || null, (m) => {
        if (m.type === "output") {
          const bin = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
          t.write(decoder.decode(bin, { stream: true }));
        } else {
          t.write("\r\n\x1b[2m[process exited]\x1b[0m\r\n");
          onExit();
        }
      })
      .then((pid) => {
        if (disposed) void api.termKill(pid);
        else id.current = pid;
      })
      .catch((e: AppError) => t.write(`\x1b[31mCould not start terminal: ${e.message}\x1b[0m\r\n`));
    const d1 = t.onData((data) => id.current != null && void api.termWrite(id.current, data));
    const d2 = t.onResize(({ cols, rows }) => id.current != null && void api.termResize(id.current, cols, rows));
    const d3 = t.onTitleChange((title) => onTitle(title));
    // Stop app shortcuts from firing while typing in the terminal.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) {
        const sel = t.getSelection();
        if (sel) void navigator.clipboard.writeText(sel);
        return false;
      }
      if (e.type === "keydown" && e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) {
        void navigator.clipboard.readText().then((txt) => {
          if (id.current != null) void api.termWrite(id.current, txt);
        });
        return false;
      }
      return true;
    });
    const ro = new ResizeObserver(() => {
      try {
        f.fit();
      } catch {
        /* not visible */
      }
    });
    ro.observe(host.current!);
    const themeObs = new MutationObserver(() => (t.options.theme = readTheme()));
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      disposed = true;
      d1.dispose();
      d2.dispose();
      d3.dispose();
      ro.disconnect();
      themeObs.disconnect();
      if (id.current != null) void api.termKill(id.current);
      t.dispose();
    };
    // Spawn once per session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (term.current) term.current.options.fontSize = fontSize;
  }, [fontSize]);

  useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        try {
          fit.current?.fit();
        } catch {
          /* ignore */
        }
      });
    }
  }, [visible]);

  // Follow the active panel's folder.
  useEffect(() => {
    if (!sync || cwd === lastCwd.current || id.current == null || isSpecial(cwd)) return;
    lastCwd.current = cwd;
    // Ctrl+U clears any half-typed input before changing directory.
    void api.termWrite(id.current, `\x15 cd -- ${quote(cwd)}\r`);
  }, [cwd, sync]);

  return <div ref={host} className="h-full w-full" style={{ display: visible ? "block" : "none" }} onKeyDown={(e) => e.stopPropagation()} />;
}

export function TerminalPanel() {
  const height = useSettings((s) => s.settings.view.terminalHeight);
  const pane = useTabs((s) => s.activePane());
  const home = useEnv((s) => s.home);
  const cwd = isSpecial(pane.path) ? home : pane.path;
  const [sessions, setSessions] = useState<Session[]>([{ key: 1, title: "Terminal" }]);
  const [active, setActive] = useState(1);
  const [h, setH] = useState(height);
  const seq = useRef(1);
  useEffect(() => setH(height), [height]);

  const add = () => {
    seq.current += 1;
    const k = seq.current;
    setSessions((s) => [...s, { key: k, title: "Terminal" }]);
    setActive(k);
  };
  const close = (k: number) => {
    setSessions((s) => {
      const next = s.filter((x) => x.key !== k);
      if (!next.length) useSettings.getState().update((d) => void (d.view.terminal = false));
      if (active === k && next.length) setActive(next[next.length - 1]!.key);
      return next;
    });
  };

  return (
    <div className="relative flex shrink-0 flex-col border-t border-line panel-surface" style={{ height: h }} aria-label="Terminal">
      <div
        className="absolute -top-1 left-0 z-10 h-2 w-full cursor-row-resize"
        onMouseDown={(e) => {
          e.preventDefault();
          const startY = e.clientY;
          const startH = h;
          let nh = startH;
          const move = (ev: MouseEvent) => {
            nh = Math.min(window.innerHeight - 200, Math.max(100, startH - (ev.clientY - startY)));
            setH(nh);
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            useSettings.getState().update((d) => void (d.view.terminalHeight = nh));
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
        <SquareTerminal size={14} className="text-muted" />
        {sessions.map((s, i) => (
          <div
            key={s.key}
            className={`group flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] ${active === s.key ? "bg-hover text-fg" : "text-muted hover:text-fg"}`}
            onClick={() => setActive(s.key)}
          >
            <span className="max-w-[160px] truncate">{s.title || `Terminal ${i + 1}`}</span>
            <button className="rounded opacity-50 hover:opacity-100" onClick={(e) => (e.stopPropagation(), close(s.key))} aria-label="Close terminal">
              <X size={12} />
            </button>
          </div>
        ))}
        <button className="icon-btn !h-6 !min-w-6" onClick={add} title="New terminal session" aria-label="New terminal session">
          <Plus size={14} />
        </button>
        <div className="flex-1" />
        <button className="icon-btn !h-6 !min-w-6" onClick={() => useSettings.getState().update((d) => void (d.view.terminal = false))} title="Hide terminal (F4)">
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {sessions.map((s) => (
          <TermView
            key={s.key}
            visible={s.key === active}
            cwd={cwd}
            onTitle={(t) => setSessions((list) => list.map((x) => (x.key === s.key ? { ...x, title: t } : x)))}
            onExit={() => close(s.key)}
          />
        ))}
      </div>
    </div>
  );
}

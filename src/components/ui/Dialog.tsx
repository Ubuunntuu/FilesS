import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

interface Props {
  title: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** Fixed body height for large dialogs. */
  height?: number | string;
  padded?: boolean;
}

/** Modal dialog with focus trapping, Escape to close and click-outside. */
export function Dialog({ title, icon, onClose, children, footer, width = 460, height, padded = true }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<Element | null>(null);

  useEffect(() => {
    prev.current = document.activeElement;
    const el = ref.current;
    // Focus the first input, else the dialog itself.
    const first = el?.querySelector<HTMLElement>("[data-autofocus], input:not([type=hidden]), textarea, select");
    (first ?? el)?.focus();
    return () => {
      (prev.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      const nodes = ref.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])",
      );
      if (!nodes?.length) return;
      const list = [...nodes];
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        list[list.length - 1]!.focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0]!.focus();
      }
    }
  };

  return (
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onKeyDown={onKey}
        className="animate-pop flex max-h-full flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        style={{ width, maxWidth: "100%" }}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          {icon && <span className="text-accent">{icon}</span>}
          <h2 className="flex-1 truncate text-[14px] font-semibold">{title}</h2>
          <button className="icon-btn !h-7 !min-w-7" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className={`min-h-0 flex-1 overflow-auto ${padded ? "p-4" : ""}`} style={{ height }}>
          {children}
        </div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line bg-bg/40 px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="toggle disabled:opacity-40"
      onClick={() => onChange(!checked)}
    />
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-faint">{hint}</span>}
    </label>
  );
}

export function ProgressBar({ value, indeterminate }: { value: number; indeterminate?: boolean }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-hover">
      <div
        className={`h-full rounded-full bg-accent transition-[width] duration-300 ${indeterminate ? "w-1/3 animate-pulse" : ""}`}
        style={indeterminate ? undefined : { width: `${Math.max(0, Math.min(100, value * 100))}%` }}
      />
    </div>
  );
}

import type { ReactNode } from "react";
import { Toggle } from "../ui/Dialog";

export function Section({ title, desc, children }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="mb-0.5 text-[13px] font-semibold">{title}</h3>
      {desc && <p className="mb-2 text-[12px] text-muted">{desc}</p>}
      <div className="divide-y divide-line rounded-xl border border-line bg-bg/40">{children}</div>
    </section>
  );
}

export function Row({ label, desc, children }: { label: ReactNode; desc?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        {desc && <div className="text-[11.5px] leading-snug text-muted">{desc}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export function SwitchRow({ label, desc, value, onChange, disabled }: { label: ReactNode; desc?: ReactNode; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <Row label={label} desc={desc}>
      <Toggle checked={value} onChange={onChange} disabled={disabled} label={typeof label === "string" ? label : undefined} />
    </Row>
  );
}

export function SelectRow<T extends string>({ label, desc, value, options, onChange }: { label: ReactNode; desc?: ReactNode; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <Row label={label} desc={desc}>
      <select className="field !w-auto min-w-[160px]" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function NumberRow({
  label,
  desc,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
  slider,
}: {
  label: ReactNode;
  desc?: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
  slider?: boolean;
}) {
  return (
    <Row label={label} desc={desc}>
      {slider && <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-36 accent-[var(--accent)]" />}
      <input
        type="number"
        className="field !w-20 text-right"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (!isNaN(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      {unit && <span className="w-6 text-[12px] text-muted">{unit}</span>}
    </Row>
  );
}

export function TextRow({ label, desc, value, onChange, placeholder, mono }: { label: ReactNode; desc?: ReactNode; value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean }) {
  return (
    <Row label={label} desc={desc}>
      <input className={`field selectable !w-64 ${mono ? "font-mono text-[12px]" : ""}`} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Row>
  );
}

// Batch rename rule engine (pure; previewed before anything touches the disk).

import { splitExt } from "./paths";

export interface RenameRules {
  find: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
  prefix: string;
  suffix: string;
  numbering: boolean;
  /** "{n}" is replaced by the number; "{name}" by the (transformed) base name. */
  numberPattern: string;
  start: number;
  step: number;
  padding: number;
  caseMode: "keep" | "lower" | "upper" | "title";
  applyToExtension: boolean;
}

export const defaultRules: RenameRules = {
  find: "",
  replace: "",
  useRegex: false,
  caseSensitive: false,
  prefix: "",
  suffix: "",
  numbering: false,
  numberPattern: "{name} {n}",
  start: 1,
  step: 1,
  padding: 2,
  caseMode: "keep",
  applyToExtension: false,
};

export interface RenamePreview {
  path: string;
  oldName: string;
  newName: string;
  error: string | null;
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function applyRules(name: string, isDir: boolean, index: number, r: RenameRules): string {
  let [base, ext] = r.applyToExtension ? [name, ""] : splitExt(name, isDir);
  if (r.find) {
    const flags = r.caseSensitive ? "g" : "gi";
    const re = new RegExp(r.useRegex ? r.find : escapeRegex(r.find), flags);
    base = base.replace(re, r.replace);
  }
  switch (r.caseMode) {
    case "lower":
      base = base.toLowerCase();
      ext = ext.toLowerCase();
      break;
    case "upper":
      base = base.toUpperCase();
      break;
    case "title":
      base = base.toLowerCase().replace(/(^|[\s_\-.])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());
      break;
  }
  if (r.numbering) {
    const n = String(r.start + index * r.step).padStart(r.padding, "0");
    base = r.numberPattern.includes("{n}") || r.numberPattern.includes("{name}")
      ? r.numberPattern.replaceAll("{name}", base).replaceAll("{n}", n)
      : `${base}${n}`;
  }
  return `${r.prefix}${base}${r.suffix}${ext}`;
}

/** Compute the preview, flagging invalid names and collisions. */
export function previewRenames(
  items: { path: string; name: string; isDir: boolean }[],
  rules: RenameRules,
  existingNames: Set<string>,
): RenamePreview[] {
  let regexError: string | null = null;
  if (rules.useRegex && rules.find) {
    try {
      new RegExp(rules.find);
    } catch (e) {
      regexError = `Invalid regular expression: ${(e as Error).message}`;
    }
  }
  const out: RenamePreview[] = items.map((it, i) => {
    if (regexError) return { path: it.path, oldName: it.name, newName: it.name, error: regexError };
    const newName = applyRules(it.name, it.isDir, i, rules);
    let error: string | null = null;
    if (!newName.trim()) error = "Empty name";
    else if (newName.includes("/")) error = "Contains “/”";
    else if (newName === "." || newName === "..") error = "Reserved name";
    else if (new TextEncoder().encode(newName).length > 255) error = "Too long";
    return { path: it.path, oldName: it.name, newName, error };
  });
  const renamed = new Set(items.map((i) => i.name));
  const counts = new Map<string, number>();
  for (const p of out) counts.set(p.newName, (counts.get(p.newName) ?? 0) + 1);
  for (const p of out) {
    if (p.error) continue;
    if ((counts.get(p.newName) ?? 0) > 1) p.error = "Duplicate name";
    else if (p.newName !== p.oldName && existingNames.has(p.newName) && !renamed.has(p.newName)) p.error = "Already exists";
  }
  return out;
}

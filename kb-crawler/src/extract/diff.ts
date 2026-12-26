export interface DiffEntry {
  path: string;
  kind: "added" | "removed" | "changed";
  old?: string;
  new?: string;
}

/** Ключ для элементов списков: по смыслу (текст или название), а не по номеру. */
function itemKey(item: unknown, index: number): string {
  if (item && typeof item === "object") {
    const o = item as Record<string, unknown>;
    const k = (o.label ?? o.text ?? o.nameHe) as string | undefined;
    if (typeof k === "string") return k.slice(0, 60);
  }
  return String(index);
}

/** Плоский вид: путь -> значение. Якоря секций пропускаем: они не меняют смысл правила. */
export function flatten(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (value === null || value === undefined) return out;
  if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(v, `${prefix}[${itemKey(v, i)}]`, out));
  } else if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "anchor") continue;
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else {
    out.set(prefix, String(value));
  }
  return out;
}

export function diffJson(before: unknown, after: unknown): DiffEntry[] {
  const a = flatten(before);
  const b = flatten(after);
  const out: DiffEntry[] = [];
  for (const [path, nv] of b) {
    if (!a.has(path)) out.push({ path, kind: "added", new: nv });
    else if (a.get(path) !== nv) out.push({ path, kind: "changed", old: a.get(path), new: nv });
  }
  for (const [path, ov] of a) if (!b.has(path)) out.push({ path, kind: "removed", old: ov });
  return out;
}

// Pure page-range serialization, parsing, selection, and reorder helpers for the visual PDF picker.

/**
 * Serializes an ordered 1-based page list (e.g. `[1, 2, 3, 5, 7, 8]`) into a compact canonical
 * range string (`"1-3, 5, 7-8"`). Consecutive ascending runs collapse to `a-b`; reordered or
 * descending pages keep their exact order (`[3, 1, 2]` -> `"3, 1-2"`).
 */
export function serializePageRanges(pages: number[]): string {
  const clean = pages.filter((p) => Number.isInteger(p) && p >= 1);
  if (!clean.length) return "";
  const parts: string[] = [];
  let start = clean[0];
  let prev = clean[0];
  for (let i = 1; i < clean.length; i++) {
    const cur = clean[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = prev = cur;
    }
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

/**
 * Parses a page range string like `"1-3, 5, 8-"` into 1-based page numbers bounded by `totalPages`.
 * An empty string means all pages `[1..totalPages]`.
 */
export function parsePageList(spec: string, totalPages: number): number[] {
  if (!(totalPages > 0)) return [];
  const trimmed = spec.trim();
  if (!trimmed) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const out: number[] = [];
  for (const raw of trimmed.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d*)-(\d*)$/.exec(raw);
    if (m) {
      const a = m[1] ? Math.max(1, Math.min(totalPages, Number(m[1]))) : 1;
      const b = m[2] ? Math.max(1, Math.min(totalPages, Number(m[2]))) : totalPages;
      if (a <= b) for (let p = a; p <= b; p++) out.push(p);
      else for (let p = a; p >= b; p--) out.push(p);
    } else {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= totalPages) out.push(n);
    }
  }
  return out;
}

/** Moves the element at `from` to `to`, returning a new array. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Whether `selected` is already the default `[1, 2, ..., totalPages]` sequence. */
export function isAllPagesInOrder(selected: readonly number[], totalPages: number): boolean {
  if (selected.length !== totalPages) return false;
  for (let i = 0; i < totalPages; i++) if (selected[i] !== i + 1) return false;
  return true;
}

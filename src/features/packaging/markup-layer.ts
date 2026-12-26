import type { Mark } from "../../core/document/gallery.ts";

export function sameMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  return a === b || (a.length === b.length && JSON.stringify(a) === JSON.stringify(b));
}

// why: marks have no ids, and two identical highlighter strokes can be intentional
function occurrences(marks: readonly Mark[]): Map<string, Mark> {
  const counts = new Map<string, number>();
  const indexed = new Map<string, Mark>();
  for (const mark of marks) {
    const value = JSON.stringify(mark);
    const n = (counts.get(value) ?? 0) + 1;
    counts.set(value, n);
    indexed.set(n + ":" + value, mark);
  }
  return indexed;
}

export function combineMarks(base: readonly Mark[], mine: readonly Mark[], stored: readonly Mark[]): Mark[] {
  const original = occurrences(base), local = occurrences(mine), latest = occurrences(stored);
  const result: Mark[] = [];
  for (const [key, mark] of latest) {
    if (!original.has(key) || local.has(key)) result.push(mark);
  }
  for (const [key, mark] of local) {
    if (!original.has(key) && !latest.has(key)) result.push(mark);
  }
  return result;
}

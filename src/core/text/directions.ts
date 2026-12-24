import { isDirRun, normalizeCell, projection } from "./runs.ts";
import type { CellInput, Run } from "./runs.ts";
import { clamp, clampRange, deleteRange, explode, insertText, isDirChar, markThroughout, setMark } from "./edits.ts";
import type { EditedCell, TextSpan, Char, TextChar } from "./edits.ts";

type DirectionToggle = { from: number; to: number; off: boolean };

interface DirectionShortcut extends TextSpan {
  readonly open: number;
  readonly spaceBefore: boolean;
  readonly spaceAfter: boolean;
}

export const DIRECTION_MAX = 200;

export function directionRangeAt(cell: CellInput, pos: number): TextSpan | null {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  const at = isDirChar(chars[pos]) ? pos : isDirChar(chars[pos - 1]) ? pos - 1 : -1;
  if (at === -1) return null;
  let a = at, b = at + 1;
  while (a > 0 && isDirChar(chars[a - 1])) a--;
  while (b < chars.length && isDirChar(chars[b])) b++;
  return { from: a, to: b };
}

export function toggleDirection(cell: CellInput, from: number, to: number): Run[] {
  const r = directionToggleRange(cell, from, to);
  return setMark(cell, r.from, r.to, "dir", !r.off);
}

export function directionToggleRange(cell: CellInput, from: number, to: number): DirectionToggle {
  const r = clampRange(cell, from, to);
  from = r.from;
  to = r.to;
  if (markThroughout(cell, from, to, "dir")) return { from: from, to: to, off: true };
  const p = projection(cell);
  while (from < to && /\s/.test(p.charAt(from))) from++;
  while (to > from && /\s/.test(p.charAt(to - 1))) to--;
  return { from: from, to: to, off: false };
}

export function directionShortcutAt(cell: CellInput, pos: number): DirectionShortcut | null {
  return findDirectionShortcut(cell, pos);
}

function findDirectionShortcut(cell: CellInput, pos: number, balancedOpen?: number): DirectionShortcut | null {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  const p = projection(cell);
  if (pos < 5 || p.slice(pos - 2, pos) !== "))") return null;
  const open = balancedOpen ?? p.lastIndexOf("((", pos - 5);
  if (open === -1) return null;
  const inner = p.slice(open + 2, pos - 2);
  if (!inner.trim() || inner.length > DIRECTION_MAX || /[\n￼]/.test(inner) || (balancedOpen === undefined && /[()]/.test(inner))) return null;
  for (let i = open; i < pos; i++) {
    const c = chars[i] as Char;
    if (c.atom || c.marks.dir) return null;
    if (c.marks.tag && (i < open + 2 || i >= pos - 2)) return null;
  }
  const lead = inner.length - inner.replace(/^\s+/, "").length;
  const trail = inner.length - inner.replace(/\s+$/, "").length;
  return { open, from: open + 2 + lead, to: pos - 2 - trail,
    spaceBefore: !lead && isDirChar(chars[open - 1]), spaceAfter: !trail && isDirChar(chars[pos]) };
}

export function directionShortcut(cell: CellInput, pos: number): EditedCell | null {
  return applyDirectionShortcut(cell, clamp(cell, pos));
}

function applyDirectionShortcut(cell: CellInput, pos: number, balancedOpen?: number): EditedCell | null {
  const at = findDirectionShortcut(cell, pos, balancedOpen);
  if (!at) return null;
  // why: the CSV writer separates the opening delimiter from an opening parenthesis in the direction.
  const openingSize = balancedOpen !== undefined && projection(cell).startsWith("(( (", at.open) ? 3 : 2;
  let next = deleteRange(deleteRange(cell, pos - 2, pos), at.open, at.open + openingSize);
  let shift = openingSize, end = pos - openingSize - 2;
  if (at.spaceAfter) next = insertText(next, end, " ");
  if (at.spaceBefore) {
    next = insertText(next, at.open, " ");
    shift--;
    end++;
  }
  return { cell: setMark(next, at.from - shift, at.to - shift, "dir", true), end };
}

export function balancedDirectionEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i <= from + DIRECTION_MAX && i < text.length; i++) {
    switch (text[i]) {
      case "\n":
      case "￼": return -1;
      case "(":
        if (text[i + 1] === "(") return -1;
        depth++;
        break;
      case ")":
        if (depth === 0) return i > from && text[i + 1] === ")" && text.slice(from, i).trim() ? i : -1;
        depth--;
    }
  }
  return -1;
}

export function importDirections(cell: CellInput, typed: "simple" | "balanced" = "simple", protectedParen?: string): Run[] {
  let out = normalizeCell(cell);
  const chars = explode(out);
  const drop: number[] = [];
  for (let i = 0; i < chars.length;) {
    if (!isDirChar(chars[i])) { i++; continue; }
    let j = i;
    while (j < chars.length && isDirChar(chars[j])) j++;
    const first = chars[i] as TextChar, last = chars[j - 1] as TextChar;
    if (j - i >= 3 && first.ch === "(" && last.ch === ")" &&
        !first.marks.tag && !last.marks.tag) drop.push(i, j - 1);
    i = j;
  }
  for (let d = drop.length - 1; d >= 0; d--) out = deleteRange(out, drop[d] as number, (drop[d] as number) + 1);
  for (let guard = 0; guard < 1000; guard++) {
    const p = projection(out);
    let done = true;
    const re = typed === "balanced" ? /\((?=\()/g : /\(\([^()\n￼]{1,200}\)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(p)) !== null) {
      if (typed === "balanced" && p[m.index + 2] === "(") continue;
      const end = typed === "balanced" ? balancedDirectionEnd(p, m.index + 2) : m.index + m[0].length - 2;
      if (end < 0 || (protectedParen && p.slice(m.index, end + 2).includes(protectedParen))) continue;
      const got = applyDirectionShortcut(out, end + 2, typed === "balanced" ? m.index : undefined);
      if (got) { out = got.cell; done = false; break; }
    }
    if (done) break;
  }
  return out;
}

export function flattenDirections(cell: CellInput): Run[] {
  const runs = normalizeCell(cell);
  if (!runs.some(isDirRun)) return runs;
  const out: Run[] = [];
  runs.forEach(function (r, i) {
    if (!isDirRun(r)) { out.push(r); return; }
    const m = Object.assign({}, r.marks);
    delete m.dir;
    const edge = Object.assign({}, m);
    delete edge.tag;
    delete edge.innerTags;
    if (!isDirRun(runs[i - 1])) out.push({ text: "(", marks: edge });
    out.push({ text: r.text, marks: m });
    if (!isDirRun(runs[i + 1])) out.push({ text: ")", marks: edge });
  });
  return normalizeCell(out);
}

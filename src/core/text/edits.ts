import { cellLength, cleanMarks, cleanText, isDirRun, normalizeCell, projection, tagStack, withTagStack } from "./runs.ts";
import type { AtomRun, BrollRun, CellInput, MarkName, Marks, NormalizeOptions, Run } from "./runs.ts";

export type AtomChar = { atom: AtomRun; ch?: undefined; marks?: undefined };

export type TextChar = { atom?: undefined; ch: string; marks: Marks };

export type Char = AtomChar | TextChar;

export type EditedCell = { cell: Run[]; end: number };

export type TextSpan = { from: number; to: number };

export function headingLine(cell: readonly Run[], marker: string, nameMax: number, enterAt: number | null, hasRunOn: boolean) {
  const text = projection(cell);
  const newline = text.indexOf("\n"), lineEnd = newline === -1 ? text.length : newline;
  const end = enterAt === null ? lineEnd : Math.min(enterAt, lineEnd);
  const name = text.slice(marker.length, end).trim();
  if (!name) return {};
  const line = sliceCell(cell, 0, end);
  if (line.some(run => !!run.marks.tag || !!run.marks.cmt?.length)) {
    return { notice: "A scene header can't hold tags or comments." };
  }
  if (line.some(run => !!run.atom || !!run.marks.href)) {
    return { notice: "A scene header can't hold mentions, links or B-roll." };
  }
  if (enterAt === null && newline === -1 && hasRunOn) {
    return { notice: "A scene header can't hold several beats. Press Enter after the header's words." };
  }
  if (Array.from(name).length > nameMax) {
    return { notice: "A scene name can be up to " + nameMax + " characters, so this stays as narration." };
  }
  return { name, restStart: end < text.length && text[end] === "\n" ? end + 1 : end };
}

export function explode(cell: CellInput): Char[] {
  const chars: Char[] = [];
  normalizeCell(cell).forEach(function (r) {
    if (r.atom) { chars.push({ atom: r }); return; }
    for (let i = 0; i < r.text.length; i++) chars.push({ ch: r.text[i] as string, marks: r.marks });
  });
  return chars;
}

export function implode(chars: readonly Char[], opts?: NormalizeOptions): Run[] {
  const runs: Run[] = [];
  chars.forEach(function (c) {
    if (c.atom) { runs.push(c.atom); return; }
    const last = runs[runs.length - 1];
    if (last && !last.atom && last.marks === c.marks) last.text += c.ch;
    else runs.push({ text: c.ch, marks: c.marks });
  });
  return normalizeCell(runs, opts);
}

function within(n: number, pos: number): number {
  pos = Math.floor(Number(pos) || 0);
  return pos < 0 ? 0 : (pos > n ? n : pos);
}

function cutsPair(text: string, pos: number): boolean {
  const hi = text.charCodeAt(pos - 1), lo = text.charCodeAt(pos);
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}

export function clamp(cell: CellInput, pos: number): number {
  const text = projection(cell);
  pos = within(text.length, pos);
  return cutsPair(text, pos) ? pos + 1 : pos;
}

export function clampRange(cell: CellInput, from: number, to: number): TextSpan {
  const text = projection(cell);
  let a = within(text.length, from), b = within(text.length, to);
  if (b < a) { const x = a; a = b; b = x; }
  if (a === b) {
    a = b = cutsPair(text, a) ? a + 1 : a;
    return { from: a, to: b };
  }
  if (cutsPair(text, a)) a--;
  if (cutsPair(text, b)) b++;
  return { from: a, to: b };
}

export function marksAt(cell: CellInput, pos: number, followBreak = false): Marks {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  return adjacentMarks(chars[pos - 1], chars[pos], followBreak);
}

function adjacentMarks(left: Char | undefined, right: Char | undefined, followBreak: boolean): Marks {
  const c = followBreak && left?.ch === "\n" && right?.ch && right.ch !== "\n" && !right.marks.tag ? right : left || right;
  return c ? Object.assign({}, c.atom ? c.atom.marks : c.marks) : {};
}

export function typingMarks(cell: CellInput, pos: number, followBreak = false): Marks {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  const left = chars[pos - 1], right = chars[pos];
  const m = adjacentMarks(left, right, followBreak);
  delete m.tag;
  delete m.innerTags;
  if (m.cmt) {
    const before = (left?.atom ?? left)?.marks.cmt;
    const after = (right?.atom ?? right)?.marks.cmt;
    const shared = before?.filter(id => after?.includes(id));
    if (shared?.length) m.cmt = shared;
    else delete m.cmt;
  }
  const link = hrefOf(left);
  if (link && link === hrefOf(right)) m.href = link;
  else delete m.href;
  if (m.dir && !(isDirChar(left) && isDirChar(right))) delete m.dir;
  return m;
}

function hrefOf(c: Char | undefined): string | undefined {
  return (c?.atom ?? c)?.marks.href;
}

export function linkThroughout(cell: CellInput, from: number, to: number): string | undefined {
  const chars = explode(cell);
  const r = clampRange(cell, from, to);
  const link = hrefOf(chars[r.from]);
  if (!link || r.from === r.to) return undefined;
  for (let i = r.from + 1; i < r.to; i++) if (hrefOf(chars[i]) !== link) return undefined;
  return link;
}

export function isDirChar(c: Char | null | undefined): boolean { return !!(c && !c.atom && c.marks.dir); }

export function insideDirection(cell: CellInput, pos: number): boolean {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  return isDirChar(chars[pos - 1]) && isDirChar(chars[pos]);
}

export function sliceCell(cell: CellInput, from: number, to?: number): Run[] {
  const chars = explode(cell);
  const end = to === undefined ? chars.length : within(chars.length, to);
  if (end < within(chars.length, from)) return [];
  const r = clampRange(cell, from, end);
  return implode(chars.slice(r.from, r.to));
}

export function wholeTags(cell: CellInput, from: number, to: number): TextSpan {
  const chars = explode(cell);
  const cuts = (pos: number): boolean => {
    const tag = chars[pos]?.marks?.tag;
    return tag !== undefined && chars[pos - 1]?.marks?.tag === tag;
  };
  while (cuts(from)) from--;
  while (cuts(to)) to++;
  return { from, to };
}

export function insertText(cell: CellInput, pos: number, text: string, marks?: Marks): Run[] {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  const m = cleanMarks(marks === undefined ? typingMarks(cell, pos) : marks, false);
  const clean = cleanText(text);
  const ins: Char[] = [];
  for (let i = 0; i < clean.length; i++) ins.push({ ch: clean[i] as string, marks: m });
  return implode(chars.slice(0, pos).concat(ins, chars.slice(pos)));
}

export function insertBrollKey(cell: CellInput, pos: number, id: string, text: string, marks?: Marks): Run[] {
  const chars = explode(cell);
  pos = clamp(cell, pos);
  const atom: BrollRun = { atom: "broll", id: id, text: text, marks: marks === undefined ? typingMarks(cell, pos) : marks };
  return implode(chars.slice(0, pos).concat([{ atom: atom }], chars.slice(pos)));
}

export function deleteRange(cell: CellInput, from: number, to: number): Run[] {
  const chars = explode(cell);
  const r = clampRange(cell, from, to);
  return implode(chars.slice(0, r.from).concat(chars.slice(r.to)));
}

export function firstReplacementMarks(first: Pick<Run, "atom" | "marks"> | undefined): Marks | undefined {
  return first?.atom ? undefined : first?.marks;
}

export function replaceText(cell: CellInput, from: number, to: number, text: string): Run[] {
  const r = clampRange(cell, from, to);
  from = r.from;
  to = r.to;
  if (from === to) return insertText(cell, from, text);
  const chars = explode(cell);
  const first = chars[from] as Char;
  const marks = firstReplacementMarks(first.atom ?? first) ?? typingMarks(cell, from);
  return insertText(deleteRange(cell, from, to), from, text, marks);
}

export function replacementInsert(cell: CellInput, from: number, to: number, text: string) {
  const next = replaceText(cell, from, to, text);
  const length = cellLength(next) - cellLength(deleteRange(cell, from, to));
  return { runs: sliceCell(next, from, from + length), length };
}

export function replaceWithTag(cell: CellInput, from: number, to: number, text: string, id: string): EditedCell {
  const r = clampRange(cell, from, to);
  const selected = sliceCell(cell, r.from, r.to);
  if (selected.some(function (run) { return !!run.marks.tag; })) {
    if (projection(selected) !== cleanText(text)) return { cell: normalizeCell(cell), end: r.to };
    return { cell: setMark(cell, r.from, r.to, "tag", id), end: r.to };
  }
  const next = replaceText(cell, r.from, r.to, text);
  const end = r.from + cleanText(text).length;
  return { cell: setMark(next, r.from, end, "tag", id), end: end };
}

export function replaceWithBrollKey(cell: CellInput, from: number, to: number, id: string, keyText: string): EditedCell {
  const r = clampRange(cell, from, to);
  return { cell: insertBrollKey(deleteRange(cell, r.from, r.to), r.from, id, keyText, {}), end: r.from + 1 };
}

function tagPlacement(chars: readonly Char[], range: TextSpan, removing: boolean): number | null {
  if (range.from === range.to) return 0;
  const open: { id: string; from: number }[] = [];
  const paths = new Map<Marks, readonly string[]>();
  let depth = 0;
  for (let pos = 0; pos <= chars.length; pos++) {
    const c = chars[pos];
    let path: readonly string[] = [];
    if (c && !c.atom && c.marks.tag) {
      let cached = paths.get(c.marks);
      if (!cached) { cached = tagStack(c.marks); paths.set(c.marks, cached); }
      path = cached;
    }
    let common = 0;
    while (common < open.length && common < path.length && (open[common] as { id: string }).id === path[common]) common++;
    for (let i = open.length - 1; i >= common; i--) {
      const start = (open[i] as { from: number }).from;
      if (range.from >= pos || range.to <= start) continue;
      const containsTag = range.from <= start && range.to >= pos;
      const insideTag = start <= range.from && pos >= range.to;
      if (!containsTag && !insideTag) return null;
      if (removing && i === 0 && !containsTag) return null;
      if (insideTag && !containsTag) depth = Math.max(depth, i + 1);
    }
    open.length = common;
    for (let i = common; i < path.length; i++) open.push({ id: path[i] as string, from: pos });
  }
  return depth;
}

export function setMark(cell: CellInput, from: number, to: number, name: MarkName, value: unknown): Run[] {
  const chars = explode(cell);
  const r = clampRange(cell, from, to);
  const addingTag = name === "tag" && typeof value === "string" && !!value;
  const removingTag = name === "tag" && (value === false || value === null || value === undefined);
  if (name === "tag" && !addingTag && !removingTag) return normalizeCell(cell);
  const depth = addingTag || removingTag ? tagPlacement(chars, r, removingTag) : 0;
  if (depth === null) return normalizeCell(cell);
  const cache = new Map<Marks, Marks>();
  for (let i = r.from; i < r.to; i++) {
    const c = chars[i] as Char;
    const base = c.atom ? c.atom.marks : c.marks;
    if (c.atom && (name === "tag" || name === "innerTags" || name === "dir" || name === "cue")) continue;
    let next = cache.get(base);
    if (!next) {
      next = Object.assign({}, base);
      if (addingTag) {
        const path = tagStack(base);
        next = withTagStack(base, [...path.slice(0, depth), value as string, ...path.slice(depth)]);
      } else if (name === "tag" && (value === false || value === null || value === undefined)) {
        next = withTagStack(next, next.innerTags || []);
      } else if (value === false || value === null || value === undefined) Reflect.deleteProperty(next, name);
      else (next as Record<string, unknown>)[name] = value;
      cache.set(base, next);
    }
    if (c.atom) chars[i] = { atom: Object.assign({}, c.atom, { marks: next }) };
    else chars[i] = { ch: c.ch, marks: next };
  }
  return implode(chars);
}

export function markThroughout(cell: CellInput, from: number, to: number, name: MarkName): boolean {
  const chars = explode(cell);
  const r = clampRange(cell, from, to);
  let seen = false;
  for (let i = r.from; i < r.to; i++) {
    const c = chars[i] as Char;
    if (c.atom || c.ch === "\n") continue;
    if (!c.marks[name]) return false;
    seen = true;
  }
  return seen;
}

export function toggleMark(cell: CellInput, from: number, to: number, name: MarkName): Run[] {
  return setMark(cell, from, to, name, !markThroughout(cell, from, to, name));
}

export function breakLine(cell: CellInput, from: number, to: number): { cell: Run[]; pos: number } {
  const r = clampRange(cell, from, to);
  from = r.from;
  to = r.to;
  const rest = deleteRange(cell, from, to);
  return { cell: insertText(rest, from, "\n", typingMarks(rest, from)), pos: from + 1 };
}

// why: a comment box paints no caret spot, so only a second break shows a new last line
export function breakDraftLine(cell: CellInput, from: number, to: number): { cell: Run[]; pos: number } {
  const made = breakLine(cell, from, to);
  if (made.pos < cellLength(made.cell)) return made;
  return { cell: insertText(made.cell, made.pos, "\n", typingMarks(made.cell, made.pos)), pos: made.pos };
}

function editComment(cell: CellInput, from: number, to: number, id: string, add: boolean): Run[] {
  const chars = explode(cell);
  const r = clampRange(cell, from, to);
  for (let i = r.from; i < r.to; i++) {
    const c = chars[i] as Char;
    const base = c.atom ? c.atom.marks : c.marks;
    const list = (base.cmt || []).filter(function (x) { return x !== id; });
    if (add) list.push(id);
    const next = Object.assign({}, base, { cmt: list });
    if (c.atom) chars[i] = { atom: Object.assign({}, c.atom, { marks: next }) };
    else chars[i] = { ch: c.ch, marks: next };
  }
  return implode(chars);
}

export function addComment(cell: CellInput, from: number, to: number, id: string): Run[] { return editComment(cell, from, to, id, true); }

export function removeComment(cell: CellInput, id: string, from?: number, to?: number): Run[] {
  return editComment(cell, from === undefined ? 0 : from, to === undefined ? cellLength(cell) : to, id, false);
}

export function commentRange(cell: CellInput, id: string): TextSpan | null {
  const chars = explode(cell);
  let from = -1;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i] as Char;
    const m = c.atom ? c.atom.marks : c.marks;
    const has = !!(m.cmt && m.cmt.indexOf(id) !== -1);
    if (has && from === -1) from = i;
    if (!has && from !== -1) return { from: from, to: i };
  }
  return from === -1 ? null : { from: from, to: chars.length };
}

export function retag(cell: CellInput, fromId: string, toId: string | null | undefined): Run[] {
  return normalizeCell(normalizeCell(cell).map(function (r) {
    if (r.atom || tagStack(r.marks).indexOf(fromId) === -1) return r;
    const ids = tagStack(r.marks).flatMap(function (id) { return id !== fromId ? [id] : toId ? [toId] : []; });
    const m = withTagStack(r.marks, ids);
    return { text: r.text, marks: m };
  }));
}

export function splitCell(cell: CellInput, pos: number): [Run[], Run[]] {
  pos = clamp(cell, pos);
  return [sliceCell(cell, 0, pos), sliceCell(cell, pos)];
}

export function insertCell(cell: CellInput, pos: number, piece: CellInput): EditedCell {
  pos = clamp(cell, pos);
  const halves = splitCell(cell, pos);
  const next = joinCells(joinCells(halves[0], piece), halves[1]);
  return { cell: next, end: pos + cellLength(next) - cellLength(cell) };
}

export type PasteLines = { readonly startsLine: boolean; readonly endsLine: boolean };

export function insertOnOwnLines(cell: CellInput, pos: number, piece: CellInput, lines: PasteLines): EditedCell {
  pos = clamp(cell, pos);
  const text = projection(cell), own = projection(piece);
  const lead = lines.startsLine && pos > 0 && text[pos - 1] !== "\n" && own[0] !== "\n";
  const trail = lines.endsLine && pos < text.length && text[pos] !== "\n" && own[own.length - 1] !== "\n";
  if (!lead && !trail) return insertCell(cell, pos, piece);
  const lineBreak: Run[] = [{ text: "\n", marks: {} }];
  const edited = insertCell(cell, pos, joinCells(joinCells(lead ? lineBreak : [], piece), trail ? lineBreak : []));
  return { cell: edited.cell, end: edited.end - (trail ? 1 : 0) };
}

export function joinCells(a: CellInput, b: CellInput, glue?: string): Run[] {
  const runs = normalizeCell(a).slice();
  const rest = normalizeCell(b);
  if (glue) {
    const marks: Marks = {};
    const last = runs[runs.length - 1], first = rest[0];
    if (last && first) {
      if (last.marks.href && last.marks.href === first.marks.href) marks.href = last.marks.href;
      const cmt = (last.marks.cmt || []).filter(function (id) { return (first.marks.cmt || []).indexOf(id) !== -1; });
      if (cmt.length) marks.cmt = cmt;
      if (isDirRun(last) && isDirRun(first)) marks.dir = true;
    }
    runs.push({ text: glue, marks: marks });
  }
  return normalizeCell(runs.concat(rest));
}

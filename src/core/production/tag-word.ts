import { explode, implode, replaceText } from "../text/edits.ts";
import type { Char, TextChar, TextSpan } from "../text/edits.ts";
import { isMediaRun, normalizeCell, projection, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Marks, Run } from "../text/runs.ts";
import { isRuledTagCategory } from "../document/tags.ts";
import { tagPickOutcome } from "./tag-field.ts";
import { foldCaseKeepLength, foldedName, tagOccurrences } from "./tags.ts";

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:-[\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
const EDGE_RE = /[\p{L}\p{M}\p{N}]/u;
const TAGGED = 1;
const OUTSIDE = 0;

type CharKey = string | typeof TAGGED | typeof OUTSIDE;

export function tagWordAt(text: string, at: number): TextSpan | null {
  let start = at;
  while (start > 0 && text.charAt(start - 1) !== "\n") start--;
  let end = at;
  while (end < text.length && text.charAt(end) !== "\n") end++;
  const line = text.slice(start, end);
  for (const match of line.matchAll(WORD_RE)) {
    const from = start + (match.index ?? 0);
    const to = from + match[0].length;
    if (from > at) break;
    if (to >= at) return { from, to };
  }
  return null;
}

function charKeys(cell: readonly Run[]): CharKey[] {
  const keys: CharKey[] = [];
  normalizeCell(cell).forEach(run => {
    if (run.atom) { keys.push(OUTSIDE); return; }
    const key: CharKey = run.marks.tag ? TAGGED
      : (run.marks.cmt ?? []).slice().sort().join("\u0001") + "\u0002" + (run.marks.href ?? "");
    for (const char of run.text) {
      const unit: CharKey = char === "\n" && key !== TAGGED ? OUTSIDE : key;
      for (let i = 0; i < char.length; i++) keys.push(unit);
    }
  });
  return keys;
}

function plain(key: CharKey | undefined): key is string {
  return typeof key === "string" && key.endsWith("\u0002");
}

export function tagWordAtCaret(cell: readonly Run[], at: number): TextSpan | "tagged" | "link" | null {
  const keys = charKeys(cell);
  const word = tagWordAt(projection(cell), at);
  if (!word) return keys[at - 1] === TAGGED && keys[at] === TAGGED ? "tagged" : null;
  const after = at < word.to ? at : at - 1;
  const ref = !plain(keys[after]) && at > word.from && plain(keys[at - 1]) ? at - 1 : after;
  const key = keys[ref];
  if (key === TAGGED) return "tagged";
  if (key === undefined || key === OUTSIDE) return null;
  if (!plain(key)) return "link";
  let from = ref;
  while (from > word.from && keys[from - 1] === key) from--;
  let to = ref + 1;
  while (to < word.to && keys[to] === key) to++;
  return { from, to };
}

export function untaggedStretch(cell: readonly Run[], from: number, to: number): TextSpan | null {
  const keys = charKeys(cell);
  if (from >= to || to > keys.length) return null;
  const key = keys[from];
  if (key === undefined || key === TAGGED || key === OUTSIDE) return null;
  for (let i = from + 1; i < to; i++) if (keys[i] !== key) return null;
  let start = from;
  while (start > 0 && keys[start - 1] === key) start--;
  let end = to;
  while (end < keys.length && keys[end] === key) end++;
  return { from: start, to: end };
}

export function endAfterTaggingAll(cell: readonly Run[], words: string, to: number, cat: string, name: string): number {
  const text = projection(cell);
  let end = to;
  for (const span of tagOccurrences(cell, words)) {
    if (span.from >= to) break;
    if (tagPickOutcome(text.slice(span.from, span.to), cat, name) === "rewrite") end += name.length - (span.to - span.from);
  }
  return end;
}

export interface TaggedSpan {
  readonly from: number;
  readonly to: number;
  readonly depth: number;
  readonly id: string;
}

function stackAt(chars: readonly Char[], at: number): readonly string[] {
  const c = chars[at];
  return !c || c.atom ? [] : tagStack(c.marks);
}

function holds(stack: readonly string[], path: readonly string[]): boolean {
  return stack.length >= path.length && path.every((id, i) => stack[i] === id);
}

function spanOf(chars: readonly Char[], at: number, depth: number): TaggedSpan | null {
  const path = stackAt(chars, at).slice(0, depth + 1);
  const id = path[depth];
  if (id === undefined) return null;
  let from = at;
  while (from > 0 && holds(stackAt(chars, from - 1), path)) from--;
  let to = at + 1;
  while (to < chars.length && holds(stackAt(chars, to), path)) to++;
  return { from, to, depth, id };
}

export function tagsKeptAround(cell: readonly Run[], from: number, to: number): readonly string[] {
  const chars = explode(cell);
  return stackAt(chars, from).filter((_, depth) => {
    const span = spanOf(chars, from, depth);
    return !!span && (span.from < from || span.to > to);
  });
}

export function taggedSpanAt(cell: readonly Run[], at: number): TaggedSpan | null {
  const chars = explode(cell);
  const ref = stackAt(chars, at - 1).length ? at - 1 : at;
  const depth = stackAt(chars, ref).length - 1;
  return depth < 0 ? null : spanOf(chars, ref, depth);
}

export function taggedSpanCovering(cell: readonly Run[], from: number, to: number): TaggedSpan | null {
  const chars = explode(cell);
  for (let depth = stackAt(chars, from).length - 1; depth >= 0; depth--) {
    const span = spanOf(chars, from, depth);
    if (span && span.from === from && span.to === to) return span;
  }
  return null;
}

export type TagChangeBlock =
  | { readonly reason: "around" | "inside" | "same-item" | "joins"; readonly id: string }
  | { readonly reason: "stale" | "words" | "media" };

// why: a mention is read with pictures and videos left out, so the letters on the far side of one are its neighbours
function pastMedia(chars: readonly Char[], at: number, step: 1 | -1): number {
  while (isMediaRun(chars[at]?.atom)) at += step;
  return at;
}

function runsOnPastMedia(chars: readonly Char[], span: TaggedSpan): boolean {
  const path = stackAt(chars, span.from).slice(0, span.depth + 1);
  return ([[span.from - 1, -1], [span.to, 1]] as const).some(([at, step]) => {
    const past = pastMedia(chars, at, step);
    return past !== at && holds(stackAt(chars, past), path);
  });
}

function sameItem(id: string | undefined, toId: string): boolean {
  if (id === undefined) return false;
  if (id === toId) return true;
  const a = tagNameOf(id);
  const b = tagNameOf(toId);
  return !!a && !!b && a.cat === b.cat && foldedName(a.name) === foldedName(b.name);
}

function joinsNeighbour(chars: readonly Char[], span: TaggedSpan, toId: string): string | null {
  const above = stackAt(chars, span.from).slice(0, span.depth);
  for (const at of [pastMedia(chars, span.from - 1, -1), pastMedia(chars, span.to, 1)]) {
    if (at < 0 || at >= chars.length) continue;
    const stack = stackAt(chars, at);
    const id = stack[span.depth];
    if (sameItem(id, toId) && id !== undefined && above.every((outer, depth) => stack[depth] === outer)) return id;
  }
  return null;
}

function blockIn(chars: readonly Char[], span: TaggedSpan, toId: string, name: string | null): TagChangeBlock | null {
  const found = spanOf(chars, span.from, span.depth);
  if (!found || found.id !== span.id || found.from !== span.from || found.to !== span.to) return { reason: "stale" };
  if (runsOnPastMedia(chars, span)) return { reason: "media" };
  for (let i = span.from; i < span.to; i++) {
    if (stackAt(chars, i).some((id, depth) => depth !== span.depth && sameItem(id, toId))) return { reason: "same-item", id: toId };
  }
  const joined = joinsNeighbour(chars, span, toId);
  if (joined !== null) return { reason: "joins", id: joined };
  const target = tagNameOf(toId);
  if (name === null) {
    const words = projection(implode(chars.slice(span.from, span.to)));
    return target && tagPickOutcome(words, target.cat, target.name) === "rewrite" ? { reason: "words" } : null;
  }
  const before = projection(implode(chars));
  const after = projection(replaceText(implode(chars), span.from, span.to, name));
  const words = after.slice(span.from, after.length - (before.length - span.to));
  if (!target || !words || tagPickOutcome(words, target.cat, target.name) === "rewrite") return { reason: "words" };
  const around = stackAt(chars, span.from).slice(0, span.depth).find(id => isRuledTagCategory(tagNameOf(id)?.cat));
  if (around !== undefined) return { reason: "around", id: around };
  for (let i = span.from; i < span.to; i++) {
    const inner = stackAt(chars, i)[span.depth + 1];
    if (inner !== undefined) return { reason: "inside", id: inner };
  }
  return null;
}

export function tagChangeBlock(cell: readonly Run[], span: TaggedSpan, toId: string, name: string | null): TagChangeBlock | null {
  return blockIn(explode(cell), span, toId, name);
}

export function changeTaggedSpan(cell: readonly Run[], span: TaggedSpan, toId: string, name: string | null): Run[] | null {
  const chars = explode(cell);
  if (blockIn(chars, span, toId, name)) return null;
  const cache = new Map<Marks, Marks>();
  for (let i = span.from; i < span.to; i++) {
    const c = chars[i] as TextChar;
    const stack = tagStack(c.marks);
    let marks = cache.get(c.marks);
    if (!marks) {
      marks = withTagStack(c.marks, stack.map((id, depth) => depth === span.depth ? toId : id));
      cache.set(c.marks, marks);
    }
    chars[i] = { ch: c.ch, marks };
  }
  const relabeled = implode(chars);
  return name === null ? relabeled : replaceText(relabeled, span.from, span.to, name);
}

export function nameRunAround(cell: readonly Run[], from: number, to: number, name: string): TextSpan | null {
  const text = projection(cell);
  while (from < to && /\s/.test(text.charAt(from))) from++;
  while (to > from && /\s/.test(text.charAt(to - 1))) to--;
  const needle = foldedName(name);
  if (!needle || needle === foldedName(text.slice(from, to))) return null;
  const stretch = untaggedStretch(cell, from, to);
  if (!stretch) return null;
  const raw = foldCaseKeepLength(text.slice(stretch.from, stretch.to));
  let hay = "";
  const index: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const space = /\s/.test(raw.charAt(i));
    if (space && /\s/.test(raw.charAt(i - 1))) continue;
    hay += space ? " " : raw.charAt(i);
    index.push(stretch.from + i);
  }
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    const start = index[at];
    const last = index[at + needle.length - 1];
    if (start === undefined || last === undefined) break;
    const end = last + 1;
    if (start > from) break;
    if (end < to || EDGE_RE.test(text.charAt(start - 1)) || EDGE_RE.test(text.charAt(end))) continue;
    return { from: start, to: end };
  }
  return null;
}

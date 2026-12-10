import type { TextSpan } from "../text/edits.ts";
import { normalizeCell, projection, tagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";
import { foldCaseKeepLength, foldedName } from "./tags.ts";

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

function charKeys(cell: readonly Run[], base: readonly string[]): CharKey[] {
  const keys: CharKey[] = [];
  normalizeCell(cell).forEach(run => {
    if (run.atom) { keys.push(OUTSIDE); return; }
    const stack = tagStack(run.marks);
    const within = stack.length >= base.length && base.every((id, i) => stack[i] === id);
    const key: CharKey = !within ? OUTSIDE : stack.length > base.length ? TAGGED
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

export function tagWordAtCaret(cell: readonly Run[], at: number, base: readonly string[] = []): TextSpan | "tagged" | "link" | null {
  const keys = charKeys(cell, base);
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

export function untaggedStretch(cell: readonly Run[], from: number, to: number, base: readonly string[] = []): TextSpan | null {
  const keys = charKeys(cell, base);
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

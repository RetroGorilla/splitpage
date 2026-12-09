import { normalizeTagName } from "../document/tags.ts";
import type { TagName } from "../document/tags.ts";
import { foldCaseKeepLength, isTagWordChar } from "./tags.ts";
import { explode, implode } from "../text/edits.ts";
import type { Char, TextChar } from "../text/edits.ts";
import { namedTagId, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Marks, Run } from "../text/runs.ts";

export type TagRenameCell = { readonly cell: Run[]; readonly updated: number };

export type TagRenameRefusal = { readonly blocked: TagName };

type Mention = { readonly from: number; readonly to: number; readonly depth: number };

type InnerLabels = { readonly from: number; readonly to: number; readonly id: string };

type Folded = { readonly text: string; readonly starts: readonly number[]; readonly ends: readonly number[] };

type Span = { readonly from: number; readonly to: number };

function stackOf(c: Char | undefined): readonly string[] {
  return !c || c.atom ? [] : tagStack(c.marks);
}

function sameItem(id: string, cat: string, name: string): boolean {
  const t = tagNameOf(id);
  return !!t && t.cat === cat && normalizeTagName(t.name) === name;
}

function samePrefix(a: readonly string[], b: readonly string[], length: number): boolean {
  if (a.length < length || b.length < length) return false;
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function mentionsOf(chars: readonly Char[], isOld: (id: string) => boolean): Mention[] {
  const out: Mention[] = [];
  let pos = 0;
  while (pos < chars.length) {
    const stack = stackOf(chars[pos]);
    const depth = stack.findIndex(isOld);
    if (depth === -1) { pos++; continue; }
    let end = pos + 1;
    while (end < chars.length && samePrefix(stackOf(chars[end]), stack, depth + 1)) end++;
    out.push({ from: pos, to: end, depth: depth });
    pos = end;
  }
  return out;
}

function caseless(text: string): Folded {
  let out = "";
  const starts: number[] = [], ends: number[] = [];
  let at = 0, space = false;
  for (const ch of text) {
    const next = at + ch.length;
    if (/\s/.test(ch)) {
      if (out) space = true;
    } else {
      if (space) { out += " "; starts.push(at); ends.push(at); space = false; }
      for (const unit of foldCaseKeepLength(ch).split("")) { out += unit; starts.push(at); ends.push(next); }
    }
    at = next;
  }
  return { text: out, starts: starts, ends: ends };
}

function placeIn(name: string, folded: Folded, words: string, taken: readonly Span[]): Span | null {
  const needle = caseless(words).text;
  if (!needle) return null;
  let prefix: Span | null = null;
  for (let at = folded.text.indexOf(needle); at !== -1; at = folded.text.indexOf(needle, at + 1)) {
    const from = folded.starts[at] as number, to = folded.ends[at + needle.length - 1] as number;
    if (taken.some(function (t) { return from < t.to && t.from < to; }) || isTagWordChar(name.charAt(from - 1))) continue;
    if (!isTagWordChar(name.charAt(to))) return { from: from, to: to };
    prefix = prefix || { from: from, to: to };
  }
  return prefix;
}

function innerLabelsOf(suffixes: readonly (readonly string[])[], from: number): InnerLabels[] {
  const out: InnerLabels[] = [];
  suffixes.forEach(function (suffix, i) {
    const id = suffix[0];
    const last = out[out.length - 1];
    if (id === undefined) return;
    if (last && last.id === id && last.to === from + i) out[out.length - 1] = { from: last.from, to: from + i + 1, id: id };
    else out.push({ from: from + i, to: from + i + 1, id: id });
  });
  return out;
}

function wordsOf(chars: readonly Char[], from: number, to: number): string {
  let out = "";
  for (let i = from; i < to; i++) out += (chars[i] as TextChar).ch;
  return out;
}

function sameSuffixes(list: readonly (readonly string[])[]): boolean {
  const first = JSON.stringify(list[0] ?? []);
  return list.every(function (s) { return JSON.stringify(s) === first; });
}

function refusalOf(id: string): TagRenameRefusal {
  const t = tagNameOf(id) as TagName;
  return { blocked: { cat: t.cat, name: t.name.trim() } };
}

export function renameTagWords(cell: readonly Run[], cat: string, oldName: string, name: string): TagRenameCell | TagRenameRefusal {
  const target = normalizeTagName(oldName), item = normalizeTagName(name);
  const toId = namedTagId(cat, name);
  const rewrite = target !== item;
  const isOld = (id: string) => sameItem(id, cat, target);
  const isNew = (id: string) => isOld(id) || sameItem(id, cat, item);
  const chars = explode(cell);
  const out: Char[] = [];
  const folded = caseless(name);
  let updated = 0, done = 0;
  for (const m of mentionsOf(chars, isOld)) {
    out.push(...chars.slice(done, m.from));
    done = m.to;
    const first = chars[m.from] as TextChar;
    const prefix = tagStack(first.marks).slice(0, m.depth);
    const suffixes = chars.slice(m.from, m.to).map(function (c) {
      return stackOf(c).slice(m.depth + 1).filter(function (id) { return !isNew(id); });
    });
    if (prefix.some(isNew)) {
      chars.slice(m.from, m.to).forEach(function (c, i) {
        out.push({ ch: (c as TextChar).ch, marks: withTagStack((c as TextChar).marks, [...prefix, ...(suffixes[i] as string[])]) });
      });
      continue;
    }
    const label = [...prefix, toId];
    if (!rewrite || normalizeTagName(wordsOf(chars, m.from, m.to)) === item) {
      chars.slice(m.from, m.to).forEach(function (c, i) {
        out.push({ ch: (c as TextChar).ch, marks: withTagStack((c as TextChar).marks, [...label, ...(suffixes[i] as string[])]) });
      });
      continue;
    }
    const placed: (readonly string[])[] = Array.from({ length: name.length }, function () { return []; });
    const taken: Span[] = [];
    for (const inner of innerLabelsOf(suffixes, m.from)) {
      const own = suffixes.slice(inner.from - m.from, inner.to - m.from);
      const words = wordsOf(chars, inner.from, inner.to);
      const spot = placeIn(name, folded, words, taken);
      if (!spot) return refusalOf(inner.id);
      if (spot.to - spot.from === own.length) own.forEach(function (s, i) { placed[spot.from + i] = s; });
      else if (sameSuffixes(own)) for (let i = spot.from; i < spot.to; i++) placed[i] = own[0] as string[];
      else return refusalOf(inner.id);
      taken.push(spot);
    }
    const cache = new Map<string, Marks>();
    for (let i = 0; i < name.length; i++) {
      const suffix = placed[i] as string[];
      const key = suffix.join("\u0000");
      let marks = cache.get(key);
      if (!marks) { marks = withTagStack(first.marks, [...label, ...suffix]); cache.set(key, marks); }
      out.push({ ch: name[i] as string, marks: marks });
    }
    updated++;
  }
  out.push(...chars.slice(done));
  return { cell: implode(out), updated: updated };
}

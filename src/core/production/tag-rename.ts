import { isRuledTagCategory, normalizeTagName, registryKey } from "../document/tags.ts";
import type { TagName } from "../document/tags.ts";
import { cappedName, cappedText } from "../document/text-policy.ts";
import { TAG_CATEGORIES } from "./looks.ts";
import { foldCaseKeepLength, foldedName, isBlankTagName, isTagWordChar, registryEntry } from "./tags.ts";
import type { RegistryList } from "./tags.ts";
import { explode, implode, setMark } from "../text/edits.ts";
import type { Char, TextChar } from "../text/edits.ts";
import { namedTagId, projection, tagIds, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Marks, Run } from "../text/runs.ts";

export type TagRenameCell = { readonly cell: Run[]; readonly updated: number };

export type TagRenameRefusal = { readonly blocked: TagName } | { readonly touching: TagName };

export const TAG_RENAME_REFUSALS = Object.freeze({
  hidden: "Not renamed: a mention of this tag holds hidden characters. Retype that mention, then rename again."
} as const);

export function occurrenceNameEdit(before: string, words: string, name: string): { name: string | null } | { refused: "blank" | "long" } {
  if (!words || words === before) return { name: null };
  if (isBlankTagName(words)) return { refused: "blank" };
  if (Array.from(words).length > 80) return { refused: "long" };
  if (foldedName(words) === foldedName(name)) return { name: null };
  const typed = typedSpaces(words);
  const next = cappedText(typed, 80);
  return next === typed.trim() ? { name: next } : { refused: "blank" };
}

// why: an editable cell shows a typed run of spaces with no-break spaces; the rename box would hold plain ones
function typedSpaces(words: string): string {
  return words.replace(/\xa0/g, " ");
}

type Mention = { readonly from: number; readonly to: number; readonly depth: number };

type InnerLabels = { readonly from: number; readonly to: number; readonly id: string };

type Folded = { readonly text: string; readonly starts: readonly number[]; readonly ends: readonly number[] };

type Span = { readonly from: number; readonly to: number };

// why: push(...chars) throws from about 125,000 characters, and then nothing of a long cell is pasted or renamed
function addChars(out: Char[], chars: readonly Char[]): void {
  for (const c of chars) out.push(c);
}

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

function mentionsOf(chars: readonly Char[], isOld: (id: string) => boolean, within: Mention = { from: 0, to: chars.length, depth: 0 }): Mention[] {
  const out: Mention[] = [];
  let pos = within.from;
  while (pos < within.to) {
    const stack = stackOf(chars[pos]);
    const depth = stack.findIndex(function (id, i) { return i >= within.depth && isOld(id); });
    if (depth === -1) { pos++; continue; }
    let end = pos + 1;
    while (end < within.to && samePrefix(stackOf(chars[end]), stack, depth + 1)) end++;
    out.push({ from: pos, to: end, depth: depth });
    pos = end;
  }
  return out;
}

function caseless(text: string, caseOf: (ch: string) => string = foldCaseKeepLength): Folded {
  let out = "";
  const starts: number[] = [], ends: number[] = [];
  let at = 0, space = false;
  for (const ch of text) {
    const next = at + ch.length;
    if (/\s/.test(ch)) {
      if (out) space = true;
    } else {
      if (space) { out += " "; starts.push(at); ends.push(at); space = false; }
      for (const unit of caseOf(ch).split("")) { out += unit; starts.push(at); ends.push(next); }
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

function nameOver(chars: readonly Char[], m: Mention, label: readonly string[], suffixes: readonly (readonly string[])[], name: string,
  folded: Folded): Char[] | TagRenameRefusal {
  const first = chars[m.from] as TextChar;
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
  const out: Char[] = [];
  const cache = new Map<string, Marks>();
  for (let i = 0; i < name.length; i++) {
    const suffix = placed[i] as string[];
    const key = suffix.join("\u0000");
    let marks = cache.get(key);
    if (!marks) { marks = withTagStack(first.marks, [...label, ...suffix]); cache.set(key, marks); }
    out.push({ ch: name[i] as string, marks: marks });
  }
  return out;
}

function aroundOf(own: Marks, held: Marks): Marks {
  const marks: Marks = { ...own };
  delete marks.cmt;
  delete marks.href;
  delete marks.dir;
  if (held.cmt) marks.cmt = held.cmt;
  if (held.href) marks.href = held.href;
  if (held.dir) marks.dir = held.dir;
  return marks;
}

export function keepEditedOccurrence(
  cell: readonly Run[], cat: string, name: string, ordinal: number, before: readonly Run[], edited: readonly Run[]
): { cell: readonly Run[] } | { blocked: TagName } {
  const target = normalizeTagName(name);
  const draft = explode(edited), original = explode(before);
  const added = tagIds(edited).flatMap(id => {
    if (sameItem(id, cat, target)) return [];
    const same = (other: string) => id === other;
    const labels = mentionsOf(draft, same), count = labels.length - mentionsOf(original, same).length;
    return count > 0 ? [{ id, labels, count }] : [];
  });
  const chars = explode(cell);
  const mention = mentionsOf(chars, id => sameItem(id, cat, target))[ordinal];
  if (!mention) return added.length ? { blocked: tagNameOf(added[0]?.id) as TagName } : { cell };
  const held = chars.slice(mention.from, mention.to) as TextChar[];
  const depth = mention.depth + 1;
  const words = projection(edited);
  const leading = words.length - words.trimStart().length;
  const aligned = typedSpaces(words).trim() === wordsOf(held, 0, held.length);
  let inner = implode(held.map(c => ({ ch: c.ch, marks: withTagStack(c.marks, tagStack(c.marks).slice(depth)) })));
  for (const { id, labels, count } of added) {
    const isLabel = (current: string) => current === id;
    const placed = mentionsOf(explode(inner), isLabel);
    const ranges = labels.map(label => ({ from: Math.max(0, label.from - leading), to: Math.min(held.length, label.to - leading) }))
      .filter(range => !placed.some(place => place.from === range.from && place.to === range.to)).slice(0, count);
    for (const { from, to } of ranges) {
      inner = setMark(inner, from, to, "tag", id);
      if (to <= from || !explode(inner).slice(from, to).every(c => stackOf(c).includes(id))) return { blocked: tagNameOf(id) as TagName };
    }
  }
  const next = explode(inner).map((c, i) => {
    const old = held[i] as TextChar;
    const own = aligned ? draft[leading + i] : undefined;
    return { ch: old.ch, marks: withTagStack(!own || own.atom ? old.marks : aroundOf(own.marks, old.marks),
      [...tagStack(old.marks).slice(0, depth), ...stackOf(c)]) };
  });
  return { cell: implode([...chars.slice(0, mention.from), ...next, ...chars.slice(mention.to)]) };
}

export function editedOccurrence(cell: readonly Run[], cat: string, name: string, ordinal: number, edited: readonly Run[]):
  { readonly from: number; readonly to: number; readonly words: readonly Char[] } | null {
  const chars = explode(cell);
  const mention = mentionsOf(chars, id => sameItem(id, cat, normalizeTagName(name)))[ordinal];
  const draft = explode(edited);
  if (!mention || draft.some(c => c.atom)) return null;
  const held = chars.slice(mention.from, mention.to) as TextChar[];
  const around = (marks: Marks) => JSON.stringify([marks.cmt ?? null, marks.href ?? null, marks.dir ?? null]);
  const first = held[0]?.marks ?? {};
  if (held.some(c => around(c.marks) !== around(first))) return null;
  const label = stackOf(chars[mention.from]).slice(0, mention.depth + 1);
  const words = draft.map(c => ({ ch: (c as TextChar).ch, marks: withTagStack(aroundOf((c as TextChar).marks, first), [...label, ...stackOf(c)]) }));
  return { from: mention.from, to: mention.to, words };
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
    addChars(out, chars.slice(done, m.from));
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
    const written = nameOver(chars, m, label, suffixes, name, folded);
    if (!Array.isArray(written)) return written;
    out.push(...written);
    updated++;
  }
  addChars(out, chars.slice(done));
  const cellOut = implode(out);
  const isItem = (id: string) => sameItem(id, cat, item);
  if (mentionsOf(explode(cellOut), isItem).length < mentionsOf(chars, isNew).length) return { touching: { cat: cat, name: oldName.trim() } };
  return { cell: cellOut, updated: updated };
}

export type TagRenameStep = { readonly cat: string; readonly from: string; readonly to: string };

export type TagRenameBlock = {
  readonly why: "inner" | "taken" | "unclear" | "long" | "kept" | "touching" | "differs";
  readonly label: TagName;
  readonly other: TagName;
  readonly to: string;
};

export type TagRenameCascade = {
  readonly cells: readonly (readonly Run[])[];
  readonly updated: number;
  readonly steps: readonly TagRenameStep[];
};

const NAME_MAX = 80;

function nameOf(step: TagRenameStep): TagName {
  return { cat: step.cat, name: step.from.trim() };
}

function blockOf(why: TagRenameBlock["why"], label: TagName, other: TagName, to: string): { readonly blocked: TagRenameBlock } {
  return { blocked: { why: why, label: label, other: other, to: to } };
}

function parentOf(stack: readonly string[], depth: number, isSelf: (id: string) => boolean): TagName | null {
  if (stack.slice(0, depth).some(isSelf)) return null;
  for (let i = depth - 1; i >= 0; i--) {
    const id = stack[i] as string;
    const t = tagNameOf(id);
    if (t && isRuledTagCategory(t.cat)) return { cat: t.cat, name: t.name.trim() };
  }
  return null;
}

function spansOf(chars: readonly Char[], m: Mention, isInner: (id: string) => boolean): Span[] {
  const out: Span[] = [];
  for (let i = m.from; i < m.to; i++) {
    if (!stackOf(chars[i]).slice(m.depth + 1).some(isInner)) continue;
    const last = out[out.length - 1];
    if (last && last.to === i - m.from) out[out.length - 1] = { from: last.from, to: i - m.from + 1 };
    else out.push({ from: i - m.from, to: i - m.from + 1 });
  }
  return out;
}

function replaced(text: string, spots: readonly Span[], words: string): string {
  return [...spots].sort(function (a, b) { return b.from - a.from; }).reduce(function (out, s) {
    return out.slice(0, s.from) + words + out.slice(s.to);
  }, text);
}

function spotsInName(words: Folded, name: Folded, spans: readonly Span[]): Span[] | null {
  const out: Span[] = [];
  for (const s of spans) {
    const j = words.starts.findIndex(function (at, i) { return at === s.from && (words.ends[i] as number) > at; });
    let k = -1;
    for (let i = words.ends.length - 1; i >= 0 && k === -1; i--) if (words.ends[i] === s.to && (words.starts[i] as number) < s.to) k = i;
    if (j === -1 || k < j) return null;
    out.push({ from: name.starts[j] as number, to: name.ends[k] as number });
  }
  return out;
}

type FollowedName = { readonly to: string } | { readonly why: "unclear" | "differs" };

function followedName(cells: readonly (readonly Char[])[], step: TagRenameStep, parent: TagName, name: string): FollowedName {
  const own = normalizeTagName(name), from = normalizeTagName(step.from);
  const isParent = (id: string) => sameItem(id, parent.cat, own);
  const isInner = (id: string) => sameItem(id, step.cat, from);
  const lower = (ch: string) => ch.toLowerCase();
  const folded = caseless(name, lower);
  let out: string | null = null;
  for (const chars of cells) {
    for (const m of mentionsOf(chars, isParent)) {
      const spans = spansOf(chars, m, isInner);
      if (!spans.length) return { why: "unclear" };
      const read = wordsOf(chars, m.from, m.to);
      // why: the outer step relabels without rewriting only when renameTagWords finds the same name, so ask as it does
      if (normalizeTagName(read) !== own) return { why: "differs" };
      const spots = spotsInName(caseless(read, lower), folded, spans);
      if (!spots || spots.some(function (s) { return normalizeTagName(name.slice(s.from, s.to)) !== from; })) return { why: "unclear" };
      const next = replaced(name, spots, step.to);
      if (out !== null && next !== out) return { why: "unclear" };
      out = next;
    }
  }
  return out === null ? { why: "unclear" } : { to: out };
}

function parentsOf(cells: readonly (readonly Char[])[], step: TagRenameStep): TagName[] {
  const from = normalizeTagName(step.from), to = normalizeTagName(step.to);
  const isOld = (id: string) => sameItem(id, step.cat, from);
  const isSelf = (id: string) => isOld(id) || sameItem(id, step.cat, to);
  const out = new Map<string, TagName>();
  for (const chars of cells) {
    for (const m of mentionsOf(chars, isOld)) {
      const parent = parentOf(stackOf(chars[m.from]), m.depth, isSelf);
      if (parent && !out.has(registryKey(parent.cat, parent.name))) out.set(registryKey(parent.cat, parent.name), parent);
    }
  }
  return Array.from(out.values());
}

function sharedEnd(registry: RegistryList, steps: readonly TagRenameStep[], byOld: ReadonlyMap<string, TagRenameStep>): TagRenameStep | null {
  const root = steps[0] as TagRenameStep;
  const own = registryEntry(registry, root.cat, root.from), into = registryEntry(registry, root.cat, root.to);
  const keys = new Set<string>();
  for (const entry of registry) if (entry && !(entry === own && into && into !== own)) keys.add(registryKey(entry.cat, entry.name));
  for (const step of steps.slice(1)) keys.add(registryKey(step.cat, step.from));
  const ends = new Map<string, TagRenameStep | null>();
  for (const key of keys) {
    const step = byOld.get(key) ?? null;
    const end = step ? registryKey(step.cat, step.to) : key;
    const was = ends.get(end);
    if (was !== undefined && (step || was)) return [step, was].find(function (s) { return s && s !== root; }) ?? root;
    ends.set(end, step);
  }
  return null;
}

export function renameTagCascade(cells: readonly (readonly Run[])[], registry: RegistryList, cat: string, oldName: string, name: string):
  TagRenameCascade | { readonly blocked: TagRenameBlock } {
  const chars = cells.map(function (cell) { return explode(cell); });
  const steps: TagRenameStep[] = [{ cat: cat, from: oldName, to: name }];
  const via = new Map<TagRenameStep, TagName>();
  const byOld = new Map<string, TagRenameStep>([[registryKey(cat, oldName), steps[0] as TagRenameStep]]);
  const kept = registryKey(cat, name) !== registryKey(cat, oldName) ? registryKey(cat, name) : null;
  const held: { readonly label: TagName; readonly by: TagName; readonly to: string; readonly other: string }[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] as TagRenameStep;
    for (const parent of parentsOf(chars, step)) {
      const entry = registryEntry(registry, parent.cat, parent.name);
      const own = entry ? entry.name : parent.name;
      const label = { cat: parent.cat, name: own.trim() };
      const key = registryKey(parent.cat, own);
      if (key === kept) return blockOf("kept", label, nameOf(step), "");
      const followed = followedName(chars, step, parent, own);
      if ("why" in followed) return blockOf(followed.why, label, nameOf(step), "");
      const to = followed.to;
      if (to === own) continue;
      const toKey = registryKey(parent.cat, to);
      const had = byOld.get(key);
      if (had) {
        if (registryKey(had.cat, had.to) !== toKey) return blockOf("unclear", label, nameOf(step), "");
        continue;
      }
      if (cappedName(to, NAME_MAX) !== to) return blockOf("long", label, nameOf(step), to);
      if (toKey !== key && steps.some(function (s) { return registryKey(s.cat, s.to) === toKey; })) return blockOf("taken", label, nameOf(step), to);
      const other = registryEntry(registry, parent.cat, to);
      const next = { cat: parent.cat, from: own, to: to };
      if (toKey !== key && other && registryKey(other.cat, other.name) !== key) {
        held.push({ label: label, by: nameOf(step), to: to, other: registryKey(other.cat, other.name) });
      }
      steps.push(next);
      via.set(next, nameOf(step));
      byOld.set(key, next);
    }
  }
  for (const wait of held) if (!byOld.has(wait.other)) return blockOf("taken", wait.label, wait.by, wait.to);
  const clash = sharedEnd(registry, steps, byOld);
  if (clash) return blockOf("taken", nameOf(clash), via.get(clash) ?? nameOf(steps[0] as TagRenameStep), clash.to);
  const rest = steps.slice(1), ordered: TagRenameStep[] = [];
  while (rest.length) {
    const at = rest.findIndex(function (s) {
      return !rest.some(function (t) { return t !== s && registryKey(t.cat, t.from) === registryKey(s.cat, s.to); });
    });
    const first = rest[0] as TagRenameStep;
    if (at === -1) return blockOf("taken", nameOf(first), via.get(first) ?? nameOf(steps[0] as TagRenameStep), first.to);
    ordered.push(...rest.splice(at, 1));
  }
  let out: readonly Run[][] = cells.map(function (cell) { return cell as Run[]; });
  let updated = 0;
  for (const step of [steps[0] as TagRenameStep, ...ordered]) {
    const from = normalizeTagName(step.from);
    const isOld = (id: string) => sameItem(id, step.cat, from);
    const inner = via.get(step);
    const next: Run[][] = [];
    for (const cell of out) {
      if (!mentionsOf(explode(cell), isOld).length) { next.push(cell); continue; }
      const done = renameTagWords(cell, step.cat, step.from, step.to);
      if ("blocked" in done) return blockOf("inner", done.blocked, nameOf(step), step.to);
      if ("touching" in done) return blockOf("touching", done.touching, inner ?? nameOf(step), step.to);
      // why: an outer item only relabels; rewriting its words would drop text or spread the inner's formatting
      if (inner && done.updated) return blockOf("unclear", nameOf(step), inner, "");
      updated += done.updated;
      next.push(done.cell);
    }
    out = next;
  }
  return { cells: out, updated: updated, steps: ordered };
}

function isRuledLabel(id: string): boolean {
  const t = tagNameOf(id);
  return !!t && isRuledTagCategory(t.cat);
}

function splitByCard(chars: readonly Char[], m: Mention, stack: readonly string[]): boolean {
  let after = m.to, before = m.from - 1;
  while (chars[after]?.atom) after++;
  while (before >= 0 && chars[before]?.atom) before--;
  return after > m.to && after < chars.length && samePrefix(stackOf(chars[after]), stack, m.depth + 1) ||
    before < m.from - 1 && before >= 0 && samePrefix(stackOf(chars[before]), stack, m.depth + 1);
}

function unlabelled(chars: readonly Char[], depth: number): Char[] {
  return chars.map(function (c) {
    const t = c as TextChar;
    return { ch: t.ch, marks: withTagStack(t.marks, tagStack(t.marks).filter(function (_id, i) { return i !== depth; })) };
  });
}

export interface PastedTagRemoval {
  readonly cat: string;
  readonly name: string;
  readonly why: "long" | "split";
}

export function pastedTagRemovalNotice(removed: readonly PastedTagRemoval[]): string | null {
  const tags = new Map(removed.map(item => [registryKey(item.cat, item.name), item]));
  const [first] = tags.values();
  if (!first) return null;
  if (tags.size > 1) return tags.size + " tags were taken off the pasted words: their words were too long or split by a picture or card.";
  const label = TAG_CATEGORIES.find(c => c.id === first.cat)?.label ?? "";
  const mixed = removed.some(item => item.why !== first.why);
  return "The " + (label ? label + " " : "") + "tag " + first.name + " was taken off the pasted words: " +
    (mixed ? "they were too long or split by a picture or card." :
      first.why === "long" ? "they run past 80 characters." : "a picture or card splits them.");
}

function pastedMention(
  chars: readonly Char[], m: Mention, own: readonly Char[], registry: RegistryList, removed: PastedTagRemoval[]
): readonly Char[] | null {
  const stack = stackOf(chars[m.from]);
  const t = tagNameOf(stack[m.depth]) as TagName;
  const name = (registryEntry(registry, t.cat, t.name)?.name ?? t.name).trim();
  if (!name || foldedName(wordsOf(own, 0, own.length)) === foldedName(name)) return own;
  const long = Array.from(wordsOf(chars, m.from, m.to).trim()).length > NAME_MAX;
  if (long || splitByCard(chars, m, stack)) {
    removed.push({ cat: t.cat, name, why: long ? "long" : "split" });
    return unlabelled(own, m.depth);
  }
  const suffixes = own.map(function (c) { return stackOf(c).slice(m.depth + 1); });
  const written = nameOver(own, { from: 0, to: own.length, depth: m.depth }, [...stack.slice(0, m.depth), namedTagId(t.cat, name)],
    suffixes, name, caseless(name));
  return Array.isArray(written) ? written : null;
}

function pastedRange(
  chars: readonly Char[], within: Mention, registry: RegistryList, removed: PastedTagRemoval[]
): Char[] {
  const out: Char[] = [];
  let done = within.from;
  for (const m of mentionsOf(chars, isRuledLabel, within)) {
    const lost: PastedTagRemoval[] = [];
    // why: the labels inside are named first, and all of them stay as pasted when the outer name has no place for one
    const written = pastedMention(chars, m, pastedRange(chars, { ...m, depth: m.depth + 1 }, registry, lost), registry, lost);
    addChars(out, chars.slice(done, m.from));
    addChars(out, written ?? chars.slice(m.from, m.to));
    if (written) removed.push(...lost);
    done = m.to;
  }
  addChars(out, chars.slice(done, within.to));
  return out;
}

export function pastedTagWords(cell: readonly Run[], registry: RegistryList, removed: PastedTagRemoval[] = []): readonly Run[] {
  const chars = explode(cell);
  const out = pastedRange(chars, { from: 0, to: chars.length, depth: 0 }, registry, removed);
  return out.length === chars.length && out.every(function (c, i) { return c === chars[i]; }) ? cell : implode(out);
}

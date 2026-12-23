import * as Y from "yjs";
import type { StoredImageRef } from "../../../core/document/text-policy.ts";
import { isTagPlaceName, isTagSplitFrom, sameTagPlaceStem } from "../../../core/document/tags.ts";
import { OBJ, cleanMarks, cleanText, normalizeCell, orderedMarks, sameMarks, tagNameOf, tagStack, withTagStack } from "../../../core/text/runs.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import { decodeNativeValue, nativeFieldKey, nativeWellFormed } from "./values.ts";

export type NativeAttributes = Record<string, true>;

export function removedNativeCommentAnchors(comments: Y.Map<Y.Map<unknown>>): ReadonlySet<string> {
  const removed = new Set<string>(), active = new Set<string>();
  for (const [id, record] of comments) {
    if (!(record instanceof Y.Map)) continue;
    const anchor = decodeNativeValue(record.get(nativeFieldKey("anchorId")))?.value;
    const anchors = record.get("removed") === true ? removed : active;
    anchors.add(id);
    if (typeof anchor === "string") anchors.add(anchor);
  }
  for (const anchor of active) removed.delete(anchor);
  return removed;
}

export function hideRemovedNativeCommentMarks(runs: Run[], removed: ReadonlySet<string>): Run[] {
  if (!removed.size) return runs;
  let changed = false;
  for (const [index, run] of runs.entries()) {
    const anchors = run.marks.cmt;
    if (!anchors?.length) continue;
    const visible = anchors.filter(anchor => !removed.has(anchor));
    if (visible.length === anchors.length) continue;
    const marks = { ...run.marks, cmt: visible };
    runs[index] = { ...run, marks };
    changed = true;
  }
  return changed ? normalizeCell(runs) : runs;
}

export interface NativeDeltaItem {
  readonly insert: string | Readonly<Record<string, unknown>>;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly folded?: true;
  readonly beatStart?: string;
  readonly separator?: string;
  readonly separatorBeat?: string;
}

export const NATIVE_BROLL_GAP = "brollGap";

export interface NativePreparedRun {
  readonly insert: string | Readonly<Record<string, string>>;
  readonly length: number;
  readonly plain: NativeAttributes;
  readonly marks: Marks;
  readonly stack: readonly string[];
  readonly atom: boolean;
  readonly shared?: number;
}

export interface NativeLeft {
  readonly marks: Marks;
  readonly keys: readonly string[];
  readonly atom: boolean;
}

export interface NativeCellView {
  readonly runs: readonly Run[];
  readonly text: string;
  readonly length: number;
  readonly hidden: number;
  readonly unknown: number;
  readonly ends: readonly number[];
  readonly lefts: readonly NativeLeft[];
  readonly startSlot?: number;
  readonly foldedUnits?: readonly number[] | undefined;
}

export const PLAIN_MARKS = ["b", "i", "u", "s", "hl", "dir", "cue"] as const;
const APPLICATION = "\u001f";
const HIDDEN_CODES = new Map<number, boolean>();

export function nativeMarkName(key: string): string {
  const at = key.indexOf(APPLICATION);
  return at < 0 ? key : key.slice(0, at);
}

export function nativeBlockOf(insert: unknown): string | null {
  if (!insert || typeof insert !== "object") return null;
  const value = insert as Record<string, unknown>;
  if (typeof value.b === "string") return "b:" + value.b;
  return typeof value.h === "string" ? "h:" + value.h : null;
}

export function nativeItemLength(item: NativeDeltaItem): number {
  return typeof item.insert === "string" ? item.insert.length : 1;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  return JSON.stringify(value) ?? "undefined";
}

function atomFields(run: Run): string {
  if (!run.atom) return "";
  if (run.atom === "broll") return canonical(["broll", run.id, run.text]);
  if (run.atom === "who") return canonical(["who", run.name, run.text]);
  if (run.atom === "image") return canonical(["image", run.ref]);
  return canonical(["video", run.href, run.host]);
}

function hiddenAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff) { const next = text.charCodeAt(index + 1); return !(next >= 0xdc00 && next <= 0xdfff); }
  if (code >= 0xdc00 && code <= 0xdfff) { const previous = text.charCodeAt(index - 1); return !(previous >= 0xd800 && previous <= 0xdbff); }
  let hidden = HIDDEN_CODES.get(code);
  if (hidden === undefined) { const unit = text.charAt(index); hidden = cleanText(unit) !== unit; HIDDEN_CODES.set(code, hidden); }
  return hidden;
}

export function nativeTextAllowed(text: string): boolean {
  for (let index = 0; index < text.length; index++) if (hiddenAt(text, index)) return false;
  return true;
}

function plainOf(marks: Marks): NativeAttributes {
  const result: NativeAttributes = {};
  for (const key of PLAIN_MARKS) if (marks[key]) result[key] = true;
  for (const id of marks.cmt ?? []) result["c:" + id] = true;
  if (marks.href) result["l:" + marks.href] = true;
  return result;
}

function embedOf(run: Run): Readonly<Record<string, string>> | null {
  if (run.atom === "broll") return { k: run.id, label: run.text };
  if (run.atom === "who") return { w: run.name };
  if (run.atom === "image") return { img: JSON.stringify(run.ref) };
  if (run.atom === "video") return { video: run.href, host: run.host };
  return null;
}

function cleanAtom(run: Run): Run | null {
  try {
    const clean = normalizeCell([run]);
    const only = clean[0];
    if (clean.length !== 1 || !only?.atom || atomFields(only) !== atomFields(run) || !sameMarks(orderedMarks(run.marks), only.marks)) return null;
    return only;
  } catch { return null; }
}

function atomCarries(atom: Run, marks: Marks): boolean {
  return cleanAtom({ ...atom, marks } as Run) !== null;
}

// why: an atom stored with a mark its kind cannot carry stays visible with the marks it can, and the cell reports it,
// since a peer on other code may store one
function carriedAtom(atom: Run): Run | null {
  const marks = atom.marks, kept: Record<string, unknown> = {}, comments = (marks.cmt ?? []).filter(id => atomCarries(atom, { cmt: [id] }));
  for (const key of PLAIN_MARKS) if (marks[key] && atomCarries(atom, { [key]: true } as Marks)) kept[key] = true;
  if (comments.length) kept.cmt = comments;
  if (marks.href !== undefined && atomCarries(atom, { href: marks.href })) kept.href = marks.href;
  return cleanAtom({ ...atom, marks: orderedMarks(kept as Marks) } as Run);
}

function unshownKeys(attributes: Readonly<Record<string, unknown>>, atom: boolean): boolean {
  let links = 0;
  for (const key in attributes) {
    if (attributes[key] !== true) continue;
    if (key.startsWith("l:") && ++links > 1) return true;
    if (atom && (key === "dir" || key === "cue" || key.startsWith("t:"))) return true;
  }
  return false;
}

function keysWellFormed(marks: Marks): boolean {
  return [...tagStack(marks), ...marks.cmt ?? [], ...marks.href === undefined ? [] : [marks.href]].every(nativeWellFormed);
}

// why: a batch is checked whole before anything is written, so a later bad run cannot follow an earlier good one
export function prepareNativeRuns(runs: readonly Run[]): NativePreparedRun[] | null {
  const prepared: NativePreparedRun[] = [];
  for (const run of runs as readonly unknown[]) {
    if (!run || typeof run !== "object") return null;
    const value = run as Run;
    if (value.atom) {
      const clean = cleanAtom(value), embed = clean ? embedOf(clean) : null;
      if (!clean || !embed || !Object.values(embed).every(nativeWellFormed) || !keysWellFormed(clean.marks)) return null;
      prepared.push({ insert: embed, length: 1, plain: plainOf(clean.marks), marks: clean.marks, stack: [], atom: true });
      continue;
    }
    if (typeof value.text !== "string" || !value.marks || typeof value.marks !== "object") return null;
    if (!value.text) continue;
    const marks = orderedMarks(cleanMarks(value.marks, false)), stack = tagStack(marks);
    if (!nativeTextAllowed(value.text) || !sameMarks(marks, orderedMarks(value.marks))) return null;
    if (stack.some(id => !id || id.includes(APPLICATION)) || new Set(stack).size !== stack.length || !keysWellFormed(marks)) return null;
    prepared.push({ insert: value.text, length: value.text.length, plain: plainOf(marks), marks, stack, atom: false });
  }
  return prepared;
}

function clockOf(doc: Y.Doc): number {
  return Y.decodeStateVector(Y.encodeStateVector(doc)).get(doc.clientID) ?? 0;
}

// why: design decision 3: a fresh key per tag application, named by its writer and that writer's clock
function mintKey(doc: Y.Doc, id: string): string {
  return "t:" + id + APPLICATION + doc.clientID.toString(36) + "." + clockOf(doc).toString(36);
}

function chain(marks: Marks, depth: number): string {
  return JSON.stringify([marks.cue ?? false, marks.cmt ?? [], marks.dir ?? false, marks.href ?? "", tagStack(marks).slice(0, depth + 1)]);
}

export function nativeTagKey(doc: Y.Doc, id: string): string {
  return mintKey(doc, id);
}

// why: an application continues only where the cell's HTML keeps that tag element open, so nesting round-trips;
// applications that start together are written innermost first, as one writer's later application reads as the outer
export function writeNativeRuns(doc: Y.Doc, text: Y.Text, index: number, runs: readonly NativePreparedRun[], left: NativeLeft | null): number {
  let at = index, beside = left;
  for (const run of runs) {
    const keys: string[] = [], continued = beside && !beside.atom && !run.atom ? beside : null, shared = run.shared ?? run.stack.length;
    while (continued && keys.length < shared && keys.length < continued.keys.length && chain(continued.marks, keys.length) === chain(run.marks, keys.length)) {
      keys.push(continued.keys[keys.length] as string);
    }
    const fresh = run.stack.slice(keys.length), minted: string[] = [], attributes: Record<string, true> = { ...run.plain };
    for (const key of keys) attributes[key] = true;
    const innermost = fresh.at(-1);
    if (innermost !== undefined) { const key = mintKey(doc, innermost); minted.unshift(key); attributes[key] = true; }
    if (typeof run.insert === "string") text.insert(at, run.insert, attributes);
    else text.insertEmbed(at, run.insert, attributes);
    for (let depth = fresh.length - 2; depth >= 0; depth--) {
      const key = mintKey(doc, fresh[depth] as string);
      minted.unshift(key);
      text.format(at, run.length, { [key]: true });
    }
    keys.push(...minted);
    at += run.length;
    beside = { marks: run.marks, keys: keys.slice(0, shared), atom: run.atom };
  }
  return at;
}

function applicationSuffix(key: string): string {
  return key.slice(key.indexOf(APPLICATION));
}

function suffixShared(items: readonly NativeDeltaItem[], from: string, to: string): boolean {
  const suffixes = [applicationSuffix(from), applicationSuffix(to)];
  return items.some(({ attributes = {} }) => attributes[from] === true && Object.keys(attributes).some(key =>
    key !== from && key !== to && key.startsWith("t:") && suffixes.some(suffix => key.endsWith(suffix))));
}

// why: text joined after other text continues its tags as writeNativeRuns continues a typed run's, so a tag running
// across the seam is one application; one that another label shares a writer and clock with keeps its own key
export function nativeJoinedKeys(upper: readonly NativeDeltaItem[], lower: readonly NativeDeltaItem[]): ReadonlyMap<string, string> {
  const joined = new Map<string, string>(), above = nativeCellView(upper), below = nativeCellView(lower);
  const left = above.lefts.at(-1), right = below.lefts[0];
  const stored = upper.reduce((total, item) => total + nativeItemLength(item), 0);
  if (!left || !right || left.atom || right.atom || above.ends.at(-1) !== stored || below.ends[0] !== 1) return joined;
  const depth = Math.min(left.keys.length, right.keys.length);
  if (left.keys.length !== tagStack(left.marks).length || right.keys.length !== tagStack(right.marks).length) return joined;
  for (let at = 0; at < depth && chain(left.marks, at) === chain(right.marks, at); at++) {
    const from = right.keys[at] as string, to = left.keys[at] as string;
    if (from === to) continue;
    if (suffixShared(lower, from, to)) break;
    joined.set(from, to);
  }
  return joined;
}

interface Stretch { start: number; end: number }

function applicationOrder(key: string): [number, number] {
  const suffix = key.slice(key.indexOf(APPLICATION) + 1), [client, clock] = suffix.split(".");
  const parsed = [parseInt(client ?? "", 36), parseInt(clock ?? "", 36)] as const;
  return [Number.isFinite(parsed[0]) ? parsed[0] : Infinity, Number.isFinite(parsed[1]) ? parsed[1] : Infinity];
}

// why: Undo can put back the label a place had before it got its own item, while a peer's new label stays on it
function hidesMark(key: string, other: string): boolean {
  const at = key.indexOf(APPLICATION), suffix = key.slice(at);
  if (key === other || at < 0 || !other.endsWith(suffix)) return false;
  const tag = tagNameOf(key.slice(2, at)), old = tagNameOf(other.slice(2, -suffix.length));
  if (!tag || !old || tag.cat !== old.cat || !isTagPlaceName(tag.name) || !sameTagPlaceStem(tag.name, old.name)) return false;
  if (isTagSplitFrom(tag.name, old.name) || isTagSplitFrom(old.name, tag.name)) return isTagSplitFrom(tag.name, old.name);
  return !isTagPlaceName(old.name) || key < other;
}

// why: a label that another one hides is cleared with it, or removing the shown label would bring the old one back
export function nativeMarkKeys(keys: ReadonlySet<string>, shown: (name: string) => boolean): string[] {
  const all = [...keys], found = all.filter(key => shown(nativeMarkName(key)));
  return all.filter(key => found.includes(key) || found.some(other => hidesMark(other, key))).sort();
}

// why: an outer application starts first or ends last; on the same letters one writer's later application is outer,
// and different writers' follow client id, since a writer's clock says nothing about another writer's
function orderKeys(stretches: ReadonlyMap<string, Stretch>): string[] {
  const present = [...stretches.keys()];
  if (present.length === 1) return present;
  const sorted = [...stretches].filter(([key]) => !present.some(other => hidesMark(other, key))).sort(([leftKey, left], [rightKey, right]) => {
    const [leftClient, leftClock] = applicationOrder(leftKey), [rightClient, rightClock] = applicationOrder(rightKey);
    return left.start - right.start || right.end - left.end || leftClient - rightClient || rightClock - leftClock || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0);
  });
  const kept: Stretch[] = [], keys: string[] = [];
  for (const [key, stretch] of sorted) {
    // why: design appendix I: of two crossing applications the second shows only on its letters outside the first
    if (kept.some(outer => stretch.end > outer.end)) continue;
    // why: Undo can restore another spelling of one application while a peer's rename remains on those letters.
    const suffix = key.indexOf(APPLICATION);
    if (suffix >= 0 && keys.some(previous => previous.endsWith(key.slice(suffix)) && previous.toLowerCase() === key.toLowerCase())) continue;
    kept.push(stretch);
    keys.push(key);
  }
  return keys;
}

function marksOf(attributes: Readonly<Record<string, unknown>> | undefined, keys: readonly string[], atom: boolean): Marks {
  const marks: Record<string, unknown> = {}, comments: string[] = [], links: string[] = [];
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (value !== true) continue;
    if (key.startsWith("c:")) comments.push(key.slice(2));
    else if (key.startsWith("l:")) links.push(key.slice(2));
    else if ((PLAIN_MARKS as readonly string[]).includes(key) && !(atom && (key === "dir" || key === "cue"))) marks[key] = true;
  }
  if (comments.length) marks.cmt = [...new Set(comments)].sort();
  if (links.length) marks.href = links.sort()[0];
  const tags = atom ? [] : [...new Set(keys.map(key => nativeMarkName(key).slice(2)))];
  return orderedMarks(withTagStack(marks as Marks, tags));
}

function atomOf(value: Readonly<Record<string, unknown>>, marks: Marks): Run | null {
  if (typeof value.k === "string" && typeof value.label === "string") return { atom: "broll", id: value.k, text: value.label, marks };
  if (typeof value.w === "string") return { atom: "who", name: value.w, text: "@" + value.w, marks };
  if (typeof value.img === "string") {
    try {
      const ref = JSON.parse(value.img) as unknown;
      return ref && typeof ref === "object" && !Array.isArray(ref) ? { atom: "image", ref: ref as StoredImageRef, text: "", marks } : null;
    } catch { return null; }
  }
  if (typeof value.video === "string" && typeof value.host === "string") return { atom: "video", href: value.video, host: value.host, text: "", marks };
  return null;
}

interface ItemView {
  readonly run: Run | null;
  readonly keys: readonly string[];
  readonly start: number;
  readonly shownCount: number;
  readonly shown: readonly number[] | null;
  readonly unknown: boolean;
  readonly unshown: boolean;
  readonly folded?: true;
}

const NO_KEYS: readonly string[] = Object.freeze([]);
const NO_STRETCHES: ReadonlyMap<string, Stretch> = new Map();


// why: an application is judged by its whole extent in the cell, so plain letters typed inside it do not change
// how it nests or crosses another
function tagStretches(items: readonly NativeDeltaItem[]): ReadonlyMap<string, Stretch>[] {
  const extents = new Map<string, Stretch>(), present: (string[] | null)[] = [];
  let offset = 0;
  for (const item of items) {
    const length = nativeItemLength(item), attributes = item.attributes ?? {};
    let keys: string[] | null = null;
    for (const key in attributes) {
      if (attributes[key] !== true || !key.startsWith("t:")) continue;
      const extent = extents.get(key);
      if (extent) extent.end = offset + length; else extents.set(key, { start: offset, end: offset + length });
      (keys ??= []).push(key);
    }
    present.push(keys);
    offset += length;
  }
  return present.map(keys => keys ? new Map(keys.map(key => [key, extents.get(key) as Stretch])) : NO_STRETCHES);
}

// why: rendering needs only the kept text; the per-unit positions are built for command lookup alone
function itemViews(items: readonly NativeDeltaItem[], positions: boolean): ItemView[] {
  const perItem = tagStretches(items);
  let offset = 0;
  return items.map((item, index) => {
    const stretches = perItem[index] ?? NO_STRETCHES, keys = stretches.size ? orderKeys(stretches) : NO_KEYS, start = offset;
    offset += nativeItemLength(item);
    if (item.folded) return { run: null, keys: NO_KEYS, start, shownCount: 0, shown: null, unknown: false, unshown: false, folded: true };
    if (typeof item.insert === "string") {
      const value = item.insert;
      let kept = value, shown: number[] | null = null;
      if (cleanText(value) !== value) {
        kept = "";
        shown = [];
        for (let at = 0; at < value.length; at++) if (!hiddenAt(value, at)) { shown.push(at); kept += value.charAt(at); }
      } else if (positions) shown = Array.from({ length: value.length }, (_, at) => at);
      const unshown = !!item.attributes && unshownKeys(item.attributes, false);
      return { run: kept ? { text: kept, marks: marksOf(item.attributes, keys, false) } : null, keys, start, shownCount: kept.length, shown: positions ? shown : null, unknown: false, unshown };
    }
    const atom = atomOf(item.insert, marksOf(item.attributes, NO_KEYS, true));
    let clean = atom ? cleanAtom(atom) : null, unshown = !!atom && !!item.attributes && unshownKeys(item.attributes, true);
    if (atom && !clean) { clean = carriedAtom(atom); unshown ||= !!clean; }
    return { run: clean, keys: NO_KEYS, start, shownCount: clean ? 1 : 0, shown: positions ? clean ? [0] : [] : null, unknown: !atom, unshown };
  });
}

function merged(views: readonly ItemView[]): Run[] {
  const runs: Run[] = [];
  for (const view of views) {
    const run = view.run, last = runs.at(-1);
    if (!run) continue;
    if (last && !last.atom && !run.atom && sameMarks(last.marks, run.marks)) runs[runs.length - 1] = { text: last.text + run.text, marks: last.marks };
    else runs.push(run);
  }
  return normalizeCell(runs);
}

export function nativeRunsOf(items: readonly NativeDeltaItem[], visitWidth?: (index: number, width: number) => void): Run[] {
  const views = itemViews(items, false);
  if (visitWidth) views.forEach(({ shownCount }, index) => visitWidth(index, shownCount));
  return merged(views);
}

export function nativeCellView(items: readonly NativeDeltaItem[]): NativeCellView {
  const views = itemViews(items, true), ends: number[] = [], lefts: NativeLeft[] = [];
  let text = "", hidden = 0, unknown = 0;
  let foldedUnits: number[] | undefined, startSlot = 0;
  for (const [index, view] of views.entries()) {
    const stored = items[index], length = stored ? nativeItemLength(stored) : 0;
    hidden += length - view.shownCount;
    if (view.unknown) unknown++;
    if (view.folded) {
      if (view.start === startSlot && (stored?.beatStart || stored?.separator)) startSlot += length;
      for (let at = 0; at < length; at++) (foldedUnits ??= []).push(view.start + at);
    }
    if (!view.run) continue;
    const left: NativeLeft = { marks: view.run.marks, keys: view.keys, atom: !!view.run.atom };
    for (const at of view.shown ?? []) { ends.push(view.start + at + 1); lefts.push(left); }
    text += view.run.atom ? OBJ : view.run.text;
  }
  return { ...(startSlot && { startSlot }), runs: merged(views), text, length: ends.length, hidden, unknown, ends, lefts, foldedUnits };
}

export function nativeStoredOffset(view: NativeCellView, shown: number): number {
  return shown > 0 ? view.ends[shown - 1] ?? 0 : view.startSlot ?? 0;
}

function shownUpTo(view: NativeCellView, stored: number): number {
  let low = 0, high = view.ends.length;
  while (low < high) { const middle = (low + high) >> 1; if ((view.ends[middle] ?? 0) <= stored) low = middle + 1; else high = middle; }
  return low;
}

export function nativeLeftAt(view: NativeCellView, stored: number): NativeLeft | null {
  const low = shownUpTo(view, stored);
  return low > 0 ? view.lefts[low - 1] ?? null : null;
}

// why: the shown offsets of a stored range, or null when a unit the reader hides lies inside it or beside either end
export function nativeShownSpan(view: NativeCellView, from: number, until: number): readonly [number, number] | null {
  const first = shownUpTo(view, from), last = shownUpTo(view, until);
  if (last - first !== until - from) return null;
  if (from > 0 && view.ends[first - 1] !== from) return null;
  if (until < view.length + view.hidden && view.ends[last] !== until + 1) return null;
  return [first, last];
}

export function nativeUnitCounts(items: readonly NativeDeltaItem[]): { readonly hidden: number; readonly unknown: number; readonly unshown: number } {
  let hidden = 0, unknown = 0, unshown = 0;
  itemViews(items, false).forEach((view, index) => {
    const item = items[index];
    if (view.unknown) unknown++;
    if (view.unshown) unshown++;
    if (!view.folded) hidden += (item ? nativeItemLength(item) : 0) - view.shownCount;
  });
  return { hidden, unknown, unshown };
}

function shownLength(value: string): number {
  if (cleanText(value) === value) return value.length;
  let count = 0;
  for (let at = 0; at < value.length; at++) if (!hiddenAt(value, at)) count++;
  return count;
}

export interface NativeRangeUnits {
  readonly eligible: number;
  readonly lacking: number;
  readonly keys: ReadonlySet<string>;
  readonly shownKeys: ReadonlySet<string>;
  readonly stretches: readonly (readonly [number, number])[];
}

// why: what a formatting command sees in its range: the units the reader shows, the keys on them and on hidden units,
// and the stretches whose units can carry the mark it would set (all text, and atoms whose kind keeps that mark)
export function nativeRangeUnits(items: readonly NativeDeltaItem[], from: number, to: number, key: string | null, carry: Marks): NativeRangeUnits {
  const keys = new Set<string>(), shownKeys = new Set<string>(), stretches: [number, number][] = [];
  let offset = 0, eligible = 0, lacking = 0;
  for (const item of items) {
    const length = nativeItemLength(item), start = Math.max(from, offset), end = Math.min(to, offset + length);
    offset += length;
    if (end <= start) continue;
    const attributes = item.attributes ?? {};
    const read = typeof item.insert === "string" ? null : atomOf(item.insert, {});
    const shown = typeof item.insert === "string" ? shownLength(item.insert.slice(start - (offset - length), end - (offset - length))) : read && cleanAtom(read) ? 1 : 0;
    const carries = typeof item.insert === "string" || (!!read && !!shown && atomCarries(read, carry));
    for (const name in attributes) {
      if (attributes[name] !== true) continue;
      keys.add(name);
      if (shown) shownKeys.add(name);
    }
    if (!carries) continue;
    const last = stretches.at(-1);
    if (last && last[1] === start) last[1] = end; else stretches.push([start, end]);
    eligible += shown;
    if (shown && key !== null && attributes[key] !== true) lacking += shown;
  }
  return { eligible, lacking, keys, shownKeys, stretches };
}

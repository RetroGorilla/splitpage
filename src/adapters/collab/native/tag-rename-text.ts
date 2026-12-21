import type * as Y from "yjs";
import { cappedName } from "../../../core/document/text-policy.ts";
import { isRuledTagCategory, normalizeTagName, sameTagPlaceStem, tagPlaceName } from "../../../core/document/tags.ts";
import type { TagRenameOccurrence } from "../../../application/commands/tag-rewrites.ts";
import { editedOccurrence, keepEditedOccurrence, renameTagCascade } from "../../../core/production/tag-rename.ts";
import type { TagRenameBlock, TagRenameStep } from "../../../core/production/tag-rename.ts";
import type { RegistryList } from "../../../core/production/tags.ts";
import { cuesInCell } from "../../../core/text/cues.ts";
import { explode, implode } from "../../../core/text/edits.ts";
import type { Char } from "../../../core/text/edits.ts";
import { namedTagId, projection, sameMarks, tagIds, tagNameOf, tagStack, withTagStack } from "../../../core/text/runs.ts";
import type { Marks, Run } from "../../../core/text/runs.ts";
import {
  nativeCellView, nativeItemLength, nativeKeyApplication, nativeLeftAt, nativeMarkKeys, nativeMarkName, nativeRangeUnits, nativeTagKey, prepareNativeRuns,
  writeNativeRuns
} from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeJoinOf, retainNativeSeparator, tagNativeSeparator, writeNativeSeparator } from "./join-separators.ts";
import type { NativeJoinValue } from "./join-separators.ts";
import { nativeBeatCells } from "./text-commands.ts";

export interface NativeTagRenameText {
  readonly writes: readonly (() => void)[];
  readonly rows: readonly string[];
  readonly updated: number;
  readonly steps: readonly TagRenameStep[];
}

interface Place {
  readonly text: Y.Text;
  readonly start: number;
  readonly items: readonly NativeDeltaItem[];
  readonly view: NativeCellView;
  readonly offset: number;
}

interface Gap {
  readonly start: number;
  readonly end: number;
  readonly record: Y.Map<unknown>;
  readonly join: NativeJoinValue;
}

interface Field {
  readonly places: readonly Place[];
  readonly gaps: readonly Gap[];
  readonly runs: readonly Run[];
  readonly row: string;
  readonly visual: boolean;
}

interface Span { readonly from: number; readonly to: number }

interface Planned {
  readonly text: Y.Text;
  readonly at: number;
  readonly write: () => void;
}

type Refusal = "range" | "text";

function heldTags(runs: readonly Run[]): boolean {
  return runs.some(run => !run.atom && tagStack(run.marks).some(id => isRuledTagCategory(tagNameOf(id)?.cat)));
}

function rowField(script: NativeEditingScript, row: string, visual: boolean, ruledOnly = true): Field | null {
  const shown = script.reader.row(row);
  if (!shown) return null;
  // why: the reader orders nested labels over the whole row. A split can leave them tied on one piece alone.
  const runs = visual ? shown.visual : shown.narration;
  if (ruledOnly && !heldTags(runs)) return null;
  const places: Place[] = [], gaps: Gap[] = [];
  const seams = new Map(script.reader.projectedSeams(row, visual).map(seam => [seam.member, seam]));
  let offset = 0;
  for (const member of shown.members) {
    const seam = seams.get(member);
    if (seam) offset = seam.end;
    const record = seam && seam.end > seam.start && "beats" in script.roots ? script.roots.beats.get(member) : undefined, join = nativeJoinOf(record);
    if (seam && record && join) gaps.push({ start: seam.start, end: seam.end, record, join });
    for (const cell of nativeBeatCells(script, member, visual)) {
      const view = nativeCellView(cell.items);
      places.push({ text: cell.text, start: cell.start, items: cell.items, view, offset });
      offset += view.length;
    }
  }
  return { places, gaps, runs, row, visual };
}

function currentOccurrence(script: NativeEditingScript, field: Field, cat: string, name: string, occurrence: TagRenameOccurrence): boolean {
  const row = script.reader.row(field.row);
  if (!row) return false;
  if (occurrence.original === undefined) return row.members.length === 1;
  if (row[occurrence.field] !== occurrence.original) return false;
  if (row.members.length === 1 && isRuledTagCategory(cat)) return true;
  const found = editedOccurrence(field.runs, cat, name, occurrence.ordinal, occurrence.before);
  return !!found && projection(field.runs).slice(found.from, found.to) === projection(occurrence.before);
}

function occurring(field: Field, occurrence: TagRenameOccurrence): boolean {
  return field.row === occurrence.rowId && field.visual === (occurrence.field === "visualText");
}

function sameChar(a: Char | undefined, b: Char | undefined): boolean {
  if (!a || !b) return false;
  if (a.atom || b.atom) return !!a.atom && !!b.atom && JSON.stringify(a.atom) === JSON.stringify(b.atom);
  return a.ch === b.ch && sameMarks(a.marks, b.marks);
}

function regionsOf(chars: readonly Char[], moved: (marks: Marks) => boolean): Span[] {
  const out: Span[] = [];
  const inside = (c: Char | undefined) => !!c && !c.atom && moved(c.marks);
  for (let at = 0; at < chars.length; at++) {
    if (!inside(chars[at])) continue;
    let end = at + 1;
    while (inside(chars[end])) end++;
    out.push({ from: at, to: end });
    at = end - 1;
  }
  return out;
}

function pairedRegions(before: readonly Char[], after: readonly Char[], moved: (marks: Marks) => boolean): [Span, Span][] | null {
  const a = regionsOf(before, moved), b = regionsOf(after, moved);
  if (a.length !== b.length) return null;
  let left = 0, right = 0;
  for (let index = 0; index <= a.length; index++) {
    const leftEnd = a[index]?.from ?? before.length, rightEnd = b[index]?.from ?? after.length;
    if (leftEnd - left !== rightEnd - right) return null;
    for (let k = 0; k < leftEnd - left; k++) if (!sameChar(before[left + k], after[right + k])) return null;
    left = a[index]?.to ?? left;
    right = b[index]?.to ?? right;
  }
  return a.map((span, index) => [span, b[index] as Span]);
}

function placed(place: Place, span: Span): { from: number; until: number } | null {
  if (span.from < place.offset) return null;
  const first = span.from - place.offset, last = span.to - place.offset;
  const from = (place.view.ends[first] ?? 0) - 1, until = place.view.ends[last - 1] ?? 0;
  return until - from === last - first ? { from: place.start + from, until: place.start + until } : null;
}

function stretches(count: number, holds: (k: number) => boolean): Span[] {
  const out: Span[] = [];
  for (let k = 0; k < count; k++) {
    if (!holds(k)) continue;
    const last = out[out.length - 1];
    if (last && last.to === k) out[out.length - 1] = { from: last.from, to: k + 1 };
    else out.push({ from: k, to: k + 1 });
  }
  return out;
}

interface KeyExtent { start: number; end: number; readonly parts: Span[] }

function keyExtents(items: readonly NativeDeltaItem[]): Map<string, KeyExtent> {
  const out = new Map<string, KeyExtent>();
  let offset = 0;
  for (const item of items) {
    const length = nativeItemLength(item);
    for (const [key, value] of Object.entries(item.attributes ?? {})) {
      if (value !== true || !key.startsWith("t:")) continue;
      const known = out.get(key), last = known?.parts.at(-1);
      if (!known) out.set(key, { start: offset, end: offset + length, parts: [{ from: offset, to: offset + length }] });
      else {
        known.end = offset + length;
        if (last && last.to === offset) known.parts[known.parts.length - 1] = { from: last.from, to: offset + length };
        else known.parts.push({ from: offset, to: offset + length });
      }
    }
    offset += length;
  }
  return out;
}

interface Keying { readonly depth: number; readonly id: string; readonly parts: readonly Span[]; readonly old: string | null }

function relabel(mint: (id: string) => string, place: Place, from: number, before: readonly Char[], after: readonly Char[]): () => void {
  const stackOf = (c: Char | undefined) => !c || c.atom ? [] : tagStack(c.marks);
  const stacks = before.map((c, k) => [stackOf(c), stackOf(after[k])] as const);
  const dropped = new Set<string>(), added = new Map<string, number>();
  for (const [old, next] of stacks) {
    for (const id of old) if (!next.includes(id)) dropped.add(id);
    next.forEach((id, depth) => { if (!old.includes(id)) added.set(id, Math.max(depth, added.get(id) ?? 0)); });
  }
  const local = from - place.start, extents = keyExtents(place.items);
  const spellings = new Map([...added.keys()].map(id => [id.toLowerCase(), id]));
  const sameApplications = stacks.every(([old, next]) => old.length === next.length &&
    old.every((id, k) => (spellings.get(id.toLowerCase()) ?? id) === next[k]));
  if (sameApplications) {
    // why: a spelling change keeps the application's order. Reapplying its neighbours could resurrect a peer's old label.
    return () => {
      for (const [key, extent] of extents) {
        const mark = nativeMarkName(key), name = spellings.get(mark.slice(2).toLowerCase());
        if (!name || mark === "t:" + name) continue;
        for (const part of extent.parts) {
          const start = Math.max(local, part.from), end = Math.min(local + stacks.length, part.to);
          if (start < end) place.text.format(place.start + start, end - start, { [key]: null, ["t:" + name + key.slice(mark.length)]: true });
        }
      }
    };
  }
  const keyings: Keying[] = [], rekeyed = new Set<string>();
  for (const [id, depth] of added) {
    const parts = stretches(stacks.length, k => stacks[k]?.[1].includes(id) === true && !stacks[k]?.[0].includes(id));
    const start = local + (parts[0]?.from ?? 0), end = local + (parts.at(-1)?.to ?? 0);
    keyings.push({ depth, id, parts, old: null });
    for (const [key, extent] of extents) {
      const other = nativeMarkName(key).slice(2), at = extent.start - local;
      if (extent.start !== start || extent.end !== end || rekeyed.has(key) || dropped.has(other) || added.has(other)) continue;
      rekeyed.add(key);
      keyings.push({ depth: stacks[at]?.[1].indexOf(other) ?? -1, id: other, parts: extent.parts.map(p => ({ from: p.from - local, to: p.to - local })), old: key });
    }
  }
  return () => {
    for (const id of dropped) for (const s of stretches(stacks.length, k => stacks[k]?.[0].includes(id) === true && !stacks[k]?.[1].includes(id))) {
      const keys = nativeMarkKeys(nativeRangeUnits(place.items, local + s.from, local + s.to, null, {}).keys, name => name === "t:" + id);
      if (keys.length) place.text.format(from + s.from, s.to - s.from, Object.fromEntries(keys.map(key => [key, null])));
    }
    // why: on the same letters a later application reads as the outer, so every label on exactly the new label's
    // letters is keyed again, innermost first, rather than leaving the order to whose key is older
    for (const keying of [...keyings].sort((x, y) => y.depth - x.depth)) {
      const key = mint(keying.id), set: Record<string, true | null> = { [key]: true };
      if (keying.old) set[keying.old] = null;
      for (const s of keying.parts) place.text.format(from + s.from, s.to - s.from, set);
    }
  };
}

function relettered(a: Char, b: Char | undefined): boolean {
  return !a.atom && !!b && !b.atom && a.ch === b.ch && sameMarks(withTagStack(a.marks, []), withTagStack(b.marks, []));
}

// why: a label across a join's separator keeps it: relabelled letters share one application noted on the separator,
// and rewritten words replace it, as the words inside the label are replaced
function planRegion(doc: Y.Doc, field: Field, old: Span, was: readonly Char[], now: readonly Char[], out: Planned[],
  after: (() => void)[]): Refusal | null {
  if (was.length === now.length && was.every((c, k) => sameChar(c, now[k]))) return null;
  const labelsOnly = was.length === now.length && was.every((c, k) => relettered(c, now[k]));
  const minted = new Map<string, string>(), mint = (id: string) => {
    const key = minted.get(id) ?? nativeTagKey(doc, id);
    minted.set(id, key);
    return key;
  };
  let cursor = old.from;
  for (const place of field.places) {
    const to = Math.min(old.to, place.offset + place.view.length);
    if (to <= cursor) continue;
    if (cursor < place.offset) {
      const gap = field.gaps.find(({ start, end }) => start === cursor && end === place.offset);
      if (!gap) return "range";
      after.push(labelsOnly
        ? () => { for (const key of minted.values()) tagNativeSeparator(gap.record, gap.join, field.visual, nativeKeyApplication(key)); }
        : () => writeNativeSeparator(gap.record, gap.join, field.visual, ""));
      cursor = place.offset;
    }
    const at = placed(place, { from: cursor, to });
    if (!at) return "range";
    const { from, until } = at;
    if (labelsOnly) {
      const first = cursor - old.from, end = to - old.from;
      out.push({ text: place.text, at: from, write: relabel(mint, place, from, was.slice(first, end), now.slice(first, end)) });
    } else if (cursor === old.from) {
      const runs = prepareNativeRuns(implode(now));
      if (!runs) return "text";
      const left = nativeLeftAt(place.view, from - place.start);
      out.push({ text: place.text, at: from, write: () => {
        const end = writeNativeRuns(doc, place.text, from, runs, left);
        place.text.delete(end, until - from);
      } });
    } else {
      out.push({ text: place.text, at: from, write: () => place.text.delete(from, until - from) });
    }
    cursor = to;
    if (cursor === old.to) return null;
  }
  return "range";
}

function planField(doc: Y.Doc, field: Field, cell: readonly Run[], moved: (marks: Marks) => boolean, out: Planned[],
  then: (() => void)[]): Refusal | null {
  const before = explode(field.runs), after = explode(cell);
  const pairs = pairedRegions(before, after, moved);
  if (!pairs) return "range";
  for (const [old, next] of pairs) {
    const refused = planRegion(doc, field, old, before.slice(old.from, old.to), after.slice(next.from, next.to), out, then);
    if (refused) return refused;
  }
  return null;
}

function ordered(planned: readonly Planned[]): readonly (() => void)[] {
  const order = new Map<Y.Text, Planned[]>();
  for (const plan of planned) order.set(plan.text, [...order.get(plan.text) ?? [], plan]);
  return [...order.values()].flatMap(list => list.sort((a, b) => b.at - a.at).map(plan => plan.write));
}

export function planStandaloneTagText(script: NativeEditingScript, changes: readonly { row: string; visual: boolean; runs: readonly Run[] }[]) {
  const planned: Planned[] = [], then: (() => void)[] = [];
  for (const change of changes) {
    const field = rowField(script, change.row, change.visual, false);
    if (!field) return "range";
    const refusal = planField(script.doc, field, change.runs, marks => !!marks.cue || tagStack(marks).length > 0, planned, then);
    if (refusal) return refusal;
  }
  return [...ordered(planned), ...then];
}

function addsLabels(occurrence: TagRenameOccurrence): boolean {
  const held = new Set(tagIds(occurrence.before));
  return tagIds(occurrence.edited).some(id => !held.has(id));
}

export function planNativeTagRenameText(script: NativeEditingScript, registry: RegistryList, cat: string, oldName: string, name: string,
  occurrence?: TagRenameOccurrence): NativeTagRenameText | { readonly blocked: TagRenameBlock } | Refusal {
  if (occurrence && addsLabels(occurrence)) return "text";
  const fields: Field[] = [];
  for (const row of script.reader.rows()) {
    for (const visual of [true, false]) {
      const field = rowField(script, row.id, visual);
      if (field) fields.push(field);
    }
  }
  const index = occurrence ? fields.findIndex(field => occurring(field, occurrence)) : -1;
  const target = fields[index];
  if (occurrence && (!target || !currentOccurrence(script, target, cat, oldName, occurrence))) return "range";
  const done = renameTagCascade(fields.map(field => field.runs), registry, cat, oldName, name);
  if ("blocked" in done) return done;
  const cells = [...done.cells];
  if (occurrence) {
    const kept = keepEditedOccurrence(cells[index] as readonly Run[], cat, name, occurrence.ordinal, occurrence.before, occurrence.edited);
    if ("blocked" in kept) return { blocked: { why: "inner", label: kept.blocked, other: { cat, name: oldName.trim() }, to: name } };
    cells[index] = kept.cell;
  }
  const steps = [{ cat, from: oldName, to: name }, ...done.steps];
  const moved = (id: string) => {
    const tag = tagNameOf(id), at = tag ? normalizeTagName(tag.name) : null;
    return !!tag && steps.some(step => step.cat === tag.cat && (at === normalizeTagName(step.from) || at === normalizeTagName(step.to)));
  };
  const planned: Planned[] = [], then: (() => void)[] = [], rows = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const cell = cells[index] as readonly Run[];
    if (cell === field.runs) continue;
    const count = planned.length;
    const refused = planField(script.doc, field, cell, marks => tagStack(marks).some(moved), planned, then);
    if (refused) return refused;
    if (planned.length > count) rows.add(field.row);
  }
  return { writes: [...ordered(planned), ...then], rows: [...rows], updated: done.updated, steps: done.steps };
}

function mentionSpans(runs: readonly Run[], cat: string, name: string): Span[] {
  const out: { from: number; to: number }[] = [], wanted = normalizeTagName(name);
  let active: { readonly id: string; readonly span: { from: number; to: number } }[] = [];
  for (const [at, char] of explode(runs).entries()) {
    const ids = char.atom ? [] : tagStack(char.marks);
    let shared = 0;
    while (shared < ids.length && active[shared]?.id === ids[shared]) shared++;
    active = active.slice(0, shared);
    for (const id of ids.slice(shared)) {
      const span = { from: at, to: at }, tag = tagNameOf(id);
      active.push({ id, span });
      if (tag?.cat === cat && normalizeTagName(tag.name) === wanted) out.push(span);
    }
    for (const { span } of active) span.to = at + 1;
  }
  return out;
}

export interface NativeTagPlace {
  readonly cat: string;
  readonly name: string;
  readonly rowId: string;
  readonly visual: boolean;
  readonly ordinal: number;
}

function placeKeyName(target: NativeTagPlace, application: string, taken: (name: string) => boolean): string {
  for (let turn = 0; ; turn++) {
    const name = tagPlaceName(target.cat, target.name, JSON.stringify([application, target.rowId, target.visual, turn]), target.name);
    if (!taken(name)) return name;
  }
}

// why: two copies of a saved file give one label different applications, so there its position in the cell names it
function savedApplication(runs: readonly Run[], cat: string, name: string, at: Span): string {
  const alike = [...new Set(tagIds(runs))].flatMap(id => {
    const tag = tagNameOf(id);
    return tag?.cat === cat && sameTagPlaceStem(tag.name, name) ? mentionSpans(runs, cat, tag.name) : [];
  });
  return normalizeTagName(name) + " " + String(alike.filter(span => span.from < at.from).length);
}

export function countNativeTagPlaces(script: NativeEditingScript, cat: string, name: string): number {
  const wanted = normalizeTagName(name);
  const cues = (runs: readonly Run[]) => cat === "sound" ? cuesInCell(runs).filter(cue => normalizeTagName(cappedName(cue.name, 80)) === wanted).length : 0;
  return script.reader.rows().reduce((sum, row) => sum + [row.visual, row.narration]
    .reduce((found, runs) => found + mentionSpans(runs, cat, name).length + cues(runs), 0), 0);
}

export function planNativeTagPlace(script: NativeEditingScript, target: NativeTagPlace, taken: (name: string) => boolean):
  { readonly name: string; readonly rekey: readonly (() => void)[]; readonly clear: readonly (() => void)[] } | Refusal {
  const { cat, name, rowId, visual, ordinal } = target;
  const field = rowField(script, rowId, visual, false), span = field && mentionSpans(field.runs, cat, name)[ordinal];
  if (!field || !span) return "range";
  const pieces: { readonly place: Place; readonly key: string; readonly mark: string; readonly from: number; readonly length: number }[] = [];
  const wanted = (mark: string) => {
    const tag = tagNameOf(mark.slice(2));
    return tag?.cat === cat && normalizeTagName(tag.name) === normalizeTagName(name);
  };
  for (const place of field.places) {
    const from = Math.max(span.from, place.offset), to = Math.min(span.to, place.offset + place.view.length);
    if (from >= to) continue;
    const at = placed(place, { from, to });
    if (!at) return "range";
    const held = new Set(nativeMarkKeys(nativeRangeUnits(place.items, at.from - place.start, at.until - place.start, null, {}).keys, wanted));
    for (const [key, extent] of keyExtents(place.items)) {
      if (!held.has(key)) continue;
      const mark = nativeMarkName(key);
      for (const part of extent.parts) {
        const start = Math.max(at.from, place.start + part.from), end = Math.min(at.until, place.start + part.to);
        if (start < end) pieces.push({ place, key, mark, from: start, length: end - start });
      }
    }
  }
  // why: both copies of a script hold the same application, so two writers splitting one repeat derive the same key
  const application = pieces.map(({ key, mark }) => key.slice(mark.length)).sort()[0];
  if (application === undefined) return "range";
  const saved = "strandCells" in script && script.standalone;
  const next = placeKeyName(target, saved ? savedApplication(field.runs, cat, name, span) : application, taken), id = namedTagId(cat, next);
  return {
    name: next,
    rekey: pieces.map(({ place, key, mark, from, length }) => () => {
      place.text.format(from, length, { [key]: null, ["t:" + id + key.slice(mark.length)]: true });
    }),
    clear: pieces.map(({ place, key, from, length }) => () => place.text.format(from, length, { [key]: null }))
  };
}

export function planNativeTagOccurrenceText(script: NativeEditingScript, cat: string, name: string, occurrence: TagRenameOccurrence):
  readonly (() => void)[] | Refusal {
  if (addsLabels(occurrence)) return "text";
  const field = rowField(script, occurrence.rowId, occurrence.field === "visualText", false);
  if (!field || !currentOccurrence(script, field, cat, name, occurrence)) return "range";
  let found = editedOccurrence(field.runs, cat, name, occurrence.ordinal, occurrence.edited);
  if ("strandCells" in script && script.standalone && !occurrence.edited.length && occurrence.offset !== undefined) {
    const from = occurrence.offset, to = from + explode(occurrence.before).length;
    const held = explode(field.runs).slice(from, to);
    if (projection(implode(held)) !== projection(occurrence.before) || !editedOccurrence(implode(held), cat, name, 0, [])) return "range";
    found = { from, to, words: [] };
  }
  if (!found) return "range";
  const planned: Planned[] = [];
  const before = explode(field.runs);
  const separators: (() => void)[] = [];
  if (!found.words.length) {
    // why: two writers clearing adjacent mentions must keep the same separator, even when both beats become empty.
    for (const seam of script.reader.projectedSeams(field.row, field.visual)) {
      if (!seam.glue || seam.end !== found.from && seam.start !== found.to) continue;
      const record = "beats" in script.roots ? script.roots.beats.get(seam.member) : undefined, join = nativeJoinOf(record);
      if (!record || !join) return "range";
      separators.push(() => retainNativeSeparator(record, join, field.visual, seam.end === found.from ? "right" : "left"));
    }
  }
  const then: (() => void)[] = [];
  const refused = planRegion(script.doc, field, found, before.slice(found.from, found.to), found.words, planned, then);
  if (!refused && planned.length && "strandCells" in script) script.preserveTagSource?.(field.row, field.visual);
  return refused ?? [...ordered(planned), ...then, ...separators];
}

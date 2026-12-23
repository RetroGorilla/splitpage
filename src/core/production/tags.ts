import type { Frozen } from "../document/freeze.ts";
import { idMap } from "../document/id-map.ts";
import { cappedName, cappedText, plainText, unitCutName } from "../document/text-policy.ts";
import {
  TAG_STATUS_IDS,
  isRuledTagCategory,
  mintTagId,
  normalizeTagName,
  registryKey,
  tagCategoryId,
  tagKey,
  tagStatusId
} from "../document/tags.ts";
import type { TagCategoryId, TagName, TagStatusId } from "../document/tags.ts";
import type { UnmergedTagEdit, ValidatedDocument } from "../document/validated.ts";
import { cuesInCell, editCues } from "../text/cues.ts";
import { replaceWithTag, retag, setMark } from "../text/edits.ts";
import type { TextSpan } from "../text/edits.ts";
import { toHtml } from "../text/html.ts";
import type { CellDecoder } from "../text/ports.ts";
import { OBJ, holdsMedia, isMediaRun, namedTagId, normalizeCell, projection, tagIds, tagNameOf, tagStack, withTagStack } from "../text/runs.ts";
import type { Marks, Run } from "../text/runs.ts";
import type { FieldHtml, FieldTag, ProductionReaders, ProductionRow } from "./ports.ts";

export const TAG_FIELDS = Object.freeze(["visualText", "audioText"] as const);

type TagField = (typeof TAG_FIELDS)[number];

export type RegistryTag = {
  id?: string | undefined;
  cat: string;
  name: string;
  owner?: string | undefined;
  notes?: string | undefined;
  path?: string | undefined;
  status?: string | undefined;
  unmergedEdits?: readonly UnmergedTagEdit[] | undefined;
};

export type RegistryList = readonly (RegistryTag | null | undefined)[];

export type NewRegistryTag = { id: string; cat: string; name: string; owner: string; notes: string; status: TagStatusId };

type MissingRegistryTag = { cat: TagCategoryId; name: string; owner: string; notes: string; status: TagStatusId };

type TagMention = { rowId: string; rowIndex: number; field: TagField; text: string; cue?: true };

type TagGroup = { key: string; catId: TagCategoryId; name: string; mentions: TagMention[] };

export type TagState = { docId?: unknown; rows: readonly ProductionRow[]; productionTags: RegistryList };

export type ProductionEntry = {
  key: string;
  id: string | null;
  catId: TagCategoryId;
  name: string;
  mentions: TagMention[];
  orphaned: boolean;
  owner: string;
  notes: string;
  path?: string | undefined;
  status: TagStatusId;
  unmergedEdits?: readonly UnmergedTagEdit[] | undefined;
};

type RowSigSlot = FieldHtml | readonly FieldTag[];

export type ProductionIndex = Frozen<{
  entries: ProductionEntry[];
  unregistered: TagGroup[];
  rowCount: number;
  rowSig: RowSigSlot[];
  tagSig: unknown[];
}>;

export type CueSnapshot = { docId: unknown; cells: Record<string, readonly string[]> };

type CueRetitle = { at: number; from: string; name: string };

export type HealingPlan = { cues: CueSnapshot; count: number; retitle: CueRetitle[]; register: NewRegistryTag[] };

export type QuickAddPlan = { remove: string[]; register: NewRegistryTag[]; added: number; removed: number };

export type MediaTagWriter = (html: string, cell: readonly Run[], found: readonly TextSpan[], cat: string, name: string) => string | null;

export type TagWrite = { hits: number; html: FieldHtml };

export type BulkTagResult = { hits: number; inTags: number; skipped: number; html: FieldHtml };

type CellReader = Pick<ProductionReaders, "cellOf">;

type TagCellReader = CellReader & { readonly scriptCellOf: CellDecoder };

export function registryIndex(registry: RegistryList, cat: string, name: unknown): number {
  const key = registryKey(cat, name);
  for (let i = 0; i < registry.length; i++) {
    const t = registry[i] as RegistryTag;
    if (registryKey(t.cat, t.name) === key) return i;
  }
  return -1;
}

export function registryEntry(registry: RegistryList, cat: string, name: unknown): RegistryTag | null {
  const at = registryIndex(registry, cat, name);
  return at === -1 ? null : registry[at] as RegistryTag;
}

const INVISIBLE_RE = /[\s\p{Cf}]/gu;

export function isBlankTagName(name: unknown): boolean {
  return !String(name == null ? "" : name).replace(INVISIBLE_RE, "");
}

export function newRegistryTag(registry: RegistryList, cat: string, name: string): NewRegistryTag | null {
  const clean = cappedName(String(name == null ? "" : name), 80);
  if (isBlankTagName(clean)) return null;
  if (registryEntry(registry, cat, clean)) return null;
  return { id: mintTagId(cat, clean, registry), cat: cat, name: clean, owner: "", notes: "", status: TAG_STATUS_IDS[0] };
}

export function collectTagsFromRows(rows: readonly ProductionRow[] | null | undefined, readers: ProductionReaders): TagGroup[] {
  const groups: Record<string, TagGroup> = {}, order: string[] = [];
  (rows || []).forEach(function (row, rowIndex) {
    TAG_FIELDS.forEach(function (field) {
      readers.tagsInField(row[field]).forEach(function (found) {
        const catId = tagCategoryId(found.catId);
        if (!catId) return;
        const key = tagKey(catId, found.name);
        if (!groups[key]) {
          groups[key] = { key: key, catId: catId, name: found.name, mentions: [] };
          order.push(key);
        }
        (groups[key] as TagGroup).mentions.push({
          rowId: row.id,
          rowIndex: rowIndex,
          field: field,
          text: found.text,
          ...(found.cue ? { cue: true as const } : {})
        });
      });
    });
  });
  return order.map(function (k) { return groups[k] as TagGroup; });
}

export function missingRegistryTag(cat: TagCategoryId, label: string): MissingRegistryTag | null {
  const name = cappedText(label, 80);
  return name ? { cat, name, owner: "", notes: "", status: TAG_STATUS_IDS[0] } : null;
}

export function missingRegistryTags(
  rows: readonly ProductionRow[] | null | undefined,
  registry: RegistryList | null | undefined,
  readers: ProductionReaders
): MissingRegistryTag[] {
  const have: Record<string, boolean> = Object.create(null);
  (registry || []).forEach(function (t) { if (t && t.name) have[registryKey(t.cat, t.name)] = true; });
  const out: MissingRegistryTag[] = [];
  collectTagsFromRows(rows, readers).forEach(function (t) {
    const tag = missingRegistryTag(t.catId, t.name);
    if (!tag) return;
    const key = registryKey(tag.cat, tag.name);
    if (have[key]) return;
    have[key] = true;
    out.push(tag);
  });
  (rows || []).forEach(function (row) {
    TAG_FIELDS.forEach(function (field) {
      tagIds(readers.cellOf(row[field] || "")).forEach(function (id) {
        const tag = tagNameOf(id);
        const cat = tag && tagCategoryId(tag.cat);
        if (!tag || !cat) return;
        const record = missingRegistryTag(cat, tag.name);
        if (!record) return;
        const key = registryKey(record.cat, record.name);
        if (have[key]) return;
        have[key] = true;
        out.push(record);
      });
    });
  });
  return out;
}

type CueCutRenames = { byOldCut: Record<string, string>; long: string[] };

export function cueCutRenames(rows: readonly ProductionRow[] | null | undefined, readers: ProductionReaders): CueCutRenames {
  const byOldCut: Record<string, string> = Object.create(null), long: string[] = [];
  (rows || []).forEach(function (row) {
    TAG_FIELDS.forEach(function (field) {
      const html = row[field];
      const names = readers.cueNamesInField(html).filter(function (name) { return name.length >= 77; });
      if (!names.length) return;
      names.forEach(function (name) { long.push(name); });
      if (!names.some(function (name) { return name.length >= 80; })) return;
      cuesInCell(readers.cellOf(html as string)).forEach(function (c) {
        const old = unitCutName(c.name, 80), name = cappedName(c.name, 80);
        const key = normalizeTagName(old);
        if (old !== name && key && !(key in byOldCut)) byOldCut[key] = name;
      });
    });
  });
  return { byOldCut: byOldCut, long: long };
}

export function registrySignature(tags: RegistryList): unknown[] {
  const sig: unknown[] = [];
  tags.forEach(function (t) {
    if (!t) { sig.push(null, null, null, null, null, null, null, null); return; }
    sig.push(t.cat, t.name, t.owner, t.notes, t.status, t.id, t.unmergedEdits && JSON.stringify(t.unmergedEdits), t.path);
  });
  return sig;
}

function sameFieldTags(a: readonly FieldTag[], b: readonly FieldTag[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as FieldTag, y = b[i] as FieldTag;
    if (x.catId !== y.catId || x.name !== y.name || x.text !== y.text || x.cue !== y.cue) return false;
  }
  return true;
}

const ROW_SIG_SLOTS = 5;
const TAG_SIG_SLOTS = 8;

export function refreshedProductionIndex(ix: ProductionIndex, state: TagState, readers: ProductionReaders): ProductionIndex | null {
  const rows = state.rows, tags = state.productionTags;
  if (ix.rowCount !== rows.length || ix.tagSig.length !== tags.length * TAG_SIG_SLOTS) return null;
  const was = ix.rowSig;
  let rs: RowSigSlot[] | null = null;
  for (let i = 0, j = 0; i < rows.length; i++, j += ROW_SIG_SLOTS) {
    const r = rows[i] as ProductionRow;
    if (was[j] !== r.id) return null;
    if (was[j + 1] !== r.visualText) {
      const vTags = readers.tagsInField(r.visualText);
      if (!sameFieldTags(was[j + 3] as readonly FieldTag[], vTags)) return null;
      rs = rs || was.slice();
      rs[j + 1] = r.visualText;
      rs[j + 3] = vTags;
    }
    if (was[j + 2] !== r.audioText) {
      const aTags = readers.tagsInField(r.audioText);
      if (!sameFieldTags(was[j + 4] as readonly FieldTag[], aTags)) return null;
      rs = rs || was.slice();
      rs[j + 2] = r.audioText;
      rs[j + 4] = aTags;
    }
  }
  const ts = ix.tagSig;
  for (let i = 0, j = 0; i < tags.length; i++, j += TAG_SIG_SLOTS) {
    const t = tags[i];
    if (!t) { if (ts[j] !== null) return null; continue; }
    if (ts[j] !== t.cat || ts[j + 1] !== t.name || ts[j + 2] !== t.owner ||
        ts[j + 3] !== t.notes || ts[j + 4] !== t.status || ts[j + 5] !== t.id ||
        ts[j + 6] !== (t.unmergedEdits && JSON.stringify(t.unmergedEdits)) || ts[j + 7] !== t.path) return null;
  }
  if (!rs) return ix;
  return { entries: ix.entries, unregistered: ix.unregistered, rowCount: ix.rowCount, rowSig: rs, tagSig: ix.tagSig };
}

export function deriveProductionIndex(state: Frozen<ValidatedDocument>, readers: ProductionReaders): ProductionIndex {
  const rows = state.rows;
  const live = collectTagsFromRows(rows, readers);
  const liveByKey: Record<string, TagGroup> = {};
  live.forEach(function (t) { liveByKey[registryKey(t.catId, t.name)] = t; });

  const seen: Record<string, boolean> = {}, out: ProductionEntry[] = [], unregistered: TagGroup[] = [];
  state.productionTags.forEach(function (t) {
    if (!t) return;
    const catId = tagCategoryId(t.cat);
    if (!catId) return;
    const key = registryKey(catId, t.name);
    if (seen[key]) return;
    seen[key] = true;
    const liveMatch = liveByKey[key];
    out.push({
      key: key,
      id: t.id || null,
      catId: catId,
      name: liveMatch ? liveMatch.name : t.name,
      mentions: liveMatch ? liveMatch.mentions : [],
      orphaned: !liveMatch,
      owner: t.owner || "",
      notes: t.notes || "",
      ...(t.path ? { path: t.path } : {}),
      status: tagStatusId(t.status) || TAG_STATUS_IDS[0],
      ...(t.unmergedEdits?.length ? { unmergedEdits: t.unmergedEdits } : {})
    });
  });
  live.forEach(function (t) {
    const key = registryKey(t.catId, t.name);
    if (seen[key]) return;
    seen[key] = true;
    unregistered.push(t);
    out.push({ key: key, id: null, catId: t.catId, name: t.name, mentions: t.mentions,
               orphaned: false, owner: "", notes: "", status: TAG_STATUS_IDS[0] });
  });

  const rowSig = new Array<RowSigSlot>(rows.length * ROW_SIG_SLOTS);
  rows.forEach(function (r, i) {
    const j = i * ROW_SIG_SLOTS;
    rowSig[j] = r.id;
    rowSig[j + 1] = r.visualText;
    rowSig[j + 2] = r.audioText;
    rowSig[j + 3] = readers.tagsInField(r.visualText);
    rowSig[j + 4] = readers.tagsInField(r.audioText);
  });
  return {
    entries: out,
    unregistered: unregistered,
    rowCount: rows.length,
    rowSig: rowSig,
    tagSig: registrySignature(state.productionTags)
  };
}

export function snapshotCues(state: TagState, readers: ProductionReaders): CueSnapshot {
  const cells = idMap<readonly string[]>();
  state.rows.forEach(function (r) {
    const names = readers.cueNamesInField(r.audioText);
    if (names.length) cells[r.id] = names;
  });
  return { docId: state.docId, cells: cells };
}

function retitleEditedCues(
  was: CueSnapshot | null | undefined,
  now: CueSnapshot,
  ix: ProductionIndex,
  work: (RegistryTag | null | undefined)[]
): CueRetitle[] {
  const out: CueRetitle[] = [];
  if (!was || was.docId !== now.docId) return out;
  const fresh: Record<string, boolean> = {}, orphan: Record<string, boolean> = {};
  ix.unregistered.forEach(function (t) { if (t.catId === "sound") fresh[registryKey("sound", t.name)] = true; });
  ix.entries.forEach(function (e) { if (e.orphaned && e.catId === "sound") orphan[e.key] = true; });
  Object.keys(now.cells).forEach(function (rowId) {
    const before = Object.prototype.hasOwnProperty.call(was.cells, rowId) ? was.cells[rowId] : undefined;
    if (!before) return;
    cueEditPairs(before, now.cells[rowId] as readonly string[]).forEach(function (pair) {
      const oldName = pair[0], newName = pair[1];
      const oldKey = registryKey("sound", oldName), newKey = registryKey("sound", newName);
      if (!fresh[newKey] || !orphan[oldKey]) return;
      const at = registryIndex(work, "sound", oldName);
      if (at === -1) return;
      work[at] = Object.assign({}, work[at], { name: newName });
      Reflect.deleteProperty(fresh, newKey);
      Reflect.deleteProperty(orphan, oldKey);
      out.push({ at: at, from: oldName, name: newName });
    });
  });
  return out;
}

export function cueEditPairs(before: readonly string[], after: readonly string[]): [string, string][] {
  const gone = absentFrom(before, after);
  const came = absentFrom(after, before);
  if (gone.length === 1 && came.length === 1) return [[gone[0] as string, came[0] as string]];
  const pairs: [string, string][] = [];
  gone.forEach(function (g) {
    const near = came.filter(function (c) { return closeCueNames(g, c); });
    if (near.length !== 1) return;
    const rivals = gone.filter(function (x) { return closeCueNames(x, near[0] as string); });
    if (rivals.length === 1) pairs.push([g, near[0] as string]);
  });
  return pairs;
}

function absentFrom(list: readonly string[], other: readonly string[]): string[] {
  const keys = list.map(normalizeTagName), kept = other.map(normalizeTagName);
  return list.filter(function (_name, i) {
    return kept.indexOf(keys[i] as string) === -1 && keys.indexOf(keys[i] as string) === i;
  });
}

export function closeCueNames(a: string, b: string): boolean {
  const x = normalizeTagName(a), y = normalizeTagName(b);
  const shorter = Math.min(x.length, y.length);
  let p = 0;
  while (p < shorter && x.charAt(p) === y.charAt(p)) p++;
  let s = 0;
  while (s < shorter - p && x.charAt(x.length - 1 - s) === y.charAt(y.length - 1 - s)) s++;
  return shorter > 0 && (p + s) * 2 >= shorter;
}

export function planRegistryHealing(
  state: ValidatedDocument,
  readers: ProductionReaders,
  was?: CueSnapshot | null,
  index?: ProductionIndex
): HealingPlan {
  const ix = index || deriveProductionIndex(state, readers);
  const plan: HealingPlan = { cues: snapshotCues(state, readers), count: 0, retitle: [], register: [] };
  if (!ix.unregistered.length) return plan;
  const work = state.productionTags.slice();
  plan.retitle = retitleEditedCues(was, plan.cues, ix, work);
  ix.unregistered.forEach(function (t) {
    const rec = newRegistryTag(work, t.catId, t.name);
    if (!rec) return;
    work.push(rec);
    plan.register.push(rec);
  });
  plan.count = plan.retitle.length + plan.register.length;
  return plan;
}

function quickAddLines(raw: string): Map<string, string> {
  const names = new Map<string, string>();
  raw.split(/\r\n|\r|\n/).forEach(function (line) {
    const name = cappedText(line, 80), key = normalizeTagName(name);
    if (name && !names.has(key)) names.set(key, name);
  });
  return names;
}

export function rebasedQuickAdd(typed: string, filled: string, current: readonly string[]): string {
  const wanted = quickAddLines(typed), shown = quickAddLines(filled), names = quickAddLines(current.join("\n"));
  for (const key of shown.keys()) if (!wanted.has(key)) names.delete(key);
  for (const [key, name] of wanted) if (!shown.has(key) && !names.has(key)) names.set(key, name);
  return Array.from(names.values()).join("\n");
}

export function planQuickAdd(state: ValidatedDocument, readers: ProductionReaders, raw: string, index?: ProductionIndex): QuickAddPlan {
  const wanted = quickAddLines(raw);

  const ix = index || deriveProductionIndex(state, readers);
  const plan: QuickAddPlan = { remove: [], register: [], added: 0, removed: 0 };
  let work = state.productionTags.slice();
  ix.entries.filter(function (e) { return e.catId === "gear"; }).forEach(function (item) {
    if (wanted.has(normalizeTagName(item.name))) return;
    if (!item.orphaned) return;
    plan.remove.push(item.name);
    const key = registryKey("gear", item.name);
    const before = work.length;
    work = work.filter(function (t) { return registryKey((t as RegistryTag).cat, (t as RegistryTag).name) !== key; });
    if (before !== work.length) plan.removed++;
  });

  wanted.forEach(function (name) {
    if (!registryEntry(work, "gear", name)) plan.added++;
    const rec = newRegistryTag(work, "gear", name);
    if (!rec) return;
    work.push(rec);
    plan.register.push(rec);
  });
  return plan;
}

const TAG_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const FINAL_SIGMA = String.fromCharCode(0x3c2);
const SIGMA = String.fromCharCode(0x3c3);

export function isTagWordChar(ch: string): boolean {
  return TAG_WORD_CHAR_RE.test(ch);
}

export function foldCaseKeepLength(s: string): string {
  const lower = s.toLowerCase();
  if (lower.length === s.length) return oneSigma(lower);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i).toLowerCase();
    out += c.length === 1 ? c : s.charAt(i);
  }
  return oneSigma(out);
}

// why: whole-string lowering gives a word-final capital sigma its final form, per-character lowering does not
function oneSigma(s: string): string {
  return s.indexOf(FINAL_SIGMA) === -1 ? s : s.split(FINAL_SIGMA).join(SIGMA);
}

function sameCmt(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return (a || []).join("\u0000") === (b || []).join("\u0000");
}

export function tagOccurrences(cell: readonly Run[] | null | undefined, phrase: unknown, exact?: string): TextSpan[] {
  const needle = foldCaseKeepLength(String(phrase == null ? "" : phrase));
  const out: TextSpan[] = [];
  if (!needle) return out;
  let text = "";
  const marks: (Marks | null)[] = [];
  (cell || []).forEach(function (r) {
    if (r.atom) { text += OBJ; marks.push(null); return; }
    text += r.text;
    for (let i = 0; i < r.text.length; i++) marks.push(r.marks);
  });
  const hay = foldCaseKeepLength(text);
  let at = hay.indexOf(needle);
  while (at !== -1) {
    const end = at + needle.length;
    let ok = true;
    for (let i = at; i < end && ok; i++) {
      const m = marks[i];
      ok = !!m && !m.tag && !m.href && text.charAt(i) !== "\n" && sameCmt(m.cmt, (marks[at] as Marks).cmt);
    }
    if (!ok || (exact !== undefined && text.slice(at, end) !== exact)) { at = hay.indexOf(needle, at + 1); continue; }
    const whole = !TAG_WORD_CHAR_RE.test(text.charAt(at - 1)) && !TAG_WORD_CHAR_RE.test(text.charAt(end));
    if (whole) out.push({ from: at, to: end });
    at = hay.indexOf(needle, whole ? end : at + 1);
  }
  return out;
}

export function foldedName(s: string): string {
  return foldCaseKeepLength(s.trim().replace(/\s+/g, " "));
}

function scriptPositions(script: readonly Run[]): number[] {
  const out: number[] = [];
  let at = 0;
  script.forEach(function (r) {
    const size = r.atom ? 1 : r.text.length;
    if (!isMediaRun(r)) for (let i = 0; i < size; i++) out.push(at + i);
    at += size;
  });
  return out;
}

function rewriteTags(
  html: FieldHtml,
  found: readonly TextSpan[],
  differs: (m: TextSpan) => boolean,
  id: string,
  name: string,
  readers: TagCellReader
): TagWrite {
  const script = readers.scriptCellOf(html == null ? "" : html);
  const at = scriptPositions(script);
  let next: readonly Run[] = script;
  for (let i = found.length - 1; i >= 0; i--) {
    const m = found[i] as TextSpan;
    const from = at[m.from], last = at[m.to - 1];
    // why: a picture or video card between the words would be erased by the rewrite, so the cell is left as it was
    if (from === undefined || last === undefined || last - from !== m.to - 1 - m.from) return { hits: 0, html: html };
    next = differs(m) ? replaceWithTag(next, from, last + 1, name, id).cell : setMark(next, from, last + 1, "tag", id);
  }
  return { hits: found.length, html: toHtml(next) };
}

function writeTags(
  html: FieldHtml,
  cell: readonly Run[],
  found: readonly TextSpan[],
  cat: string,
  name: unknown,
  readers: TagCellReader,
  writeMedia: MediaTagWriter
): TagWrite {
  if (!found.length) return { hits: 0, html: html };
  const clean = cappedText(name, 80);
  const text = projection(cell), key = foldedName(clean);
  const differs = function (m: TextSpan) { return foldedName(text.slice(m.from, m.to)) !== key; };
  if (isRuledTagCategory(cat) && found.some(differs)) return rewriteTags(html, found, differs, namedTagId(cat, clean), clean, readers);
  if (holdsMedia(readers.scriptCellOf(html == null ? "" : html))) {
    const wrapped = writeMedia(html as string, cell, found, cat, clean);
    return wrapped === null ? { hits: 0, html: html } : { hits: found.length, html: wrapped };
  }
  const id = namedTagId(cat, clean);
  let next: readonly Run[] = cell;
  found.forEach(function (m) { next = setMark(next, m.from, m.to, "tag", id); });
  return { hits: found.length, html: toHtml(next) };
}

function decodeField(readers: CellReader, html: FieldHtml): readonly Run[] {
  return readers.cellOf(html == null ? "" : html);
}

function spanWithoutMedia(script: readonly Run[], span: TextSpan): TextSpan {
  let at = 0, fromShift = 0, toShift = 0;
  script.forEach(function (r) {
    if (isMediaRun(r)) {
      if (at < span.from) fromShift++;
      if (at < span.to) toShift++;
    }
    at += r.atom ? 1 : r.text.length;
  });
  return { from: span.from - fromShift, to: span.to - toShift };
}

export function tagFieldOccurrences(
  html: FieldHtml,
  phrase: unknown,
  cat: string,
  name: unknown,
  countOnly: unknown,
  onlyWithin: TextSpan | undefined,
  readers: TagCellReader,
  writeMedia: MediaTagWriter
): TagWrite {
  const cell = decodeField(readers, html);
  let found = tagOccurrences(cell, phrase);
  if (countOnly) return { hits: found.length, html: html };
  if (onlyWithin) {
    const within = spanWithoutMedia(readers.scriptCellOf(html == null ? "" : html), onlyWithin);
    found = found.filter(function (m) { return m.from >= within.from && m.to <= within.to; }).slice(0, 1);
  }
  return writeTags(html, cell, found, cat, name, readers, writeMedia);
}

function wholeWordHits(text: string, needle: string, matchCase: unknown): TextSpan[] {
  const hay = matchCase ? text : foldCaseKeepLength(text);
  const find = matchCase ? needle : foldCaseKeepLength(needle);
  const out: TextSpan[] = [];
  if (!find) return out;
  let at = hay.indexOf(find);
  while (at !== -1) {
    const end = at + find.length;
    if (!TAG_WORD_CHAR_RE.test(text.charAt(at - 1)) && !TAG_WORD_CHAR_RE.test(text.charAt(end))) {
      out.push({ from: at, to: end });
      at = hay.indexOf(find, end);
    } else {
      at = hay.indexOf(find, at + 1);
    }
  }
  return out;
}

export function bulkTagOccurrences(cell: readonly Run[], needle: string, matchCase: unknown) {
  let text = "";
  const tagged: boolean[] = [];
  cell.forEach(function (r) {
    if (r.atom) { text += OBJ; tagged.push(false); return; }
    text += r.text;
    for (let i = 0; i < r.text.length; i++) tagged.push(!!r.marks.tag);
  });
  const found = tagOccurrences(cell, needle, matchCase ? needle : undefined);
  const taking: Record<number, boolean> = {};
  found.forEach(function (m) { taking[m.from] = true; });
  let inTags = 0, skipped = 0;
  wholeWordHits(text, needle, matchCase).forEach(function (h) {
    if (taking[h.from]) return;
    if (tagged.slice(h.from, h.to).indexOf(true) !== -1) inTags++;
    else skipped++;
  });
  return { found, inTags, skipped };
}

export function bulkTagCell(
  html: FieldHtml,
  phrase: unknown,
  cat: string,
  name: unknown,
  matchCase: unknown,
  countOnly: unknown,
  readers: TagCellReader,
  writeMedia: MediaTagWriter
): BulkTagResult {
  const needle = String(phrase == null ? "" : phrase).trim();
  if (!needle) return { hits: 0, inTags: 0, skipped: 0, html: html };
  const cell = decodeField(readers, html);
  const { found, inTags, skipped } = bulkTagOccurrences(cell, needle, matchCase);
  if (countOnly || !found.length) {
    return { hits: found.length, inTags: inTags, skipped: skipped, html: html };
  }
  const res = writeTags(html, cell, found, cat, name, readers, writeMedia);
  return { hits: res.hits, inTags: inTags, skipped: skipped + found.length - res.hits, html: res.html };
}

export function retagMarks(html: string, cat: string, renames: Readonly<Record<string, string>>, readers: CellReader): string {
  let cell = readers.cellOf(html), changed = false;
  tagIds(cell).forEach(function (id) {
    const t = tagNameOf(id);
    const name = t && t.cat === cat ? renames[normalizeTagName(t.name)] : undefined;
    if (name === undefined) return;
    cell = retag(cell, id, namedTagId(cat, name));
    changed = true;
  });
  return changed ? toHtml(cell) : html;
}

export function plainTagNames(html: string, decode: (html: string, options: { media: true }) => readonly Run[]): string {
  if (!/data-tag-name="[^"]*(?:<|&lt;)/.test(html)) return html;
  const cell = decode(html, { media: true });
  const plain = function (id: string) {
    const t = tagNameOf(id);
    if (!t || t.name.indexOf("<") === -1) return id;
    const name = cappedName(plainText(t.name), 80);
    return name === t.name ? id : name ? namedTagId(t.cat, name) : "";
  };
  if (tagIds(cell).every(function (id) { return plain(id) === id; })) return html;
  return toHtml(cell.map(function (run) {
    return run.atom ? run : { ...run, marks: withTagStack(run.marks, tagStack(run.marks).map(plain).filter(Boolean)) };
  }));
}

function itemTest(cat: string, key: string): (id: string) => boolean {
  return function (id) {
    const t = tagNameOf(id);
    return !!t && t.cat === cat && normalizeTagName(t.name) === key;
  };
}

function mergedStack(stack: readonly string[], isOld: (id: string) => boolean, toId: string, isInto: (id: string) => boolean): string[] {
  const out: string[] = [], moved: boolean[] = [];
  for (const id of stack) {
    const old = isOld(id), next = old ? toId : id;
    if (isInto(next) && out.some(function (kept, i) { return isInto(kept) && moved[i] !== old; })) continue;
    out.push(next);
    moved.push(old);
  }
  return out;
}

function mergeTags(cell: readonly Run[], isOld: (id: string) => boolean, toId: string): Run[] {
  const into = tagNameOf(toId) as TagName;
  const isInto = itemTest(into.cat, normalizeTagName(into.name));
  return normalizeCell(normalizeCell(cell).map(function (r) {
    if (r.atom || !tagStack(r.marks).some(isOld)) return r;
    return { text: r.text, marks: withTagStack(r.marks, mergedStack(tagStack(r.marks), isOld, toId, isInto)) };
  }));
}

export function retagCell(html: string, cat: string, target: string, toId: string | null, readers: CellReader): string {
  let cell = readers.cellOf(html);
  const isOld = itemTest(cat, target);
  // why: merging into an item whose mention holds the merged one keeps that outer label once, counted once
  if (toId !== null) cell = mergeTags(cell, isOld, toId);
  else tagIds(cell).forEach(function (id) { if (isOld(id)) cell = retag(cell, id, null); });
  if (cat === "sound" && html.indexOf("audio-cue") !== -1) {
    cell = editCues(cell, function (name) { return normalizeTagName(cappedName(name, 80)) === target; },
      toId === null ? null : (tagNameOf(toId) as TagName).name);
  }
  return toHtml(cell);
}

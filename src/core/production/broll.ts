import {
  BROLL_MARKER_RE,
  BROLL_NAME_MAX,
  BROLL_PROP_NAME_MAX,
  BROLL_STATUS_IDS,
  BROLL_TEXT_MAX,
  brollPropKey,
  brollStatusId,
  normalizeBrollProps
} from "../document/broll.ts";
import type { BrollProp, BrollStatusId } from "../document/broll.ts";
import type { IdSource } from "../document/ports.ts";
import { deriveDocumentNumbering } from "../document/numbering.ts";
import type { DocumentNumbering } from "../document/numbering.ts";
import { canShareLoadId } from "../document/load-ids.ts";
import type { Frozen } from "../document/freeze.ts";
import { cappedLongText, cappedName, plainText, unitCutName } from "../document/text-policy.ts";
import type { ValidatedDocument } from "../document/validated.ts";
import { TAG_STATUS_IDS, normalizeTagName, tagStatusId } from "../document/tags.ts";
import { addComment, deleteRange, insertBrollKey, insertText, replaceWithBrollKey, sliceCell } from "../text/edits.ts";
import { commentIds, projection, tagNameOf, tagStack } from "../text/runs.ts";
import type { BrollRun, Marks, Run } from "../text/runs.ts";
import type { BrollItem, FieldHtml, FieldText, ProductionReaders, ProductionRow } from "./ports.ts";
import { TAG_FIELDS, registryEntry } from "./tags.ts";
import type { RegistryList, RegistryTag } from "./tags.ts";

type BrollLineItem = { atom?: BrollRun; text: string; marks: Marks; pos: number };

type BrollLine = { start: number; end: number; items: BrollLineItem[] };

type BrollMarker = { id: string; key: BrollLineItem | null; rest: BrollLineItem[] | null; strip?: number };

type BrollMarkerLine = { line: BrollLine; index: number; marker: BrollMarker };

type BrollFound = {
  id: string;
  name: string;
  desc: string;
  rowId: string;
  rowIndex: number;
  ordinal: number;
  autoProps: readonly string[];
  keyId?: string;
};

type BrollPropRef = { id?: string | undefined; name?: string | undefined };

export type BrollShot = {
  id: string;
  name?: string | undefined;
  desc?: string | undefined;
  status?: unknown;
  reshoot?: unknown;
  notes?: string | undefined;
  owner?: string | undefined;
  audioRef?: string | undefined;
  location?: string | undefined;
  props?: readonly (BrollPropRef | null | undefined)[] | undefined;
  origin?: string | undefined;
};

type BrollSeedFields = { id: string; name: string; desc: string; audioRef: string; location: string };

type BrollSeed = { status: BrollStatusId; props: BrollPropRef[]; origin: string } & BrollSeedFields;

type NewBrollShot = {
  id: string;
  name: string;
  desc: string;
  status: BrollStatusId;
  reshoot: boolean;
  notes: string;
  owner: string;
  audioRef: string;
  location: string;
  props: BrollPropRef[];
  origin: string;
};

type BrollEntryProp = {
  key: string;
  id: string;
  name: string;
  status: string;
  auto: boolean;
  hand: boolean;
  tracked: boolean;
  ref: string;
};

export type BrollEntry = {
  beatNumber: string;
  shotNumber: string;
  shortShotNumber: string;
  rec: BrollShot;
  id: string;
  name: string | undefined;
  desc: string;
  rowId: string | null;
  rowIndex: number;
  ordinal: number;
  markerless: boolean;
  orphaned: boolean;
  status: BrollStatusId;
  reshoot: boolean;
  notes: string;
  owner: string;
  audioRef: string;
  location: string;
  props: BrollEntryProp[];
  origin: string | undefined;
};

type BrollRename = { at: number; name: string; desc: string };

type BrollPlan = { create: NewBrollShot[]; rename: BrollRename[] };

export type UnkeyedScope = ((rowId: string) => boolean) | null;

export type LineShotIds = { readonly held: Map<string, string>; readonly drawn: Map<string, string> };

export type BrollState = { rows: readonly ProductionRow[]; brollShots: readonly BrollShot[]; productionTags: RegistryList };

type BrollAnchorPlan = Record<string, string>;

type BrollAnchorTodo = { found: BrollMarkerLine; id: string };

type BrollAnchoring = { cell: readonly Run[]; anchored: number };

type BrollPropsChange = { at: number; props: BrollProp[] };

type BrollDraft = { id: string; name: string; desc: string[]; continuationHasKey?: boolean };

export type BrollNameJoin = { from: number; to: number; after: number; blankEnd: number; space: boolean };

function lastLine(lines: BrollLine[]): BrollLine {
  return lines[lines.length - 1] as BrollLine;
}

export function brollCellLines(cell: readonly Run[]): BrollLine[] {
  const lines: BrollLine[] = [{ start: 0, end: 0, items: [] }];
  let pos = 0;
  cell.forEach(function (r) {
    if (r.atom) {
      if (r.atom === "broll") lastLine(lines).items.push({ atom: r, text: r.text, marks: r.marks, pos: pos });
      pos++;
      return;
    }
    r.text.split("\n").forEach(function (part, i) {
      if (i > 0) {
        lastLine(lines).end = pos;
        pos++;
        lines.push({ start: pos, end: pos, items: [] });
      }
      if (part) {
        lastLine(lines).items.push({ text: part, marks: r.marks, pos: pos });
        pos += part.length;
      }
    });
  });
  lastLine(lines).end = pos;
  return lines;
}

function brollLineText(items: readonly BrollLineItem[]): string {
  return items.map(function (it) { return it.text; }).join("");
}

function carriesOnlyComments(marks: Marks | null | undefined): boolean {
  return !marks || Object.keys(marks).every(function (name) { return name === "cmt"; });
}

function brollLineMarker(items: BrollLineItem[], restoredKey?: (id: string) => boolean): BrollMarker | null {
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as BrollLineItem;
    if (!it.atom && carriesOnlyComments(it.marks) && !it.text.trim()) continue;
    if (it.atom && carriesOnlyComments(it.marks)) return { id: it.atom.id || "", key: it, rest: items.slice(i + 1) };
    break;
  }
  const restored = restoredKey ? items.findIndex(item => item.atom && restoredKey(item.atom.id)) : -1;
  if (restored > 0) {
    const key = items[restored] as BrollLineItem;
    const prefix = brollLineText(items.slice(0, restored));
    if (BROLL_MARKER_RE.exec(prefix)?.[0] === prefix && BROLL_MARKER_RE.exec(key.text)?.[0] === key.text) {
      return { id: key.atom?.id ?? "", key, rest: items.slice(restored + 1) };
    }
  }
  const m = BROLL_MARKER_RE.exec(brollLineText(items));
  return m ? { id: "", key: null, rest: null, strip: m[0].length } : null;
}

function brollMarkerText(line: BrollLine, marker: BrollMarker): string {
  return marker.rest ? brollLineText(marker.rest) : brollLineText(line.items).slice(marker.strip);
}

export function brollNameJoins(cell: readonly Run[], accept: (id: string) => boolean,
  restoredKey?: (id: string) => boolean): ReadonlyMap<number, BrollNameJoin> {
  const joins = new Map<number, BrollNameJoin>();
  if (!cell.some(run => !run.atom && run.text.includes("\n"))) return joins;
  const lines = brollCellLines(cell);
  let text: string | undefined;
  for (const [index, line] of lines.entries()) {
    const marker = brollLineMarker(line.items, restoredKey);
    if (!marker || !accept(marker.id) || brollMarkerText(line, marker).trim()) continue;
    text ??= projection(cell);
    const labelEnd = marker.key ? marker.key.pos + 1 : line.start + (marker.strip ?? 0);
    if (text.slice(labelEnd, line.end).trim()) continue;
    let at = index + 1;
    let next = lines[at];
    while (next && !text.slice(next.start, next.end).trim()) next = lines[++at];
    if (!next || next.items.some(item => item.atom) || brollLineMarker(next.items, restoredKey)) continue;
    const name = cappedName(brollLineText(next.items), BROLL_NAME_MAX);
    if (!name) continue;
    const nextText = text.slice(next.start, next.end);
    const nameStart = next.start + nextText.length - nextText.trimStart().length;
    const anchored = next.items.find(item => item.pos < nameStart && item.marks.cmt?.length);
    const to = anchored?.pos ?? nameStart;
    const from = line.end;
    const space = to === nameStart && !!text.charAt(from - 1).trim();
    joins.set(line.start, { from, to, after: next.end, blankEnd: next.start, space });
  }
  return joins;
}

export function inlineBrollNames(cell: readonly Run[], joins: ReadonlyMap<number, BrollNameJoin>): readonly Run[] {
  for (const { from, to, after, blankEnd, space } of [...joins.values()].reverse()) {
    const breakComments = commentIds(sliceCell(cell, from, from + 1));
    if (blankEnd > from + 1) {
      const blanks = sliceCell(cell, from + 1, blankEnd);
      cell = [...sliceCell(cell, 0, after), ...blanks, ...sliceCell(cell, after)];
    }
    cell = deleteRange(cell, from, to);
    if (space) cell = insertText(cell, from, " ", { cmt: breakComments });
    else for (const id of breakComments) cell = addComment(cell, from, from + 1, id);
  }
  return cell;
}

export function brollInCell(cell: readonly Run[], storedName?: (id: string) => string | undefined,
  restoredKey = storedName && ((id: string) => !!storedName(id))): BrollItem[] {
  const out: BrollDraft[] = [];
  let open: BrollDraft | null = null;
  brollCellLines(cell).forEach(function (line) {
    const marker = brollLineMarker(line.items, restoredKey);
    if (marker) {
      open = { id: marker.id, name: cappedName(brollMarkerText(line, marker), BROLL_NAME_MAX), desc: [] };
      out.push(open);
      return;
    }
    if (open) {
      const text = brollLineText(line.items);
      if (storedName && !open.name && open.continuationHasKey === undefined && text.trim()) {
        open.continuationHasKey = line.items.some(item => item.atom);
      }
      open.desc.push(text);
    }
  });
  return out.map(function (item) {
    const savedName = !item.name && item.id ? storedName?.(item.id) : undefined;
    if (savedName && !item.continuationHasKey) {
      const first = item.desc.findIndex(line => !!line.trim());
      if (first !== -1) {
        item.name = cappedName(item.desc[first] ?? "", BROLL_NAME_MAX);
        item.desc.splice(first, 1);
      }
    }
    return { id: item.id, name: item.name, desc: cappedLongText(item.desc.join("\n").replace(/\s+$/, ""), BROLL_TEXT_MAX) };
  });
}

export function brollPropsInCell(cell: readonly Run[]): string[][] {
  const out: string[][] = [];
  let open: string[] | null = null, seen: Record<string, boolean> = Object.create(null);
  brollCellLines(cell).forEach(function (line) {
    if (brollLineMarker(line.items)) {
      open = [];
      seen = Object.create(null);
      out.push(open);
    }
    if (!open) return;
    const props: string[] = open;
    line.items.forEach(function (it) {
      if (it.atom || !it.marks) return;
      tagStack(it.marks).forEach(function (id) {
        const t = tagNameOf(id);
        if (!t || t.cat !== "prop") return;
        const name = cappedName(t.name, BROLL_PROP_NAME_MAX);
        const key = normalizeTagName(name);
        if (!name || seen[key]) return;
        seen[key] = true;
        props.push(name);
      });
    });
  });
  return out;
}

export function brollMarkerLines(cell: readonly Run[], restoredKey?: (id: string) => boolean): BrollMarkerLine[] {
  const out: BrollMarkerLine[] = [];
  brollCellLines(cell).forEach(function (line, index) {
    const marker = brollLineMarker(line.items, restoredKey);
    if (marker) out.push({ line: line, index: index, marker: marker });
  });
  return out;
}

export function brollInStoredField(html: FieldHtml, readers: ProductionReaders,
  storedName: (id: string) => string | undefined): readonly BrollItem[] {
  const lines = readers.brollInField(html);
  return lines.some(line => line.id ? !line.name && storedName(line.id) : BROLL_MARKER_RE.test(line.name))
    ? brollInCell(readers.cellOf(html ?? ""), storedName) : lines;
}

export function brollKeyIdsIn(cell: readonly Run[]): string[] {
  const ids: string[] = [];
  cell.forEach(function (r) { if (r.atom === "broll" && r.id) ids.push(r.id); });
  return ids;
}

function brollLineKeyIds(html: FieldHtml, readers: ProductionReaders): string[] {
  return brollMarkerLines(readers.cellOf(html ?? "")).map(function ({ line, marker }) {
    const keys = marker.id ? [] : line.items.filter(it => it.atom);
    return keys.length === 1 ? keys[0]?.atom?.id ?? "" : "";
  });
}

function brollKeyCounts(rows: readonly ProductionRow[], readers: ProductionReaders): Record<string, number> {
  const counts: Record<string, number> = Object.create(null);
  for (const row of rows) {
    for (const html of [row.visualText, row.audioText]) {
      if (!html?.includes("data-broll-id=")) continue;
      for (const id of brollKeyIdsIn(readers.cellOf(html))) counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return counts;
}

export type BrollRowBefore = { readonly visualText?: FieldHtml; readonly audioText?: FieldHtml };

export type BrollKeyCarries = ReadonlyMap<string, string>;

function brollLineRecordIds(found: readonly BrollFound[], shots: readonly BrollShot[]): string[] {
  const claimed: Record<string, boolean> = Object.create(null);
  const held = brollHeldIds(found), byId = shotIndexById(shots);
  return found.map(function (line) {
    const at = brollMatchRecord(line, claimed, byId, held, shots);
    if (at === -1) return "";
    const id = (shots[at] as BrollShot).id;
    claimed[id] = true;
    return id;
  });
}

export function brollKeyCarries(state: BrollState, readers: ProductionReaders,
  edited: ReadonlyMap<string, BrollRowBefore>): BrollKeyCarries {
  const carries = new Map<string, string>();
  const asked: { rowId: string; key: string }[] = [];
  for (const row of state.rows) {
    const was = edited.get(row.id);
    if (!was || !("visualText" in was) || !row.visualText?.includes("data-broll-id=")) continue;
    for (const key of brollLineKeyIds(row.visualText, readers)) if (key) asked.push({ rowId: row.id, key: key });
  }
  if (!asked.length) return carries;
  const rows = state.rows.map(function (row) {
    const was = edited.get(row.id);
    return was ? { ...row, ...was } : row;
  });
  const now = brollKeyCounts(state.rows, readers), then = brollKeyCounts(rows, readers);
  const found = collectBrollFromRows(rows, readers);
  const records = brollLineRecordIds(found, state.brollShots);
  const keysOf: Record<string, string[]> = Object.create(null);
  for (const { rowId, key } of asked) {
    if (now[key] !== 1 || then[key] !== 1) continue;
    const row = rows.find(r => r.id === rowId) as ProductionRow;
    const keys = keysOf[rowId] ??= brollLineKeyIds(row.visualText, readers);
    // why: the key's id only carries the record this line already had by name before the edit, so every other
    // line, including one on a different record or on none, matches as it always has
    if (found.some((line, i) => line.rowId === rowId && !line.id && keys[line.ordinal] === key && records[i] === key)) carries.set(key, rowId);
  }
  return carries;
}

export function collectBrollFromRows(rows: readonly ProductionRow[] | null | undefined, readers: ProductionReaders,
  storedName?: (id: string) => string | undefined, carries?: BrollKeyCarries): BrollFound[] {
  const out: BrollFound[] = [];
  const seen: Record<string, boolean> = Object.create(null);
  const carried = new Set(carries?.values());
  (rows || []).forEach(function (row, rowIndex) {
    const props = readers.brollPropsInField(row.visualText);
    const lines = storedName ? brollInStoredField(row.visualText, readers, storedName) : readers.brollInField(row.visualText);
    const keyIds = carried.has(row.id) && lines.some(found => !found.id) ? brollLineKeyIds(row.visualText, readers) : [];
    lines.forEach(function (found, ordinal) {
      const id = found.id && !seen[found.id] ? found.id : "";
      if (id) seen[id] = true;
      const key = found.id ? "" : keyIds[ordinal] ?? "";
      const keyId = key && carries?.get(key) === row.id ? key : "";
      out.push({
        id: id, name: found.name, desc: found.desc,
        rowId: row.id, rowIndex: rowIndex, ordinal: ordinal,
        autoProps: props[ordinal] || [],
        ...(keyId ? { keyId: keyId } : {})
      });
    });
  });
  return out;
}

type BrollCutRename = { key: string | null; name: string };

type BrollCutRenames = { held: Record<string, boolean>; lines: BrollCutRename[] };

export function brollCutRenames(rows: readonly ProductionRow[] | null | undefined, readers: ProductionReaders, shotIds: readonly string[]): BrollCutRenames {
  const live = collectBrollFromRows(rows, readers);
  const stored: Record<string, boolean> = Object.create(null);
  shotIds.forEach(function (id) { stored[id] = true; });
  const lines: BrollCutRename[] = [];
  const texts: Record<number, string[]> = Object.create(null);
  live.forEach(function (found) {
    if ((found.id && stored[found.id]) || found.name.length < BROLL_NAME_MAX - 3) return;
    if (found.name.length < BROLL_NAME_MAX) { lines.push({ key: null, name: found.name }); return; }
    if (!texts[found.rowIndex]) {
      const row = (rows as readonly ProductionRow[])[found.rowIndex] as ProductionRow;
      texts[found.rowIndex] = brollMarkerLines(readers.cellOf(row.visualText as string)).map(function (m) { return brollMarkerText(m.line, m.marker); });
    }
    const text = (texts[found.rowIndex] as string[])[found.ordinal] as string;
    const old = unitCutName(text, BROLL_NAME_MAX);
    lines.push({ key: old !== found.name ? normalizeTagName(old) : null, name: found.name });
  });
  return { held: brollHeldIds(live), lines: lines };
}

function brollRow(rows: readonly ProductionRow[], rowId: string): ProductionRow | null {
  let i = -1;
  if (rowId) {
    for (let k = 0; k < rows.length; k++) {
      if ((rows[k] as ProductionRow).id === rowId) { i = k; break; }
    }
  }
  return i === -1 ? null : rows[i] as ProductionRow;
}

export function brollSeedRef(row: ProductionRow | null | undefined, plainTextOf: FieldText): string {
  return row ? cappedLongText(plainText(plainTextOf(row.audioText)).trim(), BROLL_TEXT_MAX) : "";
}

export function brollSeedLocation(row: ProductionRow | null | undefined, readers: ProductionReaders): string {
  if (!row) return "";
  let found = "";
  TAG_FIELDS.forEach(function (field) {
    readers.tagsInField(row[field]).forEach(function (t) {
      if (!found && t.catId === "location") found = t.name;
    });
  });
  return cappedName(found, 80);
}

function brollMatchRecord(
  found: BrollFound,
  claimed: Record<string, boolean>,
  byId: Record<string, number>,
  held: Record<string, boolean>,
  shots: readonly BrollShot[]
): number {
  const own = found.id || found.keyId;
  const at = own ? byId[own] : undefined;
  const rec = at === undefined ? null : shots[at] as BrollShot;
  if (rec && !claimed[rec.id]) return at as number;
  const norm = normalizeTagName(found.name);
  for (let i = 0; i < shots.length && norm; i++) {
    const cand = shots[i] as BrollShot;
    if (claimed[cand.id] || held[cand.id]) continue;
    if (normalizeTagName(cand.name) !== norm) continue;
    return i;
  }
  return -1;
}

function brollHeldIds(live: readonly BrollFound[]): Record<string, boolean> {
  const held: Record<string, boolean> = Object.create(null);
  live.forEach(function (found) {
    if (found.id) held[found.id] = true;
    if (found.keyId) held[found.keyId] = true;
  });
  return held;
}

function shotIndexById(shots: readonly BrollShot[]): Record<string, number> {
  const byId: Record<string, number> = Object.create(null);
  shots.forEach(function (r, i) { byId[r.id] = i; });
  return byId;
}

function brollPropEntry(p: BrollPropRef, registry: RegistryList): RegistryTag | null {
  if (p.id) {
    for (let i = 0; i < registry.length; i++) {
      if ((registry[i] as RegistryTag).id === p.id) return registry[i] as RegistryTag;
    }
  }
  return registryEntry(registry, "prop", p.name);
}

function brollEntryProps(rec: BrollShot, found: BrollFound | null, registry: RegistryList): BrollEntryProp[] {
  const out: BrollEntryProp[] = [], byKey: Record<string, BrollEntryProp> = Object.create(null);
  function add(entry: RegistryTag | null, name: string, ref: string): void {
    const shown = entry ? entry.name : name;
    const key = entry ? "t:" + entry.id : "n:" + normalizeTagName(shown);
    const had = byKey[key];
    if (had) {
      if (ref) { had.hand = true; had.ref = had.ref || ref; } else had.auto = true;
      return;
    }
    const prop: BrollEntryProp = {
      key: key, id: entry ? entry.id as string : "", name: shown,
      status: entry ? (tagStatusId(entry.status) || TAG_STATUS_IDS[0]) : "",
      auto: !ref, hand: !!ref, tracked: !!entry, ref: ref
    };
    byKey[key] = prop;
    out.push(prop);
  }
  ((found && found.autoProps) || []).forEach(function (name) {
    add(registryEntry(registry, "prop", name), name, "");
  });
  (rec.props || []).forEach(function (p) {
    if (p && p.name) add(brollPropEntry(p, registry), p.name, brollPropKey(p.id as string, p.name));
  });
  return out;
}

function brollEntryFrom(rec: BrollShot, found: BrollFound | null, registry: RegistryList, numbering: DocumentNumbering): BrollEntry {
  const shot = found ? numbering.shot(found.rowId, found.ordinal) : null;
  return {
    beatNumber: found ? numbering.beats[found.rowId]?.full ?? "" : "",
    shotNumber: shot?.full ?? "",
    shortShotNumber: shot?.short ?? "",
    rec: rec,
    id: rec.id,
    name: found ? found.name : rec.name,
    desc: found ? found.desc : (rec.desc || ""),
    rowId: found ? found.rowId : null,
    rowIndex: found ? found.rowIndex : -1,
    ordinal: found ? found.ordinal : -1,
    markerless: !!found && !found.id,
    orphaned: !found && rec.origin === "script",
    status: brollStatusId(rec.status) || BROLL_STATUS_IDS[0],
    reshoot: !!rec.reshoot,
    notes: rec.notes || "",
    owner: rec.owner || "",
    audioRef: rec.audioRef || "",
    location: rec.location || "",
    props: brollEntryProps(rec, found, registry),
    origin: rec.origin
  };
}

function newBrollShot(fields: BrollSeedFields): NewBrollShot {
  return {
    id: fields.id,
    name: fields.name, desc: fields.desc,
    status: BROLL_STATUS_IDS[0],
    reshoot: false,
    notes: "",
    owner: "",
    audioRef: fields.audioRef,
    location: fields.location,
    props: [],
    origin: "script"
  };
}

function seedFields(state: BrollState, found: BrollFound, id: string, readers: ProductionReaders, plainTextOf: FieldText): BrollSeedFields {
  const row = brollRow(state.rows, found.rowId);
  return {
    id: id,
    name: found.name,
    desc: found.desc,
    audioRef: brollSeedRef(row, plainTextOf),
    location: brollSeedLocation(row, readers)
  };
}

export function brollEntries(
  state: Frozen<ValidatedDocument>,
  readers: ProductionReaders,
  ids: IdSource,
  plainTextOf: FieldText,
  numbering: DocumentNumbering = deriveDocumentNumbering(state),
  keepLine?: (id: string) => boolean
): BrollEntry[] {
  const shots = state.brollShots;
  const byId = shotIndexById(shots);
  const lines = collectBrollFromRows(state.rows, readers, keepLine ? id => {
    const record = shots[byId[id] ?? -1];
    return record?.origin === "script" ? record.name : undefined;
  } : undefined);
  const live = keepLine ? lines.filter(({ id }) => keepLine(id)) : lines;
  const claimed: Record<string, boolean> = Object.create(null);
  const held = brollHeldIds(live);
  const entries: BrollEntry[] = [];

  live.forEach(function (found) {
    const at = brollMatchRecord(found, claimed, byId, held, shots);
    let rec: BrollShot;
    if (at === -1) {
      const fields = seedFields(state, found, found.id || ids.id("bs"), readers, plainTextOf);
      rec = Object.assign({ status: BROLL_STATUS_IDS[0], props: [], origin: "script" }, fields) as BrollSeed;
    } else {
      rec = shots[at] as BrollShot;
    }
    claimed[rec.id] = true;
    entries.push(brollEntryFrom(rec, found, state.productionTags, numbering));
  });

  shots.forEach(function (rec) {
    if (!claimed[rec.id]) entries.push(brollEntryFrom(rec, null, state.productionTags, numbering));
  });

  return entries;
}

export function planBrollRecords(
  state: ValidatedDocument,
  readers: ProductionReaders,
  ids: IdSource,
  plainTextOf: FieldText,
  unkeyedIn: UnkeyedScope,
  lines?: LineShotIds,
  drawLineId?: (key: string, shared: string | undefined) => string,
  carries?: BrollKeyCarries
): BrollPlan {
  return planBrollRecordsInState(state, readers, ids, plainTextOf, unkeyedIn, lines, drawLineId, undefined, carries);
}

export function planBrollRecordsInState(
  state: BrollState,
  readers: ProductionReaders,
  ids: IdSource,
  plainTextOf: FieldText,
  unkeyedIn: UnkeyedScope,
  lines?: LineShotIds,
  drawLineId?: (key: string, shared: string | undefined) => string,
  keepLine?: (id: string) => boolean,
  carries?: BrollKeyCarries
): BrollPlan {
  const shots = state.brollShots;
  const found = collectBrollFromRows(state.rows, readers, undefined, carries);
  const live = keepLine ? found.filter(({ id }) => keepLine(id)) : found;
  const claimed: Record<string, boolean> = Object.create(null);
  const held = brollHeldIds(found);
  if (keepLine) for (const shot of shots) if (!keepLine(shot.id)) held[shot.id] = true;
  const byId = shotIndexById(shots);
  const plan: BrollPlan = { create: [], rename: [] };
  const seen: Record<string, number> = Object.create(null);

  function lineKey(found: BrollFound): string {
    const base = found.rowId + "\u0000" + normalizeTagName(found.name);
    seen[base] = (seen[base] || 0) + 1;
    return base + "\u0000" + seen[base];
  }

  function unkeyedId(key: string): string {
    const shared = lines && (lines.held.get(key) || lines.drawn.get(key));
    const available = shared && !(shared in byId) && !claimed[shared] ? shared : undefined;
    const id = drawLineId ? drawLineId(key, available) : available || ids.id("bs");
    if (lines && !lines.drawn.has(key)) lines.drawn.set(key, id);
    return id;
  }

  live.forEach(function (found) {
    const key = lines && !found.id && found.name ? lineKey(found) : "";
    const at = brollMatchRecord(found, claimed, byId, held, shots);
    if (at !== -1) {
      const rec = shots[at] as BrollShot;
      claimed[rec.id] = true;
      if (key && lines && !lines.held.has(key)) lines.held.set(key, rec.id);
      if (found.name && (rec.name !== found.name || rec.desc !== found.desc)) {
        plan.rename.push({ at: at, name: found.name, desc: found.desc });
      }
      return;
    }
    if (!found.name) return;
    if (!found.id && unkeyedIn && !unkeyedIn(found.rowId)) return;
    const shot = newBrollShot(seedFields(state, found, found.id || (key ? unkeyedId(key) : ids.id("bs")), readers, plainTextOf));
    claimed[shot.id] = true;
    plan.create.push(shot);
  });
  return plan;
}

export function alignLineShots(docs: readonly { brollShots: BrollShot[] }[], lines: LineShotIds): void {
  lines.held.forEach(function (keep, key) {
    const drew = lines.drawn.get(key);
    if (!drew || drew === keep || !canShareLoadId(keep, drew)) return;
    docs.forEach(function (doc) {
      const shots = doc.brollShots;
      if (shots.some(function (b) { return b.id === keep; })) return;
      const rec = shots.find(function (b) { return b.id === drew; });
      if (rec) rec.id = keep;
    });
  });
}

export function hasBrollRecordWork(plan: BrollPlan): boolean {
  return plan.create.length > 0 || plan.rename.length > 0;
}

export function applyBrollRecords(shots: BrollShot[], plan: BrollPlan): void {
  plan.rename.forEach(function (r) {
    const rec = shots[r.at] as BrollShot;
    rec.name = r.name;
    rec.desc = r.desc;
  });
  plan.create.forEach(function (shot) { shots.push(shot); });
}

export function brollLineKey(rowId: string, ordinal: number): string {
  return rowId + "\u0000" + ordinal;
}

export function planBrollAnchors(state: ValidatedDocument, readers: ProductionReaders, ids: IdSource): BrollAnchorPlan {
  return planBrollAnchorsInState(state, readers, ids);
}

export function planBrollAnchorsInState(state: Pick<BrollState, "rows" | "brollShots">, readers: ProductionReaders, ids: IdSource): BrollAnchorPlan {
  const shots = state.brollShots;
  const claimed: Record<string, boolean> = Object.create(null);
  const byId = shotIndexById(shots);
  const plan: BrollAnchorPlan = Object.create(null);
  const live = collectBrollFromRows(state.rows, readers);
  const held = brollHeldIds(live);
  live.forEach(function (found) {
    const at = brollMatchRecord(found, claimed, byId, held, shots);
    const rec = at === -1 ? null : shots[at] as BrollShot;
    if (rec) claimed[rec.id] = true;
    if (!found.id) plan[brollLineKey(found.rowId, found.ordinal)] = rec ? rec.id : ids.id("bs");
  });
  return plan;
}

export function brollAnchorTodo(cell: readonly Run[], rowId: string, plan: BrollAnchorPlan): BrollAnchorTodo[] {
  const todo: BrollAnchorTodo[] = [];
  brollMarkerLines(cell).forEach(function (found, ordinal) {
    const id = plan[brollLineKey(rowId, ordinal)];
    if (id) todo.push({ found: found, id: id });
  });
  return todo;
}

function brollAnchorLine(cell: readonly Run[], line: BrollLine, id: string): Run[] | null {
  const m = BROLL_MARKER_RE.exec(brollLineText(line.items));
  if (!m) return null;
  let left = m[0].length, to = line.start;
  for (let i = 0; i < line.items.length && left > 0; i++) {
    const it = line.items[i] as BrollLineItem;
    if (it.atom) {
      if (it.text.length > left) return null;
      left -= it.text.length;
      to = it.pos + 1;
    } else {
      const take = Math.min(left, it.text.length);
      left -= take;
      to = it.pos + take;
    }
  }
  const r = replaceWithBrollKey(cell, line.start, to, id, (m[1] as string) + (m[2] as string));
  return insertText(r.cell, r.end, " ", {});
}

function brollRekeyLine(cell: readonly Run[], key: BrollLineItem, id: string): Run[] {
  const next = deleteRange(cell, key.pos, key.pos + 1);
  return insertBrollKey(next, key.pos, id, key.text, key.marks);
}

export function anchorBrollCell(cell: readonly Run[], todo: readonly BrollAnchorTodo[]): BrollAnchoring {
  let n = 0;
  for (let i = todo.length - 1; i >= 0; i--) {
    const t = todo[i] as BrollAnchorTodo;
    const next = t.found.marker.key
      ? brollRekeyLine(cell, t.found.marker.key, t.id)
      : brollAnchorLine(cell, t.found.line, t.id);
    if (next) { cell = next; n++; }
  }
  return { cell: cell, anchored: n };
}

export function brollPropsRenamed(
  state: { brollShots?: unknown; productionTags: RegistryList } | null | undefined,
  fromId: string | null | undefined,
  oldName: unknown,
  toId: string | null | undefined,
  toName: string
): BrollPropsChange[] {
  const out: BrollPropsChange[] = [];
  if (!state || !Array.isArray(state.brollShots)) return out;
  const oldNorm = normalizeTagName(oldName);
  (state.brollShots as readonly BrollShot[]).forEach(function (rec, at) {
    if (!Array.isArray(rec.props) || !rec.props.length) return;
    let changed = false;
    const next = rec.props.map(function (p: BrollPropRef | null | undefined) {
      if (!p) return p;
      if ((fromId && p.id === fromId) || (oldNorm && !p.id && normalizeTagName(p.name) === oldNorm)) {
        changed = true;
        return Object.assign({}, p, { id: toId || p.id, name: toName });
      }
      return p;
    });
    if (changed) out.push({ at: at, props: normalizeBrollProps(next, state.productionTags) });
  });
  return out;
}

type BrollListItem = { rowIndex: number; ordinal: number; name?: string | undefined };

export function brollSortedForList<T extends BrollListItem>(entries: readonly T[]): T[] {
  return entries.slice().sort(function (a, b) {
    const an = a.rowIndex === -1, bn = b.rowIndex === -1;
    if (an !== bn) return an ? 1 : -1;
    if (an) return (a.name || "").localeCompare(b.name || "");
    if (a.rowIndex !== b.rowIndex) return a.rowIndex - b.rowIndex;
    return a.ordinal - b.ordinal;
  });
}

export function brollCountIn(row: { visualText?: FieldHtml } | null | undefined, readers: Pick<ProductionReaders, "brollInField">): number {
  return row && row.visualText ? readers.brollInField(row.visualText).length : 0;
}

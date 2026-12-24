import {
  BROLL_MARKER_RE,
  BROLL_NAME_MAX,
  BROLL_PROP_NAME_MAX,
  BROLL_STATUS_IDS,
  BROLL_TEXT_MAX,
  brollMarkerOffset,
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
import { cappedLongText, cappedName, typedText, unitCutName } from "../document/text-policy.ts";
import type { ValidatedDocument } from "../document/validated.ts";
import { TAG_STATUS_IDS, normalizeTagName, tagStatusId } from "../document/tags.ts";
import { addComment, deleteRange, insertBrollKey, insertText, replaceWithBrollKey, sliceCell } from "../text/edits.ts";
import { cleanMarks, commentIds, projection, tagNameOf, tagStack } from "../text/runs.ts";
import type { BrollRun, Marks, Run } from "../text/runs.ts";
import type { BrollItem, FieldHtml, FieldText, ProductionReaders, ProductionRow } from "./ports.ts";
import { TAG_FIELDS, registryEntry } from "./tags.ts";
import type { RegistryList, RegistryTag } from "./tags.ts";

type BrollLineItem = { atom?: BrollRun; text: string; marks: Marks; pos: number };

type BrollLine = { start: number; end: number; items: BrollLineItem[] };

type BrollMarker = { id: string; key: BrollLineItem | null; rest: BrollLineItem[] | null; strip?: number };

export type BrollMarkerLine = { line: BrollLine; index: number; marker: BrollMarker };

type BrollFound = {
  id: string;
  name: string;
  desc: string;
  rowId: string;
  rowIndex: number;
  ordinal: number;
  autoProps: readonly string[];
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

function brollShotLines(cell: readonly Run[]): BrollLine[] {
  return brollCellLines(cell).map(line => {
    const key = line.items.findIndex(item => item.atom);
    const beforeKey = key < 0 ? -1 : brollLineText(line.items.slice(0, key)).length;
    const text = brollLineText(line.items);
    let offset = brollMarkerOffset(text, beforeKey);
    if (offset < 0) return line;
    if (offset === 0) {
      const indent = text.search(/\S/);
      const first = line.items.find(item => item.text.trim());
      if (first && first.pos + first.text.search(/\S/) > line.start + indent) offset = indent;
    }
    for (const [i, item] of line.items.entries()) {
      if (offset < item.text.length) {
        const start = item.pos + offset;
        if (start === line.start) return line;
        const first = offset ? { ...item, text: item.text.slice(offset), pos: start } : item;
        return { start, end: line.end, items: [first, ...line.items.slice(i + 1)] };
      }
      offset -= item.text.length;
    }
    return line;
  });
}

function brollLineMarker(items: BrollLineItem[]): BrollMarker | null {
  const first = items[0];
  if (first?.atom) return { id: first.atom.id || "", key: first, rest: items.slice(1) };
  const m = BROLL_MARKER_RE.exec(brollLineText(items));
  return m ? { id: "", key: null, rest: null, strip: m[0].length } : null;
}

function brollMarkerText(line: BrollLine, marker: BrollMarker): string {
  return marker.rest ? brollLineText(marker.rest) : brollLineText(line.items).slice(marker.strip);
}

export function brollNameJoins(cell: readonly Run[], accept: (id: string) => boolean): ReadonlyMap<number, BrollNameJoin> {
  const joins = new Map<number, BrollNameJoin>();
  if (!cell.some(run => !run.atom && run.text.includes("\n"))) return joins;
  const lines = brollShotLines(cell);
  let text: string | undefined;
  for (const [index, line] of lines.entries()) {
    const marker = brollLineMarker(line.items);
    if (!marker || !accept(marker.id) || brollMarkerText(line, marker).trim()) continue;
    text ??= projection(cell);
    const labelEnd = marker.key ? marker.key.pos + 1 : line.start + (marker.strip ?? 0);
    if (text.slice(labelEnd, line.end).trim()) continue;
    let at = index + 1;
    let next = lines[at];
    while (next && !text.slice(next.start, next.end).trim()) next = lines[++at];
    if (!next || next.items.some(item => item.atom) || brollLineMarker(next.items)) continue;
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

export function brollInCell(cell: readonly Run[], storedName?: (id: string) => string | undefined): BrollItem[] {
  const out: BrollDraft[] = [];
  let open: BrollDraft | null = null;
  brollShotLines(cell).forEach(function (line) {
    const marker = brollLineMarker(line.items);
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
  brollShotLines(cell).forEach(function (line) {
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

export function brollMarkerLines(cell: readonly Run[]): BrollMarkerLine[] {
  const out: BrollMarkerLine[] = [];
  brollShotLines(cell).forEach(function (line, index) {
    const marker = brollLineMarker(line.items);
    if (marker) out.push({ line: line, index: index, marker: marker });
  });
  return out;
}

export function brollFullName(target: BrollMarkerLine): string {
  return brollMarkerText(target.line, target.marker).trim();
}

export function brollInStoredField(html: FieldHtml, readers: ProductionReaders,
  storedName: (id: string) => string | undefined): readonly BrollItem[] {
  const lines = readers.brollInField(html);
  return lines.some(line => line.id && !line.name && storedName(line.id))
    ? brollInCell(readers.cellOf(html ?? ""), storedName) : lines;
}

export function collectBrollFromRows(rows: readonly ProductionRow[] | null | undefined, readers: ProductionReaders,
  storedName?: (id: string) => string | undefined): BrollFound[] {
  const out: BrollFound[] = [];
  const seen: Record<string, boolean> = Object.create(null);
  (rows || []).forEach(function (row, rowIndex) {
    const props = readers.brollPropsInField(row.visualText);
    const lines = storedName ? brollInStoredField(row.visualText, readers, storedName) : readers.brollInField(row.visualText);
    lines.forEach(function (found, ordinal) {
      const id = found.id && !seen[found.id] ? found.id : "";
      if (id) seen[id] = true;
      out.push({
        id: id, name: found.name, desc: found.desc,
        rowId: row.id, rowIndex: rowIndex, ordinal: ordinal,
        autoProps: props[ordinal] || []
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
  return row ? cappedLongText(typedText(plainTextOf(row.audioText)).trim(), BROLL_TEXT_MAX) : "";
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
  const at = found.id ? byId[found.id] : undefined;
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
  live.forEach(function (found) { if (found.id) held[found.id] = true; });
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
  keepLine?: (id: string) => boolean,
  unkeyedId?: (rowId: string, ordinal: number, name: string) => string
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
      const fields = seedFields(state, found, found.id || (unkeyedId?.(found.rowId, found.ordinal, found.name) ?? ids.id("bs")), readers, plainTextOf);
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
  drawLineId?: (key: string, shared: string | undefined) => string
): BrollPlan {
  return planBrollRecordsInState(state, readers, ids, plainTextOf, unkeyedIn, lines, drawLineId);
}

export function planBrollRecordsInState(
  state: BrollState,
  readers: ProductionReaders,
  ids: IdSource,
  plainTextOf: FieldText,
  unkeyedIn: UnkeyedScope,
  lines?: LineShotIds,
  drawLineId?: (key: string, shared: string | undefined) => string,
  keepLine?: (id: string) => boolean
): BrollPlan {
  const shots = state.brollShots;
  const found = collectBrollFromRows(state.rows, readers);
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

export function shotsNamedInRows(state: Pick<BrollState, "rows" | "brollShots">, readers: ProductionReaders): ReadonlySet<string> {
  const shots = state.brollShots, byId = shotIndexById(shots), live = collectBrollFromRows(state.rows, readers);
  const held = brollHeldIds(live), claimed: Record<string, boolean> = Object.create(null);
  const named = new Set<string>();
  live.forEach(function (found) {
    const rec = shots[brollMatchRecord(found, claimed, byId, held, shots)];
    if (!rec) return;
    claimed[rec.id] = true;
    if (found.name) named.add(rec.id);
  });
  return named;
}

export function planBrollAnchors(state: ValidatedDocument, readers: ProductionReaders, ids: IdSource): BrollAnchorPlan {
  return planBrollAnchorsInState(state, readers, ids);
}

export function planBrollAnchorsInState(state: Pick<BrollState, "rows" | "brollShots">, readers: ProductionReaders, ids?: IdSource): BrollAnchorPlan {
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
    if (!found.id) plan[brollLineKey(found.rowId, found.ordinal)] = rec ? rec.id : ids?.id("bs") ?? "";
  });
  return plan;
}

export function brollLabelForEdit(cell: readonly Run[], text: string, at: number) {
  const start = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
  if (brollMarkerOffset(text.slice(start, at)) < 0) return null;
  const lines = brollMarkerLines(cell);
  const ordinal = lines.findIndex(({ line }) => line.start >= start && line.start <= at && line.end >= at);
  const found = lines[ordinal];
  if (!found || found.marker.key) return null;
  const { start: labelAt } = found.line, typed = BROLL_MARKER_RE.exec(text.slice(labelAt, at))?.[0].trimEnd();
  if (!typed) return null;
  const to = labelAt + typed.length, label = typed.trimStart(), from = to - label.length, runs = sliceCell(cell, from, to);
  return { ordinal, from, to, label, marks: cleanMarks({ ...runs[0]?.marks, cmt: commentIds(runs) }, true) };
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

export function markRewordedShots(state: Pick<BrollState, "rows" | "brollShots">, readers: ProductionReaders, rowId: string, now: readonly Run[]) {
  const before = state.rows.find(row => row.id === rowId)?.visualText;
  // why: a replacement that adds or removes a label leaves no way to tell which line was which
  if (!state.brollShots.length || typeof before !== "string"
    || brollMarkerLines(readers.cellOf(before)).length !== brollMarkerLines(now).length) return null;
  const todo = brollAnchorTodo(now, rowId, planBrollAnchorsInState(state, readers));
  return todo.length ? anchorBrollCell(now, todo).cell : null;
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

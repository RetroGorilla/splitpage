import * as Y from "yjs";
import { BROLL_MARKER_RE, BROLL_NAME_MAX, BROLL_PROPS_MAX, BROLL_PROP_NAME_MAX, BROLL_TEXT_MAX, brollStatusId, newBrollShot, normalizeBrollProps } from "../../../core/document/broll.ts";
import type { BrollProp } from "../../../core/document/broll.ts";
import { isRuledTagCategory, isTagId, isTagPlaceName, nextTagStatus, normalizeTagName, registryKey, TAG_STATUS_IDS, tagCategoryId, tagPlaceName, tagStatusId } from "../../../core/document/tags.ts";
import { isPlaceCategory } from "../../../core/production/places.ts";
import { PATH_MAX, cappedLongText, cappedName, cappedText, plainText } from "../../../core/document/text-policy.ts";
import type { DocumentShape, DocumentShot, DocumentTag } from "../../../core/document/validated.ts";
import { mergedTagDetails, PERSON_NAME_MAX } from "../../../core/production/records.ts";
import type { TagRenameBlock, TagRenameStep } from "../../../core/production/tag-rename.ts";
import { brollFullName, brollInCell, brollLineKey, brollMarkerLines, brollNameJoins, brollPropsRenamed, brollRenameRanges, brollSeedLocation, brollSeedRef, inlineBrollNames, planBrollAnchorsInState } from "../../../core/production/broll.ts";
import type { BrollNameJoin } from "../../../core/production/broll.ts";
import { NATIVE_BROLL_GAP, nativeCellView, nativeItemLength, nativeStoredOffset, nativeTextAllowed } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";
import { NATIVE_BROLL_SOURCE, nativeBrollMarkerAt, writeNativeBrollMarker } from "./broll-claims.ts";
import { compareNativeRankedIds, isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { copyArgument, copyRecordValue, nativeRecordId, RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import { nativeRegistryProduction, nativeShotLinePlan, nativeTagNamesInRows } from "./registry-projection.ts";
import { withNativeCommand } from "./script.ts";
import type { NativeEditingScript } from "./script.ts";
import { prepareNativeShotProps } from "./shot-prop-commands.ts";
import { countNativeTagPlaces, planNativeTagOccurrenceText, planNativeTagPlace, planNativeTagRenameText } from "./tag-rename-text.ts";
import type { NativeTagPlace } from "./tag-rename-text.ts";
import { planNativeUntagText } from "./untag-text.ts";
import { prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { TagPlaceRef } from "../../../application/commands/registry-editor.ts";
import type { TagRenameOccurrence } from "../../../application/commands/tag-rewrites.ts";
import { NATIVE_SHOT_PROPS, OBSOLETE_SHOT_PROPS, newNativeShotProps } from "./shot-props.ts";
import { encodeNativeEditStamp, nativeWriteAvailability, writeNativeEditStamp } from "./text-commands.ts";
import type { NativeEditStamp } from "./text-commands.ts";
import { decodeNativeValue, encodeNativeValue, mintNativeId, mintNativeTagId, nativeClock, nativeFieldKey, recordBag, sameNativeValue } from "./values.ts";
import { NATIVE_TAG_COPIED, NATIVE_TAG_FIELDS, nativeTagAlternativesKey, nativeTagCounter, nativeTagCounterKey, nativeTagFields, storedNativeTagAlternatives } from "./tag-fields.ts";

type Collection = "people" | "tags" | "shots";
type Fields = Readonly<Record<string, unknown>>;
type Root = Y.Map<Y.Map<unknown>>;
type RecordMap = Y.Map<unknown>;
type Write = () => void;
type Refused = Extract<NativeRecordOutcome, { kind: "refused" }>;
type Result = NativeRecordOutcome | NativeTagRenameRefusal | { readonly kind: "written"; readonly created: string }
  | { readonly kind: "written"; readonly renamed: NativeTagRenameDone };

export interface NativeTagRenameDone {
  readonly updated: number;
  readonly steps: readonly TagRenameStep[];
}

export interface NativeTagRenameRefusal {
  readonly kind: "refused";
  readonly reason: "value";
  readonly blocked: TagRenameBlock;
}
type RegistryPlan = Result | { readonly writes: readonly Write[]; readonly result: Result };

const TAG_ENTRY_ORIGIN = Symbol();
// why: the stored name only repeats the script's line, so an undo step of its own would change nothing a person sees
const SHOT_NAME_ORIGIN = Symbol();
const atomicTagRanks = new WeakSet<RecordMap>();
const atomicTagEntries = new WeakMap<Y.Doc, Map<number, Set<number>>>();

export type NativeRegistryChange =
  | { readonly kind: "create"; readonly collection: Collection; readonly fields: Fields; readonly ownerName?: string }
  | { readonly kind: "set"; readonly collection: Collection; readonly ids: readonly string[]; readonly fields: Fields; readonly ownerName?: string;
      readonly occurrence?: TagRenameOccurrence; readonly attribution?: NativeEditStamp }
  | { readonly kind: "occurrence"; readonly cat: string; readonly name: string; readonly occurrence: TagRenameOccurrence }
  | { readonly kind: "updateTags"; readonly tags: readonly { readonly cat: string; readonly name: string }[]; readonly fields: Fields;
      readonly ownerName?: string; readonly cycle?: true }
  | { readonly kind: "updatePlaces"; readonly places: readonly TagPlaceRef[]; readonly tags: readonly { readonly cat: string; readonly name: string }[];
      readonly fields: Fields; readonly ownerName?: string; readonly cycle?: true }
  | { readonly kind: "untagPlace"; readonly place: TagPlaceRef; readonly attribution?: NativeEditStamp }
  | { readonly kind: "cycleTagStatus"; readonly ids: readonly string[] }
  | { readonly kind: "remove" | "restore"; readonly collection: Collection; readonly ids: readonly string[] }
  | { readonly kind: "untag"; readonly tags: readonly { readonly cat: string; readonly name: string }[]; readonly ids: readonly string[];
      readonly attribution?: NativeEditStamp; readonly cuesOnly?: true }
  | { readonly kind: "move"; readonly collection: Collection; readonly id: string; readonly before: string | null }
  | { readonly kind: "addProp" | "removeProp"; readonly id: string; readonly prop: string }
  | { readonly kind: "moveProp"; readonly id: string; readonly prop: string; readonly before: string | null }
  | { readonly kind: "renameScriptShot"; readonly id: string; readonly rowId: string; readonly previous: string; readonly name: string; readonly unkeyed?: number }
  | { readonly kind: "gear"; readonly names: readonly string[] };

export type NativeTagFieldTyping = Extract<NativeRegistryChange, { kind: "updateTags" | "updatePlaces" }>;

export interface NativeTypedTagField {
  readonly cat: string;
  readonly name: string;
  readonly field: "notes" | "path";
  readonly before: string;
  readonly after: string;
}

interface Slot { readonly id: string; readonly map: RecordMap; readonly rank: string | null }

function collectionOf(value: unknown): Collection | null {
  return value === "people" || value === "tags" || value === "shots" ? value : null;
}

function trimmed(value: unknown, max: number): value is string {
  return typeof value === "string" && value !== "" && cappedText(value, max) === value;
}

function listOf(value: unknown, check: (entry: unknown) => entry is string): readonly string[] | null {
  if (!Array.isArray(value) || !value.every(check) || new Set(value).size !== value.length) return null;
  return value;
}

function target(root: Root, id: string, removed = false): RecordMap | Refused {
  const map = root.get(id);
  if (!root.has(id)) return refuseRecord("missing");
  if (!(map instanceof Y.Map)) return refuseRecord("stored");
  const mark = map.get("removed");
  if (map.has("removed") && mark !== true) return refuseRecord("stored");
  if ((mark === true) !== removed) return refuseRecord("missing");
  return map;
}

export function nativeMergedTagId(script: NativeEditingScript, id: string): string | null {
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    const record = script.roots.tags.get(id);
    if (!(record instanceof Y.Map)) return null;
    if (record.get("removed") !== true) return script.reader.tagGroup(id)?.[0] ?? id;
    const next = record.get("mergedInto");
    if (!nativeRecordId(next)) return null;
    id = next;
  }
  return null;
}

function slots(root: Root, keepRemoved: boolean): Slot[] | null {
  const entries: Slot[] = [];
  for (const [id, map] of root) {
    if (!(map instanceof Y.Map)) return null;
    if (map.get("removed") === true && !keepRemoved) continue;
    let rank: string | null = null;
    if (map.has("rank")) {
      const value = map.get("rank");
      if (!isValidNativeRank(value)) return null;
      rank = value;
    }
    entries.push({ id, map, rank });
  }
  return entries.sort((a, b) => compareNativeRankedIds(a.id, a.rank, b.id, b.rank));
}

function stored(map: RecordMap, field: string, missing?: unknown): unknown {
  const key = nativeFieldKey(field);
  return map.has(key) ? decodeNativeValue(map.get(key))?.value : missing;
}

function planWrites(writes: readonly Write[], created?: string): RegistryPlan {
  const result = created ? { kind: "written", created } as const : writes.length ? RECORD_WRITTEN : RECORD_UNCHANGED;
  return { writes, result };
}

function runWrites(writes: readonly Write[]): void {
  for (const write of writes) write();
}

export function writeNativeTagEntries<T>(script: NativeEditingScript, write: () => T): T {
  // why: list entries and their fields must survive Undo of the command that introduced them
  return script.doc.transact(write, TAG_ENTRY_ORIGIN);
}

export function nativeTagEntryUndoFilter(doc: Y.Doc): (item: Y.Item) => boolean {
  return ({ id, parent, parentSub }) => !(parentSub === "rank" && parent instanceof Y.Map && atomicTagRanks.has(parent))
    && !atomicTagEntries.get(doc)?.get(id.client)?.has(id.clock);
}

export function writeAtomicNativeTagEntry(script: NativeEditingScript, write: () => RecordMap | undefined): void {
  const doc = script.doc, client = doc.clientID, start = nativeClock(doc);
  const entry = write();
  // why: Undo of a later move recreates the rank with a new clock, but the original tag step must still retain it.
  if (entry) atomicTagRanks.add(entry);
  const end = nativeClock(doc);
  let clients = atomicTagEntries.get(doc);
  if (!clients) { clients = new Map(); atomicTagEntries.set(doc, clients); }
  let clocks = clients.get(client);
  if (!clocks) { clocks = new Set(); clients.set(client, clocks); }
  // why: Undo removes only the label applications, so a peer can keep editing the new Production entry
  for (let clock = start; clock < end; clock++) clocks.add(clock);
}

// why: one place's own item has no use without its words, so Undo takes both; any other new entry stays for peers
export function writeNativeTagRecord(script: NativeEditingScript, name: string, write: () => RecordMap | undefined): void {
  if (isTagPlaceName(name)) write();
  else writeAtomicNativeTagEntry(script, write);
}

function planFields(writes: Write[], map: RecordMap, fields: Fields): boolean {
  for (const [field, value] of Object.entries(fields)) {
    const key = nativeFieldKey(field), prior = decodeNativeValue(map.get(key));
    if (map.has(key) && !prior) return false;
    if (prior && sameNativeValue(prior.value, value)) continue;
    const encoded = encodeNativeValue(value);
    writes.push(() => { map.set(key, encoded); });
  }
  return true;
}

function append(writes: Write[], root: Root, id: string, fields: Fields, rank: string, props?: readonly BrollProp[]): void {
  const entries = Object.entries(fields).map(([key, value]) => [nativeFieldKey(key), encodeNativeValue(value)] as const);
  writes.push(() => {
    const map = new Y.Map<unknown>();
    root.set(id, map);
    map.set("rank", rank);
    for (const [key, value] of entries) map.set(key, value);
    if (props) map.set(NATIVE_SHOT_PROPS, newNativeShotProps(props));
  });
}

function appendShot(writes: Write[], root: Root, id: string, fields: Fields, rank: string): void {
  const { props = [], ...ordinary } = fields;
  append(writes, root, id, ordinary, rank, props as BrollProp[]);
}

function visualRange(script: NativeEditingScript, beat: string, from: number, until: number) {
  let offset = 0;
  for (const cell of script.reader.visualCells(beat)) {
    const limit = offset + cell.end - cell.start;
    if (from >= offset && until <= limit) return { text: cell.text, base: cell.start - offset };
    offset = limit;
  }
  return null;
}

function moveNativeBlankLines(text: Y.Text, items: readonly NativeDeltaItem[], from: number, to: number, after: number, base: number): void {
  let offset = 0;
  for (const item of items) {
    const start = offset;
    offset += nativeItemLength(item);
    if (start >= to) break;
    if (offset <= from || typeof item.insert !== "string") continue;
    const part = item.insert.slice(Math.max(0, from - start), to - start);
    text.insert(base + after, part, item.attributes ?? {});
    after += part.length;
  }
}

function deleteNativeBrollBreak(text: Y.Text, items: readonly NativeDeltaItem[], view: NativeCellView,
  { from, to, blankEnd, after }: BrollNameJoin, base: number): number {
  const start = nativeStoredOffset(view, from), end = nativeStoredOffset(view, to);
  if (blankEnd > from + 1) moveNativeBlankLines(text, items, nativeStoredOffset(view, from + 1),
    nativeStoredOffset(view, blankEnd), nativeStoredOffset(view, after), base);
  text.delete(base + start, end - start);
  return base + start;
}

export function closeNativeBroll(script: NativeEditingScript, beat: string, stamp?: NativeEditStamp, keepsRedo = false,
  requested?: { readonly id: string; readonly ordinal: number; readonly name: string }): NativeRecordOutcome {
  const unavailable = nativeWriteAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const encoded = encodeNativeEditStamp(stamp);
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    if (encoded === null || !nativeRecordId(beat)) return refuseRecord("value");
    if (!script.reader.beatBoundary(beat) || !script.reader.visualCells(beat).length) return RECORD_UNCHANGED;
    const items = script.reader.visualItems(beat), view = nativeCellView(items), claims = script.reader.brollClaims();
    const lines = brollMarkerLines(view.runs);
    if (!lines.length) return RECORD_UNCHANGED;
    const root = script.roots.shots;
    const candidates = brollNameJoins(view.runs, id => {
      if (!id) return true;
      const claim = claims.get(id);
      if (claim) return claim.state !== "removed";
      const record = target(root, id);
      if (!(record instanceof Y.Map) || stored(record, "origin") !== "script") return false;
      const name = stored(record, "name");
      return typeof name === "string" && !!name;
    });
    const joins = new Map([...candidates].filter(([, { from, to }]) =>
      nativeStoredOffset(view, to) - nativeStoredOffset(view, from) === to - from));
    const solo = "strandCells" in script && script.standalone;
    if (!solo && !joins.size && !lines.some(({ marker }) => !marker.key || claims.get(marker.id)?.state === "unnamed")) return RECORD_UNCHANGED;
    const found = brollInCell(inlineBrollNames(view.runs, joins)), rows = script.reader.rows();
    if (requested && (!nativeRecordId(requested.id) || !lines[requested.ordinal] || lines[requested.ordinal]?.marker.key
      || found[requested.ordinal]?.name !== requested.name)) return refuseRecord("anchor");
    const { readers, plainTextOf } = nativeRegistryProduction(rows);
    const row = rows.find(row => row.id === beat), order = slots(root, true);
    if (!order) return refuseRecord("stored");
    let rank = order.at(-1)?.rank ?? null;
    const writes: Write[] = [], splices: Write[] = [], names: Write[] = [], named: string[] = [];
    const anchors = solo
      ? planBrollAnchorsInState(script.reader.document(), readers, { id: () => "", docId: () => "" }) : null;
    const writer = mintNativeId(script.doc, "");
    for (const [ordinal, { line, marker }] of lines.entries()) {
      if (requested && ordinal !== requested.ordinal) continue;
      const shot = found[ordinal], source = view.text.slice(line.start, line.end);
      const join = joins.get(line.start);
      const breakRange = join && visualRange(script, beat, nativeStoredOffset(view, join.from),
        nativeStoredOffset(view, join.blankEnd > join.from + 1 ? join.after : join.to));
      if (join && !breakRange) return refuseRecord("anchor");
      const existing = anchors?.[brollLineKey(beat, ordinal)];
      if (marker.key) {
        if (existing && existing !== marker.id) {
          const first = nativeStoredOffset(view, marker.key.pos);
          const range = visualRange(script, beat, first, first + 1);
          if (!range) return refuseRecord("anchor");
          const { text, base } = range;
          const replacement = prepareNativeRuns([{ atom: "broll", id: existing, text: marker.key.text, marks: marker.key.marks }]);
          if (!replacement) return refuseRecord("stored");
          splices.push(() => {
            text.delete(base + first, 1);
            writeNativeRuns(script.doc, text, base + first, replacement, null);
          });
          continue;
        }
        if ((claims.get(marker.id)?.state === "unnamed" || solo && root.has(marker.id)) && shot?.name) {
          const record = target(root, marker.id);
          if (!(record instanceof Y.Map)) return record;
          if (solo && !stored(record, "name")) named.push(marker.id);
          if (!planFields(solo ? names : writes, record, { name: shot.name, desc: shot.desc })) return refuseRecord("stored");
        }
        if (join && breakRange) splices.push(() => {
          const from = deleteNativeBrollBreak(breakRange.text, items, view, join, breakRange.base);
          if (join.space) breakRange.text.insert(from, " ", {});
        });
        continue;
      }
      const match = BROLL_MARKER_RE.exec(source);
      if (!match) continue;
      const first = nativeStoredOffset(view, line.start);
      const last = nativeStoredOffset(view, line.start + match[0].trimEnd().length);
      const range = visualRange(script, beat, first, last);
      if (!range) return refuseRecord("anchor");
      const { text, base } = range, from = base + first, until = base + last;
      const priorMarker = nativeBrollMarkerAt(items, last - 1);
      let markerSource = priorMarker;
      if (!markerSource) {
        const point = Y.createRelativePositionFromTypeIndex(text, until - 1).item;
        if (!point) continue;
        markerSource = `${point.client.toString(36)}-${point.clock.toString(36)}`;
      }
      if (requested && existing && existing !== requested.id) return refuseRecord("anchor");
      const id = existing || requested?.id || (solo ? "bs" + mintNativeTagId(script.doc, ordinal).slice(2).replace("-", "")
        : `bs-visual-${markerSource}-${writer}-${ordinal.toString(36)}`);
      if (!existing && root.has(id)) return refuseRecord("taken");
      if (!existing) {
        rank = nativeRankBetween(rank, null);
        appendShot(writes, root, id, { ...defaults("shots"), origin: "script", name: shot?.name ?? "", desc: shot?.desc ?? "",
          audioRef: brollSeedRef(row, plainTextOf), location: brollSeedLocation(row, readers) }, rank);
        writes.push(() => { root.get(id)?.set(NATIVE_BROLL_SOURCE, markerSource); });
      }
      splices.push(() => {
        if (join && breakRange) deleteNativeBrollBreak(breakRange.text, items, view, join, breakRange.base);
        const gap = match[0] === match[0].trimEnd();
        const embed = { k: id, label: (match[1] ?? "") + (match[2] ?? ""), [NATIVE_BROLL_SOURCE]: markerSource };
        if ("strandCells" in script) {
          text.insertEmbed(from, gap ? { ...embed, gap } : embed, {});
          if (gap) text.insert(from + 1, " ", {});
          text.delete(from + (gap ? 2 : 1), until - from);
        } else {
          if (gap) text.insert(until, " ", { [NATIVE_BROLL_GAP]: id });
          if (!priorMarker) writeNativeBrollMarker(script.doc, text, until - 1, markerSource);
          text.insertEmbed(from, embed, {});
          text.delete(from + 1, until - from);
        }
      });
    }
    const steps = !keepsRedo && splices.length + writes.length > 0;
    if (!steps && !names.length) return RECORD_UNCHANGED;
    script.prepareWrite?.();
    if (names.length) script.doc.transact(() => { runWrites(names); }, SHOT_NAME_ORIGIN);
    if (named.length && "strandCells" in script) script.shotsNamed?.(named);
    if (!steps) return RECORD_WRITTEN;
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      runWrites(splices.reverse());
      runWrites(writes);
      if (encoded) writeNativeEditStamp(script, beat, encoded);
      return RECORD_WRITTEN;
    }, script.origin);
  });
}

export function followNativeShotNames<Step extends object>(script: NativeEditingScript, namedAt: Map<string, Step>, steps: readonly Step[]): void {
  const writes: Write[] = [], seen = new Set<string>(), latest = steps.at(-1);
  for (const { visual } of script.reader.rows()) for (const { id, name, desc } of brollInCell(visual)) {
    const record = script.roots.shots.get(id);
    if (seen.has(id) || !(record instanceof Y.Map) || record.get("removed") === true) continue;
    const kept = !!stored(record, "name"), step = namedAt.get(id), undone = !!step && !steps.includes(step);
    // why: a name deleted by hand keeps its shot's details, so only Undo of the typing that gave the name empties it
    if (name ? !kept && !step : !kept || !undone) continue;
    if (name && undone && latest) namedAt.set(id, latest);
    seen.add(id);
    planFields(writes, record, { name, desc });
  }
  if (writes.length) script.doc.transact(() => { runWrites(writes); }, SHOT_NAME_ORIGIN);
}

function planNew(script: NativeEditingScript, writes: Write[], collection: Collection, fields: Fields): string | Refused {
  const root = script.roots[collection], order = slots(root, true);
  if (!order) return refuseRecord("stored");
  const id = collection === "tags" ? mintNativeTagId(script.doc) : mintNativeId(script.doc, collection === "people" ? "p" : "bs");
  if (root.has(id)) return refuseRecord("taken");
  const rank = nativeRankBetween(order.at(-1)?.rank ?? null, null);
  if (collection === "shots") appendShot(writes, root, id, fields, rank);
  else if (collection === "tags") appendTag(script, writes, id, fields, rank);
  else append(writes, root, id, fields, rank);
  return id;
}

function appendTag(script: NativeEditingScript, writes: Write[], id: string, fields: Fields, rank: string): void {
  if (fields.path === "") {
    const rest = { ...fields };
    delete rest.path;
    append(writes, script.roots.tags, id, rest, rank);
  } else append(writes, script.roots.tags, id, fields, rank);
  writes.push(() => { script.roots.tagKeys.set(id, registryKey(String(fields.cat), fields.name)); });
}

function tagAppender(script: NativeEditingScript, writes: Write[], last: string | null, first = 0): (fields: Fields) => string | Refused {
  const root = script.roots.tags;
  let rank = last, offset = first;
  return fields => {
    const id = mintNativeTagId(script.doc, offset++);
    if (root.has(id)) return refuseRecord("taken");
    rank = nativeRankBetween(rank, null);
    appendTag(script, writes, id, fields, rank);
    return id;
  };
}

function planCreatedTagFields(writes: Write[], root: Root, id: string, fields: Fields): void {
  const initial: Fields = NATIVE_TAG_FIELDS;
  for (const [field, value] of Object.entries(fields)) {
    if (sameNativeValue(initial[field], value)) continue;
    const key = nativeFieldKey(field), encoded = encodeNativeValue(value);
    writes.push(() => { root.get(id)?.set(key, encoded); });
  }
}

function namedTag(document: DocumentShape, cat: unknown, name: unknown): DocumentTag | undefined {
  return document.productionTags.find(tag => tag?.cat === cat && normalizeTagName(tag?.name) === normalizeTagName(name)) ?? undefined;
}

function tagTargets(script: NativeEditingScript, ids: readonly string[]): readonly string[] {
  return [...new Set(ids.flatMap(id => script.reader.tagGroup(id) ?? [id]))];
}

function shotTargets(script: NativeEditingScript, ids: readonly string[]): readonly string[] {
  const claims = script.reader.brollClaims();
  const sources = new Set(ids.flatMap(id => claims.get(id)?.source ?? []));
  if (!sources.size) return ids;
  const living = [...claims].filter(([, claim]) => claim.state === "named" && sources.has(claim.source));
  const matched = new Set(living.map(([, claim]) => claim.source));
  return [...ids.filter(id => !matched.has(claims.get(id)?.source ?? "")), ...living.map(([id]) => id).sort()];
}

function projectedTagIds(script: NativeEditingScript, document: DocumentShape): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const tag of document.productionTags) if (tag?.id) {
    const map = script.roots.tags.get(tag.id);
    if (!(map instanceof Y.Map) || map.get("removed") === true) ids.add(tag.id);
  }
  return ids;
}

function defaults(collection: Collection): Fields {
  if (collection === "people") return {};
  if (collection === "tags") return { owner: "", notes: "", status: "needed" };
  return Object.fromEntries(Object.entries(newBrollShot("", { origin: "list" })).filter(([field]) => field !== "id"));
}

function allowed(script: NativeEditingScript, collection: Collection, fields: Fields, document: DocumentShape, creating: boolean): boolean {
  for (const [key, value] of Object.entries(fields)) {
    if (key === "name" && trimmed(value, collection === "people" ? PERSON_NAME_MAX : collection === "tags" ? 80 : BROLL_NAME_MAX)) continue;
    if (collection === "people") return false;
    if (key === "owner" && (value === "" || document.people.some(person => person.id === value))) continue;
    if (key === "notes" && typeof value === "string" && cappedLongText(plainText(value), BROLL_TEXT_MAX) === value) continue;
    if (collection === "tags") {
      if (key === "path" && typeof value === "string" && cappedText(value, PATH_MAX) === value) continue;
      if (key === "cat" && creating && tagCategoryId(value) || key === "status" && tagStatusId(value)) continue;
      return false;
    }
    if (key === "status" && brollStatusId(value) || key === "reshoot" && typeof value === "boolean") continue;
    if (key === "origin" && creating && (value === "list" || value === "script")) continue;
    if (key === "location" && typeof value === "string" && cappedText(value, 80) === value) continue;
    if ((key === "desc" || key === "audioRef") && typeof value === "string" && cappedLongText(plainText(value), BROLL_TEXT_MAX) === value) continue;
    if (key === "props" && Array.isArray(value)) {
      const normalized = normalizeBrollProps(value, document.productionTags), projected = projectedTagIds(script, document);
      if (sameNativeValue(value, normalized) && normalized.every(prop => !projected.has(prop.id))) continue;
    }
    return false;
  }
  return true;
}

export interface NativePastedProduction {
  readonly people: readonly DocumentShape["people"][number][];
  readonly tags: readonly (DocumentTag | null | undefined)[];
  readonly shots: readonly DocumentShot[];
}

export function planNativePastedProduction(script: NativeEditingScript, input: NativePastedProduction, writes: Write[]) {
  if (!input || ![input.people, input.tags, input.shots].every(Array.isArray)) return null;
  const existing = script.reader.document(), roots = script.roots;
  const document = { ...existing, people: [...existing.people], productionTags: [...existing.productionTags] };
  const owners = new Map<string, string>(), tags = new Map<string, string>(), shots = new Map<string, string>();
  const peopleOrder = input.people.length ? slots(roots.people, true) : [];
  const tagOrder = input.tags.length ? slots(roots.tags, true) : [];
  const shotOrder = input.shots.length ? slots(roots.shots, true) : [];
  if (!peopleOrder || !tagOrder || !shotOrder) return null;
  let rank = peopleOrder.at(-1)?.rank ?? null;
  const personPrefix = mintNativeId(script.doc, "p");
  for (const person of input.people) {
    if (!person) return null;
    const { id, ...fields } = person;
    if (!nativeRecordId(id) || owners.has(id) || existing.people.some(item => item.id === id) || !fields.name ||
      !allowed(script, "people", fields, document, true) ||
      document.people.some(item => normalizeTagName(item.name) === normalizeTagName(fields.name))) return null;
    const fresh = "strandCells" in script && script.standalone ? id : personPrefix + "-" + owners.size.toString(36);
    if (roots.people.has(fresh)) return null;
    owners.set(id, fresh);
    rank = nativeRankBetween(rank, null);
    append(writes, roots.people, fresh, fields, rank);
    document.people.push({ id: fresh, name: fields.name });
  }
  rank = tagOrder.at(-1)?.rank ?? null;
  for (const tag of input.tags) {
    if (!tag) return null;
    const { id, cat, name, owner = "", ...details } = tag;
    const fields = { ...details, owner: owners.get(owner) ?? owner };
    if (!isTagId(id) || tags.has(id) || existing.productionTags.some(item => item?.id === id) ||
      !allowed(script, "tags", { cat, name, ...fields }, document, true) || namedTag(document, cat, name)) return null;
    const fresh = mintNativeTagId(script.doc, tags.size);
    if (roots.tags.has(fresh)) return null;
    tags.set(id, fresh);
    rank = nativeRankBetween(rank, null);
    const entries: Write[] = [];
    appendTag(script, entries, fresh, { ...defaults("tags"), cat, name }, rank);
    if ("strandCells" in script && script.standalone) writes.push(...entries);
    else writes.push(() => writeNativeTagRecord(script, name, () => { runWrites(entries); return roots.tags.get(fresh); }));
    planCreatedTagFields(writes, roots.tags, fresh, fields);
    document.productionTags.push(tag);
  }
  const projected = projectedTagIds(script, existing);
  const propIds = new Set(document.productionTags.flatMap(tag => tag?.cat === "prop" && tag.id && !projected.has(tag.id) ? [tag.id] : []));
  rank = shotOrder.at(-1)?.rank ?? null;
  const prefix = mintNativeId(script.doc, "bs");
  const hasControl = (value: string): boolean => {
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31)) return true;
    }
    return false;
  };
  const scriptShotName = (value: unknown): value is string => typeof value === "string" && value !== "" && !hasControl(value) && cappedName(value, BROLL_NAME_MAX) === value;
  const scriptShotLong = (value: unknown): value is string => typeof value === "string" && !hasControl(value) && cappedLongText(value, BROLL_TEXT_MAX) === value;
  for (const shot of input.shots) {
    if (!shot) return null;
    const { id, props = [], owner = "", ...rest } = shot;
    const fields = { ...rest, owner: owners.get(owner) ?? owner };
    const normalized = normalizeBrollProps(props, document.productionTags);
    const checked = {
      ...fields,
      ...(scriptShotName(fields.name) ? { name: "x" } : {}),
      ...(fields.desc !== undefined && scriptShotLong(fields.desc) ? { desc: "" } : {}),
      ...(fields.audioRef !== undefined && scriptShotLong(fields.audioRef) ? { audioRef: "" } : {})
    };
    if (!nativeRecordId(id) || shots.has(id) || fields.origin !== "script" ||
      !scriptShotName(fields.name) || !allowed(script, "shots", checked, document, true) ||
      !sameNativeValue(props, normalized) || normalized.some(prop => prop.id && !propIds.has(prop.id))) return null;
    if (roots.shots.has(id) && !(target(roots.shots, id, true) instanceof Y.Map)) return null;
    const fresh = "strandCells" in script && script.standalone && !roots.shots.has(id) ? id : prefix + "-" + shots.size.toString(36);
    if (roots.shots.has(fresh)) return null;
    shots.set(id, fresh);
    rank = nativeRankBetween(rank, null);
    appendShot(writes, roots.shots, fresh, { ...fields,
      props: normalized.map(prop => ({ ...prop, id: tags.get(prop.id) ?? prop.id })) }, rank);
  }
  return shots;
}

function ownerFields(script: NativeEditingScript, writes: Write[], fields: Fields, name: unknown, document: DocumentShape): Fields | Refused {
  if (!trimmed(name, PERSON_NAME_MAX) || Object.hasOwn(fields, "owner")) return refuseRecord("value");
  const known = document.people.find(person => normalizeTagName(person.name) === normalizeTagName(name));
  const id = known?.id ?? planNew(script, writes, "people", { name });
  return typeof id === "string" ? { ...fields, owner: id } : id;
}

function shotFieldsSurvive(script: NativeEditingScript, document: DocumentShape, ids: ReadonlySet<string>): boolean {
  const plan = nativeShotLinePlan(document, script.reader.rows());
  return !plan.rename.some(change => ids.has(document.brollShots[change.at]?.id ?? ""));
}

function create(script: NativeEditingScript, collection: Collection, request: Fields, ownerName: unknown, entries: Write[]): RegistryPlan {
  const document = script.reader.document();
  if (!Object.hasOwn(request, "name") || collection === "tags" && !Object.hasOwn(request, "cat") ||
      !allowed(script, collection, request, document, true) || collection === "people" && ownerName !== undefined) return refuseRecord("value");
  if (collection === "people" && document.people.some(person => normalizeTagName(person.name) === normalizeTagName(request.name)) ||
      collection === "tags" && namedTag(document, request.cat, request.name)) return RECORD_UNCHANGED;
  const writes: Write[] = [], fields = { ...defaults(collection), ...request };
  const owned = ownerName === undefined ? fields : ownerFields(script, writes, request, ownerName, document);
  if ("kind" in owned) return owned as Refused;
  const id = planNew(script, collection === "tags" ? entries : writes, collection, { ...fields, ...owned });
  if (typeof id !== "string") return id;
  if (collection === "shots" && !shotFieldsSurvive(script, { ...document, brollShots: [...document.brollShots, newBrollShot(id, { ...fields, ...owned })] }, new Set([id]))) {
    return refuseRecord("value");
  }
  return planWrites(writes, id);
}

function checkRename(script: NativeEditingScript, collection: Collection, map: RecordMap, id: string, fields: Fields, document: DocumentShape): Refused | null {
  const name = stored(map, "name", "");
  if (typeof name !== "string") return refuseRecord("stored");
  if (collection === "shots" || !("name" in fields) || fields.name === name) return null;
  if (collection === "people") return document.people.some(person => person.id !== id && normalizeTagName(person.name) === normalizeTagName(fields.name))
    ? refuseRecord("value") : null;
  const cat = stored(map, "cat"), next = namedTag(document, cat, fields.name);
  if (!tagCategoryId(cat)) return refuseRecord("stored");
  if (isRuledTagCategory(cat)) return null;
  const canonical = script.reader.tagGroup(id)?.[0] ?? id;
  if (next && next.id !== canonical || nativeTagNamesInRows(script.reader.rows()).has(registryKey(String(cat), name))) return refuseRecord("value");
  return null;
}

function occurrenceOf(value: unknown): TagRenameOccurrence | null {
  if (!recordBag(value)) return null;
  const { rowId, field, ordinal, before, edited, original, offset } = value;
  if (offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)) return null;
  if (original !== undefined && typeof original !== "string") return null;
  if (!nativeRecordId(rowId) || field !== "visualText" && field !== "audioText" || typeof ordinal !== "number" ||
    !Number.isSafeInteger(ordinal) || ordinal < 0) return null;
  if (!Array.isArray(before) || !Array.isArray(edited) || !prepareNativeRuns(before) || !prepareNativeRuns(edited)) return null;
  return { rowId, field, ordinal, before, edited, ...(offset !== undefined && { offset }), ...(original !== undefined && { original }) };
}

function planRuledRename(script: NativeEditingScript, id: string, fields: Fields, document: DocumentShape, writes: Write[], entries: Write[],
  occurrence: TagRenameOccurrence | null, attribution: unknown): Refused | NativeTagRenameRefusal | { readonly merged: boolean; readonly renamed: NativeTagRenameDone } | null {
  if (!Object.hasOwn(fields, "name")) return null;
  const group = script.reader.tagGroup(id) ?? [id], canonical = group[0] ?? id;
  const map = target(script.roots.tags, canonical);
  if (!(map instanceof Y.Map)) return map;
  const cat = stored(map, "cat"), name = stored(map, "name", "");
  if (!isRuledTagCategory(cat) || typeof name !== "string" || fields.name === name) return occurrence ? refuseRecord("value") : null;
  const into = namedTag(document, cat, fields.name), merged = !!into && into.id !== canonical;
  if (merged && (Object.keys(fields).length > 1 || occurrence)) return refuseRecord("value");
  const shown = document.productionTags.find(tag => tag?.id === canonical)?.name ?? name;
  const next = merged && into ? into.name : String(fields.name);
  const text = planNativeTagRenameText(script, document.productionTags, String(cat), shown, next, occurrence ?? undefined);
  if (typeof text === "string") return refuseRecord(text);
  if ("blocked" in text) return Object.freeze({ kind: "refused", reason: "value", blocked: text.blocked });
  for (const step of text.steps) {
    const outer = namedTag(document, step.cat, step.from);
    for (const member of outer?.id ? script.reader.tagGroup(outer.id) ?? [outer.id] : []) {
      const record = script.roots.tags.get(member);
      if (!(record instanceof Y.Map) || record.get("removed") === true) continue;
      if (!planFields(writes, record, { name: step.to })) return refuseRecord("stored");
    }
  }
  if (merged && into) {
    for (const member of group) {
      const record = target(script.roots.tags, member);
      if (!(record instanceof Y.Map)) return record;
      writes.push(() => { record.set("mergedInto", into.id); record.set("removed", true); });
    }
    const refusal = planMergedFields(script, document.productionTags.find(tag => tag?.id === canonical) ?? undefined, into, group, document, writes, entries);
    if (refusal) return refusal;
  }
  const locations = new Map(text.steps.filter(step => step.cat === "location").map(step => [normalizeTagName(step.from), step.to]));
  if (cat === "location") locations.set(normalizeTagName(shown), next);
  if (locations.size) {
    for (const shot of document.brollShots) {
      const location = locations.get(normalizeTagName(shot.location));
      if (location === undefined || location === shot.location) continue;
      for (const id of shotTargets(script, [shot.id])) {
        const record = target(script.roots.shots, id);
        if (!(record instanceof Y.Map)) return record;
        if (!planFields(writes, record, { location })) return refuseRecord("stored");
      }
    }
  }
  const stamp = encodeNativeEditStamp(attribution as NativeEditStamp | undefined);
  if (stamp === null) return refuseRecord("value");
  writes.push(...text.writes);
  if (stamp) for (const row of text.rows) writes.push(() => writeNativeEditStamp(script, row, stamp));
  return { merged, renamed: Object.freeze({ updated: text.updated, steps: text.steps }) };
}

function planMergedFields(script: NativeEditingScript, from: DocumentTag | undefined, into: DocumentTag, group: readonly string[],
  document: DocumentShape, writes: Write[], entries: Write[]): Refused | null {
  if (!from || !into.id) return null;
  const { fields, unmergedEdits } = mergedTagDetails(into, from);
  const keepUnmerged = (id: string) => {
    for (const field of nativeTagFields) {
      const values = unmergedEdits.flatMap(edit => edit.field === field ? [edit.value] : []);
      const held = into.unmergedEdits?.filter(edit => edit.field === field).map(edit => edit.value) ?? [];
      // why: setting a field clears its unmerged edits, so the kept item's own are written again too
      if (Object.hasOwn(fields, field) ? !values.length : values.every(value => held.includes(value))) continue;
      writes.push(() => { script.roots.tags.get(id)?.set(nativeTagAlternativesKey(field), values); });
    }
  };
  const kept = document.productionTags.filter(tag => !tag?.id || !group.includes(tag.id));
  const moved = (toId: string) => brollPropsRenamed({ brollShots: document.brollShots, productionTags: kept }, from.id,
    from.cat === "prop" ? from.name : "", toId, into.name);
  const live = script.roots.tags.get(into.id);
  let shots = moved(into.id);
  if (live instanceof Y.Map && live.get("removed") !== true) {
    const refusal = Object.keys(fields).length ? planTagFields(script, into.id, fields, false, document, writes) : null;
    if (refusal) return refusal;
    keepUnmerged(into.id);
  } else if (Object.keys(fields).length || unmergedEdits.length || shots.length) {
    const order = slots(script.roots.tags, true);
    if (!order) return refuseRecord("stored");
    const created = tagAppender(script, entries, order.at(-1)?.rank ?? null)({ ...defaults("tags"), cat: into.cat, name: into.name });
    if (typeof created !== "string") return created;
    planCreatedTagFields(writes, script.roots.tags, created, fields);
    keepUnmerged(created);
    shots = moved(created);
  }
  for (const change of shots) {
    const shot = document.brollShots[change.at];
    for (const id of shot ? shotTargets(script, [shot.id]) : []) {
      const map = target(script.roots.shots, id);
      if (!(map instanceof Y.Map)) return map;
      const list = prepareNativeShotProps(map, document.productionTags, ref => script.reader.tagGroup(ref));
      if (list) list.replace(writes, change.props);
      else writes.push(() => { map.set(NATIVE_SHOT_PROPS, newNativeShotProps(change.props)); });
    }
  }
  return null;
}

function planTagFields(script: NativeEditingScript, id: string, fields: Fields, cycle: boolean, document: DocumentShape, writes: Write[]): Refused | null {
  const group = script.reader.tagGroup(id);
  const shown = cycle && group ? document.productionTags.find(tag => tag?.id === group[0])?.status : undefined;
  const maps: RecordMap[] = [];
  let requested = fields;
  for (const member of group ?? [id]) {
    const map = target(script.roots.tags, member);
    if (!(map instanceof Y.Map)) return map;
    const rename = checkRename(script, "tags", map, member, fields, document);
    if (rename) return rename;
    const before = cycle ? stored(map, "status", TAG_STATUS_IDS[0]) : undefined;
    if (cycle && !tagStatusId(before)) return refuseRecord("stored");
    if (cycle) requested = { ...fields, status: nextTagStatus(shown ?? before) };
    maps.push(map);
    if (Object.hasOwn(fields, "name") && !planFields(writes, map, { name: fields.name })) return refuseRecord("stored");
  }
  for (const field of nativeTagFields) {
    if (!Object.hasOwn(requested, field)) continue;
    const key = nativeFieldKey(field), value = requested[field];
    const alternatives = maps.map(map => storedNativeTagAlternatives(map).some(edit => edit.field === field));
    if (maps.some(map => map.has(key) && !decodeNativeValue(map.get(key)))) return refuseRecord("stored");
    if (!alternatives.some(Boolean) && maps.every(map => sameNativeValue(stored(map, field, NATIVE_TAG_FIELDS[field]), value))) continue;
    const counter = maps.reduce((highest, map) => Math.max(highest, nativeTagCounter(map, field)), 0) + 1;
    if (!Number.isSafeInteger(counter)) return refuseRecord("stored");
    for (const [index, map] of maps.entries()) writes.push(() => {
      if (field === "path" && value === "") map.delete(key);
      else map.set(key, encodeNativeValue(value));
      map.set(nativeTagCounterKey(field), counter);
      if (alternatives[index]) map.set(nativeTagAlternativesKey(field), []);
    });
  }
  return null;
}

function set(script: NativeEditingScript, collection: Collection, ids: readonly string[], request: Fields, entries: Write[], ownerName?: unknown, cycle = false,
  occurrence: TagRenameOccurrence | null = null, attribution?: unknown): RegistryPlan {
  const document = script.reader.document(), writes: Write[] = [];
  if (!allowed(script, collection, request, document, false) || collection === "people" && ownerName !== undefined) return refuseRecord("value");
  if (occurrence && (collection !== "tags" || ids.length !== 1 || ownerName !== undefined || Object.keys(request).join() !== "name")) return refuseRecord("value");
  if (!ids.length) return RECORD_UNCHANGED;
  if (ids.length > 1 && "name" in request) return refuseRecord("value");
  if (collection === "shots" && ("name" in request || "desc" in request)) {
    const selected = new Set(ids);
    const shots = document.brollShots.map(shot => selected.has(shot.id) ? { ...shot, ...request } : shot);
    if (!shotFieldsSurvive(script, { ...document, brollShots: shots }, selected)) return refuseRecord("value");
  }
  const owned = ownerName === undefined ? request : ownerFields(script, writes, request, ownerName, document);
  if ("kind" in owned) return owned as Refused;
  if (collection === "tags") {
    const targets = new Set(ids.map(id => script.reader.tagGroup(id)?.[0] ?? id));
    let renamed: NativeTagRenameDone | null = null;
    for (const id of targets) {
      const rename = planRuledRename(script, id, owned, document, writes, entries, occurrence, attribution);
      if (rename && "kind" in rename) return rename;
      if (rename) renamed = rename.renamed;
      if (rename?.merged) continue;
      const refusal = planTagFields(script, id, owned, cycle, document, writes);
      if (refusal) return refusal;
    }
    return renamed && writes.length ? { writes, result: Object.freeze({ kind: "written", renamed }) } : planWrites(writes);
  }
  for (const id of collection === "shots" ? shotTargets(script, ids) : ids) {
    const map = target(script.roots[collection], id);
    if (!(map instanceof Y.Map)) return map;
    const rename = checkRename(script, collection, map, id, owned, document);
    if (rename) return rename;
    const { props, ...ordinary } = owned;
    if (!planFields(writes, map, ordinary)) return refuseRecord("stored");
    if (props !== undefined) {
      const list = prepareNativeShotProps(map, document.productionTags, id => script.reader.tagGroup(id));
      const requested = props as BrollProp[];
      if (list) list.replace(writes, requested);
      else writes.push(() => { map.set(NATIVE_SHOT_PROPS, newNativeShotProps(requested)); });
      if (map.has(OBSOLETE_SHOT_PROPS)) writes.push(() => { map.delete(OBSOLETE_SHOT_PROPS); });
    }
  }
  return planWrites(writes);
}

function updateTags(script: NativeEditingScript, tags: unknown, fields: unknown, ownerName: unknown, cycle: unknown, entries: Write[]): RegistryPlan {
  if (!Array.isArray(tags) || !recordBag(fields) || cycle !== undefined && cycle !== true ||
      Object.hasOwn(fields, "name") || cycle && Object.hasOwn(fields, "status")) return refuseRecord("value");
  const document = script.reader.document(), writes: Write[] = [], identities = new Set<string>();
  if (!allowed(script, "tags", fields, document, false)) return refuseRecord("value");
  if (!tags.length) return RECORD_UNCHANGED;
  const owned = ownerName === undefined ? fields : ownerFields(script, writes, fields, ownerName, document);
  if ("kind" in owned) return owned as Refused;
  const root = script.roots.tags;
  let add: ReturnType<typeof tagAppender> | null = null;
  for (const ref of tags as unknown[]) {
    if (!recordBag(ref) || !tagCategoryId(ref.cat) || !trimmed(ref.name, 80)) return refuseRecord("value");
    const cat = String(ref.cat), name = ref.name, key = registryKey(cat, name);
    if (identities.has(key)) return refuseRecord("value");
    identities.add(key);
    const tag = namedTag(document, cat, name);
    if (tag && !isTagId(tag.id)) return refuseRecord("stored");
    const id = tag?.id;
    const existing = id ? root.get(id) : undefined;
    if (id && root.has(id) && (!(existing instanceof Y.Map) || existing.get("removed") !== true)) {
      const refusal = planTagFields(script, id, owned, cycle === true, document, writes);
      if (refusal) return refusal;
      continue;
    }
    if (!add) {
      const order = slots(root, true);
      if (!order) return refuseRecord("stored");
      add = tagAppender(script, entries, order.at(-1)?.rank ?? null);
    }
    const created = add({ ...defaults("tags"), cat, name });
    if (typeof created !== "string") return created;
    planCreatedTagFields(writes, root, created, { ...owned, ...(cycle ? { status: nextTagStatus("needed") } : {}) });
  }
  return planWrites(writes);
}

function tagPlaceOf(value: unknown): NativeTagPlace | null {
  if (!recordBag(value)) return null;
  const { cat, name, rowId, field, ordinal } = value;
  if (!tagCategoryId(cat) || isRuledTagCategory(cat) || !trimmed(name, 80) || !nativeRecordId(rowId) ||
      field !== "visualText" && field !== "audioText" || typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal < 0) return null;
  return { cat: String(cat), name, rowId, visual: field === "visualText", ordinal };
}

function updatePlaces(script: NativeEditingScript, change: Fields, entries: Write[]): RegistryPlan {
  const { places, tags, fields, ownerName, cycle } = change;
  if (!Array.isArray(places) || !Array.isArray(tags) || !recordBag(fields) || Object.hasOwn(fields, "name") ||
      cycle !== undefined && cycle !== true || cycle && Object.hasOwn(fields, "status")) return refuseRecord("value");
  const document = script.reader.document(), seen = new Set<string>(), groups = new Map<string, NativeTagPlace[]>();
  if (!allowed(script, "tags", fields, document, false)) return refuseRecord("value");
  for (const value of places as unknown[]) {
    const place = tagPlaceOf(value);
    if (!place) return refuseRecord("value");
    const key = registryKey(place.cat, place.name), at = JSON.stringify([key, place.rowId, place.visual, place.ordinal]);
    if (seen.has(at)) return refuseRecord("value");
    seen.add(at);
    groups.set(key, [...groups.get(key) ?? [], place]);
  }
  const whole: unknown[] = [...tags as unknown[]], writes: Write[] = [], names = new Set<string>();
  const splits: { readonly place: NativeTagPlace; readonly name: string; readonly rekey: readonly Write[] }[] = [];
  for (const group of groups.values()) {
    const planned = [];
    for (const place of group) {
      const plan = planNativeTagPlace(script, place, name => names.has(registryKey(place.cat, name)) || !!namedTag(document, place.cat, name));
      if (typeof plan === "string") return refuseRecord(plan);
      names.add(registryKey(place.cat, plan.name));
      planned.push({ place, ...plan });
    }
    const { cat, name } = group[0] as NativeTagPlace;
    // why: when every place changes, the item keeps its record, so a note another person is writing on it is not lost
    if (group.length === countNativeTagPlaces(script, cat, name)) whole.push({ cat, name });
    else splits.push(...planned);
  }
  if (!splits.length) return updateTags(script, whole, fields, ownerName, cycle, entries);
  if (ownerName !== undefined && splits.length + whole.length > 1) return refuseRecord("value");
  const owned = ownerName === undefined ? fields : ownerFields(script, writes, fields, ownerName, document);
  if ("kind" in owned) return owned as Refused;
  const rest = updateTags(script, whole, fields, undefined, cycle, entries);
  if (!("writes" in rest) && rest.kind === "refused") return rest;
  const order = slots(script.roots.tags, true);
  if (!order) return refuseRecord("stored");
  const add = tagAppender(script, writes, order.at(-1)?.rank ?? null, entries.length);
  for (const { place: { cat, name, rowId, visual }, name: next, rekey } of splits) {
    const source = namedTag(document, cat, name);
    const copied: Fields = { ...NATIVE_TAG_FIELDS, ...Object.fromEntries(nativeTagFields.map(key => [key, source?.[key] ?? NATIVE_TAG_FIELDS[key]])) };
    const requested: Fields = cycle ? { ...owned, status: nextTagStatus(copied.status) } : owned;
    const changed = nativeTagFields.filter(key => Object.hasOwn(requested, key) && !sameNativeValue(copied[key], requested[key]));
    if (!changed.length) continue;
    const id = add({ ...copied, ...requested, cat, name: next });
    if (typeof id !== "string") return id;
    writes.push(() => {
      const record = script.roots.tags.get(id);
      record?.set(NATIVE_TAG_COPIED, true);
      for (const key of changed) record?.set(nativeTagCounterKey(key), 1);
    }, ...rekey);
    if ("strandCells" in script) script.preserveTagSource?.(rowId, visual);
  }
  return planWrites([...writes, ..."writes" in rest ? rest.writes : []]);
}

function untagPlace(script: NativeEditingScript, value: unknown, attribution: unknown): RegistryPlan {
  const place = tagPlaceOf(value), encoded = attribution === undefined ? undefined : encodeNativeEditStamp(attribution as NativeEditStamp);
  if (!place || encoded === null) return refuseRecord("value");
  const plan = planNativeTagPlace(script, place, () => false);
  if (typeof plan === "string") return refuseRecord(plan);
  const writes: Write[] = [...plan.clear];
  if (encoded) writes.push(() => writeNativeEditStamp(script, place.rowId, encoded));
  if ("strandCells" in script) {
    script.preserveTagSource?.(place.rowId, place.visual);
    if (script.syncVisualOwners) writes.push(() => script.syncVisualOwners?.([place.rowId]));
  }
  return planWrites(writes);
}

// why: an effect is done once per beat, so a new mention of one already under way starts as its own, still needed
export function nativePlaceTagName(script: NativeEditingScript, cat: string, name: string): string {
  const prior = isPlaceCategory(cat) ? namedTag(script.reader.document(), cat, name) : null;
  if (!prior || (prior.status ?? "needed") === "needed" || !countNativeTagPlaces(script, cat, name)) return name;
  return tagPlaceName(cat, prior.name, mintNativeId(script.doc, "t"));
}

export function planNativeProductionTag(script: NativeEditingScript, cat: string, name: string, like = name): (() => RecordMap | undefined) | Refused | null {
  if (!tagCategoryId(cat) || !trimmed(name, 80)) return refuseRecord("value");
  const prior = namedTag(script.reader.document(), cat, name);
  const existing = prior?.id ? script.roots.tags.get(prior.id) : undefined;
  if (existing !== undefined) {
    if (!(existing instanceof Y.Map)) return refuseRecord("stored");
    if (existing.get("removed") !== true) return null;
  }
  const writes: Write[] = [], source = like === name ? null : namedTag(script.reader.document(), cat, like);
  const id = planNew(script, writes, "tags", { ...defaults("tags"), cat, name });
  if (typeof id !== "string") return id;
  if (source) planCreatedTagFields(writes, script.roots.tags, id, { owner: source.owner ?? "", notes: source.notes ?? "", ...(source.path ? { path: source.path } : {}) });
  return () => { runWrites(writes); return script.roots.tags.get(id); };
}

function removeOrRestore(script: NativeEditingScript, collection: Collection, ids: readonly string[], restore: boolean): RegistryPlan {
  const writes: Write[] = [];
  const root = script.roots[collection];
  const names = restore && collection === "people" ? new Set([...root.values()].flatMap(map =>
    map instanceof Y.Map && map.get("removed") !== true ? [normalizeTagName(stored(map, "name"))] : [])) : null;
  const targets = restore ? ids : collection === "tags" ? tagTargets(script, ids) : collection === "shots" ? shotTargets(script, ids) : ids;
  for (const id of targets) {
    const map = target(script.roots[collection], id, restore);
    if (!(map instanceof Y.Map)) return map;
    if (names) {
      const name = stored(map, "name", "");
      if (typeof name !== "string") return refuseRecord("stored");
      const key = normalizeTagName(name);
      if (key) {
        if (names.has(key)) return refuseRecord("value");
        names.add(key);
      }
    }
    writes.push(() => { if (restore) map.delete("removed"); else map.set("removed", true); });
  }
  return planWrites(writes);
}

// why: removing a tag's labels from the script, and deleting the entries with them, is one write and one Undo step
function untag(script: NativeEditingScript, tags: unknown, ids: unknown, attribution: unknown, cuesOnly: unknown): RegistryPlan {
  const items = Array.isArray(tags) && tags.length ? tags.flatMap(tag => recordBag(tag) && tagCategoryId(tag.cat) && trimmed(tag.name, 80)
    ? [{ cat: String(tag.cat), name: tag.name }] : []) : [];
  const removed = listOf(ids, nativeRecordId), encoded = attribution === undefined ? undefined : encodeNativeEditStamp(attribution as NativeEditStamp);
  if (!items.length || items.length !== (tags as unknown[]).length || !removed || encoded === null) return refuseRecord("value");
  const removal = removed.length ? removeOrRestore(script, "tags", removed, false) : planWrites([]);
  if (!("writes" in removal)) return removal;
  const text = planNativeUntagText(script, items, cuesOnly === true);
  const stamps = encoded ? text.rows.map(row => () => writeNativeEditStamp(script, row, encoded)) : [];
  const writes = [...removal.writes, ...text.writes, ...stamps];
  if (text.rows.length && "strandCells" in script && script.syncVisualOwners) writes.push(() => script.syncVisualOwners?.(text.rows));
  return planWrites(writes);
}

function move(root: Root, id: string, before: string | null, canonical?: (id: string) => string): RegistryPlan {
  const stored = slots(root, false);
  const order = canonical ? stored?.filter(entry => entry.id === canonical(entry.id)) : stored;
  if (!order) return refuseRecord("stored");
  if (canonical) {
    id = canonical(id);
    before = before === null ? null : canonical(before);
  }
  const at = order.findIndex(entry => entry.id === id);
  if (at < 0) return refuseRecord("missing");
  const moving = order[at] as Slot;
  const next = order[at + 1]?.id ?? null, drop = before === id ? next : before;
  if (moving.rank !== null && drop === next) return RECORD_UNCHANGED;
  order.splice(at, 1);
  const to = drop === null ? order.length : order.findIndex(entry => entry.id === drop);
  if (to < 0) return refuseRecord("missing");
  const left = order[to - 1]?.rank ?? null, right = order[to]?.rank ?? null;
  const writes: Write[] = [];
  const atDrop = order[to];
  if (atDrop && atDrop.rank === left) {
    let rank = left;
    const tail = order.slice(to).findIndex(entry => entry.rank !== left), end = tail < 0 ? order.length : to + tail;
    const after = order[end]?.rank ?? null;
    for (const entry of [moving, ...order.slice(to, end)]) {
      rank = nativeRankBetween(rank, after);
      const next = rank;
      writes.push(() => { entry.map.set("rank", next); });
    }
  } else {
    const rank = nativeRankBetween(left, right);
    writes.push(() => { moving.map.set("rank", rank); });
  }
  return planWrites(writes);
}

function changeProp(script: NativeEditingScript, id: string, prop: string, kind: "addProp" | "removeProp" | "moveProp", before: string | null,
  entries: Write[]): RegistryPlan {
  const document = script.reader.document(), writes: Write[] = [];
  const targets = shotTargets(script, [id]), lists: NonNullable<ReturnType<typeof prepareNativeShotProps>>[] = [];
  for (const member of targets) {
    const shot = target(script.roots.shots, member);
    if (!(shot instanceof Y.Map)) return shot;
    const props = prepareNativeShotProps(shot, document.productionTags, ref => script.reader.tagGroup(ref));
    if (!props) return refuseRecord("stored");
    lists.push(props);
  }
  if (kind === "addProp") {
    const name = normalizeTagName(prop);
    const missing = lists.filter(props => !props.hasName(name));
    if (!missing.length) return RECORD_UNCHANGED;
    if (missing.some(props => props.damaged)) return refuseRecord("stored");
    if (missing.some(props => props.distinctCount >= BROLL_PROPS_MAX)) return refuseRecord("value");
    if (prop !== prop.trim()) return refuseRecord("value");
    const projected = projectedTagIds(script, document);
    const tag = document.productionTags.find(entry => entry?.cat === "prop" && entry.id && !projected.has(entry.id) && normalizeTagName(entry.name) === name);
    const tagId = tag?.id ?? planNew(script, entries, "tags", { ...defaults("tags"), cat: "prop", name: prop });
    if (typeof tagId !== "string") return tagId;
    if (!isTagId(tagId)) return refuseRecord("stored");
    for (const props of missing) props.add(writes, { id: tagId, name: tag?.name ?? prop });
  } else if (kind === "removeProp") {
    for (const props of lists) props.remove(writes, prop);
  } else {
    for (const [index, props] of lists.entries()) {
      const refusal = props.move(writes, prop, before);
      if (refusal && (index === 0 || refusal !== "missing")) return refuseRecord(refusal);
    }
  }
  return planWrites(writes);
}

function gear(script: NativeEditingScript, names: readonly string[], entries: Write[]): RegistryPlan {
  const refs = new Set(names.map(normalizeTagName));
  if (refs.size !== names.length) return refuseRecord("value");
  const root = script.roots.tags, order = slots(root, true);
  if (!order) return refuseRecord("stored");
  const document = script.reader.document(), used = nativeTagNamesInRows(script.reader.rows()), writes: Write[] = [];
  for (const tag of document.productionTags) {
    if (tag?.cat !== "gear" || refs.has(normalizeTagName(tag.name)) || used.has(registryKey("gear", tag.name))) continue;
    if (!tag.id) return refuseRecord("stored");
    for (const id of script.reader.tagGroup(tag.id) ?? [tag.id]) {
      const map = target(root, id);
      if (!(map instanceof Y.Map)) return map;
      writes.push(() => { map.set("removed", true); });
    }
  }
  const add = tagAppender(script, entries, order.at(-1)?.rank ?? null);
  for (const name of names) {
    if (namedTag(document, "gear", name)) continue;
    const created = add({ ...defaults("tags"), cat: "gear", name });
    if (typeof created !== "string") return created;
  }
  return planWrites(writes);
}

function renameScriptShot(script: NativeEditingScript, id: string, rowId: string, previous: string, name: string, unkeyed?: number): RegistryPlan {
  if (!script.reader.beatBoundary(rowId) || !script.reader.visualCells(rowId).length) return refuseRecord("anchor");
  const view = nativeCellView(script.reader.visualItems(rowId));
  const lines = brollMarkerLines(view.runs);
  const matches = lines.filter(({ marker }) => marker.id === id);
  const line = unkeyed === undefined ? matches[0] : lines[unkeyed];
  if (!line || (line.marker.rest ?? line.line.items).some(item => item.atom)) return refuseRecord("anchor");
  const key = line.marker.key;
  if (unkeyed === undefined) {
    if (!key || matches.length !== 1) return refuseRecord("anchor");
  } else {
    if (key || matches.length) return refuseRecord("anchor");
    const { readers } = nativeRegistryProduction(script.reader.rows());
    const plan = planBrollAnchorsInState(script.reader.document(), readers, { id: () => "", docId: () => "" });
    if (plan[brollLineKey(rowId, unkeyed)] !== id) return refuseRecord("anchor");
  }
  const current = brollFullName(line);
  if (current !== previous) return refuseRecord("anchor");
  if (current === name) return RECORD_UNCHANGED;
  const writes: Write[] = [];
  for (const member of shotTargets(script, [id])) {
    const map = target(script.roots.shots, member);
    if (!(map instanceof Y.Map)) return refuseRecord("anchor");
    if (!planFields(writes, map, { name })) return refuseRecord("stored");
  }
  const labelEnd = key ? key.pos + 1 : line.line.start;
  const space = !!key && view.text[labelEnd] === " ";
  const start = labelEnd + (space ? 1 : 0);
  const section = visualRange(script, rowId, nativeStoredOffset(view, line.line.start), nativeStoredOffset(view, line.line.end));
  if (!section) return refuseRecord("anchor");
  const { text, base } = section;
  let at = base + nativeStoredOffset(view, start);
  for (const range of brollRenameRanges(line).reverse()) {
    const from = Math.max(range.from, start), length = range.to - from;
    if (!length) continue;
    // why: a folded peer key or its separator can sit between the visible key and the first letter
    const offset = nativeStoredOffset(view, from + 1) - 1;
    if (nativeStoredOffset(view, range.to) - offset !== length) return refuseRecord("anchor");
    if (from === start) at = base + offset;
    writes.push(() => text.delete(base + offset, length));
  }
  writes.push(() => {
    if (!key) text.insertEmbed(at, { k: id, label: "B-roll:" }, {});
    text.insert(key ? at : at + 1, space ? name : " " + name, {});
  });
  return planWrites(writes);
}

function isPropChange(kind: unknown): kind is "addProp" | "removeProp" | "moveProp" {
  return kind === "addProp" || kind === "removeProp" || kind === "moveProp";
}

function copyRegistryChange(change: NativeRegistryChange): unknown {
  if (!recordBag(change)) return undefined;
  const kind = Object.getOwnPropertyDescriptor(change, "kind");
  if (!kind || !Object.hasOwn(kind, "value")) return undefined;
  return copyRecordValue(change, isPropChange(kind.value) ? "data" : "argument");
}

function applyChange(script: NativeEditingScript, change: Fields, entries: Write[]): RegistryPlan {
  const { kind, collection: rawCollection, fields, ownerName, id, before, prop } = change;
  const collection = collectionOf(rawCollection);
  if (isPropChange(kind)) {
    if (!nativeRecordId(id)) return refuseRecord("missing");
    if (typeof prop !== "string" || !(kind === "addProp" ? trimmed(prop.trim(), BROLL_PROP_NAME_MAX) : prop.length > 0)) return refuseRecord("value");
    if (kind === "moveProp" && before !== null && (typeof before !== "string" || !before)) return refuseRecord("value");
    return changeProp(script, id, prop, kind, typeof before === "string" ? before : null, entries);
  }
  if (kind === "renameScriptShot") {
    const { rowId, previous, name } = change;
    if (!nativeRecordId(id) || !nativeRecordId(rowId) || typeof previous !== "string" || !trimmed(name, BROLL_NAME_MAX)
      || name.includes("\n") || !nativeTextAllowed(name)) return refuseRecord("value");
    const unkeyed = change.unkeyed;
    if (unkeyed !== undefined && (typeof unkeyed !== "number" || !Number.isSafeInteger(unkeyed) || unkeyed < 0)) return refuseRecord("value");
    return renameScriptShot(script, id, rowId, previous, name, unkeyed);
  }
  if (kind === "gear") {
    const names = listOf(change.names, (name): name is string => trimmed(name, 80));
    return names ? gear(script, names, entries) : refuseRecord("value");
  }
  if (kind === "updateTags") return updateTags(script, change.tags, fields, ownerName, change.cycle, entries);
  if (kind === "updatePlaces") return updatePlaces(script, change, entries);
  if (kind === "untagPlace") return untagPlace(script, change.place, change.attribution);
  if (kind === "untag") return untag(script, change.tags, change.ids, change.attribution, change.cuesOnly);
  if (kind === "occurrence") {
    const occurrence = occurrenceOf(change.occurrence), { cat, name } = change;
    if (!occurrence || !trimmed(name, 80)) return refuseRecord("value");
    if (!isRuledTagCategory(cat) && ((cat !== "sound" && cat !== "vfx") || occurrence.original === undefined)) return refuseRecord("value");
    const writes = planNativeTagOccurrenceText(script, String(cat), name, occurrence);
    return typeof writes === "string" ? refuseRecord(writes) : planWrites(writes);
  }
  if (kind === "create") return collection && recordBag(fields) ? create(script, collection, fields, ownerName, entries) : refuseRecord("value");
  if (kind === "move") {
    if (!collection || !nativeRecordId(id) || before !== null && !nativeRecordId(before)) return refuseRecord("value");
    return move(script.roots[collection], id, before, collection === "tags" ? id => script.reader.tagGroup(id)?.[0] ?? id : undefined);
  }
  const ids = listOf(change.ids, nativeRecordId);
  if (!ids) return refuseRecord("value");
  if (kind === "cycleTagStatus") return set(script, "tags", ids, {}, entries, undefined, true);
  if (!collection) return refuseRecord("value");
  if (kind === "set") {
    const occurrence = change.occurrence === undefined ? null : occurrenceOf(change.occurrence);
    if (change.occurrence !== undefined && !occurrence) return refuseRecord("value");
    return recordBag(fields) ? set(script, collection, ids, fields, entries, ownerName, false, occurrence, change.attribution) : refuseRecord("value");
  }
  if (kind === "remove" || kind === "restore") return removeOrRestore(script, collection, ids, kind === "restore");
  return refuseRecord("value");
}

export function typeNativeTagField(script: NativeEditingScript, change: NativeTagFieldTyping, beforeWrite: (typed: NativeTypedTagField) => void): Result {
  return changeNativeRegistry(script, change, () => {
    const item = (change.kind === "updatePlaces" ? change.places[0] : undefined) ?? change.tags[0];
    const field = "path" in change.fields ? "path" : "notes";
    if (!item) return;
    const before = namedTag(script.reader.document(), item.cat, item.name)?.[field] ?? "";
    beforeWrite({ cat: item.cat, name: item.name, field, before, after: String(change.fields[field] ?? "") });
  });
}

export function changeNativeRegistry(script: NativeEditingScript, change: NativeRegistryChange, beforeWrite?: () => void): Result {
  const unavailable = nativeWriteAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const input = copyArgument(() => copyRegistryChange(change))?.value;
    const size = script.sizeRefusal?.(recordBag(input) && input.kind !== "remove" && input.kind !== "restore" && input.kind !== "removeProp"
      && input.kind !== "untag" && input.kind !== "untagPlace");
    if (size) return refuseRecord(size);
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    if (!recordBag(input)) return refuseRecord("value");
    const entries: Write[] = [], plan = applyChange(script, input, entries);
    if (!("writes" in plan)) return plan;
    if (entries.length || plan.writes.length) beforeWrite?.();
    script.prepareWrite?.();
    if (entries.length && !writeNativeTagEntries(script, () => {
      if (script.closed() || script.reader.isClosed()) return false;
      runWrites(entries);
      return true;
    })) return refuseRecord("closed");
    if (!plan.writes.length) return entries.length && plan.result.kind === "unchanged" ? RECORD_WRITTEN : plan.result;
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      runWrites(plan.writes);
      return plan.result;
    }, script.origin);
  });
}

import { BROLL_PROP_NAME_MAX, BROLL_PROPS_MAX, brollPropKey, normalizeBrollProps } from "../document/broll.ts";
import type { IdSource } from "../document/ports.ts";
import { dropUnmergedEdits, isTagPlaceName, normalizeTagName, registryKey, tagStatusRank, unmergedTagEdits } from "../document/tags.ts";
import { cappedLongText, cappedText, codePointPrefix, plainText } from "../document/text-policy.ts";
import type { DocumentShot, DocumentTag, UnmergedTagEdit } from "../document/validated.ts";
import { brollPropsRenamed } from "./broll.ts";
import { newRegistryTag, registryEntry, registryIndex } from "./tags.ts";
import type { RegistryList, RegistryTag } from "./tags.ts";

export interface Person {
  id: string;
  name: string;
}

interface RegistryHolder {
  readonly productionTags: RegistryList;
}

interface PeopleHolder {
  readonly [key: string]: unknown;
}

export interface LiveRecords {
  productionTags: (DocumentTag | null | undefined)[];
  brollShots: DocumentShot[];
  [key: string]: unknown;
}

export const PERSON_NAME_MAX = 60;

const TAG_NOTES_MAX = 2000;

export function registryEntryOf(doc: RegistryHolder | null, cat: string, name: unknown): RegistryTag | null {
  return doc ? registryEntry(doc.productionTags, cat, name) : null;
}

export interface RegistryCompletion {
  readonly name: string;
  readonly rest: string;
}

function completionNeedle(typed: string): string {
  return typed.replace(/\s+/g, " ").replace(/^ /, "").toLowerCase();
}

function completionRest(needle: string, name: string): string | null {
  const shown = name.replace(/\s+/g, " ");
  return shown.length > needle.length && shown.toLowerCase().indexOf(needle) === 0 ? shown.slice(needle.length) : null;
}

export function registryCompletion(doc: RegistryHolder | null, cat: string, typed: string): RegistryCompletion | null {
  const needle = completionNeedle(typed);
  if (!doc || !needle.trim()) return null;
  const exact = normalizeTagName(needle);
  let best: RegistryCompletion | null = null;
  for (const t of doc.productionTags) {
    if (!t || t.cat !== cat || isTagPlaceName(t.name)) continue;
    if (normalizeTagName(t.name) === exact) return null;
    const rest = completionRest(needle, t.name);
    if (rest === null) continue;
    if (best && (best.name.length < t.name.length || (best.name.length === t.name.length && best.name.localeCompare(t.name) <= 0))) continue;
    best = { name: t.name, rest: rest };
  }
  return best;
}

export function registryCompletionOf(doc: RegistryHolder | null, cat: string, typed: string, name: string): string | null {
  const needle = completionNeedle(typed);
  if (!doc || !needle.trim()) return null;
  const entry = registryEntry(doc.productionTags, cat, name);
  return entry && completionRest(needle, entry.name) !== null ? entry.name : null;
}

export function registryEntryById(doc: RegistryHolder | null, id: unknown): RegistryTag | null {
  if (!doc || !id) return null;
  for (const t of doc.productionTags) {
    if (t && t.id === id) return t;
  }
  return null;
}

export function peopleOf(doc: PeopleHolder | null): readonly Person[] {
  const people = doc ? doc["people"] : null;
  return Array.isArray(people) ? people as readonly Person[] : [];
}

export function personById(doc: PeopleHolder | null, id: unknown): Person | null {
  if (!id) return null;
  for (const p of peopleOf(doc)) {
    if (p.id === id) return p;
  }
  return null;
}

export function personNamed(doc: PeopleHolder | null, name: unknown): Person | null {
  const clean = cappedText(name, PERSON_NAME_MAX);
  if (!clean) return null;
  const norm = normalizeTagName(clean);
  for (const p of peopleOf(doc)) {
    if (normalizeTagName(p.name) === norm) return p;
  }
  return null;
}

export function brollRecord<T extends { readonly id: string }>(doc: { readonly brollShots: readonly T[] } | null, id: unknown): T | null {
  if (!doc || !id) return null;
  for (const shot of doc.brollShots) {
    if (shot.id === id) return shot;
  }
  return null;
}

function livePeople(doc: LiveRecords): Person[] {
  const people = doc["people"];
  if (!Array.isArray(people)) throw new Error("the document has no people list");
  return people as Person[];
}

export function addRegistryTag(doc: LiveRecords, cat: string, name: unknown): DocumentTag | null {
  const rec = newRegistryTag(doc.productionTags, cat, String(name == null ? "" : name));
  if (rec) doc.productionTags.push(rec);
  return rec;
}

export function removeRegistryTag(doc: LiveRecords, cat: string, name: unknown): boolean {
  const key = registryKey(cat, name);
  const before = doc.productionTags.length;
  doc.productionTags = doc.productionTags.filter(function (t) { return !t || registryKey(t.cat, t.name) !== key; });
  return before !== doc.productionTags.length;
}

export function addPerson(doc: LiveRecords, name: unknown, ids: IdSource): string {
  const clean = cappedText(name, PERSON_NAME_MAX);
  if (!clean) return "";
  const known = personNamed(doc, clean);
  if (known) return known.id;
  const person: Person = { id: ids.id("p"), name: clean };
  livePeople(doc).push(person);
  return person.id;
}

export function removePerson(doc: LiveRecords, id: string): void {
  doc["people"] = livePeople(doc).filter(function (p) { return p.id !== id; });
  doc.productionTags.forEach(function (t) {
    if (!t) return;
    if (t.owner === id) t.owner = "";
    dropUnmergedEdits(t, edit => edit.field === "owner" && edit.value === id);
  });
  doc.brollShots.forEach(function (b) { if (b.owner === id) b.owner = ""; });
}

export function renameBrollProps(doc: LiveRecords, fromId: string | null | undefined, oldName: unknown, toId: string | null | undefined, toName: string): boolean {
  let changed = false;
  brollPropsRenamed(doc, fromId, oldName, toId, toName).forEach(function (c) {
    const shot = doc.brollShots[c.at];
    if (!shot || JSON.stringify(shot.props) === JSON.stringify(c.props)) return;
    shot.props = c.props;
    changed = true;
  });
  return changed;
}

function renameBrollLocation(doc: LiveRecords, from: string, to: string): boolean {
  const match = normalizeTagName(from);
  let changed = false;
  for (const shot of doc.brollShots) {
    if (shot.location === to || normalizeTagName(shot.location) !== match) continue;
    shot.location = to;
    changed = true;
  }
  return changed;
}

export interface MergedTagNotes {
  readonly notes: string;
  readonly whole: boolean;
}

function storedTagNotes(notes: string): string {
  return cappedLongText(plainText(notes), TAG_NOTES_MAX);
}

function asLines(notes: string): string {
  return "\n" + notes.replace(/\r\n?/g, "\n") + "\n";
}

function graphemePrefix(text: string, room: number): string {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return codePointPrefix(text, room);
  let out = "", used = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    used += [...segment].length;
    if (used > room) break;
    out += segment;
  }
  return out;
}

export function mergedTagNotes(kept: string, added: string): MergedTagNotes {
  if (!added || asLines(kept).includes(asLines(added))) return { notes: kept, whole: true };
  if (!kept) return { notes: added, whole: true };
  for (const notes of [kept + "\n" + added, added + "\n" + kept]) {
    if (storedTagNotes(notes) === notes) return { notes, whole: true };
  }
  const room = graphemePrefix(added, Math.max(0, TAG_NOTES_MAX - [...kept].length - 1));
  // why: a saved note keeps no <...> span, so the added part stops before a ">" after the kept note's "<",
  // or before a "<" ahead of the kept note's ">"; the order that keeps more of it wins.
  const after = (kept.includes("<") ? room.split(">")[0] ?? "" : room).trimEnd();
  const before = (kept.includes(">") ? room.split("<")[0] ?? "" : room).trimEnd();
  const candidates = [after.trim() ? kept + "\n" + after : kept, before.length > after.length && before.trim() ? before + "\n" + kept : kept]
    .filter(notes => storedTagNotes(notes) === notes);
  const notes = candidates.reduce((best, notes) => (notes.length > best.length ? notes : best), kept);
  return { notes, whole: false };
}

type TagDetails = Pick<RegistryTag, "owner" | "notes" | "status" | "path" | "unmergedEdits">;

export interface MergedTagDetails {
  readonly fields: Partial<Record<UnmergedTagEdit["field"], string>>;
  readonly unmergedEdits: readonly UnmergedTagEdit[];
}

export function mergedTagDetails(into: TagDetails, from: TagDetails): MergedTagDetails {
  const fields: Partial<Record<UnmergedTagEdit["field"], string>> = {};
  const notes = mergedTagNotes(into.notes ?? "", from.notes ?? "").notes;
  if (!into.owner && from.owner) fields.owner = from.owner;
  if (notes !== (into.notes ?? "")) fields.notes = notes;
  if (from.status && tagStatusRank(from.status) > tagStatusRank(into.status)) fields.status = from.status;
  if (!into.path && from.path) fields.path = from.path;
  const kept = { ...into, ...fields };
  const displaced: UnmergedTagEdit[] = from.path ? [{ field: "path", value: from.path }] : [];
  return { fields, unmergedEdits: unmergedTagEdits([...(into.unmergedEdits ?? []), ...(from.unmergedEdits ?? []), ...displaced])
    .filter(edit => edit.field === "notes" ? !asLines(notes).includes(asLines(edit.value)) : edit.value !== kept[edit.field]) };
}

export function renameRegistryTag(doc: LiveRecords, cat: string, oldName: string, newName: string): boolean {
  let merged = false;
  if (registryKey(cat, newName) !== registryKey(cat, oldName)) {
    const collision = registryEntry(doc.productionTags, cat, newName);
    const oldEntry = registryEntry(doc.productionTags, cat, oldName);
    if (collision && oldEntry && collision !== oldEntry) {
      const { fields, unmergedEdits } = mergedTagDetails(collision, oldEntry);
      Object.assign(collision, fields);
      if (unmergedEdits.length) collision.unmergedEdits = unmergedEdits;
      else delete collision.unmergedEdits;
      const at = doc.productionTags.indexOf(oldEntry);
      if (at !== -1) doc.productionTags.splice(at, 1);
      renameBrollProps(doc, oldEntry.id, cat === "prop" ? oldEntry.name : "", collision.id, collision.name);
      if (cat === "location") renameBrollLocation(doc, oldEntry.name, collision.name);
      merged = true;
    }
  }
  const at = registryIndex(doc.productionTags, cat, oldName);
  const entry = at === -1 ? null : doc.productionTags[at];
  if (!entry) return merged;
  const renamed = entry.name !== newName;
  entry.name = newName;
  const repointed = renameBrollProps(doc, entry.id, cat === "prop" ? oldName : "", entry.id, newName);
  const relocated = cat === "location" && renameBrollLocation(doc, oldName, newName);
  return merged || renamed || repointed || relocated;
}

export function addBrollRecord(doc: LiveRecords, shot: DocumentShot): void {
  doc.brollShots.push(shot);
}

export function removeBrollRecord(doc: LiveRecords, id: string): boolean {
  const before = doc.brollShots.length;
  doc.brollShots = doc.brollShots.filter(function (r) { return r.id !== id; });
  return before !== doc.brollShots.length;
}

export function addBrollProp(doc: LiveRecords, shotId: string, rawName: unknown): boolean {
  const shot = brollRecord(doc, shotId);
  const name = cappedText(rawName, BROLL_PROP_NAME_MAX);
  if (!shot || !name) return false;
  const entry = registryEntry(doc.productionTags, "prop", name) || addRegistryTag(doc, "prop", name);
  if (!entry || !entry.id) return false;
  const props = normalizeBrollProps(shot.props, doc.productionTags);
  shot.props = props;
  const key = brollPropKey(entry.id, entry.name);
  const already = props.some(function (p) {
    return brollPropKey(p.id, p.name) === key || (!p.id && normalizeTagName(p.name) === normalizeTagName(entry.name));
  });
  if (already || props.length >= BROLL_PROPS_MAX) return false;
  props.push({ id: entry.id, name: entry.name });
  return true;
}

export function removeBrollProp(doc: LiveRecords, shotId: string, ref: string): boolean {
  const shot = brollRecord(doc, shotId);
  if (!shot || !ref || !Array.isArray(shot.props)) return false;
  const before = shot.props.length;
  shot.props = shot.props.filter(function (p) { return !p || brollPropKey(p.id || "", p.name) !== ref; });
  return shot.props.length !== before;
}

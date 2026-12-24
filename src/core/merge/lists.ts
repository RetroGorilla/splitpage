import { BROLL_PROPS_MAX, brollPropKey } from "../document/broll.ts";
import type { BrollProp } from "../document/broll.ts";
import { idMap } from "../document/id-map.ts";
import { CONFLICT_SHOT_FIELDS } from "../document/record-conflict.ts";
import type { ConflictRecord } from "../document/record-conflict.ts";
import { TAG_STATUS_IDS, isTagPlaceName, isTagSplitFrom, normalizeTagName, registryKey, tagStatusId, tagStatusRank, unmergedTagEdits } from "../document/tags.ts";
import type { UnmergedTagEdit } from "../document/validated.ts";

export interface PersonEntry {
  id: string;
  name: string;
}

export interface TagInput {
  id?: string | undefined;
  cat?: string | undefined;
  name?: string | undefined;
  owner?: string | undefined;
  notes?: string | undefined;
  path?: string | undefined;
  status?: string | undefined;
  sharedFold?: true | undefined;
  unmergedEdits?: readonly UnmergedTagEdit[] | undefined;
}

export interface TagEntry {
  cat: string;
  name: string;
  owner: string;
  notes: string;
  path?: string | undefined;
  status: string;
  id?: string;
  sharedFold?: true | undefined;
  unmergedEdits?: readonly UnmergedTagEdit[] | undefined;
}

export interface BrollShotEntry {
  id?: string | undefined;
  owner?: unknown;
  notes?: unknown;
  audioRef?: unknown;
  location?: unknown;
  status?: unknown;
  reshoot?: unknown;
  props?: unknown;
  [key: string]: unknown;
}

interface PropInput {
  id?: unknown;
  name?: unknown;
}

type List<T> = readonly (T | null | undefined)[] | null | undefined;

export type PersonList = List<PersonEntry>;
export type TagList = List<TagInput>;
type ShotList = List<BrollShotEntry>;

export type KeepLostEdit = (record: ConflictRecord, mine: string, theirs: string, name: unknown) => void;

export type ListMerger = (base: unknown, mine: unknown, theirs: unknown, survives?: PersonSurvives, keepLost?: KeepLostEdit) => unknown[];

function jsonCopy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function droppedListKeys<T extends object>(baseList: List<T>, mineList: List<T>, theirList: List<T>, keyOf: (e: T) => string, fingerprint: (e: T) => string): Record<string, boolean> {
  const dropped = idMap<boolean>();
  if (!baseList || !baseList.length) return dropped;
  const mineBy = idMap<T>(), theirBy = idMap<T>();
  (mineList || []).forEach(function (e) { const k = e && keyOf(e); if (k) mineBy[k] = e as T; });
  (theirList || []).forEach(function (e) { const k = e && keyOf(e); if (k) theirBy[k] = e as T; });
  baseList.forEach(function (e) {
    const k = e && keyOf(e);
    if (!k) return;
    const m = mineBy[k], t = theirBy[k];
    if (m && t) return;
    if (!m && !t) return;
    if (fingerprint((m || t) as T) === fingerprint(e as T)) dropped[k] = true;
  });
  return dropped;
}

export function mergePeople(basePeople: PersonList, minePeople: PersonList, theirPeople: PersonList): PersonEntry[] {
  const personKey = function (p: PersonEntry): string { return p.name ? normalizeTagName(p.name) : ""; };
  const dropped = droppedListKeys(basePeople, minePeople, theirPeople, personKey, personKey);
  const out: PersonEntry[] = [], seenId = idMap<boolean>(), seenName = idMap<boolean>();
  (theirPeople || []).concat(minePeople || []).forEach(function (p) {
    if (!p || !p.name) return;
    const norm = normalizeTagName(p.name);
    if (dropped[norm]) return;
    if (seenId[p.id] || seenName[norm]) return;
    seenId[p.id] = true;
    seenName[norm] = true;
    out.push({ id: p.id, name: p.name });
  });
  return out;
}

export function personIdRemap(people: PersonList, mergedPeople: PersonList): Record<string, string> {
  const kept: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
  const byName: Record<string, string> = Object.create(null) as Record<string, string>;
  const remap: Record<string, string> = Object.create(null) as Record<string, string>;
  (Array.isArray(mergedPeople) ? mergedPeople : []).forEach(function (p) {
    if (!p || !p.name) return;
    kept[p.id] = true;
    byName[normalizeTagName(p.name)] = p.id;
  });
  (Array.isArray(people) ? people : []).forEach(function (p) {
    if (!p || !p.name || kept[p.id]) return;
    const to = byName[normalizeTagName(p.name)];
    if (to) remap[p.id] = to;
  });
  return remap;
}

export type PersonSurvives = (personId: string) => boolean;

export function personSurvives(people: PersonList, mergedPeople: PersonList): PersonSurvives {
  const kept = idMap<boolean>();
  (Array.isArray(mergedPeople) ? mergedPeople : []).forEach(function (p) { if (p && p.name) kept[p.id] = true; });
  const remap = personIdRemap(people, mergedPeople);
  return function (personId) { return !!kept[personId] || !!remap[personId]; };
}

function everyoneSurvives(): boolean { return true; }

function ownerGivesWay(current: unknown, other: unknown, survives: PersonSurvives): boolean {
  if (!other) return false;
  if (!current) return true;
  return typeof current === "string" && typeof other === "string" && !survives(current) && survives(other);
}

function mineOwnerWins(base: { owner?: unknown } | undefined, theirs: unknown, mine: unknown, survives: PersonSurvives): boolean {
  if (base) {
    const was = base.owner || "", t = theirs || "", m = mine || "";
    if (t === was && m !== was && (m === "" || typeof m === "string" && survives(m))) return true;
    if (m === was && t !== was && t === "") return false;
  }
  return ownerGivesWay(theirs, mine, survives);
}

export function repointOwners(lists: readonly unknown[], remap: Readonly<Record<string, string>>): void {
  lists.forEach(function (list) {
    (Array.isArray(list) ? list as unknown[] : []).forEach(function (e) {
      if (!e || typeof e !== "object") return;
      const item = e as { owner?: unknown; unmergedEdits?: unknown };
      if (typeof item.owner === "string" && item.owner && remap[item.owner]) item.owner = remap[item.owner];
      const edits = unmergedTagEdits(item.unmergedEdits);
      if (!edits.some(edit => edit.field === "owner" && remap[edit.value])) return;
      const kept = unmergedTagEdits(edits.map(edit => edit.field === "owner" ? { field: edit.field, value: remap[edit.value] ?? edit.value } : edit))
        .filter(edit => edit.field !== "owner" || edit.value !== item.owner);
      if (kept.length) item.unmergedEdits = kept;
      else delete item.unmergedEdits;
    });
  });
}

// why: both copies can give one place its own item, which starts from the item the place had in the base
function placeBases(baseTags: TagList, mineTags: TagList, theirTags: TagList): Map<string, TagInput> {
  const keysOf = (tags: TagList) => new Set((tags ?? []).flatMap(tag => tag?.name && isTagPlaceName(tag.name) ? [registryKey(tag.cat as string, tag.name)] : []));
  const prior = keysOf(baseTags), mine = keysOf(mineTags), out = new Map<string, TagInput>();
  for (const tag of theirTags ?? []) {
    if (!tag?.name || !isTagPlaceName(tag.name)) continue;
    const key = registryKey(tag.cat as string, tag.name), name = tag.name;
    if (prior.has(key) || !mine.has(key)) continue;
    const source = (baseTags ?? []).find(old => old?.name && old.cat === tag.cat && isTagSplitFrom(name, old.name));
    if (source) out.set(key, source);
  }
  return out;
}

function primaries(tag: TagInput): UnmergedTagEdit[] {
  const edits: UnmergedTagEdit[] = [{ field: "notes", value: tag.notes || "" }, { field: "owner", value: tag.owner || "" },
    { field: "status", value: tagStatusId(tag.status) || TAG_STATUS_IDS[0] }];
  if (tag.path) edits.push({ field: "path", value: tag.path });
  return edits;
}

function filledIn(tag: TagInput, survives: PersonSurvives): UnmergedTagEdit[] {
  return primaries(tag).filter(edit => edit.field === "status" ? edit.value !== TAG_STATUS_IDS[0] : edit.field !== "owner" || survives(edit.value));
}

function holdsEdit(edits: readonly UnmergedTagEdit[] | undefined, edit: UnmergedTagEdit): boolean {
  return !!edits?.some(other => other.field === edit.field && other.value === edit.value);
}

// why: a value one copy picked is still needed here, because the merge can end up with another one
function settledEdits(base: TagInput, theirs: TagInput, mine: TagInput): UnmergedTagEdit[] {
  return unmergedTagEdits(base.unmergedEdits).filter(edit => [theirs, mine].some(side => !holdsEdit(side.unmergedEdits, edit)) &&
    [theirs, mine].every(side => side[edit.field] !== edit.value));
}

// why: older versions drop an unmerged edit of a field they do not know, so a lost name is kept as a note
function otherNameEdit(base: TagInput | undefined, live: string, lost: string): UnmergedTagEdit | null {
  const [was, kept, name] = [base?.name, live, lost].map(normalizeTagName);
  return name === was || name === kept || kept === was || isTagPlaceName(lost) ? null : { field: "notes", value: "Other name: " + lost };
}

export function foldKeepsTag(folded: TagInput, into: TagInput, people: PersonList, mergedPeople: PersonList): boolean {
  const remap = personIdRemap(people, mergedPeople);
  const kept = unmergedTagEdits([...primaries(into), ...(into.unmergedEdits ?? [])]);
  return unmergedTagEdits(filledIn(folded, personSurvives(people, mergedPeople))).every(function (edit) {
    const value = edit.field === "owner" ? remap[edit.value] ?? edit.value : edit.value;
    return kept.some(function (other) { return other.field === edit.field && other.value === value; });
  });
}

export function mergeProductionTags(baseTags: TagList, mineTags: TagList, theirTags: TagList, survives?: PersonSurvives): TagEntry[] {
  const live = survives || everyoneSurvives, places = placeBases(baseTags, mineTags, theirTags);
  const idOf = function (t: TagInput): string {
    const key = t.name ? registryKey(t.cat as string, t.name) : "";
    return places.has(key) ? "place:" + key : t.id || (key && "key:" + key);
  };
  const tagPrint = function (t: TagInput): string {
    return JSON.stringify([t.cat || "", t.name || "", t.owner || "", t.notes || "",
                           tagStatusId(t.status) || TAG_STATUS_IDS[0], t.unmergedEdits, t.path || ""]);
  };
  const dropped = droppedListKeys(baseTags, mineTags, theirTags, idOf, tagPrint);
  const baseById = idMap<TagInput>();
  (baseTags || []).forEach(function (t) { if (t && t.name) baseById[idOf(t)] = t; });
  for (const [key, source] of places) baseById["place:" + key] = source;
  const out: TagEntry[] = [], byId = idMap<TagEntry>(), theirKeys = idMap<boolean>();
  // why: the same-name fold must decide owner and status alternatives using the original fold inputs.
  const mergedNotes = new Map<TagEntry, string>();
  const noteConflicts = new Map<TagEntry, UnmergedTagEdit[]>();
  const newInTheirs = new Set<TagEntry>(), newInMine = new Set<TagEntry>(), settledIn = new Set<TagEntry>();
  function notesOf(tag: TagEntry): string { return mergedNotes.get(tag) ?? tag.notes; }
  function keepUnmergedEdits(into: TagEntry, from: TagInput): void {
    if (from.sharedFold) into.sharedFold = true;
    if (!from.unmergedEdits?.length) return;
    const edits = unmergedTagEdits([...(into.unmergedEdits ?? []), ...from.unmergedEdits]);
    if (edits.length) into.unmergedEdits = edits;
  }
  function keepDisplacedEdits(into: TagEntry, candidates: UnmergedTagEdit[]): void {
    if (!candidates.length) return;
    const edits = unmergedTagEdits([...(into.unmergedEdits ?? []), ...candidates]).filter(edit => edit.value !== into[edit.field]);
    if (edits.length) into.unmergedEdits = edits;
    else delete into.unmergedEdits;
  }
  function entryOf(t: TagInput): TagEntry {
    const e: TagEntry = { cat: t.cat as string, name: t.name as string, owner: t.owner || "", notes: t.notes || "",
                          status: tagStatusId(t.status) || TAG_STATUS_IDS[0] };
    if (t.id) e.id = t.id;
    if (t.path) e.path = t.path;
    keepUnmergedEdits(e, t);
    return e;
  }
  (theirTags || []).forEach(function (t) {
    if (!t || !t.name) return;
    const k = idOf(t);
    if (dropped[k] || byId[k]) return;
    byId[k] = entryOf(t);
    theirKeys[k] = true;
    if (!baseById[k]) newInTheirs.add(byId[k]);
    out.push(byId[k]);
  });
  (mineTags || []).forEach(function (t) {
    if (!t || !t.name) return;
    const k = idOf(t);
    if (dropped[k]) return;
    const existing = byId[k];
    if (!existing) {
      byId[k] = entryOf(t);
      if (!baseById[k]) newInMine.add(byId[k]);
      out.push(byId[k]);
      return;
    }
    newInTheirs.delete(existing);
    const b = baseById[k];
    // why: a place's own item never took over these edits, so lacking one is not a sign that somebody settled it
    const settled = b && theirKeys[k] && !k.startsWith("place:") ? settledEdits(b, existing, t) : [];
    let candidates: UnmergedTagEdit[] = [];
    if (existing.sharedFold || t.sharedFold) {
      const prior = b ? primaries(b) : [];
      candidates = [...primaries(existing), ...primaries(t)]
        .filter(edit => !prior.some(base => base.field === edit.field && base.value === edit.value));
    } else if (!b && theirKeys[k]) candidates = [...filledIn(existing, live), ...filledIn(t, live)];
    const lostName = theirKeys[k] ? otherNameEdit(b, existing.name, t.name) : null, metName = otherNameEdit(b, t.name, existing.name);
    const [wasName, theirName, mineName] = [b?.name, existing.name, t.name].map(normalizeTagName);
    if (b && t.name !== b.name && (existing.name === b.name || (theirName === wasName && mineName !== wasName))) existing.name = t.name;
    else if (lostName && metName && holdsEdit(t.unmergedEdits, metName) && !holdsEdit(b?.unmergedEdits, metName)) existing.name = t.name;
    else if (lostName) noteConflicts.set(existing, [...(noteConflicts.get(existing) ?? []), lostName]);
    if (b && existing.cat === b.cat && t.cat !== b.cat) existing.cat = t.cat as string;
    if (theirKeys[k] ? mineOwnerWins(b, existing.owner, t.owner, live) : ownerGivesWay(existing.owner, t.owner, live)) {
      existing.owner = (t.owner || "") as string;
    }
    const mineNotes = t.notes || "";
    const theirNotes = notesOf(existing);
    if (b && theirKeys[k]) {
      const was = b.notes || "";
      mergedNotes.set(existing, theirNotes === was ? mineNotes : theirNotes);
      if (theirNotes !== was && mineNotes && mineNotes !== was && mineNotes !== theirNotes) {
        const edits = noteConflicts.get(existing) ?? [];
        edits.push({ field: "notes", value: mineNotes });
        noteConflicts.set(existing, edits);
      }
    } else if (!theirNotes && mineNotes) mergedNotes.set(existing, mineNotes);
    if (!existing.notes && mineNotes) existing.notes = mineNotes;
    if (b && theirKeys[k] && existing.path === (b.path || undefined)) {
      if (t.path) existing.path = t.path;
      else delete existing.path;
    } else if (t.path && (!b || !theirKeys[k] || t.path !== b.path)) {
      if (!existing.path) existing.path = t.path;
      else if (existing.path !== t.path) candidates.push({ field: "path", value: t.path });
    }
    if (tagStatusRank(t.status) > tagStatusRank(existing.status)) {
      existing.status = tagStatusId(t.status) || TAG_STATUS_IDS[0];
    }
    keepUnmergedEdits(existing, t);
    if (settled.length) {
      settledIn.add(existing);
      existing.unmergedEdits = existing.unmergedEdits?.filter(edit => !holdsEdit(settled, edit));
    }
    keepDisplacedEdits(existing, candidates);
  });
  const byKey = idMap<TagEntry>();
  const merged = out.filter(function (e) {
    const key = registryKey(e.cat, e.name);
    const first = byKey[key];
    if (!first) { byKey[key] = e; return true; }
    const bothNew = newInTheirs.has(first) && newInMine.has(e);
    const candidates = bothNew || [first, e].some(tag => tag.sharedFold || tag.unmergedEdits?.length || settledIn.has(tag))
      ? [...filledIn(first, live), ...filledIn(e, live)] : [];
    const firstNotes = notesOf(first), foldedNotes = notesOf(e);
    const firstConflicts = noteConflicts.get(first), foldedConflicts = noteConflicts.get(e);
    if (firstConflicts || foldedConflicts || (candidates.length && (firstNotes !== first.notes || foldedNotes !== e.notes))) {
      noteConflicts.set(first, [
        ...(firstConflicts ?? []), ...(foldedConflicts ?? []),
        { field: "notes", value: firstNotes }, { field: "notes", value: foldedNotes }
      ]);
    }
    if (ownerGivesWay(first.owner, e.owner, live)) first.owner = e.owner;
    mergedNotes.set(first, firstNotes || foldedNotes);
    if (!first.notes && e.notes) first.notes = e.notes;
    if (!first.path && e.path) first.path = e.path;
    else if (e.path && first.path !== e.path) candidates.push({ field: "path", value: e.path });
    if (tagStatusRank(e.status) > tagStatusRank(first.status)) first.status = e.status;
    keepUnmergedEdits(first, e);
    keepDisplacedEdits(first, candidates);
    return false;
  });
  for (const e of merged) {
    const notes = notesOf(e), conflicts = noteConflicts.get(e);
    e.notes = notes;
    if (!e.unmergedEdits && !conflicts) continue;
    const edits = unmergedTagEdits([...(e.unmergedEdits ?? []), ...(conflicts ?? [])]).filter(edit => edit.value !== e[edit.field]);
    if (edits.length) e.unmergedEdits = edits;
    else delete e.unmergedEdits;
  }
  return merged;
}

function onlyChangeWins<T>(base: T, mine: T, theirs: T): T {
  return theirs === base ? mine : theirs;
}

function mergeShotText(existing: BrollShotEntry, base: BrollShotEntry | undefined, mine: BrollShotEntry, keepLost: KeepLostEdit | null): void {
  for (const field of CONFLICT_SHOT_FIELDS) {
    const m = String(mine[field] || ""), t = String(existing[field] || ""), ownWords = field === "name" || field === "desc";
    if (m === t) continue;
    const b = base ? String(base[field] || "") : null;
    if (m === b) continue;
    if (t === b || (!t && (base || !ownWords))) existing[field] = m;
    else if (t && (base || m)) keepLost?.({ list: "brollShots", id: existing.id as string, field }, m, t, existing.name);
  }
}

export function mergeBrollShots(baseShots: ShotList, mineShots: ShotList, theirShots: ShotList, survives?: PersonSurvives, keepLost?: KeepLostEdit): BrollShotEntry[] {
  const live = survives || everyoneSurvives;
  const shotKey = function (b: BrollShotEntry): string { return b.id || ""; };
  const shotPrint = function (b: BrollShotEntry): string {
    return JSON.stringify(Object.keys(b).filter(function (k) { return k !== "id"; }).sort()
      .map(function (k) { return [k, b[k]]; }));
  };
  const dropped = droppedListKeys(baseShots, mineShots, theirShots, shotKey, shotPrint);
  const baseById = idMap<BrollShotEntry>();
  (baseShots || []).forEach(function (b) { if (b && b.id && !baseById[b.id]) baseById[b.id] = b; });
  const repeatedIds = new Set<string>();
  for (const shots of [baseShots, mineShots, theirShots]) {
    const seen = new Set<string>();
    for (const shot of shots || []) {
      if (!shot?.id) continue;
      if (seen.has(shot.id)) repeatedIds.add(shot.id);
      seen.add(shot.id);
    }
  }
  const out: BrollShotEntry[] = [], byId = idMap<BrollShotEntry>(), theirIds = idMap<boolean>();
  (theirShots || []).forEach(function (b) {
    if (!b || !b.id || byId[b.id] || dropped[b.id]) return;
    byId[b.id] = jsonCopy(b);
    theirIds[b.id] = true;
    out.push(byId[b.id] as BrollShotEntry);
  });
  (mineShots || []).forEach(function (b) {
    if (!b || !b.id || dropped[b.id]) return;
    const existing = byId[b.id];
    if (!existing) { byId[b.id] = jsonCopy(b); out.push(byId[b.id] as BrollShotEntry); return; }
    if (theirIds[b.id] ? mineOwnerWins(baseById[b.id], existing.owner, b.owner, live) : ownerGivesWay(existing.owner, b.owner, live)) {
      existing.owner = b.owner || "";
    }
    const base = baseById[b.id];
    const textBase = theirIds[b.id] && !repeatedIds.has(b.id) ? base : undefined;
    mergeShotText(existing, textBase, b, repeatedIds.has(b.id) ? null : keepLost ?? null);
    if (b.status === "shot") existing.status = "shot";
    if (textBase) {
      existing.reshoot = onlyChangeWins(!!textBase.reshoot, !!b.reshoot, !!existing.reshoot);
      existing.origin = onlyChangeWins(textBase.origin, b.origin, existing.origin);
    } else if (b.reshoot) existing.reshoot = true;
    existing.props = mergeBrollProps(base ? base.props : null, b.props, existing.props);
  });
  return out;
}

export function mergeBrollProps(baseProps: unknown, mineProps: unknown, theirProps: unknown): BrollProp[] {
  function keyed(list: unknown): { by: Record<string, PropInput>; order: string[] } {
    const by = idMap<PropInput>(), order: string[] = [];
    (Array.isArray(list) ? list as unknown[] : []).forEach(function (p) {
      if (!p || typeof p !== "object" || !(p as PropInput).name) return;
      const prop = p as PropInput;
      const k = brollPropKey(prop.id as string, prop.name);
      if (by[k]) return;
      by[k] = prop;
      order.push(k);
    });
    return { by: by, order: order };
  }
  const base = keyed(baseProps), mine = keyed(mineProps), theirs = keyed(theirProps);
  const hasBase = Array.isArray(baseProps);
  const out: BrollProp[] = [];
  function keep(k: string): boolean {
    const inMine = !!mine.by[k], inTheirs = !!theirs.by[k], inBase = !!base.by[k];
    if (inMine && inTheirs) return true;
    return !hasBase || !inBase;
  }
  theirs.order.forEach(function (k) {
    const p = theirs.by[k] as PropInput;
    if (keep(k)) out.push({ id: (p.id || "") as string, name: p.name as string });
  });
  mine.order.forEach(function (k) {
    const p = mine.by[k] as PropInput;
    if (!theirs.by[k] && keep(k)) out.push({ id: (p.id || "") as string, name: p.name as string });
  });
  return out.slice(0, BROLL_PROPS_MAX);
}

export const LIST_MERGERS: Readonly<Record<string, ListMerger>> = Object.freeze({
  people: function (b: unknown, m: unknown, t: unknown) { return mergePeople(b as PersonList, m as PersonList, t as PersonList); },
  productionTags: function (b: unknown, m: unknown, t: unknown, s?: PersonSurvives) { return mergeProductionTags(b as TagList, m as TagList, t as TagList, s); },
  brollShots: function (b: unknown, m: unknown, t: unknown, s?: PersonSurvives, k?: KeepLostEdit) { return mergeBrollShots(b as ShotList, m as ShotList, t as ShotList, s, k); }
});

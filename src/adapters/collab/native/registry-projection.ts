import * as Y from "yjs";
import { archivedBeats } from "../../../core/document/archive.ts";
import { BROLL_EDIT_FIELDS, BROLL_NAME_MAX, BROLL_PROP_NAME_MAX, newBrollShot, normalizeBrollProps } from "../../../core/document/broll.ts";
import type { BrollUnmergedEdit } from "../../../core/document/broll.ts";
import { noFreeze } from "../../../core/document/freeze.ts";
import { ensureTagIds, isTagId, isTagRepeatName, normalizeTagName, registryKey, TAG_STATUS_IDS, unmergedTagEdits } from "../../../core/document/tags.ts";
import { hasLoneSurrogate, typedText, settledNames } from "../../../core/document/text-policy.ts";
import type { DocumentShape, DocumentShot, DocumentTag, UnmergedTagEdit } from "../../../core/document/validated.ts";
import { applyBrollRecords, brollInCell, planBrollRecordsInState } from "../../../core/production/broll.ts";
import type { FieldHtml } from "../../../core/production/ports.ts";
import { createProductionReaders } from "../../../core/production/readers.ts";
import { PERSON_NAME_MAX } from "../../../core/production/records.ts";
import { missingRegistryTags } from "../../../core/production/tags.ts";
import { toPlainText } from "../../../core/text/projections.ts";
import type { Run } from "../../../core/text/runs.ts";
import type { NativeRoots } from "./roots.ts";
import { NATIVE_TAG_FIELDS, nativeTagCopied, nativeTagCounter, nativeTagFields, readNativeTagAlternatives } from "./tag-fields.ts";
import { decodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";
import { nativeBrollClaims, nativeBrollMembers } from "./broll-claims.ts";

interface RegistryCellRow {
  readonly id: string;
  readonly audioText: string;
  readonly visualText: string;
  readonly narration: readonly Run[];
  readonly visual: readonly Run[];
}

type KeyedTag = DocumentTag & { id: string };

function recordIdOrder(left: { readonly id: string }, right: { readonly id: string }): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function addRegistryMember<T>(groups: Map<string, T | T[]>, key: string, record: T): void {
  const members = groups.get(key);
  if (Array.isArray(members)) members.push(record);
  else groups.set(key, members ? [members, record] : record);
}

function foldTags(tags: DocumentShape["productionTags"], roots: Pick<NativeRoots, "people" | "tags" | "tagKeys" | "shots">) {
  const byName = new Map<string, KeyedTag | KeyedTag[]>(), groups = new Map<string, readonly string[]>();
  for (const tag of tags) {
    if (!tag?.name || !isTagId(tag.id)) continue;
    addRegistryMember(byName, registryKey(tag.cat, tag.name), tag as KeyedTag);
  }
  const folded = new Map<string, DocumentTag>();
  for (const members of byName.values()) {
    if (!Array.isArray(members)) continue;
    members.sort(recordIdOrder);
    const first = members[0];
    if (!first) continue;
    const ids = Object.freeze(members.map(tag => tag.id));
    for (const id of ids) groups.set(id, ids);
    const tag = { ...first, sharedFold: true as const }, edits: UnmergedTagEdit[] = [];
    for (const field of nativeTagFields) {
      const fallback = NATIVE_TAG_FIELDS[field], values = new Set<string>(), previous = new Set<string>();
      const changed = members.some(member => nativeTagCounter(roots.tags.get(member.id), field) > 0);
      let winner: string = fallback, highest = 0;
      for (const member of members) {
        const value = member[field] ?? fallback, record = roots.tags.get(member.id);
        const counter = nativeTagCounter(record, field);
        // why: a value copied with a repeated tag and never changed is nobody's edit, so it cannot compete with one
        if (changed && counter === 0 && nativeTagCopied(record)) continue;
        if (counter > highest || highest === 0 && winner === fallback && value !== fallback) {
          winner = value;
          highest = counter;
        }
        if (value && value !== fallback) values.add(value);
        for (const edit of member.unmergedEdits ?? []) if (edit.field === field) previous.add(edit.value);
      }
      if (field === "path" && !winner) delete tag.path;
      else tag[field] = winner;
      for (const alternative of new Set([...values, ...previous])) {
        if (alternative !== winner) edits.push({ field, value: alternative });
      }
    }
    if (edits.length) tag.unmergedEdits = edits;
    else delete tag.unmergedEdits;
    folded.set(first.id, tag);
  }
  const projected = groups.size ? tags.flatMap(tag => {
    if (!tag?.id || !groups.has(tag.id)) return [tag];
    const merged = folded.get(tag.id);
    return merged ? [merged] : [];
  }) : tags;
  return { tags: projected, groups };
}

function retiredTags(roots: Pick<NativeRoots, "tags" | "tagKeys">): readonly (readonly [string, string])[] {
  return [...roots.tagKeys].filter(([id]) => {
    const record = roots.tags.get(id);
    return !record || record.get("removed") === true && !record.has("mergedInto") && typeof record.get("rekeyedTo") === "string";
  });
}

function followRetired(retired: ReturnType<typeof retiredTags>, stored: DocumentShape["productionTags"], derived: readonly DocumentTag[],
  folds: ReadonlyMap<string, readonly string[]>, roots: Pick<NativeRoots, "tags" | "tagKeys">): ReadonlyMap<string, readonly string[]> {
  const named = new Map<string, readonly string[]>(), came = new Map<string, readonly string[] | null>(), groups = new Map(folds);
  const members = new Map<string, readonly string[]>();
  const claim = (key: string, ids: readonly string[]) => {
    const prior = came.get(key);
    came.set(key, prior === undefined || prior?.[0] === ids[0] ? ids : null);
  };
  for (const tag of stored) {
    if (!tag?.id || !roots.tags.has(tag.id)) continue;
    const ids = folds.get(tag.id) ?? Object.freeze([tag.id]), key = registryKey(tag.cat, tag.name);
    members.set(tag.id, ids);
    named.set(key, ids);
    claim(roots.tagKeys.get(tag.id) ?? key, ids);
  }
  for (const [id, key] of roots.tagKeys) {
    const seen = new Set<string>();
    let at: unknown = id;
    while (typeof at === "string" && !members.has(at) && !seen.has(at)) {
      seen.add(at);
      const record = roots.tags.get(at);
      at = record?.get("mergedInto") ?? record?.get("rekeyedTo");
    }
    const ids = typeof at === "string" ? members.get(at) : undefined;
    if (ids) claim(key, ids);
  }
  for (const { id, cat, name } of derived) if (id) named.set(registryKey(cat, name), Object.freeze([id]));
  // why: the item standing under the old name is the one meant; of several that came from it, none can be told apart
  for (const [id, key] of retired) {
    const living = named.get(key) ?? came.get(key);
    if (!living) continue;
    groups.set(id, living);
    for (const member of living) groups.set(member, living);
  }
  for (const { id } of derived) if (id) groups.delete(id);
  return groups;
}

function shotEditValue(shot: DocumentShot, field: BrollUnmergedEdit["field"], people: ReadonlyMap<string, string>): string {
  if (field === "owner") return people.get(shot.owner ?? "") ?? "Unassigned";
  if (field === "status") return shot.status === "shot" ? "Filmed" : "To film";
  if (field === "reshoot") return shot.reshoot === true ? "Flagged" : "Unflagged";
  if (field === "props") return shot.props?.map(prop => prop?.name).filter(Boolean).join(", ") || "None";
  const value = shot[field];
  return typeof value === "string" && value ? value : "Blank";
}

const NO_SHOT_ALTERNATIVES: ReadonlyMap<string, readonly BrollUnmergedEdit[]> = new Map();

export function foldNativeBrollRecords(shots: DocumentShot[], people: DocumentShape["people"], claims: ReturnType<typeof nativeBrollClaims>) {
  const bySource = new Map<string, DocumentShot | DocumentShot[]>();
  for (const shot of shots) {
    const claim = claims.get(shot.id);
    if (claim && shot.name) addRegistryMember(bySource, claim.source, shot);
  }
  const alternatives = new Map<string, readonly BrollUnmergedEdit[]>(), hidden = new Set<string>();
  const filled = new Map<string, Partial<DocumentShot>>(), blank = newBrollShot("", {});
  const isBlank = (shot: DocumentShot, field: BrollUnmergedEdit["field"]) => sameNativeValue(shot[field], blank[field]);
  let names: ReadonlyMap<string, string> | undefined;
  for (const members of bySource.values()) {
    if (!Array.isArray(members)) continue;
    names ??= new Map(people.map(person => [person.id, person.name]));
    const [first, ...rest] = members.toSorted(recordIdOrder);
    if (!first) continue;
    const edits: BrollUnmergedEdit[] = [];
    // why: deleting a line stores its last words on the deleted label's record; the others keep older ones
    const last = [first, ...rest].filter(member => claims.get(member.id)?.lineRemoved);
    for (const field of Object.keys(BROLL_EDIT_FIELDS) as BrollUnmergedEdit["field"][]) {
      const worded = last.length && (field === "name" || field === "desc") ? last : [first, ...rest], lead = worded[0] ?? first;
      // why: Redo can restore a line's first record beside one a co-writer has edited; its blanks are not a choice
      const source: DocumentShot = isBlank(lead, field) && worded.find(member => !isBlank(member, field)) || lead;
      if (source !== first) filled.set(first.id, { ...filled.get(first.id), [field]: source[field] });
      const seen = [source[field]];
      for (const member of worded) {
        const value = member[field];
        if (seen.some(previous => sameNativeValue(previous, value))) continue;
        seen.push(value);
        edits.push({ field, value: shotEditValue(member, field, names) });
      }
    }
    if (edits.length) alternatives.set(first.id, Object.freeze(edits));
    for (const member of rest) hidden.add(member.id);
  }
  return { hidden, filled, alternatives: alternatives.size ? alternatives : NO_SHOT_ALTERNATIVES };
}

function shotsUnderLabels(document: DocumentShape, shown: DocumentShot[], claims: ReturnType<typeof nativeBrollClaims>,
  alternatives: ReadonlyMap<string, readonly BrollUnmergedEdit[]>) {
  const labels = new Map<string, Set<string>>(), sources = new Set<string>();
  for (const { source } of claims.values()) {
    if (sources.has(source)) labels.set(source, new Set());
    sources.add(source);
  }
  if (!labels.size) return { shots: shown, alternatives };
  for (const { visualText } of [...document.rows, ...archivedBeats(document)]) {
    for (const [, id = ""] of (visualText ?? "").matchAll(/data-broll-id="([^"]*)"/g)) {
      const claim = claims.get(id);
      if (claim && claim.state !== "removed") labels.get(claim.source)?.add(id);
    }
  }
  const edits = new Map(alternatives);
  // why: a file finds a line's shot only by the id on its label, and either of the line's records can hold that id
  const shots = shown.flatMap(shot => {
    const ids = labels.get(claims.get(shot.id)?.source ?? "");
    if (!ids?.size) return [shot];
    const own = alternatives.get(shot.id);
    edits.delete(shot.id);
    if (own) for (const id of ids) edits.set(id, own);
    return Array.from(ids, id => id === shot.id ? shot : { ...shot, id });
  });
  return { shots, alternatives: edits };
}

export function nativeRegistryProduction(rows: readonly RegistryCellRow[]) {
  const cells = new Map<string, readonly Run[]>();
  for (const row of rows) {
    cells.set(row.audioText, row.narration);
    cells.set(row.visualText, row.visual);
  }
  const cellOf = (html: FieldHtml): readonly Run[] => cells.get(html ?? "") ?? [];
  return { readers: createProductionReaders(cellOf, noFreeze), plainTextOf: (html: FieldHtml) => toPlainText(cellOf(html)) };
}

function namesUnnamedClaim(cell: readonly Run[], claims: ReturnType<typeof nativeBrollClaims>): boolean {
  return cell.some(run => run.atom === "broll" && claims.get(run.id)?.state === "unnamed");
}

function unnamedClaimLines(rows: () => readonly RegistryCellRow[], claims: ReturnType<typeof nativeBrollClaims>): ReadonlyMap<string, { name: string; desc: string }> {
  const lines = new Map<string, { name: string; desc: string }>();
  if (![...claims.values()].some(claim => claim.state === "unnamed")) return lines;
  const members = nativeBrollMembers(claims);
  for (const { visual } of rows()) if (namesUnnamedClaim(visual, claims)) for (const { id, name, desc } of brollInCell(visual)) {
    const group = members.get(claims.get(id)?.source ?? "");
    if (name && group?.includes(id) && !lines.has(id)) for (const member of group) lines.set(member, { name, desc });
  }
  return lines;
}

export function nativeShotLinesChanged(seeded: ReadonlySet<string> | undefined, previous: RegistryCellRow, row: RegistryCellRow,
  claims: ReturnType<typeof nativeBrollClaims>): boolean {
  if (previous.visualText !== row.visualText && [previous.visual, row.visual].some(cell => namesUnnamedClaim(cell, claims))) return true;
  if (previous.visualText !== row.visualText && !sameNativeValue(...[previous.visual, row.visual].map(cell =>
    cell.flatMap(run => run.atom === "broll" && claims.has(run.id) ? [run.id] : [])) as [string[], string[]])) return true;
  return !!seeded && (previous.visualText !== row.visualText && [previous.visual, row.visual].some(cell => brollInCell(cell).some(line => !claims.has(line.id)))
    || previous.audioText !== row.audioText && row.visual.some(run => run.atom === "broll" && seeded.has(run.id)));
}

export function nativeTagNamesInRows(rows: readonly RegistryCellRow[]): ReadonlySet<string> {
  const { readers } = nativeRegistryProduction(rows);
  return new Set(missingRegistryTags(rows, [], readers).map(tag => registryKey(tag.cat, tag.name)));
}

export function nativeShotLinePlan(document: DocumentShape, rows: readonly RegistryCellRow[], claims?: ReturnType<typeof nativeBrollClaims>) {
  const { readers, plainTextOf } = nativeRegistryProduction(rows);
  return planBrollRecordsInState(document, readers, { id: () => "", docId: () => document.docId }, plainTextOf, () => false,
    undefined, undefined, claims && (id => !claims.has(id)));
}

function hasRemoved(root: Y.Map<Y.Map<unknown>>): boolean {
  for (const record of root.values()) if (record instanceof Y.Map && record.get("removed") === true) return true;
  return false;
}

function repairNames<T extends { name?: string | undefined }>(entries: T[], max: number, keyOf: (name: string, entry: T) => string): T[] {
  if (!entries.some(entry => entry.name && hasLoneSurrogate(entry.name))) return entries;
  const names = settledNames(entries.map(entry => typedText(entry.name)), max, (name, at) => keyOf(name, entries[at] as T));
  entries.forEach((entry, at) => { entry.name = names[at]; });
  return entries;
}

function propNormalizer(tags: DocumentShape["productionTags"]) {
  const byId = new Map<string, DocumentTag>(), byName = new Map<string, DocumentTag>(), position = new Map<DocumentTag, number>();
  tags.forEach((tag, at) => {
    if (!tag?.id || !tag.name) return;
    position.set(tag, at);
    byId.set(tag.id, tag);
    const name = normalizeTagName(tag.name);
    if (tag.cat === "prop" && !byName.has(name)) byName.set(name, tag);
  });
  return (props: unknown) => {
    const relevant = new Set<DocumentTag>();
    const items = (Array.isArray(props) ? props as unknown[] : []).flatMap(prop => typeof prop === "string" ? [{ name: prop, id: undefined }]
      : prop && typeof prop === "object" ? [prop as { id?: unknown; name?: unknown }] : []);
    const names = items.some(prop => !isTagId(prop.id))
      ? settledNames(items.map(prop => typedText(prop.name)), BROLL_PROP_NAME_MAX, normalizeTagName) : [];
    // why: the core normalizer only needs tags reachable by a prop ID or by the first match for an idless name
    for (const [at, prop] of items.entries()) {
      const alias = isTagId(prop.id) ? undefined : byName.get(normalizeTagName(names[at]));
      if (alias) relevant.add(alias);
      const id = isTagId(prop.id) ? prop.id : alias?.id;
      const tag = id ? byId.get(id) : undefined;
      if (tag) relevant.add(tag);
    }
    return [...relevant].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
  };
}

function hydrateTagAlternatives(tag: DocumentTag, tags: NativeRoots["tags"], people: ReadonlySet<string>): void {
  const record = tag.id ? tags.get(tag.id) : undefined;
  const edits = (record instanceof Y.Map ? readNativeTagAlternatives(record, tag.unmergedEdits) : unmergedTagEdits(tag.unmergedEdits))
    .filter(edit => edit.field !== "owner" || people.has(edit.value));
  if (edits.length) tag.unmergedEdits = edits;
  else delete tag.unmergedEdits;
}

// why: someone can label words again while a co-writer deletes their item, and a live label keeps its item's details
function keepDeletedDetails(tag: DocumentTag, tags: NativeRoots["tags"], people: ReadonlySet<string>): void {
  if (!isTagRepeatName(tag.name)) return;
  let last = "";
  for (const [id, record] of tags) {
    const read = (field: string) => decodeNativeValue(record.get(nativeFieldKey(field)))?.value;
    if (!(record instanceof Y.Map) || record.get("removed") !== true || registryKey(tag.cat, tag.name) !== registryKey(String(read("cat")), read("name"))) continue;
    const place = String(record.get("rank")) + " " + id;
    if (place < last) continue;
    last = place;
    for (const field of nativeTagFields) {
      const value = read(field);
      if (typeof value === "string" && (field !== "owner" || people.has(value))) tag[field] = value;
    }
  }
}

export function projectNativeTags(stored: DocumentShape["productionTags"], roots: Pick<NativeRoots, "people" | "tags" | "tagKeys" | "shots">, people: ReadonlySet<string>) {
  const tagsRemoved = hasRemoved(roots.tags) || stored.some(tag => tag && !tag.name);
  if (tagsRemoved) {
    stored = repairNames(stored.filter((tag): tag is DocumentTag => !!tag?.name), 80, (name, tag) => registryKey(tag.cat, name)).filter(tag => !!tag.name);
    ensureTagIds(stored);
  }
  for (const tag of stored) {
    if (!tag) continue;
    if (tag.owner && !people.has(tag.owner)) tag.owner = "";
    if (tag.path === "") delete tag.path;
    hydrateTagAlternatives(tag, roots.tags, people);
  }
  const { tags, groups } = foldTags(stored, roots);
  let lookup: ReturnType<typeof propNormalizer> | undefined;
  return { stored, tags, folds: groups, retired: retiredTags(roots), tagsRemoved, propLookup: () => lookup ??= propNormalizer(tags),
    published: tags.flatMap(tag => tag?.name ? [{ owner: "", notes: "", status: TAG_STATUS_IDS[0], ...tag }] : []) };
}

interface RegistryProjections {
  readonly claims?: ReturnType<typeof nativeBrollClaims>;
  readonly tags?: (stored: DocumentShape["productionTags"], people: ReadonlySet<string>) => ReturnType<typeof projectNativeTags>;
  readonly shots?: typeof foldNativeBrollRecords;
  readonly derivedTags?: (published: readonly DocumentTag[]) => DocumentTag[];
  readonly shotLines?: (document: DocumentShape) => ReturnType<typeof nativeShotLinePlan>;
}

export function projectNativeRegistries(document: DocumentShape, roots: Pick<NativeRoots, "people" | "tags" | "tagKeys" | "shots">, rows: () => readonly RegistryCellRow[],
  projections: RegistryProjections = {}) {
  const claims = projections.claims ?? nativeBrollClaims(roots.shots);
  const projectTags = projections.tags ?? ((stored, people) => projectNativeTags(stored, roots, people));
  let visible: readonly RegistryCellRow[] | undefined;
  const readRows = () => visible ??= rows();
  const shotsRemoved = [...roots.shots].some(([id, record]) => !claims.has(id) && record instanceof Y.Map && record.get("removed") === true) ||
    document.brollShots.some(shot => !claims.has(shot.id) && !shot.name);
  document.people = document.people.filter(person => !!person.name);
  // why: after two renames at once an Undo can leave a shot no name; its script line names it, so its details still show
  const lines = unnamedClaimLines(readRows, claims);
  const normalized = document.brollShots.flatMap(shot => shot.name || !claims.has(shot.id) || lines.has(shot.id)
    ? [{ ...newBrollShot(shot.id, {}), ...shot }] : []);
  if (lines.size) applyBrollRecords(normalized, { create: [], rename: normalized.flatMap(({ id }, at) => {
    const line = lines.get(id);
    return line ? [{ at, ...line }] : [];
  }) });
  if (hasRemoved(roots.people)) document.people = repairNames(document.people, PERSON_NAME_MAX, normalizeTagName).filter(person => !!person.name);
  const people = new Set(document.people.map(person => person.id));
  const { hidden, filled, alternatives } = (!lines.size && projections.shots || foldNativeBrollRecords)(normalized, document.people, claims);
  if (filled.size) for (const shot of normalized) Object.assign(shot, filled.get(shot.id));
  document.brollShots = shotsRemoved ? repairNames(normalized, BROLL_NAME_MAX, normalizeTagName) : normalized;
  const { stored, tags, folds, retired, propLookup, published } = projectTags(document.productionTags, people);
  const derived: DocumentTag[] = projections.derivedTags?.(published)
    ?? missingRegistryTags(document.rows, published, nativeRegistryProduction(readRows()).readers);
  if (derived.length) {
    ensureTagIds([...stored, ...derived]);
    for (const tag of derived) {
      keepDeletedDetails(tag, roots.tags, people);
      hydrateTagAlternatives(tag, roots.tags, people);
    }
  }
  const groups = retired.length ? followRetired(retired, stored, derived, folds, roots) : folds;
  // why: a surviving keyed line seeds its default shot on core reload; unkeyed lines have their own command path
  if (shotsRemoved) {
    const plan = projections.shotLines?.(document) ?? nativeShotLinePlan(document, readRows(), claims);
    applyBrollRecords(document.brollShots, { ...plan, create: plan.create.map(shot => ({ ...shot })) });
  }
  for (const shot of document.brollShots) {
    if (shot.owner && !people.has(shot.owner)) shot.owner = "";
  }
  if (document.brollShots.some(shot => shot.props?.length)) {
    const relevantTags = derived.length ? propNormalizer([...tags, ...derived]) : propLookup();
    for (const shot of document.brollShots) {
      if (!shot.props?.length) continue;
      const props = groups.size ? shot.props.map(prop => {
        const id = prop?.id ? groups.get(prop.id)?.[0] : undefined;
        return id && prop?.id !== id ? { ...prop, id } : prop;
      }) : shot.props;
      shot.props = normalizeBrollProps(props, relevantTags(props));
    }
  }
  const shown = hidden.size || shotsRemoved ? document.brollShots.filter(shot => !!shot.name && !hidden.has(shot.id)) : document.brollShots;
  const labelled = shotsUnderLabels(document, shown, claims, alternatives);
  document.brollShots = labelled.shots;
  document.productionTags = derived.length ? [...published, ...derived] : published;
  return { groups, shotAlternatives: labelled.alternatives };
}

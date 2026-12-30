import * as Y from "yjs";
import { brollPropKey, resolveBrollProps } from "../../../core/document/broll.ts";
import type { BrollProp } from "../../../core/document/broll.ts";
import { normalizeTagName } from "../../../core/document/tags.ts";
import type { DocumentShape } from "../../../core/document/validated.ts";
import type { TagRenameStep } from "../../../core/production/tag-rename.ts";
import { compareNativeRankedIds, nativeRankBetween } from "./rank.ts";
import type { NativeEditingScript } from "./script.ts";
import {
  NATIVE_SHOT_PROPS, nativeShotPropEntries, nativeShotPropKey, newNativeShotProp, newNativeShotProps, resolveNativeShotPropEntries,
  shownNativeShotPropEntries
} from "./shot-props.ts";
import type { NativeShotPropEntry } from "./shot-props.ts";
import { recordlessTag } from "./tag-identity.ts";
import { encodeNativeValue } from "./values.ts";

type PropWrite = (map: Y.Map<unknown>) => void;
type Write = () => void;
type Drop = Pick<NativeShotPropEntry, "key" | "rank">;

export function prepareNativeShotProps(shot: Y.Map<unknown>, tags: DocumentShape["productionTags"], tagGroup: (id: string) => readonly string[] | undefined) {
  const stored = shot.get(NATIVE_SHOT_PROPS);
  if (!(stored instanceof Y.Map)) return null;
  const map: Y.Map<unknown> = stored;
  const bad = new Set<string>();
  const entries = nativeShotPropEntries(map, key => { bad.add(key); });
  const canonical = (id: string) => tagGroup(id)?.[0] ?? id;
  const resolved = resolveNativeShotPropEntries(entries, props => resolveBrollProps(props.map(prop => ({ ...prop, id: canonical(prop.id) })), tags));
  const shown = shownNativeShotPropEntries(resolved);
  const active = entries.filter(entry => !entry.removed);
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  const byRef = new Map(shown.map(entry => [brollPropKey(entry.prop.id, entry.prop.name), entry]));
  function members(entry: (typeof shown)[number]): readonly string[] {
    const group = tagGroup(entry.prop.id);
    return group ? resolved.filter(other => other.prop.id === entry.prop.id).map(other => other.key) : [entry.key];
  }

  function plan(writes: Write[], changes: readonly PropWrite[]): void {
    if (changes.length === 0) return;
    writes.push(() => {
      for (const change of changes) change(map);
    });
  }

  function add(writes: Write[], prop: BrollProp): void {
    const key = nativeShotPropKey(prop), rank = nativeRankBetween(active.at(-1)?.rank ?? null, null);
    plan(writes, [putProp(key, prop, rank, byKey.get(key))]);
  }

  function remove(writes: Write[], ref: string): void {
    const key = ref.startsWith("n:") && !bad.has(ref) ? "n:" + encodeNativeValue(ref.slice(2)) : ref;
    if (bad.has(key)) { plan(writes, [map => { map.delete(key); }]); return; }
    const entry = byRef.get(canonical(ref));
    if (entry) plan(writes, members(entry).map(key => map => { propRecord(map, key).set("removed", true); }));
  }

  function replace(writes: Write[], props: readonly BrollProp[]): void {
    const desired = props.map(prop => {
      const key = byRef.get(brollPropKey(prop.id, prop.name))?.key ?? nativeShotPropKey(prop);
      return { prop, key, entry: byKey.get(key) };
    });
    const kept = new Set(desired.map(entry => entry.key));
    const omitted = active.filter(entry => !kept.has(entry.key));
    const changes: PropWrite[] = omitted.map(({ key }) => map => { propRecord(map, key).set("removed", true); });
    for (const key of bad) if (!kept.has(key)) changes.push(map => { map.delete(key); });
    const positions = new Map(active.map((entry, at) => [entry.key, at]));
    const anchor = rankAnchors(desired.map(({ key }) => positions.get(key) ?? -1));
    let left: Drop | undefined;
    for (const [at, { prop, key, entry }] of desired.entries()) {
      if (anchor.has(at) && entry) {
        left = entry;
        if (entry.prop.name !== prop.name) changes.push(map => { propRecord(map, key).set("name", encodeNativeValue(prop.name)); });
        continue;
      }
      let rightAt = desired.findIndex((_, next) => next > at && anchor.has(next));
      let right = desired[rightAt]?.entry;
      let placement = dropRank(key, left, right);
      while (!placement && right) {
        anchor.delete(rightAt);
        rightAt = desired.findIndex((_, next) => next > at && anchor.has(next));
        right = desired[rightAt]?.entry;
        placement = dropRank(key, left, right);
      }
      const rank = entry && after(entry, left) && (!right || after(right, entry)) ? entry.rank : placement?.rank ?? null;
      changes.push(putProp(key, prop, rank, entry));
      left = { key, rank };
    }
    plan(writes, changes);
  }

  return { distinctCount: shown.length, damaged: bad.size > 0,
    hasName: (name: string) => shown.some(({ prop }) => normalizeTagName(prop.name) === name),
    add, remove, replace };
}

export function replaceNativeShotProps(writes: Write[], shot: Y.Map<unknown>, tags: DocumentShape["productionTags"],
  tagGroup: (id: string) => readonly string[] | undefined, props: readonly BrollProp[]): void {
  const list = prepareNativeShotProps(shot, tags, tagGroup);
  if (list) list.replace(writes, props);
  else writes.push(() => { shot.set(NATIVE_SHOT_PROPS, newNativeShotProps(props)); });
}

interface PropRename {
  readonly holds: (prop: BrollProp) => boolean;
  readonly records: readonly string[];
  readonly to: BrollProp;
}

export function planNativePropRenames(script: NativeEditingScript, steps: readonly TagRenameStep[], created?: string): Write[] {
  const document = script.reader.document(), tags = document.productionTags, living = new Set(tags.map(tag => tag?.id));
  const { reader } = script, renames = steps.flatMap(({ cat, from, to }): PropRename[] => {
    const name = normalizeTagName(from), item = cat === "prop" ? tags.find(tag => tag?.cat === cat && normalizeTagName(tag.name) === name) : undefined;
    if (!item?.id) return [];
    const { id: shown } = item, group = reader.tagGroup(shown) ?? [shown];
    // why: an item that stands only in the text is shown with an id that a later item of its old name takes over
    const recordless = !!recordlessTag(script, document, shown), id = created ?? (recordless ? "" : shown);
    // why: a prop whose item was deleted shows the item standing under its name, so it goes where that item goes
    const holds = (prop: BrollProp) => group.includes(reader.tagGroup(prop.id)?.[0] ?? prop.id) ||
      !living.has(prop.id) && !reader.tagGroup(prop.id) && normalizeTagName(prop.name) === name;
    return [{ holds, records: recordless ? [] : group, to: { id, name: to } }];
  });
  if (!renames.length) return [];
  return [() => {
    for (const shot of script.roots.shots.values()) if (shot instanceof Y.Map && shot.get("removed") !== true) {
      for (const rename of renames) renameNativeShotProp(shot, rename);
    }
  }];
}

function renameNativeShotProp(shot: Y.Map<unknown>, { holds, records, to }: PropRename): void {
  const map = shot.get(NATIVE_SHOT_PROPS);
  if (!(map instanceof Y.Map)) return;
  const entries = nativeShotPropEntries(map), target = nativeShotPropKey(to);
  let held = entries.find(entry => entry.key === target);
  for (const entry of entries) {
    if (entry.removed || !holds(entry.prop)) continue;
    if (records.includes(entry.key) || !to.id && entry.prop.id) {
      if (entry.prop.name !== to.name) propRecord(map, entry.key).set("name", encodeNativeValue(to.name));
      continue;
    }
    propRecord(map, entry.key).set("removed", true);
    if (held && !held.removed) continue;
    putProp(target, to, entry.rank, held)(map);
    held = { key: target, prop: to, rank: entry.rank, removed: false };
  }
}

function after(entry: Drop, lower: Drop | undefined): boolean {
  return !lower || compareNativeRankedIds(lower.key, lower.rank, entry.key, entry.rank) < 0;
}

function propRecord(map: Y.Map<unknown>, key: string): Y.Map<unknown> {
  return map.get(key) as Y.Map<unknown>;
}

function writeRank(record: Y.Map<unknown>, rank: string | null): void {
  if (rank === null) record.delete("rank");
  else record.set("rank", rank);
}

function putProp(key: string, prop: BrollProp, rank: string | null, entry: NativeShotPropEntry | undefined): PropWrite {
  return map => {
    if (!entry) { map.set(key, newNativeShotProp(prop, rank)); return; }
    const record = propRecord(map, key);
    if (entry.prop.name !== prop.name) record.set("name", encodeNativeValue(prop.name));
    if (entry.rank !== rank) writeRank(record, rank);
    if (entry.removed) record.delete("removed");
  };
}

function dropRank(key: string, left: Drop | undefined, right: Drop | undefined): { rank: string | null } | null {
  if (right && right.rank === (left?.rank ?? null)) {
    return (!left || left.key < key) && key < right.key ? { rank: right.rank } : null;
  }
  return { rank: nativeRankBetween(left?.rank ?? null, right?.rank ?? null) };
}

function rankAnchors(positions: readonly number[]): Set<number> {
  const lengths = positions.map(() => 0), previous = positions.map(() => -1);
  let best = -1;
  for (const [at, position] of positions.entries()) {
    if (position < 0) continue;
    lengths[at] = 1;
    for (let prior = 0; prior < at; prior++) {
      const length = (lengths[prior] ?? 0) + 1;
      if ((positions[prior] ?? -1) >= 0 && (positions[prior] as number) < position && length > lengths[at]) {
        lengths[at] = length;
        previous[at] = prior;
      }
    }
    if (best < 0 || lengths[at] > (lengths[best] ?? 0)) best = at;
  }
  const anchors = new Set<number>();
  for (let at = best; at >= 0; at = previous[at] ?? -1) anchors.add(at);
  return anchors;
}

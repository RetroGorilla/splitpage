import { isTagRepeatName, isTagSplitFrom, keepsWholeTagWords, registryKey, tagCategoryId, tagPlaceStem, tagPlaceWords } from "../document/tags.ts";
import type { TagCategoryId } from "../document/tags.ts";
import type { ProductionReaders, ProductionRow } from "./ports.ts";
import { TAG_FIELDS } from "./tags.ts";

export const PLACE_CATEGORIES: readonly TagCategoryId[] = Object.freeze(["vfx", "sound"]);

type PlacedItem = {
  readonly key: string; readonly name: string; readonly mentions: readonly { readonly cue?: true }[]; readonly unmergedEdits?: readonly unknown[] | undefined;
  readonly owner?: string | undefined; readonly notes?: string | undefined; readonly path?: string | undefined; readonly status?: string | undefined;
};
type PlacedMention = { readonly rowId: string; readonly rowIndex: number; readonly field: string; readonly text: string; readonly cue?: true };
type NamedItem = { readonly name: string; readonly mentions: readonly PlacedMention[] };

export function isPlaceCategory(cat: string): boolean {
  return (PLACE_CATEGORIES as readonly string[]).includes(cat);
}

// why: a sound cue line carries no label to hold details of its own, so it stays with its item
export function isPlacedItem(cat: string, item: { readonly mentions: readonly { readonly cue?: true }[] }): boolean {
  return isPlaceCategory(cat) && item.mentions.some(mention => !mention.cue);
}

function shownWords(text: string, name: string): string {
  return text.trim() ? text : tagPlaceWords(name);
}

export function shownTagName(cat: string, item: NamedItem): string {
  return isPlaceCategory(cat) ? shownWords(item.mentions.find(mention => !mention.cue)?.text ?? "", item.name) : item.name;
}

// why: a held edit must not move to another repeat in the cell, so a repeat's key goes stale when the repeats change
function placeKey(itemKey: string, rowId: string, field: string, ordinal: number, words: readonly string[]): string {
  return JSON.stringify([itemKey, rowId, field, ...(words.length > 1 ? [ordinal, words.length, words[ordinal]] : [])]);
}

const DETAILS = ["owner", "notes", "path"] as const;

const stemOf = (item: PlacedItem) => item.key.slice(0, item.key.indexOf(" ") + 1) + tagPlaceStem(item.name);

function saysAll(other: PlacedItem, item: PlacedItem): boolean {
  return DETAILS.every(field => !item[field] || item[field] === other[field]);
}

// why: a repeat has its own item from the start, so once its words are gone an item that says nothing more than
// another one's is left over; an item with a plain name always stays, since a person may have added it by hand
export function withoutSpentPlaces<T extends PlacedItem>(items: readonly T[]): readonly T[] {
  const filled = (item: T) => DETAILS.filter(field => item[field]);
  const waiting = items.filter(item => isTagRepeatName(item.name) && keepsWholeTagWords(item.name) && !item.mentions.length && (item.status ?? "needed") === "needed" &&
    !item.unmergedEdits?.length).sort((a, b) => filled(b).length - filled(a).length);
  if (!waiting.length) return items;
  const spent = new Set(waiting), kept = grouped(items.filter(item => !spent.has(item)), stemOf);
  for (const item of waiting) {
    const stem = stemOf(item), others = kept.get(stem) ?? [];
    if (others.some(other => saysAll(other, item))) continue;
    spent.delete(item);
    kept.set(stem, [...others, item]);
  }
  return items.filter(item => !spent.has(item));
}

// why: a leftover hidden behind a deleted row would take that row's place in the list
export function withHiddenPlaces<T extends PlacedItem>(items: readonly T[], deleted: readonly T[]): readonly T[] {
  const shown = new Set(withoutSpentPlaces(items)), gone = new Set(deleted.map(item => item.key));
  const stay = [...shown].filter(item => !gone.has(item.key)), hides = (other: T, item: T) => stemOf(other) === stemOf(item) && saysAll(other, item);
  return [...deleted, ...items.filter(item => !shown.has(item) && deleted.some(other => hides(other, item)) && !stay.some(other => hides(other, item)))];
}

function unplacedItems<T extends PlacedItem>(all: readonly T[]): T[] {
  return withoutSpentPlaces(all).flatMap(item => {
    const cues = item.mentions.filter(mention => mention.cue);
    return cues.length || !item.mentions.length ? [cues.length === item.mentions.length ? item : { ...item, mentions: cues }] : [];
  });
}

export function placeRows<T extends NamedItem & { readonly key: string }>(items: readonly T[]): T[] {
  const placed = items.flatMap(item => {
    const cells = grouped(item.mentions.filter(mention => !mention.cue), mention => JSON.stringify([mention.rowId, mention.field]));
    return [...cells.values()].flatMap(mentions => {
      const words = mentions.map(mention => shownWords(mention.text, item.name));
      return mentions.map((mention, ordinal) => {
        const key = item.mentions.length > 1 ? placeKey(item.key, mention.rowId, mention.field, ordinal, words) : item.key;
        return { mention, row: { ...item, key, name: shownWords(mention.text, item.name), mentions: [mention] } };
      });
    });
  });
  const fields: readonly string[] = TAG_FIELDS;
  const rest = unplacedItems(items).map(item => ({ ...item, name: tagPlaceWords(item.name) }));
  const rows = [...placed, ...rest.flatMap(row => row.mentions[0] ? [{ mention: row.mentions[0], row }] : [])];
  rows.sort((a, b) => a.mention.rowIndex - b.mention.rowIndex || fields.indexOf(a.mention.field) - fields.indexOf(b.mention.field));
  return [...rows.map(({ row }) => row), ...rest.filter(item => !item.mentions.length)];
}

export type ProductionPlace<T> = {
  readonly key: string;
  readonly item: T;
  readonly text: string;
  readonly rowId: string;
  readonly rowIndex: number;
  readonly field: (typeof TAG_FIELDS)[number];
  readonly ordinal: number;
  readonly repeated: boolean;
};

export type ProductionPlaces<T> = { readonly placed: readonly ProductionPlace<T>[]; readonly unplaced: readonly T[] };

export type TrackedPlace<T> = { readonly id: string; readonly place: ProductionPlace<T> };
export type TrackedPlaces<T> = { readonly placed: readonly TrackedPlace<T>[]; readonly unplaced: readonly { readonly id: string; readonly item: T }[] };

function grouped<V>(values: readonly V[], keyOf: (value: V) => string): Map<string, V[]> {
  const out = new Map<string, V[]>();
  for (const value of values) {
    const key = keyOf(value), list = out.get(key);
    if (list) list.push(value); else out.set(key, [value]);
  }
  return out;
}

export type SeenPlace = { readonly key: string; readonly name: string; readonly text: string };

export type PlaceCounts = { readonly before: ReadonlyMap<string, number>; readonly now: ReadonlyMap<string, number> };

export function countPlaces(keys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of keys) out.set(key, (out.get(key) ?? 0) + 1);
  return out;
}

// why: a split brings an item new to the script, and its Undo gives the old item one more place; a move does neither
export function samePlaces(before: readonly SeenPlace[], now: readonly SeenPlace[], counts: PlaceCounts): boolean {
  return before.length === now.length && before.every((old, at) => {
    const place = now[at];
    if (!place) return false;
    if (old.key === place.key) return old.text === place.text || !before.some(({ key, text }) => key === place.key && text === place.text);
    return old.text === place.text && (isTagSplitFrom(place.name, old.name) && !counts.before.has(place.key) ||
      isTagSplitFrom(old.name, place.name) && !counts.now.has(old.key) && (counts.now.get(place.key) ?? 0) > (counts.before.get(place.key) ?? 0));
  });
}

function seenPlace<T extends PlacedItem>({ item, text }: ProductionPlace<T>): SeenPlace {
  return { key: item.key, name: item.name, text };
}

// why: a place's item changes when it gets its own details, so an open row follows the place, not the item
export function trackPlaces<T extends PlacedItem>(before: TrackedPlaces<T> | null, now: ProductionPlaces<T>): TrackedPlaces<T> {
  const ids = new Map<ProductionPlace<T>, string>(), left = new Set(before?.placed ?? []);
  const cellOf = (place: ProductionPlace<T>) => JSON.stringify([place.rowId, place.field]);
  const pair = (old: TrackedPlace<T>, place: ProductionPlace<T>) => { ids.set(place, old.id); left.delete(old); };
  const counts = { before: countPlaces((before?.placed ?? []).map(({ place }) => place.item.key)), now: countPlaces(now.placed.map(({ item }) => item.key)) };
  const lineUp = (old: readonly TrackedPlace<T>[], places: readonly ProductionPlace<T>[]) =>
    samePlaces(old.map(({ place }) => seenPlace(place)), places.map(seenPlace), counts);
  const cells = grouped(before?.placed ?? [], ({ place }) => cellOf(place));
  for (const [cell, places] of grouped(now.placed, cellOf)) {
    const old = cells.get(cell) ?? [];
    if (lineUp(old, places)) old.forEach((entry, at) => { pair(entry, places[at] as ProductionPlace<T>); });
  }
  const pairItems = (within: (place: ProductionPlace<T>) => string) => {
    const keyOf = (place: ProductionPlace<T>) => within(place) + " " + place.item.key;
    const old = grouped([...left], ({ place }) => keyOf(place));
    for (const [key, places] of grouped(now.placed.filter(place => !ids.has(place)), keyOf)) {
      const entries = old.get(key) ?? [], byText = new Map(entries.map(entry => [entry.place.text, entry]));
      if (lineUp(entries, places)) entries.forEach((entry, at) => { pair(entry, places[at] as ProductionPlace<T>); });
      else if (byText.size === places.length && entries.length === places.length && new Set(places.map(place => place.text)).size === places.length) {
        for (const place of places) { const entry = byText.get(place.text); if (entry) pair(entry, place); }
      }
    }
  };
  pairItems(cellOf);
  pairItems(() => "");
  const used = new Set((before?.placed ?? []).map(({ id }) => id));
  const fresh = (key: string): string => {
    let id = key;
    for (let turn = 2; used.has(id); turn++) id = key + " #" + turn;
    used.add(id);
    return id;
  };
  const placed = now.placed.map(place => ({ id: ids.get(place) ?? fresh(place.key), place }));
  for (const { id } of left) used.delete(id);
  return { placed, unplaced: now.unplaced.map(item => ({ id: fresh(item.key), item })) };
}

export function productionPlaces<T extends PlacedItem>(
  rows: readonly ProductionRow[],
  items: readonly T[],
  cats: readonly TagCategoryId[],
  readers: Pick<ProductionReaders, "tagsInField">
): ProductionPlaces<T> {
  const byKey = new Map(items.map(item => [item.key, item]));
  const placed: ProductionPlace<T>[] = [];
  rows.forEach((row, rowIndex) => {
    for (const field of TAG_FIELDS) {
      const ordinals = new Map<string, number>();
      const found = readers.tagsInField(row[field]).flatMap(tag => {
        const cat = tag.cue ? null : tagCategoryId(tag.catId), item = cat && cats.includes(cat) ? byKey.get(registryKey(cat, tag.name)) : undefined;
        return item ? [{ item, text: shownWords(tag.text, item.name) }] : [];
      });
      const words = grouped(found, ({ item }) => item.key);
      for (const { item, text } of found) {
        const ordinal = ordinals.get(item.key) ?? 0, repeated = item.mentions.length > 1;
        ordinals.set(item.key, ordinal + 1);
        placed.push({
          key: repeated ? placeKey(item.key, row.id, field, ordinal, (words.get(item.key) ?? []).map(entry => entry.text)) : item.key,
          item, text, rowId: row.id, rowIndex, field, ordinal, repeated
        });
      }
    }
  });
  return { placed, unplaced: unplacedItems(items) };
}

import { registryKey, tagCategoryId, tagPlaceWords } from "../document/tags.ts";
import type { TagCategoryId } from "../document/tags.ts";
import type { ProductionReaders, ProductionRow } from "./ports.ts";
import { TAG_FIELDS } from "./tags.ts";

export const PLACE_CATEGORIES: readonly TagCategoryId[] = Object.freeze(["vfx"]);

type PlacedItem = { readonly key: string; readonly name: string; readonly mentions: readonly unknown[] };
type PlacedMention = { readonly rowId: string; readonly rowIndex: number; readonly field: string; readonly text: string };
type NamedItem = { readonly name: string; readonly mentions: readonly PlacedMention[] };

export function isPlaceCategory(cat: string): boolean {
  return (PLACE_CATEGORIES as readonly string[]).includes(cat);
}

export function shownTagName(cat: string, item: NamedItem): string {
  return isPlaceCategory(cat) ? item.mentions[0]?.text || tagPlaceWords(item.name) : item.name;
}

function placeKey(itemKey: string, rowId: string, field: string, ordinal: number): string {
  return JSON.stringify([itemKey, rowId, field, ordinal]);
}

export function placeRows<T extends NamedItem & { readonly key: string }>(items: readonly T[]): T[] {
  const placed = items.flatMap(item => {
    const ordinals = new Map<string, number>();
    return item.mentions.map(mention => {
      const cell = JSON.stringify([mention.rowId, mention.field]), ordinal = ordinals.get(cell) ?? 0;
      ordinals.set(cell, ordinal + 1);
      const key = item.mentions.length > 1 ? placeKey(item.key, mention.rowId, mention.field, ordinal) : item.key;
      return { mention, row: { ...item, key, name: mention.text || tagPlaceWords(item.name), mentions: [mention] } };
    });
  });
  const fields: readonly string[] = TAG_FIELDS;
  placed.sort((a, b) => a.mention.rowIndex - b.mention.rowIndex || fields.indexOf(a.mention.field) - fields.indexOf(b.mention.field));
  return [...placed.map(({ row }) => row), ...items.filter(item => !item.mentions.length).map(item => ({ ...item, name: tagPlaceWords(item.name) }))];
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

// why: a place's item changes when it gets its own details, so an open row follows the place, not the item
export function trackPlaces<T extends PlacedItem>(before: TrackedPlaces<T> | null, now: ProductionPlaces<T>): TrackedPlaces<T> {
  const ids = new Map<ProductionPlace<T>, string>(), left = new Set(before?.placed ?? []);
  const cellOf = (place: ProductionPlace<T>) => JSON.stringify([place.rowId, place.field]);
  const pair = (old: TrackedPlace<T>, place: ProductionPlace<T>) => { ids.set(place, old.id); left.delete(old); };
  const cells = grouped(before?.placed ?? [], ({ place }) => cellOf(place));
  for (const [cell, places] of grouped(now.placed, cellOf)) {
    const old = cells.get(cell) ?? [];
    if (old.length === places.length && old.every(({ place }, at) => place.item.key === places[at]?.item.key || place.text === places[at]?.text)) {
      old.forEach((entry, at) => { pair(entry, places[at] as ProductionPlace<T>); });
    }
  }
  const pairItems = (within: (place: ProductionPlace<T>) => string) => {
    const keyOf = (place: ProductionPlace<T>) => within(place) + " " + place.item.key;
    const old = grouped([...left], ({ place }) => keyOf(place));
    for (const [key, places] of grouped(now.placed.filter(place => !ids.has(place)), keyOf)) {
      const entries = old.get(key);
      if (entries?.length === places.length) entries.forEach((entry, at) => { pair(entry, places[at] as ProductionPlace<T>); });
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
      for (const found of readers.tagsInField(row[field])) {
        const cat = tagCategoryId(found.catId);
        if (!cat || !cats.includes(cat)) continue;
        const item = byKey.get(registryKey(cat, found.name));
        if (!item) continue;
        const ordinal = ordinals.get(item.key) ?? 0, repeated = item.mentions.length > 1;
        ordinals.set(item.key, ordinal + 1);
        placed.push({
          key: repeated ? placeKey(item.key, row.id, field, ordinal) : item.key,
          item, text: found.text || item.name, rowId: row.id, rowIndex, field, ordinal, repeated
        });
      }
    }
  });
  return { placed, unplaced: items.filter(item => !item.mentions.length) };
}

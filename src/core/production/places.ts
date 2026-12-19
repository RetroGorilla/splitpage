import { registryKey, tagCategoryId } from "../document/tags.ts";
import type { TagCategoryId } from "../document/tags.ts";
import type { ProductionReaders, ProductionRow } from "./ports.ts";
import { TAG_FIELDS } from "./tags.ts";

type PlacedItem = { readonly key: string; readonly name: string; readonly mentions: readonly unknown[] };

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
          key: repeated ? JSON.stringify([item.key, row.id, field, ordinal]) : item.key,
          item, text: found.text || item.name, rowId: row.id, rowIndex, field, ordinal, repeated
        });
      }
    }
  });
  return { placed, unplaced: items.filter(item => !item.mentions.length) };
}

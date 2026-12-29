import { tagPlaceWords } from "../../core/document/tags.ts";
import type { PresentedProductionEntry } from "../../core/production/index.ts";
import { PLACE_CATEGORIES, isPlacedItem, productionPlaces, trackPlaces } from "../../core/production/places.ts";
import type { TrackedPlaces } from "../../core/production/places.ts";
import { TAG_FIELDS } from "../../core/production/tags.ts";
import type { TagSheetPorts, TagSheetWriters } from "./ports.ts";
import { POST_CATEGORIES, sheetEntries } from "./sheet-table.ts";

export interface PostPlaces {
  readonly entries: () => readonly PresentedProductionEntry[];
  readonly writers: TagSheetWriters;
  readonly idOf: (key: string) => string | null;
  readonly forget: () => void;
}

export function isPlaceEntry(item: PresentedProductionEntry): boolean {
  return isPlacedItem(item.cat.id, item);
}

function scriptOrder(a: PresentedProductionEntry, b: PresentedProductionEntry): number {
  const [from] = a.mentions, [to] = b.mentions;
  return from && to ? from.rowIndex - to.rowIndex || TAG_FIELDS.indexOf(from.field) - TAG_FIELDS.indexOf(to.field) : Number(!from) - Number(!to);
}

export function createPostPlaces(ports: Pick<TagSheetPorts, "document" | "production" | "text" | "writers">): PostPlaces {
  let tracked: TrackedPlaces<PresentedProductionEntry> | null = null;
  let read: { readonly source: readonly PresentedProductionEntry[]; readonly doc: unknown; readonly entries: readonly PresentedProductionEntry[] } | null = null;
  let keys = new Map<string, string>();

  function entries(): readonly PresentedProductionEntry[] {
    const doc = ports.document.current(), source = sheetEntries(ports);
    if (read && read.doc === doc && read.source === source) return read.entries;
    const items = source.filter(item => POST_CATEGORIES.includes(item.cat.id));
    tracked = trackPlaces(tracked, productionPlaces(doc?.rows ?? [], items, PLACE_CATEGORIES, ports.text.productionReaders));
    keys = new Map([...tracked.placed.map(({ id, place }) => [id, place.key] as const), ...tracked.unplaced.map(({ id, item }) => [id, item.key] as const)]);
    const placed = tracked.placed.map(({ id, place }) => ({
      ...place.item, key: id, name: place.text,
      mentions: place.item.mentions.filter(mention => mention.rowId === place.rowId && mention.field === place.field && !mention.cue).slice(0, 1)
    }));
    const unplaced = tracked.unplaced.map(({ id, item }) => ({ ...item, key: id, name: tagPlaceWords(item.name) }));
    const made = [...placed, ...unplaced].sort(scriptOrder);
    read = { source, doc, entries: made };
    return made;
  }

  function keyOf(id: string): string {
    entries();
    return keys.get(id) ?? id;
  }

  const { writers } = ports;
  return Object.freeze({
    entries,
    idOf: (key: string) => {
      entries();
      for (const [id, current] of keys) if (current === key) return id;
      return null;
    },
    forget: () => { tracked = null; read = null; },
    writers: Object.freeze({
      ...writers,
      setStatus: (id: string, status: string | null) => { writers.setStatus(keyOf(id), status); },
      setStatusOf: (ids: readonly string[], status: string, notShown: number) => {
        entries();
        writers.setStatusOf(ids.map(id => keys.get(id) ?? id), status, notShown);
      },
      setOwner: (id: string, person: string) => { writers.setOwner(keyOf(id), person); },
      setNotes: (id: string, text: string, resubmit?: boolean, box?: HTMLTextAreaElement) => { writers.setNotes(keyOf(id), text, resubmit, box); },
      setPath: (id: string, text: string, resubmit?: boolean, box?: HTMLInputElement) => { writers.setPath(keyOf(id), text, resubmit, box); },
      draft: (field: "notes" | "path", id: string, box?: HTMLInputElement | HTMLTextAreaElement) => writers.draft(field, keyOf(id), box),
      rename: (id: string, name: string, merge?: boolean, since?: string) => writers.rename(keyOf(id), name, merge, since),
      removeLabel: (id: string) => {
        const cueRow = entries().find(item => item.key === id)?.mentions.some(mention => mention.cue);
        writers.removeLabel(keyOf(id), cueRow ? true : undefined);
      },
      deleteFromList: (id: string) => { writers.deleteFromList(keyOf(id)); },
      tagAll: (id: string) => { writers.tagAll(keyOf(id)); },
      untagged: (id: string) => writers.untagged(keyOf(id))
    })
  });
}

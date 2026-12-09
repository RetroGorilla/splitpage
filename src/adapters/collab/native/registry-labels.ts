import { noFreeze } from "../../../core/document/freeze.ts";
import { registryKey, tagCategoryId, tagKey } from "../../../core/document/tags.ts";
import type { DocumentTag } from "../../../core/document/validated.ts";
import { createProductionReaders } from "../../../core/production/readers.ts";
import { missingRegistryTag, TAG_FIELDS } from "../../../core/production/tags.ts";
import { tagIds, tagNameOf } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";

interface LabelRow {
  readonly id: string;
  readonly visualText: string;
  readonly audioText: string;
  readonly visual: readonly Run[];
  readonly narration: readonly Run[];
}

interface Label {
  readonly key: string;
  readonly registryKey: string;
  readonly tag: DocumentTag | null;
  readonly phase: number;
  readonly order: number;
}

interface Occurrence extends Label {
  readonly cell: number;
  index: number;
}

function labelsInCell(html: string, runs: readonly Run[]): Label[] {
  if (!runs.some(({ marks }) => marks.tag || marks.cue)) return [];
  const readers = createProductionReaders(() => runs, noFreeze);
  const labels = new Map<string, Label>();
  const add = (phase: number, catId: string, name: string) => {
    const cat = tagCategoryId(catId);
    if (!cat) return;
    const key = phase + ":" + (phase === 0 ? tagKey(cat, name) : cat + ":" + name);
    if (labels.has(key)) return;
    const tag = missingRegistryTag(cat, name);
    labels.set(key, { key, registryKey: tag ? registryKey(cat, tag.name) : "", tag, phase, order: labels.size });
  };
  // why: reload gives all visible mentions precedence over the stored mark IDs used as a fallback.
  for (const { catId, name } of readers.tagsInField(html)) add(0, catId, name);
  for (const id of tagIds(runs)) {
    const tag = tagNameOf(id);
    if (tag) add(1, tag.cat, tag.name);
  }
  return [...labels.values()];
}

// why: removing the first occurrence of a repeated label must not scan all the cells that still use it.
function place(heap: Occurrence[], at: number, item: Occurrence): void {
  let parent = Math.floor((at - 1) / 2);
  if (at > 0 && (heap[parent] as Occurrence).cell > item.cell) {
    while (at > 0 && (heap[parent] as Occurrence).cell > item.cell) {
      const moved = heap[parent] as Occurrence;
      heap[at] = moved;
      moved.index = at;
      at = parent;
      parent = Math.floor((at - 1) / 2);
    }
  } else {
    for (let child = at * 2 + 1; child < heap.length; child = at * 2 + 1) {
      const right = heap[child + 1];
      if (right && right.cell < (heap[child] as Occurrence).cell) child++;
      const moved = heap[child] as Occurrence;
      if (moved.cell >= item.cell) break;
      heap[at] = moved;
      moved.index = at;
      at = child;
    }
  }
  heap[at] = item;
  item.index = at;
}

export class NativeRegistryLabels {
  private readonly positions = new Map<string, number>();
  private readonly cells = new Map<number, Occurrence[]>();
  private readonly byLabel = new Map<string, Occurrence[]>();
  private readonly missing = new Map<string, Occurrence>();
  private published: readonly DocumentTag[] | undefined;
  private registered = new Set<string>();

  constructor(rows: readonly LabelRow[]) {
    rows.forEach((row, index) => {
      this.positions.set(row.id, index);
      this.update(row);
    });
  }

  update(row: LabelRow, previous?: LabelRow): boolean {
    const position = this.positions.get(row.id);
    if (position === undefined) return false;
    const changed = TAG_FIELDS.map((field, offset) => {
      if (row[field] === previous?.[field]) return false;
      return this.replace(2 * position + offset, labelsInCell(row[field], field === "visualText" ? row.visual : row.narration));
    });
    return changed.some(Boolean);
  }

  private replace(cell: number, labels: Label[]): boolean {
    const previous = this.cells.get(cell) ?? [];
    if (labels.length === previous.length && labels.every((label, index) => {
      const old = previous[index];
      return label.key === old?.key && label.tag?.name === old.tag?.name;
    })) return false;
    const affected = new Set<string>();
    for (const occurrence of previous) {
      const heap = this.byLabel.get(occurrence.key) as Occurrence[];
      const last = heap.pop() as Occurrence;
      if (last !== occurrence) place(heap, occurrence.index, last);
      if (!heap.length) this.byLabel.delete(occurrence.key);
      affected.add(occurrence.key);
    }
    const next = labels.map(label => {
      const heap = this.byLabel.get(label.key) ?? [];
      const occurrence = { ...label, cell, index: heap.length };
      place(heap, heap.length, occurrence);
      this.byLabel.set(label.key, heap);
      affected.add(label.key);
      return occurrence;
    });
    if (next.length) this.cells.set(cell, next);
    else this.cells.delete(cell);
    for (const key of affected) this.refreshMissing(key);
    return true;
  }

  private refreshMissing(key: string): void {
    const first = this.byLabel.get(key)?.[0];
    if (first?.tag && !this.registered.has(first.registryKey)) this.missing.set(key, first);
    else this.missing.delete(key);
  }

  derive(published: readonly DocumentTag[]): DocumentTag[] {
    if (this.published !== published) {
      this.published = published;
      this.registered = new Set(published.map(tag => registryKey(tag.cat, tag.name)));
      for (const key of this.byLabel.keys()) this.refreshMissing(key);
    }
    const seen = new Set<string>();
    const ordered = [...this.missing.values()].sort((a, b) => a.phase - b.phase || a.cell - b.cell || a.order - b.order);
    return ordered.flatMap(({ tag, registryKey: key }) => {
      if (!tag || seen.has(key)) return [];
      seen.add(key);
      return [{ ...tag }];
    });
  }
}

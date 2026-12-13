import * as Y from "yjs";
import { nativeItemLength } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import { sameNativeValue } from "./values.ts";

interface Section {
  readonly beat: string;
  readonly source: string;
  readonly group: string;
  readonly parent: string;
  readonly cut: number;
  readonly text: Y.Text;
  readonly part: number;
  readonly start: number;
  readonly end: number;
  readonly items: readonly NativeDeltaItem[];
}

function foldedJoins(stored: readonly NativeDeltaItem[]) {
  const seen = new Set<string>();
  let items: NativeDeltaItem[] | undefined;
  for (let i = stored.length - 1; i >= 0; i--) {
    const item = stored[i], join = item?.attributes?.visualJoin;
    if (!item || !join || typeof join !== "object" || !("member" in join) || typeof join.member !== "string") continue;
    if (seen.has(join.member)) (items ??= stored.slice())[i] = { ...item, folded: true };
    seen.add(join.member);
  }
  return items ?? stored;
}

function sections(source: string, text: Y.Text, stored: readonly NativeDeltaItem[]): Section[] {
  const items = foldedJoins(stored), spans: Section[] = [];
  let beat = source, group = source, parent = "", cut = 0, part = 0, start = 0, index = 0, first = 0;
  for (const [i, item] of items.entries()) {
    const marker = item.insert;
    if (typeof marker !== "string" && typeof marker.v === "string" && marker.v && marker.v !== source
      && (marker.part === undefined || typeof marker.part === "number" && Number.isSafeInteger(marker.part) && marker.part > 0)) {
      spans.push({ beat, source, text, group, parent, cut, part, start, end: index, items: items.slice(first, i) });
      beat = marker.v;
      group = typeof marker.group === "string" ? marker.group : source;
      parent = typeof marker.parent === "string" ? marker.parent : source;
      cut = typeof marker.cut === "number" ? marker.cut : 0;
      part = marker.part ?? 0;
      start = index + 1;
      first = i + 1;
    }
    index += nativeItemLength(item);
  }
  spans.push({ beat, source, text, group, parent, cut, part, start, end: index, items: first ? items.slice(first) : items });
  // why: cuts in earlier joined members can all claim the same tail. It follows the last cut in reading order.
  for (let i = 1; i < spans.length; i++) {
    const previous = spans[i - 1], current = spans[i];
    if (!previous || !current || previous.items.length || previous.group !== current.group || previous.parent !== current.parent
      || !previous.part && !current.part || previous.cut <= current.cut) continue;
    spans[i - 1] = { ...previous, beat: current.beat, part: current.part, cut: current.cut };
    spans[i] = { ...current, beat: previous.beat, part: previous.part, cut: previous.cut };
  }
  return spans;
}

export class NativeVisualSpans {
  private readonly bySource = new Map<string, Section[]>();
  private readonly owners = new WeakMap<Y.Text, Section[]>();
  private readonly cuts = new Map<string, Section[]>();

  update(source: string, text: Y.Text | undefined, items: readonly NativeDeltaItem[], dirty: Set<string>): boolean {
    const old = this.bySource.get(source) ?? [], next = text ? sections(source, text, items) : [];
    let changed = old.length !== next.length;
    for (const previous of old) {
      if (previous.beat === source) continue;
      const rest = this.cuts.get(previous.beat)?.filter(cell => cell.source !== source);
      if (rest?.length) this.cuts.set(previous.beat, rest);
      else this.cuts.delete(previous.beat);
    }
    if (text) {
      this.bySource.set(source, next);
      this.owners.set(text, next);
    } else this.bySource.delete(source);
    for (const [index, cell] of next.entries()) {
      const prior = old[index];
      if (prior?.beat !== cell.beat || prior.part !== cell.part) changed = true;
      if (cell.beat !== source) {
        const parts = this.cuts.get(cell.beat) ?? [];
        parts.push(cell);
        parts.sort((a, b) => a.part - b.part || (a.source < b.source ? -1 : a.source > b.source ? 1 : a.start - b.start));
        this.cuts.set(cell.beat, parts);
      }
      if (next.length === 1 || !prior || !sameNativeValue(prior.items, cell.items)) dirty.add(cell.beat);
    }
    if (changed) for (const cell of [...old, ...next]) dirty.add(cell.beat);
    return changed;
  }

  cells(beat: string): readonly Section[] {
    const own = this.bySource.get(beat)?.[0], parts = this.cuts.get(beat);
    if (!parts) return own ? [own] : [];
    return own?.items.length ? [own, ...parts] : parts;
  }

  owner(text: Y.AbsolutePosition["type"], index: number, assoc: number) {
    const cell = text instanceof Y.Text && this.owners.get(text)?.find(part => index >= part.start && index <= part.end);
    return cell ? { beat: cell.beat, inside: assoc < 0 ? index > cell.start : index < cell.end } : null;
  }

  // why: concurrent inserts have the same rank, but the order of the new narration records can differ from the cuts
  orderTies<T extends { rank: string; block: { kind: string; id: string } }>(order: T[]): T[] {
    if (!this.cuts.size) return order;
    const slots = new Map<string, number[]>();
    for (const [i, entry] of order.entries()) {
      const cell = entry.block.kind === "b" && this.cuts.get(entry.block.id)?.[0];
      if (!cell) continue;
      const key = JSON.stringify([entry.rank, cell.group]);
      const group = slots.get(key) ?? [];
      group.push(i);
      slots.set(key, group);
    }
    for (const group of slots.values()) {
      if (group.length < 2) continue;
      const position = (entry: T) => this.cuts.get(entry.block.id)?.[0] as Section;
      const sorted = group.map(i => order[i] as T).sort((a, b) => {
        const left = position(a), right = position(b);
        return left.source === right.source ? left.start - right.start : left.cut - right.cut;
      });
      group.forEach((at, i) => { order[at] = sorted[i] as T; });
    }
    return order;
  }
}

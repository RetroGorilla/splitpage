import type { Format4Order } from "../native/format4-runtime.ts";
import type { strandIndex } from "./strand-spans.ts";

export const beatKey = (id: string) => "b:" + id;
export const headingKey = (id: string) => "h:" + id;

function parse(entry: string, index: number) {
  const pos = entry.lastIndexOf("#");
  return { id: entry.slice(0, pos), count: Number(entry.slice(pos + 1)), index };
}
type Position = ReturnType<typeof parse>;
export function orderIndex(order: Format4Order, spans: ReturnType<typeof strandIndex>) {
  const positions = order.toArray().map(parse);
  const entries = new Map<string, Set<Position>>();
  const winner = new Map<string, Position>();
  function add(p: Position) {
    const set = entries.get(p.id) ?? new Set<Position>();
    set.add(p);
    entries.set(p.id, set);
    const old = winner.get(p.id);
    if (!old || p.count > old.count || (p.count === old.count && p.index < old.index)) winner.set(p.id, p);
  }
  positions.forEach(add);
  order.observe((event) => {
    let cursor = 0,
      first = positions.length;
    const changed = new Set<string>();
    for (const part of event.changes.delta) {
      if (part.retain) cursor += part.retain;
      if (part.delete || part.insert) first = Math.min(first, cursor);
      if (part.delete)
        for (const p of positions.splice(cursor, part.delete)) {
          entries.get(p.id)?.delete(p);
          changed.add(p.id);
        }
      if (Array.isArray(part.insert)) {
        const added = (part.insert as string[]).map(parse);
        positions.splice(cursor, 0, ...added);
        for (const p of added) {
          add(p);
          changed.add(p.id);
        }
        cursor += added.length;
      }
    }
    for (let i = first; i < positions.length; i++) {
      const p = positions[i];
      if (p) p.index = i;
    }
    for (const id of changed) {
      winner.delete(id);
      const group = entries.get(id);
      if (!group?.size) entries.delete(id);
      else group.forEach(add);
    }
  });
  return {
    winner,
    allIndices: (id: string) => Array.from(entries.get(id) ?? [], (p) => p.index).sort((a, b) => a - b),
    *ids() {
      // why: Concurrent cuts land in client order in the array, but their markers retain narration order.
      const run: { id: string; start: number }[] = [];
      let strand: string | undefined;
      function* flush() {
        run.sort((a, b) => a.start - b.start);
        for (const entry of run) yield entry.id;
        run.length = 0;
      }
      for (const p of positions) {
        if (winner.get(p.id) !== p) continue;
        const first = p.count === 0 && p.id.startsWith("b:") ? spans.get(p.id.slice(2))[0] : undefined;
        if (first?.key !== strand) yield* flush();
        strand = first?.key;
        if (first) run.push({ id: p.id, start: first.start });
        else yield p.id;
      }
      yield* flush();
    },
  };
}

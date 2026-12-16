import type { Format4Order } from "../native/format4-runtime.ts";

export const beatKey = (id: string) => "b:" + id;
export const headingKey = (id: string) => "h:" + id;

function parse(entry: string, index: number) {
  const pos = entry.lastIndexOf("#");
  return { id: entry.slice(0, pos), count: Number(entry.slice(pos + 1)), index };
}
type Position = ReturnType<typeof parse>;
export function orderIndex(order: Format4Order) {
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
      for (const p of positions) if (winner.get(p.id) === p) yield p.id;
    },
  };
}

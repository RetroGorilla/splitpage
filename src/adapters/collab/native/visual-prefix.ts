import type { NativeRoots } from "./roots.ts";
import { SPLIT_FROM, nativeJoinOf } from "./join-separators.ts";
import { nativeWellFormed } from "./values.ts";

export const VISUAL_PREFIX = "visualPrefix";

export interface NativeVisualPrefix {
  readonly owner: string;
  readonly last: string;
  readonly root: string;
  readonly kind: "start" | "cut" | "part";
}

interface Positioned {
  readonly block: { readonly kind: "b" | "h"; readonly id: string };
  readonly index: number;
}

function prefixOf(value: unknown): NativeVisualPrefix | null {
  if (!value || typeof value !== "object") return null;
  const { owner, last, root, kind } = value as Record<string, unknown>;
  if (!nativeWellFormed(owner) || !nativeWellFormed(last) || !nativeWellFormed(root) ||
      (kind !== "start" && kind !== "cut" && kind !== "part")) return null;
  return { owner, last, root, kind };
}

export function orderVisualPrefixes<T extends Positioned>(roots: NativeRoots, ranked: readonly T[], empty: (id: string) => boolean) {
  const groups = new Map<string, { row: T; prefix: NativeVisualPrefix }[]>();
  const joinedAfter = new Map<string, string>(), beats = new Map<string, T>();
  const splits: { row: T; source: string; owner: string }[] = [];
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const id = row.block.id, record = roots.beats.get(id);
    beats.set(id, row);
    const joined = nativeJoinOf(record);
    if (joined?.tailOf && joined.source) splits.push({ row, owner: joined.tailOf, source: joined.source });
    const prefix = prefixOf(record?.get(VISUAL_PREFIX));
    if (!prefix || prefix.kind === "start" && prefix.root !== id) continue;
    const key = JSON.stringify([prefix.owner, prefix.last]);
    const group = groups.get(key) ?? [];
    group.push({ row, prefix });
    groups.set(key, group);
  }
  const rows = ranked.slice();
  // why: a split takes its rank from the text it divides. Only empty members carrying the old Visual move back up.
  for (const { row, source, owner } of splits) {
    const member = beats.get(source), join = nativeJoinOf(roots.beats.get(source));
    const into = join && beats.get(join.into);
    if (!member || !into || !empty(source)) continue;
    const at = rows.indexOf(member), above = rows.indexOf(into);
    if (above >= at || rows.indexOf(row) < at || !rows.slice(above + 1, at).some(item =>
      roots.beats.get(item.block.id)?.get(SPLIT_FROM) === owner)) continue;
    rows.splice(at, 1);
    rows.splice(above + 1, 0, member);
  }
  for (const group of groups.values()) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || rows.indexOf(start.row) >= rows.indexOf(cut.row)) continue;
    const { owner, last } = start.prefix;
    const members = new Set<T>(), parts = new Set(group.map(item => item.row));
    let current = beats.get(last);
    while (current && !members.has(current) && empty(current.block.id)) {
      members.add(current);
      if (current.block.id === owner) break;
      const join = nativeJoinOf(roots.beats.get(current.block.id));
      current = join ? beats.get(join.into) : undefined;
    }
    if (current?.block.id !== owner || !members.has(current)) continue;
    // why: the original beat owns the suffix. Its empty markers go just before the first cut, never over peer text.
    for (const member of members) rows.splice(rows.indexOf(member), 1);
    rows.splice(rows.indexOf(cut.row), 0, ...Array.from(members).reverse());
    for (const { row, prefix } of group) {
      if (prefix.kind === "start") continue;
      const at = rows.indexOf(row), previous = rows[at - 1], next = rows[at + 1];
      if (prefix.kind === "part" && next && nativeJoinOf(roots.beats.get(next.block.id))?.tailOf === owner) {
        joinedAfter.set(next.block.id, row.block.id);
      }
      if (previous && (members.has(previous) || parts.has(previous) ||
          roots.beats.get(previous.block.id)?.get(SPLIT_FROM) === owner)) joinedAfter.set(row.block.id, previous.block.id);
    }
  }
  return { rows, joinedAfter };
}

import type { NativeRoots } from "./roots.ts";
import { SPLIT_FROM, SPLIT_SOURCE, nativeJoinOf } from "./join-separators.ts";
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

export function visualPrefixOf(value: unknown): NativeVisualPrefix | null {
  if (!value || typeof value !== "object") return null;
  const { owner, last, root, kind } = value as Record<string, unknown>;
  if (!nativeWellFormed(owner) || !nativeWellFormed(last) || !nativeWellFormed(root) ||
      (kind !== "start" && kind !== "cut" && kind !== "part")) return null;
  return { owner, last, root, kind };
}

export function orderVisualPrefixes<T extends Positioned>(roots: NativeRoots, ranked: readonly T[], empty: (id: string) => boolean) {
  const groups = new Map<string, { row: T; prefix: NativeVisualPrefix }[]>();
  const joinedAfter = new Map<string, string>(), beats = new Map<string, T>();
  const splits: { row: T; source: string }[] = [];
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const id = row.block.id, record = roots.beats.get(id);
    beats.set(id, row);
    const sources: unknown = record?.get(SPLIT_SOURCE);
    if (Array.isArray(sources)) for (const source of sources) {
      if (typeof source === "string") splits.push({ row, source });
    }
    const prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    if (!prefix || prefix.kind === "start" && prefix.root !== id) continue;
    const key = JSON.stringify([prefix.owner, prefix.last]);
    const group = groups.get(key) ?? [];
    group.push({ row, prefix });
    groups.set(key, group);
  }
  const rows = ranked.slice();
  // why: a split takes its rank from the text it divides. Only empty members carrying the old Visual move back up.
  for (const { row, source } of splits) {
    const member = beats.get(source), join = nativeJoinOf(roots.beats.get(source));
    const into = join && beats.get(join.into);
    if (!member || !into || !empty(source)) continue;
    const at = rows.indexOf(member), above = rows.indexOf(into);
    const split = rows.indexOf(row);
    if (above >= split || split >= at) continue;
    rows.splice(at, 1);
    rows.splice(above + 1, 0, member);
  }
  const cutOwners = new Map<T, string>();
  for (const group of groups.values()) {
    if (!group.some(({ prefix }) => prefix.kind === "start")) continue;
    for (const { row, prefix } of group) if (prefix.kind === "cut") {
      cutOwners.set(row, prefix.owner);
    }
  }
  const lastCut = new Map<string, T>();
  if (cutOwners.size) for (const row of rows) {
    const owner = cutOwners.get(row);
    if (owner) lastCut.set(owner, row);
  }
  for (const group of groups.values()) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || rows.indexOf(start.row) >= rows.indexOf(cut.row)) continue;
    const { owner, last } = start.prefix;
    const members = new Set<T>(), parts = new Set(group.map(item => item.row));
    let current = beats.get(last);
    while (current && !members.has(current) && (empty(current.block.id) ||
        nativeJoinOf(roots.beats.get(current.block.id))?.into === start.row.block.id)) {
      members.add(current);
      if (current.block.id === owner) break;
      const join = nativeJoinOf(roots.beats.get(current.block.id));
      current = join ? beats.get(join.into) : undefined;
    }
    if (current?.block.id !== owner || !members.has(current)) continue;
    // why: after a nested assignment the original Visual belongs to the suffix past all concurrent selections.
    const suffix = lastCut.get(owner);
    const target = members.size > 1 && suffix ? suffix : cut.row;
    for (const member of members) rows.splice(rows.indexOf(member), 1);
    rows.splice(rows.indexOf(target), 0, ...Array.from(members).reverse());
    joinedAfter.set(target.block.id, last);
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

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

export interface NativeRejoinedPrefix {
  readonly root: string;
  readonly cut: string;
  readonly last: string;
}

interface Positioned {
  readonly block: { readonly kind: "b" | "h"; readonly id: string };
  readonly index: number;
  readonly rank: string;
}

export function visualPrefixOf(value: unknown): NativeVisualPrefix | null {
  if (!value || typeof value !== "object") return null;
  const { owner, last, root, kind } = value as Record<string, unknown>;
  if (!nativeWellFormed(owner) || !nativeWellFormed(last) || !nativeWellFormed(root) ||
      (kind !== "start" && kind !== "cut" && kind !== "part")) return null;
  return { owner, last, root, kind };
}

function orderSurvivingParts<T extends Positioned>(roots: NativeRoots, parts: T[]): T[] {
  const byId = new Map(parts.map(row => [row.block.id, row]));
  const next = new Map<T, T>(), heads = new Set(parts);
  for (const part of parts) {
    const record = roots.beats.get(part.block.id), join = nativeJoinOf(record);
    if (!join || !join.tailOf && visualPrefixOf(record?.get(VISUAL_PREFIX))?.kind !== "part") continue;
    const previous = byId.get(join.into);
    if (!previous) continue;
    if (next.has(previous)) return parts;
    next.set(previous, part);
    heads.delete(part);
  }
  // why: after the original Visual is removed, the last part of each surviving row still locates its suffix.
  const chains = new Map<T, T[]>();
  for (const head of heads) {
    const chain: T[] = [];
    for (let part: T | undefined = head; part; part = next.get(part)) {
      chain.push(part);
      chains.set(part, chain);
    }
  }
  const ordered = new Set<T[]>();
  for (const part of parts) {
    const chain = chains.get(part);
    if (!chain) return parts;
    ordered.delete(chain);
    ordered.add(chain);
  }
  return Array.from(ordered).flat();
}

export function orderVisualPrefixes<T extends Positioned>(roots: NativeRoots, ranked: readonly T[],
  empty: (id: string, prefix?: boolean) => boolean, endsJoin: (id: string, owner: string) => boolean) {
  const groups = new Map<string, { row: T; prefix: NativeVisualPrefix }[]>();
  const joinedAfter = new Map<string, string>(), beats = new Map<string, T>();
  const splits: { row: T; source: string }[] = [];
  const parents = new Map<T, string>(), splitParents = new Set<string>();
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const id = row.block.id, record = roots.beats.get(id);
    beats.set(id, row);
    const sources: unknown = record?.get(SPLIT_SOURCE);
    if (Array.isArray(sources)) for (const source of sources) {
      if (typeof source === "string") splits.push({ row, source });
    }
    const prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    const parent: unknown = record?.get(SPLIT_FROM);
    if (typeof parent === "string") {
      splitParents.add(parent);
      parents.set(row, parent);
    } else if (prefix) parents.set(row, prefix.owner);
    if (!prefix || prefix.kind === "start" && prefix.root !== id) continue;
    const key = JSON.stringify([prefix.owner, prefix.last]);
    const group = groups.get(key) ?? [];
    group.push({ row, prefix });
    groups.set(key, group);
  }
  const rows = ranked.slice();
  for (let at = 0; parents.size && at < rows.length;) {
    const first = rows[at], parent = first && parents.get(first);
    if (!parent || beats.has(parent) || visualPrefixOf(roots.beats.get(parent)?.get(VISUAL_PREFIX))?.kind !== "start") {
      at++;
      continue;
    }
    let end = at + 1;
    while (end < rows.length) {
      const row = rows[end];
      if (!row || parents.get(row) !== parent) break;
      end++;
    }
    if (end > at + 1) rows.splice(at, end - at, ...orderSurvivingParts(roots, rows.slice(at, end)));
    at = end;
  }
  const overlap = new Map<string, string>();
  // why: concurrent cuts can name the same parent. A later edit must carry the intervening empty members too.
  for (const group of groups.values()) {
    const cuts = group.filter(({ prefix }) => prefix.kind === "cut");
    const first = cuts[0], last = cuts.at(-1);
    if (!first || !last || first === last || !group.some(({ prefix }) => prefix.kind === "start")) continue;
    const suffix = first.prefix.owner === first.prefix.last ? first : last;
    let previous = suffix.prefix.last;
    for (const { row, prefix } of group.slice(group.indexOf(suffix))) {
      if (prefix.kind === "start") continue;
      overlap.set(row.block.id, previous);
      previous = row.block.id;
    }
  }
  const rejoined = new Map<string, NativeRejoinedPrefix>();
  function originalMembers(owner: string, last: string) {
    const members = new Set<T>();
    let current = beats.get(last);
    while (current && !members.has(current)) {
      members.add(current);
      if (current.block.id === owner) return members;
      if (!empty(current.block.id)) break;
      const join = nativeJoinOf(roots.beats.get(current.block.id));
      current = join ? beats.get(overlap.get(current.block.id) ?? join.into) : undefined;
    }
    return null;
  }
  // why: a later join lives before the Visual in storage. Once divided, its boundaries travel with it to the suffix.
  for (const [key, group] of groups) {
    const start = group.find(({ prefix }) => prefix.kind === "start");
    const cut = group.find(({ prefix }) => prefix.kind === "cut");
    if (!start || !cut || group.some(({ prefix }) => prefix.root !== start.prefix.root)) continue;
    const { owner, last, root } = start.prefix;
    const first = beats.get(owner);
    if (!first || first.rank !== start.row.rank) continue;
    const at = rows.indexOf(first), end = rows.indexOf(start.row), tail = rows[end - 1];
    if (!tail || end <= at || end >= rows.indexOf(cut.row) || !endsJoin(tail.block.id, owner)) continue;
    const members = originalMembers(owner, last);
    if (!members) continue;
    const run = rows.slice(at, end);
    if (run.some((row, i) => row.block.kind !== "b" || row.index !== first.index + i || i > 0 && members.has(row))) continue;
    const splitFromGroup = (row: T) => {
      const parent = roots.beats.get(row.block.id)?.get(SPLIT_FROM);
      return parent === owner || parent === root;
    };
    if (run.length === 1) {
      rejoined.set(owner, { root, last, cut: cut.row.block.id });
      if (!splitParents.has(owner) && !splitParents.has(root)) continue;
    }
    rows.splice(at, run.length);
    for (const row of Array.from(members).reverse()) {
      if (row === first) continue;
      const index = rows.indexOf(row);
      const next = rows[index + 1];
      const carrier = next && !members.has(next) && splitFromGroup(next) &&
        nativeJoinOf(roots.beats.get(next.block.id))?.tailOf && empty(next.block.id);
      run.push(...rows.splice(index, carrier ? 2 : 1));
    }
    rows.splice(rows.indexOf(cut.row), 0, ...run);
    // why: a selection with two cuts can leave empty Visual members between them. Both cuts share the original Visuals.
    for (const { row } of group) members.add(row);
    for (const row of rows.filter(entry => members.has(entry))) {
      const join = nativeJoinOf(roots.beats.get(row.block.id)), into = join && beats.get(join.into);
      if (!into || !members.has(into) || !empty(row.block.id)) continue;
      const index = rows.indexOf(row), after = rows.indexOf(into) + 1;
      if (after >= index || !rows.slice(after, index).every(splitFromGroup)) continue;
      rows.splice(index, 1);
      rows.splice(after, 0, row);
    }
    groups.delete(key);
  }
  // why: a split takes its rank from the text it divides. Only empty members carrying the old Visual move back up.
  for (const { row, source } of splits) {
    const member = beats.get(source), join = nativeJoinOf(roots.beats.get(source));
    const into = join && beats.get(overlap.get(source) ?? join.into);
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
    if (!cut || (start ? rows.indexOf(start.row) >= rows.indexOf(cut.row) :
      beats.has(cut.prefix.root) || !nativeJoinOf(roots.beats.get(cut.row.block.id)))) continue;
    const { owner, last } = cut.prefix;
    const members = originalMembers(owner, last), parts = new Set(group.map(item => item.row));
    if (!members || !empty(owner, true)) continue;
    // why: after a nested assignment the original Visual belongs to the suffix past all concurrent selections.
    const suffix = lastCut.get(owner);
    const target = members.size > 1 && suffix && !members.has(suffix) ? suffix : cut.row;
    for (const member of members) rows.splice(rows.indexOf(member), 1);
    rows.splice(rows.indexOf(target), 0, ...Array.from(members).reverse());
    for (const member of members) {
      const previous = overlap.get(member.block.id);
      if (previous) joinedAfter.set(member.block.id, previous);
    }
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
  return { rows, joinedAfter, rejoined };
}

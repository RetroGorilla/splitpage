import type { NativeRoots } from "./roots.ts";
import { nativeJoinOf } from "./join-separators.ts";
import { nativeWellFormed } from "./values.ts";

export const VISUAL_PREFIX = "visualPrefix";

export interface NativeVisualPrefix {
  readonly owner: string;
  readonly last: string;
  readonly root: string;
  readonly kind: "start" | "cut" | "part";
  readonly source: number;
}

interface Positioned {
  readonly block: { readonly kind: "b" | "h"; readonly id: string };
  readonly index: number;
}

function prefixOf(value: unknown): NativeVisualPrefix | null {
  if (!value || typeof value !== "object") return null;
  const { owner, last, root, kind, source } = value as Record<string, unknown>;
  if (!nativeWellFormed(owner) || !nativeWellFormed(last) || !nativeWellFormed(root) ||
      (kind !== "start" && kind !== "cut" && kind !== "part") ||
      typeof source !== "number" || !Number.isSafeInteger(source) || source < 0) return null;
  return { owner, last, root, kind, source };
}

export function orderVisualPrefixes<T extends Positioned>(roots: NativeRoots, ranked: readonly T[]) {
  const groups = new Map<string, { row: T; prefix: NativeVisualPrefix }[]>();
  const joinedAfter = new Map<string, string>();
  for (const row of ranked) {
    if (row.block.kind !== "b") continue;
    const prefix = prefixOf(roots.beats.get(row.block.id)?.get(VISUAL_PREFIX));
    if (!prefix || prefix.kind === "start" && prefix.root !== row.block.id) continue;
    const key = JSON.stringify([prefix.owner, prefix.last]);
    const group = groups.get(key) ?? [];
    group.push({ row, prefix });
    groups.set(key, group);
  }
  let rows = ranked.slice();
  for (const group of groups.values()) {
    const starts = group.filter(({ prefix }) => prefix.kind === "start");
    const first = starts[0], final = starts.at(-1);
    if (!first || !final || new Set(group.map(({ prefix }) => prefix.root)).size < 2) continue;
    const { owner, last } = first.prefix;
    // why: concurrent cuts have independent ranks. The original member order and physical text order preserve wording.
    const parts = group.filter(({ prefix }) => prefix.kind !== "start")
      .sort((a, b) => a.prefix.source - b.prefix.source || a.row.index - b.row.index);
    const cut = parts.findIndex(({ prefix }) => prefix.kind === "cut");
    if (cut < 0 || parts.some(({ row }) => !nativeJoinOf(roots.beats.get(row.block.id)))) continue;
    const moved = new Set(parts.map(({ row }) => row));
    const other = rows.filter(row => !moved.has(row));
    const before = other.indexOf(final.row) + 1;
    const after = other.findIndex(({ block }) => block.kind === "b" && block.id === last) + 1;
    if (before < starts.length || after <= before || !starts.every(({ row }, i) => row === other[before - starts.length + i])
        || !other.slice(before, after).some(({ block }) => block.kind === "b" && block.id === owner)) continue;
    rows = other;
    for (const [at, pieces] of [[after, parts.slice(cut)], [before, parts.slice(0, cut)]] as const) {
      let previous = rows[at - 1]?.block.id;
      for (const { row } of pieces) {
        if (previous) joinedAfter.set(row.block.id, previous);
        previous = row.block.id;
      }
      rows.splice(at, 0, ...pieces.map(({ row }) => row));
    }
  }
  return { rows, joinedAfter };
}

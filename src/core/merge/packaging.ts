import { normalizePackaging } from "../document/packaging.ts";
import type { Packaging, PackagingLayer, PackagingPair, PackagingThumbnail } from "../document/packaging.ts";
import { isOwnPublishRef, readPublishKey } from "../document/publish.ts";
import type { PublishFields, PublishRowKey } from "../document/publish.ts";

import type { KeepLostEdit } from "./lists.ts";

type Keyed = { id: string };

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function own<T>(map: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function changedSide<T>(base: T | undefined, mine: T, theirs: T, hasBase: boolean): T {
  return hasBase && same(theirs, base) ? mine : theirs;
}

function lostText(base: string | undefined, mine: string, theirs: string): boolean {
  return mine !== theirs && (base === undefined ? !!mine : mine !== base && theirs !== base);
}

function mergeById<T extends Keyed>(base: readonly T[] | null, mine: readonly T[], theirs: readonly T[],
  both: (b: T | undefined, m: T, t: T) => T): T[] {
  const byId = (list: readonly T[] | null) => new Map((list || []).map(function (x) { return [x.id, x] as const; }));
  const b = byId(base), m = byId(mine), t = byId(theirs);
  function removed(id: string, kept: T): boolean {
    const was = b.get(id);
    return !!was && same(kept, was);
  }
  const out: T[] = [];
  theirs.forEach(function (x) {
    const mx = m.get(x.id);
    if (mx) out.push(both(b.get(x.id), mx, x));
    else if (!b.has(x.id) || !removed(x.id, x)) out.push(x);
  });
  mine.forEach(function (x) {
    if (t.has(x.id)) return;
    if (!b.has(x.id) || !removed(x.id, x)) out.push(x);
  });
  return out;
}

function newerLayer(mine: PackagingLayer | undefined, theirs: PackagingLayer | undefined): PackagingLayer | undefined {
  if (!mine || !theirs) return theirs ?? mine;
  return mine.rev > theirs.rev ? mine : theirs;
}

function mergeLayer(base: PackagingLayer | undefined, mine: PackagingLayer | undefined, theirs: PackagingLayer | undefined,
  hasBase: boolean): PackagingLayer | undefined {
  if (!hasBase) return newerLayer(mine, theirs);
  if (same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  if (!mine || !theirs) return mine ?? theirs;
  return newerLayer(mine, theirs);
}

function mergeCleared(base: number | undefined, mine: number | undefined, theirs: number | undefined, hasBase: boolean): number | undefined {
  if (hasBase && mine === base) return theirs;
  if (hasBase && theirs === base) return mine;
  if (mine === undefined || theirs === undefined) return theirs ?? mine;
  return Math.max(mine, theirs);
}

function keysOf(...maps: (Readonly<Record<string, unknown>> | undefined)[]): string[] {
  const keys = new Set<string>();
  maps.forEach(function (map) { if (map) Object.keys(map).forEach(function (k) { keys.add(k); }); });
  return Array.from(keys);
}

function mergeThumbnail(b: PackagingThumbnail | undefined, m: PackagingThumbnail, t: PackagingThumbnail, keepLost?: KeepLostEdit): PackagingThumbnail {
  const hasBase = !!b;
  const out: PackagingThumbnail = {
    id: t.id,
    imageRef: changedSide(b?.imageRef, m.imageRef, t.imageRef, hasBase),
    name: changedSide(b?.name, m.name, t.name, hasBase),
    note: changedSide(b?.note, m.note, t.note, hasBase),
    layers: {}
  };
  for (const field of ["name", "note"] as const) {
    if (lostText(b?.[field], m[field], t[field])) keepLost?.({ list: "thumbnails", id: t.id, field }, m[field], t[field], t.name);
  }
  if (changedSide(b?.favourite, m.favourite, t.favourite, hasBase)) out.favourite = true;
  keysOf(t.layers, m.layers, b?.layers).forEach(function (key) {
    const layer = mergeLayer(own(b?.layers, key), own(m.layers, key), own(t.layers, key), hasBase);
    if (layer) out.layers[key] = layer;
  });
  const cleared: Record<string, number> = {};
  keysOf(t.cleared, m.cleared, b?.cleared).forEach(function (key) {
    const rev = mergeCleared(own(b?.cleared, key), own(m.cleared, key), own(t.cleared, key), hasBase);
    if (rev !== undefined) cleared[key] = rev;
  });
  if (Object.keys(cleared).length) out.cleared = cleared;
  return out;
}

function publishRow(fields: PublishFields | undefined, { kind, ref }: PublishRowKey): PublishFields {
  return Object.fromEntries(Object.entries(fields ?? {}).filter(function ([key]) {
    const row = readPublishKey(key);
    return row?.kind === kind && row.ref === ref;
  }).sort(([a], [b]) => a < b ? -1 : 1));
}

function keptOwnRow(key: string, base: PublishFields | undefined, mine: PublishFields | undefined, theirs: PublishFields | undefined): PublishFields | null {
  const row = readPublishKey(key);
  if (!row || !isOwnPublishRef(row.ref)) return null;
  const [b, m, t] = [base, mine, theirs].map(fields => publishRow(fields, row)) as [PublishFields, PublishFields, PublishFields];
  const gone = (fields: PublishFields) => !Object.keys(fields).length;
  if (gone(b) || gone(m) === gone(t)) return null;
  const kept = gone(t) ? m : t;
  return same(kept, b) ? null : kept;
}

function mergePublish(base: PublishFields | undefined, mine: PublishFields | undefined, theirs: PublishFields | undefined,
  hasBase: boolean, keepLost?: KeepLostEdit): PublishFields {
  const out: PublishFields = {};
  keysOf(base, theirs, mine).forEach(function (key) {
    const row = keptOwnRow(key, base, mine, theirs);
    if (row) {
      const held = own(row, key);
      if (held !== undefined) out[key] = held;
      return;
    }
    const b = own(base, key), m = own(mine, key), t = own(theirs, key);
    const cleared = typeof b === "string" && t === undefined;
    const value = hasBase && m === b ? t : hasBase && t === b ? m : cleared ? undefined : t ?? m;
    if (value !== undefined) out[key] = value;
    if (typeof m === "string" && (typeof t === "string" || cleared) && lostText(typeof b === "string" ? b : undefined, m, cleared ? "" : t as string)) {
      keepLost?.({ list: "publish", id: key, field: "text" }, m, cleared ? "" : t as string, undefined);
    }
  });
  return out;
}

export function mergePackaging(base: unknown, mine: unknown, theirs: unknown, keepLost?: KeepLostEdit): Packaging | undefined {
  const empty: Packaging = { thumbnails: [], titles: [], pairs: [] };
  const b = base === undefined ? null : normalizePackaging(base) ?? empty;
  const m = normalizePackaging(mine) ?? empty, t = normalizePackaging(theirs) ?? empty;
  const hasBase = b !== null;
  return normalizePackaging({
    thumbnails: mergeById(b && b.thumbnails, m.thumbnails, t.thumbnails, function (bt, mt, tt) { return mergeThumbnail(bt, mt, tt, keepLost); }),
    titles: mergeById(b && b.titles, m.titles, t.titles, function (bt, mt, tt) {
      if (lostText(bt?.text, mt.text, tt.text)) keepLost?.({ list: "titles", id: tt.id, field: "text" }, mt.text, tt.text, tt.text);
      return { id: tt.id, text: changedSide(bt?.text, mt.text, tt.text, hasBase && !!bt) };
    }),
    pairs: mergeById(b && b.pairs, m.pairs, t.pairs, function (bp, mp, tp) {
      const pair: PackagingPair = { id: tp.id, thumb: tp.thumb, title: tp.title };
      if (changedSide(bp?.ready, mp.ready, tp.ready, hasBase && !!bp)) pair.ready = true;
      return pair;
    }),
    publish: mergePublish(b?.publish, m.publish, t.publish, hasBase, keepLost)
  });
}

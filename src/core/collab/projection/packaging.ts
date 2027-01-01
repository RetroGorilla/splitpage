import { normalizePackaging } from "../../document/packaging.ts";
import type { Packaging, PackagingLayer } from "../../document/packaging.ts";

export type SharedPackagingKind = "thumb" | "title" | "pair" | "publish";

export interface SharedPackagingRecord {
  readonly key: string;
  readonly rank: string | null;
  readonly removed: boolean;
  readonly fields: Readonly<Record<string, unknown>>;
}

export function sharedPackagingKey(kind: SharedPackagingKind, id: string): string {
  return kind + ":" + id;
}

function kindOf(name: string): SharedPackagingKind | null {
  return name === "thumb" || name === "title" || name === "pair" || name === "publish" ? name : null;
}

export function readSharedPackagingKey(key: string): { readonly kind: SharedPackagingKind; readonly id: string } | null {
  const at = key.indexOf(":"), kind = at > 0 ? kindOf(key.slice(0, at)) : null;
  return kind && at + 1 < key.length ? { kind, id: key.slice(at + 1) } : null;
}

// why: a person key is free text, so it travels JSON-encoded like other free field names
export function sharedPackagingLayerField(person: string): string {
  return "layer:" + JSON.stringify(person);
}

export function sharedPackagingClearedField(person: string): string {
  return "cleared:" + JSON.stringify(person);
}

function personOf(field: string, prefix: string): string | null {
  if (!field.startsWith(prefix)) return null;
  try {
    const person: unknown = JSON.parse(field.slice(prefix.length));
    return typeof person === "string" ? person : null;
  } catch { return null; }
}

function byRank(left: SharedPackagingRecord, right: SharedPackagingRecord): number {
  const a = left.rank ?? "", b = right.rank ?? "";
  return a < b ? -1 : a > b ? 1 : left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}

function thumbnailOf(id: string, fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const layers: Record<string, PackagingLayer> = {}, cleared: Record<string, number> = {};
  for (const [field, value] of Object.entries(fields)) {
    const layer = personOf(field, "layer:"), clear = personOf(field, "cleared:");
    if (layer !== null) layers[layer] = value as PackagingLayer;
    else if (clear !== null) cleared[clear] = value as number;
  }
  return { id, imageRef: fields.imageRef, name: fields.name ?? "", note: fields.note ?? "",
    ...(fields.favourite === true ? { favourite: true } : {}), layers, ...(Object.keys(cleared).length ? { cleared } : {}) };
}

export function projectSharedPackaging(records: readonly SharedPackagingRecord[]): Packaging | undefined {
  const lists: Record<Exclude<SharedPackagingKind, "publish">, Record<string, unknown>[]> = { thumb: [], title: [], pair: [] };
  const publish: Record<string, unknown> = {};
  for (const record of [...records].sort(byRank)) {
    const parsed = readSharedPackagingKey(record.key);
    if (!parsed || record.removed) continue;
    const { kind, id } = parsed, fields = record.fields;
    if (kind === "publish") { publish[id] = fields.value; continue; }
    lists[kind].push(kind === "thumb" ? thumbnailOf(id, fields)
      : kind === "title" ? { id, text: fields.text }
        : { id, thumb: fields.thumb, title: fields.title, ...(fields.ready === true ? { ready: true } : {}) });
  }
  return normalizePackaging({ thumbnails: lists.thumb, titles: lists.title, pairs: lists.pair, publish });
}

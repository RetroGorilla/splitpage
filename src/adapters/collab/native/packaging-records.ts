import * as Y from "yjs";
import {
  projectSharedPackaging, sharedPackagingClearedField, sharedPackagingKey, sharedPackagingLayerField
} from "../../../core/collab/projection/packaging.ts";
import type { SharedPackagingKind, SharedPackagingRecord } from "../../../core/collab/projection/packaging.ts";
import { normalizePackaging } from "../../../core/document/packaging.ts";
import type { Packaging, PackagingPair, PackagingThumbnail, PackagingTitle } from "../../../core/document/packaging.ts";
import { NATIVE_RESTORE_CLIENT_ID_MAX } from "./client-id.ts";
import { nativeRankBetween } from "./rank.ts";
import { decodeNativeValue, encodeNativeValue } from "./values.ts";

type Problems = { push: (problem: { readonly kind: "bad-value"; readonly where: string }) => unknown } | null;

export function readNativePackagingRecords(root: Y.Map<Y.Map<unknown>>, problems: Problems = null): SharedPackagingRecord[] {
  const records: SharedPackagingRecord[] = [];
  for (const [key, map] of root) {
    if (!(map instanceof Y.Map)) { problems?.push({ kind: "bad-value", where: "packaging/" + key }); continue; }
    const fields: Record<string, unknown> = {};
    for (const [field, value] of map) {
      if (field === "rank" || field === "removed") continue;
      const decoded = decodeNativeValue(value);
      if (decoded) fields[field] = decoded.value;
      else problems?.push({ kind: "bad-value", where: "packaging/" + key + "/" + field });
    }
    const rank = map.get("rank");
    records.push({ key, rank: typeof rank === "string" ? rank : null, removed: map.get("removed") === true, fields });
  }
  return records;
}

// why: scripts converted before the packaging root carry it in meta.extra; the root wins once it holds any record
export function readNativePackaging(root: Y.Map<Y.Map<unknown>>, fallback: unknown, problems: Problems = null): Packaging | undefined {
  return root.size ? projectSharedPackaging(readNativePackagingRecords(root, problems)) : normalizePackaging(fallback);
}

export function nativeThumbnailFields(thumbnail: PackagingThumbnail): Record<string, unknown> {
  const fields: Record<string, unknown> = { imageRef: thumbnail.imageRef, name: thumbnail.name, note: thumbnail.note };
  if (thumbnail.favourite) fields.favourite = true;
  for (const [person, layer] of Object.entries(thumbnail.layers)) fields[sharedPackagingLayerField(person)] = layer;
  for (const [person, rev] of Object.entries(thumbnail.cleared ?? {})) fields[sharedPackagingClearedField(person)] = rev;
  return fields;
}

export function nativeTitleFields(title: PackagingTitle): Record<string, unknown> {
  return { text: title.text };
}

export function nativePairFields(pair: PackagingPair): Record<string, unknown> {
  return { thumb: pair.thumb, title: pair.title };
}

export function nativePackagingRecordsOf(packaging: Packaging | undefined): [SharedPackagingKind, string, Record<string, unknown>][][] {
  return [
    (packaging?.thumbnails ?? []).map(item => ["thumb", item.id, nativeThumbnailFields(item)]),
    (packaging?.titles ?? []).map(item => ["title", item.id, nativeTitleFields(item)]),
    (packaging?.pairs ?? []).map(item => ["pair", item.id, nativePairFields(item)])
  ];
}

function seedClientId(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return NATIVE_RESTORE_CLIENT_ID_MAX + 1 + hash % (0xffffffff - NATIVE_RESTORE_CLIENT_ID_MAX);
}

// why: every replica builds these same items from meta.extra, so Yjs merges the copies and edits on any of them meet
export function nativePackagingSeed(packaging: Packaging): Uint8Array {
  const groups = nativePackagingRecordsOf(packaging), doc = new Y.Doc({ gc: false });
  try {
    doc.clientID = seedClientId(JSON.stringify(groups));
    const root = doc.getMap<Y.Map<unknown>>("packaging");
    doc.transact(() => {
      for (const group of groups) {
        let rank: string | null = null;
        for (const [kind, id, fields] of group) {
          rank = nativeRankBetween(rank, null);
          writeNativePackagingRecord(root, sharedPackagingKey(kind, id), fields, rank);
        }
      }
    });
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

export function writeNativePackagingRecord(root: Y.Map<Y.Map<unknown>>, key: string, fields: Readonly<Record<string, unknown>>, rank: string): void {
  const record = new Y.Map<unknown>();
  root.set(key, record);
  for (const [field, value] of Object.entries(fields)) record.set(field, encodeNativeValue(value));
  record.set("rank", rank);
}

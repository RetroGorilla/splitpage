import * as Y from "yjs";
import { projectSharedPackaging, sharedPackagingClearedField, sharedPackagingLayerField } from "../../../core/collab/projection/packaging.ts";
import type { SharedPackagingKind, SharedPackagingRecord } from "../../../core/collab/projection/packaging.ts";
import { normalizePackaging } from "../../../core/document/packaging.ts";
import type { Packaging, PackagingPair, PackagingThumbnail, PackagingTitle } from "../../../core/document/packaging.ts";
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

export function writeNativePackagingRecord(root: Y.Map<Y.Map<unknown>>, key: string, fields: Readonly<Record<string, unknown>>, rank: string): void {
  const record = new Y.Map<unknown>();
  root.set(key, record);
  for (const [field, value] of Object.entries(fields)) record.set(field, encodeNativeValue(value));
  record.set("rank", rank);
}

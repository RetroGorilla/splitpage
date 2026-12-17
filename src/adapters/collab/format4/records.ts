import { normalizeBrollProps } from "../../../core/document/broll.ts";
import { NATIVE_SHOT_PROPS, nativeShotPropEntries, newNativeShotProps } from "../native/shot-props.ts";
import { sharedPackagingKey } from "../../../core/collab/projection/packaging.ts";
import { registryKey } from "../../../core/document/tags.ts";
import type { DocumentShape, DocumentReply } from "../../../core/document/validated.ts";
import { nativeInitialRank } from "../native/convert.ts";
import type { Format4Map } from "./runtime.ts";
import { nativePackagingRecordsOf, readNativePackaging, writeNativePackagingRecord } from "../native/packaging-records.ts";
import { encodeNativeValue, nativeFieldKey, nativeFieldName, nativeWellFormed } from "../native/values.ts";
import type { Format4Roots } from "./roots.ts";

type Records = Format4Map<Format4Map<unknown>>;

export function identity(value: unknown): string {
  if (!nativeWellFormed(value) || !value) throw new Error("Invalid document identity");
  return value;
}

export function writeRecords(roots: Format4Roots, source: DocumentShape) {
  // why: Clone the empty fields map before any beats are written so each record gets an independent Y.Map.
  if (roots.fields.size) throw new Error("Expected empty Format 4 fields");
  function put(root: Records, key: string, index: number, fields: Record<string, unknown>) {
    if (root.has(key)) throw new Error("Duplicate document record");
    const record = roots.fields.clone();
    root.set(key, record);
    record.set("rank", nativeInitialRank(index));
    for (const [name, value] of Object.entries(fields)) {
      if (name !== "id" && value !== undefined) record.set(nativeFieldKey(name), encodeNativeValue(value));
    }
    return record;
  }
  source.people.forEach((person, i) => put(roots.people, identity(person.id), i, person));
  source.brollShots.forEach(({ props, ...shot }, i) => {
    const record = put(roots.shots, identity(shot.id), i, shot);
    record.set(NATIVE_SHOT_PROPS, newNativeShotProps(normalizeBrollProps(props, [])));
    if (props === undefined) record.set("omitEmptyProps", true);
  });
  source.productionTags.forEach((tag, i) => {
    if (!tag) throw new Error("Invalid production tag");
    const id = identity(tag.id);
    put(roots.tags, id, i, tag);
    roots.tagKeys.set(id, registryKey(tag.cat, tag.name));
  });
  source.comments.forEach(({ replies, ...comment }, i) => {
    const id = identity(comment.id);
    const record = put(roots.comments, id, i, comment);
    if (replies !== undefined) record.set("replies", replies === null ? null : true);
    replies?.forEach((reply, j) => {
      const key = JSON.stringify([id, identity(reply.id)]);
      put(roots.replies, key, j, reply).set("commentId", id);
    });
  });
  for (const group of nativePackagingRecordsOf(source.packaging)) {
    group.forEach(([kind, id, fields], i) => {
      writeNativePackagingRecord(roots.packaging, sharedPackagingKey(kind, id), fields, nativeInitialRank(i));
    });
  }
}

function ordered(root: Records) {
  return [...root].filter(([, record]) => !record.get("removed")).sort(([a, left], [b, right]) => {
    const x = String(left.get("rank")), y = String(right.get("rank"));
    return x === y ? (a < b ? -1 : 1) : x < y ? -1 : 1;
  });
}

function fields(record: Format4Map<unknown>) {
  const entries: [string, unknown][] = [];
  for (const [key, value] of record) {
    const name = nativeFieldName(key);
    if (name !== null) entries.push([name, JSON.parse(String(value)) as unknown]);
  }
  return Object.fromEntries(entries);
}

export function readCommentRecords(roots: Format4Roots): DocumentShape["comments"] {
  const replies = new Map<string, DocumentReply[]>();
  for (const [key, record] of ordered(roots.replies)) {
    const [parent, id] = JSON.parse(key) as [string, string];
    const group = replies.get(parent) ?? [];
    group.push({ id, ...fields(record) });
    replies.set(parent, group);
  }
  return ordered(roots.comments).map(([id, record]) => {
    const group = replies.get(id);
    const comment = { id, ...fields(record) };
    if (!group && !record.has("replies")) return comment;
    return { ...comment, replies: group ?? (record.get("replies") ? [] : null) };
  });
}

export function readRegistryRecords(roots: Format4Roots) {
  const list = (root: Records) => ordered(root).map(([id, record]) => ({ id, ...fields(record) }));
  return {
    people: list(roots.people) as DocumentShape["people"],
    productionTags: list(roots.tags) as DocumentShape["productionTags"],
    brollShots: ordered(roots.shots).map(([id, record]) => {
      const map = record.get(NATIVE_SHOT_PROPS) as Format4Map<unknown>;
      const props = nativeShotPropEntries(map).filter(entry => !entry.removed).map(entry => entry.prop);
      return { id, ...fields(record), ...(props.length || !record.get("omitEmptyProps") ? { props } : {}) };
    }),
  };
}

export function readPackagingRecord(roots: Format4Roots) {
  const packaging = readNativePackaging(roots.packaging);
  return packaging ? { packaging } : {};
}

export function readRecords(roots: Format4Roots) {
  return { comments: readCommentRecords(roots), ...readRegistryRecords(roots), ...readPackagingRecord(roots) };
}

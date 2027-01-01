import * as Y from "yjs";
import { sharedPackagingKey } from "../../../core/collab/projection/packaging.ts";
import type { SharedPackagingKind } from "../../../core/collab/projection/packaging.ts";
import {
  addPair, addThumbnail, addTitle, editPackaging, editTitle, moveThumbnail, moveTitle, removePair,
  removeThumbnail, removeTitle, renameThumbnail, setFavourite, setLayerMarks, setPairReady, setPublish, setThumbnailNote
} from "../../../core/document/packaging.ts";
import type { Packaging, PackagingEdit } from "../../../core/document/packaging.ts";
import type { PublishPatch } from "../../../core/document/publish.ts";
import {
  nativePairFields, nativeThumbnailFields, nativeTitleFields, writeNativePackagingRecord
} from "./packaging-records.ts";
import { isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { copyArgument, copyRecordValue, nativeRecordId, RECORD_UNCHANGED, refuseRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import { withNativeCommand } from "./script.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeAvailability } from "./text-commands.ts";
import { decodeNativeValue, encodeNativeValue, mintNativeId, recordBag, sameNativeValue } from "./values.ts";

export type NativePackagingChange =
  | { readonly kind: "addThumbnail"; readonly imageRef: unknown; readonly name?: unknown }
  | { readonly kind: "removeThumbnail" | "removeTitle" | "removePair"; readonly id: string }
  | { readonly kind: "moveThumbnail" | "moveTitle"; readonly id: string; readonly to: number }
  | { readonly kind: "renameThumbnail"; readonly id: string; readonly name: unknown }
  | { readonly kind: "thumbnailNote"; readonly id: string; readonly note: unknown }
  | { readonly kind: "favourite" | "pairReady"; readonly id: string; readonly on: boolean }
  | { readonly kind: "layerMarks"; readonly id: string; readonly person: string; readonly marks: unknown }
  | { readonly kind: "markup"; readonly id: string; readonly person: string; readonly marks?: unknown; readonly note?: unknown }
  | { readonly kind: "addTitle"; readonly text: unknown }
  | { readonly kind: "editTitle"; readonly id: string; readonly text: unknown }
  | { readonly kind: "addPair"; readonly thumb: string; readonly title: string }
  | { readonly kind: "publish"; readonly patch: PublishPatch };

type Result = NativeRecordOutcome | { readonly kind: "written"; readonly created: string };
type Root = Y.Map<Y.Map<unknown>>;
type Write = () => void;
type Input = Readonly<Record<string, unknown>>;
interface Slot { readonly id: string; readonly map: Y.Map<unknown>; readonly rank: string | null }

const REMOVALS = new Set(["removeThumbnail", "removeTitle", "removePair"]);
const CREATES: Readonly<Record<string, readonly [SharedPackagingKind, string]>> = {
  addThumbnail: ["thumb", "pk"], addTitle: ["title", "pt"], addPair: ["pair", "pp"]
};
const TARGETS: Readonly<Record<string, SharedPackagingKind>> = {
  removeThumbnail: "thumb", moveThumbnail: "thumb", renameThumbnail: "thumb", thumbnailNote: "thumb", favourite: "thumb",
  layerMarks: "thumb", markup: "thumb", removeTitle: "title", moveTitle: "title", editTitle: "title",
  removePair: "pair", pairReady: "pair"
};

function listOf(packaging: Packaging | undefined, kind: SharedPackagingKind): readonly { readonly id: string }[] {
  return kind === "thumb" ? packaging?.thumbnails ?? [] : kind === "title" ? packaging?.titles ?? [] : packaging?.pairs ?? [];
}

function markupEdit(id: string, person: string, input: Input): PackagingEdit {
  return packaging => {
    const marked = input.marks !== undefined && setLayerMarks(id, person, input.marks)(packaging);
    const noted = input.note !== undefined && setThumbnailNote(id, input.note)(packaging);
    return marked || noted;
  };
}

function editOf(input: Input, id: string): PackagingEdit | null {
  const target = String(input.id), person = String(input.person);
  switch (input.kind) {
    case "addThumbnail": return addThumbnail(id, { imageRef: input.imageRef, name: input.name });
    case "removeThumbnail": return removeThumbnail(target);
    case "moveThumbnail": return moveThumbnail(target, Number(input.to));
    case "renameThumbnail": return renameThumbnail(target, input.name);
    case "thumbnailNote": return setThumbnailNote(target, input.note);
    case "favourite": return setFavourite(target, input.on === true);
    case "layerMarks": return setLayerMarks(target, person, input.marks);
    case "markup": return markupEdit(target, person, input);
    case "addTitle": return addTitle(id, input.text);
    case "editTitle": return editTitle(target, input.text);
    case "removeTitle": return removeTitle(target);
    case "moveTitle": return moveTitle(target, Number(input.to));
    case "addPair": return addPair(id, String(input.thumb), String(input.title));
    case "removePair": return removePair(target);
    case "pairReady": return setPairReady(target, input.on === true);
    case "publish": return setPublish(input.patch as PublishPatch);
    default: return null;
  }
}

function fieldsOf(packaging: Packaging | undefined, kind: SharedPackagingKind, id: string): Record<string, unknown> | null {
  if (kind === "thumb") { const item = packaging?.thumbnails.find(entry => entry.id === id); return item ? nativeThumbnailFields(item) : null; }
  if (kind === "title") { const item = packaging?.titles.find(entry => entry.id === id); return item ? nativeTitleFields(item) : null; }
  const item = packaging?.pairs.find(entry => entry.id === id);
  return item ? nativePairFields(item) : null;
}

function slotsOf(root: Root, kind: SharedPackagingKind, ids: readonly string[]): Slot[] | null {
  const slots: Slot[] = [];
  for (const id of ids) {
    const map = root.get(sharedPackagingKey(kind, id));
    if (!(map instanceof Y.Map)) return null;
    const rank = map.get("rank");
    slots.push({ id, map, rank: isValidNativeRank(rank) ? rank : null });
  }
  return slots;
}

function lastRank(root: Root, kind: SharedPackagingKind): string | null {
  let last: string | null = null;
  for (const [key, map] of root) {
    const rank = map instanceof Y.Map ? map.get("rank") : undefined;
    if (key.startsWith(kind + ":") && isValidNativeRank(rank) && (last === null || rank > last)) last = rank;
  }
  return last;
}

function moveWrites(order: Slot[], id: string, to: number): Write[] | null {
  const at = order.findIndex(entry => entry.id === id), moving = order[at];
  if (!moving) return null;
  const rest = order.filter((_, index) => index !== at);
  const left = rest[to - 1]?.rank ?? null, right = rest[to]?.rank ?? null, atDrop = rest[to];
  if (atDrop && atDrop.rank === left) {
    // why: equal ranks leave no string between them, so the drop re-ranks itself and every tied entry after it
    let rank = left;
    const tail = rest.slice(to).findIndex(entry => entry.rank !== left), end = tail < 0 ? rest.length : to + tail;
    const after = rest[end]?.rank ?? null;
    return [moving, ...rest.slice(to, end)].map(entry => {
      rank = nativeRankBetween(rank, after);
      const next = rank;
      return () => { entry.map.set("rank", next); };
    });
  }
  const rank = nativeRankBetween(left, right);
  return [() => { moving.map.set("rank", rank); }];
}

function fieldWrites(map: Y.Map<unknown>, before: Record<string, unknown>, after: Record<string, unknown>): Write[] {
  const writes: Write[] = [];
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!Object.hasOwn(after, field)) {
      if (map.has(field)) writes.push(() => { map.delete(field); });
      continue;
    }
    const stored = decodeNativeValue(map.get(field));
    if (stored && sameNativeValue(stored.value, after[field])) continue;
    const encoded = encodeNativeValue(after[field]);
    writes.push(() => { map.set(field, encoded); });
  }
  return writes;
}

function pairCopies(root: Root, pair: { readonly thumb: string; readonly title: string } | undefined, withRemoved = false): Y.Map<unknown>[] {
  const copies: Y.Map<unknown>[] = [];
  for (const [key, map] of root) {
    if (!pair || !key.startsWith("pair:") || !(map instanceof Y.Map) || (!withRemoved && map.get("removed") === true)) continue;
    if (decodeNativeValue(map.get("thumb"))?.value !== pair.thumb || decodeNativeValue(map.get("title"))?.value !== pair.title) continue;
    copies.push(map);
  }
  return copies;
}

function readyWrites(copies: readonly Y.Map<unknown>[], on: boolean): Write[] {
  const encoded = encodeNativeValue(true);
  return copies.flatMap((map): Write[] => {
    const ready = decodeNativeValue(map.get("ready"))?.value === true;
    if (ready === on) return [];
    return [on ? () => { map.set("ready", encoded); } : () => { map.delete("ready"); }];
  });
}

function publishWrites(root: Root, before: Packaging | undefined, after: Packaging | undefined): Write[] {
  const old = before?.publish ?? {}, now = after?.publish ?? {};
  let rank = lastRank(root, "publish");
  return [...new Set([...Object.keys(old), ...Object.keys(now)])].flatMap((id): Write[] => {
    if (old[id] === now[id]) return [];
    const key = sharedPackagingKey("publish", id), map = root.get(key), value = now[id];
    if (map instanceof Y.Map) return fieldWrites(map, { value: old[id] }, value === undefined ? {} : { value });
    if (value === undefined) return [];
    const next = rank = nativeRankBetween(rank, null);
    return [() => { writeNativePackagingRecord(root, key, { value }, next); }];
  });
}

function plan(script: NativeEditingScript, input: Input, before: Packaging | undefined, after: Packaging | undefined, created: string): Write[] | Result {
  const root = script.roots.packaging, kind = String(input.kind);
  const create = CREATES[kind];
  if (kind === "publish") return publishWrites(root, before, after);
  if (create) {
    const [type] = create, key = sharedPackagingKey(type, created), fields = fieldsOf(after, type, created);
    if (root.has(key)) return refuseRecord("taken");
    if (!fields) return RECORD_UNCHANGED;
    const rank = nativeRankBetween(lastRank(root, type), null);
    return [() => { writeNativePackagingRecord(root, key, fields, rank); }];
  }
  const type = TARGETS[kind] as SharedPackagingKind, id = String(input.id), map = root.get(sharedPackagingKey(type, id));
  if (!(map instanceof Y.Map)) return refuseRecord("stored");
  // why: concurrent adds of one pair show as one, so removing it must hide every copy or a hidden one reappears
  if (kind === "removePair") return pairCopies(root, before?.pairs.find(pair => pair.id === id)).map(copy => () => { copy.set("removed", true); });
  // why: the shown pair is ready if any copy is, so a clear also reaches removed copies an undo could bring back
  if (kind === "pairReady") return readyWrites(pairCopies(root, before?.pairs.find(pair => pair.id === id), input.on !== true), input.on === true);
  if (REMOVALS.has(kind)) return [() => { map.set("removed", true); }];
  if (kind === "moveThumbnail" || kind === "moveTitle") {
    const slots = slotsOf(root, type, listOf(before, type).map(entry => entry.id));
    return slots && moveWrites(slots, id, Number(input.to)) || refuseRecord("stored");
  }
  return fieldWrites(map, fieldsOf(before, type, id) ?? {}, fieldsOf(after, type, id) ?? {});
}

export function changeNativePackaging(script: NativeEditingScript, change: NativePackagingChange, alongside: readonly Write[] = []): Result {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  return withNativeCommand(script, () => {
    const input = copyArgument(() => copyRecordValue(change, "data"))?.value;
    if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
    if (!recordBag(input) || !(String(input.kind) in CREATES || String(input.kind) in TARGETS || input.kind === "publish" && recordBag(input.patch))) return refuseRecord("value");
    const target = TARGETS[String(input.kind)];
    if (target && !nativeRecordId(input.id)) return refuseRecord("missing");
    const before = script.reader.document().packaging;
    if (target && !listOf(before, target).some(entry => entry.id === input.id)) return refuseRecord("missing");
    const create = CREATES[String(input.kind)], created = create ? mintNativeId(script.doc, create[1]) : "";
    const edit = editOf(input, created), next = edit && editPackaging(before, edit);
    if (!next) return RECORD_UNCHANGED;
    script.prepareWrite?.();
    const writes = plan(script, input, before, next.value, created);
    if (!Array.isArray(writes)) return writes;
    if (!writes.length) return RECORD_UNCHANGED;
    return script.doc.transact(() => {
      if (script.closed() || script.reader.isClosed()) return refuseRecord("closed");
      for (const write of [...writes, ...alongside]) write();
      return create ? { kind: "written", created } as const : { kind: "written" } as const;
    }, script.origin);
  });
}

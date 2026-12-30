import type * as Y from "yjs";
import { Doc, Map as YMap, Text as YText } from "yjs";
import { archivedBeats, expandArchived } from "../../../../src/core/document/archive.ts";
import { normalizeBrollProps } from "../../../../src/core/document/broll.ts";
import { isOtherFileLink, rowSlots } from "../../../../src/core/document/gallery.ts";
import { normalizePackaging } from "../../../../src/core/document/packaging.ts";
import { unmergedTagEdits } from "../../../../src/core/document/tags.ts";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { sharedPackagingKey } from "../../../../src/core/collab/projection/packaging.ts";
import { nativeInitialRank, prepareNativeFileRuns } from "../../../../src/adapters/collab/native/convert.ts";
import type { NativeConversionPorts } from "../../../../src/adapters/collab/native/convert.ts";
import { normalizeNativeGallery } from "../../../../src/adapters/collab/native/gallery.ts";
import { writeNativeRuns } from "../../../../src/adapters/collab/native/inline.ts";
import { nativePackagingRecordsOf, writeNativePackagingRecord } from "../../../../src/adapters/collab/native/packaging-records.ts";
import { nativeRankBetween } from "../../../../src/adapters/collab/native/rank.ts";
import { NATIVE_FORMAT_VERSION } from "../../../../src/adapters/collab/native/roots.ts";
import { openNativeScript, transactNativeCommand } from "../../../../src/adapters/collab/native/script.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { NATIVE_SHOT_PROPS, newNativeShotProps } from "../../../../src/adapters/collab/native/shot-props.ts";
import { nativeTagAlternativesKey, nativeTagFields } from "../../../../src/adapters/collab/native/tag-fields.ts";
import {
  encodeNativeValue, isNativeBeatExtra, mintNativeId, NATIVE_BEAT_FIELDS, NATIVE_GALLERY_KEY, nativeFieldKey, nativeGalleryOf
} from "../../../../src/adapters/collab/native/values.ts";

type Bag = Readonly<Record<string, unknown>>;
type Entries = [string, string][];

const COLLECTIONS = ["rows", "sections", "comments", "people", "productionTags", "brollShots", "title", "packaging"];
const META_FIELDS = ["docId", "schema", "wordsPerMinute", "targetSeconds"];
const SEGMENT_BEATS = 30;

const bags = (value: unknown): Bag[] => (value ?? []) as Bag[];
const text = (value: unknown): string => typeof value === "string" ? value : "";

function fileEntries(source: Bag, skip: readonly string[]): Entries {
  return Object.keys(source).filter(key => !skip.includes(key) && source[key] !== undefined).sort()
    .map(key => [nativeFieldKey(key), encodeNativeValue(source[key])]);
}

function namedEntries(source: Bag, names: readonly string[]): Entries {
  return names.filter(name => source[name] !== undefined).map(name => [name, encodeNativeValue(source[name])]);
}

function beatEntries(row: Bag): Entries {
  const gallery = nativeGalleryOf(row);
  return [
    ...namedEntries(row, NATIVE_BEAT_FIELDS),
    ...Object.keys(gallery).length ? [[NATIVE_GALLERY_KEY, encodeNativeValue(normalizeNativeGallery(gallery))] as [string, string]] : [],
    ...fileEntries(row, Object.keys(row).filter(name => !isNativeBeatExtra(name)))
  ];
}

function writeRecord(root: Y.Map<Y.Map<unknown>>, key: string, entries: Entries, index: number): Y.Map<unknown> {
  const record = new YMap<unknown>();
  root.set(key, record);
  for (const [field, value] of entries) record.set(field, value);
  record.set("rank", nativeInitialRank(index));
  return record;
}

function write({ doc, roots }: NativeScript, file: ValidatedDocument, { cells, creation, at, by }: NativeConversionPorts): void {
  const archived = new Set(archivedBeats(file).map(row => row.id)), source: ValidatedDocument & Bag = expandArchived(file);
  const { meta } = roots, title = new YText();
  meta.set("format", NATIVE_FORMAT_VERSION);
  for (const [key, value] of namedEntries(source, META_FIELDS)) meta.set(key, value);
  const extra = Object.keys(source).filter(key => ![...COLLECTIONS, ...META_FIELDS].includes(key) && source[key] !== undefined).sort();
  meta.set("extra", encodeNativeValue(Object.fromEntries(extra.map(key => [key, source[key]]))));
  meta.set("title", title);
  title.insert(0, text(source.title), {});
  roots.births.set(creation, { at, by });
  let rank = 0, segment: { text: Y.Text; at: number; beats: number } | null = null;
  const open = (kind: "b" | "h", id: string) => {
    const record = new YMap<unknown>(), narration = new YText(), key = kind + ":" + id;
    roots.segments.set(key, record);
    record.set("head", { [kind]: id });
    record.set("text", narration);
    roots.order.push([key]);
    return { text: narration, at: 0, beats: 0 };
  };
  for (const row of source.rows) {
    for (const section of bags(source.sections).filter(item => item.firstSceneId === row.id)) {
      const id = text(section.id), name = new YText();
      writeRecord(roots.headings, id, fileEntries(section, ["id", "name", "firstSceneId"]), rank++);
      roots.names.set(id, name);
      name.insert(0, text(section.name), {});
      segment = open("h", id);
    }
    if (!segment || segment.beats >= SEGMENT_BEATS) segment = open("b", row.id);
    else segment.text.insertEmbed(segment.at++, { b: row.id }, {});
    segment.beats++;
    segment.at = writeNativeRuns(doc, segment.text, segment.at, prepareNativeFileRuns(cells(text(row.audioText)), "narration"), null);
    writeRecord(roots.beats, row.id, beatEntries(archived.has(row.id) ? { ...row, beatArchived: true } : row), rank++);
    const visual = new YText();
    roots.visuals.set(row.id, visual);
    writeNativeRuns(doc, visual, 0, prepareNativeFileRuns(cells(text(row.visualText)), "visual"), null);
    const edited = namedEntries({ at: row.updatedAt, by: row.updatedBy }, ["at", "by"]);
    if (edited.length) roots.edited.set(row.id, Object.fromEntries(edited));
  }
  bags(source.people).forEach((person, index) => { writeRecord(roots.people, text(person.id), fileEntries(person, ["id"]), index); });
  bags(source.productionTags).forEach((tag, index) => {
    const record = writeRecord(roots.tags, text(tag.id), fileEntries(tag, ["id", "unmergedEdits", ...tag.path === "" ? ["path"] : []]), index);
    for (const field of nativeTagFields) {
      const values = unmergedTagEdits(tag.unmergedEdits).filter(edit => edit.field === field).map(edit => edit.value);
      if (values.length) record.set(nativeTagAlternativesKey(field), values);
    }
  });
  bags(source.brollShots).forEach((shot, index) => {
    writeRecord(roots.shots, text(shot.id), fileEntries(shot, ["id", "props"]), index)
      .set(NATIVE_SHOT_PROPS, newNativeShotProps(normalizeBrollProps(shot.props, [])));
  });
  bags(source.comments).forEach((comment, index) => {
    writeRecord(roots.comments, text(comment.id), fileEntries(comment, ["id", "replies"]), index);
  });
  for (const comment of bags(source.comments)) {
    bags(comment.replies).forEach((reply, position) => {
      writeRecord(roots.replies, JSON.stringify([comment.id, reply.id]), [...fileEntries(reply, ["id"]), ["commentId", text(comment.id)]], position);
    });
  }
  for (const group of nativePackagingRecordsOf(normalizePackaging(source.packaging))) {
    group.forEach(([kind, id, fields], index) => {
      writeNativePackagingRecord(roots.packaging, sharedPackagingKey(kind, id), fields, nativeInitialRank(index));
    });
  }
}

export function format1Script(source: ValidatedDocument, ports: NativeConversionPorts, clientID: number): NativeScript {
  const doc = new Doc();
  doc.clientID = clientID;
  const script = openNativeScript(doc);
  transactNativeCommand(script, () => { write(script, source, ports); }, "conversion");
  return script;
}

export function format2GalleryEntries(doc: Y.Doc) {
  const batch = mintNativeId(doc, "");
  let ordinal = 0;
  const next = (kind: string) => kind + batch + "-" + (ordinal++).toString(36);
  return (fields: Bag): Entries => {
    const entries: Entries = [];
    let rank: string | null = null;
    const add = (id: string, parent: string | null, value: unknown) => {
      rank = nativeRankBetween(rank, null);
      entries.push(["g:" + id, encodeNativeValue([rank, parent, value])]);
    };
    for (const slot of rowSlots(normalizeNativeGallery(nativeGalleryOf(fields)))) {
      const picture = slot.ref && next("p");
      const links = slot.links.map(link => ({ id: next(link.poster ? "v" : isOtherFileLink(link) ? "f" : "l"), link }));
      const video = links.find(({ link }) => link.poster)?.id ?? null;
      if (picture && slot.ref) {
        add(picture, video, [slot.annotation?.imageRef ?? slot.ref, slot.name]);
        if (slot.annotation) entries.push(["g:a:" + picture + ":0", encodeNativeValue([slot.ref, slot.annotation.marks])]);
      }
      for (const { id, link } of links) add(id, link.poster ? null : video ?? picture, link);
    }
    return entries;
  };
}

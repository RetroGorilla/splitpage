import * as Y from "yjs";
import { readNativeOnce } from "./reader.ts";
import { declareNativeRoots } from "./roots.ts";
import { nativeGalleryDisplayNames, readNativeGallery } from "./gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryEncoder, readNativeGalleryItems } from "./gallery-items.ts";
import { sameNativeValue } from "./values.ts";
import { projectSharedGalleryFields } from "../../../core/collab/projection/fields.ts";
import { foldGallerySources } from "../../../core/document/gallery.ts";

function load(doc: Y.Doc, bytes: Uint8Array, format: number) {
  const roots = declareNativeRoots(doc);
  Y.applyUpdate(doc, bytes);
  if (!Y.snapshotContainsUpdate(Y.snapshot(doc), bytes) || roots.meta.get("format") !== format || !roots.births.size) {
    throw new Error("Incomplete or unexpected script format");
  }
  return roots;
}

function project(doc: Y.Doc) {
  const roots = declareNativeRoots(doc);
  if (roots.meta.get("format") !== 1 || !roots.births.size) throw new Error("Invalid gallery history");
  return readNativeOnce(roots, reader => ({ state: reader.document(), pictures: reader.pictureReferences() }));
}

function readCut(source: Y.Doc, marker: Y.Snapshot) {
  const cut = new Y.Doc({ gc: false });
  try {
    declareNativeRoots(cut);
    Y.createDocFromSnapshot(source, marker, cut);
    if (!Y.equalSnapshots(Y.snapshot(cut), marker)) throw new Error("Incomplete gallery history");
    return project(cut);
  } finally { cut.destroy(); }
}

export function returningGalleryCopy(original: Uint8Array, device: Uint8Array) {
  const base = new Y.Doc({ gc: false }), local = new Y.Doc({ gc: false });
  try {
    const a = load(base, original, 1), b = load(local, device, 1);
    if (a.meta.get("docId") !== b.meta.get("docId") || ![...b.births.keys()].some(key => a.births.has(key))) {
      throw new Error("Different shared script");
    }
    if (!Y.snapshotContainsUpdate(Y.snapshot(base), device)) return "recover";
    return sameNativeValue(readCut(base, Y.snapshot(local)), project(local)) ? "covered" : "recover";
  } finally {
    base.destroy();
    local.destroy();
  }
}

export function upgradeNativeGalleries(doc: Y.Doc, restore?: { retained: ReadonlySet<unknown>; baseline: Uint8Array }) {
  const roots = declareNativeRoots(doc);
  if (roots.meta.get("format") !== 1) throw new Error("Unexpected gallery format");
  const marker = restore?.baseline ?? Y.encodeSnapshotV2(Y.snapshot(doc));
  const encode = nativeGalleryEncoder(doc), expected = new Map<string, Record<string, unknown>>();
  const rows = readNativeOnce(roots, reader => reader.rows());
  const plans = new Map<string, [string, string][]>();
  function plan(id: string, after?: string | null) {
    const beat = roots.beats.get(id);
    // why: history keeps hidden beats created after this cut so a later restore can bring their item keys back.
    if (beat && restore?.retained.has(beat) && !beat.has("gallery")) return after;
    if (!(beat instanceof Y.Map) || [...beat.keys()].some(key => key.startsWith("g:"))) throw new Error("Mixed gallery formats");
    if (!beat.has("gallery")) return after;
    const gallery = readNativeGallery(beat.get("gallery"));
    if (!gallery) throw new Error("Invalid gallery");
    expected.set(id, nativeGalleryDisplayNames(gallery));
    const entries = encode(gallery, after);
    plans.set(id, entries);
    const last = entries.findLast(([key]) => !key.startsWith("g:a:"));
    return last ? (JSON.parse(last[1]) as [string])[0] : after;
  }
  for (const row of rows) {
    if (row.members.length < 2) continue;
    let after: string | null | undefined = null;
    for (const id of row.members) after = plan(id, after);
  }
  for (const id of roots.beats.keys()) if (!plans.has(id)) plan(id);
  doc.transact(() => {
    for (const [id, entries] of plans) {
      const beat = roots.beats.get(id);
      if (!beat) throw new Error("Missing beat");
      for (const [key, value] of entries) beat.set(key, value);
      beat.delete("gallery");
    }
    roots.meta.set("galleryBaseline", marker);
    roots.meta.set("format", NATIVE_GALLERY_ITEM_FORMAT);
  });
  const converted = readNativeOnce(roots, reader => reader.rows());
  if (converted.length !== rows.length || converted.some((row, index) => {
    const old = rows[index];
    return !old || old.id !== row.id || !sameNativeValue(
      { imageRef: null, ...nativeGalleryDisplayNames(old.fields) }, nativeGalleryDisplayNames(row.fields));
  })) throw new Error("Displayed gallery changed during conversion");
  return expected;
}

export function galleryReturnStatus(converted: Uint8Array, device: Uint8Array) {
  const current = new Y.Doc({ gc: false }), base = new Y.Doc({ gc: false });
  try {
    const roots = load(current, converted, NATIVE_GALLERY_ITEM_FORMAT);
    const bytes = roots.meta.get("galleryBaseline");
    if (!(bytes instanceof Uint8Array)) throw new Error("Missing original gallery snapshot");
    const marker = Y.decodeSnapshotV2(bytes);
    declareNativeRoots(base);
    Y.createDocFromSnapshot(current, marker, base);
    if (!Y.equalSnapshots(Y.snapshot(base), marker)) throw new Error("Incomplete gallery baseline");
    return returningGalleryCopy(Y.encodeStateAsUpdate(base), device);
  } finally {
    base.destroy();
    current.destroy();
  }
}

export function convertGalleryHead(bytes: Uint8Array, markers: Iterable<Uint8Array>) {
  const doc = new Y.Doc({ gc: false }), peer = new Y.Doc({ gc: false });
  try {
    load(doc, bytes, 1);
    const expected = upgradeNativeGalleries(doc);
    const result = Y.encodeStateAsUpdate(doc), copy = load(peer, result, 2);
    for (const [id, fields] of expected) {
      const items = readNativeGalleryItems(id, copy.beats.get(id) ?? []);
      if (!items || !sameNativeValue(fields, projectSharedGalleryFields({ imageRef: null }, foldGallerySources(items).map(({ item }) => ({ ...item }))))) {
        throw new Error("Gallery changed during conversion");
      }
    }
    const original = new Y.Doc({ gc: false });
    try {
      load(original, bytes, 1);
      const prior = Y.snapshot(original);
      let cuts = 0;
      for (const encoded of markers) {
        const marker = Y.decodeSnapshotV2(encoded);
        if ([...marker.sv].some(([client, clock]) => (prior.sv.get(client) ?? 0) < clock) ||
            !Y.equalSnapshots(prior, Y.createSnapshot(Y.mergeDeleteSets([prior.ds, marker.ds]), prior.sv)) ||
            !sameNativeValue(readCut(original, marker), readCut(peer, marker))) throw new Error("Invalid gallery history");
        cuts++;
      }
      return { state: result, cuts };
    } finally { original.destroy(); }
  } finally {
    doc.destroy();
    peer.destroy();
  }
}

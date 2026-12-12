import * as Y from "yjs";
import { declareNativeRoots } from "./roots.ts";
import { nativeGalleryDisplayNames, readNativeGallery } from "./gallery.ts";
import { nativeGalleryEncoder, readNativeGalleryItems } from "./gallery-items.ts";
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

export function convertGalleryHead(bytes: Uint8Array) {
  const doc = new Y.Doc({ gc: false }), peer = new Y.Doc({ gc: false });
  try {
    const roots = load(doc, bytes, 1), encode = nativeGalleryEncoder(doc), expected = new Map<string, Record<string, unknown>>();
    doc.transact(() => {
      for (const [id, beat] of roots.beats) {
        if (!(beat instanceof Y.Map) || [...beat.keys()].some(key => key.startsWith("g:"))) throw new Error("Mixed gallery formats");
        if (!beat.has("gallery")) continue;
        const gallery = readNativeGallery(beat.get("gallery"));
        if (!gallery) throw new Error("Invalid gallery");
        expected.set(id, nativeGalleryDisplayNames(gallery));
        for (const [key, value] of encode(gallery)) beat.set(key, value);
        beat.delete("gallery");
      }
      roots.meta.set("format", 2);
    });
    const result = Y.encodeStateAsUpdate(doc), copy = load(peer, result, 2);
    for (const [id, fields] of expected) {
      const items = readNativeGalleryItems(id, copy.beats.get(id) ?? []);
      if (!items || !sameNativeValue(fields, projectSharedGalleryFields({ imageRef: null }, foldGallerySources(items).map(({ item }) => ({ ...item }))))) {
        throw new Error("Gallery changed during conversion");
      }
    }
    return result;
  } finally {
    doc.destroy();
    peer.destroy();
  }
}

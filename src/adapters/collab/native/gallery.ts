import { galleryItemKey, isOtherFileLink, normalizeRowGallery, rowSlots, withoutVideoLocations } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_FIELDS, decodeNativeValue, encodeNativeValue, nativeGalleryOf, recordBag, sameNativeValue } from "./values.ts";

const NO_IMAGES = { known: () => null, fromDataUrl: () => null };
const EMPTY_GALLERY = Object.freeze({ imageRef: null });

export function normalizeNativeGallery(fields: Readonly<Record<string, unknown>>, keepLocations = false): Record<string, unknown> {
  const gallery = { ...fields };
  normalizeRowGallery(gallery, NO_IMAGES, { limitMalformed: false });
  if (!keepLocations) withoutVideoLocations([gallery]);
  return gallery;
}

export function nativeGalleryName(name: string): string {
  const path = /^file:/i.test(name) ? name.split(/[?#]/, 1)[0] ?? "" : name;
  const leaf = path.split(/[\\/:]|%2f|%5c|%3a/i).at(-1) ?? "";
  return leaf === "." || leaf === ".." ? "" : leaf;
}

export function nativeGalleryDisplayNames(fields: Readonly<Record<string, unknown>>) {
  const gallery = nativeGalleryOf(fields);
  function named(value: unknown) {
    if (!recordBag(value) || typeof value.name !== "string") return value;
    return { ...value, name: nativeGalleryName(value.name) };
  }
  if (typeof gallery.imageName === "string") gallery.imageName = nativeGalleryName(gallery.imageName);
  if (Array.isArray(gallery.imageLinks)) gallery.imageLinks = gallery.imageLinks.map(named);
  if (Array.isArray(gallery.moreImages)) gallery.moreImages = gallery.moreImages.map(value => {
    const item = named(value);
    return recordBag(item) && Array.isArray(item.links) ? { ...item, links: item.links.map(named) } : item;
  });
  return gallery;
}

export function encodeNativeGallery(gallery: Readonly<Record<string, unknown>>): string {
  return encodeNativeValue(normalizeNativeGallery(nativeGalleryDisplayNames(gallery)));
}

export function readNativeGallery(stored: unknown): Readonly<Record<string, unknown>> | null {
  if (stored === '{"imageRef":null}') return EMPTY_GALLERY;
  const value = decodeNativeValue(stored)?.value;
  if (!recordBag(value) || Object.keys(value).some(name => !NATIVE_GALLERY_FIELDS.has(name))) return null;
  const normalized = normalizeNativeGallery(value);
  if (sameNativeValue(value, normalized)) return value;
  const { moreImages, ...head } = value;
  const cover = rowSlots(head)[0];
  if (!Array.isArray(moreImages) || !moreImages.length || !cover ||
      !sameNativeValue(head, normalizeNativeGallery(head))) return null;
  const oldKeys = new Set([galleryItemKey({ imageRef: head.imageRef }) || galleryItemKey({ links: head.imageLinks })]);
  // why: older writers stored independently valid tiles whose thumbnails differed but whose poster links coincide
  for (const item of moreImages) {
    if (!recordBag(item)) return null;
    const { imageRef, links, name, annotation, ...extra } = item;
    const oldKey = galleryItemKey({ imageRef }) || galleryItemKey(item);
    if (Object.keys(extra).length || imageRef === null || !oldKey || oldKeys.has(oldKey) ||
        (Array.isArray(links) && links.some(isOtherFileLink))) return null;
    oldKeys.add(oldKey);
    const tile = { imageRef: imageRef ?? null, ...(links !== undefined && { imageLinks: links }),
      ...(name !== undefined && { imageName: name }), ...(annotation !== undefined && { imageAnnotation: annotation }) };
    if (!sameNativeValue(tile, normalizeNativeGallery(tile))) return null;
  }
  return normalized;
}

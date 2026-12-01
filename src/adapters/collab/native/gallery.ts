import { MAX_LINKS, MAX_MORE, galleryItemKey, galleryLinkCount, isOtherFileLink, normalizeRowGallery, rowSlots, withoutVideoLocations } from "../../../core/document/gallery.ts";
import { NATIVE_GALLERY_FIELDS, decodeNativeValue, encodeNativeValue, nativeGalleryOf, recordBag, sameNativeValue } from "./values.ts";

const NO_IMAGES = { known: () => null, fromDataUrl: () => null };
const EMPTY_GALLERY = Object.freeze({ imageRef: null });

export function normalizeNativeGallery(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const gallery = { ...fields };
  normalizeRowGallery(gallery, NO_IMAGES, { limit: false });
  withoutVideoLocations([gallery]);
  return gallery;
}

export function encodeNativeGallery(gallery: Readonly<Record<string, unknown>>): string {
  return encodeNativeValue(nativeGalleryOf(gallery));
}

export function readNativeGallery(stored: unknown): Readonly<Record<string, unknown>> | null {
  if (stored === '{"imageRef":null}') return EMPTY_GALLERY;
  const value = decodeNativeValue(stored)?.value;
  if (!recordBag(value) || Object.keys(value).some(name => !NATIVE_GALLERY_FIELDS.has(name))) return null;
  const normalized = normalizeNativeGallery(value);
  if (sameNativeValue(value, normalized)) return value;
  const { moreImages, ...head } = value;
  const cover = rowSlots(head)[0];
  if (!Array.isArray(moreImages) || !moreImages.length || moreImages.length > MAX_MORE ||
      !cover || galleryLinkCount(cover) > MAX_LINKS || !sameNativeValue(head, normalizeNativeGallery(head))) return null;
  const oldKeys = new Set([galleryItemKey({ imageRef: head.imageRef }) || galleryItemKey({ links: head.imageLinks })]);
  // why: older writers stored independently valid tiles whose thumbnails differed but whose poster links coincide
  for (const item of moreImages) {
    if (!recordBag(item)) return null;
    const { imageRef, links, name, annotation, ...extra } = item;
    const oldKey = galleryItemKey({ imageRef }) || galleryItemKey(item);
    if (Object.keys(extra).length || imageRef === null || !oldKey || oldKeys.has(oldKey) ||
        (Array.isArray(links) && (links.length > MAX_LINKS || links.some(isOtherFileLink)))) return null;
    oldKeys.add(oldKey);
    const tile = { imageRef: imageRef ?? null, ...(links !== undefined && { imageLinks: links }),
      ...(name !== undefined && { imageName: name }), ...(annotation !== undefined && { imageAnnotation: annotation }) };
    if (!sameNativeValue(tile, normalizeNativeGallery(tile))) return null;
  }
  return normalized;
}

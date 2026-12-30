import { archivedBeats } from "./archive.ts";
import { normalizeVideoLink } from "./gallery.ts";
import type { VideoLocation } from "./gallery.ts";
import { isPlainObject } from "./plain-object.ts";

interface LinkPlace {
  readonly location: VideoLocation | undefined;
  readonly links: number;
}

export type VideoPlaces = ReadonlyMap<string, LinkPlace>;

function fileLinks(doc: Readonly<Record<string, unknown>>) {
  const found: { key: string; link: Record<string, unknown>; location: VideoLocation | undefined }[] = [];
  for (const row of [...(Array.isArray(doc.rows) ? doc.rows as unknown[] : []), ...archivedBeats(doc)]) {
    if (!isPlainObject(row) || typeof row.id !== "string") continue;
    const items = Array.isArray(row.moreImages) ? row.moreImages as unknown[] : [];
    for (const list of [row.imageLinks, ...items.map(item => isPlainObject(item) ? item.links : null)]) {
      for (const link of Array.isArray(list) ? list as unknown[] : []) {
        const read = isPlainObject(link) ? normalizeVideoLink(link) : null;
        if (read && !read.href) {
          found.push({ key: JSON.stringify([row.id, read.name, read.size]), link: link as Record<string, unknown>, location: read.location });
        }
      }
    }
  }
  return found;
}

export function videoPlacesOf(doc: unknown): VideoPlaces {
  const places = new Map<string, LinkPlace>();
  for (const { key, location } of isPlainObject(doc) ? fileLinks(doc) : []) {
    const held = places.get(key);
    const same = !held || JSON.stringify(held.location) === JSON.stringify(location);
    places.set(key, { location: same ? location : undefined, links: (held?.links ?? 0) + 1 });
  }
  for (const [key, { location }] of places) if (!location) places.delete(key);
  return places;
}

export function holdsVideoPlaces(held: VideoPlaces, wanted: VideoPlaces): boolean {
  return [...wanted].every(([key, { location, links }]) => {
    const there = held.get(key);
    return !!there && there.links >= links && JSON.stringify(there.location) === JSON.stringify(location);
  });
}

export function putVideoPlaces(doc: Readonly<Record<string, unknown>>, places: VideoPlaces): void {
  if (!places.size) return;
  const links = fileLinks(doc), counts = new Map<string, number>();
  for (const { key } of links) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const { key, link, location } of links) {
    const held = places.get(key);
    // why: one link more than the file held can be another file with the same name and size, so none of them is filled
    if (location || !held?.location || (counts.get(key) ?? 0) > held.links) continue;
    link.location = { ...held.location };
  }
}

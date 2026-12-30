import type { Format4Map } from "./runtime.ts";
import { videoLinkKey } from "../../../core/document/gallery.ts";
import type { Slot, VideoLink } from "../../../core/document/gallery.ts";

export function writeGalleryLink(fields: Format4Map<unknown>, key: string, rank: number, link: VideoLink) {
  fields.set(key + "/link:" + encodeURIComponent(videoLinkKey(link)), { rank, link });
}

export function writeGallery(fields: Format4Map<unknown>, key: string, owner: string, rank: number, slot: Slot) {
  fields.set(key + "/owner", owner);
  fields.set(key + "/rank", rank);
  for (const part of ["name", "ref", "dataUrl", "annotation"] as const) {
    if (slot[part] !== undefined) fields.set(key + "/" + part, slot[part]);
  }
  slot.links.forEach((link, index) => writeGalleryLink(fields, key, index, link));
}

function byRank(a: { rank: number; key: string }, b: { rank: number; key: string }) {
  return a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

function withoutPlace(link: VideoLink): VideoLink {
  if (!link.location) return link;
  const shown = { ...link };
  delete shown.location;
  return shown;
}

export function galleryIndex(fields: Format4Map<unknown>, showsPlaces: () => boolean) {
  const keys = new Map<string, Set<string>>();
  const links = new Map<string, Set<string>>();
  function update(key: string, old?: unknown) {
    const separator = key.lastIndexOf("/");
    if (key.startsWith("/link:", separator)) {
      const slot = key.slice(0, separator);
      const group = links.get(slot) ?? new Set<string>();
      if (fields.has(key)) group.add(key);
      else group.delete(key);
      if (group.size) links.set(slot, group);
      else links.delete(slot);
      return;
    }
    if (!key.endsWith("/owner")) return;
    if (typeof old === "string") {
      const group = keys.get(old);
      group?.delete(key);
      if (!group?.size) keys.delete(old);
    }
    const owner = fields.get(key);
    if (typeof owner === "string") {
      const group = keys.get(owner) ?? new Set<string>();
      group.add(key);
      keys.set(owner, group);
    }
  }
  for (const key of fields.keys()) update(key);
  fields.observe((e) => {
    for (const [key, change] of e.changes.keys) update(key, change.oldValue);
  });
  return (id: string) => {
    const entries = [];
    for (const owner of keys.get(id) ?? []) {
      const key = owner.slice(0, -6);
      if (!fields.has(key + "/ref")) continue;
      const ranked = Array.from(links.get(key) ?? [], path => ({
        key: path, ...fields.get(path) as { rank: number; link: VideoLink },
      }));
      const item: Slot = {
        name: fields.get(key + "/name") as string,
        ref: fields.get(key + "/ref") as Slot["ref"],
        links: ranked.sort(byRank).map(({ link }) => showsPlaces() ? link : withoutPlace(link)),
      };
      if (fields.has(key + "/annotation")) item.annotation = fields.get(key + "/annotation") as Slot["annotation"];
      if (fields.has(key + "/dataUrl")) item.dataUrl = fields.get(key + "/dataUrl") as Slot["dataUrl"];
      const rank = fields.get(key + "/rank");
      entries.push({ key, item, rank: typeof rank === "number" ? rank : 0 });
    }
    return entries.sort(byRank);
  };
}

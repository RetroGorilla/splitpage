import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { ATTACHABLE_FILE, VIDEO_FILE_EXT, bundledNameProblem, isStoredVideoPath } from "../../../shared/video-path.ts";
import { rowImage } from "./media.ts";
import type { StoredImageRef } from "./text-policy.ts";
import type { ImageRef, ImageSource } from "./ports.ts";
import { cappedLongText, codePointPrefix, plainText, safeHref, safeImageSrc, settledNames, unitSafePrefix } from "./text-policy.ts";

export type VideoLocation = { kind: "path"; path: string } | { kind: "bundled"; name: string };

export interface VideoLink {
  href?: string;
  name?: string;
  size?: number;
  location?: VideoLocation;
  duration?: number;
  poster?: boolean;
}

interface PenMark {
  kind: "pen" | "highlight";
  color: string;
  width: number;
  points: number[];
}

interface TextMark {
  kind: "text";
  color: string;
  size: number;
  x: number;
  y: number;
  text: string;
}

export type Mark = PenMark | TextMark;

interface Annotation {
  imageRef: ImageRef;
  marks: unknown[];
}

export interface GalleryItem<Ref extends StoredImageRef = ImageRef> {
  imageRef?: Ref;
  name?: string;
  links?: VideoLink[];
  annotation?: Annotation;
}

export interface Slot<Ref extends StoredImageRef = ImageRef> {
  ref: Ref | null;
  dataUrl?: string | null | undefined;
  links: VideoLink[];
  name: string;
  annotation?: Annotation | null | undefined;
}

export interface GalleryRow {
  visualImage?: unknown;
  imageRef?: unknown;
  imageName?: unknown;
  imageLinks?: unknown;
  imageAnnotation?: unknown;
  moreImages?: unknown;
  [key: string]: unknown;
}

interface MarkInput {
  kind?: unknown;
  color?: unknown;
  width?: unknown;
  points?: unknown;
  size?: unknown;
  x?: unknown;
  y?: unknown;
  text?: unknown;
}

interface AnnotationInput {
  visualImage?: unknown;
  imageRef?: unknown;
  marks?: unknown;
}

interface VideoLinkInput {
  href?: unknown;
  name?: unknown;
  size?: unknown;
  location?: unknown;
  duration?: unknown;
  poster?: unknown;
}

interface GalleryItemInput {
  visualImage?: unknown;
  imageRef?: unknown;
  name?: unknown;
  links?: unknown;
  annotation?: unknown;
}

export const MAX_LINKS = 20;
export const MAX_MORE = 60;
const GALLERY_ITEM_CEILING = (MAX_MORE + 1) * 10;
const GALLERY_LINK_CEILING = MAX_LINKS * 10;
const MAX_MARKS = 500;
const MAX_POINTS = 2000;
const MAX_TEXT = 500;

export const ANNOTATION_COLORS: readonly string[] = ["#e5383b", "#ffb703", "#2a9d8f", "#3a86ff", "#111111", "#ffffff"];

function fraction(v: unknown, lo: number, hi: number): number | null {
  if (typeof v !== "number" || !isFinite(v)) return null;
  return Math.round(Math.min(hi, Math.max(lo, v)) * 10000) / 10000;
}

function normalizeMark(input: unknown): Mark | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const m = input as MarkInput;
  const color = typeof m.color === "string" ? m.color.toLowerCase() : "";
  if (ANNOTATION_COLORS.indexOf(color) === -1) return null;
  if (m.kind === "pen" || m.kind === "highlight") {
    const width = fraction(m.width, 0.001, 0.2);
    if (width === null || !Array.isArray(m.points) || m.points.length < 2) return null;
    const points = m.points as unknown[];
    const pts: number[] = [];
    for (let i = 0; i + 1 < points.length && pts.length < MAX_POINTS * 2; i += 2) {
      const x = fraction(points[i], 0, 1), y = fraction(points[i + 1], 0, 1);
      if (x === null || y === null) return null;
      pts.push(x, y);
    }
    return { kind: m.kind, color: color, width: width, points: pts };
  }
  if (m.kind === "text") {
    const size = fraction(m.size, 0.01, 0.3);
    const tx = fraction(m.x, 0, 1), ty = fraction(m.y, 0, 1);
    if (size === null || tx === null || ty === null || typeof m.text !== "string") return null;
    const raw = m.text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]+/g, " ");
    const cut = cappedLongText(raw, MAX_TEXT);
    const text = cut.trim() ? cut : codePointPrefix(raw, MAX_TEXT);
    if (!text.trim()) return null;
    return { kind: "text", color: color, size: size, x: tx, y: ty, text: text };
  }
  return null;
}

export function normalizeMarks(list: unknown): Mark[] {
  const out: Mark[] = [];
  (Array.isArray(list) ? list as unknown[] : []).forEach(function (m) {
    if (out.length >= MAX_MARKS) return;
    const n = normalizeMark(m);
    if (n) out.push(n);
  });
  return out;
}

function normalizeAnnotation(input: unknown, flat: ImageRef | null | undefined, images: ImageSource): { imageRef: ImageRef; marks: Mark[] } | null {
  if (!input || typeof input !== "object" || Array.isArray(input) || !flat) return null;
  const a = input as AnnotationInput;
  const legacy = safeImageSrc(a.visualImage);
  const rec = legacy ? images.fromDataUrl(legacy) : null;
  const ref: ImageRef | null = rec || normalizeImageRef(a.imageRef);
  if (!ref || ref.sha256 === flat.sha256) return null;
  const marks = normalizeMarks(a.marks);
  return marks.length ? { imageRef: ref, marks: marks } : null;
}

export function slotOriginal(slot: Slot | null | undefined): ImageRef | null {
  return slot && slot.annotation ? slot.annotation.imageRef : (slot ? slot.ref : null);
}

export function normalizeVideoLink(input: unknown): VideoLink | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const x = input as VideoLinkInput;
  let out: VideoLink;
  if (typeof x.href === "string") {
    const href = safeHref(x.href);
    if (!href || !/^https?:\/\//i.test(href) || href.length > 2048) return null;
    out = { href: href };
  } else if (typeof x.name === "string") {
    const name = normalizePictureName(x.name);
    if (!name) return null;
    out = { name: name };
    if (typeof x.size === "number" && isFinite(x.size) && x.size >= 0) out.size = Math.floor(x.size);
    const location = normalizeVideoLocation(x.location);
    if (location) out.location = location;
  } else {
    return null;
  }
  if (typeof x.duration === "number" && isFinite(x.duration) && x.duration > 0 && x.duration < 1e7) {
    out.duration = Math.round(x.duration * 10) / 10;
  }
  if (x.poster === true) out.poster = true;
  return out;
}

export function normalizeVideoLocation(input: unknown): VideoLocation | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const x = input as { kind?: unknown; path?: unknown; name?: unknown };
  if (x.kind === "path") return isStoredVideoPath(x.path, ATTACHABLE_FILE) ? { kind: "path", path: x.path as string } : null;
  if (x.kind === "bundled") return bundledNameProblem(x.name) === null && ATTACHABLE_FILE.test(x.name as string) ? { kind: "bundled", name: x.name as string } : null;
  return null;
}

export function isOtherFileLink(l: VideoLink | null | undefined): boolean {
  return !!l && !l.href && !l.poster && typeof l.name === "string" && /\.[^.]+$/.test(l.name) && !VIDEO_FILE_EXT.test(l.name);
}

function locationKey(l: VideoLink | null | undefined): string {
  if (!l || !l.location) return "";
  return "@" + l.location.kind + ":" + (l.location.kind === "path" ? l.location.path : l.location.name);
}

export function bundledVideoNames(rows: readonly unknown[]): string[] {
  const out = new Set<string>();
  function collect(links: unknown): void {
    (Array.isArray(links) ? links as unknown[] : []).forEach(function (l) {
      const at = l && typeof l === "object" ? normalizeVideoLocation((l as VideoLinkInput).location) : null;
      if (at && at.kind === "bundled") out.add(at.name);
    });
  }
  rows.forEach(function (row) {
    if (!row || typeof row !== "object") return;
    const r = row as GalleryRow;
    collect(r.imageLinks);
    (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (it) {
      if (it && typeof it === "object") collect((it as GalleryItemInput).links);
    });
  });
  return Array.from(out);
}

export function bundleVideoLinks(rows: readonly unknown[], from: VideoLink, name: string): boolean {
  const key = locatedVideoKey(from);
  if (!normalizeVideoLocation({ kind: "bundled", name: name })) return false;
  let changed = false;
  function relink(links: unknown): void {
    (Array.isArray(links) ? links as VideoLink[] : []).forEach(function (l) {
      if (!l || typeof l !== "object" || l.href || locatedVideoKey(l) !== key) return;
      l.location = { kind: "bundled", name: name };
      changed = true;
    });
  }
  rows.forEach(function (row) {
    if (!row || typeof row !== "object") return;
    const r = row as GalleryRow;
    relink(r.imageLinks);
    (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (it) {
      if (it && typeof it === "object") relink((it as GalleryItemInput).links);
    });
  });
  return changed;
}

export interface BundledPathLink {
  readonly name: string;
  readonly path: string;
}

export function pathVideoLinks(rows: readonly unknown[], links: readonly BundledPathLink[]): boolean {
  const to = new Map<string, string>();
  links.forEach(function (l) {
    if (l && typeof l.name === "string" && normalizeVideoLocation({ kind: "path", path: l.path })) to.set(l.name, l.path);
  });
  let changed = false;
  function relink(list: unknown): void {
    (Array.isArray(list) ? list as VideoLink[] : []).forEach(function (l) {
      const at = l && typeof l === "object" && !l.href ? l.location : undefined;
      const path = at && at.kind === "bundled" ? to.get(at.name) : undefined;
      if (path === undefined) return;
      l.location = { kind: "path", path: path };
      changed = true;
    });
  }
  rows.forEach(function (row) {
    if (!row || typeof row !== "object") return;
    const r = row as GalleryRow;
    relink(r.imageLinks);
    (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (it) {
      if (it && typeof it === "object") relink((it as GalleryItemInput).links);
    });
  });
  return changed;
}

export function locatedVideoKey(l: VideoLink | null | undefined): string {
  return videoLinkKey(l) + locationKey(l);
}

export function withoutVideoLocations(rows: readonly unknown[]): void {
  function strip(links: unknown): void {
    (Array.isArray(links) ? links as unknown[] : []).forEach(function (l) {
      if (l && typeof l === "object") Reflect.deleteProperty(l, "location");
    });
  }
  rows.forEach(function (row) {
    if (!row || typeof row !== "object") return;
    const r = row as GalleryRow;
    strip(r.imageLinks);
    (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (it) {
      if (it && typeof it === "object") strip((it as GalleryItemInput).links);
    });
  });
}

export function normalizePictureName(v: unknown): string {
  if (typeof v !== "string") return "";
  return settledNames([plainText(v).replace(/[\u0000-\u001F]+/g, " ")], 200, String)[0] as string;
}

export function videoLinkKey(l: VideoLink | null | undefined): string {
  if (!l) return "";
  return l.href ? "u:" + l.href : "f:" + l.name + ":" + (l.size || 0);
}

export function videoLinkLabel(l: VideoLink | null | undefined): string {
  if (!l) return "";
  if (!l.href) return l.name as string;
  const s = String(l.href).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  return s.length > 48 ? unitSafePrefix(s, 45) + "…" : s;
}

function readVideoLinks(list: unknown, keepPosters: boolean, ceiling: number,
  onOverflow?: (kept: number, dropped: number) => void): VideoLink[] {
  const parsed = (Array.isArray(list) ? list as unknown[] : []).map(normalizeVideoLink);
  const limit = parsed.length > ceiling && parsed.includes(null) ? ceiling : Infinity;
  if (keepPosters && limit === Infinity) return parsed.filter(link => link !== null);
  const out: VideoLink[] = [], seen: Record<string, boolean> = {};
  let poster = false;
  let kept = 0, dropped = 0;
  parsed.forEach(function (l) {
    if (!l) return;
    const k = videoLinkKey(l);
    if (seen[k]) return;
    seen[k] = true;
    if (!isAttachment(l)) {
      if (kept >= limit) {
        dropped++;
        if (!l.poster || poster || !kept) return;
        // why: Losing a video's poster can discard the whole slot, including links under the ceiling.
        out.splice(out.findLastIndex(link => !isAttachment(link)), 1);
      } else kept++;
    }
    if (l.poster) { if (poster && !keepPosters) delete l.poster; poster = true; }
    out.push(l);
  });
  if (dropped) onOverflow?.(kept, dropped);
  return out;
}

export function normalizeVideoLinks(list: unknown, ceiling = GALLERY_LINK_CEILING,
  onOverflow?: (kept: number, dropped: number) => void): VideoLink[] {
  return readVideoLinks(list, false, ceiling, onOverflow);
}

function isAttachment(l: VideoLink | null | undefined): boolean {
  return isOtherFileLink(l);
}

function withFiles(links: readonly VideoLink[], files: readonly VideoLink[]): VideoLink[] {
  const seen: Record<string, boolean> = {};
  links.forEach(function (l) { seen[videoLinkKey(l)] = true; });
  return links.concat(files.filter(function (l) {
    const k = videoLinkKey(l);
    if (seen[k]) return false;
    seen[k] = true;
    return true;
  }));
}

function normalizeGalleryItem(input: unknown, images: ImageSource, files: VideoLink[], linkCeiling: number,
  onLinkOverflow?: (kept: number, dropped: number) => void): GalleryItem | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const it = input as GalleryItemInput;
  const legacy = safeImageSrc(it.visualImage);
  const rec = legacy ? images.fromDataUrl(legacy) : null;
  const ref: ImageRef | null = rec || normalizeImageRef(it.imageRef);
  const all = readVideoLinks(it.links, true, linkCeiling, onLinkOverflow);
  all.forEach(function (l) { if (isAttachment(l)) files.push(l); });
  const links = all.filter(function (l) { return !isAttachment(l); });
  if (!ref && !links.some(function (l) { return l.poster; })) return null;
  const out: GalleryItem = {};
  if (ref) out.imageRef = ref;
  const name = ref ? normalizePictureName(it.name) : "";
  if (name) out.name = name;
  if (links.length) out.links = links;
  const ann = normalizeAnnotation(it.annotation, ref, images);
  if (ann) out.annotation = ann;
  return out;
}

function hasGalleryItemContent(input: unknown): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  if (rowImage(input)) return true;
  const links = (input as GalleryItemInput).links;
  return Array.isArray(links) && links.some(link => {
    const normalized = normalizeVideoLink(link);
    return normalized?.poster || isAttachment(normalized);
  });
}

interface KeyedItem {
  imageRef?: unknown;
  links?: unknown;
}

function posterLink(links: unknown): VideoLink | undefined {
  return Array.isArray(links) ? (links as VideoLink[]).find(link => link?.poster) : undefined;
}

function pictureSha(it: KeyedItem | null | undefined): string {
  const ref = it ? it.imageRef as { sha256?: unknown } | null | undefined : null;
  return ref && typeof ref.sha256 === "string" ? ref.sha256 : "";
}

// why: a video is named by its link, so two videos may show one thumbnail (owner decision 2026-11-30)
export function galleryItemKey(it: KeyedItem | null | undefined): string {
  if (!it) return "";
  const poster = posterLink(it.links);
  return poster ? "v:" + videoLinkKey(poster) : pictureSha(it);
}

function rowCover(r: GallerySide | GalleryRow): GalleryItem {
  const it: GalleryItem = {};
  const ref = r.imageRef as ImageRef | null | undefined;
  if (ref) it.imageRef = ref;
  if (ref && typeof r.imageName === "string" && r.imageName) it.name = r.imageName;
  if (ref && r.imageAnnotation) it.annotation = r.imageAnnotation as Annotation;
  if (Array.isArray(r.imageLinks) && r.imageLinks.length) it.links = r.imageLinks as VideoLink[];
  return it;
}

function pictureTile<Ref extends StoredImageRef>(it: GalleryItem<Ref>): GalleryItem<Ref> {
  const tile: GalleryItem<Ref> = { imageRef: it.imageRef as Ref };
  if (it.name) tile.name = it.name;
  if (it.annotation) tile.annotation = it.annotation;
  return tile;
}

export interface GalleryFold<Ref extends StoredImageRef = ImageRef> {
  readonly from: number;
  readonly item: GalleryItem<Ref>;
}

export function foldGalleryItems<Ref extends StoredImageRef>(items: readonly GalleryItem<Ref>[], otherNames?: Set<string>): GalleryFold<Ref>[] {
  interface Entry extends GalleryFold<Ref> {
    links: Map<string, VideoLink>;
    after: Entry[];
  }
  const roots: Entry[] = [];
  const identities = new Map<string, Entry>();
  let standalonePictures: Map<string, Annotation | undefined> | undefined;
  function add(item: GalleryItem<Ref>, from: number, order: Entry[]): Entry {
    const key = galleryItemKey(item);
    let entry = key ? identities.get(key) : undefined;
    if (!entry) {
      entry = { item: { ...item }, from, links: new Map(), after: [] };
      order.push(entry);
      if (key) identities.set(key, entry);
    } else {
      if (item.name && entry.item.name && entry.item.name !== item.name) otherNames?.add(item.name);
      if (!entry.item.name && item.name) entry.item.name = item.name;
      if (item.imageRef && entry.item.imageRef && pictureSha(item) !== pictureSha(entry.item)) {
        standalonePictures ??= new Map(items.filter(candidate => !posterLink(candidate.links))
          .map(candidate => [pictureSha(candidate), undefined]));
        const sha = item.imageRef.sha256;
        if (!standalonePictures.has(sha)) add(pictureTile(item), from, entry.after);
        else if (item.annotation) {
          const picture = identities.get(sha);
          if (picture) picture.item.annotation ??= item.annotation;
          else if (!standalonePictures.get(sha)) standalonePictures.set(sha, item.annotation);
        }
      } else {
        if (!entry.item.imageRef && item.imageRef) entry.item.imageRef = item.imageRef;
        if (!entry.item.annotation && item.annotation) entry.item.annotation = item.annotation;
      }
    }
    return entry;
  }
  items.forEach((item, from) => {
    const first = posterLink(item.links);
    const annotation = !first && standalonePictures?.get(pictureSha(item));
    const cover = !first && !item.imageRef ? roots[0] : undefined;
    const entry = cover ?? add(annotation ? { ...item, annotation } : item, from, roots);
    for (const link of item.links ?? []) {
      const extraPoster = link.poster && link !== first && videoLinkKey(link) !== videoLinkKey(first);
      const target = extraPoster ? add({ links: [link] }, from, entry.after) : entry;
      const key = videoLinkKey(link), previous = target.links.get(key);
      if (!previous) target.links.set(key, link);
      else {
        const merged = mergeLink(undefined, link, previous);
        if (link.poster) merged.poster = true;
        target.links.set(key, merged);
      }
    }
  });
  const result: GalleryFold<Ref>[] = [];
  function emit(entry: Entry): void {
    if (entry.links.size) entry.item.links = [...entry.links.values()];
    result.push({ from: entry.from, item: entry.item });
    entry.after.forEach(emit);
  }
  roots.forEach(emit);
  return result;
}

export interface GalleryOverflow {
  readonly rowId: string;
  readonly kept: number;
  readonly dropped: number;
  readonly otherNames?: readonly string[];
  readonly links?: readonly { readonly kept: number; readonly dropped: number }[];
}

export type ReportGalleryOverflow = (overflow: GalleryOverflow) => void;

interface GalleryMigrationOptions {
  readonly limitMalformed?: boolean;
  readonly otherNames?: Set<string>;
  readonly onLinkOverflow?: (kept: number, dropped: number) => void;
}

export function migrateGallery(r: GalleryRow, images: ImageSource, { limitMalformed = true, otherNames, onLinkOverflow }: GalleryMigrationOptions = {}): number {
  const linkCeiling = limitMalformed ? GALLERY_LINK_CEILING : Infinity;
  const imageName = r.imageRef ? normalizePictureName(r.imageName) : "";
  if (imageName) r.imageName = imageName; else delete r.imageName;
  const links = readVideoLinks(r.imageLinks, true, linkCeiling, onLinkOverflow);
  if (links.length) r.imageLinks = links; else delete r.imageLinks;
  const ann = normalizeAnnotation(r.imageAnnotation, normalizeImageRef(r.imageRef), images);
  if (ann) r.imageAnnotation = ann; else delete r.imageAnnotation;
  const cover = r.imageRef || r.imageLinks ? rowCover(r) : null;
  const files: VideoLink[] = [];
  const items: GalleryItem[] = [];
  const stored = Array.isArray(r.moreImages) ? r.moreImages as unknown[] : [];
  const ceiling = GALLERY_ITEM_CEILING - Number(!!r.imageRef || !!r.imageLinks);
  const moreCeiling = limitMalformed && stored.length > ceiling && stored.some(item => !hasGalleryItemContent(item)) ? ceiling : Infinity;
  stored.forEach(function (x) {
    const it = normalizeGalleryItem(x, images, files, linkCeiling, onLinkOverflow);
    if (it) items.push(it);
  });
  const more = foldGalleryItems(cover ? [cover].concat(items) : items, otherNames).map(f => f.item);
  const head = cover ? more.shift() : undefined;
  if (head) {
    if (!r.imageRef && head.imageRef) r.imageRef = head.imageRef;
    if (!r.imageName && head.name) r.imageName = head.name;
    if (!r.imageAnnotation && head.annotation) r.imageAnnotation = head.annotation;
    if (head.links) r.imageLinks = head.links;
  }
  const dropped = Math.max(0, more.length - moreCeiling);
  if (dropped) more.length = moreCeiling;
  if (!r.imageRef && !r.imageLinks && more.length) {
    const first = more.shift() as GalleryItem;
    r.imageRef = first.imageRef || null;
    if (first.name) r.imageName = first.name;
    if (first.links) r.imageLinks = first.links;
    if (first.annotation) r.imageAnnotation = first.annotation;
  }
  if (files.length) r.imageLinks = withFiles(Array.isArray(r.imageLinks) ? r.imageLinks as VideoLink[] : [], files);
  if (more.length) r.moreImages = more; else delete r.moreImages;
  return dropped;
}

export function normalizeRowGallery(row: GalleryRow, images: ImageSource, options?: GalleryMigrationOptions): number {
  const legacyImage = safeImageSrc(row.visualImage);
  const interned = legacyImage ? images.fromDataUrl(legacyImage) : null;
  row.imageRef = interned || normalizeImageRef(row.imageRef) || null;
  delete row.visualImage;
  return migrateGallery(row, images, options);
}

export function rowSlots(row: unknown): Slot[] {
  const out: Slot[] = [];
  if (!row || typeof row !== "object") return out;
  const r = row as GalleryRow;
  const img = rowImage(r);
  const links = Array.isArray(r.imageLinks) ? r.imageLinks as VideoLink[] : [];
  if (img || links.length) {
    out.push({ ref: img ? img.ref : null, dataUrl: img ? img.dataUrl : null, links: links,
               name: img && typeof r.imageName === "string" ? r.imageName : "",
               annotation: img && img.ref ? readAnnotation(r.imageAnnotation) : null });
  }
  const files: VideoLink[] = [];
  (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (entry) {
    if (!entry || typeof entry !== "object") return;
    const it = entry as GalleryItemInput;
    const ref: ImageRef | null = normalizeImageRef(it.imageRef);
    const raw = Array.isArray(it.links) ? it.links as VideoLink[] : [];
    raw.forEach(function (l) { if (isAttachment(l)) files.push(l); });
    const itLinks = raw.some(isAttachment) ? raw.filter(function (l) { return !isAttachment(l); }) : raw;
    if (!ref && !itLinks.some(function (l) { return l && l.poster; })) return;
    out.push({ ref: ref, dataUrl: null, links: itLinks, name: ref && typeof it.name === "string" ? it.name : "",
               annotation: ref ? readAnnotation(it.annotation) : null });
  });
  if (!files.length) return out;
  const head = out[0];
  if (head) out[0] = Object.assign({}, head, { links: withFiles(head.links, files) });
  else out.push({ ref: null, dataUrl: null, links: withFiles([], files), name: "", annotation: null });
  return out;
}

export function readAnnotation(input: unknown): Annotation | null {
  if (!input || typeof input !== "object") return null;
  const a = input as AnnotationInput;
  const ref: ImageRef | null = normalizeImageRef(a.imageRef);
  return ref && Array.isArray(a.marks) && a.marks.length ? { imageRef: ref, marks: a.marks as unknown[] } : null;
}

function isVideoSlot(s: Slot<StoredImageRef>): boolean {
  return s.links.some(function (l) { return l.poster; });
}

function slotKey(s: Slot<StoredImageRef>): string {
  return galleryItemKey({ imageRef: s.ref, links: s.links });
}

export function gallerySize(row: unknown): number {
  return rowSlots(row).length;
}

export function morePictureRefs(row: unknown): ImageRef[] {
  return rowSlots(row).slice(1).map(function (s) { return s.ref; }).filter(Boolean) as ImageRef[];
}

export function foldGallerySlots(slots: readonly Slot[]): Slot[] {
  const items: GalleryItem[] = [];
  for (const slot of slots) {
    const item: GalleryItem = { links: slot.links, name: slot.name };
    if (slot.ref) item.imageRef = slot.ref;
    if (slot.annotation) item.annotation = slot.annotation;
    items.push(item);
  }
  return foldGalleryItems(items).map(({ item }) => ({ ref: item.imageRef ?? null, dataUrl: null, name: item.name ?? "",
    annotation: item.annotation ?? null, links: item.links ?? [] }));
}

export function rowVideoLinks(row: unknown): VideoLink[] {
  let out: VideoLink[] = [];
  rowSlots(row).forEach(function (s) { out = out.concat(s.links); });
  return out;
}

function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function dropSlot(slots: Slot<StoredImageRef>[], i: number): void {
  const gone = slots.splice(i, 1)[0];
  if (!gone || (!gone.ref && !isVideoSlot(gone))) return;
  const files = gone.links.filter(isAttachment);
  if (files.length) slots.push({ ref: null, links: files, name: "" });
}

export function setRowSlots(row: GalleryRow, input: readonly (Slot<StoredImageRef> | null | undefined)[]): void {
  delete row.visualImage;
  let files: VideoLink[] = [];
  const slots: Slot<StoredImageRef>[] = [];
  input.forEach(function (s, i) {
    if (!s) return;
    const links = s.links || [];
    files = withFiles(files, links.filter(isAttachment));
    const own = links.filter(function (l) { return !isAttachment(l); });
    if (s.ref || isVideoSlot(s) || (i === 0 && own.length)) slots.push(Object.assign({}, s, { links: own }));
  });
  const first = slots[0] || null;
  row.imageRef = first && first.ref ? copy(first.ref) : null;
  if (first && first.ref && first.name) row.imageName = first.name; else delete row.imageName;
  const head = withFiles(first ? first.links : [], files);
  if (head.length) row.imageLinks = copy(head); else delete row.imageLinks;
  if (first && first.ref && first.annotation) row.imageAnnotation = copy(first.annotation); else delete row.imageAnnotation;
  const more: GalleryItem<StoredImageRef>[] = [];
  slots.slice(1).forEach(function (s) {
    const it: GalleryItem<StoredImageRef> = {};
    if (s.ref) it.imageRef = copy(s.ref);
    if (s.ref && s.name) it.name = s.name;
    if (s.links.length) it.links = copy(s.links);
    if (s.ref && s.annotation) it.annotation = copy(s.annotation);
    more.push(it);
  });
  if (more.length) row.moreImages = more; else delete row.moreImages;
}

function slotsOf(row: GalleryRow): Slot[] {
  return rowSlots(row).map(function (s) {
    return { ref: s.ref, links: s.links.slice(), name: s.name, annotation: s.annotation };
  });
}

export function galleryLinkCount(slot: Pick<Slot, "links">): number {
  let count = 0;
  for (const link of slot.links) if (!isAttachment(link)) count++;
  return count;
}

export const GALLERY_JOIN_REFUSALS = Object.freeze({
  items: `These beats have too many pictures to join. A beat can hold ${MAX_MORE + 1}.`,
  links: `These beats have too many picture links to join. An item can hold ${MAX_LINKS} links.`
} as const);

export type GalleryJoinRefusal = typeof GALLERY_JOIN_REFUSALS[keyof typeof GALLERY_JOIN_REFUSALS];

export function galleryJoinRefusal(slots: readonly Slot[], overflow = 0): GalleryJoinRefusal | null {
  if (slots.length + overflow > MAX_MORE + 1) return GALLERY_JOIN_REFUSALS.items;
  if (slots.some(slot => galleryLinkCount(slot) > MAX_LINKS)) return GALLERY_JOIN_REFUSALS.links;
  return null;
}

export function galleryAtAddLimit(slots: readonly Pick<Slot, "links">[], startingItemCount = slots.length): boolean {
  return startingItemCount > MAX_MORE || slots.some(slot => galleryLinkCount(slot) >= MAX_LINKS);
}

export function galleryLimitNotice(beat: string, slots: readonly Slot[]): string {
  const maxItems = MAX_MORE + 1;
  const maxLinks = slots.reduce((most, slot) => Math.max(most, galleryLinkCount(slot)), 0);
  const notes: string[] = [];
  if (slots.length > maxItems) {
    notes.push("Beat " + beat + " holds " + slots.length + " items. A beat can hold " + maxItems +
      ". Remove " + (slots.length - maxItems) + " to add more.");
  }
  if (maxLinks > MAX_LINKS) {
    notes.push("An item in beat " + beat + " holds " + maxLinks + " links. An item can hold " + MAX_LINKS +
      ". Remove " + (maxLinks - MAX_LINKS) + " to add more.");
  }
  return notes.join(" ");
}

export function galleryFullText(beat: string, row?: GalleryRow): string {
  const slots = rowSlots(row);
  const why = slots.length <= MAX_MORE && slots.some(slot => galleryLinkCount(slot) >= MAX_LINKS)
    ? "An item can hold " + MAX_LINKS + " links." : galleryCapacityText();
  return "Beat " + beat + " is full. " + why;
}

export function galleryCapacityText(): string {
  return "A beat can hold " + (MAX_MORE + 1) + " pictures and videos.";
}

export function addGalleryPicture(row: GalleryRow, ref: StoredImageRef, name: unknown): number {
  const slots: Slot<StoredImageRef>[] = slotsOf(row);
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i] as Slot<StoredImageRef>;
    if (s.ref && !isVideoSlot(s) && s.ref.sha256 === ref.sha256) return i;
  }
  if (galleryAtAddLimit(slots)) return -1;
  let at;
  const clean = normalizePictureName(name);
  const head = slots[0] as Slot<StoredImageRef>;
  if (!slots.length) { slots.push({ ref: ref, links: [], name: clean }); at = 0; }
  else if (!head.ref && !isVideoSlot(head)) { head.ref = ref; head.name = clean; at = 0; }
  else { slots.push({ ref: ref, links: [], name: clean }); at = slots.length - 1; }
  setRowSlots(row, slots);
  return at;
}

export function addGalleryVideo(row: GalleryRow, link: unknown, poster?: ImageRef | null): number {
  const l = normalizeVideoLink(link);
  if (!l) return -1;
  l.poster = true;
  const key = videoLinkKey(l);
  const slots = slotsOf(row);
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i] as Slot;
    const had = s.links.find(x => x.poster && videoLinkKey(x) === key);
    if (!had) continue;
    if (l.location && locationKey(had) !== locationKey(l)) {
      const moved: VideoLink = Object.assign({}, had, { location: l.location });
      if (l.duration !== undefined) moved.duration = l.duration;
      s.links = s.links.map(function (x) { return x === had ? moved : x; });
      if (had.poster && poster && !galleryAtAddLimit(slots)) s.ref = poster;
      setRowSlots(row, slots);
    }
    return i;
  }
  if (galleryAtAddLimit(slots)) return -1;
  const slot: Slot = { ref: poster || null, links: [l], name: "" };
  const head = slots[0] as Slot;
  if (slots.length === 1 && !head.ref && !isVideoSlot(head)) {
    slot.links = head.links.filter(x => videoLinkKey(x) !== key).concat([l]);
    slots[0] = slot;
    setRowSlots(row, slots);
    return 0;
  }
  slots.push(slot);
  setRowSlots(row, slots);
  return slots.length - 1;
}

export function addGalleryFile(row: GalleryRow, link: unknown, startingItemCount?: number): number {
  const l = normalizeVideoLink(link);
  if (!l || l.href) return -1;
  delete l.poster;
  const key = videoLinkKey(l);
  const slots = slotsOf(row);
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i] as Slot;
    const had = s.links.filter(function (x) { return videoLinkKey(x) === key; })[0];
    if (!had) continue;
    if (l.location && locationKey(had) !== locationKey(l)) {
      const moved: VideoLink = Object.assign({}, had, { location: l.location });
      s.links = s.links.map(function (x) { return x === had ? moved : x; });
      setRowSlots(row, slots);
    }
    return i;
  }
  if (galleryAtAddLimit(slots, startingItemCount)) return -1;
  const head = slots[0];
  if (!head) slots.push({ ref: null, links: [l], name: "" });
  else head.links = head.links.concat([l]);
  setRowSlots(row, slots);
  return 0;
}

export function setVideoThumbnail(row: GalleryRow, key: string, ref: ImageRef | null | undefined): boolean {
  const slots = slotsOf(row);
  if (!ref || galleryAtAddLimit(slots)) return false;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i] as Slot;
    if (s.ref || !s.links.some(function (l) { return l.poster && videoLinkKey(l) === key; })) continue;
    s.ref = ref;
    setRowSlots(row, slots);
    return true;
  }
  return false;
}

export function replaceGalleryPicture(row: GalleryRow, i: number, ref: ImageRef, name: unknown): boolean {
  const slots = slotsOf(row);
  const slot = slots[i];
  if (!slot) return false;
  const key = galleryItemKey({ imageRef: ref, links: slot.links });
  if (slots.some(function (s, k) { return k !== i && slotKey(s) === key; })) {
    dropSlot(slots, i);
  } else {
    slot.ref = ref;
    slot.name = normalizePictureName(name);
    slot.annotation = null;
  }
  setRowSlots(row, slots);
  return true;
}

export function annotateGallerySlot(row: GalleryRow, i: number, flat: unknown, original: unknown, marks: unknown): boolean {
  const slots = slotsOf(row);
  const s = slots[i];
  const orig: ImageRef | null = normalizeImageRef(original);
  if (!s || !s.ref || isVideoSlot(s) || !orig) return false;
  const clean = normalizeMarks(marks);
  const ref: ImageRef | null = clean.length ? normalizeImageRef(flat) : orig;
  if (!ref || (clean.length && ref.sha256 === orig.sha256)) return false;
  if (slots.some(function (o, k) { return k !== i && slotKey(o) === ref.sha256; })) return false;
  s.ref = ref;
  s.annotation = clean.length ? { imageRef: orig, marks: clean } : null;
  setRowSlots(row, slots);
  return true;
}

export function moveGallerySlot(row: GalleryRow, from: number, to: number): boolean {
  const slots = slotsOf(row);
  if (!slots[from] || to < 0 || to >= slots.length || from === to) return false;
  const s = slots.splice(from, 1)[0] as Slot;
  slots.splice(to, 0, s);
  setRowSlots(row, slots);
  return true;
}

export function removeGallerySlot(row: GalleryRow, i: number): boolean {
  const slots = slotsOf(row);
  if (!slots[i]) return false;
  dropSlot(slots, i);
  setRowSlots(row, slots);
  return true;
}

export function removeGalleryLink(row: GalleryRow, i: number, key: string): boolean {
  const slots = slotsOf(row);
  const slot = slots[i];
  if (!slot) return false;
  const before = slot.links.length;
  const removedPoster = slot.links.some(link => link.poster && videoLinkKey(link) === key);
  slot.links = slot.links.filter(function (l) { return videoLinkKey(l) !== key; });
  if (slot.links.length === before) return false;
  if (!slot.ref && !slot.links.length) slots.splice(i, 1);
  setRowSlots(row, removedPoster ? foldGallerySlots(slots) : slots);
  return true;
}

function mergeSet<T>(base: readonly T[] | null | undefined, mine: readonly T[] | null | undefined, theirs: readonly T[] | null | undefined, key: (x: T) => string, both?: (b: T | undefined, m: T, t: T) => T): T[] {
  const b: Record<string, T> = {}, m: Record<string, T> = {}, t: Record<string, T> = {};
  (base || []).forEach(function (x) { b[key(x)] = x; });
  (mine || []).forEach(function (x) { m[key(x)] = x; });
  (theirs || []).forEach(function (x) { t[key(x)] = x; });
  const out: T[] = [];
  (theirs || []).forEach(function (x) {
    const k = key(x);
    const mk = m[k];
    if (!mk) { if (b[k]) return; out.push(copy(x)); return; }
    out.push(both ? both(b[k], mk, x) : copy(x));
  });
  (mine || []).forEach(function (x) {
    const k = key(x);
    if (t[k] || b[k]) return;
    out.push(copy(x));
  });
  return out;
}

export interface GallerySide {
  imageRef?: ImageRef | null | undefined;
  imageName?: string | undefined;
  imageAnnotation?: Annotation | null | undefined;
  imageLinks?: VideoLink[] | undefined;
  moreImages?: GalleryItem[] | undefined;
}

function mergeLink(b: VideoLink | undefined, m: VideoLink, t: VideoLink): VideoLink {
  const out = copy(t);
  if (!m.location) return out;
  // why: a copy beside the script travels with it, and a path works on one computer only (#1252)
  if (t.location && (m.location.kind === "bundled") !== (t.location.kind === "bundled")) {
    if (m.location.kind === "bundled") out.location = copy(m.location);
    return out;
  }
  // why: an older build drops a location when it saves, and nothing here removes one, so a missing one never wins
  if (!t.location || (locationKey(t) === locationKey(b) && locationKey(m) !== locationKey(b))) out.location = copy(m.location);
  return out;
}

function gallerySideItems(side: GallerySide): GalleryItem[] {
  const more = Array.isArray(side.moreImages) ? side.moreImages : [];
  return [rowCover(side), ...more.filter(item => !!item && typeof item === "object")];
}

function galleryDetailsEqual(base: GalleryItem, candidate: GalleryItem): boolean {
  return (base.name || "") === (candidate.name || "") &&
    JSON.stringify(base.annotation || null) === JSON.stringify(candidate.annotation || null) &&
    JSON.stringify(base.links || []) === JSON.stringify(candidate.links || []);
}

function galleryItemsUnchanged(base: GalleryItem, candidate: GalleryItem): boolean {
  return pictureSha(base) === pictureSha(candidate) &&
    base.imageRef?.width === candidate.imageRef?.width && base.imageRef?.height === candidate.imageRef?.height &&
    base.imageRef?.mime === candidate.imageRef?.mime && galleryDetailsEqual(base, candidate);
}

function thumbnailMatches(base: GalleryItem, candidate: GalleryItem): boolean {
  return !!candidate.imageRef && base.imageRef?.sha256 !== candidate.imageRef.sha256 && galleryDetailsEqual(base, candidate);
}

function thumbnailRemovals(base: GallerySide | null | undefined, side: GallerySide, other: GallerySide,
  key: (item: GalleryItem) => string): Map<string, Set<string>> {
  const removed = new Map<string, Set<string>>();
  const originals = base ? gallerySideItems(base) : [];
  const baseKeys = new Set(originals.map(key));
  const candidates = gallerySideItems(side).filter(function (it) {
    const at = originals.findIndex(function (bi) { return galleryItemsUnchanged(bi, it); });
    if (at < 0) return true;
    originals.splice(at, 1);
    return false;
  });
  const successors = candidates.filter(function (it) { return !baseKeys.has(key(it)); });
  const kept = new Set((other.imageLinks || []).map(videoLinkKey));
  (other.moreImages || []).forEach(function (it) { (it.links || []).forEach(function (l) { kept.add(videoLinkKey(l)); }); });
  successors.forEach(function (it) {
    if (!(side.moreImages || []).includes(it) || !it.imageRef || !(it.links || []).some(function (l) { return l.poster; })) return;
    const ancestors = originals.filter(function (bi) {
      return thumbnailMatches(bi, it);
    });
    const ancestor = ancestors[0];
    if (ancestors.length !== 1 || !ancestor) return;
    const originalKey = key(ancestor);
    if (candidates.some(function (item) { return key(item) === originalKey; })) return;
    // why: an existing item's link edit can also explain a new copy, so it still makes the match ambiguous
    if (candidates.filter(function (item) { return thumbnailMatches(ancestor, item); }).length !== 1) return;
    const keys = new Set((it.links || []).map(videoLinkKey).filter(function (k) { return !kept.has(k); }));
    if (keys.size) removed.set(key(it), keys);
  });
  return removed;
}

export function mergeGalleryThumbnailRemovals(b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): boolean {
  const key = galleryFieldMergeKey(b, m, t);
  return thumbnailRemovals(b, m, t, key).size > 0 || thumbnailRemovals(b, t, m, key).size > 0;
}

function galleryFieldMergeKey(base: GallerySide | null | undefined, mine: GallerySide, theirs: GallerySide): (it: GalleryItem) => string {
  const thumbnails = new Map<string, Set<string>>();
  const pictures = new Map<string, { posters: Set<string>; standalone: boolean; repeated: boolean; baseVideo: boolean }>();
  const repeatedPosters = new Set<string>();
  for (const side of [base, mine, theirs]) {
    if (!side) continue;
    const ids = new Set<string>(), refs = new Set<string>();
    for (const item of gallerySideItems(side)) {
      const id = galleryItemKey(item), sha = pictureSha(item);
      const video = !!posterLink(item.links);
      if (video) {
        if (ids.has(id)) repeatedPosters.add(id);
        ids.add(id);
        const variants = thumbnails.get(id) ?? new Set<string>();
        variants.add(sha);
        thumbnails.set(id, variants);
      }
      if (!sha) continue;
      const use = pictures.get(sha) ?? { posters: new Set<string>(), standalone: false, repeated: false, baseVideo: false };
      if (video) use.posters.add(id); else use.standalone = true;
      if (video && side === base) use.baseVideo = true;
      if (refs.has(sha)) use.repeated = true;
      refs.add(sha);
      pictures.set(sha, use);
    }
  }
  return item => {
    const id = galleryItemKey(item), sha = pictureSha(item);
    const use = pictures.get(sha);
    if (!use || !posterLink(item.links)) return id;
    // why: legacy snapshots can reassign a repeated poster onto another existing picture (#1278)
    if (base && !use.repeated && [...use.posters].some(poster => repeatedPosters.has(poster))) return sha;
    const separate = use.repeated || use.posters.size > 1 || (use.standalone && !use.baseVideo);
    // why: keep each changed thumbnail available to #1278 without attributing another video's links to it
    if ((thumbnails.get(id)?.size ?? 0) > 1) return separate ? "thumbnail:" + sha + ":" + id : sha;
    if (use.baseVideo && use.standalone && !separate) return sha;
    return id;
  };
}

export function mergeGalleryField(f: string, b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): VideoLink[] | GalleryItem[] | undefined {
  let list: VideoLink[] | GalleryItem[];
  if (f === "imageLinks") {
    list = mergeSet(b && b.imageLinks, m.imageLinks, t.imageLinks, videoLinkKey, mergeLink);
  } else {
    const itemKey = galleryFieldMergeKey(b, m, t);
    const items = mergeSet(b && b.moreImages, m.moreImages, t.moreImages, itemKey, function (bi, mi, ti) {
      const out = copy(ti);
      const links = mergeSet(bi && bi.links, mi.links, ti.links, videoLinkKey, mergeLink);
      if (links.length) out.links = links; else delete out.links;
      return out;
    });
    const mine = thumbnailRemovals(b, m, t, itemKey), theirs = thumbnailRemovals(b, t, m, itemKey);
    items.forEach(function (it) {
      const key = itemKey(it), removedMine = mine.get(key), removedTheirs = theirs.get(key);
      if (!removedMine && !removedTheirs) return;
      const links = (it.links || []).filter(function (l) { return !removedMine?.has(videoLinkKey(l)) && !removedTheirs?.has(videoLinkKey(l)); });
      if (links.length) it.links = links; else delete it.links;
    });
    list = items;
  }
  return list.length ? list : undefined;
}

export interface GalleryConflict {
  field: "pictureName" | "videoLocation";
  mine: string;
  theirs: string;
}

export function galleryConflictLabel(field: unknown): string {
  if (field === "pictureName") return "Picture name";
  if (field === "videoLocation") return "Video location";
  return "";
}

export interface MergedGallery extends GallerySide {
  imageRef: ImageRef | null;
  conflicts: GalleryConflict[];
}

function galleryLinks(item: GalleryItem): VideoLink[] {
  return Array.isArray(item.links) ? item.links.filter(link => !!link && typeof link === "object") : [];
}

function itemList(side: GallerySide | null | undefined): GalleryItem[] {
  return side ? gallerySideItems(side).map(item => withLinks({ ...item }, galleryLinks(item).filter(link => !isAttachment(link))))
    .filter(item => galleryItemKey(item) || item.links?.length) : [];
}

function withLinks(item: GalleryItem, links: VideoLink[]): GalleryItem {
  if (links.length) item.links = links; else delete item.links;
  return item;
}

function itemIdentity(item: GalleryItem | undefined): string {
  return item ? galleryItemKey(item) || "c:" : "";
}

function sideFiles(side: GallerySide | null | undefined): VideoLink[] {
  return side ? gallerySideItems(side).flatMap(item => galleryLinks(item).filter(isAttachment)) : [];
}

function locationText(location: VideoLocation): string {
  return location.kind === "bundled" ? location.name : location.path;
}

function mergeLocatedLink(conflicts: GalleryConflict[], b: VideoLink | undefined, m: VideoLink, t: VideoLink): VideoLink {
  const bk = locationKey(b), mk = locationKey(m), tk = locationKey(t);
  if (m.location && t.location && mk !== tk && mk !== bk && tk !== bk) {
    conflicts.push({ field: "videoLocation", mine: locationText(m.location), theirs: locationText(t.location) });
    return copy(t);
  }
  return mergeLink(b, m, t);
}

function mergeItem(b: GalleryItem | undefined, m: GalleryItem, t: GalleryItem, links: VideoLink[], conflicts: GalleryConflict[]): GalleryItem[] {
  const bs = pictureSha(b), ms = pictureSha(m), ts = pictureSha(t);
  const useMine = ms !== ts && ts === bs;
  const losingPicture = ms && ms !== ts && ms !== bs && ts !== bs;
  const picture = useMine ? m : t;
  const out = picture.imageRef ? pictureTile(picture) : {};
  const bn = b?.name || "", mn = m.name || "", tn = t.name || "";
  if (out.imageRef) {
    const name = tn === bn ? mn : tn;
    if (name) out.name = name; else delete out.name;
  }
  if (mn !== tn && mn !== bn && tn !== bn) {
    conflicts.push({ field: "pictureName", mine: mn, theirs: tn });
  }
  return losingPicture ? [withLinks(out, links), pictureTile(m)] : [withLinks(out, links)];
}

function insertGalleryItems(order: string[], source: string[], keys: ReadonlyMap<string, GalleryItem[]>): void {
  const placed = new Set(order);
  let predecessor = "";
  for (const id of source) {
    if (!keys.has(id)) continue;
    if (!placed.has(id)) {
      const anchor = predecessor ? order.indexOf(predecessor) + 1 : 0;
      order.splice(anchor, 0, id);
      placed.add(id);
    }
    predecessor = id;
  }
}

function galleryOrder(base: string[], mine: string[], theirs: string[], survivors: ReadonlyMap<string, GalleryItem[]>): string[] {
  const mineKeys = new Set(mine), theirKeys = new Set(theirs);
  const common = new Set(base.filter(id => mineKeys.has(id) && theirKeys.has(id)));
  const commonOrder = (ids: string[]) => ids.filter(id => common.has(id)).join("\n");
  const original = commonOrder(base);
  const useMine = commonOrder(mine) !== original && commonOrder(theirs) === original;
  const order = (useMine ? mine : theirs).filter(id => survivors.has(id));
  insertGalleryItems(order, useMine ? theirs : mine, survivors);
  const [b] = base, [m] = mine, [t] = theirs;
  const mCover = m && m !== "c:" && m !== b && survivors.has(m) ? m : null;
  const tCover = t && t !== "c:" && t !== b && survivors.has(t) ? t : null;
  const covers = tCover && mCover && tCover !== mCover ? [tCover, mCover] : [tCover || mCover].filter((id): id is string => !!id);
  return covers.concat(order.filter(id => !covers.includes(id)));
}

function storedGallery(items: GalleryItem[], files: VideoLink[], conflicts: GalleryConflict[]): MergedGallery {
  const [cover, ...more] = foldGalleryItems(items.filter(item => galleryItemKey(item) || item.links?.length)).map(entry => entry.item);
  const result: MergedGallery = { imageRef: cover?.imageRef ?? null, conflicts };
  if (cover?.name) result.imageName = cover.name;
  if (cover?.annotation) result.imageAnnotation = cover.annotation;
  const links = (cover?.links ?? []).concat(files);
  if (links.length) result.imageLinks = links;
  if (more.length) result.moreImages = more;
  return copy(result);
}

function coverReplacement(base: ReadonlyMap<string, GalleryItem>, side: ReadonlyMap<string, GalleryItem>, baseLinks: ReadonlySet<string>): string {
  if (!base.has("c:") || side.has("c:")) return "";
  const additions = [...side].filter(([id]) => !base.has(id));
  const inherited = additions.filter(([, item]) => item.links?.some(link => !link.poster && baseLinks.has(videoLinkKey(link))));
  if (inherited.length === 1) return inherited[0]?.[0] ?? "";
  const onlyAddition = additions[0]?.[0];
  const first = side.keys().next().value;
  return !inherited.length && additions.length === 1 && onlyAddition === first ? onlyAddition ?? "" : "";
}

function repeatedPoster(items: GalleryItem[]): boolean {
  const posters = items.filter(item => posterLink(item.links)).map(galleryItemKey);
  return new Set(posters).size !== posters.length;
}

export function mergeGallery(b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): MergedGallery {
  const base = itemList(b), mine = itemList(m), theirs = itemList(t);
  // why: an unfolded legacy snapshot can reassign a repeated poster onto a picture already in the base
  if ([base, mine, theirs].some(repeatedPoster)) {
    const imageLinks = mergeGalleryField("imageLinks", b, m, t) as VideoLink[] | undefined;
    const moreImages = mergeGalleryField("moreImages", b, m, t) as GalleryItem[] | undefined;
    const cover = rowCover(pictureSha(rowCover(t)) === pictureSha(b ? rowCover(b) : undefined) ? m : t);
    return storedGallery([withLinks(cover, imageLinks ?? []), ...(moreImages ?? [])], [], []);
  }
  const bm = new Map(base.map(item => [itemIdentity(item), item]));
  const mm = new Map(mine.map(item => [itemIdentity(item), item]));
  const tm = new Map(theirs.map(item => [itemIdentity(item), item]));
  const baseCover = bm.get("c:");
  const coverLinks = new Set(baseCover?.links?.map(videoLinkKey));
  const cm = coverReplacement(bm, mm, coverLinks), ct = coverReplacement(bm, tm, coverLinks);
  const conflicts: GalleryConflict[] = [];
  const mergeLinks = (bi: GalleryItem | undefined, mi: GalleryItem | undefined, ti: GalleryItem | undefined) =>
    mergeSet(bi?.links, mi?.links, ti?.links, videoLinkKey, (bl, ml, tl) => mergeLocatedLink(conflicts, bl, ml, tl));
  const survivors = new Map<string, GalleryItem[]>();
  const removedThumbnails = new Set<string>();
  for (const id of new Set([...tm.keys(), ...mm.keys()])) {
    if (id === "c:" && (cm || ct)) continue;
    const bi = bm.get(id), mi = mm.get(id), ti = tm.get(id);
    if (id === cm || id === ct) {
      const fromCover = (side: ReadonlyMap<string, GalleryItem>, replacement: string) =>
        side.get("c:") ?? { links: (side.get(replacement)?.links ?? []).filter(link => !link.poster && coverLinks.has(videoLinkKey(link))) };
      const links = mergeLinks(baseCover, mi ?? fromCover(mm, cm), ti ?? fromCover(tm, ct));
      const picked = mi ?? ti;
      const poster = posterLink(picked?.links);
      if (poster) {
        const at = links.findIndex(link => videoLinkKey(link) === videoLinkKey(poster));
        if (at >= 0) links[at] = { ...links[at], poster: true };
        else links.push(poster);
      }
      if (mi && ti) survivors.set(id, mergeItem(undefined, mi, ti, links, conflicts));
      else if (picked) survivors.set(id, [withLinks({ ...picked }, links)]);
    } else if (mi && ti) {
      survivors.set(id, mergeItem(bi, mi, ti, mergeLinks(bi, mi, ti), conflicts));
    } else {
      const item = mi ?? ti;
      if (!item) continue;
      if (!bi) survivors.set(id, [item]);
      else if (posterLink(item.links) && item.imageRef && thumbnailMatches(bi, item)) {
        survivors.set(id, [pictureTile(item)]);
        const sha = pictureSha(bi);
        // why: removing a poster can leave its old thumbnail as a plain picture in that copy (#1278)
        const oldPicture = (mi ? tm : mm).get(sha);
        if (oldPicture && !bm.has(sha) && !(mi ? mm : tm).has(sha) &&
            (oldPicture.name || "") === (bi.name || "") &&
            !oldPicture.links?.some(link => !bi.links?.some(old => videoLinkKey(old) === videoLinkKey(link)))) {
          removedThumbnails.add(sha);
        }
      }
      else if (posterLink(item.links) && item.imageRef && pictureSha(bi) !== pictureSha(item)) survivors.set(id, [item]);
    }
  }
  for (const sha of removedThumbnails) survivors.delete(sha);
  const order = galleryOrder([...bm.keys()], [...mm.keys()], [...tm.keys()], survivors);
  const items = order.flatMap(id => {
    const group = survivors.get(id) ?? [];
    const spare = group[1];
    return spare && survivors.has(pictureSha(spare)) ? group.slice(0, 1) : group;
  });
  const files = mergeSet(sideFiles(b), sideFiles(m), sideFiles(t), videoLinkKey, mergeLink);
  return storedGallery(items, files, conflicts);
}

export function galleryFieldKey(row: Readonly<Record<string, unknown>> | null | undefined, f: string): string | null {
  const v = row && row[f];
  if (!Array.isArray(v) || !v.length) return null;
  if (f === "imageLinks") return (v as VideoLink[]).map(function (l) { return videoLinkKey(l) + (l.poster ? "*" : "") + locationKey(l); }).join("\n");
  return (v as GalleryItem[]).filter(it => !!it && typeof it === "object").map(function (it) {
    const thumbnail = it.imageRef && posterLink(it.links) ? "|" + pictureSha(it) : "";
    return galleryItemKey(it) + thumbnail + "[" + galleryLinks(it).map(link => videoLinkKey(link) + locationKey(link)).join("\n") + "]";
  }).join("\n");
}

export function galleryContentKey(row: GallerySide | null | undefined): string {
  return JSON.stringify(gallerySideItems(row ?? {}).map(item => [
    pictureSha(item), item.name || "", item.annotation ?? null,
    galleryLinks(item).map(link => [videoLinkKey(link), !!link.poster, locationKey(link)])
  ]));
}

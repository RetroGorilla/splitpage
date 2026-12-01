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

const MAX_LINKS = 20;
export const MAX_MORE = 60;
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

export function normalizeVideoLinks(list: unknown): VideoLink[] {
  const out: VideoLink[] = [], seen: Record<string, boolean> = {};
  let poster = false;
  let capped = 0;
  (Array.isArray(list) ? list as unknown[] : []).forEach(function (x) {
    const l = normalizeVideoLink(x);
    if (!l || (!isAttachment(l) && capped >= MAX_LINKS)) return;
    const k = videoLinkKey(l);
    if (seen[k]) return;
    seen[k] = true;
    if (l.poster) { if (poster) delete l.poster; poster = true; }
    if (!isAttachment(l)) capped++;
    out.push(l);
  });
  return out;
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

function normalizeGalleryItem(input: unknown, images: ImageSource, files: VideoLink[]): GalleryItem | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const it = input as GalleryItemInput;
  const legacy = safeImageSrc(it.visualImage);
  const rec = legacy ? images.fromDataUrl(legacy) : null;
  const ref: ImageRef | null = rec || normalizeImageRef(it.imageRef);
  const all = normalizeVideoLinks(it.links);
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

interface KeyedItem {
  imageRef?: unknown;
  links?: unknown;
}

function posterLink(links: unknown): VideoLink | undefined {
  return (Array.isArray(links) ? links as (VideoLink | null | undefined)[] : []).filter(function (l) { return l && l.poster; })[0] || undefined;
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

function linkCount(links: readonly VideoLink[] | undefined): number {
  return (links || []).filter(function (l) { return !isAttachment(l); }).length;
}

// why: a repeat folds into an earlier item only when that item can hold all of it within the link limit; otherwise
// a repeated video's picture and the links the kept item lacks stay a tile of their own, and anything else stays whole
export function foldGalleryItems<Ref extends StoredImageRef>(items: readonly GalleryItem<Ref>[]): GalleryFold<Ref>[] {
  const out: GalleryFold<Ref>[] = [];
  const at = new Map<string, GalleryItem<Ref>[]>();
  const indexes = new WeakMap<GalleryItem<Ref>, { links: Record<string, VideoLink>; count: number }>();
  function index(it: GalleryItem<Ref>): { links: Record<string, VideoLink>; count: number } {
    const known = indexes.get(it);
    if (known) return known;
    const made = { links: Object.create(null) as Record<string, VideoLink>, count: linkCount(it.links) };
    (it.links || []).forEach(function (l) { made.links[videoLinkKey(l)] = l; });
    indexes.set(it, made);
    return made;
  }
  function place(from: number, item: GalleryItem<Ref>): void {
    const key = galleryItemKey(item), sha = pictureSha(item), mine = item.links || [];
    const same = key ? at.get(key) || [] : [];
    let first: GalleryItem<Ref> | null = null, into: GalleryItem<Ref> | null = null;
    for (let i = 0; i < same.length && !into; i++) {
      const k = same[i] as GalleryItem<Ref>, held = index(k);
      if (!mine.every(function (l) { const x = held.links[videoLinkKey(l)]; return !x || !x.location || !l.location || locationKey(x) === locationKey(l); })) continue;
      const fresh = mine.filter(function (l) { return !held.links[videoLinkKey(l)] && !isAttachment(l); }).length;
      // why: only the first item a repeat meets may take its picture, so one that stayed apart never gains one later
      const picture = !sha || pictureSha(k) === sha || (!first && !pictureSha(k));
      first = first || k;
      if (picture && held.count + fresh <= MAX_LINKS) into = k;
    }
    if (into) {
      const links = foldLinks(into.links || [], mine);
      if (links.length) into.links = links;
      indexes.delete(into);
      if (sha && !pictureSha(into)) into.imageRef = item.imageRef as Ref;
      if (!into.name && item.name) into.name = item.name;
      if (!into.annotation && item.annotation) into.annotation = item.annotation;
    } else if (first && sha && posterLink(mine)) {
      const held = index(first).links;
      first.links = foldLinks(first.links || [], mine.filter(function (l) { return !!held[videoLinkKey(l)]; }));
      indexes.delete(first);
      place(from, withLinks(pictureTile(item), mine.filter(function (l) { return !held[videoLinkKey(l)]; })));
    } else {
      if (key) at.set(key, (at.get(key) || []).concat([item]));
      out.push({ from: from, item: item });
    }
  }
  items.forEach(function (item, i) { place(i, copy(item)); });
  return out;
}

export interface GalleryOverflow {
  readonly rowId: string;
  readonly kept: number;
  readonly dropped: number;
}

export type ReportGalleryOverflow = (overflow: GalleryOverflow) => void;

export function migrateGallery(r: GalleryRow, images: ImageSource): number {
  const imageName = r.imageRef ? normalizePictureName(r.imageName) : "";
  if (imageName) r.imageName = imageName; else delete r.imageName;
  const links = normalizeVideoLinks(r.imageLinks);
  if (links.length) r.imageLinks = links; else delete r.imageLinks;
  const ann = normalizeAnnotation(r.imageAnnotation, normalizeImageRef(r.imageRef), images);
  if (ann) r.imageAnnotation = ann; else delete r.imageAnnotation;
  const cover = r.imageRef || r.imageLinks ? rowCover(r) : null;
  const files: VideoLink[] = [];
  const items: GalleryItem[] = [];
  (Array.isArray(r.moreImages) ? r.moreImages as unknown[] : []).forEach(function (x) {
    const it = normalizeGalleryItem(x, images, files);
    if (it) items.push(it);
  });
  const more = foldGalleryItems(cover ? [cover].concat(items) : items).map(function (f) { return f.item; });
  const head = cover ? more.shift() : undefined;
  if (head) {
    if (!r.imageRef && head.imageRef) r.imageRef = head.imageRef;
    if (!r.imageName && head.name) r.imageName = head.name;
    if (!r.imageAnnotation && head.annotation) r.imageAnnotation = head.annotation;
    if (head.links && JSON.stringify(head.links) !== JSON.stringify(r.imageLinks || [])) r.imageLinks = head.links;
  }
  const dropped = Math.max(0, more.length - MAX_MORE);
  more.length = Math.min(more.length, MAX_MORE);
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

export function normalizeRowGallery(row: GalleryRow, images: ImageSource): number {
  const legacyImage = safeImageSrc(row.visualImage);
  const interned = legacyImage ? images.fromDataUrl(legacyImage) : null;
  row.imageRef = interned || normalizeImageRef(row.imageRef) || null;
  delete row.visualImage;
  return migrateGallery(row, images);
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

export function galleryFullText(beat: string): string {
  return "Beat " + beat + " is full. " + galleryCapacityText();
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
  let at;
  const clean = normalizePictureName(name);
  const head = slots[0] as Slot<StoredImageRef>;
  if (!slots.length) { slots.push({ ref: ref, links: [], name: clean }); at = 0; }
  else if (!head.ref && !isVideoSlot(head)) { head.ref = ref; head.name = clean; at = 0; }
  else if (slots.length > MAX_MORE) return -1;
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
    const had = s.links.filter(function (x) { return videoLinkKey(x) === key; })[0];
    if (!had) continue;
    if (l.location && locationKey(had) !== locationKey(l)) {
      const moved: VideoLink = Object.assign({}, had, { location: l.location });
      if (l.duration !== undefined) moved.duration = l.duration;
      s.links = s.links.map(function (x) { return x === had ? moved : x; });
      if (had.poster && poster) s.ref = poster;
      setRowSlots(row, slots);
    }
    return i;
  }
  const slot: Slot = { ref: poster || null, links: [l], name: "" };
  const head = slots[0] as Slot;
  if (slots.length === 1 && !head.ref && !isVideoSlot(head)) {
    slot.links = head.links.concat([l]);
    slots[0] = slot;
    setRowSlots(row, slots);
    return 0;
  }
  if (slots.length > MAX_MORE) return -1;
  slots.push(slot);
  setRowSlots(row, slots);
  return slots.length - 1;
}

export function addGalleryFile(row: GalleryRow, link: unknown): number {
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
  const head = slots[0];
  if (!head) slots.push({ ref: null, links: [l], name: "" });
  else if (head.links.length >= MAX_LINKS) return -1;
  else head.links = head.links.concat([l]);
  setRowSlots(row, slots);
  return 0;
}

export function setVideoThumbnail(row: GalleryRow, key: string, ref: ImageRef | null | undefined): boolean {
  const slots = slotsOf(row);
  if (!ref) return false;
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
  slot.links = slot.links.filter(function (l) { return videoLinkKey(l) !== key; });
  if (slot.links.length === before) return false;
  if (!slot.ref && !slot.links.length) slots.splice(i, 1);
  setRowSlots(row, slots);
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

function takePicture(out: GalleryItem, from: GalleryItem): void {
  if (from.imageRef) out.imageRef = copy(from.imageRef); else delete out.imageRef;
  if (from.name) out.name = from.name; else delete out.name;
  if (from.annotation) out.annotation = copy(from.annotation); else delete out.annotation;
}

interface KeyedSlot {
  k: string;
  it: GalleryItem;
}

interface ItemMerge {
  conflict: boolean;
}

function mergeItem(bi: GalleryItem | undefined, mi: GalleryItem, ti: GalleryItem): GalleryItem[] {
  const out = copy(ti);
  const ms = pictureSha(mi), ts = pictureSha(ti), bs = pictureSha(bi);
  const after: GalleryItem[] = [];
  if (ms !== ts && !(bi && ms === bs)) {
    if ((bi && ts === bs) || !ts) takePicture(out, mi);
    // why: two copies gave one video different thumbnails; one stays its thumbnail, the other its own tile,
    // chosen the same way whichever copy is mine
    else if (ms) { if (ms < ts) takePicture(out, mi); after.push(pictureTile(ms < ts ? ti : mi)); }
  }
  withLinks(out, mergeSet(bi && bi.links, mi.links, ti.links, videoLinkKey, mergeLink));
  return withinLimit(out, ti.links, spareItem(out)).concat(after);
}

function spareItem(it: GalleryItem): GalleryItem | null {
  if (pictureSha(it)) return pictureTile(it);
  const poster = posterLink(it.links);
  return poster ? { links: [copy(poster)] } : null;
}

// why: a merge never puts more links on one item than it can hold; the links only the other copy has move to a spare
// item, which shows the same picture or holds the same video
function withinLimit(out: GalleryItem, own: readonly VideoLink[] | undefined, spare: GalleryItem | null): GalleryItem[] {
  const links = out.links || [];
  if (linkCount(links) <= MAX_LINKS || !spare) return [out];
  const keys = new Set((own || []).map(videoLinkKey));
  withLinks(out, links.filter(function (l) { return keys.has(videoLinkKey(l)); }));
  return [out, withLinks(spare, foldLinks(spare.links || [], links.filter(function (l) { return !keys.has(videoLinkKey(l)); })))];
}

function mergeKeyed(b: readonly KeyedSlot[], m: readonly KeyedSlot[], t: readonly KeyedSlot[],
  both: (b: KeyedSlot | undefined, m: KeyedSlot, t: KeyedSlot) => GalleryItem[], orphan: (b: KeyedSlot, s: KeyedSlot) => GalleryItem | null): GalleryItem[] {
  const index = function (list: readonly KeyedSlot[]): Map<string, KeyedSlot> {
    const out = new Map<string, KeyedSlot>();
    list.forEach(function (x) { if (!out.has(x.k)) out.set(x.k, x); });
    return out;
  };
  const bm = index(b), mm = index(m), tm = index(t);
  const out: GalleryItem[] = [];
  function lone(x: KeyedSlot): void {
    const bx = bm.get(x.k);
    const kept = bx ? orphan(bx, x) : copy(x.it);
    if (kept) out.push(kept);
  }
  t.forEach(function (x) {
    const mx = mm.get(x.k);
    if (tm.get(x.k) !== x) out.push(copy(x.it));
    else if (mx) out.push(...both(bm.get(x.k), mx, x)); else lone(x);
  });
  m.forEach(function (x) {
    if (mm.get(x.k) !== x) out.push(copy(x.it));
    else if (!tm.has(x.k)) lone(x);
  });
  return out;
}

function sideFiles(side: GallerySide | null | undefined): VideoLink[] {
  let out = side ? side.imageLinks || [] : [];
  ((side && side.moreImages) || []).forEach(function (it) { out = out.concat(it.links || []); });
  return out.filter(isAttachment);
}

export interface MergedGallery {
  imageRef: ImageRef | null;
  imageName?: string;
  imageAnnotation?: Annotation;
  imageLinks?: VideoLink[];
  moreImages?: GalleryItem[];
  conflict: boolean;
}

function withLinks<Ref extends StoredImageRef>(out: GalleryItem<Ref>, links: VideoLink[]): GalleryItem<Ref> {
  if (links.length) out.links = links; else delete out.links;
  return out;
}

function identityItem(it: GalleryItem): GalleryItem | null {
  const poster = posterLink(it.links);
  if (!pictureSha(it) && !poster) return null;
  const out = pictureSha(it) ? pictureTile(it) : {};
  if (poster) out.links = [copy(poster)];
  return out;
}

// why: a copy that put a new item first in place of the old one replaced it, and the links both put there merge as
// a set; when both copies put a different item first, each item keeps its own links
function mergeCover(bc: GalleryItem | undefined, mc: GalleryItem, tc: GalleryItem, state: ItemMerge): GalleryItem[] {
  const ownB = bc ? galleryItemKey(bc) : null, ownM = galleryItemKey(mc), ownT = galleryItemKey(tc);
  if (ownM === ownT) return mergeItem(bc, mc, tc);
  const links = mergeSet(bc && bc.links, mc.links, tc.links, videoLinkKey, mergeLink);
  const out = copy(tc);
  const keptT = ownT === ownB || (ownM !== ownB && !ownT && !!posterLink(mc.links));
  const keptM = !keptT && (ownM === ownB || (!ownM && !!posterLink(tc.links)));
  if (keptM || keptT) {
    const changer = keptT ? mc : tc, keeper = keptT ? tc : mc;
    takePicture(out, changer);
    withLinks(out, links);
    const ks = pictureSha(keeper);
    const tile = ks && ks !== pictureSha(bc) && ks !== pictureSha(changer) ? pictureTile(keeper) : null;
    const parts = withinLimit(out, changer.links, tile || spareItem(out));
    return tile && parts.length === 1 ? parts.concat([tile]) : parts;
  }
  const mine = posterLink(mc.links);
  if (!mine && !posterLink(tc.links)) {
    state.conflict = true;
    return withinLimit(withLinks(out, links), tc.links, identityItem(mc));
  }
  const moved = identityItem(mc);
  const theirs = new Set((tc.links || []).map(videoLinkKey));
  const own = function (l: VideoLink): boolean { return !moved || (theirs.has(videoLinkKey(l)) && (!mine || videoLinkKey(l) !== videoLinkKey(mine))); };
  withLinks(out, links.filter(own));
  if (!moved) return [out];
  return [out, withLinks(moved, foldLinks(moved.links || [], links.filter(function (l) { return !own(l); })))];
}

// why: the first item merges with the rest by identity, so moving a video to or from the cover keeps its edits;
// a cover replaced in place, or one made on an empty beat, still merges as the same first item
export function mergeGallery(b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): MergedGallery {
  const bc = b ? rowCover(b) : undefined, mc = rowCover(m), tc = rowCover(t);
  const kb = bc ? galleryItemKey(bc) : "";
  const bKeys = new Set((bc ? [bc] : []).concat((b && b.moreImages) || []).map(galleryItemKey));
  function keyed(cover: GalleryItem, more: readonly GalleryItem[]): KeyedSlot[] {
    const own = galleryItemKey(cover);
    const replaces = own !== kb && !bKeys.has(own) && !more.some(function (it) { return galleryItemKey(it) === kb; });
    return [{ k: replaces ? kb : own, it: cover }].concat(more.map(function (it) { return { k: galleryItemKey(it), it: it }; }));
  }
  const bk = bc ? keyed(bc, (b && b.moreImages) || []) : [], mk = keyed(mc, m.moreImages || []), tk = keyed(tc, t.moreImages || []);
  const repeated = new Set<string>();
  [bk, mk, tk].forEach(function (list) {
    const seen = new Set<string>();
    list.forEach(function (x) { if (seen.has(x.k)) repeated.add(x.k); seen.add(x.k); });
  });
  // why: one video kept at two places is two items, told apart by place
  [bk, mk, tk].forEach(function (list) {
    list.forEach(function (x) { if (repeated.has(x.k) && galleryItemKey(x.it) === x.k) x.k += locationKey(posterLink(x.it.links)); });
  });
  const state: ItemMerge = { conflict: false };
  const strays: VideoLink[] = [];
  // why: one copy removed this item and the other changed it; the removal takes only what the base held, so new links
  // stay on the item's picture, or with its video when it has no picture
  const items = mergeKeyed(bk, mk, tk, function (bx, mx, tx) {
    return mx.it === mc && tx.it === tc ? mergeCover(bx && bx.it, mc, tc, state) : mergeItem(bx && bx.it, mx.it, tx.it);
  }, function (bx, sx) {
    const had = new Set((bx.it.links || []).map(videoLinkKey));
    const added = (sx.it.links || []).filter(function (l) { return !l.poster && !isAttachment(l) && !had.has(videoLinkKey(l)); });
    const sha = pictureSha(sx.it);
    const own = sx.k === kb && (sx.it === mc || sx.it === tc) && galleryItemKey(sx.it) !== sx.k ? identityItem(sx.it) :
      sha ? (sha !== pictureSha(bx.it) || added.length ? pictureTile(sx.it) : null) : added.length ? identityItem(sx.it) : null;
    if (own) return withLinks(own, foldLinks(own.links || [], added));
    strays.push(...added);
    return null;
  });
  const files = mergeSet(sideFiles(b), sideFiles(m), sideFiles(t), videoLinkKey, mergeLink);
  const first = items[0];
  const coverless = !!first && !pictureSha(first) && !(first.links && first.links.length);
  const kept = items.map(function (it, i) {
    return i && it.links ? withLinks(it, it.links.filter(function (l) { return !isAttachment(l); })) : it;
  }).filter(function (it, i) { return pictureSha(it) || posterLink(it.links) || (!i && it.links && it.links.length); });
  const folded = foldGalleryItems(kept).map(function (f) { return f.item; });
  if (coverless) folded.unshift({});
  const cover = folded[0];
  const fileKeys = new Map(files.map(function (l) { return [videoLinkKey(l), l] as const; }));
  const head = foldLinks((cover && cover.links ? cover.links : []).filter(function (l) { return !isAttachment(l) || fileKeys.has(videoLinkKey(l)); })
    .map(function (l) { return isAttachment(l) ? fileKeys.get(videoLinkKey(l)) as VideoLink : l; }), strays);
  const out: MergedGallery = { imageRef: cover && cover.imageRef ? cover.imageRef : null, conflict: state.conflict };
  if (cover && cover.imageRef && cover.name) out.imageName = cover.name;
  if (cover && cover.imageRef && cover.annotation) out.imageAnnotation = cover.annotation;
  const imageLinks = withFiles(head, files);
  if (imageLinks.length) out.imageLinks = imageLinks;
  if (folded.length > 1) out.moreImages = folded.slice(1);
  return out;
}

function foldLinks(kept: readonly VideoLink[], extra: readonly VideoLink[]): VideoLink[] {
  const out = kept.slice();
  extra.forEach(function (l) {
    const at = out.findIndex(function (k) { return videoLinkKey(k) === videoLinkKey(l); });
    if (at < 0) { out.push(copy(l)); return; }
    const k = out[at] as VideoLink;
    if (!k.location && l.location) out[at] = Object.assign({}, k, { location: copy(l.location) });
  });
  return out;
}

export function mergeGalleryThumbnailEdits(b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): boolean {
  if (!b) return false;
  const mine = new Map((m.moreImages || []).map(function (it) { return [galleryItemKey(it), it] as const; }));
  const theirs = new Map((t.moreImages || []).map(function (it) { return [galleryItemKey(it), it] as const; }));
  return (b.moreImages || []).some(function (bi) {
    if (!posterLink(bi.links)) return false;
    const key = galleryItemKey(bi), mi = mine.get(key), ti = theirs.get(key);
    const thumbnail = function (it: GalleryItem | undefined): boolean { return !!it && pictureSha(it) !== pictureSha(bi); };
    const links = function (it: GalleryItem | undefined): boolean { return !it || JSON.stringify(it.links || []) !== JSON.stringify(bi.links || []); };
    return (thumbnail(mi) && links(ti)) || (thumbnail(ti) && links(mi));
  });
}

export function mergeGalleryField(f: string, b: GallerySide | null | undefined, m: GallerySide, t: GallerySide): VideoLink[] | GalleryItem[] | undefined {
  const merged = mergeGallery(b, m, t);
  return f === "imageLinks" ? merged.imageLinks : merged.moreImages;
}

export function galleryFieldKey(row: Readonly<Record<string, unknown>> | null | undefined, f: string): string | null {
  const v = row && row[f];
  if (!Array.isArray(v) || !v.length) return null;
  if (f === "imageLinks") return (v as VideoLink[]).map(function (l) { return videoLinkKey(l) + (l.poster ? "*" : "") + locationKey(l); }).join("\n");
  return (v as GalleryItem[]).map(function (it) {
    const key = galleryItemKey(it), sha = pictureSha(it);
    return key + (sha && sha !== key ? "|" + sha : "") + "[" + (Array.isArray(it.links) ? it.links.map(function (l) { return videoLinkKey(l) + locationKey(l); }).join("\n") : "") + "]";
  }).join("\n");
}

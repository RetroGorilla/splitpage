import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { normalizeMarks } from "./gallery.ts";
import type { Mark } from "./gallery.ts";
import { PERSON_NAME_MAX, personKey } from "./person-colors.ts";
import type { ImageRef } from "./ports.ts";
import { cappedLongText, cappedName, cappedText, cleanId, settledNames, typedText } from "./text-policy.ts";

export interface PackagingLayer {
  by: string;
  rev: number;
  marks: Mark[];
}

export interface PackagingThumbnail {
  id: string;
  imageRef: ImageRef;
  name: string;
  note: string;
  favourite?: true;
  layers: Record<string, PackagingLayer>;
  cleared?: Record<string, number>;
}

export interface PackagingTitle {
  id: string;
  text: string;
}

export interface PackagingPair {
  id: string;
  thumb: string;
  title: string;
  ready?: true;
}

export interface Packaging {
  thumbnails: PackagingThumbnail[];
  titles: PackagingTitle[];
  pairs: PackagingPair[];
}

export const MAX_THUMBNAILS = 10;
export const STORED_THUMBNAILS_MAX = 100;
export const TITLE_MAX = 100;
export const THUMBNAIL_NAME_MAX = 200;
export const THUMBNAIL_NOTE_MAX = 2000;
export const LAYER_REV_MAX = Number.MAX_SAFE_INTEGER;

type Bag = Record<string, unknown>;
type Keyed = { id: string };

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isObject(v: unknown): v is Bag {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function listOf(v: unknown): Bag[] {
  return Array.isArray(v) ? (v as unknown[]).filter(isObject) : [];
}

function whole(v: unknown): number | null {
  return typeof v === "number" && isFinite(v) ? Math.max(0, Math.floor(v)) : null;
}

export function layerKey(person: unknown): string {
  const key = personKey(person);
  return key && !RESERVED_KEYS.has(key) ? key : "";
}

export function thumbnailNote(v: unknown): string {
  return cappedLongText(typedText(v), THUMBNAIL_NOTE_MAX);
}

function thumbnailName(v: unknown): string {
  if (typeof v !== "string") return "";
  return settledNames([typedText(v).replace(/[\u0000-\u001F]+/g, " ")], THUMBNAIL_NAME_MAX, String)[0] as string;
}

export function titleText(v: unknown): string {
  return cappedText(textOfTitle(v), TITLE_MAX);
}

function textOfTitle(v: unknown): string {
  return typedText(v).replace(/[\r\n\t]+/g, " ");
}

export function layerName(v: unknown): string {
  return cappedName(textOfTitle(v), PERSON_NAME_MAX);
}

function normalizeLayers(v: unknown): Record<string, PackagingLayer> {
  const out: Record<string, PackagingLayer> = {};
  if (!isObject(v)) return out;
  Object.keys(v).forEach(function (raw) {
    const key = layerKey(raw), layer = v[raw];
    if (!key || !isObject(layer) || Object.prototype.hasOwnProperty.call(out, key)) return;
    const marks = normalizeMarks(layer.marks);
    if (!marks.length) return;
    out[key] = { by: layerName(layer.by) || key, rev: whole(layer.rev) ?? 0, marks: marks };
  });
  return out;
}

function normalizeCleared(v: unknown): Record<string, number> | undefined {
  if (!isObject(v)) return undefined;
  const out: Record<string, number> = {};
  let any = false;
  Object.keys(v).forEach(function (raw) {
    const key = layerKey(raw), rev = whole(v[raw]);
    if (!key || rev === null || Object.prototype.hasOwnProperty.call(out, key)) return;
    out[key] = rev;
    any = true;
  });
  return any ? out : undefined;
}

function normalizeThumbnail(t: Bag): PackagingThumbnail | null {
  const id = cleanId(t.id);
  const ref = normalizeImageRef(t.imageRef);
  if (!id || !ref) return null;
  const out: PackagingThumbnail = { id: id, imageRef: ref, name: thumbnailName(t.name), note: thumbnailNote(t.note), layers: {} };
  if (t.favourite === true) out.favourite = true;
  out.layers = normalizeLayers(t.layers);
  const cleared = normalizeCleared(t.cleared);
  if (cleared) out.cleared = cleared;
  rebaseUnsafeRevs(out);
  return out;
}

function rebaseUnsafeRevs(t: PackagingThumbnail): void {
  keysOfLayersAndCleared(t).forEach(function (key) {
    const layer = Object.prototype.hasOwnProperty.call(t.layers, key) ? t.layers[key] : undefined;
    const cleared = t.cleared && Object.prototype.hasOwnProperty.call(t.cleared, key) ? t.cleared[key] : undefined;
    if ((layer ? layer.rev : 0) <= LAYER_REV_MAX && (cleared ?? 0) <= LAYER_REV_MAX) return;
    const shown = layerShown(t, key);
    if (layer) layer.rev = 1;
    if (t.cleared && cleared !== undefined) t.cleared[key] = layer && !shown ? 1 : 0;
  });
}

function keysOfLayersAndCleared(t: PackagingThumbnail): string[] {
  return Array.from(new Set(Object.keys(t.layers).concat(Object.keys(t.cleared || {}))));
}

function uniqueById<T extends { id: string }>(items: readonly (T | null)[]): T[] {
  const seen = new Set<string>();
  return items.filter(function (item): item is T {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function normalizePackaging(v: unknown): Packaging | undefined {
  if (!isObject(v)) return undefined;
  // why: MAX_THUMBNAILS limits adding only; a merge can go past it and must never drop someone's thumbnail.
  const thumbnails = uniqueById(listOf(v.thumbnails).map(normalizeThumbnail)).slice(0, STORED_THUMBNAILS_MAX);
  const titles = uniqueById(listOf(v.titles).map(function (t): PackagingTitle | null {
    const id = cleanId(t.id), text = titleText(t.text);
    return id && text ? { id: id, text: text } : null;
  }));
  const thumbIds = new Set(thumbnails.map(function (t) { return t.id; }));
  const titleIds = new Set(titles.map(function (t) { return t.id; }));
  const pairKeys = new Map<string, PackagingPair>();
  const pairs = uniqueById(listOf(v.pairs).map(function (p): PackagingPair | null {
    const id = cleanId(p.id), thumb = cleanId(p.thumb), title = cleanId(p.title);
    if (!id || !thumbIds.has(thumb) || !titleIds.has(title)) return null;
    const pair: PackagingPair = { id: id, thumb: thumb, title: title };
    if (p.ready === true) pair.ready = true;
    return pair;
  })).filter(function (p) {
    const key = p.thumb + "\u0000" + p.title, kept = pairKeys.get(key);
    if (!kept) { pairKeys.set(key, p); return true; }
    // why: two copies of one pair show as one, so a ready mark on the hidden copy must not be lost
    if (p.ready) kept.ready = true;
    return false;
  });
  if (!thumbnails.length && !titles.length && !pairs.length) return undefined;
  return { thumbnails: thumbnails, titles: titles, pairs: pairs };
}

export function layerShown(thumbnail: Pick<PackagingThumbnail, "layers" | "cleared"> | null | undefined, person: string): boolean {
  if (!thumbnail) return false;
  const key = layerKey(person);
  const layer = key && Object.prototype.hasOwnProperty.call(thumbnail.layers, key) ? thumbnail.layers[key] : undefined;
  if (!layer) return false;
  const cleared = thumbnail.cleared && Object.prototype.hasOwnProperty.call(thumbnail.cleared, key) ? thumbnail.cleared[key] : undefined;
  return cleared === undefined || layer.rev > cleared;
}

function emptyPackaging(): Packaging {
  return { thumbnails: [], titles: [], pairs: [] };
}

function copyOf(p: Packaging | null | undefined): Packaging {
  return p ? JSON.parse(JSON.stringify(p)) as Packaging : emptyPackaging();
}

export type PackagingEdit = (p: Packaging) => boolean;

export function editPackaging(current: unknown, edit: PackagingEdit): { readonly value: Packaging | undefined } | null {
  const before = normalizePackaging(current);
  const draft = copyOf(before);
  if (!edit(draft)) return null;
  const after = normalizePackaging(draft);
  return JSON.stringify(after) === JSON.stringify(before) ? null : { value: after };
}

function thumbnailIn(p: Packaging, id: string): PackagingThumbnail | undefined {
  return p.thumbnails.find(function (t) { return t.id === id; });
}

function titleIn(p: Packaging, id: string): PackagingTitle | undefined {
  return p.titles.find(function (t) { return t.id === id; });
}

function moved(list: Keyed[], id: string, to: number): boolean {
  const from = list.findIndex(function (x) { return x.id === id; });
  if (from < 0 || !Number.isInteger(to) || to < 0 || to >= list.length || from === to) return false;
  list.splice(to, 0, list.splice(from, 1)[0] as Keyed);
  return true;
}

export interface NewThumbnail {
  readonly imageRef: unknown;
  readonly name?: unknown;
}

export function addThumbnail(id: string, input: NewThumbnail): PackagingEdit {
  return function (p) {
    const ref = normalizeImageRef(input.imageRef);
    if (!ref || p.thumbnails.length >= MAX_THUMBNAILS || thumbnailIn(p, id)) return false;
    p.thumbnails.push({ id: id, imageRef: ref, name: thumbnailName(input.name), note: "", layers: {} });
    return true;
  };
}

export function removeThumbnail(id: string): PackagingEdit {
  return function (p) {
    const before = p.thumbnails.length;
    p.thumbnails = p.thumbnails.filter(function (t) { return t.id !== id; });
    return p.thumbnails.length !== before;
  };
}

export function moveThumbnail(id: string, to: number): PackagingEdit {
  return function (p) { return moved(p.thumbnails, id, to); };
}

export function renameThumbnail(id: string, name: unknown): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id);
    if (!t) return false;
    t.name = thumbnailName(name);
    return true;
  };
}

export function setThumbnailNote(id: string, note: unknown): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id);
    if (!t) return false;
    t.note = thumbnailNote(note);
    return true;
  };
}

export function setFavourite(id: string, on: boolean): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id);
    if (!t) return false;
    if (on) t.favourite = true;
    else delete t.favourite;
    return true;
  };
}

export function setLayerMarks(id: string, person: string, marks: unknown): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id), key = layerKey(person);
    if (!t || !key) return false;
    const clean = normalizeMarks(marks);
    const had = Object.prototype.hasOwnProperty.call(t.layers, key) ? t.layers[key] : undefined;
    if (!clean.length) {
      if (!had) return false;
      Reflect.deleteProperty(t.layers, key);
      return true;
    }
    const by = layerName(person) || key;
    if (had && JSON.stringify(had.marks) === JSON.stringify(clean)) return false;
    const cleared = t.cleared && Object.prototype.hasOwnProperty.call(t.cleared, key) ? t.cleared[key] ?? 0 : 0;
    t.layers[key] = { by: by, rev: Math.max(had ? had.rev : 0, cleared) + 1, marks: clean };
    return true;
  };
}

export function clearLayer(id: string, person: string): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id), key = layerKey(person);
    if (!t || !layerShown(t, key)) return false;
    t.cleared = Object.assign({}, t.cleared, { [key]: (t.layers[key] as PackagingLayer).rev });
    return true;
  };
}

export function unclearLayer(id: string, person: string): PackagingEdit {
  return function (p) {
    const t = thumbnailIn(p, id), key = layerKey(person);
    if (!t || !key || !t.cleared || !Object.prototype.hasOwnProperty.call(t.cleared, key)) return false;
    Reflect.deleteProperty(t.cleared, key);
    if (!Object.keys(t.cleared).length) delete t.cleared;
    return true;
  };
}

export function addTitle(id: string, text: unknown): PackagingEdit {
  return function (p) {
    const clean = titleText(text);
    if (!clean || titleIn(p, id)) return false;
    p.titles.push({ id: id, text: clean });
    return true;
  };
}

export function editTitle(id: string, text: unknown): PackagingEdit {
  return function (p) {
    const t = titleIn(p, id), clean = titleText(text);
    if (!t || !clean) return false;
    t.text = clean;
    return true;
  };
}

export function removeTitle(id: string): PackagingEdit {
  return function (p) {
    const before = p.titles.length;
    p.titles = p.titles.filter(function (t) { return t.id !== id; });
    return p.titles.length !== before;
  };
}

export function moveTitle(id: string, to: number): PackagingEdit {
  return function (p) { return moved(p.titles, id, to); };
}

export function addPair(id: string, thumb: string, title: string): PackagingEdit {
  return function (p) {
    if (!thumbnailIn(p, thumb) || !titleIn(p, title)) return false;
    if (p.pairs.some(function (x) { return x.id === id || (x.thumb === thumb && x.title === title); })) return false;
    p.pairs.push({ id: id, thumb: thumb, title: title });
    return true;
  };
}

export function setPairReady(id: string, on: boolean): PackagingEdit {
  return function (p) {
    const pair = p.pairs.find(function (x) { return x.id === id; });
    if (!pair) return false;
    if (on) pair.ready = true;
    else delete pair.ready;
    return true;
  };
}

export function removePair(id: string): PackagingEdit {
  return function (p) {
    const before = p.pairs.length;
    p.pairs = p.pairs.filter(function (x) { return x.id !== id; });
    return p.pairs.length !== before;
  };
}

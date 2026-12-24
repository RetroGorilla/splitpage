import { THUMBNAIL_NOTE_MAX } from "../../core/document/packaging.ts";
import type { Packaging, PackagingThumbnail } from "../../core/document/packaging.ts";
import { keepTypedFrom, sameSpot, sameWords, touched, typedFrom } from "../common/open-boxes.ts";
import type { TextBox } from "../common/open-boxes.ts";
import type { PackagingPorts } from "./ports.ts";

export type PackagingDrag = { readonly kind: "thumb" | "title"; readonly id: string };

export interface PackagingContext {
  readonly ports: PackagingPorts;
  readonly document: Document;
  readonly packaging: () => Packaging | undefined;
  readonly selected: () => { readonly thumb: string | null; readonly title: string | null };
  readonly select: (choice: { readonly thumb?: string | null; readonly title?: string | null }) => void;
  readonly refresh: () => void;
  readonly openMarkup: (id: string) => void;
  readonly addFiles: (files: readonly File[]) => void;
  readonly drag: () => PackagingDrag | null;
  readonly setDrag: (drag: PackagingDrag | null) => void;
}

export function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function icon(document: Document, id: string, className = "pk-icon"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#" + id);
  svg.append(use);
  return svg;
}

export function iconButton(document: Document, act: string, iconId: string, label: string, className = "pk-icon-btn"): HTMLButtonElement {
  const button = element(document, "button", className);
  button.type = "button";
  button.dataset.act = act;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(document, iconId));
  return button;
}

const paragraphs = (text: string): string => "\n\n" + text.replace(/\r\n?/g, "\n").trim() + "\n\n";
const holds = (note: string, part: string): boolean => paragraphs(note).includes(paragraphs(part));
const joined = new WeakMap<TextBox, string>();

export function forgetNote(box: TextBox): void {
  joined.delete(box);
}

export function unwrittenNote(box: TextBox): boolean {
  return joined.has(box) && touched(box);
}

export interface NoteToSave {
  readonly text: string;
  readonly wrote: () => void;
}

// why: a co-writer can save a note while words are being typed into this box, and neither may replace the other.
// null means the two do not fit in one note, and nothing is written until the box is shortened
export function noteToSave(box: HTMLTextAreaElement, stored: string, notices: PackagingPorts["notices"]): NoteToSave | null {
  const mine = box.value;
  if (stored.trim() && !sameWords(stored, typedFrom(box)) && !holds(mine, stored)) {
    const start = box.selectionStart, end = box.selectionEnd;
    box.value = mine.trim() ? mine.trimEnd() + "\n\n" + stored : stored;
    box.setSelectionRange(start, end);
    if (mine.trim()) joined.set(box, stored);
  }
  box.defaultValue = stored;
  keepTypedFrom(box, stored);
  const text = box.value, theirs = joined.get(box);
  if (Array.from(text).length > THUMBNAIL_NOTE_MAX) {
    notices.show("A co-writer’s note and yours are too long together. Shorten the note in the box to save it.", "warn");
    return null;
  }
  const kept = theirs !== undefined && holds(text, theirs) && !sameWords(text, theirs);
  return { text, wrote: () => {
    joined.delete(box);
    if (kept) notices.show("A co-writer changed this note while you were typing, so both notes were kept.", "warn");
  } };
}

export function writeTileField(field: TextBox, thumb: PackagingThumbnail, ports: Pick<PackagingPorts, "writers" | "notices">): void {
  const named = field.matches(".pk-tile-name"), { renameThumbnail, setThumbnailNote } = ports.writers;
  const note = named ? null : noteToSave(field as HTMLTextAreaElement, thumb.note, ports.notices);
  if (!named && !note) return;
  const value = note ? note.text : field.value;
  if (value !== (named ? thumb.name : thumb.note) && !(named ? renameThumbnail : setThumbnailNote)(thumb.id, value)) return;
  field.defaultValue = value;
  note?.wrote();
}

export function letterFor(index: number): string {
  let n = index + 1, out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function pairLabel(packaging: Packaging, thumb: string, title: string): string {
  const t = packaging.thumbnails.findIndex(function (item) { return item.id === thumb; });
  const n = packaging.titles.findIndex(function (item) { return item.id === title; });
  return t < 0 || n < 0 ? "" : letterFor(t) + String(n + 1);
}

export function targetIndex(ids: readonly string[], dragged: string, target: string | null): number {
  const to = target === null ? ids.length - 1 : ids.indexOf(target);
  return to < 0 || ids[to] === dragged ? -1 : to;
}

export function reconcile<T extends { readonly id: string }>(list: HTMLElement, items: readonly T[],
  make: (item: T) => HTMLElement, fill: (el: HTMLElement, item: T, index: number) => void, trailing: readonly HTMLElement[] = []): void {
  const old = new Map<string, HTMLElement>();
  Array.from(list.children).forEach(function (child) {
    const id = (child as HTMLElement).dataset?.id;
    if (id && !trailing.includes(child as HTMLElement)) old.set(id, child as HTMLElement);
  });
  const wanted = items.map(function (item) { return old.get(item.id) ?? make(item); });
  const keep = new Set<Element>([...wanted, ...trailing]);
  Array.from(list.children).forEach(function (child) { if (!keep.has(child)) child.remove(); });
  [...wanted, ...trailing].forEach(function (el, i) {
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
  });
  wanted.forEach(function (el, i) { fill(el, items[i] as T, i); });
}

interface FieldFocus {
  readonly key: string;
  readonly value: string;
  readonly start: number | null;
  readonly end: number | null;
  readonly direction: HTMLInputElement["selectionDirection"];
}

function fieldKey(field: Element): string | null {
  const owner = field.closest("[data-id]");
  const kind = field.getAttribute("data-input");
  return owner && kind ? kind + "\u0000" + owner.getAttribute("data-id") : kind ? kind : null;
}

export function keepFieldFocus(root: HTMLElement, rebuild: () => void): void {
  const document = root.ownerDocument;
  const active = document.activeElement;
  let held: FieldFocus | null = null;
  if (active && root.contains(active) && active.matches("input, textarea")) {
    const field = active as HTMLInputElement | HTMLTextAreaElement;
    const key = fieldKey(field);
    if (key) held = { key, value: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  }
  rebuild();
  if (!held) return;
  const found = Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-input]")).find(function (field) { return fieldKey(field) === held?.key; });
  if (!found) return;
  found.focus({ preventScroll: true });
  if (held.start === null || held.end === null) return;
  found.setSelectionRange(sameSpot(held.value, found.value, held.start), sameSpot(held.value, found.value, held.end), held.direction ?? undefined);
}

export function dataTransferFiles(data: DataTransfer | null | undefined): File[] {
  return data && data.files ? Array.from(data.files) : [];
}

export function carriesFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && Array.from(data.types || []).indexOf("Files") !== -1;
}

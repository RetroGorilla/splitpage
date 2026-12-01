import { createHash } from "node:crypto";
import {
  addGalleryFile, addGalleryPicture, addGalleryVideo, galleryItemKey, moveGallerySlot, normalizeRowGallery, removeGalleryLink, removeGallerySlot,
  rowSlots, videoLinkKey
} from "../../../src/core/document/gallery.ts";
import type { GalleryRow, VideoLink } from "../../../src/core/document/gallery.ts";
import type { ImageRef, ImageSource } from "../../../src/core/document/ports.ts";
import { mergeRows } from "../../../src/core/merge/rows.ts";
import type { MergeConflict, MergeRow } from "../../../src/core/merge/rows.ts";
import { textMergeContext } from "../../../src/core/merge/text-field.ts";
import { fakePorts } from "../merge/fakes.ts";

export const GALLERY_IDENTITY_CASES = 3000;

const images: ImageSource = { known: () => null, fromDataUrl: () => null };
const PEN = { kind: "pen", color: "#e5383b", width: 0.01, points: [0.1, 0.1, 0.2, 0.2] };

function random(seed: number): (n: number) => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return n => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return Math.floor((s >>> 8) / 16777216 * n);
  };
}

function image(n: number): ImageRef {
  return { sha256: n.toString(16).padStart(64, "0"), width: 1 + n % 7, height: 1, mime: "image/png" };
}

function copy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function videoLink(id: number): VideoLink {
  return id % 3 ? { href: "https://example.test/v/" + id + (id % 5 ? "" : "?t=" + id) } : { name: "take-" + id + ".mp4", size: id, duration: 2 };
}

function thumbnail(id: number): ImageRef | null {
  return id % 2 ? image(50000 + id) : null;
}

function rawGallery(pick: (n: number) => number, next: () => number): GalleryRow {
  const plain = (): VideoLink => pick(4) ? { href: "https://example.test/plain/" + pick(6) } : { name: "notes-" + pick(3) + ".pdf", size: 1 };
  const item = (): unknown => {
    const kind = pick(12);
    if (kind < 5) {
      const out: Record<string, unknown> = { imageRef: image(next()) };
      if (pick(3) === 0) out.name = pick(2) ? "Wide " + pick(9) : "<b>odd</b>\u0001name";
      if (pick(3) === 0) out.links = Array.from({ length: 1 + pick(3) }, plain);
      if (pick(6) === 0) out.annotation = { imageRef: image(next()), marks: [PEN] };
      return out;
    }
    if (kind < 10) {
      const id = next();
      const out: Record<string, unknown> = { links: [{ ...videoLink(id), poster: true }, ...(pick(3) ? [] : [plain()])] };
      const thumb = thumbnail(id);
      if (thumb) out.imageRef = thumb;
      return out;
    }
    return [null, "junk", { imageRef: { sha256: "x" } }, { links: [plain()] }, { name: "nothing" }][pick(5)];
  };
  const row: GalleryRow = { imageRef: null };
  const head = pick(4);
  if (head === 1) row.imageRef = image(next());
  else if (head === 2) {
    const id = next();
    row.imageRef = thumbnail(id);
    row.imageLinks = [{ ...videoLink(id), poster: true }];
  }
  if (pick(3) === 0) row.imageLinks = [...(Array.isArray(row.imageLinks) ? row.imageLinks as VideoLink[] : []), plain()];
  const count = pick(20) === 0 ? 58 + pick(8) : pick(9);
  if (count) row.moreImages = Array.from({ length: count }, item);
  return row;
}

function edit(row: GalleryRow, pick: (n: number) => number, next: () => number, shared: number): void {
  for (let n = pick(5); n > 0; n--) {
    const size = rowSlots(row).length, op = pick(7);
    if (op === 0) addGalleryPicture(row, image(pick(2) ? shared + pick(3) : next()), "Added");
    else if (op === 1) {
      const id = pick(2) ? shared + 10 + pick(3) : next();
      addGalleryVideo(row, videoLink(id), thumbnail(id));
    } else if (op === 2 && size > 1) removeGallerySlot(row, 1 + pick(size - 1));
    else if (op === 3 && size > 2) moveGallerySlot(row, 1 + pick(size - 1), 1 + pick(size - 1));
    else if (op === 4 && size > 1) {
      const at = 1 + pick(size - 1), plain = (rowSlots(row)[at]?.links || []).filter(l => !l.poster);
      const gone = plain[pick(Math.max(1, plain.length))];
      if (gone) removeGalleryLink(row, at, videoLinkKey(gone));
    } else if (op === 5) addGalleryFile(row, { name: "attached-" + (pick(2) ? shared : next()) + ".pdf", size: 3 });
    else if (op === 6 && size) {
      const video = rowSlots(row).map(s => s.links.find(l => l.poster && !l.href)).filter(Boolean)[0];
      const id = video ? Number(/take-(\d+)/.exec(video.name || "")?.[1]) : NaN;
      if (video && isFinite(id)) addGalleryVideo(row, { ...video, location: { kind: "bundled", name: "moved-" + pick(3) + ".mp4" } }, thumbnail(id));
    }
  }
}

function merged(base: MergeRow[], mine: MergeRow[], theirs: MergeRow[]): { rows: MergeRow[]; conflicts: MergeConflict[]; reopened: unknown } {
  const ports = fakePorts(() => []);
  const conflicts: MergeConflict[] = [];
  const sides = { base: { rows: base, productionTags: [] }, mine: { rows: mine, productionTags: [] }, theirs: { rows: theirs, productionTags: [] } };
  const rows = mergeRows(sides.base, sides.mine, sides.theirs, {
    ...ports, text: textMergeContext(ports.decode, sides.base, sides.mine, sides.theirs), conflicts,
    stats: { rowsFromMe: 0, rowsFromThem: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 }
  });
  const reopened = rows.map(row => { const r = copy(row) as GalleryRow; normalizeRowGallery(r, images); return r; });
  return { rows, conflicts, reopened };
}

function firstItem(row: GalleryRow): { key: string; video: boolean } {
  const head = rowSlots(row)[0];
  return { key: head ? galleryItemKey({ imageRef: head.ref, links: head.links }) : "", video: !!head && head.links.some(l => l.poster) };
}

export interface GalleryIdentitySides {
  readonly base: GalleryRow | null;
  readonly mine: GalleryRow;
  readonly theirs: GalleryRow;
}

export function galleryIdentityCase(seed: number): { kind: "load" | "merge"; output: unknown; newFirstVideo?: boolean; sides?: GalleryIdentitySides } {
  const pick = random(seed);
  let serial = seed * 1000;
  const next = (): number => ++serial;
  const loaded = rawGallery(pick, next);
  const dropped = normalizeRowGallery(loaded, images);
  if (seed % 2) {
    const reopened = copy(loaded);
    const again = normalizeRowGallery(reopened, images);
    return { kind: "load", output: { loaded, dropped, reopened, again } };
  }
  const head = rowSlots(loaded)[0];
  if (head && !head.ref && !head.links.some(l => l.poster)) addGalleryPicture(loaded, image(next()), "Cover");
  const base: MergeRow = { id: "r1", visualText: "", audioText: "", status: "todo", ...loaded };
  const mine = copy(base), theirs = copy(base);
  const shared = 10000000 + seed * 20;
  edit(mine, pick, next, shared);
  edit(theirs, pick, next, shared);
  const hasBase = pick(6) !== 0;
  const a = firstItem(mine), b = firstItem(theirs), was = firstItem(loaded).key;
  return { kind: "merge", output: [merged(hasBase ? [base] : [], [mine], [theirs]), merged(hasBase ? [base] : [], [theirs], [mine])],
    newFirstVideo: a.key !== was && b.key !== was && a.key !== b.key && (a.video || b.video), sides: { base: hasBase ? base : null, mine, theirs } };
}

export function galleryIdentityHash(output: unknown): string {
  return createHash("sha256").update(JSON.stringify(output)).digest("hex").slice(0, 16);
}

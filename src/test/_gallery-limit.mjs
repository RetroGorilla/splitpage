import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import "./_merge-started.mjs";
import assert from "node:assert/strict";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { migrateDocument } from "../bootstrap/startup/document-entry.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { buildSplitpageFile } from "../adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../adapters/formats/splitpage-file.ts";
import { addGalleryPicture, rowSlots, setRowSlots } from "../core/document/gallery.ts";

export const picture = n => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
export const pictures = (first, length) => Array.from({ length }, (_, i) => ({ imageRef: picture(first + i) }));
export const links = (first, length) => Array.from({ length }, (_, i) => ({ href: "https://example.test/" + (first + i) }));
export const raw = row => ({ schema: 5, docId: "d" + "1".repeat(32), rows: [{ id: "r1", ...row }] });
export const load = row => migrateRows(raw(row));
export const reopen = doc => migrateDocument(parseSplitpageFile(buildSplitpageFile(exportDocumentOf(doc))), { kind: "file" });
export const hrefs = (doc, index) => rowSlots(doc.rows[0])[index].links.map(link => link.href).sort();
export const shas = doc => rowSlots(doc.rows[0]).map(slot => slot.ref.sha256).sort();
function random(seed) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return n => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state >>> 8) / 16777216 * n);
  };
}
export function seededCase(seed) {
  const pick = random(seed);
  const crowded = pick(2) === 0;
  const itemCount = crowded ? 54 + pick(4) : pick(8);
  const linkCount = crowded ? 16 + pick(4) : pick(4);
  return {
    row: { imageRef: picture(0), moreImages: pictures(1, itemCount), imageLinks: links(0, linkCount) },
    mine: { items: pictures(101, 1 + pick(3)), links: links(101, 1 + pick(Math.min(7, 20 - linkCount))) },
    theirs: { items: pictures(201, 1 + pick(3)), links: links(201, 1 + pick(Math.min(7, 20 - linkCount))) }
  };
}
export function edit(base, additions, skip) {
  const doc = structuredClone(base);
  const row = doc.rows[0];
  if (skip !== "picture") {
    for (const { imageRef } of additions.items) addGalleryPicture(row, imageRef, "");
  }
  if (skip !== "link") {
    const slots = rowSlots(row);
    slots[0].links = slots[0].links.concat(additions.links);
    setRowSlots(row, slots);
  }
  return doc;
}
export function expectedGallery({ row, mine, theirs }) {
  return {
    pictures: [{ imageRef: row.imageRef }, ...row.moreImages, ...mine.items, ...theirs.items].map(item => item.imageRef.sha256).sort(),
    links: [...row.imageLinks, ...mine.links, ...theirs.links].map(link => link.href).sort()
  };
}
export function assertGallery(doc, expected, seed) {
  assert.deepEqual(shas(doc), expected.pictures, "pictures, seed " + seed);
  assert.deepEqual(hrefs(doc, 0), expected.links, "links, seed " + seed);
}

import { galleryCapacityText } from "../../core/document/gallery.ts";
import type { GalleryOverflow } from "../../core/document/gallery.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";

export function galleryOverflowNotice(doc: SceneDocument | null, overflow: readonly GalleryOverflow[]): string {
  if (!doc || !overflow.length) return "";
  const { beats } = deriveDocumentNumbering(doc);
  const details = overflow.flatMap(({ rowId, kept, dropped, links, otherNames }) => {
    const beat = beats[rowId];
    if (!beat) return [];
    const notes = dropped ? ["Beat " + beat.full + " kept " + kept + " of " + (kept + dropped) + " gallery items."] : [];
    for (const overflow of links ?? []) {
      notes.push("Beat " + beat.full + " kept " + overflow.kept + " of " + (overflow.kept + overflow.dropped) + " links on a gallery item.");
    }
    if (otherNames?.length) notes.push("Beat " + beat.full + " kept the first gallery name. Other names: " + otherNames.join(", ") + ".");
    return notes;
  });
  if (details.length && overflow.some(entry => entry.dropped)) details.push(galleryCapacityText());
  return details.join(" ");
}

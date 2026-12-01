import type { GalleryOverflow } from "../../core/document/gallery.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";

export function galleryOverflowNotice(doc: SceneDocument | null, overflow: readonly GalleryOverflow[]): string {
  if (!doc || !overflow.length) return "";
  const { beats } = deriveDocumentNumbering(doc);
  return overflow.flatMap(({ rowId, kept, dropped, links, otherNames }) => {
    const beat = beats[rowId];
    if (!beat) return [];
    const lead = "Beat " + beat.full + " kept ";
    const details = dropped ? [lead + kept + " of " + (kept + dropped) + " gallery items."] : [];
    for (const linkOverflow of links ?? []) {
      details.push(lead + linkOverflow.kept + " of " + (linkOverflow.kept + linkOverflow.dropped) + " links on a gallery item.");
    }
    if (otherNames?.length) details.push(lead + "the first gallery name. Other names: " + otherNames.join(", ") + ".");
    return details;
  }).join(" ");
}

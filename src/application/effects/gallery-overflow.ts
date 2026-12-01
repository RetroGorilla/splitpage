import { galleryCapacityText } from "../../core/document/gallery.ts";
import type { GalleryOverflow } from "../../core/document/gallery.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import type { SceneDocument } from "../../core/document/scenes.ts";

export function galleryOverflowNotice(doc: SceneDocument | null, overflow: readonly GalleryOverflow[]): string {
  if (!doc || !overflow.length) return "";
  const { beats } = deriveDocumentNumbering(doc);
  const details = overflow.flatMap(({ rowId, kept, dropped }) => {
    const beat = beats[rowId];
    return beat ? ["Beat " + beat.full + " kept " + kept + " of " + (kept + dropped) + " gallery items."] : [];
  });
  return details.length ? details.concat(galleryCapacityText()).join(" ") : "";
}

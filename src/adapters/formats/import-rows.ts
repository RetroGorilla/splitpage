import type { RowMedia } from "./markdown-media.ts";
import type { GalleryItem } from "../../core/document/gallery.ts";
import type { ImageRef } from "../../core/document/ports.ts";
import { COMMONMARK_IMAGE_PREFIX_RE, MD_IMAGE_PREFIX_RE } from "./markdown-image.ts";
import { audioDirectionsHtml, uprightCuesHtml } from "./audio-import.ts";
import { stackedAudioCell, stackedMarkdownCell } from "./stacked-markdown.ts";
import { internDataUrl, queuePersist } from "../storage/02c-blobs.ts";
import { makeId } from "../identity/ids.ts";
import { legacyMdToHtml, safeImageSrc } from "../../core/document/text-policy.ts";
import { toHtml } from "../../core/text/html.ts";

interface ImportRow {
  visualText?: unknown;
  audioText?: unknown;
  commonMark?: boolean;
  brTags?: boolean;
  marked?: readonly string[];
  media?: readonly RowMedia[];
}

interface ImportedRow {
  [key: string]: unknown;
  id: string;
  visualText: string;
  imageRef: ImageRef | null;
  audioText: string;
}

export function normalizeImportedRows(rows: readonly ImportRow[] | null, sanitizeHtml: (html: string) => string): ImportedRow[] {
  function importedImageRef(dataUrl: string | null): ImageRef | null {
    const rec = dataUrl ? internDataUrl(dataUrl) : null;
    if (rec) queuePersist([rec.sha256]);
    return rec;
  }
  return (rows as NonNullable<typeof rows>).map(function (r) {
    let visual = String(r.marked?.[0] ?? (r.visualText || ""));
    let image: string | null = null;
    const m = (r.commonMark ? COMMONMARK_IMAGE_PREFIX_RE : MD_IMAGE_PREFIX_RE).exec(visual);
    if (m) {
      image = safeImageSrc(m[1]);
      if (image) visual = visual.slice(m[0].length);
    }
    const more: GalleryItem[] = [];
    for (const item of r.media ?? []) {
      if ("link" in item) more.push({ links: [item.link] });
      else {
        const ref = importedImageRef(safeImageSrc(item.picture));
        if (ref) more.push({ imageRef: ref });
      }
    }
    return {
      ...(more.length ? { moreImages: more } : {}),
      id: makeId(),
      visualText: sanitizeHtml(r.commonMark ? toHtml(stackedMarkdownCell(visual, false, !!r.brTags)) : legacyMdToHtml(visual)),
      imageRef: importedImageRef(image),
      audioText: r.commonMark
        ? uprightCuesHtml(sanitizeHtml(toHtml(stackedAudioCell(String(r.marked?.[1] ?? (r.audioText || "")), !!r.brTags))))
        : audioDirectionsHtml(sanitizeHtml(legacyMdToHtml(r.audioText || "")))
    };
  });
}

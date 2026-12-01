import type { ImageRef } from "../../core/document/ports.ts";
import { MD_IMAGE_PREFIX_RE } from "./markdown-image.ts";
import { audioDirectionsHtml } from "./docx.ts";
import { stackedMarkdownCell } from "./stacked-markdown.ts";
import { internDataUrl, queuePersist } from "../storage/02c-blobs.ts";
import { makeId } from "../identity/ids.ts";
import { legacyMdToHtml, safeImageSrc } from "../../core/document/text-policy.ts";
import { importCues } from "../../core/text/cues.ts";
import { toHtml } from "../../core/text/html.ts";

interface ImportRow {
  visualText?: unknown;
  audioText?: unknown;
  commonMark?: boolean;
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
    let visual = String(r.visualText || "");
    let image: string | null = null;
    const m = MD_IMAGE_PREFIX_RE.exec(visual);
    if (m) {
      image = safeImageSrc(m[1]);
      if (image) visual = visual.slice(m[0].length);
    }
    return {
      id: makeId(),
      visualText: sanitizeHtml(r.commonMark ? toHtml(stackedMarkdownCell(visual, false)) : legacyMdToHtml(visual)),
      imageRef: importedImageRef(image),
      audioText: r.commonMark
        ? sanitizeHtml(toHtml(importCues(stackedMarkdownCell(String(r.audioText || ""), true))))
        : audioDirectionsHtml(sanitizeHtml(legacyMdToHtml(r.audioText || "")))
    };
  });
}

import { STATE_FIELDS } from "../core/merge/state-fields.ts";
import { migrateRows as migrateRowsWith } from "../core/migrate.ts";
import type { LineShotIds } from "../core/production/broll.ts";
import { randomIds } from "../adapters/identity/ids.ts";
import { createRichText } from "../adapters/richtext/richtext.ts";
import type { RichText } from "../adapters/richtext/richtext.ts";
import type { StateField } from "../core/document/fields.ts";
import type { ReportGalleryOverflow } from "../core/document/gallery.ts";
import { createImageIngestion } from "../core/document/media.ts";
import type { ImageIngestion } from "../core/document/media.ts";
import type { MigratePorts } from "../core/migrate.ts";
import { createProductionReaders } from "../core/production/readers.ts";
import type { ProductionReaders } from "../core/production/ports.ts";
import { blobStore } from "../adapters/storage/02c-blobs.ts";
import { cacheSeal } from "./cache-freeze.ts";
import { cellOf } from "./richtext.ts";

export const productionReaders: ProductionReaders = createProductionReaders(cellOf, cacheSeal);

function keepPending(images: ImageIngestion, stagePictures?: (save: () => void) => void): void {
  const taken = images.take();
  if (!taken.length) return;
  const save = () => {
    blobStore.adopt(taken);
    blobStore.queuePersist(taken.map(p => p.ref.sha256));
  };
  if (stagePictures) stagePictures(save);
  else save();
}

export function withDocumentPorts<T>(fields: readonly StateField[], pass: (ports: MigratePorts) => T,
  stagePictures?: (save: () => void) => void): T {
  const images = createImageIngestion(blobStore.recordFor);
  let text: RichText | null = null;
  let textIds = randomIds;
  function richText(): RichText {
    if (!text) text = createRichText({ DOMParser: DOMParser, images: images, ids: textIds });
    return text;
  }
  try {
    return pass({
      images: images,
      sanitize: function (html, ids) {
        if (ids && ids !== textIds) { textIds = ids; text = null; }
        return richText().sanitizeStored(html);
      },
      htmlIds: function (html) {
        return Array.from(richText().inertBody(html).getElementsByTagName("*"))
          .flatMap(el => [el.getAttribute("data-cmt") || "", el.getAttribute("data-broll-id") || ""]);
      },
      decode: function (html, opts) { return richText().decode(html, opts); },
      videoCardHtml: function (href) { return richText().videoCardHtml(href); },
      readers: productionReaders,
      ids: randomIds,
      fields: fields
    });
  } finally {
    keepPending(images, stagePictures);
  }
}

export function migrateRows(s: unknown, brollLines?: LineShotIds, onGalleryOverflow?: ReportGalleryOverflow,
  stagePictures?: (save: () => void) => void) {
  return withDocumentPorts(STATE_FIELDS, function (ports) {
    return migrateRowsWith(s, brollLines || onGalleryOverflow ? { ...ports, brollLines, onGalleryOverflow } : ports);
  }, stagePictures);
}

export function migrateScript(s: unknown, brollLines?: LineShotIds, onGalleryOverflow?: ReportGalleryOverflow) {
  return withDocumentPorts(STATE_FIELDS, ports => migrateRowsWith(s, { ...ports, brollLines, onGalleryOverflow, markShotLines: true }));
}

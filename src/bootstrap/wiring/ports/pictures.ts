import type { PictureStore } from "../../../application/media/picture-store.ts";
import { blobImgHtml, bytesForSync, dataUrlForSync, ensureBytes, has, intern, internDataUrl, isDurableSync, persist, queuePersist, recordFor, urlForSync } from "../../../adapters/storage/02c-blobs.ts";

const arrivalListeners = new Set<() => void>();

export const pictureArrivals = {
  subscribe(listener: () => void): () => void {
    arrivalListeners.add(listener);
    return () => { arrivalListeners.delete(listener); };
  },
  announce(): void {
    for (const listener of arrivalListeners) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  }
};

export const pictures: PictureStore = {
  has,
  intern,
  internDataUrl,
  recordFor,
  bytesFor: bytesForSync,
  urlFor: urlForSync,
  dataUrlFor: dataUrlForSync,
  isDurable: isDurableSync,
  queuePersist,
  persist,
  ensureBytes: (shas, options) => ensureBytes(shas, options),
  imgHtml: blobImgHtml
};

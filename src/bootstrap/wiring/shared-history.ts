import { sharedHistoryHttp } from "../../adapters/collab/native/version-http.ts";
import { startHistoryWorker } from "../../adapters/collab/native/history-worker.ts";
import { startSharedPictures } from "../../adapters/collab/native/shared-pictures.ts";
import { sharedPictureHttp } from "../../adapters/collab/native/picture-http.ts";
import { blobStore, repaintSharedPictures } from "../../adapters/storage/02c-blobs.ts";
import { buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { slugify } from "../../../shared/text.ts";
import type { SharedHistorySource } from "../../features/history/ports.ts";
import { exportDocumentOf } from "./export-capture.ts";
import { fileDelivery } from "./ports/files.ts";

let currentHistory: SharedHistorySource | null = null;
export const retainedSharedHistory = () => currentHistory;
export function activateSharedHistory(history: SharedHistorySource): () => void {
  currentHistory = history;
  return () => { if (currentHistory === history) currentHistory = null; };
}

export function createSharedHistory(origin: string, script: string, lifetime: AbortSignal,
  token: () => string, online: SharedHistorySource["online"], putBack: SharedHistorySource["putBack"],
  readHistoryBase: (signal: AbortSignal) => Promise<Uint8Array>): SharedHistorySource {
  let worker: ReturnType<typeof startHistoryWorker> | undefined;
  function closePreview() {
    worker?.close();
    worker = undefined;
  }
  lifetime.addEventListener("abort", closePreview, { once: true });

  function previewWorker() {
    if (worker) return worker;
    const started = startHistoryWorker(() => {
      if (worker === started) worker = undefined;
    });
    return worker = started;
  }

  function connection(signal: AbortSignal) {
    const active = AbortSignal.any([signal, lifetime]);
    active.throwIfAborted();
    if (!online()) throw new Error("Version history needs a connection.");
    return active;
  }

  return {
    online,
    putBack: beat => online() && putBack(beat),
    list: signal => sharedHistoryHttp(origin, script, token()).list(connection(signal)),
    name: (sequence, value, signal) => sharedHistoryHttp(origin, script, token()).name(sequence, value, connection(signal)),
    closePreview,
    async read(version, signal) {
      const active = connection(signal);
      const http = sharedHistoryHttp(origin, script, token());
      const bytes = version.sequence === undefined
        ? await http.readLegacy(version.id, active) : await http.read(version.sequence, active);
      connection(active);
      const opening = previewWorker();
      const request = version.sequence === undefined
        ? { kind: "legacy" as const, state: bytes } : { kind: "snapshot" as const, marker: bytes };
      let result;
      try {
        result = await opening.request(request);
        if (result.kind === "need-base" && request.kind === "snapshot") {
          const base = await readHistoryBase(connection(active));
          connection(active);
          result = await opening.request({ ...request, base });
        }
        connection(active);
        if (result.kind !== "opened") throw new Error("Invalid shared version.");
      } catch (error) {
        if (worker === opening) closePreview();
        throw error;
      }
      const { state, outline, hashes } = result.projection;
      async function loadPictures(signal: AbortSignal) {
        const active = connection(signal);
        const pictures = startSharedPictures(sharedPictureHttp(origin, script, token()), blobStore, () => {},
          undefined, repaintSharedPictures);
        active.addEventListener("abort", pictures.stop, { once: true });
        try {
          await pictures.prepareExport(hashes);
          active.throwIfAborted();
          repaintSharedPictures();
        } finally {
          active.removeEventListener("abort", pictures.stop);
          pictures.stop();
        }
      }
      return {
        title: state.title, outline, loadPictures,
        async saveCopy(signal) {
          const doc = exportDocumentOf(state, { docId: mintDocId() });
          if (fileImagesMissing(doc).length) await loadPictures(signal);
          connection(signal);
          if (fileImagesMissing(doc).length) throw new Error("Version pictures are unavailable.");
          return fileDelivery.deliver(slugify(state.title) + ".splitpage", buildSplitpageFile(doc), { savedMsg: "Saved a separate copy" });
        }
      };
    }
  };
}

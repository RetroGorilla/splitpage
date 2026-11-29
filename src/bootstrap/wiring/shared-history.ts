import { sharedHistoryHttp } from "../../adapters/collab/native/version-http.ts";
import { startHistoryWorker } from "../../adapters/collab/native/history-worker.ts";
import { startSharedPictures } from "../../adapters/collab/native/shared-pictures.ts";
import { sharedPictureHttp } from "../../adapters/collab/native/picture-http.ts";
import { blobStore, repaintSharedPictures } from "../../adapters/storage/02c-blobs.ts";
import { buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { slugify } from "../../../shared/text.ts";
import type { SharedHistorySource } from "../../features/history/ports.ts";
import { waitDuringLifetime } from "../startup/page-lifetime.ts";
import { exportDocumentOf } from "./export-capture.ts";
import { fileDelivery } from "./ports/files.ts";

const RESTORE_RETRY_MS = 3_000;
const RESTORE_RETRY_DELAY_MS = 150;

async function waitBeforeRestoreRetry(signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await waitDuringLifetime(new Promise<void>(resolve => { timer = setTimeout(resolve, RESTORE_RETRY_DELAY_MS); }), signal);
  } finally { clearTimeout(timer); }
}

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
  let restoring: AbortController | undefined;
  function closePreviewWorker() {
    worker?.close();
    worker = undefined;
  }
  function closePreview() {
    closePreviewWorker();
    restoring?.abort();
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

  async function retryRestore(http: ReturnType<typeof sharedHistoryHttp>, sequence: number, marker: Uint8Array,
    restoredBy: string, active: AbortSignal): ReturnType<SharedHistorySource["restore"]> {
    const preparation = startHistoryWorker(() => {});
    let retryWindow: AbortSignal | undefined;
    try {
      for (;;) {
        const attempt = retryWindow ? AbortSignal.any([active, retryWindow]) : active;
        let prepared;
        try {
          if (retryWindow) await waitBeforeRestoreRetry(attempt);
          const base = await readHistoryBase(connection(attempt));
          const preparedSignal = connection(attempt);
          prepared = await waitDuringLifetime(preparation.request({ kind: "prepare-restore", marker, base }), preparedSignal);
          if (prepared.kind !== "prepared-restore") throw new Error("Could not prepare the shared version restore.");
        } catch (error) {
          active.throwIfAborted();
          if (retryWindow?.aborted) return "contended";
          throw error;
        }
        // why: once a POST is sent, only a definite stale reply permits another attempt.
        const result = await http.restore(sequence, prepared.proposal, restoredBy, connection(attempt));
        if (result !== "stale") return result;
        retryWindow ??= AbortSignal.timeout(RESTORE_RETRY_MS);
      }
    } finally { preparation.close(); }
  }

  return {
    online,
    putBack: beat => online() && putBack(beat),
    list: signal => sharedHistoryHttp(origin, script, token()).list(connection(signal)),
    name: (sequence, value, signal) => sharedHistoryHttp(origin, script, token()).name(sequence, value, connection(signal)),
    closePreview,
    async restore(sequence, restoredBy, signal) {
      if (restoring) throw new Error("A shared version restore is already in progress.");
      if (!Number.isSafeInteger(sequence) || sequence <= 0) throw new Error("Invalid version.");
      const pending = new AbortController();
      restoring = pending;
      try {
        const active = connection(AbortSignal.any([signal, pending.signal]));
        const http = sharedHistoryHttp(origin, script, token());
        const { canName, restoreSupported } = await http.list(active);
        active.throwIfAborted();
        if (!restoreSupported) throw new Error("This relay does not support shared version restore.");
        if (!canName) throw new Error("Only the owner can restore for everyone.");
        const marker = await http.read(sequence, connection(active));
        return await retryRestore(http, sequence, marker, restoredBy, connection(active));
      } finally { restoring = undefined; }
    },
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
        if (worker === opening) closePreviewWorker();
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

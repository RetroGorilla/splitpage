import { sharedHistoryHttp, SharedRestoreHttpError } from "../../adapters/collab/native/version-http.ts";
import { startHistoryWorker } from "../../adapters/collab/native/history-worker.ts";
import type { HistoryWorkerCut, HistoryWorkerReply, HistoryWorkerRequest } from "../../adapters/collab/native/history-worker-entry.ts";
import { startSharedPictures } from "../../adapters/collab/native/shared-pictures.ts";
import { sharedPictureHttp } from "../../adapters/collab/native/picture-http.ts";
import { blobStore, repaintSharedPictures } from "../../adapters/storage/02c-blobs.ts";
import { buildSplitpageFile, fileImagesMissing } from "../../adapters/formats/project-file.ts";
import { mintDocId } from "../../adapters/identity/ids.ts";
import { presenceName } from "../../../shared/collaboration-presence.ts";
import { slugify } from "../../../shared/text.ts";
import type { SharedHistorySource, SharedHistoryVersion } from "../../features/history/ports.ts";
import { waitDuringLifetime } from "../startup/page-lifetime.ts";
import { exportDocumentOf } from "./export-capture.ts";
import { fileDelivery } from "./ports/files.ts";
import { pictureArrivals } from "./ports/pictures.ts";

const RESTORE_RETRY_MS = 3_000;
const RESTORE_RETRY_DELAY_MS = 150;

async function waitBeforeRestoreRetry(signal: AbortSignal): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await waitDuringLifetime(new Promise<void>(resolve => { timer = setTimeout(resolve, RESTORE_RETRY_DELAY_MS); }), signal);
  } finally { clearTimeout(timer); }
}

let currentHistory: SharedHistorySource | null = null;
const versionListeners = new Set<() => void>();
export const retainedSharedHistory = () => currentHistory;
export function onSharedVersionStored(listener: () => void): () => void {
  versionListeners.add(listener);
  return () => { versionListeners.delete(listener); };
}
export function noteSharedVersionStored(): void {
  if (currentHistory) for (const listener of versionListeners) listener();
}
export function activateSharedHistory(history: SharedHistorySource, readOnly: () => boolean): () => void {
  const active = { ...history, get putBack() { return readOnly() ? undefined : history.putBack; } };
  currentHistory = active;
  return () => { if (currentHistory === active) currentHistory = null; };
}

export function createSharedHistory(origin: string, script: string, lifetime: AbortSignal,
  token: () => string, online: SharedHistorySource["online"], putBack: SharedHistorySource["putBack"],
  readHistoryBase: (signal: AbortSignal) => Promise<Uint8Array>, format4 = false): SharedHistorySource {
  let worker: ReturnType<typeof startHistoryWorker> | undefined;
  let restoring: AbortController | undefined;
  let workerBusy = false;
  function closePreviewWorker() {
    worker?.close();
    worker = undefined;
    workerBusy = false;
  }
  function closePreview() {
    closePreviewWorker();
    restoring?.abort();
  }
  lifetime.addEventListener("abort", closePreview, { once: true });

  function previewWorker() {
    if (worker) return worker;
    const started = startHistoryWorker(() => {
      if (worker === started) {
        worker = undefined;
        workerBusy = false;
      }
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
    restoredBy: string, active: AbortSignal): Promise<"restored" | "noop" | "unknown" | "contended" | "too-large" | "restore-limit"> {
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
          if (prepared.kind === "restore-limit") return prepared.kind;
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

  async function fetchCut(http: ReturnType<typeof sharedHistoryHttp>, version: SharedHistoryVersion, active: AbortSignal): Promise<HistoryWorkerCut> {
    if (version.sequence === undefined) {
      return { kind: "legacy", state: await http.readLegacy(version.id, active) };
    }
    return { kind: "snapshot", marker: await http.read(version.sequence, active) };
  }

  async function runInWorker<Kind extends "opened" | "compared">(
    request: Exclude<HistoryWorkerRequest, { kind: "prepare-restore" }>, expected: Kind, active: AbortSignal
  ): Promise<Extract<HistoryWorkerReply, { kind: Kind }>> {
    connection(active);
    if (worker && workerBusy) closePreviewWorker();
    const opening = previewWorker();
    workerBusy = true;
    const cancel = () => {
      if (worker === opening) closePreviewWorker();
      else opening.close();
    };
    active.addEventListener("abort", cancel, { once: true });
    try {
      let result = await opening.request(request);
      if (result.kind === "need-base" && request.kind !== "legacy") {
        const base = await readHistoryBase(connection(active));
        connection(active);
        result = await opening.request({ ...request, base });
      }
      connection(active);
      if (result.kind !== expected) throw new Error("Invalid shared version.");
      return result as Extract<HistoryWorkerReply, { kind: Kind }>;
    } catch (error) {
      if (worker === opening) closePreviewWorker();
      throw error;
    } finally {
      active.removeEventListener("abort", cancel);
      if (worker === opening) workerBusy = false;
    }
  }

  function loadPicturesFor(hashes: readonly string[]) {
    return async (signal: AbortSignal) => {
      const active = connection(signal);
      const pictures = startSharedPictures(sharedPictureHttp(origin, script, token()), blobStore, () => {},
        undefined, () => { repaintSharedPictures(); pictureArrivals.announce(); });
      active.addEventListener("abort", pictures.stop, { once: true });
      try {
        await pictures.prepareExport(hashes);
        active.throwIfAborted();
        repaintSharedPictures();
      } finally {
        active.removeEventListener("abort", pictures.stop);
        pictures.stop();
      }
    };
  }

  return {
    online,
    ...(putBack && { putBack: (beat: Parameters<NonNullable<SharedHistorySource["putBack"]>>[0]) => online() && putBack(beat) }),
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
        const { canRestore, restoreSupported, cuts, accountDisplayName } = await http.list(active);
        active.throwIfAborted();
        if (!restoreSupported) throw new Error("This relay does not support shared version restore.");
        if (!canRestore) return "forbidden";
        const marker = await http.read(sequence, connection(active));
        const author = accountDisplayName ?? (presenceName(restoredBy) || "Owner");
        const result = await retryRestore(http, sequence, marker, author, connection(active));
        if (result !== "unknown") return result;
        const latestBeforeSequence = cuts.reduce((latest, cut) =>
          cut.kind !== "legacy" && cut.beforeRestore ? Math.max(latest, cut.sequence) : latest, 0);
        return { kind: "unknown", targetSequence: sequence, latestBeforeSequence };
      } catch (error) {
        if (error instanceof SharedRestoreHttpError && error.status === 403) return "forbidden";
        throw error;
      } finally { restoring = undefined; }
    },
    async read(version, signal) {
      const active = connection(signal);
      const http = sharedHistoryHttp(origin, script, token());
      const cut = await fetchCut(http, version, active);
      connection(active);
      const result = await runInWorker(cut, "opened", active);
      const { state, outline, hashes } = result.projection;
      const loadPictures = loadPicturesFor(hashes);
      return {
        title: state.title, outline, loadPictures,
        beforeUpgrade: cut.kind === "legacy" ? format4 : result.projection.beforeUpgrade,
        missingPictures: () => hashes.filter(hash => !blobStore.bytesFor(hash)).length,
        async saveCopy(signal) {
          const doc = exportDocumentOf(state, { docId: mintDocId() });
          if (fileImagesMissing(doc).length) await loadPictures(signal);
          connection(signal);
          if (fileImagesMissing(doc).length) throw new Error("Version pictures are unavailable.");
          return fileDelivery.deliver(slugify(state.title) + ".splitpage", buildSplitpageFile(doc), { savedMsg: "Saved a separate copy" });
        }
      };
    },
    async compare(version, previous, signal) {
      const active = connection(signal);
      const http = sharedHistoryHttp(origin, script, token());
      const [before, after] = previous.id === version.id
        ? await fetchCut(http, version, active).then(cut => [cut, cut] as const)
        : await Promise.all([fetchCut(http, previous, active), fetchCut(http, version, active)]);
      connection(active);
      const result = await runInWorker({ kind: "compare", before, after }, "compared", active);
      return { diff: result.diff, loadPictures: loadPicturesFor(result.hashes) };
    }
  };
}

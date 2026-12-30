import { sharedPictureHttp } from "../../adapters/collab/native/picture-http.ts";
import { startSharedPictures } from "../../adapters/collab/native/shared-pictures.ts";
import { blobStore, repaintSharedPictures, showSharedPicturePending } from "../../adapters/storage/02c-blobs.ts";
import type { NativeLocalStoreOpen } from "../../adapters/collab/native/local-store.ts";
import { refusedPictureMessage, type PictureRefusal } from "../../application/collaboration/state.ts";
import { notices } from "./ports/effects.ts";
import { pictureArrivals } from "./ports/pictures.ts";

type Copy = Pick<Extract<NativeLocalStoreOpen, { kind: "opened" }>, "session"> &
  Partial<Pick<Extract<NativeLocalStoreOpen, { kind: "opened" }>, "flush">>;
let loadPictures: ((hashes: readonly string[]) => Promise<void>) | undefined;

export function loadSharedExportPictures(hashes: readonly string[]) {
  return loadPictures?.(hashes);
}

// why: reconnecting and reopening try the upload again, and the writer has already been told
const told = new Set<string>();

function tellRefused(picture: string, reason: PictureRefusal): void {
  if (told.has(picture)) return;
  told.add(picture);
  notices.show(refusedPictureMessage(reason), "warn");
}

export function bindSharedPictures(copy: Copy, origin: string, script: string, token: string, cancel?: AbortSignal, stallMs = 30_000,
  available?: () => void, readOnly = false, evidenceChanged?: () => void) {
  const session = copy.session;
  let required: readonly string[] = [];
  let scannedRevision = -1;
  let changed: (() => void) | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let stalled = false;
  const progress = () => {
    if (watchdog === undefined) return;
    clearTimeout(watchdog);
    watchdog = setTimeout(stall, stallMs);
  };
  function stall() {
    stalled = true;
    stop();
  }
  const pictures = startSharedPictures(sharedPictureHttp(origin, script, token), blobStore, () => {
    if (typeof document !== "undefined") repaintSharedPictures();
    changed?.();
    evidenceChanged?.();
  }, progress, () => { pictureArrivals.announce(); available?.(); }, readOnly,
  (sha, reason) => tellRefused(origin + "/" + script + "/" + sha, reason), session.pictureReferences().tracked);

  function scan() {
    clearTimeout(scheduled);
    scheduled = undefined;
    const references = session.pictureReferences();
    required = references.required;
    scannedRevision = session.revision();
    pictures.track(references.tracked, references.required);
    changed?.();
    evidenceChanged?.();
  }

  const unsubscribe = session.subscribe(event => {
    if (event.kind === "closed") stop();
    if (event.kind === "changed" && scheduled === undefined) scheduled = setTimeout(scan, 100);
  });
  let hidePending: (() => void) | undefined;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(scheduled);
    clearTimeout(watchdog);
    watchdog = undefined;
    unsubscribe();
    hidePending?.();
    pictures.stop();
    cancel?.removeEventListener("abort", stop);
    if (loadPictures === pictures.prepareExport) loadPictures = undefined;
    changed?.();
  }
  cancel?.addEventListener("abort", stop, { once: true });
  if (cancel?.aborted) stop();
  else scan();

  return {
    confirmedOnRelay: (target: Copy["session"]) => target === session &&
      scannedRevision === session.revision() && pictures.confirmedOnRelay(required),
    changesArrived: pictures.changesArrived,
    counts: pictures.counts,
    subscribeCounts: pictures.subscribeCounts,
    storageError: pictures.storageError,
    subscribeStorageError: pictures.subscribeStorageError,
    retryStorage: pictures.retryStorage,
    stop,
    finishPreparation() { cancel?.removeEventListener("abort", stop); },
    activate() {
      if (stopped) return;
      hidePending ??= showSharedPicturePending(() => true);
      loadPictures = pictures.prepareExport;
    },
    stalled: () => stalled,
    async hydrate() {
      if (stopped) return false;
      watchdog = setTimeout(stall, stallMs);
      try { return await hydrate(); }
      finally { clearTimeout(watchdog); watchdog = undefined; }
    }
  };

  async function hydrate() {
    while (!stopped && !pictures.refused()) {
      scan();
      if (pictures.rejected(required) || pictures.storageFailed(required)) return false;
      if (!pictures.ready(required)) {
        await new Promise<void>(resolve => { changed = resolve; });
        changed = undefined;
        continue;
      }
      const revision = session.revision();
      if (copy.flush) {
        if ((await copy.flush()).kind !== "stored") return false;
      }
      if (stopped || pictures.refused()) return false;
      if (revision === session.revision()) return true;
    }
    return false;
  }
}

import type { CollaborationPictureCounts, PictureRefusal } from "../../../application/collaboration/state.ts";
import type { BlobStore } from "../../storage/blob-store.ts";
import type { sharedPictureHttp } from "./picture-http.ts";
import { createRefusedUploads } from "./refused-uploads.ts";

type PictureHttp = ReturnType<typeof sharedPictureHttp>;
type PictureTransferKind = "checking" | "uploading" | "downloading";
type PendingPicture = { attempts: number; due: number; cancel: AbortController; kind: PictureTransferKind };

export function startSharedPictures(http: PictureHttp, store: Pick<BlobStore, "has" | "bytesFor" | "ensureBytes" | "intern" | "isDurable" | "persist" | "recordFor">,
  changed: () => void, progress?: () => void, pictureAvailable?: () => void, readOnly = false,
  uploadRefused?: (sha: string, reason: PictureRefusal) => void, alreadyInScript?: readonly string[]) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const access = new AbortController();
  const authorized = AbortSignal.any([signal, access.signal]);
  const pending = new Map<string, PendingPicture>();
  const relayConfirmed = new Set<string>();
  const recheck = new Set<string>(alreadyInScript);
  const refusedUploads = createRefusedUploads(uploadRefused, () => { track(current, refusedUploads.used()); }, authorized);
  const rejected = new Set<string>();
  const unstored = new Set<string>();
  const countListeners = new Set<(counts: CollaborationPictureCounts) => void>();
  const storageListeners = new Set<(failed: boolean) => void>();
  let lastCounts: CollaborationPictureCounts = Object.freeze({ checking: 0, uploading: 0, downloading: 0 });
  let lastStorageFailed = false;
  let current = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let workingOn: string | undefined;
  let reconnectGeneration = 0;
  let retryGeneration = 0;

  const available = store.isDurable;

  function transferDone(sha: string): boolean {
    return available(sha) && (readOnly || relayConfirmed.has(sha) || refusedUploads.has(sha));
  }

  function computeCounts(): CollaborationPictureCounts {
    if (authorized.aborted) return Object.freeze({ checking: 0, uploading: 0, downloading: 0 });
    let checking = 0, uploading = 0, downloading = 0;
    for (const item of pending.values()) {
      if (item.kind === "checking") checking++;
      else if (item.kind === "uploading") uploading++;
      else downloading++;
    }
    return refusedUploads.counts({ checking, uploading, downloading });
  }

  function emitCounts(): void {
    const next = computeCounts();
    if (!authorized.aborted) refusedUploads.tell();
    if (next.checking === lastCounts.checking && next.uploading === lastCounts.uploading && next.downloading === lastCounts.downloading &&
      next.refused === lastCounts.refused) return;
    lastCounts = next;
    for (const listener of [...countListeners]) {
      try {
        listener(next);
      } catch {
        continue;
      }
    }
  }

  function emitStorageError(failed = !authorized.aborted && unstored.size > 0): void {
    if (failed === lastStorageFailed) return;
    lastStorageFailed = failed;
    for (const listener of [...storageListeners]) {
      try {
        listener(failed);
      } catch {
        continue;
      }
    }
  }

  function initialKind(sha: string): PictureTransferKind {
    return store.has(sha) ? readOnly ? "checking" : "uploading" : "downloading";
  }

  function setItemKind(sha: string, kind: PictureTransferKind): void {
    const item = pending.get(sha);
    if (!item || item.kind === kind) return;
    item.kind = kind;
    emitCounts();
  }

  function handleAccessRefused(): void {
    access.abort();
    clearTimeout(timer);
    pending.clear();
    unstored.clear();
    emitStorageError();
    emitCounts();
    changed();
  }

  async function storePicture(sha: string, requestSignal: AbortSignal) {
    let missing: boolean;
    try {
      const unpersisted = await store.persist([sha]);
      missing = Array.isArray(unpersisted) && unpersisted.includes(sha);
    } catch {
      missing = true;
    }
    if (requestSignal.aborted) return;
    if (!missing && available(sha)) unstored.delete(sha);
    else unstored.add(sha);
    emitStorageError();
  }

  async function download(sha: string, requestSignal: AbortSignal = authorized) {
    if (requestSignal.aborted) return;
    const generation = reconnectGeneration;
    setItemKind(sha, "downloading");
    const bytes = await http.download(sha, requestSignal, progress).catch(() => "retry" as const);
    if (requestSignal.aborted) return;
    if (bytes === "access") {
      handleAccessRefused();
      return;
    }
    if (bytes === "rejected" && current.has(sha)) {
      rejected.add(sha);
      pending.get(sha)?.cancel.abort();
      pending.delete(sha);
      unstored.delete(sha);
      emitStorageError();
      emitCounts();
      changed();
      return;
    }
    if (!(bytes instanceof Uint8Array)) return;
    const hadBytes = store.has(sha);
    store.intern(bytes);
    if (!hadBytes && store.has(sha)) pictureAvailable?.();
    setItemKind(sha, "checking");
    await storePicture(sha, requestSignal);
    if (requestSignal.aborted) return;
    progress?.();
    if (generation === reconnectGeneration && current.has(sha)) relayConfirmed.add(sha);
    if (transferDone(sha)) {
      pending.delete(sha);
      emitCounts();
    } else {
      setItemKind(sha, initialKind(sha));
    }
    changed();
  }

  async function process(sha: string, requestSignal: AbortSignal) {
    if (!store.has(sha)) {
      await store.ensureBytes([sha]);
      if (requestSignal.aborted) return;
      if (store.has(sha)) pictureAvailable?.();
    }
    if (!store.has(sha) || !store.recordFor(sha)) {
      await download(sha, requestSignal);
      return;
    }
    if (!available(sha)) {
      setItemKind(sha, "checking");
      await storePicture(sha, requestSignal);
      if (requestSignal.aborted) return;
      setItemKind(sha, initialKind(sha));
      if (!available(sha)) {
        changed();
        return;
      }
    }
    if (available(sha)) changed();
    if (transferDone(sha) || !available(sha)) return;
    const generation = reconnectGeneration;
    if (recheck.has(sha)) {
      const verified = await http.verify(sha, requestSignal).catch(() => false);
      if (requestSignal.aborted) return;
      if (verified === "access") return handleAccessRefused();
      if (generation !== reconnectGeneration) return;
      recheck.delete(sha);
      if (verified) { relayConfirmed.add(sha); refusedUploads.record(sha, "stored", 0); return; }
    }
    const local = store.bytesFor(sha);
    const record = store.recordFor(sha);
    if (!local || !record) return;
    setItemKind(sha, "uploading");
    const outcome = await http.upload(sha, local, record.mime, requestSignal).catch(() => "retry" as const);
    if (requestSignal.aborted) return;
    if (outcome === "access") {
      handleAccessRefused();
      return;
    }
    if (generation !== reconnectGeneration) return;
    if (outcome === "stored") relayConfirmed.add(sha);
    if (outcome !== "retry") refusedUploads.record(sha, outcome, local.byteLength);
  }

  function schedule() {
    clearTimeout(timer);
    if (workingOn || authorized.aborted) return;
    let next = Infinity;
    for (const item of pending.values()) next = Math.min(next, item.due);
    if (Number.isFinite(next)) timer = setTimeout(() => { void run(); }, Math.max(0, next - Date.now()));
  }

  async function run() {
    const entry = [...pending].find(([, item]) => item.due <= Date.now());
    if (!entry) return schedule();
    const [sha, item] = entry;
    const generation = retryGeneration;
    workingOn = sha;
    try {
      await process(sha, AbortSignal.any([authorized, item.cancel.signal]));
    } finally {
      if (authorized.aborted) {
        workingOn = undefined;
      } else {
        const finished = transferDone(sha) && pending.get(sha) === item;
        if (finished) pending.delete(sha);
        emitCounts();
        const backoff = Math.min(30_000, 500 * 2 ** item.attempts++);
        if (generation === retryGeneration) item.due = Date.now() + backoff;
        workingOn = undefined;
        schedule();
        if (finished) changed();
      }
    }
  }

  function track(refs: Iterable<string>, shown?: Iterable<string>): void {
    if (authorized.aborted) return;
    current = new Set(refs);
    refusedUploads.track(current, shown);
    for (const sha of relayConfirmed) if (!current.has(sha)) relayConfirmed.delete(sha);
    for (const sha of recheck) if (!current.has(sha)) recheck.delete(sha);
    for (const sha of rejected) if (!current.has(sha)) rejected.delete(sha);
    for (const sha of unstored) if (!current.has(sha)) unstored.delete(sha);
    for (const [sha, item] of pending) {
      if (current.has(sha)) continue;
      item.cancel.abort();
      pending.delete(sha);
    }
    for (const sha of current) {
      if (!pending.has(sha) && !rejected.has(sha) && !transferDone(sha)) {
        pending.set(sha, { attempts: 0, due: 0, cancel: new AbortController(), kind: initialKind(sha) });
      }
    }
    emitStorageError();
    emitCounts();
    schedule();
  }

  return {
    track,
    confirmedOnRelay: (refs: readonly string[]) => !authorized.aborted && refs.every(sha => relayConfirmed.has(sha)),
    counts: () => lastCounts,
    subscribeCounts(listener: (counts: CollaborationPictureCounts) => void) {
      if (authorized.aborted) return () => {};
      countListeners.add(listener);
      return () => { countListeners.delete(listener); };
    },
    storageError: () => lastStorageFailed,
    subscribeStorageError(listener: (failed: boolean) => void) {
      if (authorized.aborted) return () => {};
      storageListeners.add(listener);
      return () => { storageListeners.delete(listener); };
    },
    retryStorage() {
      if (authorized.aborted || !unstored.size) return;
      retryGeneration++;
      for (const sha of unstored) {
        const item = pending.get(sha);
        if (item) item.due = 0;
      }
      schedule();
    },
    ready: (refs: readonly string[]) => refs.every(available),
    refused: () => access.signal.aborted,
    rejected: (refs: readonly string[]) => refs.some(sha => rejected.has(sha) && !available(sha)),
    storageFailed: (refs: readonly string[]) => refs.some(sha => unstored.has(sha) && !available(sha)),
    async prepareExport(hashes: readonly string[]) {
      const missing = await store.ensureBytes(hashes);
      const requestSignal = AbortSignal.any([authorized, AbortSignal.timeout(5_000)]);
      for (const sha of missing) {
        if (requestSignal.aborted) return;
        if (!store.has(sha) && !rejected.has(sha)) await download(sha, requestSignal);
      }
    },
    reconnect() {
      if (authorized.aborted) return;
      reconnectGeneration++;
      retryGeneration++;
      for (const sha of [...relayConfirmed, workingOn]) if (sha) recheck.add(sha);
      relayConfirmed.clear();
      refusedUploads.reconnect();
      for (const item of pending.values()) item.due = 0;
      track(current, refusedUploads.used());
      changed();
    },
    stop() {
      lifetime.abort();
      clearTimeout(timer);
      pending.clear();
      unstored.clear();
      emitStorageError();
      emitCounts();
      storageListeners.clear();
      countListeners.clear();
    }
  };
}

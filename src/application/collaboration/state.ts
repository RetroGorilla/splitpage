import type { OfflineClash, OfflineClashEntry, OfflineSavedBeat } from "./offline-clashes.ts";
import { canonicalSourceJson } from "../../core/document/load-ids.ts";

function savedContent({ narration, visual, fields, joined }: OfflineSavedBeat): string {
  return canonicalSourceJson({ narration, visual, fields, joined });
}

export type CollaborationPermanentRefusal =
  | "access-removed"
  | "password-changed"
  | "device-credential-expired"
  | "invitation-revoked"
  | "script-deleted"
  | "script-unknown"
  | "permission-denied"
  | "unsupported-version";

export interface CollaborationLocalWriteError {
  readonly reason: string;
  readonly message: string;
  readonly code?: string;
}

export interface CollaborationRelayState {
  readonly connected: boolean;
  readonly firstSyncDone: boolean;
  readonly pendingChangeCount: number;
  readonly serverSaved: boolean;
  readonly unsent?: boolean | undefined;
  readonly reopenRequired?: boolean | undefined;
}

export type PictureRefusal = "in-use-full" | "full" | "too-large" | "rejected";

export interface CollaborationPictureCounts {
  readonly checking: number;
  readonly uploading: number;
  readonly downloading: number;
  readonly refused?: PictureRefusal | undefined;
}

export interface CollaborationSnapshot {
  readonly active: boolean;
  readonly localPending: boolean;
  readonly localWriteError: CollaborationLocalWriteError | null;
  readonly relay: CollaborationRelayState;
  readonly pictures: CollaborationPictureCounts;
  readonly refusal: CollaborationPermanentRefusal | null;
  readonly passwordRecoveryCheck: "checking" | "retryable" | null;
  readonly mergeTooLarge: string | null;
  readonly connectionProblem: string | null;
  readonly restoredSequence: number | null;
  readonly offlineClashes: readonly OfflineClashEntry[];
}

export interface CollaborationReads {
  readonly snapshot: () => CollaborationSnapshot;
  readonly onChange: (listener: (snapshot: CollaborationSnapshot) => void) => () => void;
  readonly restoredThrough: () => number;
}

export interface CollaborationState extends CollaborationReads {
  readonly enter: (initial?: Partial<Omit<CollaborationSnapshot, "active">>) => void;
  readonly leave: () => void;
  readonly setLocalPending: (pending: boolean) => void;
  readonly setLocalWriteError: (error: CollaborationLocalWriteError | null) => void;
  readonly setRelay: (relay: CollaborationRelayState) => void;
  readonly setPictures: (pictures: CollaborationPictureCounts) => void;
  readonly setRefusal: (reason: CollaborationPermanentRefusal) => void;
  readonly clearRefusal: () => void;
  readonly requireReopen: () => void;
  readonly setPasswordRecoveryCheck: (check: NonNullable<CollaborationSnapshot["passwordRecoveryCheck"]>) => void;
  readonly setMergeTooLarge: (message: string) => void;
  readonly setConnectionProblem: (message: string) => void;
  readonly noteRestore: (beforeSequence: number, removed?: readonly OfflineClash[]) => void;
  readonly dismissRestore: () => void;
  readonly setOfflineClashes: (clashes: readonly OfflineClash[]) => void;
  readonly dismissOfflineClashes: (answered?: boolean) => void;
  readonly restoreOfflineClash: (entry: OfflineClashEntry, write: (beat: OfflineSavedBeat) => boolean) => boolean;
}

export const VIEWER_READ_ONLY = "You have read-only access to this shared script.";
export const OLDER_FORMAT_COPY = "This shared script uses an older format and is now read-only. Your copy on this device is kept. Export a copy to keep writing in an ordinary script.";
export const ACCESS_CHANGED_REOPEN ="Your access changed. Reopen this script to use it.";

export const PERMANENT_COLLABORATION_REFUSALS: readonly CollaborationPermanentRefusal[] = Object.freeze([
  "access-removed",
  "password-changed",
  "device-credential-expired",
  "invitation-revoked",
  "script-deleted",
  "script-unknown",
  "permission-denied",
  "unsupported-version"
]);

export const TRANSFER_TOO_LARGE_MESSAGE = "Your changes could not sync because they are too large to send to the relay in one transfer. You can still read your local copy. Export it as a fresh .splitpage project to start a new shared session.";
export const MERGE_TOO_LARGE_MESSAGE ="Your changes could not sync because combining the copies would exceed the 15 MB limit. You can still read your local copy. Export it as a fresh .splitpage project to start a new shared session.";
export const FIRST_LOAD_INTERRUPTED_MESSAGE = "This script could not finish loading over this connection. Your work on this device is kept. Reopen the script to try again, ideally on a faster connection.";
export const PASSWORD_RECOVERY_UNREACHABLE ="Could not reach the relay. Check your connection and try again.";

export const IDLE_COLLABORATION_SNAPSHOT: CollaborationSnapshot = Object.freeze({
  active: false,
  localPending: false,
  localWriteError: null,
  relay: Object.freeze({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false }),
  pictures: Object.freeze({ checking: 0, uploading: 0, downloading: 0 }),
  refusal: null,
  passwordRecoveryCheck: null,
  mergeTooLarge: null,
  connectionProblem: null,
  restoredSequence: null,
  offlineClashes: Object.freeze([])
});

export function isPermanentCollaborationRefusal(reason: string): reason is CollaborationPermanentRefusal {
  return (PERMANENT_COLLABORATION_REFUSALS as readonly string[]).includes(reason);
}

export function canReenterLinkPassword(reason: CollaborationPermanentRefusal | null): boolean {
  return reason === "password-changed" || reason === "device-credential-expired";
}

export function localWriteErrorMessage(reason: string): string {
  if (reason === "quota") return "This device is out of storage space — free some space and try again, or export a copy.";
  if (reason === "closed" || reason === "version") return "Storage on this device was interrupted — try again, or export a copy.";
  if (reason === "locked" || reason === "blocked") return "This shared script is busy in another tab — close the other tab and try again, or export a copy.";
  return "Could not write to storage on this device — check free space and try again, or export a copy.";
}

export function refusedPictureMessage(reason: PictureRefusal): string {
  const full = reason === "full" || reason === "in-use-full";
  const why = full ? "This script’s shared pictures are full."
    : reason === "too-large" ? "A picture is too large to share." : "The relay refused a picture.";
  return why + " " + (full ? "A picture" : "It") + " is only on this device, so co-writers can’t see it." +
    (reason === "in-use-full" ? " Remove other pictures to make room and it will be shared." : "");
}

export function accessRemovedMessage(reason: CollaborationPermanentRefusal): string {
  if (reason === "device-credential-expired") {
    return "Your access on this device expired. Re-enter the link password to reconnect.";
  }
  if (reason === "script-deleted" || reason === "script-unknown") {
    return "The owner stopped sharing this script, or it is no longer on the relay. Your copy on this device is still readable — export a copy before leaving.";
  }
  if (reason === "unsupported-version") {
    return "This shared script needs a newer version of Splitpage to sync. Your copy on this device is still readable — export a copy before leaving.";
  }
  return "Your access to this shared script was removed. Your copy on this device is still readable — export a copy before leaving.";
}

function sameError(a: CollaborationLocalWriteError | null, b: CollaborationLocalWriteError | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.reason === b.reason && a.message === b.message && a.code === b.code;
}

function sameRelay(a: CollaborationRelayState, b: CollaborationRelayState): boolean {
  return a.connected === b.connected && a.firstSyncDone === b.firstSyncDone &&
    a.pendingChangeCount === b.pendingChangeCount && a.serverSaved === b.serverSaved &&
    a.unsent === b.unsent && a.reopenRequired === b.reopenRequired;
}

function samePictures(a: CollaborationPictureCounts, b: CollaborationPictureCounts): boolean {
  return a.checking === b.checking && a.uploading === b.uploading && a.downloading === b.downloading && a.refused === b.refused;
}

function sameSnapshot(a: CollaborationSnapshot, b: CollaborationSnapshot): boolean {
  return a.active === b.active
    && a.localPending === b.localPending
    && sameError(a.localWriteError, b.localWriteError)
    && sameRelay(a.relay, b.relay)
    && samePictures(a.pictures, b.pictures)
    && a.refusal === b.refusal
    && a.passwordRecoveryCheck === b.passwordRecoveryCheck
    && a.mergeTooLarge === b.mergeTooLarge
    && a.connectionProblem === b.connectionProblem
    && a.restoredSequence === b.restoredSequence
    && a.offlineClashes === b.offlineClashes;
}

function freezeRelay(relay: CollaborationRelayState): CollaborationRelayState {
  return Object.freeze({
    connected: !!relay.connected,
    firstSyncDone: !!relay.firstSyncDone,
    pendingChangeCount: Math.max(0, Math.floor(relay.pendingChangeCount || 0)),
    serverSaved: !!(relay.connected && relay.firstSyncDone && relay.serverSaved),
    ...(relay.unsent && { unsent: true }),
    ...(relay.reopenRequired && { reopenRequired: true })
  });
}

function stoppedRelay({ pendingChangeCount, unsent }: CollaborationRelayState): CollaborationRelayState {
  return freezeRelay({ connected: false, firstSyncDone: false, pendingChangeCount, serverSaved: false, unsent });
}

function freezePictures(pictures: CollaborationPictureCounts): CollaborationPictureCounts {
  return Object.freeze({
    checking: Math.max(0, Math.floor(pictures.checking || 0)),
    uploading: Math.max(0, Math.floor(pictures.uploading || 0)),
    downloading: Math.max(0, Math.floor(pictures.downloading || 0)),
    ...(pictures.refused && { refused: pictures.refused })
  });
}

function freezeError(error: CollaborationLocalWriteError | null): CollaborationLocalWriteError | null {
  if (!error) return null;
  return Object.freeze(error.code === undefined
    ? { reason: error.reason, message: error.message }
    : { reason: error.reason, message: error.message, code: error.code });
}

export function createCollaborationState(): CollaborationState {
  let current: CollaborationSnapshot = IDLE_COLLABORATION_SNAPSHOT;
  const listeners = new Set<(snapshot: CollaborationSnapshot) => void>();
  const restoring = new Set<OfflineClashEntry>();
  const restoreOffers = new Map<string, { readonly key: string; closed: boolean }>();
  let offered = 0, restoredThrough = 0;

  // why: only words the relay has not saved can come back by themselves, so later the same words are a new loss
  function forgetAnswered(): void {
    for (const [words, offer] of restoreOffers) if (offer.closed) restoreOffers.delete(words);
  }

  function close(entry: OfflineClashEntry): void {
    for (const offer of restoreOffers.values()) if (offer.key === entry.id) offer.closed = true;
    if (current.relay.serverSaved) forgetAnswered();
  }

  function update(next: CollaborationSnapshot): void {
    if (sameSnapshot(current, next)) return;
    current = Object.freeze(next);
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch {
        continue;
      }
    }
  }

  const state: CollaborationState = {
    snapshot: () => current,
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    enter(initial) {
      restoreOffers.clear();
      restoredThrough = 0;
      update({
        active: true,
        localPending: !!initial?.localPending,
        localWriteError: freezeError(initial?.localWriteError ?? null),
        relay: freezeRelay(initial?.relay ?? IDLE_COLLABORATION_SNAPSHOT.relay),
        pictures: freezePictures(initial?.pictures ?? IDLE_COLLABORATION_SNAPSHOT.pictures),
        refusal: initial?.refusal ?? null,
        passwordRecoveryCheck: initial?.passwordRecoveryCheck ?? null,
        mergeTooLarge: initial?.mergeTooLarge ?? null,
        connectionProblem: initial?.connectionProblem ?? null,
        restoredSequence: null,
        offlineClashes: IDLE_COLLABORATION_SNAPSHOT.offlineClashes
      });
    },
    leave() {
      restoreOffers.clear();
      restoredThrough = 0;
      update(IDLE_COLLABORATION_SNAPSHOT);
    },
    setLocalPending(pending) {
      if (!current.active) return;
      update({ ...current, localPending: !!pending });
    },
    setLocalWriteError(error) {
      if (!current.active) return;
      update({ ...current, localWriteError: freezeError(error) });
    },
    setRelay(relay) {
      if (!current.active || current.refusal || current.passwordRecoveryCheck || current.mergeTooLarge || current.connectionProblem) return;
      update({
        ...current,
        relay: freezeRelay({ ...relay, reopenRequired: current.relay.reopenRequired || relay.reopenRequired })
      });
      if (current.relay.serverSaved) forgetAnswered();
    },
    setPictures(pictures) {
      if (!current.active || current.passwordRecoveryCheck) return;
      update({ ...current, pictures: freezePictures(pictures) });
    },
    clearRefusal() {
      if (!current.active) return;
      if (current.refusal || current.passwordRecoveryCheck) update({ ...current, refusal: null, passwordRecoveryCheck: null });
    },
    requireReopen() {
      if (!current.active) return;
      const relay = freezeRelay({ ...current.relay, reopenRequired: true });
      update({ ...current, refusal: null, passwordRecoveryCheck: null, relay });
    },
    setPasswordRecoveryCheck(check) {
      if (!current.active || current.refusal || current.mergeTooLarge) return;
      update({
        ...current,
        passwordRecoveryCheck: check,
        pictures: IDLE_COLLABORATION_SNAPSHOT.pictures,
        relay: stoppedRelay(current.relay)
      });
    },
    setRefusal(reason) {
      if (!current.active) return;
      update({
        ...current,
        refusal: reason,
        passwordRecoveryCheck: null,
        pictures: IDLE_COLLABORATION_SNAPSHOT.pictures,
        relay: stoppedRelay(current.relay)
      });
    },
    setMergeTooLarge(message) {
      if (!current.active) return;
      update({
        ...current,
        mergeTooLarge: message || MERGE_TOO_LARGE_MESSAGE,
        passwordRecoveryCheck: null,
        pictures: IDLE_COLLABORATION_SNAPSHOT.pictures,
        relay: stoppedRelay(current.relay)
      });
    },
    setConnectionProblem(message) {
      if (!current.active || current.refusal || current.mergeTooLarge) return;
      update({
        ...current,
        connectionProblem: message || FIRST_LOAD_INTERRUPTED_MESSAGE,
        passwordRecoveryCheck: null,
        pictures: IDLE_COLLABORATION_SNAPSHOT.pictures,
        relay: stoppedRelay(current.relay)
      });
    },
    noteRestore(beforeSequence, removed = []) {
      if (beforeSequence > restoredThrough) {
        restoredThrough = beforeSequence;
        forgetAnswered();
      }
      if (current.active) update({ ...current, restoredSequence: beforeSequence });
      state.setOfflineClashes(removed);
    },
    restoredThrough: () => restoredThrough,
    dismissRestore() {
      if (current.restoredSequence !== null) update({ ...current, restoredSequence: null });
    },
    setOfflineClashes(clashes) {
      if (!current.active || !clashes.length) return;
      const entries = new Map(current.offlineClashes.map(entry => [entry.id, entry]));
      for (const { id, mine, near, restore, words } of clashes) {
        const saved = mine ? id + "\n" + savedContent(mine) : words ? id + "\n" + words.text : "";
        let offer = restoreOffers.get(saved);
        // why: the unacknowledged words come back on reconnect, and must not replace another card or return once answered
        if (!offer && restore && saved) {
          offer = { key: id + "#restore" + offered++, closed: false };
          restoreOffers.set(saved, offer);
        }
        if (offer?.closed) continue;
        const key = offer?.key ?? id;
        const previous = entries.get(key);
        const restored = !!(previous?.restored && previous.mine && mine && savedContent(previous.mine) === savedContent(mine));
        entries.set(key, Object.freeze({ id: key, mine, ...(near === undefined ? {} : { near }), ...(offer && { restore: true }), ...(words && { words }), restored }));
      }
      update({ ...current, offlineClashes: Object.freeze([...entries.values()]) });
    },
    dismissOfflineClashes(answered) {
      if (answered === true) current.offlineClashes.forEach(close);
      update({ ...current, offlineClashes: IDLE_COLLABORATION_SNAPSHOT.offlineClashes });
    },
    restoreOfflineClash(entry, write) {
      if (!entry.mine || entry.restored || restoring.has(entry) || !current.offlineClashes.includes(entry)) return false;
      restoring.add(entry);
      try {
        if (!write(entry.mine)) return false;
        close(entry);
        const entries = current.offlineClashes;
        if (entries.includes(entry)) {
          const restored = Object.freeze({ ...entry, restored: true });
          update({ ...current, offlineClashes: Object.freeze(entries.map(item => item === entry ? restored : item)) });
        }
        return true;
      } finally { restoring.delete(entry); }
    }
  };
  return Object.freeze(state);
}

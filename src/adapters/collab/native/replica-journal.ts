import { encodeNativePendingEdits } from "./pending-edits.ts";
import type { NativePendingEditsData } from "./pending-edits.ts";
import type { openNativeSession } from "./session.ts";

const MAX_REPLICA_JOURNAL_BYTES = 16_000_000;
const CONFIRMED_WRITE_MS = 1000;

type PendingEdits = ReturnType<typeof openNativeSession>["pendingEdits"];

interface JournalPoint {
  readonly edits: PendingEdits;
  readonly revision: number | undefined;
  readonly lastRestore: number;
  readonly unconfirmed: boolean | undefined;
}

export function createReplicaJournal(pendingEdits: () => PendingEdits, queueWrite: () => void) {
  let storedRestore = 0;
  let unconfirmed: boolean | undefined;
  let stored: JournalPoint | undefined;
  let confirmedTimer: ReturnType<typeof setTimeout> | undefined;

  function encodeBounded(edits: NonNullable<PendingEdits>, lastRestore: number): Uint8Array {
    const bytes = encodeNativePendingEdits(edits.data(), lastRestore, unconfirmed);
    if (bytes.byteLength > MAX_REPLICA_JOURNAL_BYTES) {
      return encodeNativePendingEdits({ through: edits.through(), entries: [] }, lastRestore, unconfirmed);
    }
    return bytes;
  }

  // why: each journal write holds every pending edit so far, so a queued write for the same revision repeats it
  function isStored(point: JournalPoint): boolean {
    return stored?.edits === point.edits && stored.revision === point.revision
      && stored.lastRestore === point.lastRestore && stored.unconfirmed === point.unconfirmed;
  }

  function flushConfirmed(): void {
    if (confirmedTimer === undefined) return;
    clearTimeout(confirmedTimer);
    confirmedTimer = undefined;
    if (unconfirmed === false) queueWrite();
  }

  return Object.freeze({
    load(saved: { readonly lastRestore: number; readonly unconfirmed: boolean | undefined }): void {
      storedRestore = saved.lastRestore;
      unconfirmed = saved.unconfirmed;
    },
    storedRestore: () => storedRestore,
    capture(lastRestore = storedRestore) {
      const edits = pendingEdits();
      const point = { edits, revision: edits?.revision(), lastRestore, unconfirmed };
      if (!edits || isStored(point)) return undefined;
      return {
        bytes: encodeBounded(edits, lastRestore),
        landed(): void { storedRestore = lastRestore; stored = point; }
      };
    },
    forgetStored(): void { stored = undefined; },
    recovery(edits: NativePendingEditsData, lastRestore: number | undefined): Uint8Array | undefined {
      // why: the edit that made the session fail is in the recovered state, though no update announced it
      unconfirmed = true;
      const bytes = encodeNativePendingEdits(edits, lastRestore, unconfirmed);
      return bytes.byteLength <= MAX_REPLICA_JOURNAL_BYTES ? bytes : undefined;
    },
    unconfirmed: () => unconfirmed,
    noteLocalEdit(): boolean {
      if (unconfirmed === true) return false;
      unconfirmed = true;
      return pendingEdits() !== null;
    },
    noteReplaced(): void { if (unconfirmed) unconfirmed = false; },
    noteConfirmed(): void {
      if (unconfirmed === false) return;
      unconfirmed = false;
      // why: the relay confirms again after each pause in typing, so the answer is stored once the writer has stopped
      clearTimeout(confirmedTimer);
      confirmedTimer = setTimeout(flushConfirmed, CONFIRMED_WRITE_MS);
    },
    flushConfirmed
  });
}

import { encodeNativePendingEdits, readNativeReplicaJournal } from "./pending-edits.ts";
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

function markedUnconfirmed(raw: Uint8Array | null): Uint8Array | undefined {
  let lastRestore = 0, data: NativePendingEditsData = { through: 0, entries: [] };
  try {
    const saved = raw && readNativeReplicaJournal(raw);
    if (saved?.unconfirmed) return undefined;
    if (saved) {
      lastRestore = saved.lastRestore;
      data = saved.decodeEdits();
    }
  } catch {
    // why: an unreadable list opens as an empty one, so an empty one replaces it
  }
  return encodeNativePendingEdits(data, lastRestore, true);
}

// why: a new share stores no answer until its pictures are up, and an older copy never stored one
export function journalConfirmed(raw: Uint8Array | null): boolean {
  try { return !!raw && readNativeReplicaJournal(raw).unconfirmed === false; }
  catch { return false; }
}

export function sameJournal(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((byte, index) => byte === b[index]));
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
    // why: this keeps the stored edit list, because the newer edits are not in the log yet
    async markStored(read: () => Promise<Uint8Array | null>, write: (bytes: Uint8Array) => Promise<void>): Promise<void> {
      try {
        const bytes = markedUnconfirmed(await read());
        if (bytes) await write(bytes);
        stored = stored && { ...stored, unconfirmed: true };
      } catch {
        // why: best effort. The entry behind it stores the same answer and reports its own failure,
        // but a stop before that retry leaves "confirmed" on a disk that refuses journal writes.
      }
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

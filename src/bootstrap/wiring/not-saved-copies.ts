import { NOT_SAVED_COPY_PREFIX, createNotSavedCopies } from "../../application/recovery/not-saved-copies.ts";
import type { NotSavedCopies, NotSavedCopiesPorts } from "../../application/recovery/not-saved-copies.ts";
import { startupReady } from "../../application/startup-signal.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { owned } from "../../features/routing/owned.ts";
import { migrateRows } from "../document-ports.ts";
import { openUnsavedCopy } from "./drafts.ts";
import { historyOwner } from "./history.ts";
import { currentHome, documentLocation } from "./location-owner.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { history } from "./ports/transitions.ts";
import { saveChanges, unsavedChanges } from "./save-owners.ts";
import { mergeBase } from "./session-owner.ts";

const notSavedCopies = owned<NotSavedCopies>();
const claimed = new Map<string, () => void>();

function takeClaim(key: string): Promise<boolean> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks || claimed.has(key)) return Promise.resolve(true);
  return new Promise((resolve) => {
    // why: a lock ends with its page, also after a crash, so the next window to start can take the offer over
    locks.request(key, { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock && new Promise<void>((release) => { claimed.set(key, release); });
    }).catch((error: unknown) => {
      console.error(error);
      resolve(true);
    });
  });
}

function dropClaim(key: string): void {
  claimed.get(key)?.();
  claimed.delete(key);
}

function notSavedCopiesPorts(): NotSavedCopiesPorts {
  return {
    history: {
      keep: history.keep,
      getHistorySnapshot: (...args) => historyOwner().getHistorySnapshot(...args),
      listDocHistory: (...args) => historyOwner().listDocHistory(...args)
    },
    storage: () => window.localStorage,
    notices,
    script: {
      openId: () => documentReader.current()?.docId ?? null,
      neverSaved: () => currentHome().kind !== "file" && !documentLocation().writtenOut(),
      unsaved: unsavedChanges,
      base: mergeBase,
      changes: saveChanges
    },
    claims: { take: takeClaim, drop: dropClaim },
    migrate: (raw) => migrateRows(raw),
    open: openUnsavedCopy,
    now: () => Date.now(),
    report: (error) => { console.error(error); }
  };
}

export function mountNotSavedCopiesFeature(): void {
  const mounted = notSavedCopies.replace(() => createNotSavedCopies(notSavedCopiesPorts()), (owner) => [() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key.startsWith(NOT_SAVED_COPY_PREFIX)) owner.recordsChanged();
    };
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener("storage", onStorage); };
  }]);
  void startupReady()?.then(() => mounted.offerKept()).catch((error: unknown) => { console.error(error); });
}

export const stopNotSavedCopiesFeature = notSavedCopies.stop;

export const keepNotSavedCopy: NotSavedCopies["keep"] = async (doc, fileName, why) => {
  const mounted = notSavedCopies.owner();
  if (!mounted) throw new Error("The copies of refused saves are not started yet");
  await mounted.keep(doc, fileName, why);
};

export const keepLeavingScript: NotSavedCopies["leaving"] = (outgoing, kept) => { notSavedCopies.owner()?.leaving(outgoing, kept); };

export function keepBeforeJoining(outgoing: ValidatedDocument, stays: boolean): () => void {
  const joined = notSavedCopies.owner()?.joining(outgoing, stays);
  return () => { joined?.(documentReader.current()); };
}

export const keptTextSaved: NotSavedCopies["saved"] = (docId, changes) => { notSavedCopies.owner()?.saved(docId, changes); };

import { createNotSavedCopies } from "../../application/recovery/not-saved-copies.ts";
import type { NotSavedCopies, NotSavedCopiesPorts } from "../../application/recovery/not-saved-copies.ts";
import { NOT_SAVED_COPY_PREFIX } from "../../application/recovery/not-saved-records.ts";
import type { LeftFile } from "../../application/recovery/unstored-words.ts";
import type { LocalFileReference } from "../../application/files/local-file-access.ts";
import { parseProjectFileState } from "../../adapters/formats/project-file.ts";
import { startupReady } from "../../application/startup-signal.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import { owned } from "../../features/routing/owned.ts";
import { migrateRows } from "../document-ports.ts";
import { refreshDesktopDocumentState } from "./desktop-owners.ts";
import { openUnsavedCopy } from "./drafts.ts";
import { historyOwner } from "./history.ts";
import { currentHome, documentLocation } from "./location-owner.ts";
import { documentLifetime, documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { history } from "./ports/transitions.ts";
import { saveChanges, savesWritingInPlace, unsavedChanges } from "./save-owners.ts";
import { confirmedMergeBase } from "./shared-session.ts";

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

function leftFile(): LeftFile | null {
  const home = currentHome();
  const name = (home.handle as LocalFileReference | null | undefined)?.name || home.name;
  if (home.kind === "none" || !name) return null;
  return { name, written: () => Promise.resolve(savesWritingInPlace().find(write => write.identity === home)?.settled) };
}

function lostFile(docId: string, reloaded: boolean): Promise<string | null> | null {
  const home = currentHome();
  if (home.kind !== "file") return null;
  const handle = home.handle as LocalFileReference | null;
  const name = handle?.name || home.name;
  if (!name) return null;
  if (reloaded) return Promise.resolve(name);
  if (!handle?.getFile || handle._desktopId) return null;
  const writing = savesWritingInPlace().find(write => write.identity === home);
  const read = handle.getFile.bind(handle);
  return Promise.resolve(writing?.settled).then(async outcome => {
    if (outcome?.kind === "obsolete" || outcome?.kind === "saved") return null;
    const file = await read();
    if (home.lastModified && file.lastModified === home.lastModified) return null;
    const parsed = await parseProjectFileState(file, { noAsk: true });
    if (parsed && "error" in parsed) return parsed.error === "unreadable" ? null : name;
    return parsed?.state.docId === docId ? null : name;
  }).catch((error: unknown) => (error as Error)?.name === "NotFoundError" ? name : null);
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
      lostFile,
      file: leftFile,
      neverSaved: () => currentHome().kind !== "file" && !documentLocation().writtenOut(),
      unsaved: unsavedChanges,
      base: confirmedMergeBase,
      changes: saveChanges,
      epoch: documentLifetime.epoch
    },
    claims: { take: takeClaim, drop: dropClaim },
    migrate: (raw) => migrateRows(raw),
    open: openUnsavedCopy,
    now: () => Date.now(),
    unstoredChanged: refreshDesktopDocumentState,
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
  }, () => historyOwner().onHistoryChange(owner.historyChanged)]);
  void startupReady()?.then(() => mounted.offerKept()).catch((error: unknown) => { console.error(error); });
}

export const stopNotSavedCopiesFeature = notSavedCopies.stop;

export const keepNotSavedCopy: NotSavedCopies["keep"] = async (doc, fileName, why, epoch) => {
  const mounted = notSavedCopies.owner();
  if (!mounted) throw new Error("The copies of refused saves are not started yet");
  await mounted.keep(doc, fileName, why, epoch);
};

export const keepLeavingScript: NotSavedCopies["leaving"] = (outgoing, kept) => notSavedCopies.owner()?.leaving(outgoing, kept) ?? Promise.resolve(false);

export function leftWordsUnstored(): boolean { return notSavedCopies.owner()?.unstored() ?? false; }

export function keepBeforeJoining(outgoing: ValidatedDocument, stays: boolean): () => void {
  const joined = notSavedCopies.owner()?.joining(outgoing, stays);
  return () => { joined?.(documentReader.current()); };
}

export const keptTextSaved: NotSavedCopies["saved"] = (docId, changes, epoch) => { notSavedCopies.owner()?.saved(docId, changes, epoch); };

import { NOT_SAVED_COPY_PREFIX, createNotSavedCopies } from "../../application/recovery/not-saved-copies.ts";
import type { NotSavedCopies, NotSavedCopiesPorts } from "../../application/recovery/not-saved-copies.ts";
import { startupReady } from "../../application/startup-signal.ts";
import { owned } from "../../features/routing/owned.ts";
import { migrateRows } from "../document-ports.ts";
import { openUnsavedCopy } from "./drafts.ts";
import { historyOwner } from "./history.ts";
import { currentHome, documentLocation } from "./location-owner.ts";
import { notices } from "./ports/effects.ts";
import { ids } from "./ports/identity.ts";
import { history } from "./ports/transitions.ts";
import { saveChanges } from "./save-owners.ts";
import { currentDocument, mergeBase } from "./session-owner.ts";

const WINDOW_LOCK_PREFIX = "splitpage-window:";

const notSavedCopies = owned<NotSavedCopies>();

function windowMark(): NotSavedCopiesPorts["windows"] & { readonly release: () => void } {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  let mark: string | undefined;
  let ended = false;
  let release = (): void => {};
  return {
    own: () => {
      if (!locks || mark || ended) return mark;
      mark = ids.id("w");
      const held = new Promise<void>((resolve) => { release = resolve; });
      locks.request(WINDOW_LOCK_PREFIX + mark, () => held).catch((error: unknown) => { console.error(error); });
      return mark;
    },
    others: async () => {
      const held = locks ? (await locks.query()).held ?? [] : [];
      return new Set(held.map((lock) => lock.name ?? "").filter((name) => name.startsWith(WINDOW_LOCK_PREFIX))
        .map((name) => name.slice(WINDOW_LOCK_PREFIX.length)).filter((name) => name !== mark));
    },
    release: () => { ended = true; release(); }
  };
}

function notSavedCopiesPorts(windows: NotSavedCopiesPorts["windows"]): NotSavedCopiesPorts {
  return {
    history: {
      keep: history.keep,
      getHistorySnapshot: (...args) => historyOwner().getHistorySnapshot(...args),
      listDocHistory: (...args) => historyOwner().listDocHistory(...args)
    },
    storage: () => window.localStorage,
    notices,
    script: {
      openId: () => currentDocument()?.docId ?? null,
      neverSaved: () => currentHome().kind !== "file" && !documentLocation().writtenOut(),
      base: mergeBase,
      changes: saveChanges
    },
    windows,
    migrate: (raw) => migrateRows(raw),
    open: openUnsavedCopy,
    now: () => Date.now(),
    report: (error) => { console.error(error); }
  };
}

export function mountNotSavedCopiesFeature(): void {
  const windows = windowMark();
  const mounted = notSavedCopies.replace(() => createNotSavedCopies(notSavedCopiesPorts(windows)), (owner) => [() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key.startsWith(NOT_SAVED_COPY_PREFIX)) owner.recordsChanged();
    };
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener("storage", onStorage); };
  }, () => windows.release]);
  void startupReady()?.then(() => mounted.offerKept()).catch((error: unknown) => { console.error(error); });
}

export const stopNotSavedCopiesFeature = notSavedCopies.stop;

export const keepNotSavedCopy: NotSavedCopies["keep"] = async (doc, fileName, why) => {
  const mounted = notSavedCopies.owner();
  if (!mounted) throw new Error("The copies of refused saves are not started yet");
  await mounted.keep(doc, fileName, why);
};

export const keepLeavingScript: NotSavedCopies["leaving"] = (outgoing, kept) => { notSavedCopies.owner()?.leaving(outgoing, kept); };

export const keptTextSaved: NotSavedCopies["saved"] = (docId, changes) => { notSavedCopies.owner()?.saved(docId, changes); };
